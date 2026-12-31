import React, { useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { BookOpen, BookPlus, ClipboardList, FileUp, Loader2, ShieldCheck, X } from 'lucide-react';
import { BookType, StoredBook } from '../types';
import { saveBookInBrowser, updateBookInBrowser } from '../utils/bookStorage';
import { DaisyFlowerSvg, SmilingStarSvg } from './KidDecorations';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface UploadBookModalProps {
  isOpen: boolean;
  bookToReplace?: StoredBook | null;
  onClose: () => void;
  onUploaded: (book: StoredBook) => void;
}

const BOOK_NAME_SUGGESTIONS: Array<{ label: string; type: BookType }> = [
  { label: 'كتاب الدروس (Livre)', type: 'livre' },
  { label: 'كتاب النشاطات (Cahier d’activités)', type: 'cahier' },
  { label: 'كتاب تمارين إضافي', type: 'cahier' },
];

export const UploadBookModal: React.FC<UploadBookModalProps> = ({
  isOpen,
  bookToReplace = null,
  onClose,
  onUploaded,
}) => {
  const [bookType, setBookType] = useState<BookType>('livre');
  const [bookName, setBookName] = useState<string>('كتاب الدروس (Livre)');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const fileInputRef = useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (isOpen) {
      setErrorMsg('');
      setSelectedFile(null);
      if (bookToReplace) {
        setBookType(bookToReplace.bookType);
        setBookName(bookToReplace.name);
      } else {
        setBookType('livre');
        setBookName('كتاب الدروس (Livre)');
      }
    }
  }, [isOpen, bookToReplace]);

  if (!isOpen) return null;

  const handleSelectBookType = (nextType: BookType) => {
    setBookType(nextType);
    if (!bookToReplace) {
      if (nextType === 'livre' && bookName.startsWith('كتاب النشاطات')) {
        setBookName('كتاب الدروس (Livre)');
      } else if (nextType === 'cahier' && bookName.startsWith('كتاب الدروس')) {
        setBookName('كتاب النشاطات (Cahier d’activités)');
      }
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setErrorMsg('');
    const file = e.target.files?.[0];
    if (!file) return;

    const isPdf =
      file.type === 'application/pdf' ||
      file.name.toLowerCase().endsWith('.pdf');

    if (!isPdf) {
      setErrorMsg('الملف المختار غير صالح. يرجى اختيار ملف بصيغة PDF فقط.');
      setSelectedFile(null);
      return;
    }

    setSelectedFile(file);
    if (!bookName.trim()) {
      const cleanName = file.name.replace(/\.pdf$/i, '').slice(0, 60);
      setBookName(cleanName || (bookType === 'livre' ? 'كتاب الدروس (Livre)' : 'كتاب النشاطات'));
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');

    if (!bookToReplace && !selectedFile) {
      setErrorMsg('يرجى اختيار ملف PDF للكتاب أولاً.');
      return;
    }
    if (!bookName.trim()) {
      setErrorMsg('يرجى كتابة اسم للكتاب (مثل: كتاب الدروس أو كتاب النشاطات).');
      return;
    }

    setIsProcessing(true);
    try {
      let buffer: ArrayBuffer | undefined;
      let pageCount: number | undefined;

      if (selectedFile) {
        buffer = await selectedFile.arrayBuffer();
        try {
          const loadingTask = pdfjsLib.getDocument({
            data: new Uint8Array(buffer.slice(0)),
          });
          const pdf = await loadingTask.promise;
          pageCount = pdf.numPages;
          await loadingTask.destroy();
        } catch {
          throw new Error('ملف PDF تالف أو غير صالح للقراءة. تأكد من الملف وحاول مجددًا.');
        }

        if (pageCount < 1) {
          throw new Error('هذا الملف لا يحتوي على أي صفحات.');
        }
      }

      const saved = bookToReplace
        ? await updateBookInBrowser(bookToReplace.id, {
            name: bookName.trim(),
            bookType,
            fileName: selectedFile ? selectedFile.name : undefined,
            pageCount,
            fileData: buffer,
            clearStructure: Boolean(selectedFile),
          })
        : await saveBookInBrowser({
            subject: 'french',
            bookType,
            name: bookName.trim(),
            fileName: selectedFile!.name,
            pageCount: pageCount!,
            fileData: buffer!,
          });

      onUploaded(saved);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'حدث خطأ أثناء حفظ الكتاب.');
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-indigo-950/35 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-book-title"
    >
      <div className="card-playful max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-[28px] border-2 border-violet-200/80 bg-white p-6">
        <div className="flex items-center justify-between border-b border-violet-100 pb-4">
          <div className="flex items-center gap-3">
            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-100 via-violet-100 to-pink-100 text-violet-700 shadow-xs">
              <BookPlus className="h-6 w-6" />
            </span>
            <div>
              <h2 id="upload-book-title" className="font-display text-xl font-extrabold text-slate-900">
                {bookToReplace ? 'استبدال أو تعديل الكتاب' : 'تحميل كتاب فرنسية (PDF)'}
              </h2>
              <p className="text-xs font-semibold text-slate-500">
                السنة الرابعة ابتدائي (9–10 سنوات)
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <SmilingStarSvg className="hidden sm:block h-7 w-7 opacity-85" />
            <DaisyFlowerSvg className="hidden sm:block h-7 w-7 opacity-80" petalColor="#FBCFE8" />
            <button
              type="button"
              onClick={onClose}
              className="btn-press flex h-10 w-10 items-center justify-center rounded-2xl border border-violet-100 text-slate-500 hover:bg-violet-50 hover:text-slate-800"
              aria-label="إغلاق"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <form onSubmit={handleSave} className="mt-5 space-y-5">
          {/* Book Type Selection */}
          <div>
            <span className="mb-2 block text-sm font-bold text-slate-800">
              1. نوع الكتاب
            </span>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <button
                type="button"
                onClick={() => handleSelectBookType('livre')}
                className={`btn-press flex min-h-[58px] items-center gap-3 rounded-2xl border-2 px-4 py-3 text-right ${
                  bookType === 'livre'
                    ? 'border-sky-500 bg-gradient-to-br from-sky-50 to-violet-50/70 text-sky-950 shadow-xs'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-sky-200 hover:bg-sky-50/30'
                }`}
              >
                <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                  bookType === 'livre' ? 'bg-gradient-to-br from-sky-500 to-violet-600 text-white shadow-xs' : 'bg-slate-100 text-slate-600'
                }`}>
                  <BookOpen className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-extrabold">كتاب الدروس</div>
                  <div className="ltr-inline font-french text-xs font-bold opacity-80">Livre</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => handleSelectBookType('cahier')}
                className={`btn-press flex min-h-[58px] items-center gap-3 rounded-2xl border-2 px-4 py-3 text-right ${
                  bookType === 'cahier'
                    ? 'border-emerald-500 bg-gradient-to-br from-emerald-50 to-amber-50/60 text-emerald-950 shadow-xs'
                    : 'border-slate-200 bg-white text-slate-700 hover:border-emerald-200 hover:bg-emerald-50/30'
                }`}
              >
                <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                  bookType === 'cahier' ? 'bg-gradient-to-br from-emerald-500 to-emerald-600 text-white shadow-xs' : 'bg-slate-100 text-slate-600'
                }`}>
                  <ClipboardList className="h-5 w-5" />
                </span>
                <div className="min-w-0">
                  <div className="text-sm font-extrabold">كتاب النشاطات</div>
                  <div className="ltr-inline font-french text-xs font-bold opacity-80">Cahier d’activités</div>
                </div>
              </button>
            </div>
          </div>

          {/* Book Name */}
          <div>
            <label htmlFor="book-name-input" className="mb-2 block text-sm font-bold text-slate-800">
              2. اسم الكتاب
            </label>
            <div className="mb-2.5 flex flex-wrap gap-2">
              {BOOK_NAME_SUGGESTIONS.map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => {
                    setBookName(item.label);
                    setBookType(item.type);
                  }}
                  className={`btn-press rounded-2xl border-2 px-3 py-1.5 text-xs font-bold ${
                    bookName === item.label
                      ? 'border-amber-400 bg-amber-50 text-amber-950 shadow-xs'
                      : 'border-violet-100 bg-[#FCF9FF] text-slate-700 hover:border-violet-300'
                  }`}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <input
              id="book-name-input"
              type="text"
              value={bookName}
              onChange={(e) => setBookName(e.target.value)}
              placeholder="مثال: كتاب الدروس للغة الفرنسية"
              className="w-full rounded-2xl border-2 border-violet-200 bg-[#FCFDFE] px-4 py-3 text-base font-semibold text-slate-900 focus:border-sky-400 focus:bg-white focus:ring-2 focus:ring-sky-200/60 focus:outline-none"
            />
          </div>

          {/* File Picker */}
          <div>
            <label className="mb-2 block text-sm font-bold text-slate-800">
              3. {bookToReplace ? 'استبدال ملف الكتاب (PDF) — اختياري' : 'اختر ملف الكتاب (PDF)'}
            </label>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/pdf,.pdf"
              onChange={handleFileChange}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="btn-press flex w-full flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed border-violet-300 bg-[#FCF9FF] px-4 py-6 text-center hover:border-sky-400 hover:bg-sky-50/60"
            >
              <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-sky-100 text-sky-600">
                <FileUp className="h-6 w-6" />
              </span>
              {selectedFile ? (
                <div className="space-y-1">
                  <p className="text-sm font-bold text-slate-900">{selectedFile.name}</p>
                  <p className="text-xs text-slate-600">
                    {(selectedFile.size / (1024 * 1024)).toFixed(2)} ميجابايت · اضغط لتغيير الملف
                  </p>
                </div>
              ) : (
                <div className="space-y-1">
                  <p className="text-base font-bold text-slate-800">
                    {bookToReplace
                      ? `الملف الحالي: ${bookToReplace.fileName} · اضغط لاختيار ملف جديد`
                      : 'اضغط لاختيار ملف PDF من جهازك'}
                  </p>
                  <p className="text-xs text-slate-500">يدعم الكتب المصورة والنصية</p>
                </div>
              )}
            </button>
          </div>

          <div className="flex items-start gap-2 rounded-2xl border border-emerald-200/80 bg-emerald-50/75 p-3.5 text-xs leading-relaxed text-emerald-950">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
            <span>
              تُحفظ الكتب في المكتبة المحلية لمتصفحك فقط، ولا تُرفع أبدًا إلى الخادم أو إلى أي قاعدة بيانات خارجية.
            </span>
          </div>

          {errorMsg && (
            <div className="rounded-2xl border-2 border-pink-200 bg-pink-50 px-4 py-3 text-sm font-semibold text-pink-900">
              {errorMsg}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-1">
            <button
              type="button"
              onClick={onClose}
              disabled={isProcessing}
              className="btn-press min-h-[48px] rounded-2xl border-2 border-slate-200 bg-white px-5 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={isProcessing}
              className="btn-press flex min-h-[48px] items-center justify-center gap-2 rounded-2xl bg-gradient-to-l from-sky-500 to-violet-600 px-6 py-2.5 text-sm font-extrabold text-white shadow-sm hover:from-sky-600 hover:to-violet-700 disabled:opacity-60"
            >
              {isProcessing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>جارٍ حفظ الكتاب...</span>
                </>
              ) : (
                <span>{bookToReplace ? 'حفظ التعديلات' : 'حفظ الكتاب وفتحه'}</span>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
