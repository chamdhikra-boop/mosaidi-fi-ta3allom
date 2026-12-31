import React, { useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import {
  ChevronLeft,
  ChevronRight,
  Info,
  Loader2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { getBookFileData } from '../utils/bookStorage';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfPageViewerHandle {
  capturePageImage: () => Promise<{ base64: string; mimeType: 'image/jpeg' }>;
}

interface PdfPageViewerProps {
  bookId: string;
  bookName: string;
  pageNumber: number;
  printedPageNumber: string;
  onPageNumberChange: (newPage: number) => void;
  onPrintedPageNumberChange: (val: string) => void;
  onTotalPagesLoaded?: (total: number) => void;
  compact?: boolean;
}

export const PdfPageViewer = React.forwardRef<PdfPageViewerHandle, PdfPageViewerProps>(
  (
    {
      bookId,
      bookName,
      pageNumber,
      printedPageNumber,
      onPageNumberChange,
      onPrintedPageNumberChange,
      onTotalPagesLoaded,
      compact = false,
    },
    ref,
  ) => {
    const canvasRef = useRef<HTMLCanvasElement>(null);
    const pdfDocRef = useRef<pdfjsLib.PDFDocumentProxy | null>(null);
    const loadingTaskRef = useRef<pdfjsLib.PDFDocumentLoadingTask | null>(null);
    const renderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);

    const [totalPages, setTotalPages] = useState<number>(0);
    const [docVersion, setDocVersion] = useState<number>(0);
    const [retryCount, setRetryCount] = useState<number>(0);
    const [zoom, setZoom] = useState<number>(compact ? 0.95 : 1.15);
    const [jumpInput, setJumpInput] = useState<string>(String(pageNumber));
    const [isLoadingDoc, setIsLoadingDoc] = useState<boolean>(true);
    const [isRenderingPage, setIsRenderingPage] = useState<boolean>(false);
    const [errorMsg, setErrorMsg] = useState<string>('');

    useEffect(() => {
      setJumpInput(String(pageNumber));
    }, [pageNumber]);

    // Load PDF document when bookId changes (or retry requested)
    useEffect(() => {
      let cancelled = false;
      setIsLoadingDoc(true);
      setTotalPages(0);
      setErrorMsg('');

      async function loadPdf() {
        try {
          if (renderTaskRef.current) {
            renderTaskRef.current.cancel();
            renderTaskRef.current = null;
          }
          if (loadingTaskRef.current) {
            const prevTask = loadingTaskRef.current;
            loadingTaskRef.current = null;
            await prevTask.destroy().catch(() => undefined);
          }
          if (pdfDocRef.current) {
            const prevDoc = pdfDocRef.current;
            pdfDocRef.current = null;
            await prevDoc.cleanup().catch(() => undefined);
          }

          const data = await getBookFileData(bookId);
          if (cancelled) return;
          if (!data) {
            setErrorMsg('تعذر العثور على ملف الكتاب. تأكّد من اتصالك بالإنترنت أو جرّب رفعه مجددًا.');
            setIsLoadingDoc(false);
            return;
          }

          const loadingTask = pdfjsLib.getDocument({
            data: new Uint8Array(data.slice(0)),
          });
          loadingTaskRef.current = loadingTask;
          const doc = await loadingTask.promise;
          if (cancelled) {
            await loadingTask.destroy().catch(() => undefined);
            if (loadingTaskRef.current === loadingTask) {
              loadingTaskRef.current = null;
            }
            return;
          }

          pdfDocRef.current = doc;
          setTotalPages(doc.numPages);
          setDocVersion((v) => v + 1);
          onTotalPagesLoaded?.(doc.numPages);
          if (pageNumber > doc.numPages) {
            onPageNumberChange(1);
          }
        } catch {
          if (!cancelled) {
            setErrorMsg('ملف PDF غير صالح أو تعذر فتحه.');
          }
        } finally {
          if (!cancelled) {
            setIsLoadingDoc(false);
          }
        }
      }

      loadPdf();

      return () => {
        cancelled = true;
        if (renderTaskRef.current) {
          renderTaskRef.current.cancel();
          renderTaskRef.current = null;
        }
        if (loadingTaskRef.current) {
          const activeTask = loadingTaskRef.current;
          loadingTaskRef.current = null;
          void activeTask.destroy().catch(() => undefined);
        }
      };
    }, [bookId, retryCount]);

    // Render current page onto canvas
    useEffect(() => {
      let cancelled = false;

      async function renderCurrentPage() {
        const doc = pdfDocRef.current;
        const canvas = canvasRef.current;
        if (!doc || !canvas) return;
        if (pageNumber < 1 || pageNumber > doc.numPages) {
          setErrorMsg(`الصفحة رقم ${pageNumber} غير موجودة. عدد صفحات الكتاب هو ${doc.numPages}.`);
          return;
        }

        setErrorMsg('');
        setIsRenderingPage(true);

        try {
          if (renderTaskRef.current) {
            renderTaskRef.current.cancel();
            renderTaskRef.current = null;
          }

          const page = await doc.getPage(pageNumber);
          if (cancelled) return;

          const baseViewport = page.getViewport({ scale: 1 });
          const containerWidth = canvas.parentElement?.clientWidth || 640;
          const fitScale = Math.min(1.6, Math.max(0.55, (containerWidth - 24) / baseViewport.width));
          const displayScale = fitScale * zoom;
          const dpr = Math.min(window.devicePixelRatio || 1, 2);

          const viewport = page.getViewport({ scale: displayScale * dpr });
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
          canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;

          const ctx = canvas.getContext('2d');
          if (!ctx) return;

          ctx.fillStyle = '#FFFFFF';
          ctx.fillRect(0, 0, canvas.width, canvas.height);

          const task = page.render({
            canvasContext: ctx,
            viewport,
            canvas,
          });
          renderTaskRef.current = task;
          await task.promise;
        } catch (err) {
          if (!cancelled) {
            const name = err instanceof Error ? err.name : '';
            if (name !== 'RenderingCancelledException') {
              setErrorMsg('تعذر عرض هذه الصفحة من الكتاب.');
            }
          }
        } finally {
          if (!cancelled) {
            setIsRenderingPage(false);
          }
        }
      }

      renderCurrentPage();

      return () => {
        cancelled = true;
      };
    }, [bookId, docVersion, pageNumber, zoom, isLoadingDoc]);

    // Expose high-resolution page capture for Gemini analysis & tutoring
    useImperativeHandle(ref, () => ({
      capturePageImage: async () => {
        const doc = pdfDocRef.current;
        if (!doc) {
          throw new Error('الكتاب غير جاهز بعد.');
        }
        if (pageNumber < 1 || pageNumber > doc.numPages) {
          throw new Error(`الصفحة رقم ${pageNumber} غير موجودة في الكتاب.`);
        }

        const page = await doc.getPage(pageNumber);
        const baseViewport = page.getViewport({ scale: 1 });
        // Render at legible yet fast resolution (target width ~1050px)
        const targetScale = Math.min(2.0, Math.max(1.2, 1050 / baseViewport.width));
        const viewport = page.getViewport({ scale: targetScale });

        const offscreen = document.createElement('canvas');
        offscreen.width = Math.floor(viewport.width);
        offscreen.height = Math.floor(viewport.height);
        const ctx = offscreen.getContext('2d');
        if (!ctx) {
          throw new Error('تعذر تجهيز صورة الصفحة.');
        }

        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, offscreen.width, offscreen.height);
        await page.render({ canvasContext: ctx, viewport, canvas: offscreen }).promise;

        const dataUrl = offscreen.toDataURL('image/jpeg', 0.82);
        const base64 = dataUrl.split(',')[1] || '';
        if (!base64) {
          throw new Error('تعذر تحويل الصفحة إلى صورة.');
        }

        return { base64, mimeType: 'image/jpeg' };
      },
    }));

    const handleJumpSubmit = (e: React.FormEvent) => {
      e.preventDefault();
      const parsed = parseInt(jumpInput, 10);
      if (Number.isNaN(parsed) || parsed < 1 || (totalPages > 0 && parsed > totalPages)) {
        setErrorMsg(`رقم الصفحة غير موجود. اختر رقمًا بين 1 و ${totalPages}.`);
        return;
      }
      setErrorMsg('');
      onPageNumberChange(parsed);
    };

    return (
      <div className="flex flex-col overflow-hidden rounded-[26px] border-2 border-violet-200/80 bg-white shadow-xs">
        {/* Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-violet-100 bg-gradient-to-l from-sky-50/90 via-[#F8F5FF] to-emerald-50/50 px-3.5 py-2.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => onPageNumberChange(Math.max(1, pageNumber - 1))}
              disabled={isLoadingDoc || pageNumber <= 1}
              className="btn-press flex min-h-[42px] items-center gap-1 rounded-2xl border-2 border-sky-200 bg-white px-3.5 py-1.5 text-sm font-bold text-slate-800 hover:border-sky-300 hover:bg-sky-50/80 disabled:opacity-40 whitespace-nowrap shrink-0"
              aria-label="الصفحة السابقة"
            >
              <ChevronRight className="h-4 w-4 text-sky-600" />
              <span>السابقة</span>
            </button>

            <form onSubmit={handleJumpSubmit} noValidate className="flex items-center gap-1.5">
              <input
                type="number"
                value={jumpInput}
                onChange={(e) => setJumpInput(e.target.value)}
                aria-label="رقم الصفحة في الملف"
                className="font-mono-num h-10 w-16 rounded-2xl border-2 border-violet-200 bg-white px-2 text-center text-sm font-bold text-slate-900 focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-200/60"
              />
              <span className="text-xs font-bold text-slate-600 whitespace-nowrap">
                / <span className="font-mono-num">{totalPages || '—'}</span>
              </span>
              <button
                type="submit"
                disabled={isLoadingDoc || totalPages === 0}
                className="btn-press min-h-[42px] rounded-2xl bg-gradient-to-l from-sky-500 to-violet-600 px-3.5 py-1.5 text-xs font-extrabold text-white shadow-xs hover:from-sky-600 hover:to-violet-700 disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                انتقال
              </button>
            </form>

            <button
              type="button"
              onClick={() => onPageNumberChange(Math.min(totalPages || 1, pageNumber + 1))}
              disabled={isLoadingDoc || totalPages === 0 || pageNumber >= totalPages}
              className="btn-press flex min-h-[42px] items-center gap-1 rounded-2xl border-2 border-sky-200 bg-white px-3.5 py-1.5 text-sm font-bold text-slate-800 hover:border-sky-300 hover:bg-sky-50/80 disabled:opacity-40 whitespace-nowrap shrink-0"
              aria-label="الصفحة التالية"
            >
              <span>التالية</span>
              <ChevronLeft className="h-4 w-4 text-sky-600" />
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.6, +(z - 0.15).toFixed(2)))}
              className="btn-press flex h-10 w-10 items-center justify-center rounded-2xl border-2 border-violet-200 bg-white text-violet-700 hover:bg-violet-50"
              aria-label="تصغير"
              title="تصغير"
            >
              <ZoomOut className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setZoom(compact ? 0.95 : 1.15)}
              className="btn-press font-mono-num min-h-[40px] rounded-2xl border-2 border-violet-200 bg-white px-2.5 text-xs font-bold text-slate-700 hover:bg-violet-50"
              title="إعادة الحجم الطبيعي"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.2, +(z + 0.15).toFixed(2)))}
              className="btn-press flex h-10 w-10 items-center justify-center rounded-2xl border-2 border-violet-200 bg-white text-violet-700 hover:bg-violet-50"
              aria-label="تكبير"
              title="تكبير"
            >
              <ZoomIn className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Canvas viewport */}
        <div
          className={`relative flex w-full justify-center overflow-auto bg-[#F4F8FD] p-3.5 ${
            compact ? 'max-h-[420px] lg:max-h-[520px]' : 'min-h-[360px] max-h-[560px]'
          }`}
        >
          {(isLoadingDoc || isRenderingPage) && (
            <div className="absolute inset-0 z-10 flex flex-col items-center justify-center gap-2 bg-white/85 backdrop-blur-xs">
              <Loader2 className="h-8 w-8 animate-spin text-violet-600" />
              <p className="text-sm font-bold text-slate-700">
                {isLoadingDoc ? `جارٍ فتح «${bookName}»...` : 'جارٍ عرض الصفحة...'}
              </p>
            </div>
          )}

          {errorMsg && (
            <div className="my-auto max-w-md space-y-3 rounded-2xl border-2 border-pink-200 bg-pink-50 p-4 text-center text-sm font-bold text-pink-900">
              <p>{errorMsg}</p>
              <button
                type="button"
                onClick={() => setRetryCount((c) => c + 1)}
                className="btn-press inline-flex items-center justify-center rounded-xl border-2 border-pink-300 bg-white px-4 py-1.5 text-xs font-extrabold text-pink-800 hover:bg-pink-100/70"
              >
                إعادة المحاولة
              </button>
            </div>
          )}
          <canvas
            ref={canvasRef}
            className={`${errorMsg ? 'hidden' : 'block'} rounded-2xl border border-violet-200/70 bg-white shadow-sm`}
          />
        </div>

        {/* Printed page mismatch notice & optional printed number */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-amber-200/70 bg-[#FFFBEA] px-4 py-2.5 text-xs text-amber-950">
          <div className="flex items-start gap-2 leading-relaxed">
            <Info className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
            <span>
              رقم الصفحة المطبوع قد يختلف عن رقمها في الملف: تحقّق من الرقم المطبوع أسفل الصفحة المعروضة.
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <label htmlFor="printed-page-input" className="font-bold text-amber-900 whitespace-nowrap">
              الرقم المطبوع:
            </label>
            <input
              id="printed-page-input"
              type="text"
              value={printedPageNumber}
              onChange={(e) => onPrintedPageNumberChange(e.target.value)}
              placeholder="مثال: 24"
              className="font-mono-num h-8 w-20 rounded-xl border-2 border-amber-300 bg-white px-2 text-center text-xs font-bold text-slate-900 focus:border-amber-500 focus:outline-none"
            />
          </div>
        </div>
      </div>
    );
  },
);

PdfPageViewer.displayName = 'PdfPageViewer';
