import dotenv from 'dotenv';
dotenv.config();

import express, { type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;
const MODEL_NAME = 'gemini-4-hydrogen';
const TTS_MODEL_NAME = 'gemini-3.8-flash-lite-tts';
const TTS_VOICE_NAME = 'Kore';
const GEMINI_TIMEOUT_MS = 30_000;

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

function mapGeminiError(error: unknown): { status: number; message: string; code: string } {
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

  if (lower.includes('resource_exhausted') || statusProp === 429 || lower.includes('quota')) {
    return {
      status: 429,
      code: 'QUOTA_EXCEEDED',
      message: 'بلغ التطبيق الحد الأقصى المسموح به من الطلبات حاليًا. انتظر قليلاً ثم حاول مرة أخرى.',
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

async function withRetry<T>(fn: () => Promise<T>, retries = 1, delayMs = 700): Promise<T> {
  try {
    return await withTimeout(fn(), GEMINI_TIMEOUT_MS);
  } catch (err) {
    const msg = err instanceof Error ? err.message.toLowerCase() : '';
    const statusProp = (err as { status?: number })?.status;
    const isTransient =
      statusProp === 500 ||
      statusProp === 502 ||
      statusProp === 503 ||
      statusProp === 504 ||
      msg.includes('503') ||
      msg.includes('500') ||
      msg.includes('unavailable') ||
      msg.includes('econnreset');
    if (retries > 0 && isTransient) {
      await new Promise((r) => setTimeout(r, delayMs));
      return withRetry(fn, retries - 1, delayMs * 2);
    }
    throw err;
  }
}

const app = express();
app.use(express.json({ limit: '10mb' }));

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true });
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
    const mapped = mapGeminiError(error);
    res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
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

    parts.push({
      text: isCahierBook
        ? `${contextLines}\n\nحلّل هذه الصفحة فقط بدقة واستخرج التمارين والأنشطة الظاهرة فيها حسب رقم الصفحة فقط بصيغة JSON، دون استخراج أسماء دروس أو وحدات.`
        : `${contextLines}\n\nحلّل المحتوى بدقة واستخرج قائمة الدروس والأنشطة والتمارين الظاهرة فيه فقط بصيغة JSON حسب المخطط المطلوب.`,
    });

    const systemInstruction = isCahierBook
      ? `أنت محلّل صفحات كراس النشاطات (كتاب التمارين) للغة الفرنسية للسنة الرابعة ابتدائي (9–10 سنوات).
القواعد الصارمة:
1. اعتمد على رقم الصفحة المرفق فقط واستخرج التمارين والأنشطة الظاهرة في هذه الصفحة فقط.
2. لا تستخرج أسماء الدروس أو عناوين الوحدات (Unités / Leçons)، ولا تخترع أبدًا أي تمرين أو رقم غير موجود.
3. لكل نشاط أو تمرين حدد:
   - number: رقم النشاط أو التمرين كما هو في الصفحة (مثل: "1"، "2"، "Activité 1")، أو "—" إن لم يكن مرقّمًا.
   - title: عنوان التمرين أو نص التعليمة المختصر كما ورد (بالفرنسية مع توضيح بسيط بالعربية إن لزم).
   - firstLine: أول سطر من نص التمرين كما هو تقريبًا (بحد أقصى 120 حرفًا).
   - type: يجب أن يكون واحدًا فقط من هاتين القيمتين حرفيًا: "نشاط" أو "تمرين".
4. إذا كانت الصفحة غير مقروءة أو ضبابية أو فارغة، اجعل readable = false واكتب سببًا لطيفًا بالعربية في unreadableReason يطلب صورة أوضح أو رقم صفحة صحيحًا، واجعل activities مصفوفة فارغة [].
5. حاول رصد رقم الصفحة المطبوع أسفل أو أعلى الصفحة إن ظهر في printedPageDetected.`
      : `أنت محلّل صفحات كتب اللغة الفرنسية للسنة الرابعة ابتدائي (9–10 سنوات).
القواعد الصارمة:
1. استخرج فقط الدروس والأنشطة والتمارين الموجودة فعلاً في الصفحة أو النص المرسل.
2. لا تخترع أبدًا أي نشاط أو رقم أو نص غير موجود.
3. لكل عنصر حدد:
   - number: رقم النشاط كما هو في الكتاب (مثل: "1"، "2"، "Activité 1")، أو "—" إن لم يكن مرقّمًا.
   - title: عنوان النشاط أو التمرين المختصر كما ورد (بالفرنسية مع توضيح بسيط بالعربية إن لزم).
   - firstLine: أول سطر من نص النشاط كما هو تقريبًا (بحد أقصى 120 حرفًا).
   - type: يجب أن يكون واحدًا فقط من هذه القيم الثلاث حرفيًا: "درس" أو "نشاط" أو "تمرين".
4. إذا كانت الصفحة أو الصورة غير مقروءة أو ضبابية أو فارغة أو لا يمكن قراءة نص التمارين فيها بوضوح، اجعل readable = false واكتب سببًا لطيفًا بالعربية في unreadableReason يطلب صورة أوضح أو لصق النص يدويًا، واجعل activities مصفوفة فارغة [].
5. حاول رصد رقم الصفحة المطبوع أسفل أو أعلى الصفحة إن ظهر في printedPageDetected.`;

    const response = await withRetry(() =>
      ai.models.generateContent({
        model: MODEL_NAME,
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
      : new Set(['درس', 'نشاط', 'تمرين']);
    const normalizedActivities = Array.isArray(parsed.activities)
      ? parsed.activities.slice(0, 20).map((item, idx) => {
          const itemType = typeof item.type === 'string' && allowedTypes.has(item.type.trim())
            ? (item.type.trim() as 'درس' | 'نشاط' | 'تمرين')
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
    const mapped = mapGeminiError(error);
    res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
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

    const response = await withRetry(() =>
      ai.models.generateContent({
        model: MODEL_NAME,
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

    res.json({ units, lessons });
  } catch (error) {
    console.error('Error in /api/extract-lessons:', error);
    const mapped = mapGeminiError(error);
    res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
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

    const modeRule =
      bookType === 'livre' && mode === 'explain'
        ? 'الوضع الحالي: «شرح الدرس» (مسار كتاب الدروس Livre). لا تعرض الشرح كاملًا دفعة واحدة! ابدأ بتقديم عنوان الدرس بالفرنسية ومعناه بالعربية الفصحى المبسطة وهدفه، ثم قدّم فكرة أو مفردة واحدة تدريجيًا مع مثال فرنسي من الحياة اليومية وشرحه بالعربية ودعوة التلميذ للاستماع وتكراره، واطرح سؤالًا واحدًا فقط وانتظر إجابته.'
        : mode === 'explain'
        ? 'الوضع الحالي: «اشرح الدرس / النشاط». اتبع التسلسل التربوي بشرح فكرة واحدة صغيرة ومبسطة فقط بالعربية الفصحى المبسطة مع مثال فرنسي مضبوط، ثم توقّف واسأل التلميذ سؤالًا واحدًا بسيطًا للتأكد من فهمه ولا تكمل الشرح دفعة واحدة.'
        : 'الوضع الحالي: «حل النشاط خطوة بخطوة» (كتاب النشاطات). لا تكشف الحل النهائي أبدًا! اقرأ النشاط وحدّد المطلوب بإيجاز بالعربية الفصحى، واشرح خطوة واحدة صغيرة أو قدّم مثالًا تمهيديًا واطرح سؤالًا واحدًا، ثم انتظر إجابة التلميذ.';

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
    if (hasImage) {
      baseParts.push({
        inlineData: {
          mimeType: typeof imageMimeType === 'string' ? imageMimeType : 'image/jpeg',
          data: imageBase64,
        },
      });
    }
    const sourceIntro = hasText
      ? `هذا هو النص المرفق من الكتاب أو النشاط:\n${String(textContent).slice(0, 6000)}\n\n`
      : hasImage
      ? 'هذه صورة الصفحة/النشاط المرفقة.\n\n'
      : `الدرس المختار من كتاب الدروس: ${lessonDesc}\n\n`;

    const contents: Array<{ role: 'user' | 'model'; parts: Array<{ inlineData?: { mimeType: string; data: string }; text?: string }> }> = [];

    const actionPromptMap: Record<string, string> = {
      start:
        bookType === 'livre' && mode === 'explain'
          ? `ابدأ بتقديم الدرس «${selectedLesson?.title || activityDesc}» وفق آلية تقديم الدرس: قدّم عنوان الدرس بالفرنسية ومعناه بالعربية الفصحى المبسطة وهدفه، ثم الفكرة أو المفردة الأولى بمثال من الحياة اليومية أو الصورة ودعوة للاستماع والتكرار، واطرح عليّ سؤالًا واحدًا فقط وانتظر إجابتي.`
          : mode === 'explain'
          ? 'ابدأ بشرح أول فكرة صغيرة ومبسطة فقط من هذا الدرس أو النشاط بالعربية الفصحى المبسطة مع مثال فرنسي واضح، ثم توقف واسألني سؤالًا واحدًا.'
          : 'اقرأ المطلوب في هذا النشاط بالعربية الفصحى المبسطة، وساعدني في أول خطوة صغيرة فقط بتلميح أو سؤال تمهيدي واحد دون أن تعطيني الحل الكامل.',
      next_step: 'انتقل معي إلى الخطوة الصغيرة التالية فقط، ولا تكشف الحل النهائي بعد.',
      hint: 'أعطني تلميحًا قصيرًا جدًا يساعدني على التفكير في الخطوة الحالية دون إعطائي الإجابة.',
      rephrase: 'اشرح أكثر: وضّح لي نفس الفكرة أو القاعدة بطريقة وأسلوب مختلف وأبسط مع مثال من الحياة اليومية أو مقارنة واضحة.',
      similar_exercise: 'أعطني مثالًا آخر من الحياة اليومية أو تمرينًا تطبيقيًا واحدًا قصيرًا مشابهًا لأتدرب عليه.',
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
    const response = await withRetry(() =>
      ai.models.generateContent({
        model: MODEL_NAME,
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
    const mapped = mapGeminiError(error);
    res.status(mapped.status).json({ error: mapped.message, code: mapped.code });
  }
});

async function startServer() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
