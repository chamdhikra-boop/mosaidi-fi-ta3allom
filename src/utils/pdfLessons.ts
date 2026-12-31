import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { ExtractedLesson, ExtractedUnit, LivreReferencePayload, StoredBook } from '../types';
import { getBookFileData } from './bookStorage';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfLessonExtractionInput {
  totalPages: number;
  outlineLessons: ExtractedLesson[];
  pageTexts: Array<{ pageNumber: number; text: string }>;
  tocImages: Array<{ pageNumber: number; base64: string; mimeType: 'image/jpeg' }>;
}

interface OutlineNode {
  title?: string;
  dest?: string | unknown[] | null;
  items?: OutlineNode[];
}

async function resolveDestPage(
  doc: pdfjsLib.PDFDocumentProxy,
  dest: string | unknown[] | null | undefined,
): Promise<number | null> {
  if (!dest) return null;
  try {
    const resolved = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
    if (Array.isArray(resolved) && resolved[0]) {
      const idx = await doc.getPageIndex(resolved[0] as Parameters<pdfjsLib.PDFDocumentProxy['getPageIndex']>[0]);
      return idx + 1;
    }
  } catch {
    return null;
  }
  return null;
}

export async function inspectBookForLessons(bookId: string): Promise<PdfLessonExtractionInput> {
  const data = await getBookFileData(bookId);
  if (!data) {
    throw new Error('تعذر العثور على ملف الكتاب في المتصفح.');
  }

  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(data.slice(0)) });
  const doc = await loadingTask.promise;

  try {
    const totalPages = doc.numPages;
    const outlineLessons: ExtractedLesson[] = [];

    try {
      const outline = (await doc.getOutline()) as OutlineNode[] | null;
      if (Array.isArray(outline)) {
        let count = 0;
        const walk = async (nodes: OutlineNode[]) => {
          for (const node of nodes) {
            if (count >= 40) break;
            const title = typeof node.title === 'string' ? node.title.trim() : '';
            if (title) {
              const p = (await resolveDestPage(doc, node.dest)) ?? 1;
              count += 1;
              outlineLessons.push({
                id: `lesson_outline_${count}`,
                number: String(count),
                title,
                pageNumber: Math.min(totalPages, Math.max(1, p)),
              });
            }
            if (Array.isArray(node.items) && node.items.length > 0) {
              await walk(node.items);
            }
          }
        };
        await walk(outline);
      }
    } catch {
      // Some PDFs don't have outlines; continue to page text extraction
    }

    const maxPagesToScan = Math.min(totalPages, 35);
    const pageTexts: Array<{ pageNumber: number; text: string }> = [];
    let totalTextChars = 0;

    for (let p = 1; p <= maxPagesToScan; p++) {
      const page = await doc.getPage(p);
      const content = await page.getTextContent();
      const strings = (content.items as Array<{ str?: string }>)
        .map((item) => (typeof item.str === 'string' ? item.str : ''))
        .filter(Boolean);
      const joined = strings.join(' ').replace(/\s+/g, ' ').trim();
      totalTextChars += joined.length;
      if (joined) {
        pageTexts.push({ pageNumber: p, text: joined.slice(0, 600) });
      }
    }

    const tocImages: Array<{ pageNumber: number; base64: string; mimeType: 'image/jpeg' }> = [];
    // If the PDF is scanned (very little extractable text) and has no outline, capture up to 4 initial pages
    if (outlineLessons.length === 0 && totalTextChars < 160) {
      const imagePageLimit = Math.min(totalPages, 4);
      for (let p = 1; p <= imagePageLimit; p++) {
        const page = await doc.getPage(p);
        const baseViewport = page.getViewport({ scale: 1 });
        const scale = Math.min(1.6, Math.max(1.0, 900 / baseViewport.width));
        const viewport = page.getViewport({ scale });
        const canvas = document.createElement('canvas');
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: ctx, viewport, canvas }).promise;
          const dataUrl = canvas.toDataURL('image/jpeg', 0.78);
          const base64 = dataUrl.split(',')[1] || '';
          if (base64) {
            tocImages.push({ pageNumber: p, base64, mimeType: 'image/jpeg' });
          }
        }
      }
    }

    return {
      totalPages,
      outlineLessons,
      pageTexts,
      tocImages,
    };
  } finally {
    await loadingTask.destroy();
  }
}

export function linkLessonsToUnits(
  units: ExtractedUnit[],
  lessons: ExtractedLesson[],
): ExtractedLesson[] {
  if (units.length === 0) return lessons;
  const sortedUnits = [...units].sort((a, b) => a.pageNumber - b.pageNumber);

  return lessons.map((lesson) => {
    if (lesson.unitId && sortedUnits.some((u) => u.id === lesson.unitId)) {
      return lesson;
    }
    if (lesson.unitNumber) {
      const byNum = sortedUnits.find(
        (u) => u.number.toLowerCase() === lesson.unitNumber?.toLowerCase(),
      );
      if (byNum) {
        return { ...lesson, unitId: byNum.id, unitNumber: byNum.number };
      }
    }
    let matchedUnit = sortedUnits[0];
    for (const u of sortedUnits) {
      if (lesson.pageNumber >= u.pageNumber) {
        matchedUnit = u;
      } else {
        break;
      }
    }
    return {
      ...lesson,
      unitId: matchedUnit.id,
      unitNumber: matchedUnit.number,
    };
  });
}

export function fallbackStructureFromInspection(info: PdfLessonExtractionInput): {
  units: ExtractedUnit[];
  lessons: ExtractedLesson[];
} {
  const units: ExtractedUnit[] = [];
  const lessons: ExtractedLesson[] = [];

  const unitOutlineRegex = /^(Unité|Projet|Séquence|Module|Thème|Chapitre|الوحدة)\b/i;

  if (info.outlineLessons.length > 0) {
    for (const item of info.outlineLessons) {
      if (unitOutlineRegex.test(item.title.trim())) {
        units.push({
          id: `unit_outline_${units.length + 1}`,
          number: String(units.length + 1),
          title: item.title.trim(),
          pageNumber: item.pageNumber,
        });
      } else {
        lessons.push(item);
      }
    }
    if (units.length > 0 || lessons.length > 0) {
      return {
        units,
        lessons: linkLessonsToUnits(units, lessons),
      };
    }
  }

  const unitRegex = /(?:Unité|Projet|Module|Thème|Chapitre)\s*(?:\d+|[IVX]+)?\s*(?:[:–—-]\s*[^.\n\r]{2,70})?/gi;
  const lessonRegex = /(?:Séquence\s*\d+[^.!?\n]{0,60}|Leçon\s*\d+[^.!?\n]{0,60}|Grammaire\s*:[^.!?\n]{0,55}|Conjugaison\s*:[^.!?\n]{0,55}|Orthographe\s*:[^.!?\n]{0,55}|Vocabulaire\s*:[^.!?\n]{0,55}|Lecture\s*:[^.!?\n]{0,55}|Comptine\s*:[^.!?\n]{0,55})/gi;

  for (const pt of info.pageTexts) {
    // Detect explicit TOC references like "... page 12" or "... p. 12" or "... 12"
    const unitMatches = pt.text.match(unitRegex);
    if (unitMatches) {
      for (const rawMatch of unitMatches) {
        const cleanTitle = rawMatch
          .replace(/\.{2,}.*$/, '')
          .replace(/\s+\d{1,3}$/, '')
          .trim();
        if (
          cleanTitle.length >= 5 &&
          !units.some((u) => u.title.toLowerCase() === cleanTitle.toLowerCase())
        ) {
          // Try extracting trailing page number from TOC context around the match
          const escaped = cleanTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const pageMatch = pt.text.match(new RegExp(`${escaped}[.\\s]*(?:page|p\\.?|ص\\.?)?\\s*(\\d{1,3})`, 'i'));
          const detectedPage = pageMatch ? parseInt(pageMatch[1], 10) : pt.pageNumber;
          const validPage =
            Number.isFinite(detectedPage) && detectedPage >= 1 && detectedPage <= info.totalPages
              ? detectedPage
              : pt.pageNumber;
          units.push({
            id: `unit_txt_${units.length + 1}`,
            number: String(units.length + 1),
            title: cleanTitle,
            pageNumber: validPage,
          });
        }
      }
    }

    const lessonMatches = pt.text.match(lessonRegex);
    if (lessonMatches) {
      for (const m of lessonMatches.slice(0, 3)) {
        const cleanTitle = m.replace(/\.{2,}.*$/, '').trim();
        if (!lessons.some((l) => l.title.toLowerCase() === cleanTitle.toLowerCase())) {
          const escaped = cleanTitle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          const pageMatch = pt.text.match(new RegExp(`${escaped}[.\\s]*(?:page|p\\.?|ص\\.?)?\\s*(\\d{1,3})`, 'i'));
          const detectedPage = pageMatch ? parseInt(pageMatch[1], 10) : pt.pageNumber;
          const validPage =
            Number.isFinite(detectedPage) && detectedPage >= 1 && detectedPage <= info.totalPages
              ? detectedPage
              : pt.pageNumber;
          lessons.push({
            id: `lesson_txt_${lessons.length + 1}`,
            number: String(lessons.length + 1),
            title: cleanTitle,
            pageNumber: validPage,
            summary: pt.text.slice(0, 120),
          });
        }
      }
    }
  }

  const trimmedUnits = units.slice(0, 25);
  const linkedLessons = linkLessonsToUnits(trimmedUnits, lessons.slice(0, 35));

  return {
    units: trimmedUnits,
    lessons: linkedLessons,
  };
}

export function fallbackLessonsFromInspection(info: PdfLessonExtractionInput): ExtractedLesson[] {
  return fallbackStructureFromInspection(info).lessons;
}

export async function captureBookPageSnapshot(
  bookId: string,
  pageNumber: number,
): Promise<{ base64: string; mimeType: 'image/jpeg'; pageText: string }> {
  const data = await getBookFileData(bookId);
  if (!data) {
    throw new Error('تعذر العثور على ملف الكتاب في المتصفح.');
  }
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(data.slice(0)) });
  const doc = await loadingTask.promise;

  try {
    const safePage = Math.min(doc.numPages, Math.max(1, pageNumber));
    const page = await doc.getPage(safePage);

    let pageText = '';
    try {
      const content = await page.getTextContent();
      pageText = (content.items as Array<{ str?: string }>)
        .map((item) => (typeof item.str === 'string' ? item.str : ''))
        .filter(Boolean)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 4000);
    } catch {
      pageText = '';
    }

    const baseViewport = page.getViewport({ scale: 1 });
    const targetScale = Math.min(2.0, Math.max(1.2, 1050 / baseViewport.width));
    const viewport = page.getViewport({ scale: targetScale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('تعذر تجهيز صورة الصفحة.');
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport, canvas }).promise;

    const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
    const base64 = dataUrl.split(',')[1] || '';
    if (!base64) {
      throw new Error('تعذر تحويل الصفحة إلى صورة.');
    }
    return { base64, mimeType: 'image/jpeg', pageText };
  } finally {
    await loadingTask.destroy();
  }
}

const livreTextCache = new Map<string, Array<{ pageNumber: number; text: string }>>();

const FRENCH_STOPWORDS = new Set([
  'les', 'des', 'une', 'avec', 'dans', 'pour', 'par', 'sur', 'sous', 'est', 'sont',
  'pas', 'plus', 'que', 'qui', 'quoi', 'aux', 'cette', 'ces', 'cet', 'mon', 'ton',
  'son', 'notre', 'votre', 'leur', 'leurs', 'mes', 'tes', 'ses', 'nos', 'vos',
  'nous', 'vous', 'ils', 'elles', 'elle', 'lui', 'mais', 'donc', 'car', 'tout',
  'tous', 'toute', 'toutes', 'aussi', 'bien', 'tres', 'comme', 'entre', 'sans',
  'activite', 'exercice', 'page', 'lis', 'complete', 'ecris', 'entoure', 'souligne',
  'relie', 'coche', 'reponds', 'phrases', 'texte', 'mots', 'tableau',
  'نشاط', 'تمرين', 'صفحة', 'النشاط', 'التمرين', 'الصفحة', 'الكل', 'حل', 'شرح',
]);

function normalizeSearchText(raw: string): string {
  return raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\u0600-\u06ff\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractQueryKeywords(raw: string): string[] {
  const normalized = normalizeSearchText(raw);
  const tokens = normalized.split(' ');
  const seen = new Set<string>();
  const out: string[] = [];
  for (const tok of tokens) {
    if (tok.length < 3) continue;
    if (/^\d+$/.test(tok)) continue;
    if (FRENCH_STOPWORDS.has(tok)) continue;
    if (seen.has(tok)) continue;
    seen.add(tok);
    out.push(tok);
    if (out.length >= 24) break;
  }
  return out;
}

function scoreMatch(targetText: string, keywords: string[]): number {
  if (!targetText || keywords.length === 0) return 0;
  const normalized = normalizeSearchText(targetText);
  let score = 0;
  for (const kw of keywords) {
    if (normalized.includes(kw)) {
      score += kw.length >= 6 ? 3 : 2;
    }
  }
  return score;
}

async function getLivreIndexedTexts(
  bookId: string,
  data: ArrayBuffer,
): Promise<Array<{ pageNumber: number; text: string }>> {
  const cached = livreTextCache.get(bookId);
  if (cached) return cached;

  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(data.slice(0)) });
  const doc = await loadingTask.promise;
  try {
    const maxPages = Math.min(doc.numPages, 150);
    const pages: Array<{ pageNumber: number; text: string }> = [];
    for (let p = 1; p <= maxPages; p++) {
      try {
        const page = await doc.getPage(p);
        const content = await page.getTextContent();
        const text = (content.items as Array<{ str?: string }>)
          .map((item) => (typeof item.str === 'string' ? item.str : ''))
          .filter(Boolean)
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 3500);
        if (text.length > 0) {
          pages.push({ pageNumber: p, text });
        }
      } catch {
        // Ignore single unreadable page
      }
    }
    livreTextCache.set(bookId, pages);
    return pages;
  } finally {
    await loadingTask.destroy();
  }
}

export async function findLivreReferenceForExercise(
  livreBook: StoredBook | null,
  queryText: string,
): Promise<LivreReferencePayload> {
  if (!livreBook) {
    return { livreAvailable: false, referenceFound: false };
  }

  let fileData: ArrayBuffer | null = null;
  try {
    fileData = await getBookFileData(livreBook.id);
  } catch {
    fileData = null;
  }

  if (!fileData) {
    return {
      livreAvailable: false,
      livreBookName: livreBook.name,
      referenceFound: false,
    };
  }

  const units = livreBook.units || [];
  const lessons = livreBook.lessons || [];
  const lessonCatalog = lessons.slice(0, 25).map((l) => {
    const matchedUnit = l.unitId
      ? units.find((u) => u.id === l.unitId)
      : l.unitNumber
      ? units.find((u) => u.number === l.unitNumber)
      : undefined;
    return {
      number: l.number,
      title: l.title,
      pageNumber: l.pageNumber,
      unitTitle: matchedUnit?.title,
    };
  });

  const keywords = extractQueryKeywords(queryText);

  let matchedLesson: ExtractedLesson | null = null;
  let matchedUnit: ExtractedUnit | null = null;
  let bestLessonScore = 0;

  for (const lesson of lessons) {
    const unit = lesson.unitId
      ? units.find((u) => u.id === lesson.unitId) || null
      : null;
    const score = scoreMatch(
      `${lesson.title} ${lesson.summary || ''} ${unit?.title || ''}`,
      keywords,
    );
    if (score > bestLessonScore) {
      bestLessonScore = score;
      matchedLesson = lesson;
      matchedUnit = unit;
    }
  }

  let targetPageNumber: number | null =
    matchedLesson && bestLessonScore >= 2 ? matchedLesson.pageNumber : null;
  let matchedPageText = '';

  const indexedPages = await getLivreIndexedTexts(livreBook.id, fileData).catch(() => []);

  if (targetPageNumber !== null) {
    matchedPageText = indexedPages.find((p) => p.pageNumber === targetPageNumber)?.text || '';
  }

  if (targetPageNumber === null && indexedPages.length > 0 && keywords.length > 0) {
    let bestPageScore = 0;
    let bestPageEntry: { pageNumber: number; text: string } | null = null;

    for (const entry of indexedPages) {
      let score = scoreMatch(entry.text, keywords);
      if (score > 0) {
        const norm = normalizeSearchText(entry.text);
        if (
          norm.includes('je retiens') ||
          norm.includes('grammaire') ||
          norm.includes('conjugaison') ||
          norm.includes('orthographe') ||
          norm.includes('vocabulaire') ||
          norm.includes('regle')
        ) {
          score += 2;
        }
      }
      if (score > bestPageScore) {
        bestPageScore = score;
        bestPageEntry = entry;
      }
    }

    if (bestPageEntry && bestPageScore >= 3) {
      targetPageNumber = bestPageEntry.pageNumber;
      matchedPageText = bestPageEntry.text;
      if (!matchedUnit && units.length > 0) {
        const sortedUnits = [...units].sort((a, b) => a.pageNumber - b.pageNumber);
        for (const u of sortedUnits) {
          if (bestPageEntry.pageNumber >= u.pageNumber) {
            matchedUnit = u;
          }
        }
      }
    }
  }

  if (targetPageNumber === null) {
    return {
      livreAvailable: true,
      livreBookName: livreBook.name,
      referenceFound: false,
      lessonCatalog,
    };
  }

  let livreImageBase64: string | undefined;
  let livreImageMimeType: 'image/jpeg' | undefined;

  try {
    const snap = await captureBookPageSnapshot(livreBook.id, targetPageNumber);
    livreImageBase64 = snap.base64;
    livreImageMimeType = snap.mimeType;
    if (!matchedPageText && snap.pageText) {
      matchedPageText = snap.pageText;
    }
  } catch {
    // Keep text reference even if rendering snapshot fails
  }

  return {
    livreAvailable: true,
    livreBookName: livreBook.name,
    referenceFound: Boolean(matchedPageText || livreImageBase64),
    matchedUnitTitle: matchedUnit?.title,
    matchedLessonTitle: matchedLesson?.title,
    matchedPageNumber: targetPageNumber,
    livrePageText: matchedPageText || undefined,
    livreImageBase64,
    livreImageMimeType,
    lessonCatalog,
  };
}
