import dotenv from 'dotenv';
dotenv.config();

import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const MODEL_FALLBACK_CHAIN = ['gemini-3.5-flash-lite', 'gemini-helium', 'gemini-4-hydrogen'] as const;
const TTS_MODEL_NAME = 'gemini-3.8-flash-lite-tts';
const TTS_VOICE_NAME = 'Kore';
const GEMINI_TIMEOUT_MS = 25_000;
const MAX_RETRY_WAIT_BUDGET_MS = 45_000;
const MIN_REQUEST_GAP_MS = 120;
const DAILY_QUOTA_COOLDOWN_MS = 15 * 60 * 1000;
const SHORT_RATE_LIMIT_COOLDOWN_MS = 30 * 1000;
const TIMEOUT_COOLDOWN_MS = 2 * 60 * 1000;

const ALLOWED_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

let cachedAi: GoogleGenAI | null = null;
let cachedTtsAi: GoogleGenAI | null = null;

function getRequiredApiKey(): string {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error('MISSING_API_KEY');
  }
  return apiKey;
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = getRequiredApiKey();
  if (!cachedAi) {
    cachedAi = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAi;
}

function getTtsGeminiClient(): GoogleGenAI {
  const apiKey = getRequiredApiKey();
  if (!cachedTtsAi) {
    // speechMetadata and speechConfig require v1beta on SDK 3.0+
    cachedTtsAi = new GoogleGenAI({
      apiKey,
      apiVersion: 'v1beta',
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedTtsAi;
}

function loadFrenchPrompt(): string {
  const promptsDir = path.resolve(__dirname, 'prompts');
  const resolved = path.resolve(promptsDir, 'french.txt');
  if (!resolved.startsWith(promptsDir + path.sep)) {
    throw new Error('INVALID_PROMPT_PATH');
  }
  try {
    return fs.readFileSync(resolved, 'utf8').trim();
  } catch {
    return '';
  }
}

const modelCooldownUntil = new Map<string, number>();
let outboundQueue: Promise<void> = Promise.resolve();
let lastOutboundStartAt = 0;

function scheduleGeminiCall<T>(fn: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    const now = Date.now();
    const waitMs = Math.max(0, lastOutboundStartAt + MIN_REQUEST_GAP_MS - now);
    if (waitMs > 0) {
      await new Promise((r) => setTimeout(r, waitMs));
    }
    lastOutboundStartAt = Date.now();
    return fn();
  };

  const resultPromise = outboundQueue.then(run, run);
  outboundQueue = resultPromise.then(
    () => undefined,
    () => undefined,
  );
  return resultPromise;
}

function parseDurationToSeconds(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Numeric seconds (e.g., "12" or "12.5")
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const val = Number(trimmed);
    return Number.isFinite(val) && val > 0 ? Math.ceil(val) : null;
  }

  // Google duration strings (e.g., "18h14m29.78s", "45.2s", "2m10s")
  const match = trimmed.match(/^(?:(\d+(?:\.\d+)?)h)?(?:(\d+(?:\.\d+)?)m)?(?:(\d+(?:\.\d+)?)s)?$/i);
  if (match && (match[1] || match[2] || match[3])) {
    const hours = match[1] ? Number(match[1]) : 0;
    const minutes = match[2] ? Number(match[2]) : 0;
    const seconds = match[3] ? Number(match[3]) : 0;
    const total = hours * 3600 + minutes * 60 + seconds;
    return Number.isFinite(total) && total > 0 ? Math.ceil(total) : null;
  }

  return null;
}

function extractRetryAfterSeconds(error: unknown): number | null {
  const errObj = error as {
    message?: string;
    details?: Array<{ retryDelay?: string; ['@type']?: string }>;
    response?: { headers?: { get?: (k: string) => string | null } };
  };

  // 1. HTTP Retry-After header if exposed
  const headerVal = errObj?.response?.headers?.get?.('retry-after');
  if (headerVal) {
    const secs = parseDurationToSeconds(headerVal);
    if (secs !== null) return secs;
    const dateMs = Date.parse(headerVal);
    if (Number.isFinite(dateMs)) {
      const diff = Math.ceil((dateMs - Date.now()) / 1000);
      if (diff > 0) return diff;
    }
  }

  // 2. Structured Google RPC RetryInfo details
  if (Array.isArray(errObj?.details)) {
    for (const detail of errObj.details) {
      if (detail && typeof detail.retryDelay === 'string') {
        const secs = parseDurationToSeconds(detail.retryDelay);
        if (secs !== null) return secs;
      }
    }
  }

  // 3. Fallback parsing from serialized API error message
  const msg = error instanceof Error ? error.message : String(error ?? '');
  const retryDelayMatch = msg.match(/"retryDelay"\s*:\s*"([^"]+)"/i);
  if (retryDelayMatch?.[1]) {
    const secs = parseDurationToSeconds(retryDelayMatch[1]);
    if (secs !== null) return secs;
  }

  const pleaseRetryMatch = msg.match(/retry\s+(?:in|after)\s+([0-9hms.]+)/i);
  if (pleaseRetryMatch?.[1]) {
    const secs = parseDurationToSeconds(pleaseRetryMatch[1]);
    if (secs !== null) return secs;
  }

  return null;
}

function isRateLimitError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();
  const statusProp = (error as { status?: number })?.status;
  return (
    statusProp === 429 ||
    lower.includes('resource_exhausted') ||
    lower.includes('rate limit') ||
    lower.includes('too many requests') ||
    lower.includes('quota exceeded') ||
    lower.includes('exceeded your current quota')
  );
}

function isDailyQuotaError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();
  if (
    lower.includes('perday') ||
    lower.includes('per day') ||
    lower.includes('requestsperday') ||
    lower.includes('daily limit')
  ) {
    return true;
  }
  const retrySecs = extractRetryAfterSeconds(error);
  return retrySecs !== null && retrySecs > 120;
}

function isTransientServerError(error: unknown): boolean {
  const raw = error instanceof Error ? error.message : String(error ?? '');
  const lower = raw.toLowerCase();
  const statusProp = (error as { status?: number })?.status;
  return (
    statusProp === 500 ||
    statusProp === 502 ||
    statusProp === 503 ||
    statusProp === 504 ||
    lower.includes('503') ||
    lower.includes('500') ||
    lower.includes('unavailable') ||
    lower.includes('overloaded') ||
    lower.includes('econnreset') ||
    lower.includes('etimedout') ||
    lower.includes('socket hang up')
  );
}

function formatWaitDurationAr(seconds: number): string {
  const safe = Math.max(1, Math.ceil(seconds));
  if (safe < 60) {
    return `${safe} ثانية`;
  }
  const totalMinutes = Math.ceil(safe / 60);
  if (totalMinutes < 60) {
    if (totalMinutes === 1) return 'دقيقة واحدة';
    if (totalMinutes === 2) return 'دقيقتين';
    return `${totalMinutes} دقائق`;
  }
  const hours = Math.floor(totalMinutes / 60);
  const remMinutes = totalMinutes % 60;
  const hourText = hours === 1 ? 'ساعة' : hours === 2 ? 'ساعتين' : `${hours} ساعات`;
  if (remMinutes === 0) return hourText;
  return `${hourText} و${remMinutes} دقيقة`;
}

function mapGeminiError(error: unknown): {
  status: number;
  message: string;
  code: string;
  retryAfterSeconds?: number;
} {
  const raw = error instanceof Error ? error.message : String(error);
  const lower = raw.toLowerCase();
  const statusProp = (error as { status?: number })?.status;

  if (raw === 'GEMINI_TIMEOUT') {
    return {
      status: 504,
      code: 'TIMEOUT',
      message: 'استغرق التحليل وقتًا طويلاً. جرّب إعادة الإرسال أو استخدام صورة أصغر أو لصق النص.',
    };
  }

  if (
    raw === 'MISSING_API_KEY' ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('permission_denied') ||
    statusProp === 403
  ) {
    return {
      status: 503,
      code: 'API_KEY_ERROR',
      message: 'تعذّر الاتصال بخدمة المساعد الذكي حاليًا. يرجى التأكد من إعداد مفتاح الخدمة في إعدادات التطبيق.',
    };
  }

  if (isRateLimitError(error) || lower.includes('quota')) {
    const retryAfterSeconds = extractRetryAfterSeconds(error) ?? undefined;
    const isDaily = isDailyQuotaError(error);
    if (retryAfterSeconds) {
      const waitLabel = formatWaitDurationAr(retryAfterSeconds);
      return {
        status: 429,
        code: isDaily ? 'DAILY_QUOTA_EXCEEDED' : 'RATE_LIMITED',
        retryAfterSeconds,
        message: isDaily
          ? `وصلت خدمة الذكاء الاصطناعي مؤقتًا إلى حد الاستخدام اليومي لدى مزوّد الخدمة. المدة المتبقية للتجدّد تقريبًا: ${waitLabel}.`
          : `مزوّد الخدمة مشغول مؤقتًا بالطلبات. يرجى الانتظار ${waitLabel} ثم المحاولة مرة أخرى.`,
      };
    }
    return {
      status: 429,
      code: isDaily ? 'DAILY_QUOTA_EXCEEDED' : 'RATE_LIMITED',
      message: isDaily
        ? 'وصلت خدمة الذكاء الاصطناعي مؤقتًا إلى حد الاستخدام اليومي لدى مزوّد الخدمة. يرجى المحاولة لاحقًا.'
        : 'مزوّد الخدمة مشغول مؤقتًا بالطلبات. انتظر بضع ثوانٍ ثم حاول مرة أخرى.',
    };
  }

  if (lower.includes('not_found') || statusProp === 404) {
    return {
      status: 502,
      code: 'MODEL_UNAVAILABLE',
      message: 'الخدمة غير متوفرة مؤقتًا. يرجى المحاولة بعد قليل.',
    };
  }

  if (lower.includes('fetch') || lower.includes('network') || lower.includes('econnreset') || lower.includes('etimedout')) {
    return {
      status: 503,
      code: 'NETWORK_ERROR',
      message: 'يبدو أن الاتصال بالإنترنت منقطع أو ضعيف. تحقّق من الاتصال وحاول مجددًا.',
    };
  }

  if (statusProp === 400 || lower.includes('invalid_argument')) {
    return {
      status: 400,
      code: 'BAD_REQUEST',
      message: 'تعذر فهم الصورة أو النص المرسل. جرّب صورة أوضح أو أعد إرسال النص.',
    };
  }

  return {
    status: 500,
    code: 'SERVER_ERROR',
    message: 'حدث خطأ أثناء معالجة طلبك. حاول مرة أخرى من فضلك.',
  };
}

function sendMappedError(res: Response, error: unknown): void {
  const mapped = mapGeminiError(error);
  if (mapped.status === 429 && mapped.retryAfterSeconds && mapped.retryAfterSeconds > 0) {
    res.setHeader('Retry-After', String(mapped.retryAfterSeconds));
  }
  res.status(mapped.status).json({
    error: mapped.message,
    code: mapped.code,
    ...(mapped.retryAfterSeconds ? { retryAfterSeconds: mapped.retryAfterSeconds } : {}),
  });
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('GEMINI_TIMEOUT')), ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function withRetry<T>(
  fn: () => Promise<T>,
  options: { maxRetries?: number; baseDelayMs?: number; maxWaitBudgetMs?: number } = {},
): Promise<T> {
  const maxRetries = options.maxRetries ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 1500;
  const maxWaitBudgetMs = options.maxWaitBudgetMs ?? MAX_RETRY_WAIT_BUDGET_MS;

  let totalWaitedMs = 0;
  let lastError: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await scheduleGeminiCall(() => withTimeout(fn(), GEMINI_TIMEOUT_MS));
    } catch (err) {
      lastError = err;
      const rateLimited = isRateLimitError(err);
      const dailyQuota = rateLimited && isDailyQuotaError(err);
      const transient = isTransientServerError(err);

      // Daily quota errors cannot be resolved by retrying the same model in a loop.
      if (dailyQuota || (!rateLimited && !transient) || attempt >= maxRetries) {
        throw err;
      }

      const hintedSeconds = rateLimited ? extractRetryAfterSeconds(err) : null;
      const expDelayMs = baseDelayMs * Math.pow(2, attempt);
      const jitterMs = Math.floor(Math.random() * 400);
      let waitMs =
        hintedSeconds !== null && hintedSeconds <= 20
          ? hintedSeconds * 1000 + jitterMs
          : Math.min(12_000, expDelayMs) + jitterMs;

      if (totalWaitedMs + waitMs > maxWaitBudgetMs) {
        const remaining = maxWaitBudgetMs - totalWaitedMs;
        if (remaining < 1000) {
          throw err;
        }
        waitMs = remaining;
      }

      totalWaitedMs += waitMs;
      console.warn(
        `Transient Gemini error (attempt ${attempt + 1}/${maxRetries + 1}), retrying in ${waitMs}ms...`,
      );
      await new Promise((r) => setTimeout(r, waitMs));
    }
  }

  throw lastError;
}

async function generateWithModelFallback<T>(
  runner: (model: string) => Promise<T>,
): Promise<T> {
  const now = Date.now();
  const orderedModels = [
    ...MODEL_FALLBACK_CHAIN.filter((m) => (modelCooldownUntil.get(m) ?? 0) <= now),
    ...MODEL_FALLBACK_CHAIN.filter((m) => (modelCooldownUntil.get(m) ?? 0) > now),
  ];

  let lastError: unknown;
  let lastRateLimitError: unknown = null;

  for (let i = 0; i < orderedModels.length; i++) {
    const model = orderedModels[i];
    const cooldownEnd = modelCooldownUntil.get(model) ?? 0;

    // Skip models still known to be in daily-quota cooldown unless it's the very last fallback.
    if (cooldownEnd > Date.now() && i < orderedModels.length - 1) {
      continue;
    }

    try {
      const result = await withRetry(() => runner(model), {
        maxRetries: 2,
        baseDelayMs: 1500,
        maxWaitBudgetMs: 22_000,
      });
      if (modelCooldownUntil.has(model)) {
        modelCooldownUntil.delete(model);
      }
      return result;
    } catch (err) {
      lastError = err;
      if (isRateLimitError(err)) {
        lastRateLimitError = err;
        const isDaily = isDailyQuotaError(err);
        const cooldownMs = isDaily ? DAILY_QUOTA_COOLDOWN_MS : SHORT_RATE_LIMIT_COOLDOWN_MS;
        modelCooldownUntil.set(model, Date.now() + cooldownMs);
        console.warn(
          `Model ${model} hit ${isDaily ? 'daily quota' : 'rate limit'}; trying next fallback model.`,
        );
        continue;
      }
      if (isTransientServerError(err) && i < orderedModels.length - 1) {
        console.warn(`Model ${model} hit transient error; trying next fallback model.`);
        continue;
      }
      if (err instanceof Error && err.message === 'GEMINI_TIMEOUT' && i < orderedModels.length - 1) {
        modelCooldownUntil.set(model, Date.now() + TIMEOUT_COOLDOWN_MS);
        console.warn(`Model ${model} timed out; trying next fallback model.`);
        continue;
      }
      throw err;
    }
  }

  throw lastRateLimitError ?? lastError;
}

const inFlightExtractions = new Map<
  string,
  Promise<{
    units: Array<{ id: string; number: string; title: string; pageNumber: number }>;
    lessons: Array<{
      id: string;
      number: string;
      title: string;
      pageNumber: number;
      unitNumber?: string;
      summary?: string;
    }>;
  }>
>();

const app = express();
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Shared Server-Side Book Library (/api/books)
// Merges bundled books committed in public/books/ (shipped inside dist/books/
// on every publish) with runtime-uploaded books persisted in data/books/.
// Supports chunked uploads (<= 4 MB per chunk) so large PDFs (e.g., 40–150 MB)
// bypass reverse-proxy request size limits cleanly.
// ---------------------------------------------------------------------------
const BOOKS_DATA_DIR = path.resolve(__dirname, 'data', 'books');
const BOOKS_INDEX_PATH = path.join(BOOKS_DATA_DIR, 'books.json');
const BOOKS_DELETED_PATH = path.join(BOOKS_DATA_DIR, 'deleted.json');
const BOOKS_UPLOADS_DIR = path.join(BOOKS_DATA_DIR, '.uploads');
const PUBLIC_BOOKS_DIR = path.resolve(__dirname, 'public', 'books');
const DIST_BOOKS_DIR = path.resolve(__dirname, 'dist', 'books');
const MAX_BOOK_PDF_BYTES = 200 * 1024 * 1024; // 200 MB max per PDF textbook
const MAX_CHUNK_BYTES = 10 * 1024 * 1024; // 10 MB safety cap per chunk
const MAX_CHUNK_COUNT = 200;
const VALID_BOOK_ID_RE = /^[a-zA-Z0-9_-]{4,80}$/;
const VALID_UPLOAD_ID_RE = /^[a-zA-Z0-9_-]{8,80}$/;

interface ServerBookMeta {
  id: string;
  subject: string;
  bookType: 'livre' | 'cahier';
  name: string;
  fileName: string;
  pageCount: number;
  fileSize: number;
  units?: Array<{ id: string; number: string; title: string; pageNumber: number; isManual?: boolean }>;
  lessons?: Array<{
    id: string;
    number: string;
    title: string;
    pageNumber: number;
    summary?: string;
    unitId?: string;
    unitNumber?: string;
  }>;
  addedAt: number;
}

interface ChunkUploadSession {
  uploadId: string;
  bookId: string;
  subject: string;
  bookType: 'livre' | 'cahier';
  name: string;
  fileName: string;
  pageCount: number;
  totalSize: number;
  totalChunks: number;
  addedAt: number;
  replaceExisting?: boolean;
  clearStructure?: boolean;
  createdAt: number;
}

function ensureBooksDir(): void {
  fs.mkdirSync(BOOKS_DATA_DIR, { recursive: true });
}

function resolvePdfInDir(dir: string, id: string): string | null {
  if (!VALID_BOOK_ID_RE.test(id)) return null;
  const resolved = path.resolve(dir, `${id}.pdf`);
  if (!resolved.startsWith(dir + path.sep)) return null;
  return resolved;
}

function resolveBookPdfPath(id: string): string | null {
  return resolvePdfInDir(BOOKS_DATA_DIR, id);
}

function resolveAnyBookPdfPath(id: string): string | null {
  if (!VALID_BOOK_ID_RE.test(id)) return null;
  for (const dir of [BOOKS_DATA_DIR, PUBLIC_BOOKS_DIR, DIST_BOOKS_DIR]) {
    const candidate = resolvePdfInDir(dir, id);
    if (candidate && fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function resolveUploadDir(uploadId: string): string | null {
  if (!VALID_UPLOAD_ID_RE.test(uploadId)) return null;
  const resolved = path.resolve(BOOKS_UPLOADS_DIR, uploadId);
  if (!resolved.startsWith(BOOKS_UPLOADS_DIR + path.sep)) return null;
  return resolved;
}

function parseBookMetaArray(rawJson: string): ServerBookMeta[] {
  const parsed = JSON.parse(rawJson);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(
    (b): b is ServerBookMeta =>
      b &&
      typeof b.id === 'string' &&
      VALID_BOOK_ID_RE.test(b.id) &&
      typeof b.name === 'string',
  );
}

function readBooksIndex(): ServerBookMeta[] {
  try {
    ensureBooksDir();
    if (!fs.existsSync(BOOKS_INDEX_PATH)) return [];
    return parseBookMetaArray(fs.readFileSync(BOOKS_INDEX_PATH, 'utf8'));
  } catch {
    return [];
  }
}

function readBundledBooksIndex(): ServerBookMeta[] {
  for (const dir of [PUBLIC_BOOKS_DIR, DIST_BOOKS_DIR]) {
    try {
      const manifestPath = path.join(dir, 'manifest.json');
      if (fs.existsSync(manifestPath)) {
        return parseBookMetaArray(fs.readFileSync(manifestPath, 'utf8'));
      }
    } catch {
      // Try next manifest path
    }
  }
  return [];
}

function readDeletedBookIds(): Set<string> {
  try {
    if (!fs.existsSync(BOOKS_DELETED_PATH)) return new Set();
    const parsed = JSON.parse(fs.readFileSync(BOOKS_DELETED_PATH, 'utf8'));
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((id): id is string => typeof id === 'string' && VALID_BOOK_ID_RE.test(id)));
  } catch {
    return new Set();
  }
}

function writeDeletedBookIds(ids: Set<string>): void {
  ensureBooksDir();
  const tmpPath = `${BOOKS_DELETED_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(Array.from(ids), null, 2), 'utf8');
  fs.renameSync(tmpPath, BOOKS_DELETED_PATH);
}

function writeBooksIndex(books: ServerBookMeta[]): void {
  ensureBooksDir();
  const tmpPath = `${BOOKS_INDEX_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(books, null, 2), 'utf8');
  fs.renameSync(tmpPath, BOOKS_INDEX_PATH);
}

function readMergedBooks(): ServerBookMeta[] {
  const deletedIds = readDeletedBookIds();
  const bundled = readBundledBooksIndex();
  const runtime = readBooksIndex();
  const merged = new Map<string, ServerBookMeta>();

  for (const book of bundled) {
    if (deletedIds.has(book.id)) continue;
    if (!resolveAnyBookPdfPath(book.id)) continue;
    merged.set(book.id, book);
  }

  for (const book of runtime) {
    if (!resolveAnyBookPdfPath(book.id)) continue;
    const prev = merged.get(book.id);
    if (!prev) {
      merged.set(book.id, book);
    } else {
      merged.set(book.id, {
        ...prev,
        ...book,
        units: Array.isArray(book.units) && book.units.length > 0 ? book.units : prev.units,
        lessons: Array.isArray(book.lessons) && book.lessons.length > 0 ? book.lessons : prev.lessons,
      });
    }
  }

  return Array.from(merged.values()).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
}

function safeDecodeHeader(val: unknown, fallback = ''): string {
  if (typeof val !== 'string' || !val) return fallback;
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

function isPdfBuffer(buf: Buffer): boolean {
  if (buf.length < 5) return false;
  // Allow optional leading whitespace/BOM before %PDF-
  const head = buf.subarray(0, Math.min(buf.length, 1024)).toString('latin1');
  return head.includes('%PDF-');
}

function isPdfFile(filePath: string): boolean {
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const head = Buffer.alloc(1024);
      const bytesRead = fs.readSync(fd, head, 0, head.length, 0);
      return isPdfBuffer(head.subarray(0, bytesRead));
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function upsertBookMeta(meta: ServerBookMeta, preserveExistingStructure = true): ServerBookMeta {
  const deletedIds = readDeletedBookIds();
  if (deletedIds.has(meta.id)) {
    deletedIds.delete(meta.id);
    writeDeletedBookIds(deletedIds);
  }

  const list = readBooksIndex();
  const existingIdx = list.findIndex((b) => b.id === meta.id);
  const bundled = readBundledBooksIndex().find((b) => b.id === meta.id);
  const prev = existingIdx >= 0 ? list[existingIdx] : bundled;

  const saved: ServerBookMeta = {
    ...meta,
    units: preserveExistingStructure
      ? Array.isArray(meta.units) && meta.units.length > 0
        ? meta.units
        : prev?.units
      : meta.units,
    lessons: preserveExistingStructure
      ? Array.isArray(meta.lessons) && meta.lessons.length > 0
        ? meta.lessons
        : prev?.lessons
      : meta.lessons,
    addedAt: prev?.addedAt || meta.addedAt,
  };

  if (existingIdx >= 0) {
    list[existingIdx] = saved;
  } else {
    list.unshift(saved);
  }
  writeBooksIndex(list);
  return saved;
}

function removeDirSafe(dirPath: string): void {
  try {
    fs.rmSync(dirPath, { recursive: true, force: true });
  } catch {
    // Ignore cleanup errors
  }
}

app.get('/api/books', (req: Request, res: Response) => {
  try {
    const subjectFilter = typeof req.query.subject === 'string' ? req.query.subject.trim() : '';
    const valid = readMergedBooks();
    const filtered = subjectFilter ? valid.filter((b) => b.subject === subjectFilter) : valid;
    res.json({ books: filtered });
  } catch (error) {
    console.error('Error listing /api/books:', error);
    res.status(500).json({ error: 'تعذر تحميل قائمة الكتب من الخادم.' });
  }
});

// Chunked upload endpoints for large PDFs (avoids Cloud Run ~32 MB request body limits)
app.post('/api/books/upload/init', (req: Request, res: Response) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const totalChunks = Number(body.totalChunks);
    const totalSize = Number(body.totalSize);
    if (
      !Number.isInteger(totalChunks) ||
      totalChunks < 1 ||
      totalChunks > MAX_CHUNK_COUNT ||
      !Number.isFinite(totalSize) ||
      totalSize < 5 ||
      totalSize > MAX_BOOK_PDF_BYTES
    ) {
      res.status(400).json({ error: 'حجم الملف أو عدد الأجزاء غير صالح.' });
      return;
    }

    const rawId = typeof body.id === 'string' ? body.id.trim() : '';
    const bookId = VALID_BOOK_ID_RE.test(rawId)
      ? rawId
      : `book_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

    const uploadId = `up_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    const uploadDir = resolveUploadDir(uploadId);
    if (!uploadDir) {
      res.status(500).json({ error: 'تعذر تهيئة جلسة الرفع.' });
      return;
    }

    const session: ChunkUploadSession = {
      uploadId,
      bookId,
      subject: typeof body.subject === 'string' && body.subject.trim() ? body.subject.trim() : 'french',
      bookType: body.bookType === 'cahier' ? 'cahier' : 'livre',
      name:
        typeof body.name === 'string' && body.name.trim()
          ? body.name.trim().slice(0, 140)
          : 'كتاب فرنسية',
      fileName:
        typeof body.fileName === 'string' && body.fileName.trim()
          ? body.fileName.trim().slice(0, 180)
          : `${bookId}.pdf`,
      pageCount:
        typeof body.pageCount === 'number' && Number.isFinite(body.pageCount) && body.pageCount >= 1
          ? Math.floor(body.pageCount)
          : 1,
      totalSize: Math.floor(totalSize),
      totalChunks,
      addedAt:
        typeof body.addedAt === 'number' && Number.isFinite(body.addedAt) && body.addedAt > 0
          ? Math.floor(body.addedAt)
          : Date.now(),
      replaceExisting: Boolean(body.replaceExisting),
      clearStructure: Boolean(body.clearStructure),
      createdAt: Date.now(),
    };

    fs.mkdirSync(uploadDir, { recursive: true });
    fs.writeFileSync(path.join(uploadDir, 'meta.json'), JSON.stringify(session), 'utf8');
    res.status(201).json({ uploadId, bookId });
  } catch (error) {
    console.error('Error initializing chunk upload:', error);
    res.status(500).json({ error: 'تعذر تهيئة رفع الكتاب على الخادم.' });
  }
});

app.put(
  '/api/books/upload/:uploadId/chunk/:index',
  express.raw({ type: ['application/octet-stream', 'application/pdf'], limit: MAX_CHUNK_BYTES }),
  (req: Request, res: Response) => {
    try {
      const uploadId = req.params.uploadId;
      const chunkIndex = parseInt(req.params.index, 10);
      const uploadDir = resolveUploadDir(uploadId);
      if (!uploadDir || !fs.existsSync(path.join(uploadDir, 'meta.json'))) {
        res.status(404).json({ error: 'جلسة الرفع غير موجودة.' });
        return;
      }

      const session = JSON.parse(fs.readFileSync(path.join(uploadDir, 'meta.json'), 'utf8')) as ChunkUploadSession;
      if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= session.totalChunks) {
        res.status(400).json({ error: 'رقم الجزء غير صالح.' });
        return;
      }

      const chunkBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (chunkBuf.length === 0) {
        res.status(400).json({ error: 'الجزء المرسل فارغ.' });
        return;
      }

      fs.writeFileSync(path.join(uploadDir, `chunk_${chunkIndex}.part`), chunkBuf);
      res.json({ ok: true, index: chunkIndex, size: chunkBuf.length });
    } catch (error) {
      console.error('Error uploading PDF chunk:', error);
      res.status(500).json({ error: 'تعذر حفظ جزء من ملف الكتاب.' });
    }
  },
);

app.post('/api/books/upload/:uploadId/complete', async (req: Request, res: Response) => {
  let uploadDir: string | null = null;
  try {
    const uploadId = req.params.uploadId;
    uploadDir = resolveUploadDir(uploadId);
    if (!uploadDir || !fs.existsSync(path.join(uploadDir, 'meta.json'))) {
      res.status(404).json({ error: 'جلسة الرفع غير موجودة.' });
      return;
    }

    const session = JSON.parse(fs.readFileSync(path.join(uploadDir, 'meta.json'), 'utf8')) as ChunkUploadSession;
    const pdfPath = resolveBookPdfPath(session.bookId);
    if (!pdfPath) {
      res.status(400).json({ error: 'معرّف الكتاب غير صالح.' });
      return;
    }

    for (let i = 0; i < session.totalChunks; i += 1) {
      if (!fs.existsSync(path.join(uploadDir, `chunk_${i}.part`))) {
        res.status(400).json({ error: `الجزء رقم ${i + 1} مفقود.` });
        return;
      }
    }

    ensureBooksDir();
    const tmpPdfPath = `${pdfPath}.assembling_${Date.now()}`;
    const outStream = fs.createWriteStream(tmpPdfPath);
    let assembledBytes = 0;

    try {
      for (let i = 0; i < session.totalChunks; i += 1) {
        const partPath = path.join(uploadDir, `chunk_${i}.part`);
        const partStat = fs.statSync(partPath);
        assembledBytes += partStat.size;
        if (assembledBytes > MAX_BOOK_PDF_BYTES) {
          throw new Error('BOOK_TOO_LARGE');
        }
        await new Promise<void>((resolve, reject) => {
          const rs = fs.createReadStream(partPath);
          rs.on('error', reject);
          rs.on('end', () => resolve());
          rs.pipe(outStream, { end: false });
        });
      }
      await new Promise<void>((resolve, reject) => {
        outStream.on('error', reject);
        outStream.end(() => resolve());
      });
    } catch (err) {
      outStream.destroy();
      try {
        if (fs.existsSync(tmpPdfPath)) fs.unlinkSync(tmpPdfPath);
      } catch {
        // Ignore temp cleanup failure
      }
      throw err;
    }

    if (!isPdfFile(tmpPdfPath)) {
      fs.unlinkSync(tmpPdfPath);
      removeDirSafe(uploadDir);
      res.status(400).json({ error: 'الملف المجمع ليس ملف PDF صالحًا.' });
      return;
    }

    fs.renameSync(tmpPdfPath, pdfPath);

    const body = (req.body ?? {}) as Partial<ServerBookMeta>;
    const saved = upsertBookMeta(
      {
        id: session.bookId,
        subject: session.subject,
        bookType: session.bookType,
        name: session.name,
        fileName: session.fileName,
        pageCount: session.pageCount,
        fileSize: assembledBytes,
        units: session.clearStructure ? undefined : Array.isArray(body.units) ? body.units : undefined,
        lessons: session.clearStructure ? undefined : Array.isArray(body.lessons) ? body.lessons : undefined,
        addedAt: session.addedAt,
      },
      !session.clearStructure,
    );

    removeDirSafe(uploadDir);
    res.status(session.replaceExisting ? 200 : 201).json({ book: saved });
  } catch (error) {
    if (uploadDir) removeDirSafe(uploadDir);
    console.error('Error completing chunk upload:', error);
    res.status(500).json({ error: 'تعذر إتمام رفع الكتاب على الخادم.' });
  }
});

app.post(
  '/api/books',
  express.raw({ type: ['application/pdf', 'application/octet-stream'], limit: MAX_BOOK_PDF_BYTES }),
  (req: Request, res: Response) => {
    try {
      const pdfBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (pdfBuffer.length === 0 || !isPdfBuffer(pdfBuffer)) {
        res.status(400).json({ error: 'الملف المرسل ليس ملف PDF صالحًا.' });
        return;
      }

      const rawId = safeDecodeHeader(req.headers['x-book-id']).trim();
      const id = VALID_BOOK_ID_RE.test(rawId)
        ? rawId
        : `book_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

      const pdfPath = resolveBookPdfPath(id);
      if (!pdfPath) {
        res.status(400).json({ error: 'معرّف الكتاب غير صالح.' });
        return;
      }

      const subject = safeDecodeHeader(req.headers['x-book-subject'], 'french').trim() || 'french';
      const rawType = safeDecodeHeader(req.headers['x-book-type'], 'livre').trim();
      const bookType: 'livre' | 'cahier' = rawType === 'cahier' ? 'cahier' : 'livre';
      const name = safeDecodeHeader(req.headers['x-book-name'], 'كتاب فرنسية').trim().slice(0, 140) || 'كتاب فرنسية';
      const fileName = safeDecodeHeader(req.headers['x-book-filename'], `${id}.pdf`).trim().slice(0, 180) || `${id}.pdf`;
      const rawPages = parseInt(safeDecodeHeader(req.headers['x-book-pages'], '1'), 10);
      const pageCount = Number.isFinite(rawPages) && rawPages >= 1 ? rawPages : 1;
      const rawAddedAt = parseInt(safeDecodeHeader(req.headers['x-book-added-at'], ''), 10);
      const addedAt = Number.isFinite(rawAddedAt) && rawAddedAt > 0 ? rawAddedAt : Date.now();

      ensureBooksDir();
      fs.writeFileSync(pdfPath, pdfBuffer);

      const saved = upsertBookMeta(
        {
          id,
          subject,
          bookType,
          name,
          fileName,
          pageCount,
          fileSize: pdfBuffer.byteLength,
          addedAt,
        },
        true,
      );

      res.status(201).json({ book: saved });
    } catch (error) {
      console.error('Error uploading /api/books:', error);
      res.status(500).json({ error: 'تعذر حفظ الكتاب على الخادم.' });
    }
  },
);

app.put(
  '/api/books/:id/file',
  express.raw({ type: ['application/pdf', 'application/octet-stream'], limit: MAX_BOOK_PDF_BYTES }),
  (req: Request, res: Response) => {
    try {
      const id = req.params.id;
      const pdfPath = resolveBookPdfPath(id);
      if (!pdfPath) {
        res.status(400).json({ error: 'معرّف الكتاب غير صالح.' });
        return;
      }
      const pdfBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (pdfBuffer.length === 0 || !isPdfBuffer(pdfBuffer)) {
        res.status(400).json({ error: 'الملف المرسل ليس ملف PDF صالحًا.' });
        return;
      }

      const existing = readMergedBooks().find((b) => b.id === id);
      if (!existing) {
        res.status(404).json({ error: 'الكتاب غير موجود على الخادم.' });
        return;
      }

      ensureBooksDir();
      fs.writeFileSync(pdfPath, pdfBuffer);

      const fileName = safeDecodeHeader(req.headers['x-book-filename'], existing.fileName).trim().slice(0, 180);
      const rawPages = parseInt(safeDecodeHeader(req.headers['x-book-pages'], ''), 10);
      const clearStructure = safeDecodeHeader(req.headers['x-clear-structure']) === 'true';

      const updated = upsertBookMeta(
        {
          ...existing,
          fileName: fileName || existing.fileName,
          pageCount: Number.isFinite(rawPages) && rawPages >= 1 ? rawPages : existing.pageCount,
          fileSize: pdfBuffer.byteLength,
          units: clearStructure ? undefined : existing.units,
          lessons: clearStructure ? undefined : existing.lessons,
        },
        !clearStructure,
      );

      res.json({ book: updated });
    } catch (error) {
      console.error('Error replacing /api/books/:id/file:', error);
      res.status(500).json({ error: 'تعذر تحديث ملف الكتاب على الخادم.' });
    }
  },
);

app.patch('/api/books/:id', (req: Request, res: Response) => {
  try {
    const id = req.params.id;
    if (!VALID_BOOK_ID_RE.test(id)) {
      res.status(400).json({ error: 'معرّف الكتاب غير صالح.' });
      return;
    }

    const existing = readMergedBooks().find((b) => b.id === id);
    if (!existing) {
      res.status(404).json({ error: 'الكتاب غير موجود على الخادم.' });
      return;
    }

    const body = (req.body ?? {}) as Partial<ServerBookMeta> & { clearStructure?: boolean };
    const updated = upsertBookMeta(
      {
        ...existing,
        name: typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 140) : existing.name,
        bookType: body.bookType === 'cahier' || body.bookType === 'livre' ? body.bookType : existing.bookType,
        fileName: typeof body.fileName === 'string' && body.fileName.trim() ? body.fileName.trim().slice(0, 180) : existing.fileName,
        pageCount: typeof body.pageCount === 'number' && Number.isFinite(body.pageCount) && body.pageCount >= 1
          ? Math.floor(body.pageCount)
          : existing.pageCount,
        units: body.clearStructure
          ? undefined
          : Array.isArray(body.units)
          ? body.units
          : existing.units,
        lessons: body.clearStructure
          ? undefined
          : Array.isArray(body.lessons)
          ? body.lessons
          : existing.lessons,
      },
      !body.clearStructure,
    );

    res.json({ book: updated });
  } catch (error) {
    console.error('Error updating /api/books/:id:', error);
    res.status(500).json({ error: 'تعذر تحديث بيانات الكتاب على الخادم.' });
  }
});

app.get('/api/books/:id/file', (req: Request, res: Response) => {
  try {
    const id = req.params.id;
    const pdfPath = resolveAnyBookPdfPath(id);
    if (!pdfPath) {
      res.status(404).json({ error: 'ملف الكتاب غير موجود على الخادم.' });
      return;
    }

    const stat = fs.statSync(pdfPath);
    const total = stat.size;
    const range = req.headers.range;

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Disposition', `inline; filename="${id}.pdf"`);
    res.setHeader('Cache-Control', 'public, max-age=3600');

    if (range) {
      const match = /bytes=(\d+)-(\d*)/.exec(range);
      if (match) {
        const start = parseInt(match[1], 10);
        const end = match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;
        if (start >= 0 && start <= end && end < total) {
          res.status(206);
          res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
          res.setHeader('Content-Length', String(end - start + 1));
          fs.createReadStream(pdfPath, { start, end }).pipe(res);
          return;
        }
      }
    }

    res.setHeader('Content-Length', String(total));
    fs.createReadStream(pdfPath).pipe(res);
  } catch (error) {
    console.error('Error serving /api/books/:id/file:', error);
    res.status(500).json({ error: 'تعذر قراءة ملف الكتاب من الخادم.' });
  }
});

app.delete('/api/books/:id', (req: Request, res: Response) => {
  try {
    const id = req.params.id;
    const pdfPath = resolveBookPdfPath(id);
    if (!pdfPath) {
      res.status(400).json({ error: 'معرّف الكتاب غير صالح.' });
      return;
    }

    const list = readBooksIndex();
    const filtered = list.filter((b) => b.id !== id);
    writeBooksIndex(filtered);

    if (fs.existsSync(pdfPath)) {
      fs.unlinkSync(pdfPath);
    }

    const isBundled = readBundledBooksIndex().some((b) => b.id === id);
    if (isBundled) {
      const deletedIds = readDeletedBookIds();
      deletedIds.add(id);
      writeDeletedBookIds(deletedIds);
    }

    res.json({ ok: true });
  } catch (error) {
    console.error('Error deleting /api/books/:id:', error);
    res.status(500).json({ error: 'تعذر حذف الكتاب من الخادم.' });
  }
});

app.post('/api/tts', async (req: Request, res: Response) => {
  try {
    const { text, mode, speed } = req.body ?? {};
    const cleanText = typeof text === 'string' ? text.trim().slice(0, 2500) : '';
    if (!cleanText) {
      res.status(400).json({ error: 'لا يوجد نص صالح للنطق الصوتي.' });
      return;
    }

    const playbackMode = mode === 'full' ? 'full' : 'french';
    const speechSpeed = speed === 'slow' ? 'slow' : 'normal';

    const stylePrompt =
      playbackMode === 'french'
        ? speechSpeed === 'slow'
          ? 'Native Metropolitan French speaker from France (fr-FR), warm, calm, patient primary school teacher speaking slowly and clearly for a 9-year-old learner. Articulate every syllable cleanly with authentic French phonetics: crisp distinction between u and ou, é and è, nasal vowels an, on, in, s and z, ch and j; strictly respect silent final letters, natural French liaisons, and natural French prosody with gentle pauses between phrases. Zero English or Arabic accent.'
          : 'Native Metropolitan French speaker from France (fr-FR), warm, calm, clear primary school teacher. Speak standard French from France at a natural pedagogical pace with authentic French phonetics: clear distinction between u and ou, é and è, nasal vowels an, on, in, s and z, ch and j; strictly respect silent final letters, natural French liaisons, and natural French intonation. Zero English or Arabic accent.'
        : speechSpeed === 'slow'
          ? 'Warm, patient bilingual teacher speaking slowly and clearly for a 9-year-old student: clear Modern Standard Arabic (العربية الفصحى المبسطة) for Arabic parts with zero dialect, switching smoothly to slow, crystal-clear native Metropolitan French (fr-FR) with authentic French phonetics, liaison, and silent final letters for all French words and sentences.'
          : 'Warm, calm, patient bilingual teacher speaking clear Modern Standard Arabic (العربية الفصحى المبسطة) for Arabic explanations with zero dialect, and switching seamlessly to authentic native Metropolitan French (fr-FR) with proper French phonetics, liaison, and natural intonation for all French words and sentences.';

    const ttsAi = getTtsGeminiClient();
    const response = await withRetry(() =>
      ttsAi.models.generateContent({
        model: TTS_MODEL_NAME,
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: cleanText,
                speechMetadata: {
                  style: stylePrompt,
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: TTS_VOICE_NAME },
            },
          },
        },
      }),
    );

    const base64Audio =
      response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

    if (!base64Audio) {
      res.status(502).json({ error: 'تعذر توليد الصوت الفرنسي حاليًا. حاول مرة أخرى.' });
      return;
    }

    res.json({
      audioBase64: base64Audio,
      mimeType: 'audio/wav',
      voiceName: TTS_VOICE_NAME,
    });
  } catch (error) {
    console.error('Error in /api/tts:', error);
    sendMappedError(res, error);
  }
});

app.post('/api/analyze-page', async (req: Request, res: Response) => {
  try {
    const {
      subject,
      bookType,
      bookName,
      pageNumber,
      printedPageNumber,
      sourceType,
      imageBase64,
      imageMimeType,
      textContent,
    } = req.body ?? {};

    if (subject && subject !== 'french') {
      res.status(400).json({ error: 'هذا التطبيق مخصص لمادة اللغة الفرنسية للسنة الرابعة ابتدائي فقط.' });
      return;
    }

    const cleanBookName = typeof bookName === 'string' ? bookName.slice(0, 120).trim() : '';
    const cleanPageNum = typeof pageNumber === 'number' || typeof pageNumber === 'string' ? String(pageNumber).slice(0, 20) : '';
    const cleanPrintedPage = typeof printedPageNumber === 'string' ? printedPageNumber.slice(0, 20).trim() : '';

    const hasImage = typeof imageBase64 === 'string' && imageBase64.length > 0;
    const hasText = typeof textContent === 'string' && textContent.trim().length > 0;

    if (!hasImage && !hasText) {
      res.status(400).json({ error: 'يرجى إرسال صورة الصفحة أو نص النشاط للتحليل.' });
      return;
    }

    if (hasImage) {
      const mime = typeof imageMimeType === 'string' ? imageMimeType : 'image/jpeg';
      if (!ALLOWED_IMAGE_MIMES.has(mime)) {
        res.status(400).json({ error: 'نوع الصورة غير مدعوم. يرجى استخدام صورة بصيغة JPG أو PNG أو WebP.' });
        return;
      }
      if (imageBase64.length > 8_500_000) {
        res.status(400).json({ error: 'حجم الصورة كبير جدًا. يرجى اختيار صورة أصغر.' });
        return;
      }
    }

    const ai = getGeminiClient();

    const parts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> = [];
    if (hasImage) {
      parts.push({
        inlineData: {
          mimeType: typeof imageMimeType === 'string' ? imageMimeType : 'image/jpeg',
          data: imageBase64,
        },
      });
    }

    const isCahierBook = bookType === 'cahier';

    const contextLines = [
      'المادة: اللغة الفرنسية — السنة الرابعة ابتدائي (9–10 سنوات)',
      isCahierBook ? 'نوع الكتاب: كراس النشاطات / كتاب التمارين (استخراج الأنشطة من رقم الصفحة المحدد فقط)' : '',
      cleanBookName ? `اسم الكتاب: ${cleanBookName}` : '',
      cleanPageNum ? `رقم الصفحة في الملف: ${cleanPageNum}` : '',
      cleanPrintedPage ? `رقم الصفحة المطبوع المذكور من التلميذ: ${cleanPrintedPage}` : '',
      sourceType === 'text' ? `النص المُلصق من التلميذ:\n${String(textContent).slice(0, 6000)}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const isLivreBook = bookType === 'livre';

    parts.push({
      text: isCahierBook
        ? `${contextLines}\n\nحلّل هذه الصفحة من كراس النشاطات فقط بدقة، واستخرج التمارين والأنشطة الظاهرة فيها بنفس ترتيبها في الصفحة بصيغة JSON، دون استخراج أسماء دروس أو وحدات أو شروحات.`
        : isLivreBook
        ? `${contextLines}\n\nحلّل هذه الصفحة من كتاب الدروس فقط بدقة، واستخرج الدروس والمفاهيم والقواعد الظاهرة فيها بصيغة JSON. لا تستخرج أسئلة تمارين من كتاب الدروس.`
        : `${contextLines}\n\nحلّل المحتوى بدقة واستخرج قائمة الأنشطة والتمارين الظاهرة فيه بنفس ترتيبها فقط بصيغة JSON حسب المخطط المطلوب.`,
    });

    const systemInstruction = isCahierBook
      ? `أنت محلّل صفحات كراس النشاطات (كتاب التمارين) للغة الفرنسية للسنة الرابعة ابتدائي (9–10 سنوات).
القواعد الصارمة:
1. اعتمد على رقم الصفحة المرفق فقط واستخرج التمارين والأنشطة الظاهرة في هذه الصفحة فقط وبنفس ترتيبها في الصفحة.
2. لا تستخرج أسماء الدروس أو عناوين الوحدات (Unités / Leçons)، ولا تخلط مع كتاب الدروس، ولا تخترع أبدًا أي تمرين أو رقم غير موجود.
3. لكل نشاط أو تمرين حدد:
   - number: رقم النشاط أو التمرين كما هو في الصفحة (مثل: "1"، "2"، "Activité 1")، أو "—" إن لم يكن مرقّمًا.
   - title: عنوان التمرين أو نص التعليمة المختصر كما ورد (بالفرنسية مع توضيح بسيط بالعربية إن لزم).
   - firstLine: أول سطر من نص التمرين كما هو تقريبًا (بحد أقصى 120 حرفًا).
   - type: يجب أن يكون واحدًا فقط من هاتين القيمتين حرفيًا: "نشاط" أو "تمرين".
4. إذا كانت الصفحة غير مقروءة أو ضبابية أو فارغة، اجعل readable = false واكتب سببًا لطيفًا بالعربية في unreadableReason يطلب صورة أوضح أو رقم صفحة صحيحًا، واجعل activities مصفوفة فارغة [].
5. حاول رصد رقم الصفحة المطبوع أسفل أو أعلى الصفحة إن ظهر في printedPageDetected.`
      : isLivreBook
      ? `أنت محلّل صفحات كتاب الدروس (Livre) للغة الفرنسية للسنة الرابعة ابتدائي (9–10 سنوات).
القواعد الصارمة:
1. استخرج فقط الدروس والمفاهيم والقواعد الموجودة فعلاً في هذه الصفحة من كتاب الدروس.
2. لا تستخدم كتاب الدروس كمصدر لاستخراج أسئلة التمارين، ولا تخلطه مع كراس النشاطات، ولا تخترع أبدًا أي عنوان أو نص غير موجود.
3. لكل عنصر حدد:
   - number: رقم الدرس أو القسم كما هو في الكتاب، أو "—" إن لم يكن مرقّمًا.
   - title: عنوان الدرس أو القاعدة كما ورد (بالفرنسية مع توضيح بسيط بالعربية إن لزم).
   - firstLine: أول سطر من محتوى الدرس أو القاعدة كما هو تقريبًا (بحد أقصى 120 حرفًا).
   - type: يجب أن يكون القيمة "درس" فقط.
4. إذا كانت الصفحة غير مقروءة أو ضبابية أو فارغة، اجعل readable = false واكتب سببًا لطيفًا بالعربية في unreadableReason، واجعل activities مصفوفة فارغة [].
5. حاول رصد رقم الصفحة المطبوع أسفل أو أعلى الصفحة إن ظهر في printedPageDetected.`
      : `أنت محلّل صفحات وأنشطة اللغة الفرنسية للسنة الرابعة ابتدائي (9–10 سنوات).
القواعد الصارمة:
1. استخرج فقط الدروس والأنشطة والتمارين الموجودة فعلاً في الصفحة أو النص المرسل وبنفس ترتيبها.
2. لا تخترع أبدًا أي نشاط أو رقم أو نص غير موجود.
3. لكل عنصر حدد:
   - number: رقم النشاط كما هو في النص أو الصورة (مثل: "1"، "2"، "Activité 1")، أو "—" إن لم يكن مرقّمًا.
   - title: عنوان النشاط أو التمرين المختصر كما ورد (بالفرنسية مع توضيح بسيط بالعربية إن لزم).
   - firstLine: أول سطر من نص النشاط كما هو تقريبًا (بحد أقصى 120 حرفًا).
   - type: يجب أن يكون واحدًا فقط من هذه القيم الثلاث حرفيًا: "درس" أو "نشاط" أو "تمرين".
4. إذا كانت الصفحة أو الصورة غير مقروءة أو ضبابية أو فارغة أو لا يمكن قراءة نص التمارين فيها بوضوح، اجعل readable = false واكتب سببًا لطيفًا بالعربية في unreadableReason يطلب صورة أوضح أو لصق النص يدويًا، واجعل activities مصفوفة فارغة [].
5. حاول رصد رقم الصفحة المطبوع أسفل أو أعلى الصفحة إن ظهر في printedPageDetected.`;

    const response = await generateWithModelFallback((model) =>
      ai.models.generateContent({
        model,
        contents: { parts },
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              readable: {
                type: Type.BOOLEAN,
                description: 'هل المحتوى واضح ومقروء بما يكفي لاستخراج الأنشطة؟',
              },
              unreadableReason: {
                type: Type.STRING,
                description: 'سبب تعذر القراءة بالعربية المبسطة إن كان readable يساوي false',
              },
              printedPageDetected: {
                type: Type.STRING,
                description: 'رقم الصفحة المطبوع الظاهر في الورقة إن وجد',
              },
              activities: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    number: { type: Type.STRING },
                    title: { type: Type.STRING },
                    firstLine: { type: Type.STRING },
                    type: { type: Type.STRING },
                  },
                  required: ['number', 'title', 'firstLine', 'type'],
                },
              },
            },
            required: ['readable', 'activities'],
          },
        },
      }),
    );

    const rawText = (response.text ?? '{}')
      .trim()
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```\s*$/i, '')
      .trim();
    const parsed = JSON.parse(rawText || '{}') as {
      readable?: boolean;
      unreadableReason?: string;
      printedPageDetected?: string;
      activities?: Array<{
        number?: string;
        title?: string;
        firstLine?: string;
        type?: string;
      }>;
    };

    const allowedTypes = isCahierBook
      ? new Set(['نشاط', 'تمرين'])
      : isLivreBook
      ? new Set(['درس'])
      : new Set(['درس', 'نشاط', 'تمرين']);
    const normalizedActivities = Array.isArray(parsed.activities)
      ? parsed.activities.slice(0, 20).map((item, idx) => {
          const itemType = typeof item.type === 'string' && allowedTypes.has(item.type.trim())
            ? (item.type.trim() as 'درس' | 'نشاط' | 'تمرين')
            : isLivreBook
            ? 'درس'
            : 'نشاط';
          return {
            id: `act-${idx + 1}`,
            number: typeof item.number === 'string' && item.number.trim() ? item.number.trim() : '—',
            title: typeof item.title === 'string' && item.title.trim() ? item.title.trim() : `نشاط ${idx + 1}`,
            firstLine: typeof item.firstLine === 'string' ? item.firstLine.trim() : '',
            type: itemType,
          };
        })
      : [];

    res.json({
      readable: parsed.readable !== false,
      unreadableReason: parsed.unreadableReason || undefined,
      printedPageDetected: parsed.printedPageDetected || undefined,
      activities: normalizedActivities,
    });
  } catch (error) {
    console.error('Error in /api/analyze-page:', error);
    sendMappedError(res, error);
  }
});

app.post('/api/extract-lessons', async (req: Request, res: Response) => {
  try {
    const { bookName, totalPages, outlineLessons, pageTexts, tocImages } = req.body ?? {};
    const cleanBookName = typeof bookName === 'string' ? bookName.slice(0, 120).trim() : 'كتاب الدروس';
    const maxPage = typeof totalPages === 'number' && totalPages > 0 ? totalPages : 200;

    const hasOutline = Array.isArray(outlineLessons) && outlineLessons.length > 0;
    const hasTexts = Array.isArray(pageTexts) && pageTexts.length > 0;
    const hasImages = Array.isArray(tocImages) && tocImages.length > 0;

    if (!hasOutline && !hasTexts && !hasImages) {
      res.status(400).json({ error: 'لا يوجد محتوى أو صور فهرس كافية لاستخراج الدروس من هذا الكتاب.' });
      return;
    }

    const ai = getGeminiClient();
    const parts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> = [];

    if (hasImages) {
      for (const img of tocImages.slice(0, 4)) {
        if (img && typeof img.base64 === 'string' && img.base64.length > 0) {
          const mime = typeof img.mimeType === 'string' && ALLOWED_IMAGE_MIMES.has(img.mimeType)
            ? img.mimeType
            : 'image/jpeg';
          parts.push({ inlineData: { mimeType: mime, data: img.base64 } });
        }
      }
    }

    const outlineSnippet = hasOutline
      ? `فهرس PDF الداخلي:\n${outlineLessons.slice(0, 40).map((l: { number?: string; title?: string; pageNumber?: number }) => `- (${l.pageNumber || 1}) ${l.title || ''}`).join('\n')}`
      : '';

    const textSnippet = hasTexts
      ? `نصوص الصفحات المستخرجة:\n${pageTexts.slice(0, 35).map((p: { pageNumber?: number; text?: string }) => `[صفحة ${p.pageNumber}]: ${String(p.text || '').slice(0, 500)}`).join('\n')}`
      : '';

    parts.push({
      text: `كتاب الدروس: ${cleanBookName} (عدد الصفحات: ${maxPage})\n\n${outlineSnippet}\n\n${textSnippet}\n\nاستخرج أولًا قائمة الوحدات التعليمية (Unités / Projets / Modules) الموجودة في فهرس الكتاب بنفس أسمائها وترتيبها الدقيق، ثم استخرج عناوين الدروس الظاهرة فعليًا بصيغة JSON.`,
    });

    const systemInstruction = `أنت مستخرج فهارس ووحدات وعناوين دروس كتب اللغة الفرنسية للسنة الرابعة ابتدائي.
القواعد الصارمة:
1. استخرج فقط الوحدات التعليمية (مثل: Unité 1، Unité 2، Projet 1، الثيمات أو الأبواب) وعناوين الدروس الموجودة فعلاً في الفهرس أو نصوص الصفحات أو الصور المرفقة.
2. اعرض الوحدات بنفس أسمائها وترتيبها الدقيق كما وردت في الكتاب، ولا تخترع أبدًا أي وحدة أو درس أو عنوان أو رقم صفحة غير موجود.
3. لكل وحدة في units حدد:
   - number: رقم الوحدة كما ورد (مثل: "1"، "2"، "Unité 1").
   - title: اسم الوحدة الدقيق كما هو في الكتاب دون تغيير أو اختراع.
   - pageNumber: رقم صفحة بداية الوحدة في الملف (عدد صحيح بين 1 و ${maxPage}).
4. لكل درس في lessons حدد:
   - number: رقم الدرس كما ورد (مثل: "1"، "2").
   - title: عنوان الدرس كما هو في الكتاب بالفرنسية (مع توضيح قصير بالعربية إن أفاد التلميذ).
   - pageNumber: رقم الصفحة الصحيح في الملف (عدد صحيح بين 1 و ${maxPage}).
   - unitNumber: رقم الوحدة التي ينتمي إليها الدرس إن كان واضحًا.
   - summary: وصف مختصر من سطر واحد للدرس (اختياري).
5. إذا لم يظهر أي عنوان وحدة أو درس واضح في المحتوى المرفق، أعد مصفوفة فارغة [] دون تخمين أو اختراع.`;

    const extractionKey = `${cleanBookName}|${maxPage}|${hasOutline ? outlineLessons.length : 0}|${hasTexts ? pageTexts.length : 0}|${hasImages ? tocImages.length : 0}`;
    let extractionPromise = inFlightExtractions.get(extractionKey);

    if (!extractionPromise) {
      extractionPromise = (async () => {
        const response = await generateWithModelFallback((model) =>
          ai.models.generateContent({
            model,
            contents: { parts },
            config: {
              systemInstruction,
              thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  units: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        number: { type: Type.STRING },
                        title: { type: Type.STRING },
                        pageNumber: { type: Type.INTEGER },
                      },
                      required: ['number', 'title', 'pageNumber'],
                    },
                  },
                  lessons: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        number: { type: Type.STRING },
                        title: { type: Type.STRING },
                        pageNumber: { type: Type.INTEGER },
                        unitNumber: { type: Type.STRING },
                        summary: { type: Type.STRING },
                      },
                      required: ['number', 'title', 'pageNumber'],
                    },
                  },
                },
                required: ['units', 'lessons'],
              },
            },
          }),
        );

        const rawText = (response.text ?? '{}')
          .trim()
          .replace(/^```(?:json)?\s*/i, '')
          .replace(/```\s*$/i, '')
          .trim();
        const parsed = JSON.parse(rawText || '{}') as {
          units?: Array<{ number?: string; title?: string; pageNumber?: number }>;
          lessons?: Array<{
            number?: string;
            title?: string;
            pageNumber?: number;
            unitNumber?: string;
            summary?: string;
          }>;
        };

        const units = Array.isArray(parsed.units)
          ? parsed.units
              .slice(0, 25)
              .filter((item) => typeof item.title === 'string' && item.title.trim().length > 0)
              .map((item, idx) => ({
                id: `unit-${idx + 1}`,
                number:
                  typeof item.number === 'string' && item.number.trim()
                    ? item.number.trim()
                    : String(idx + 1),
                title: item.title!.trim(),
                pageNumber:
                  typeof item.pageNumber === 'number' && Number.isFinite(item.pageNumber)
                    ? Math.min(maxPage, Math.max(1, Math.round(item.pageNumber)))
                    : 1,
              }))
          : [];

        const lessons = Array.isArray(parsed.lessons)
          ? parsed.lessons
              .slice(0, 35)
              .filter((item) => typeof item.title === 'string' && item.title.trim().length > 0)
              .map((item, idx) => ({
                id: `lesson-${idx + 1}`,
                number:
                  typeof item.number === 'string' && item.number.trim()
                    ? item.number.trim()
                    : String(idx + 1),
                title: item.title!.trim(),
                pageNumber:
                  typeof item.pageNumber === 'number' && Number.isFinite(item.pageNumber)
                    ? Math.min(maxPage, Math.max(1, Math.round(item.pageNumber)))
                    : 1,
                unitNumber:
                  typeof item.unitNumber === 'string' && item.unitNumber.trim()
                    ? item.unitNumber.trim()
                    : undefined,
                summary: typeof item.summary === 'string' ? item.summary.trim() : undefined,
              }))
          : [];

        return { units, lessons };
      })().finally(() => {
        inFlightExtractions.delete(extractionKey);
      });

      inFlightExtractions.set(extractionKey, extractionPromise);
    }

    const result = await extractionPromise;
    res.json(result);
  } catch (error) {
    console.error('Error in /api/extract-lessons:', error);
    sendMappedError(res, error);
  }
});

app.post('/api/tutor', async (req: Request, res: Response) => {
  try {
    const {
      subject,
      bookName,
      bookType,
      pageNumber,
      printedPageNumber,
      selectedUnit,
      selectedLesson,
      selectedActivity,
      mode,
      actionType,
      userMessage,
      history,
      imageBase64,
      imageMimeType,
      textContent,
      livreReference,
    } = req.body ?? {};

    if (subject && subject !== 'french') {
      res.status(400).json({ error: 'هذا التطبيق مخصص لمادة اللغة الفرنسية للسنة الرابعة ابتدائي فقط.' });
      return;
    }

    if (mode !== 'explain' && mode !== 'step_by_step') {
      res.status(400).json({ error: 'يرجى اختيار طريقة التعلم (شرح أو حل خطوة بخطوة).' });
      return;
    }

    const hasImage = typeof imageBase64 === 'string' && imageBase64.length > 0;
    const hasText = typeof textContent === 'string' && textContent.trim().length > 0;
    const hasLesson = Boolean(selectedLesson && typeof selectedLesson.title === 'string' && selectedLesson.title.trim());

    if (!hasImage && !hasText && !hasLesson) {
      res.status(400).json({ error: 'يرجى اختيار درس أو صفحة أو إرفاق نص للمتابعة.' });
      return;
    }

    if (hasImage) {
      const mime = typeof imageMimeType === 'string' ? imageMimeType : 'image/jpeg';
      if (!ALLOWED_IMAGE_MIMES.has(mime)) {
        res.status(400).json({ error: 'صيغة الصورة المرفقة غير صالحة.' });
        return;
      }
      if (imageBase64.length > 8_500_000) {
        res.status(400).json({ error: 'حجم الصورة كبير جدًا.' });
        return;
      }
    }

    const refObj = livreReference && typeof livreReference === 'object' ? (livreReference as {
      livreAvailable?: boolean;
      livreBookName?: string;
      referenceFound?: boolean;
      matchedUnitTitle?: string;
      matchedLessonTitle?: string;
      matchedPageNumber?: number;
      livrePageText?: string;
      livreImageBase64?: string;
      livreImageMimeType?: string;
      lessonCatalog?: Array<{ number?: string; title?: string; pageNumber?: number; unitTitle?: string }>;
    }) : null;

    const hasLivreRefImage =
      bookType !== 'livre' &&
      Boolean(
        refObj?.livreImageBase64 &&
          typeof refObj.livreImageBase64 === 'string' &&
          refObj.livreImageBase64.length > 0 &&
          refObj.livreImageBase64.length <= 6_500_000 &&
          (!refObj.livreImageMimeType || ALLOWED_IMAGE_MIMES.has(refObj.livreImageMimeType)),
      );
    const hasLivreRefText =
      bookType !== 'livre' &&
      Boolean(refObj?.livrePageText && typeof refObj.livrePageText === 'string' && refObj.livrePageText.trim().length > 0);
    const livreAvailable = Boolean(refObj?.livreAvailable);
    const livreReferenceFound = Boolean(refObj?.referenceFound && (hasLivreRefImage || hasLivreRefText));
    const livreRefName =
      typeof refObj?.livreBookName === 'string' && refObj.livreBookName.trim()
        ? refObj.livreBookName.trim().slice(0, 120)
        : 'كتاب الدروس';
    const livreCatalogText =
      Array.isArray(refObj?.lessonCatalog) && refObj.lessonCatalog.length > 0
        ? refObj.lessonCatalog
            .slice(0, 20)
            .filter((l) => l && typeof l.title === 'string' && l.title.trim())
            .map((l) => `- ص ${l.pageNumber || '?'}: ${l.title!.trim()}${l.unitTitle ? ` (${l.unitTitle})` : ''}`)
            .join('\n')
        : '';

    const frenchPrompt = loadFrenchPrompt() || `اسم الشخصية: معلّم الفرنسية الذكي – السنة الرابعة ابتدائي.
أنت معلّم لغة فرنسية صبور ومتخصص لتلاميذ السنة الرابعة ابتدائي (9–10 سنوات) وفق البرنامج الجزائري. اشرح بالعربية الفصحى المبسطة فقط دون عامية، قدّم فكرة واحدة في كل مرة، اكتب الفرنسية بإملاء سليم دون تهجئة عربية، التزم بالكتاب والأنشطة المرفقة ولا تخترع، اتبع التسلسل التعليمي، وضّح سبب الخطأ بلطف مع مثال مشابه وفرصة ثانية، واحمِ خصوصية التلميذ.`;

    const cleanBook = typeof bookName === 'string' && bookName.trim() ? bookName.trim().slice(0, 120) : 'غير محدد (نص أو صورة مباشرة)';
    const cleanBookType = bookType === 'cahier' ? 'كتاب النشاطات (Cahier d’activités)' : bookType === 'livre' ? 'كتاب الدروس (Livre)' : 'مصدر مباشر';
    const cleanPage = pageNumber ? String(pageNumber).slice(0, 20) : 'غير محددة';
    const cleanPrintedPage = typeof printedPageNumber === 'string' && printedPageNumber.trim() ? printedPageNumber.trim().slice(0, 20) : '';

    const hasUnit = Boolean(selectedUnit && typeof selectedUnit.title === 'string' && selectedUnit.title.trim());
    const unitDesc = hasUnit
      ? `الوحدة ${selectedUnit.number || ''}: ${selectedUnit.title}${selectedUnit.pageNumber ? ` (صفحة ${selectedUnit.pageNumber})` : ''}`
      : '';

    const lessonDesc = hasLesson
      ? `الدرس ${selectedLesson.number || ''}: ${selectedLesson.title}${selectedLesson.pageNumber ? ` (صفحة ${selectedLesson.pageNumber})` : ''}`
      : '';

    const activityDesc = selectedActivity?.isWholePage
      ? 'كل الصفحة المختارة'
      : selectedActivity?.title
      ? `النوع: ${selectedActivity?.type || 'نشاط'} | الرقم: ${selectedActivity?.number || '—'} | العنوان: ${selectedActivity?.title || ''} | أول سطر: ${selectedActivity?.firstLine || ''}`
      : lessonDesc || unitDesc || 'المحتوى المختار';

    const priorHistory = Array.isArray(history) ? history.slice(-16) : [];
    let consecutiveNeedsHelp = 0;
    for (let i = priorHistory.length - 1; i >= 0; i--) {
      const entry = priorHistory[i];
      if (!entry || entry.role !== 'model') continue;
      if (
        entry.comprehensionStatus === 'needs_reexplain' ||
        entry.comprehensionStatus === 'needs_example'
      ) {
        consecutiveNeedsHelp += 1;
      } else {
        break;
      }
    }

    const livreReferenceStatusNote =
      bookType === 'livre'
        ? ''
        : livreReferenceFound
        ? `\nحالة المرجع من كتاب الدروس: متوفر ومقروء فعليًا (${livreRefName}${refObj?.matchedUnitTitle ? ` — ${refObj.matchedUnitTitle}` : ''}${refObj?.matchedLessonTitle ? ` — الدرس: ${refObj.matchedLessonTitle}` : ''}${refObj?.matchedPageNumber ? ` — صفحة ${refObj.matchedPageNumber}` : ''}). التزم بما ورد فيه لشرح القاعدة ولا تخترع محتوى من خارجه.`
        : livreAvailable
        ? `\nحالة المرجع من كتاب الدروس: ملف «${livreRefName}» موجود في المكتبة، لكن لم يُعثر تلقائيًا على الصفحة المطابقة لهذا التمرين داخله.${livreCatalogText ? `\nقائمة الدروس المستخرجة فعليًا من كتاب الدروس:\n${livreCatalogText}` : ''}\nصرّح بأمانة أنك لم تعثر على صفحة الدرس المطابقة في كتاب الدروس المرفوع ولا تخمّن رقم صفحة أو تقتبس نصًا غير موجود، ثم حلّ التمرين الظاهر في كراس النشاطات بدقة مع شرح القاعدة التربوية المناسبة.`
        : `\nحالة المرجع من كتاب الدروس: ملف كتاب الدروس غير مرفوع حاليًا في مكتبة التطبيق. صرّح بذلك بوضوح في بداية ردّك ولا تدّعِ أنك قرأت صفحة من كتاب الدروس أو تخمّن رقم صفحة، ثم اقرأ التمرين المرفق من كراس النشاطات بدقة وحلّه كاملًا مع شرح مبسط لكل إجابة.`;

    const modeRule =
      bookType === 'livre' && mode === 'explain'
        ? `الوضع الحالي: «شرح الدرس» (المصدر الأساسي والوحيد: كتاب الدروس — Livre).
التزم التزامًا صارمًا بالتالي:
- اعتمد فقط على صفحة كتاب الدروس المرفقة، واستخدم مصطلحات الكتاب وأمثلته كما هي دون استبدالها بمحتوى عشوائي من الإنترنت.
- لا تستخدم كتاب الدروس لاستخراج أسئلة تمارين ولا تخلطه مع كراس النشاطات.
- قدّم شرحًا مبسطًا ومناسبًا لمستوى السنة الرابعة ابتدائي:
  1) عنوان الدرس بالفرنسية ومعناه بالعربية الفصحى المبسطة.
  2) الهدف من الدرس بعبارة قصيرة وواضحة.
  3) شرح القاعدة والمفاهيم الأساسية خطوة خطوة بلغة مبسطة مع أمثلة تطبيقية من الكتاب قبل الانتقال إلى أي تمرين.
  4) في الختام اطرح سؤال فهم بسيطًا واحدًا لتثبيت المعلومة.
- إذا لم تجد القاعدة أو كانت الصفحة غير واضحة أو ناقصة، صرّح بذلك بوضوح ولا تخمّن.`
        : mode === 'explain'
        ? `الوضع الحالي: «اشرح الدرس / المفهوم».
التزم بمصدر الشرح المرفق فقط دون خلط بين كتاب الدروس وكراس النشاطات، وقدّم شرحًا مبسطًا للقاعدة مع أمثلة تطبيقية مناسبة لمستوى السنة الرابعة ابتدائي قبل الانتقال إلى التمارين. إذا لم تكن القاعدة أو الصفحة مرفقة بوضوح، صرّح بذلك ولا تخمّن.${livreReferenceStatusNote}`
        : `الوضع الحالي: «حل التمرين كاملًا مع الشرح» (المصدر الأساسي للتمارين: كراس النشاطات — Cahier d’activités، والمرجع الأساسي للقاعدة: كتاب الدروس — Livre).
التزم التزامًا صارمًا بالتسلسل والضوابط الآتية:
1) حدّد الدرس والقاعدة المرتبطة بالتمرين.
2) ارجع إلى كتاب الدروس المرفق لفهم القاعدة (وإن لم يكن متوفرًا أو لم تُعثر على الصفحة المطابقة، صرّح بذلك بأمانة دون تخمين أو اختراع رقم صفحة).
3) طبّق القاعدة على أسئلة كراس النشاطات المقروءة فعليًا من الصفحة المرفقة فقط.
4) اقرأ نص التمرين بدقة وحلّه كاملًا مع الحفاظ على نفس ترتيب الأسئلة كما وردت في كراس النشاطات، وقدّم الإجابة الصحيحة مع شرح تعليمي مبسط لكل إجابة حتى يفهم التلميذ طريقة الحل وليس الإجابة فقط.
- لا تخترع أي سؤال أو فرع أو إجابة غير موجودة في الصفحة المرفقة، ولا تستعمل كراس النشاطات كمصدر لشرح الدروس بدل كتاب الدروس.${livreReferenceStatusNote}`;

    const repeatedDifficultyCue =
      consecutiveNeedsHelp >= 2
        ? `\n- تنبيه تربوي مهم: واجه التلميذ صعوبة متكررة في هذه النقطة (${consecutiveNeedsHelp} محاولات متتالية). يجب عليك الآن تغيير أسلوب الشرح تمامًا بدل تكرار نفس الجملة أو الصياغة: استخدم مقارنة واضحة، أو مثالًا ملموسًا من الحياة اليومية أو من صورة الصفحة المعروضة، أو لعبة اختيار بسيطة بين خيارين لمساعدته على الفهم.`
        : '';

    const systemInstruction = `${frenchPrompt}

توافق التطبيق الصوتي والمرجعي:
- يعرض التطبيق زر «استمع بالنطق الفرنسي» الذي ينطق الكلمات والجمل الفرنسية بصوت فرنسي أصلي من فرنسا (fr-FR) وبسرعة طبيعية أو بطيئة، وزر «استمع للشرح» الذي يقرأ ردّك كاملًا بنفس الصوت الموحّد؛ لذلك اكتب الكلمات والجمل الفرنسية صحيحة الإملاء وعلامات النطق (accents)، ولا تستخدم التهجئة العربية لنطق الكلمات الفرنسية أبدًا، ولا تدّعِ أبدًا أنك سمعت صوت التلميذ مباشرةً أو قيّمت نطقه صوتيًا.

نظام التحقق من فهم الطفل في مخرجات JSON:
- أرجع دائمًا كائن JSON يحتوي على حقلين:
  1) comprehensionStatus: اختر قيمة واحدة بدقة:
     - "initial": عند بدء شرح جديد أو تمرين جديد قبل استلام محاولة التلميذ.
     - "understood": إذا أجاب التلميذ إجابة صحيحة أو أظهر فهمًا واضحًا للمعلومة.
     - "needs_example": إذا احتاج التلميذ إلى مثال إضافي لتثبيت الفهم أو طلب «مثال آخر».
     - "needs_reexplain": إذا أخطأ التلميذ في الإجابة أو طلب «اشرح أكثر»؛ وفي هذه الحالة وضّح سبب الخطأ بالعربية الفصحى المبسطة، قدّم مثالًا مشابهًا، وامنحه فرصة ثانية للإجابة دون توبيخ.
     - "ready_for_challenge": إذا أتقن التلميذ الفكرة بسهولة وأصبح مستعدًا لتمرين أصعب قليلًا ضمن مستوى السنة الرابعة ابتدائي.
  2) reply: نص ردّك التربوي الكامل للتلميذ.

سياق الجلسة الحالية:
- المادة: اللغة الفرنسية — السنة الرابعة ابتدائي (9–10 سنوات)
- نوع الكتاب: ${cleanBookType}
- الكتاب / المصدر: ${cleanBook}${unitDesc ? `\n- الوحدة المختارة: ${unitDesc}` : ''}${lessonDesc ? `\n- الدرس المختار: ${lessonDesc}` : ''}
- رقم الصفحة في الملف: ${cleanPage}${cleanPrintedPage ? `\n- رقم الصفحة المطبوع: ${cleanPrintedPage}` : ''}
- النشاط المختار: ${activityDesc}
- ${modeRule}${repeatedDifficultyCue}`;

    const baseParts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> = [];
    if (hasLivreRefImage && refObj?.livreImageBase64) {
      baseParts.push({
        text: `--- المصدر الأول (للشرح والقاعدة فقط — كتاب الدروس: ${livreRefName}${refObj.matchedPageNumber ? `، صفحة ${refObj.matchedPageNumber}` : ''}${refObj.matchedLessonTitle ? `، الدرس: ${refObj.matchedLessonTitle}` : ''}) ---`,
      });
      baseParts.push({
        inlineData: {
          mimeType: refObj.livreImageMimeType || 'image/jpeg',
          data: refObj.livreImageBase64,
        },
      });
    }
    if (hasLivreRefText && refObj?.livrePageText) {
      baseParts.push({
        text: `نص مستخرج فعليًا من كتاب الدروس (${livreRefName}${refObj.matchedPageNumber ? `، صفحة ${refObj.matchedPageNumber}` : ''}):\n${refObj.livrePageText.slice(0, 3500)}\n--- نهاية مصدر كتاب الدروس ---`,
      });
    }
    if (hasImage) {
      baseParts.push({
        text:
          bookType === 'livre'
            ? `--- المصدر الوحيد للشرح (كتاب الدروس: ${cleanBook}، صفحة ${cleanPage}) ---`
            : `--- المصدر الأساسي للتمارين والأسئلة (كراس النشاطات: ${cleanBook}، صفحة ${cleanPage}) ---`,
      });
      baseParts.push({
        inlineData: {
          mimeType: typeof imageMimeType === 'string' ? imageMimeType : 'image/jpeg',
          data: imageBase64,
        },
      });
    }
    const sourceIntro = hasText
      ? `${bookType === 'livre' ? 'نص صفحة كتاب الدروس المرفق' : 'نص التمرين / الصفحة المرفقة'}:\n${String(textContent).slice(0, 6000)}\n\n`
      : hasImage
      ? bookType === 'livre'
        ? 'هذه صورة صفحة كتاب الدروس المرفقة.\n\n'
        : 'هذه صورة صفحة كراس النشاطات (التمارين) المرفقة.\n\n'
      : `الدرس المختار من كتاب الدروس: ${lessonDesc}\n\n`;

    const contents: Array<{ role: 'user' | 'model'; parts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> }> = [];

    const actionPromptMap: Record<string, string> = {
      start:
        bookType === 'livre' && mode === 'explain'
          ? `اشرح لي الدرس «${selectedLesson?.title || activityDesc}» بالاعتماد فقط على كتاب الدروس المرفق: قدّم عنوان الدرس ومعناه بالعربية الفصحى المبسطة وهدفه، ثم اشرح القاعدة والمفاهيم الأساسية بأمثلة تطبيقية من الكتاب قبل الانتقال إلى التمارين. إذا لم تكن القاعدة أو الصفحة واضحة، صرّح بذلك ولا تخمّن.`
          : mode === 'explain'
          ? 'اشرح لي هذا الدرس أو المفهوم شرحًا مبسطًا مناسبًا للسنة الرابعة ابتدائي مع توضيح القاعدة وأمثلة تطبيقية واضحة من المصدر المرفق فقط.'
          : 'اقرأ التمرين المحدد من كراس النشاطات بدقة، ثم التزم بالخطوات الأربع: (1) حدّد الدرس والقاعدة المرتبطة بالتمرين، (2) ارجع إلى كتاب الدروس لشرح القاعدة بإيجاز (أو صرّح بأمانة إن لم يكن الكتاب أو الصفحة متاحة)، (3) حلّ جميع أسئلة التمرين كاملةً بنفس ترتيبها في الصفحة دون اختراع أسئلة غير موجودة، (4) اشرح سبب كل إجابة بطريقة تعليمية مبسطة.',
      next_step: 'تابع معي الخطوة التالية أو السؤال التالي من نفس التمرين بوضوح وشرح مبسط.',
      hint: 'أعطني تلميحًا قصيرًا يساعدني على فهم القاعدة أو طريقة حل هذا السؤال من الدرس المرتبط.',
      rephrase: 'اشرح أكثر: وضّح لي القاعدة أو سبب الإجابة بطريقة وأسلوب مختلف وأبسط مع مثال واضح.',
      similar_exercise: 'أعطني مثالًا تطبيقيًا واحدًا قصيرًا مشابهًا على نفس القاعدة لأتدرب عليه.',
    };

    const currentTurnText =
      typeof actionType === 'string' && actionType in actionPromptMap
        ? actionPromptMap[actionType]
        : typeof userMessage === 'string' && userMessage.trim()
        ? userMessage.trim().slice(0, 1500)
        : 'تابع معي الخطوة التالية من فضلك.';

    if (priorHistory.length === 0) {
      contents.push({
        role: 'user',
        parts: [
          ...baseParts,
          { text: `${sourceIntro}النشاط المختار: ${activityDesc}\n\nطلب التلميذ: ${currentTurnText}` },
        ],
      });
    } else {
      const firstEntry = priorHistory[0];
      const firstUserText =
        firstEntry && firstEntry.role === 'user' && typeof firstEntry.text === 'string'
          ? firstEntry.text
          : `النشاط المختار: ${activityDesc}`;

      contents.push({
        role: 'user',
        parts: [...baseParts, { text: `${sourceIntro}${firstUserText}` }],
      });

      let lastRole: 'user' | 'model' = 'user';
      for (let i = 1; i < priorHistory.length; i++) {
        const entry = priorHistory[i];
        if (!entry || (entry.role !== 'user' && entry.role !== 'model') || typeof entry.text !== 'string') {
          continue;
        }
        // Avoid consecutive duplicate roles
        if (entry.role === lastRole) {
          contents[contents.length - 1].parts.push({ text: entry.text.slice(0, 2500) });
        } else {
          contents.push({
            role: entry.role,
            parts: [{ text: entry.text.slice(0, 2500) }],
          });
          lastRole = entry.role;
        }
      }

      if (lastRole === 'user') {
        contents[contents.length - 1].parts.push({ text: currentTurnText });
      } else {
        contents.push({
          role: 'user',
          parts: [{ text: currentTurnText }],
        });
      }
    }

    const ai = getGeminiClient();
    const response = await generateWithModelFallback((model) =>
      ai.models.generateContent({
        model,
        contents,
        config: {
          systemInstruction,
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              comprehensionStatus: {
                type: Type.STRING,
                description:
                  'تقييم حالة فهم التلميذ الحالية: initial أو understood أو needs_example أو needs_reexplain أو ready_for_challenge',
              },
              reply: {
                type: Type.STRING,
                description:
                  'رد المعلّم التربوي بالعربية الفصحى المبسطة مع الكلمات والجمل الفرنسية مضبوطة الإملاء',
              },
            },
            required: ['comprehensionStatus', 'reply'],
          },
        },
      }),
    );

    const rawText = (response.text ?? '').trim();
    const cleanedJson = rawText
      .replace(/^```(?:json)?\s*/i, '')
      .replace(/```\s*$/i, '')
      .trim();

    let reply = '';
    let comprehensionStatus: 'initial' | 'understood' | 'needs_example' | 'needs_reexplain' | 'ready_for_challenge' = 'initial';

    try {
      const parsed = JSON.parse(cleanedJson || '{}') as {
        comprehensionStatus?: string;
        reply?: string;
      };
      reply = typeof parsed.reply === 'string' ? parsed.reply.trim() : '';
      const allowedStatuses = new Set([
        'initial',
        'understood',
        'needs_example',
        'needs_reexplain',
        'ready_for_challenge',
      ]);
      if (
        typeof parsed.comprehensionStatus === 'string' &&
        allowedStatuses.has(parsed.comprehensionStatus.trim())
      ) {
        comprehensionStatus = parsed.comprehensionStatus.trim() as typeof comprehensionStatus;
      }
    } catch {
      reply = rawText;
    }

    if (!reply) {
      res.status(502).json({ error: 'لم يصل رد واضح من المعلّم. حاول الضغط مجددًا.' });
      return;
    }

    res.json({ reply, comprehensionStatus });
  } catch (error) {
    console.error('Error in /api/tutor:', error);
    sendMappedError(res, error);
  }
});

async function startServer() {
  // Never let unknown /api/* routes fall through to SPA HTML
  app.use('/api', (_req: Request, res: Response) => {
    res.status(404).json({ error: 'المسار المطلوب غير موجود.' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(
      express.static(distPath, {
        setHeaders(res, filePath) {
          if (filePath.endsWith('.mjs')) {
            res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          }
        },
      }),
    );
    // Return real 404 for missing static assets instead of HTML fallback
    app.use(['/assets', '/src/assets', '/books'], (_req: Request, res: Response) => {
      res.status(404).end();
    });
    const indexHtmlPath = path.join(distPath, 'index.html');
    app.get('*', (_req: Request, res: Response) => {
      if (!fs.existsSync(indexHtmlPath)) {
        res.status(503).send('التطبيق قيد البناء حاليًا. يرجى المحاولة بعد قليل.');
        return;
      }
      res.sendFile(indexHtmlPath, (err) => {
        if (err && !res.headersSent) {
          console.error('Error serving index.html:', err);
          res.status(500).send('تعذر تحميل واجهة التطبيق.');
        }
      });
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled promise rejection:', reason);
});

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
