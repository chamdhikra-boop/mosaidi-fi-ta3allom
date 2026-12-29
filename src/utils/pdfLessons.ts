import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { ExtractedLesson, ExtractedUnit } from '../types';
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
