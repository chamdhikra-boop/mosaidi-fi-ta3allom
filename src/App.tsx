import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  BookOpen,
  BookPlus,
  Camera,
  CheckCircle2,
  ChevronDown,
  ClipboardList,
  ClipboardPaste,
  Eye,
  FileSearch,
  FileText,
  GraduationCap,
  ImagePlus,
  Layers,
  Loader2,
  Mic,
  MicOff,
  PlayCircle,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from 'lucide-react';
import {
  ActivityItem,
  AnalyzeResponse,
  BookType,
  ChatMessage,
  ExtractedLesson,
  ExtractedUnit,
  FRENCH_SUBJECT,
  InputSourceMode,
  LearningMode,
  LivreReferencePayload,
  StoredBook,
  TutorActionType,
} from './types';
import {
  deleteBookFromBrowser,
  getBooksForSubject,
  updateBookInBrowser,
} from './utils/bookStorage';
import { compressImageFile } from './utils/imageUtils';
import {
  captureBookPageSnapshot,
  fallbackStructureFromInspection,
  findLivreReferenceForExercise,
  inspectBookForLessons,
  linkLessonsToUnits,
} from './utils/pdfLessons';
import {
  SpeechRecognitionHandle,
  startPronunciationRecognition,
  supportsSpeechRecognition,
} from './utils/speechUtils';
import { PdfPageViewer, PdfPageViewerHandle } from './components/PdfPageViewer';
import { TutorChatPanel } from './components/TutorChatPanel';
import { UploadBookModal } from './components/UploadBookModal';
import {
  CuteHeartSvg,
  DaisyFlowerSvg,
  KidBackgroundDecorations,
  PlayfulFruitGarland,
  SmilingStarSvg,
} from './components/KidDecorations';

import MASCOT_IMAGE_URL from './assets/images/bunny_teacher_avatar_1796632157976.jpg';
import FRIENDS_BANNER_URL from './assets/images/kids_animal_friends_banner_1796632157197.jpg';
import FOX_PENGUIN_IMAGE_URL from './assets/images/fox_penguin_study_1796632157500.jpg';
import BEAR_KITTY_IMAGE_URL from './assets/images/bear_kitty_fruits_1796632157516.jpg';

const CLIENT_REQUEST_TIMEOUT_MS = 90_000;

function resolveBookWorkflowType(
  book: Pick<StoredBook, 'bookType' | 'name'> | null | undefined,
): BookType {
  if (!book) return 'livre';
  if (book.bookType === 'cahier') return 'cahier';
  const normalizedName = book.name.trim();
  if (
    normalizedName.startsWith('كراس النشاطات') ||
    normalizedName.startsWith('كتاب النشاطات') ||
    normalizedName.startsWith('كتاب التمارين') ||
    /\bcahier\b/i.test(normalizedName)
  ) {
    return 'cahier';
  }
  return 'livre';
}

export default function App() {
  const frenchSubject = FRENCH_SUBJECT;

  // Source mode ('book' primary library flow, plus preserved 'text' and 'image' flows)
  const [sourceMode, setSourceMode] = useState<InputSourceMode>('book');

  // Local IndexedDB French Books Library
  const [books, setBooks] = useState<StoredBook[]>([]);
  const [isLoadingBooks, setIsLoadingBooks] = useState<boolean>(true);
  const [selectedBookId, setSelectedBookId] = useState<string>('');
  const [isUploadModalOpen, setIsUploadModalOpen] = useState<boolean>(false);
  const [bookToReplace, setBookToReplace] = useState<StoredBook | null>(null);
  const [mascotFailed, setMascotFailed] = useState<boolean>(false);
  const [friendsBannerFailed, setFriendsBannerFailed] = useState<boolean>(false);
  const [foxPenguinFailed, setFoxPenguinFailed] = useState<boolean>(false);
  const [bearKittyFailed, setBearKittyFailed] = useState<boolean>(false);

  // Top bar voice recording state
  const [isTopListening, setIsTopListening] = useState<boolean>(false);
  const [topVoiceNotice, setTopVoiceNotice] = useState<string>('');
  const topRecognitionRef = useRef<SpeechRecognitionHandle | null>(null);

  // Livre (Textbook) state: Units & Lessons
  const [isExtractingLessons, setIsExtractingLessons] = useState<boolean>(false);
  const [lessonExtractMsg, setLessonExtractMsg] = useState<string>('');
  const [lessonExtractError, setLessonExtractError] = useState<string>('');
  const [selectedUnitId, setSelectedUnitId] = useState<string>('');
  const [selectedLesson, setSelectedLesson] = useState<ExtractedLesson | null>(null);
  const [showLessonList, setShowLessonList] = useState<boolean>(true);
  const [showLivrePagePreview, setShowLivrePagePreview] = useState<boolean>(false);
  const [isManualUnitOpen, setIsManualUnitOpen] = useState<boolean>(false);
  const [manualUnitTitle, setManualUnitTitle] = useState<string>('');
  const [manualUnitPage, setManualUnitPage] = useState<string>('1');
  const [manualUnitError, setManualUnitError] = useState<string>('');

  // Cahier / Page state
  const [pageNumber, setPageNumber] = useState<number>(1);
  const [printedPageNumber, setPrintedPageNumber] = useState<string>('');
  const [cahierQuickPageInput, setCahierQuickPageInput] = useState<string>('1');
  const [cahierTotalPages, setCahierTotalPages] = useState<number>(0);

  // Extra modes (Pasted text & Photo)
  const [pastedText, setPastedText] = useState<string>('');
  const [pastedPageNote, setPastedPageNote] = useState<string>('');
  const [photoData, setPhotoData] = useState<{
    base64: string;
    mimeType: 'image/jpeg';
    previewDataUrl: string;
  } | null>(null);
  const [isCompressingImage, setIsCompressingImage] = useState<boolean>(false);

  // Active snapshots
  const [activeImageSnapshot, setActiveImageSnapshot] = useState<{
    base64: string;
    mimeType: 'image/jpeg';
  } | null>(null);
  const [activeLessonText, setActiveLessonText] = useState<string>('');

  // Activity extraction (for Cahier / Text / Photo)
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [analyzeError, setAnalyzeError] = useState<string>('');
  const [unreadableReason, setUnreadableReason] = useState<string>('');
  const [activities, setActivities] = useState<ActivityItem[]>([]);
  const [selectedActivity, setSelectedActivity] = useState<ActivityItem | null>(null);

  // Bottom Chat State
  const [learningMode, setLearningMode] = useState<LearningMode>('explain');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [chatDraftText, setChatDraftText] = useState<string>('');
  const [isTutorLoading, setIsTutorLoading] = useState<boolean>(false);
  const [tutorError, setTutorError] = useState<string>('');

  const pdfViewerRef = useRef<PdfPageViewerHandle>(null);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const imageFileInputRef = useRef<HTMLInputElement>(null);
  const chatSectionRef = useRef<HTMLDivElement>(null);
  const lessonListRef = useRef<HTMLDivElement>(null);
  const isAnalyzeInFlightRef = useRef<boolean>(false);
  const isTutorInFlightRef = useRef<boolean>(false);
  const isExtractInFlightRef = useRef<boolean>(false);
  const autoExtractedBookIdsRef = useRef<Set<string>>(new Set());

  const selectedBook = books.find((b) => b.id === selectedBookId) || null;
  const selectedBookType: BookType = resolveBookWorkflowType(selectedBook);
  const livreReferenceBook: StoredBook | null =
    books.find((b) => resolveBookWorkflowType(b) === 'livre') || null;
  const units: ExtractedUnit[] =
    selectedBookType === 'livre' ? selectedBook?.units || [] : [];
  const allLessons: ExtractedLesson[] =
    selectedBookType === 'livre' ? selectedBook?.lessons || [] : [];
  const selectedUnit: ExtractedUnit | null =
    selectedBookType === 'livre'
      ? units.find((u) => u.id === selectedUnitId) || null
      : null;
  const linkedLessons =
    selectedBookType === 'livre' && units.length > 0
      ? linkLessonsToUnits(units, allLessons)
      : allLessons;
  const lessons: ExtractedLesson[] =
    selectedBookType === 'livre'
      ? selectedUnit
        ? linkedLessons.filter((l) => l.unitId === selectedUnit.id)
        : linkedLessons
      : [];

  useEffect(() => {
    setCahierQuickPageInput(String(pageNumber));
  }, [pageNumber]);

  useEffect(() => {
    return () => {
      topRecognitionRef.current?.stop();
    };
  }, []);

  const refreshBooks = async (preferBookId?: string) => {
    setIsLoadingBooks(true);
    try {
      const list = await getBooksForSubject('french');
      setBooks(list);
      let activeBook: StoredBook | null = null;
      if (preferBookId && list.some((b) => b.id === preferBookId)) {
        setSelectedBookId(preferBookId);
        activeBook = list.find((b) => b.id === preferBookId) || null;
      } else if (list.length > 0) {
        activeBook = list.find((b) => b.id === selectedBookId) || list[0];
        setSelectedBookId(activeBook.id);
      } else {
        setSelectedBookId('');
      }
      if (
        !preferBookId &&
        activeBook &&
        resolveBookWorkflowType(activeBook) === 'livre' &&
        activeBook.units === undefined
      ) {
        resetWorkingSessionForBook(activeBook);
        if (!autoExtractedBookIdsRef.current.has(activeBook.id)) {
          autoExtractedBookIdsRef.current.add(activeBook.id);
          handleExtractLessons(activeBook);
        }
      } else if (!preferBookId && activeBook) {
        resetWorkingSessionForBook(activeBook);
      }
    } catch {
      setBooks([]);
      setSelectedBookId('');
    } finally {
      setIsLoadingBooks(false);
    }
  };

  useEffect(() => {
    refreshBooks();
  }, []);

  // Automatically sync workflow when switching between books
  const resetWorkingSessionForBook = (book: StoredBook | null) => {
    setPageNumber(1);
    setPrintedPageNumber('');
    setCahierQuickPageInput('1');
    setCahierTotalPages(book?.pageCount || 0);
    setActivities([]);
    setSelectedActivity(null);
    setAnalyzeError('');
    setUnreadableReason('');
    setLessonExtractMsg('');
    setLessonExtractError('');
    setManualUnitError('');
    setIsManualUnitOpen(false);
    setActiveImageSnapshot(null);
    setActiveLessonText('');
    setMessages([]);
    setTutorError('');

    if (resolveBookWorkflowType(book) === 'livre') {
      setLearningMode('explain');
      setShowLessonList(true);
      const bookUnits = book?.units || [];
      const firstUnit = bookUnits.length > 0 ? bookUnits[0] : null;
      setSelectedUnitId(firstUnit ? firstUnit.id : '');

      const bookLessons = book?.lessons || [];
      const linked = bookUnits.length > 0 ? linkLessonsToUnits(bookUnits, bookLessons) : bookLessons;
      const unitLessons = firstUnit ? linked.filter((l) => l.unitId === firstUnit.id) : linked;

      if (unitLessons.length > 0) {
        setSelectedLesson(unitLessons[0]);
        setPageNumber(unitLessons[0].pageNumber || firstUnit?.pageNumber || 1);
      } else {
        setSelectedLesson(null);
        setPageNumber(firstUnit?.pageNumber || 1);
      }
    } else {
      setLearningMode('step_by_step');
      setSelectedUnitId('');
      setSelectedLesson(null);
    }
  };

  const handleSelectBookId = (nextId: string) => {
    setSourceMode('book');
    setSelectedBookId(nextId);
    const found = books.find((b) => b.id === nextId) || null;
    resetWorkingSessionForBook(found);
    if (
      found &&
      resolveBookWorkflowType(found) === 'livre' &&
      found.units === undefined &&
      !autoExtractedBookIdsRef.current.has(found.id)
    ) {
      autoExtractedBookIdsRef.current.add(found.id);
      handleExtractLessons(found);
    }
  };

  const handleSourceModeChange = (mode: InputSourceMode) => {
    setSourceMode(mode);
    setActivities([]);
    setSelectedActivity(null);
    setAnalyzeError('');
    setUnreadableReason('');
    setActiveImageSnapshot(null);
    setActiveLessonText('');
    setMessages([]);
    setTutorError('');
    setLearningMode(mode === 'book' && selectedBookType === 'livre' ? 'explain' : 'step_by_step');
  };

  const fetchWithTimeout = async (url: string, init: RequestInit): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CLIENT_REQUEST_TIMEOUT_MS);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  };

  const handleExtractLessons = async (targetBook?: StoredBook) => {
    const book = targetBook || selectedBook;
    if (!book || resolveBookWorkflowType(book) !== 'livre') return;
    if (isExtractInFlightRef.current) return;

    isExtractInFlightRef.current = true;
    setIsExtractingLessons(true);
    setLessonExtractError('');
    setLessonExtractMsg('');

    try {
      const inspected = await inspectBookForLessons(book.id);
      const localFallback = fallbackStructureFromInspection(inspected);

      let extractedUnits: ExtractedUnit[] = [];
      let extractedLessons: ExtractedLesson[] = [];
      let serverError = '';

      try {
        const res = await fetchWithTimeout('/api/extract-lessons', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            bookName: book.name,
            totalPages: inspected.totalPages,
            outlineLessons: inspected.outlineLessons,
            pageTexts: inspected.pageTexts,
            tocImages: inspected.tocImages,
          }),
        });
        const data = (await res.json()) as {
          units?: ExtractedUnit[];
          lessons?: ExtractedLesson[];
          error?: string;
        };
        if (res.ok) {
          if (Array.isArray(data.units)) extractedUnits = data.units;
          if (Array.isArray(data.lessons)) extractedLessons = data.lessons;
        } else {
          serverError = data.error || '';
        }
      } catch {
        serverError = 'تعذر الاتصال بالخادم لاستخراج فهرس الوحدات والدروس.';
      }

      const rawUnits =
        extractedUnits.length > 0 ? extractedUnits : localFallback.units;
      const manualUnits = (book.units || []).filter(
        (mu) =>
          mu.isManual &&
          !rawUnits.some((eu) => eu.title.toLowerCase() === mu.title.toLowerCase()),
      );
      const finalUnits = [...rawUnits, ...manualUnits];

      const rawLessons =
        extractedLessons.length > 0 ? extractedLessons : localFallback.lessons;
      const finalLessons =
        finalUnits.length > 0 ? linkLessonsToUnits(finalUnits, rawLessons) : rawLessons;

      const updated = await updateBookInBrowser(book.id, {
        units: finalUnits,
        lessons: finalLessons,
      });
      setBooks((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));

      if (finalUnits.length === 0 && finalLessons.length === 0) {
        setSelectedUnitId('');
        setSelectedLesson(null);
        setIsManualUnitOpen(true);
        setLessonExtractError(
          serverError ||
            'لم يُعثر على فهرس وحدات مقروء تلقائيًا في هذا الكتاب. يمكنك إضافة الوحدات يدويًا أدناه بنفس أسمائها في الكتاب.',
        );
        return;
      }

      const firstUnit = finalUnits[0] || null;
      setSelectedUnitId(firstUnit ? firstUnit.id : '');
      const unitLessons = firstUnit
        ? finalLessons.filter((l) => l.unitId === firstUnit.id)
        : finalLessons;
      const firstLesson = unitLessons[0] || null;
      setSelectedLesson(firstLesson);
      setPageNumber(firstLesson?.pageNumber || firstUnit?.pageNumber || 1);
      setShowLessonList(true);

      if (finalUnits.length > 0 && finalLessons.length > 0) {
        setLessonExtractMsg(
          `تم استخراج ${finalUnits.length} وحدة و${finalLessons.length} درسًا من «${book.name}» وحفظها في مكتبتك.`,
        );
      } else if (finalUnits.length > 0) {
        setLessonExtractMsg(
          `تم استخراج ${finalUnits.length} وحدة من «${book.name}» بنفس ترتيب الكتاب.`,
        );
      } else {
        setLessonExtractMsg(
          `تم استخراج ${finalLessons.length} درسًا من «${book.name}». يمكنك إضافة الوحدات يدويًا إن لزم.`,
        );
        setIsManualUnitOpen(true);
      }
    } catch (err) {
      setIsManualUnitOpen(true);
      setLessonExtractError(
        err instanceof Error ? err.message : 'حدث خطأ أثناء استخراج الوحدات وعناوين الدروس.',
      );
    } finally {
      isExtractInFlightRef.current = false;
      setIsExtractingLessons(false);
    }
  };

  const handleSelectUnit = (unitId: string) => {
    setSelectedUnitId(unitId);
    setActiveImageSnapshot(null);
    setActiveLessonText('');
    const unit = units.find((u) => u.id === unitId) || null;
    const unitLessons = unit
      ? linkedLessons.filter((l) => l.unitId === unit.id)
      : linkedLessons;
    if (unitLessons.length > 0) {
      setSelectedLesson(unitLessons[0]);
      setPageNumber(unitLessons[0].pageNumber || unit?.pageNumber || 1);
    } else {
      setSelectedLesson(null);
      if (unit) {
        setPageNumber(unit.pageNumber || 1);
      }
    }
  };

  const handleAddManualUnit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBook || selectedBookType !== 'livre') return;
    setManualUnitError('');

    const cleanTitle = manualUnitTitle.trim();
    if (!cleanTitle) {
      setManualUnitError('يرجى كتابة اسم الوحدة كما يظهر في كتاب الدروس.');
      return;
    }
    const parsedPage = parseInt(manualUnitPage, 10);
    if (
      Number.isNaN(parsedPage) ||
      parsedPage < 1 ||
      parsedPage > selectedBook.pageCount
    ) {
      setManualUnitError(`رقم صفحة البداية يجب أن يكون بين 1 و ${selectedBook.pageCount}.`);
      return;
    }

    const newUnit: ExtractedUnit = {
      id: `unit_manual_${Date.now()}`,
      number: String(units.length + 1),
      title: cleanTitle,
      pageNumber: parsedPage,
      isManual: true,
    };

    const nextUnits = [...units, newUnit];
    const nextLessons = linkLessonsToUnits(nextUnits, allLessons);
    const updated = await updateBookInBrowser(selectedBook.id, {
      units: nextUnits,
      lessons: nextLessons,
    });
    setBooks((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
    setSelectedUnitId(newUnit.id);
    setSelectedLesson(null);
    setPageNumber(newUnit.pageNumber);
    setManualUnitTitle('');
    setManualUnitPage(String(Math.min(selectedBook.pageCount, newUnit.pageNumber + 1)));
    setIsManualUnitOpen(false);
    setLessonExtractError('');
    setLessonExtractMsg(`تمت إضافة الوحدة «${newUnit.title}» إلى «${selectedBook.name}».`);
  };

  const handleRemoveUnit = async (unitId: string) => {
    if (!selectedBook || selectedBookType !== 'livre') return;
    const nextUnits = units.filter((u) => u.id !== unitId);
    const nextLessons = linkLessonsToUnits(nextUnits, allLessons);
    const updated = await updateBookInBrowser(selectedBook.id, {
      units: nextUnits,
      lessons: nextLessons,
    });
    setBooks((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
    const nextSelected = nextUnits[0] || null;
    setSelectedUnitId(nextSelected ? nextSelected.id : '');
    if (nextSelected) {
      setPageNumber(nextSelected.pageNumber || 1);
    }
  };

  const handleBookUploaded = async (book: StoredBook) => {
    setSourceMode('book');
    await refreshBooks(book.id);
    resetWorkingSessionForBook(book);
    if (resolveBookWorkflowType(book) === 'livre' && book.units === undefined) {
      // Automatically extract units and lessons for newly uploaded or replaced Livre books
      handleExtractLessons(book);
    }
  };

  const handleDeleteSelectedBook = async () => {
    if (!selectedBook) return;
    const deletedId = selectedBook.id;
    await deleteBookFromBrowser(deletedId);
    const remaining = await getBooksForSubject('french');
    setBooks(remaining);
    const nextBook = remaining[0] || null;
    setSelectedBookId(nextBook?.id || '');
    resetWorkingSessionForBook(nextBook);
  };

  const handleTopVoiceToggle = () => {
    setTopVoiceNotice('');
    if (!supportsSpeechRecognition()) {
      setTopVoiceNotice('المتصفح الحالي لا يدعم تسجيل الصوت، يمكنك كتابة سؤالك في حقل الدردشة بالأسفل.');
      chatSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      return;
    }

    if (isTopListening) {
      topRecognitionRef.current?.stop();
      setIsTopListening(false);
      return;
    }

    setIsTopListening(true);
    const handle = startPronunciationRecognition(
      'fr-FR',
      (transcript) => {
        setChatDraftText((prev) => (prev ? `${prev} ${transcript}` : transcript));
        chatSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      },
      () => {
        setIsTopListening(false);
      },
      (err) => {
        setIsTopListening(false);
        setTopVoiceNotice(err);
      },
    );

    if (!handle) {
      setIsTopListening(false);
    } else {
      topRecognitionRef.current = handle;
    }
  };

  const handlePhotoSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setAnalyzeError('');
    setUnreadableReason('');
    setIsCompressingImage(true);
    try {
      const compressed = await compressImageFile(file, 1100, 0.82);
      setPhotoData(compressed);
      setActivities([]);
      setSelectedActivity(null);
    } catch (err) {
      setAnalyzeError(err instanceof Error ? err.message : 'تعذر قراءة الصورة.');
    } finally {
      setIsCompressingImage(false);
    }
  };

  const handleCahierQuickPageSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseInt(cahierQuickPageInput, 10);
    const maxPages = cahierTotalPages || selectedBook?.pageCount || 1;
    if (Number.isNaN(parsed) || parsed < 1 || parsed > maxPages) {
      setAnalyzeError(`رقم الصفحة غير موجود. اختر رقمًا بين 1 و ${maxPages}.`);
      return;
    }
    setAnalyzeError('');
    setPageNumber(parsed);
    setActivities([]);
    setSelectedActivity(null);
    setUnreadableReason('');
  };

  const handleAnalyze = async () => {
    if (isAnalyzeInFlightRef.current) return;
    setAnalyzeError('');
    setUnreadableReason('');
    setActivities([]);
    setSelectedActivity(null);

    if (sourceMode === 'book') {
      if (!selectedBook) {
        setAnalyzeError('يرجى تحميل كتاب واختياره أولاً.');
        return;
      }
      if (!pdfViewerRef.current) {
        setAnalyzeError('عارض الصفحة غير جاهز بعد. انتظر لحظة وحاول مجددًا.');
        return;
      }
    } else if (sourceMode === 'text') {
      if (!pastedText.trim()) {
        setAnalyzeError('يرجى لصق أو كتابة نص النشاط أولاً.');
        return;
      }
    } else if (sourceMode === 'image') {
      if (!photoData) {
        setAnalyzeError('يرجى رفع صورة النشاط أو التقاطها أولاً.');
        return;
      }
    }

    isAnalyzeInFlightRef.current = true;
    setIsAnalyzing(true);
    try {
      let imagePayload: { base64: string; mimeType: 'image/jpeg' } | null = null;

      if (sourceMode === 'book' && pdfViewerRef.current) {
        imagePayload = await pdfViewerRef.current.capturePageImage();
      } else if (sourceMode === 'image' && photoData) {
        imagePayload = { base64: photoData.base64, mimeType: photoData.mimeType };
      }

      setActiveImageSnapshot(imagePayload);

      const response = await fetchWithTimeout('/api/analyze-page', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject: 'french',
          bookType: sourceMode === 'book' ? selectedBookType : undefined,
          bookName:
            sourceMode === 'book'
              ? selectedBook?.name
              : sourceMode === 'text'
              ? 'نص ملصق من الكتاب الورقي'
              : 'صورة نشاط',
          pageNumber:
            sourceMode === 'book'
              ? pageNumber
              : sourceMode === 'text' && pastedPageNote.trim()
              ? pastedPageNote.trim()
              : undefined,
          printedPageNumber:
            sourceMode === 'book' ? printedPageNumber : pastedPageNote.trim() || undefined,
          sourceType: sourceMode === 'book' ? 'pdf' : sourceMode,
          imageBase64: imagePayload?.base64,
          imageMimeType: imagePayload?.mimeType,
          textContent: sourceMode === 'text' ? pastedText.trim() : undefined,
        }),
      });

      const data = (await response.json()) as AnalyzeResponse & { error?: string };
      if (!response.ok) {
        throw new Error(data.error || 'تعذر تحليل الصفحة الآن. حاول مجددًا.');
      }

      if (data.printedPageDetected && sourceMode === 'book' && !printedPageNumber.trim()) {
        setPrintedPageNumber(data.printedPageDetected);
      }

      if (!data.readable) {
        setUnreadableReason(
          data.unreadableReason ||
            'لم أتمكن من قراءة هذه الصفحة بوضوح. جرّب تكبيرها أو استخدام صورة أوضح أو لصق النص.',
        );
        return;
      }

      const extracted = data.activities || [];
      setActivities(extracted);
      if (extracted.length > 0) {
        setSelectedActivity(extracted[0]);
      } else {
        setSelectedActivity(wholePageOption);
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setAnalyzeError('استغرق تحليل الصفحة وقتًا طويلاً. حاول مجددًا.');
      } else if (err instanceof TypeError) {
        setAnalyzeError('يبدو أن الاتصال بالخادم منقطع. تحقق من الشبكة وحاول مجددًا.');
      } else {
        setAnalyzeError(err instanceof Error ? err.message : 'حدث خطأ أثناء تحليل الصفحة.');
      }
    } finally {
      isAnalyzeInFlightRef.current = false;
      setIsAnalyzing(false);
    }
  };

  const callTutorApi = async (params: {
    activity: ActivityItem | null;
    lesson: ExtractedLesson | null;
    mode: LearningMode;
    actionType: TutorActionType;
    userMessage?: string;
    priorHistory: ChatMessage[];
    displayHistory: ChatMessage[];
    overrideImage?: { base64: string; mimeType: 'image/jpeg' } | null;
    overrideText?: string;
  }) => {
    if (isTutorInFlightRef.current) return;
    isTutorInFlightRef.current = true;
    setIsTutorLoading(true);
    setTutorError('');

    try {
      let imagePayload = params.overrideImage !== undefined ? params.overrideImage : activeImageSnapshot;
      let textPayload = params.overrideText !== undefined ? params.overrideText : activeLessonText;

      if (sourceMode === 'book' && selectedBook) {
        if (selectedBookType === 'livre') {
          const targetPage = params.lesson?.pageNumber || pageNumber || 1;
          if (!imagePayload) {
            if (pdfViewerRef.current && showLivrePagePreview) {
              imagePayload = await pdfViewerRef.current.capturePageImage();
              setActiveImageSnapshot(imagePayload);
            } else {
              const snap = await captureBookPageSnapshot(selectedBook.id, targetPage);
              imagePayload = { base64: snap.base64, mimeType: snap.mimeType };
              setActiveImageSnapshot(imagePayload);
              if (snap.pageText && !textPayload) {
                textPayload = snap.pageText;
                setActiveLessonText(snap.pageText);
              }
            }
          }
        } else if (selectedBookType === 'cahier') {
          if (!imagePayload && pdfViewerRef.current) {
            imagePayload = await pdfViewerRef.current.capturePageImage();
            setActiveImageSnapshot(imagePayload);
          }
        }
      } else if (sourceMode === 'image' && !imagePayload && photoData) {
        imagePayload = { base64: photoData.base64, mimeType: photoData.mimeType };
        setActiveImageSnapshot(imagePayload);
      } else if (sourceMode === 'text') {
        textPayload = pastedText.trim();
      }

      let livreReference: LivreReferencePayload | undefined;
      const shouldLookupLivre =
        params.mode === 'step_by_step' &&
        (sourceMode !== 'book' || selectedBookType === 'cahier');
      if (shouldLookupLivre) {
        const querySource = [
          params.activity?.title || '',
          params.activity?.firstLine || '',
          textPayload || '',
          params.userMessage || '',
        ]
          .filter(Boolean)
          .join(' ');
        livreReference = await findLivreReferenceForExercise(
          livreReferenceBook,
          querySource,
        ).catch(() => ({
          livreAvailable: Boolean(livreReferenceBook),
          livreBookName: livreReferenceBook?.name,
          referenceFound: false,
        }));
      }

      const response = await fetchWithTimeout('/api/tutor', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          subject: 'french',
          bookName:
            sourceMode === 'book'
              ? selectedBook?.name
              : sourceMode === 'text'
              ? 'نص ملصق من الكتاب الورقي'
              : 'صورة نشاط',
          bookType: sourceMode === 'book' ? selectedBookType : undefined,
          pageNumber:
            sourceMode === 'book'
              ? selectedBookType === 'livre' && params.lesson
                ? params.lesson.pageNumber
                : pageNumber
              : sourceMode === 'text' && pastedPageNote.trim()
              ? pastedPageNote.trim()
              : undefined,
          printedPageNumber:
            sourceMode === 'book' ? printedPageNumber : pastedPageNote.trim() || undefined,
          selectedUnit:
            sourceMode === 'book' && selectedBookType === 'livre' && selectedUnit
              ? selectedUnit
              : undefined,
          selectedLesson: params.lesson || undefined,
          selectedActivity: params.activity || undefined,
          mode: params.mode,
          actionType: params.actionType,
          userMessage: params.userMessage,
          history: params.priorHistory.map((m) => ({
            role: m.role,
            text: m.text,
            comprehensionStatus: m.comprehensionStatus,
          })),
          imageBase64: sourceMode !== 'text' ? imagePayload?.base64 : undefined,
          imageMimeType: sourceMode !== 'text' ? imagePayload?.mimeType : undefined,
          textContent: textPayload || undefined,
          livreReference,
        }),
      });

      const data = (await response.json()) as {
        reply?: string;
        comprehensionStatus?: ChatMessage['comprehensionStatus'];
        error?: string;
      };
      if (!response.ok || !data.reply) {
        throw new Error(data.error || 'تعذر الحصول على رد من المعلّم الآن.');
      }

      const modelMsg: ChatMessage = {
        id: `m_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        role: 'model',
        text: data.reply,
        timestamp: Date.now(),
        comprehensionStatus: data.comprehensionStatus,
      };
      setMessages([...params.displayHistory, modelMsg]);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setTutorError('تأخر رد المعلّم. حاول الإرسال مجددًا.');
      } else if (err instanceof TypeError) {
        setTutorError('انقطع الاتصال بالإنترنت أو الخادم. حاول الإرسال مجددًا.');
      } else {
        setTutorError(err instanceof Error ? err.message : 'حدث خطأ أثناء التواصل مع المعلّم.');
      }
    } finally {
      isTutorInFlightRef.current = false;
      setIsTutorLoading(false);
    }
  };

  // Start teaching a lesson/unit from Livre (كتاب الدروس)
  const handleStartLivreLesson = async () => {
    if (!selectedBook || selectedBookType !== 'livre') return;
    if (isTutorInFlightRef.current) return;

    const effectiveLesson: ExtractedLesson = selectedLesson || {
      id: selectedUnit ? `unit-lesson-${selectedUnit.id}` : 'lesson-page',
      number: selectedUnit?.number || '1',
      title: selectedUnit
        ? `${selectedUnit.title} (صفحة ${pageNumber})`
        : `درس الصفحة ${pageNumber}`,
      pageNumber,
      unitId: selectedUnit?.id,
    };

    setLearningMode('explain');
    setTutorError('');
    setActiveImageSnapshot(null);
    setActiveLessonText('');

    const unitPrefix = selectedUnit ? `في الوحدة «${selectedUnit.title}» — ` : '';
    const introText = `أريد شرح الدرس ${unitPrefix}«${effectiveLesson.title}» (صفحة ${effectiveLesson.pageNumber}).`;
    const initialUserMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: introText,
      timestamp: Date.now(),
    };
    setMessages([initialUserMsg]);
    chatSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    const snap = await captureBookPageSnapshot(selectedBook.id, effectiveLesson.pageNumber).catch(
      () => null,
    );
    if (snap) {
      setActiveImageSnapshot({ base64: snap.base64, mimeType: snap.mimeType });
      setActiveLessonText(snap.pageText);
    }

    await callTutorApi({
      activity: null,
      lesson: effectiveLesson,
      mode: 'explain',
      actionType: 'start',
      priorHistory: [],
      displayHistory: [initialUserMsg],
      overrideImage: snap ? { base64: snap.base64, mimeType: snap.mimeType } : null,
      overrideText: snap?.pageText || '',
    });
  };

  // Start step-by-step activity solving from Cahier d'activités (كتاب النشاطات) or Text/Photo
  const handleStartActivity = async (mode: LearningMode) => {
    if (isTutorInFlightRef.current) return;
    const targetActivity = selectedActivity || wholePageOption;
    if (!selectedActivity) {
      setSelectedActivity(wholePageOption);
    }

    setLearningMode(mode);
    setTutorError('');

    const introText =
      mode === 'explain'
        ? `أريد شرح الدرس: ${targetActivity.isWholePage ? 'كل الصفحة' : `${targetActivity.type} ${targetActivity.number} - ${targetActivity.title}`}`
        : `أريد حل التمرين كاملًا مع الشرح والربط بكتاب الدروس: ${targetActivity.isWholePage ? 'كل الصفحة' : `${targetActivity.type} ${targetActivity.number} - ${targetActivity.title}`}`;

    const initialUserMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: introText,
      timestamp: Date.now(),
    };
    setMessages([initialUserMsg]);
    chatSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

    await callTutorApi({
      activity: targetActivity,
      lesson: null,
      mode,
      actionType: 'start',
      priorHistory: [],
      displayHistory: [initialUserMsg],
    });
  };

  const handleSendMessage = async (text: string) => {
    if (isTutorInFlightRef.current) return;
    if (sourceMode === 'book' && !selectedBook) {
      setTutorError('يرجى تحميل كتاب واختياره أولاً لكي أتمكن من مساعدتك.');
      return;
    }
    if (sourceMode === 'text' && !pastedText.trim()) {
      setTutorError('يرجى لصق نص النشاط أولاً.');
      return;
    }
    if (sourceMode === 'image' && !photoData) {
      setTutorError('يرجى رفع صورة النشاط أولاً.');
      return;
    }

    const priorHistory = [...messages];
    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text,
      timestamp: Date.now(),
    };
    const displayHistory = [...priorHistory, userMsg];
    setMessages(displayHistory);

    const activeLesson =
      sourceMode === 'book' && selectedBook && selectedBookType === 'livre'
        ? selectedLesson || {
            id: 'lesson-page',
            number: '1',
            title: `صفحة ${pageNumber} من ${selectedBook.name}`,
            pageNumber,
          }
        : null;

    await callTutorApi({
      activity:
        sourceMode === 'book' && selectedBook && selectedBookType === 'livre'
          ? null
          : selectedActivity || wholePageOption,
      lesson: activeLesson,
      mode: learningMode,
      actionType: 'message',
      userMessage: text,
      priorHistory,
      displayHistory,
    });
  };

  const handleQuickAction = async (
    action: Exclude<TutorActionType, 'start' | 'message'>,
  ) => {
    if (isTutorInFlightRef.current) return;
    if (sourceMode === 'book' && !selectedBook) {
      setTutorError('يرجى تحميل كتاب واختياره أولاً.');
      return;
    }
    if (sourceMode === 'text' && !pastedText.trim()) {
      setTutorError('يرجى لصق نص النشاط أولاً.');
      return;
    }
    if (sourceMode === 'image' && !photoData) {
      setTutorError('يرجى رفع صورة النشاط أولاً.');
      return;
    }

    const actionLabelMap: Record<Exclude<TutorActionType, 'start' | 'message'>, string> = {
      next_step: 'الخطوة التالية',
      hint: 'أعطني تلميحًا',
      rephrase: 'اشرح أكثر',
      similar_exercise: 'مثال آخر',
    };

    const priorHistory = [...messages];
    const userMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text: actionLabelMap[action],
      timestamp: Date.now(),
    };
    const displayHistory = [...priorHistory, userMsg];
    setMessages(displayHistory);

    const activeLesson =
      sourceMode === 'book' && selectedBook && selectedBookType === 'livre'
        ? selectedLesson || {
            id: 'lesson-page',
            number: '1',
            title: `صفحة ${pageNumber} من ${selectedBook.name}`,
            pageNumber,
          }
        : null;

    await callTutorApi({
      activity:
        sourceMode === 'book' && selectedBook && selectedBookType === 'livre'
          ? null
          : selectedActivity || wholePageOption,
      lesson: activeLesson,
      mode: learningMode,
      actionType: action,
      priorHistory,
      displayHistory,
    });
  };

  const handleSwitchModeInChat = async (newMode: LearningMode) => {
    if (isTutorInFlightRef.current) return;
    if (newMode === learningMode) return;
    setLearningMode(newMode);

    if (sourceMode === 'book' && !selectedBook) return;

    const priorHistory = [...messages];
    const noteMsg: ChatMessage = {
      id: `u_${Date.now()}`,
      role: 'user',
      text:
        newMode === 'explain'
          ? 'انتقل إلى الشرح التدريجي.'
          : 'انتقل إلى الحل خطوة بخطوة.',
      timestamp: Date.now(),
    };
    const displayHistory = [...priorHistory, noteMsg];
    setMessages(displayHistory);

    await callTutorApi({
      activity: selectedActivity || wholePageOption,
      lesson: selectedBookType === 'livre' ? selectedLesson : null,
      mode: newMode,
      actionType: 'start',
      priorHistory,
      displayHistory,
    });
  };

  const wholePageOption: ActivityItem = {
    id: 'whole-page',
    number: 'الكل',
    title: 'كل الصفحة',
    firstLine: 'العمل على الصفحة المعروضة كاملة',
    type: 'نشاط',
    isWholePage: true,
  };

  const chatContextTitle =
    sourceMode === 'text'
      ? pastedPageNote.trim()
        ? `نص ملصق · ${pastedPageNote.trim()}`
        : 'نص نشاط ملصق'
      : sourceMode === 'image'
      ? 'صورة نشاط خارجي'
      : !selectedBook
      ? 'بانتظار اختيار كتاب'
      : selectedBookType === 'livre'
      ? selectedLesson
        ? selectedLesson.title
        : selectedUnit
        ? selectedUnit.title
        : `كتاب الدروس: ${selectedBook.name}`
      : selectedActivity
      ? selectedActivity.isWholePage
        ? `كل الصفحة ${pageNumber}`
        : `${selectedActivity.title} (صفحة ${pageNumber})`
      : `كتاب النشاطات · صفحة ${pageNumber}`;

  const chatContextSubtitle =
    sourceMode === 'book' && selectedBook
      ? selectedBookType === 'livre'
        ? selectedUnit
          ? `${selectedBook.name} · ${selectedUnit.title}`
          : `${selectedBook.name} · Livre`
        : `${selectedBook.name} · كتاب النشاطات`
      : frenchSubject.gradeLabel;

  return (
    <div className="bg-app-canvas relative min-h-screen text-slate-800 flex flex-col overflow-x-hidden">
      {/* Subtle non-intrusive decorative background motifs (clouds, stars, hearts, flowers, fruits) */}
      <KidBackgroundDecorations />

      {/* Compact Kid-Friendly Brand Header */}
      <header className="relative z-10 border-b border-violet-200/75 bg-white/92 backdrop-blur-xs shadow-[0_2px_16px_-6px_rgba(125,211,252,0.28)]">
        <div className="pastel-ribbon h-1.5 w-full" />
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          {/* Zone 1: Brand + Cartoon Mascot */}
          <div className="flex min-w-0 items-center gap-3">
            {mascotFailed ? (
              <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-500 to-violet-600 text-white shadow-xs">
                <GraduationCap className="h-6 w-6" />
              </span>
            ) : (
              <img
                src={MASCOT_IMAGE_URL}
                alt="معلم الفرنسية الذكي"
                referrerPolicy="no-referrer"
                onError={() => setMascotFailed(true)}
                className="h-12 w-12 shrink-0 rounded-2xl border-2 border-amber-300 bg-amber-50 object-cover ring-4 ring-sky-100/70"
              />
            )}
            <div className="min-w-0">
              <h1 className="font-display truncate text-lg sm:text-xl font-extrabold text-slate-900">
                مساعدي في التعلم
              </h1>
              <p className="truncate text-xs font-bold text-violet-700">
                اللغة الفرنسية · السنة الرابعة ابتدائي (9–10 سنوات)
              </p>
            </div>
          </div>

          {/* Zone 2: Secondary Mode Switchers (preserve Text/Photo tools cleanly) */}
          <nav className="hidden md:flex items-center gap-6 text-sm font-bold text-slate-600">
            <button
              type="button"
              onClick={() => handleSourceModeChange('book')}
              className={`whitespace-nowrap shrink-0 transition-colors ${
                sourceMode === 'book'
                  ? 'text-violet-700 underline underline-offset-8 decoration-2 decoration-violet-500'
                  : 'hover:text-slate-900'
              }`}
            >
              مكتبة الكتب
            </button>
            <button
              type="button"
              onClick={() => handleSourceModeChange('text')}
              className={`whitespace-nowrap shrink-0 transition-colors ${
                sourceMode === 'text'
                  ? 'text-violet-700 underline underline-offset-8 decoration-2 decoration-violet-500'
                  : 'hover:text-slate-900'
              }`}
            >
              لصق نص
            </button>
            <button
              type="button"
              onClick={() => handleSourceModeChange('image')}
              className={`whitespace-nowrap shrink-0 transition-colors ${
                sourceMode === 'image'
                  ? 'text-violet-700 underline underline-offset-8 decoration-2 decoration-violet-500'
                  : 'hover:text-slate-900'
              }`}
            >
              صورة نشاط
            </button>
          </nav>

          {/* Zone 3: Primary Privacy Assurance */}
          <div className="hidden sm:flex items-center gap-1.5 text-xs font-bold text-emerald-700 whitespace-nowrap shrink-0">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            <span>كتبك محفوظة في متصفحك فقط</span>
          </div>
        </div>
      </header>

      <main className="relative z-10 mx-auto w-full max-w-6xl flex-1 px-4 py-5 sm:px-6 space-y-6">
        {/* TOP BAR: تحميل كتاب · اختيار الكتاب · تسجيل الصوت */}
        <section
          aria-label="شريط التحكم الرئيسي"
          className="card-playful rounded-[28px] border-2 border-sky-200/80 bg-white/95 p-4 sm:p-5 space-y-3"
        >
          <div className="grid grid-cols-1 gap-3 md:grid-cols-12 md:items-center">
            {/* 1. تحميل كتاب */}
            <div className="md:col-span-3">
              <button
                type="button"
                onClick={() => {
                  setBookToReplace(null);
                  setIsUploadModalOpen(true);
                }}
                className="btn-press flex min-h-[54px] w-full items-center justify-center gap-2.5 rounded-2xl bg-gradient-to-l from-sky-500 to-sky-600 px-5 py-3 text-base font-extrabold text-white shadow-sm hover:from-sky-600 hover:to-sky-700 whitespace-nowrap"
              >
                <BookPlus className="h-5 w-5" />
                <span>تحميل كتاب</span>
              </button>
            </div>

            {/* 2. اختيار الكتاب (Dropdown) + Replace/Delete controls */}
            <div className="md:col-span-6">
              <div className="flex items-center gap-2">
                <div className="relative min-w-0 flex-1">
                  <label htmlFor="book-selector" className="sr-only">
                    اختيار الكتاب
                  </label>
                  <select
                    id="book-selector"
                    aria-label="اختيار الكتاب"
                    value={selectedBookId}
                    disabled={isLoadingBooks || books.length === 0}
                    onChange={(e) => handleSelectBookId(e.target.value)}
                    className="min-h-[54px] w-full appearance-none rounded-2xl border-2 border-violet-200/90 bg-[#FCFDFE] py-2.5 pr-4 pl-10 text-sm sm:text-base font-bold text-slate-900 transition-colors focus:border-sky-400 focus:bg-white focus:outline-none focus:ring-3 focus:ring-sky-200/60 disabled:opacity-60"
                  >
                    {isLoadingBooks ? (
                      <option value="">جارٍ تحميل الكتب...</option>
                    ) : books.length === 0 ? (
                      <option value="">اختيار الكتاب (لا توجد كتب مرفوعة بعد)</option>
                    ) : (
                      books.map((book, index) => (
                        <option key={book.id} value={book.id}>
                          {index === 0 &&
                          book.name.trim().startsWith('كراس النشاطات') &&
                          book.bookType === 'livre'
                            ? 'كراس النشاطات – كتاب التمارين'
                            : `${book.name} — ${
                                book.bookType === 'livre'
                                  ? 'كتاب الدروس (Livre)'
                                  : "كتاب النشاطات (Cahier d'activités)"
                              }`}
                        </option>
                      ))
                    )}
                  </select>
                  <ChevronDown
                    aria-hidden="true"
                    className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-violet-600"
                  />
                </div>

                {selectedBook && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setBookToReplace(selectedBook);
                        setIsUploadModalOpen(true);
                      }}
                      title="استبدال أو تعديل الكتاب"
                      aria-label={`استبدال ${selectedBook.name}`}
                      className="btn-press flex h-[54px] w-[50px] items-center justify-center rounded-2xl border-2 border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100"
                    >
                      <RefreshCw className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={handleDeleteSelectedBook}
                      title="حذف الكتاب من المتصفح"
                      aria-label={`حذف ${selectedBook.name}`}
                      className="btn-press flex h-[54px] w-[50px] items-center justify-center rounded-2xl border-2 border-pink-200 bg-pink-50 text-pink-700 hover:bg-pink-100"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* 3. تسجيل الصوت */}
            <div className="md:col-span-3">
              <button
                type="button"
                onClick={handleTopVoiceToggle}
                className={`btn-press flex min-h-[54px] w-full items-center justify-center gap-2 rounded-2xl border-2 px-5 py-3 text-base font-extrabold whitespace-nowrap shadow-xs ${
                  isTopListening
                    ? 'border-pink-400 bg-gradient-to-l from-pink-100 to-rose-100 text-pink-950'
                    : 'border-amber-300 bg-gradient-to-l from-amber-200 to-yellow-100 text-amber-950 hover:from-amber-300 hover:to-yellow-200'
                }`}
              >
                {isTopListening ? (
                  <>
                    <MicOff className="h-5 w-5" />
                    <span>إيقاف التسجيل</span>
                  </>
                ) : (
                  <>
                    <Mic className="h-5 w-5 text-amber-800" />
                    <span>تسجيل الصوت</span>
                  </>
                )}
              </button>
            </div>
          </div>

          {/* Mobile Mode Links & Voice Notice */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-xs">
            <div className="flex md:hidden flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleSourceModeChange('book')}
                className={`btn-press rounded-xl px-3 py-1.5 font-bold ${
                  sourceMode === 'book' ? 'bg-violet-600 text-white' : 'bg-violet-50 text-violet-900'
                }`}
              >
                الكتب ({books.length})
              </button>
              <button
                type="button"
                onClick={() => handleSourceModeChange('text')}
                className={`btn-press rounded-xl px-3 py-1.5 font-bold ${
                  sourceMode === 'text' ? 'bg-violet-600 text-white' : 'bg-sky-50 text-sky-900'
                }`}
              >
                لصق نص
              </button>
              <button
                type="button"
                onClick={() => handleSourceModeChange('image')}
                className={`btn-press rounded-xl px-3 py-1.5 font-bold ${
                  sourceMode === 'image' ? 'bg-violet-600 text-white' : 'bg-pink-50 text-pink-900'
                }`}
              >
                صورة نشاط
              </button>
            </div>

            <div className="flex items-center gap-1.5 text-emerald-800 font-semibold">
              <ShieldCheck className="h-4 w-4 text-emerald-600 shrink-0" />
              <span>تُحفظ كتبك في المتصفح فقط ولا تُرسل لأي قاعدة بيانات خارجية.</span>
            </div>
          </div>

          {topVoiceNotice && (
            <div className="rounded-2xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-bold text-amber-950">
              {topVoiceNotice}
            </div>
          )}
        </section>

        {/* MIDDLE AREA: Strictly Branched Workspace */}
        {sourceMode === 'book' && (
          <>
            {isLoadingBooks ? (
              <section className="card-playful flex items-center justify-center gap-3 rounded-[28px] border-2 border-violet-200/80 bg-white p-10 text-base font-bold text-slate-600">
                <Loader2 className="h-6 w-6 animate-spin text-violet-600" />
                <span>جارٍ تحميل مكتبة كتب اللغة الفرنسية...</span>
              </section>
            ) : !selectedBook ? (
              /* EMPTY LIBRARY STATE */
              <section className="card-playful relative overflow-hidden rounded-[30px] border-2 border-sky-200/90 bg-gradient-to-l from-white via-[#FCF9FF] to-[#F0F9FF] p-5 sm:p-8">
                <SmilingStarSvg className="pointer-events-none absolute left-5 top-4 h-9 w-9 opacity-80" />
                <DaisyFlowerSvg
                  className="pointer-events-none absolute left-4 bottom-4 h-10 w-10 opacity-75"
                  petalColor="#FBCFE8"
                />
                <CuteHeartSvg
                  className="pointer-events-none absolute right-5 top-4 h-7 w-7 opacity-75"
                  color="#F9A8D4"
                />

                <div className="relative grid grid-cols-1 items-center gap-6 lg:grid-cols-12">
                  <div className="lg:col-span-5">
                    {friendsBannerFailed ? (
                      <div className="flex aspect-[16/10] w-full items-center justify-center rounded-3xl border-2 border-violet-200 bg-gradient-to-br from-sky-100 via-violet-100 to-pink-100 text-violet-700 shadow-xs">
                        <GraduationCap className="h-16 w-16" />
                      </div>
                    ) : (
                      <div className="overflow-hidden rounded-3xl border-2 border-amber-200/90 bg-sky-50 shadow-sm ring-4 ring-white/80">
                        <img
                          src={FRIENDS_BANNER_URL}
                          alt="شخصيات حيوانات كرتونية لطيفة وفواكه مرحة في رحلة تعلم اللغة الفرنسية"
                          referrerPolicy="no-referrer"
                          onError={() => setFriendsBannerFailed(true)}
                          className="aspect-[16/10] w-full object-cover"
                        />
                      </div>
                    )}
                  </div>

                  <div className="lg:col-span-7 flex-1 space-y-3 text-center lg:text-right">
                    <PlayfulFruitGarland className="justify-center lg:justify-start" />
                    <h2 className="font-display text-2xl sm:text-[26px] font-extrabold text-slate-900">
                      أهلًا بك في دروس اللغة الفرنسية!
                    </h2>
                    <p className="max-w-2xl text-base text-slate-600 leading-relaxed">
                      ابدأ بالضغط على <strong className="text-sky-700">«تحميل كتاب»</strong> لرفع
                      كتاب الدروس (<span dir="ltr" className="ltr-inline font-bold">Livre</span>) أو كتاب
                      النشاطات (<span dir="ltr" className="ltr-inline font-bold">Cahier d’activités</span>)
                      بصيغة PDF. ستبقى جميع كتبك محفوظة في جهازك لتختارها في أي وقت.
                    </p>
                  <div className="flex flex-wrap justify-center lg:justify-start gap-3 pt-2">
                      <button
                        type="button"
                        onClick={() => {
                          setBookToReplace(null);
                          setIsUploadModalOpen(true);
                        }}
                        className="btn-press flex min-h-[52px] items-center gap-2 rounded-2xl bg-gradient-to-l from-sky-500 to-sky-600 px-6 py-3 text-base font-extrabold text-white shadow-sm hover:from-sky-600 hover:to-sky-700"
                      >
                        <BookPlus className="h-5 w-5" />
                        <span>تحميل كتاب</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSourceModeChange('text')}
                        className="btn-press flex min-h-[52px] items-center gap-2 rounded-2xl border-2 border-violet-200 bg-violet-50 px-5 py-3 text-sm font-bold text-violet-950 hover:bg-violet-100"
                      >
                        <ClipboardPaste className="h-4 w-4 text-violet-600" />
                        <span>أو الصق نص تمرين</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => handleSourceModeChange('image')}
                        className="btn-press flex min-h-[52px] items-center gap-2 rounded-2xl border-2 border-pink-200 bg-pink-50 px-5 py-3 text-sm font-bold text-pink-950 hover:bg-pink-100"
                      >
                        <Camera className="h-4 w-4 text-pink-600" />
                        <span>أو ارفع صورة تمرين</span>
                      </button>
                    </div>
                  </div>
                </div>
              </section>
            ) : selectedBookType === 'livre' ? (
              /* WORKFLOW A: كتاب الدروس (LIVRE) ONLY */
              <section
                aria-label="مسار كتاب الدروس"
                className="card-playful rounded-[28px] border-2 border-sky-200/80 bg-white p-5 sm:p-6 space-y-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-violet-100 pb-4">
                  <div className="flex items-center gap-3">
                    <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-100 to-violet-100 text-sky-700 shadow-xs">
                      <BookOpen className="h-6 w-6" />
                    </span>
                    <div>
                      <div className="text-xs font-bold text-violet-700">
                        كتاب الدروس · <span dir="ltr" className="ltr-inline">Livre</span> ·{' '}
                        <span className="font-mono-num">{selectedBook.pageCount}</span> صفحة
                      </div>
                      <h2 className="font-display text-xl font-extrabold text-slate-900">
                        {selectedBook.name}
                      </h2>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setShowLessonList((prev) => !prev);
                        lessonListRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                      }}
                      className="btn-press flex min-h-[46px] items-center gap-2 rounded-2xl border-2 border-sky-200 bg-sky-50 px-4 py-2 text-sm font-extrabold text-sky-900 hover:bg-sky-100 whitespace-nowrap"
                    >
                      <BookOpen className="h-4 w-4 text-sky-600" />
                      <span>اختيار الدرس</span>
                    </button>

                    <button
                      type="button"
                      disabled={isExtractingLessons}
                      onClick={() => handleExtractLessons(selectedBook)}
                      className="btn-press flex min-h-[46px] items-center gap-2 rounded-2xl border-2 border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-extrabold text-emerald-900 hover:bg-emerald-100 disabled:opacity-60 whitespace-nowrap"
                    >
                      {isExtractingLessons ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          <span>جارٍ تحليل الفهرس والوحدات...</span>
                        </>
                      ) : (
                        <>
                          <FileSearch className="h-4 w-4 text-emerald-600" />
                          <span>استخراج الوحدات والدروس</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {lessonExtractMsg && (
                  <div className="rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-950">
                    {lessonExtractMsg}
                  </div>
                )}

                {lessonExtractError && (
                  <div className="flex items-start gap-2.5 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm font-bold text-amber-950">
                    <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
                    <span>{lessonExtractError}</span>
                  </div>
                )}

                {/* UNITÉS SECTION: اختيار الوحدة + إضافة وحدة يدويًا */}
                <div className="rounded-3xl border-2 border-violet-200/80 bg-gradient-to-l from-[#FAF7FF] via-white to-sky-50/40 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <label
                      htmlFor="unit-selector"
                      className="font-display flex items-center gap-2 text-base font-extrabold text-slate-900"
                    >
                      <Layers className="h-5 w-5 text-violet-600" />
                      <span>اختيار الوحدة</span>
                      {units.length > 0 && (
                        <span className="text-xs font-bold text-violet-700">({units.length})</span>
                      )}
                    </label>

                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setManualUnitError('');
                          setIsManualUnitOpen((prev) => !prev);
                        }}
                        className="btn-press flex min-h-[40px] items-center gap-1.5 rounded-2xl border border-amber-300 bg-amber-50 px-3.5 py-1.5 text-xs font-extrabold text-amber-950 hover:bg-amber-100 whitespace-nowrap"
                      >
                        <Plus className="h-4 w-4 text-amber-700" />
                        <span>إضافة وحدة يدويًا</span>
                      </button>

                      {selectedUnit?.isManual && (
                        <button
                          type="button"
                          onClick={() => handleRemoveUnit(selectedUnit.id)}
                          aria-label={`حذف الوحدة ${selectedUnit.title}`}
                          title="حذف الوحدة المضافة يدويًا"
                          className="btn-press flex h-[40px] w-[40px] items-center justify-center rounded-2xl border border-pink-200 bg-pink-50 text-pink-700 hover:bg-pink-100"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* «اختيار الوحدة» Dropdown */}
                  <div className="relative">
                    <select
                      id="unit-selector"
                      aria-label="اختيار الوحدة"
                      value={selectedUnitId}
                      disabled={isExtractingLessons || units.length === 0}
                      onChange={(e) => handleSelectUnit(e.target.value)}
                      className="min-h-[48px] w-full appearance-none rounded-2xl border-2 border-violet-200 bg-white py-2.5 pr-4 pl-10 text-sm sm:text-base font-bold text-slate-900 transition-colors focus:border-violet-500 focus:outline-none focus:ring-3 focus:ring-violet-200/60 disabled:opacity-65"
                    >
                      {isExtractingLessons ? (
                        <option value="">جارٍ استخراج وحدات الكتاب...</option>
                      ) : units.length === 0 ? (
                        <option value="">لم تُستخرج وحدات بعد — أضف وحدة يدويًا أدناه</option>
                      ) : (
                        units.map((unit) => (
                          <option key={unit.id} value={unit.id}>
                            {unit.title} — صفحة {unit.pageNumber}
                          </option>
                        ))
                      )}
                    </select>
                    <ChevronDown
                      aria-hidden="true"
                      className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-violet-600"
                    />
                  </div>

                  {/* Visual Units List in Book Order */}
                  {units.length > 0 && (
                    <div
                      aria-label="قائمة الوحدات"
                      className="flex flex-wrap gap-2 pt-1"
                    >
                      {units.map((unit) => {
                        const active = unit.id === selectedUnitId;
                        return (
                          <button
                            key={unit.id}
                            type="button"
                            onClick={() => handleSelectUnit(unit.id)}
                            className={`btn-press flex min-h-[40px] items-center gap-2 rounded-2xl border px-3.5 py-2 text-xs sm:text-sm font-bold text-right ${
                              active
                                ? 'border-violet-600 bg-gradient-to-l from-violet-600 to-sky-600 text-white shadow-xs'
                                : 'border-violet-200 bg-white text-slate-800 hover:border-violet-400 hover:bg-violet-50/70'
                            }`}
                          >
                            <span dir="auto" className="font-french">{unit.title}</span>
                            <span
                              className={`font-mono-num text-[11px] ${
                                active ? 'text-sky-100' : 'text-slate-500'
                              }`}
                            >
                              ص.{unit.pageNumber}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {/* Manual Unit Entry Form (when TOC extraction fails or user adds custom units) */}
                  {isManualUnitOpen && (
                    <form
                      onSubmit={handleAddManualUnit}
                      noValidate
                      className="rounded-2xl border-2 border-amber-200/90 bg-[#FFFDF7] p-4 space-y-3 shadow-xs"
                    >
                      <div className="text-xs font-extrabold text-slate-800">
                        إضافة وحدة جديدة يدويًا (حسب فهرس كتابك):
                      </div>
                      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
                        <div className="sm:col-span-8">
                          <label htmlFor="manual-unit-title" className="sr-only">
                            اسم الوحدة
                          </label>
                          <input
                            id="manual-unit-title"
                            type="text"
                            value={manualUnitTitle}
                            onChange={(e) => setManualUnitTitle(e.target.value)}
                            placeholder="مثال: Unité 1 : Bonjour !"
                            className="min-h-[44px] w-full rounded-2xl border-2 border-violet-200 bg-white px-3.5 py-2 text-sm font-bold text-slate-900 focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-200/60"
                          />
                        </div>
                        <div className="sm:col-span-4 flex items-center gap-2">
                          <label
                            htmlFor="manual-unit-page"
                            className="text-xs font-bold text-slate-600 whitespace-nowrap"
                          >
                            صفحة:
                          </label>
                          <input
                            id="manual-unit-page"
                            type="number"
                            min={1}
                            max={selectedBook.pageCount}
                            value={manualUnitPage}
                            onChange={(e) => setManualUnitPage(e.target.value)}
                            className="font-mono-num min-h-[44px] w-full rounded-2xl border-2 border-violet-200 bg-white px-3 py-2 text-center text-sm font-bold text-slate-900 focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-200/60"
                          />
                        </div>
                      </div>
                      {manualUnitError && (
                        <p className="text-xs font-bold text-pink-800">{manualUnitError}</p>
                      )}
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setIsManualUnitOpen(false);
                            setManualUnitError('');
                          }}
                          className="btn-press min-h-[40px] rounded-2xl border-2 border-slate-200 bg-white px-4 py-1.5 text-xs font-bold text-slate-700 hover:bg-slate-50"
                        >
                          إلغاء
                        </button>
                        <button
                          type="submit"
                          className="btn-press min-h-[40px] rounded-2xl bg-gradient-to-l from-sky-500 to-violet-600 px-5 py-1.5 text-xs font-extrabold text-white shadow-xs hover:from-sky-600 hover:to-violet-700"
                        >
                          حفظ الوحدة
                        </button>
                      </div>
                    </form>
                  )}
                </div>

                {/* Extracted Lessons List (filtered by Selected Unit when units exist) */}
                {showLessonList && (
                  <div ref={lessonListRef} className="space-y-3">
                    {lessons.length > 0 ? (
                      <>
                        <div className="flex items-center justify-between text-sm font-bold text-slate-700">
                          <span>
                            {selectedUnit
                              ? `دروس الوحدة «${selectedUnit.title}» (${lessons.length}):`
                              : `قائمة الدروس المستخرجة من الكتاب (${lessons.length}):`}
                          </span>
                          <span className="text-xs text-slate-500">اضغط على الدرس الذي تريد تعلّمه</span>
                        </div>

                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                          {lessons.map((lesson) => {
                            const isSelected = selectedLesson?.id === lesson.id;
                            return (
                              <button
                                key={lesson.id}
                                type="button"
                                onClick={() => {
                                  setSelectedLesson(lesson);
                                  setPageNumber(lesson.pageNumber || 1);
                                  setActiveImageSnapshot(null);
                                  setActiveLessonText('');
                                }}
                                className={`btn-press flex flex-col items-start gap-1.5 rounded-2xl border-2 p-4 text-right ${
                                  isSelected
                                    ? 'border-sky-500 bg-gradient-to-br from-sky-50 to-violet-50/70 ring-2 ring-sky-300/50 shadow-xs'
                                    : 'border-slate-200/80 bg-white hover:border-violet-300 hover:bg-[#FCF9FF]'
                                }`}
                              >
                                <div className="flex w-full items-center justify-between gap-2 text-xs font-bold text-violet-700">
                                  <span>
                                    درس {lesson.number} · صفحة{' '}
                                    <span className="font-mono-num">{lesson.pageNumber}</span>
                                  </span>
                                  {isSelected && (
                                    <CheckCircle2 className="h-4 w-4 text-sky-600 shrink-0" />
                                  )}
                                </div>
                                <div
                                  dir="auto"
                                  className="font-french text-sm sm:text-base font-extrabold text-slate-900 line-clamp-2"
                                >
                                  {lesson.title}
                                </div>
                              </button>
                            );
                          })}
                        </div>
                      </>
                    ) : (
                      <div className="rounded-3xl border-2 border-dashed border-sky-200 bg-sky-50/40 p-5 text-center space-y-2">
                        <p className="text-sm font-bold text-slate-700">
                          {isExtractingLessons
                            ? 'جارٍ قراءة فهرس الكتاب لاستخراج الوحدات وعناوين الدروس...'
                            : selectedUnit
                            ? `الوحدة المختارة «${selectedUnit.title}» تبدأ في صفحة ${selectedUnit.pageNumber}. اضغط «شرح الدرس» للبدء أو اختر رقم الصفحة أدناه.`
                            : 'لم تُعرض دروس مستخرجة بعد. اضغط «استخراج الوحدات والدروس» أو أضف وحدة يدويًا أو حدد رقم الصفحة.'}
                        </p>
                        <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                          <label htmlFor="livre-fallback-page" className="text-xs font-bold text-slate-600">
                            رقم الصفحة في الكتاب:
                          </label>
                          <input
                            id="livre-fallback-page"
                            type="number"
                            min={1}
                            max={selectedBook.pageCount}
                            value={pageNumber}
                            onChange={(e) => {
                              const n = parseInt(e.target.value, 10);
                              if (!Number.isNaN(n) && n >= 1 && n <= selectedBook.pageCount) {
                                setPageNumber(n);
                              }
                            }}
                            className="font-mono-num h-10 w-20 rounded-xl border-2 border-violet-200 bg-white px-2 text-center text-sm font-bold text-slate-900 focus:border-sky-400 focus:outline-none"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Selected Unit & Lesson + Primary «شرح الدرس» Action */}
                <div className="flex flex-col gap-3 rounded-3xl border-2 border-emerald-200/80 bg-gradient-to-l from-emerald-50/80 via-white to-sky-50/70 p-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-bold text-emerald-700">
                      {selectedUnit ? `الوحدة: ${selectedUnit.title}` : 'الدرس المختار حاليًا'}
                    </div>
                    <div className="font-display text-base sm:text-lg font-extrabold text-slate-900">
                      {selectedLesson
                        ? `${selectedLesson.title} (صفحة ${selectedLesson.pageNumber})`
                        : selectedUnit
                        ? `${selectedUnit.title} — صفحة ${pageNumber}`
                        : `صفحة ${pageNumber} من ${selectedBook.name}`}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setShowLivrePagePreview((v) => !v)}
                      className="btn-press flex min-h-[48px] items-center gap-2 rounded-2xl border-2 border-violet-200 bg-white px-4 py-2.5 text-sm font-bold text-violet-900 hover:bg-violet-50 whitespace-nowrap"
                    >
                      <Eye className="h-4 w-4 text-violet-600" />
                      <span>{showLivrePagePreview ? 'إخفاء صفحة الدرس' : 'معاينة صفحة الدرس'}</span>
                    </button>

                    <button
                      type="button"
                      disabled={isTutorLoading}
                      onClick={handleStartLivreLesson}
                      className="btn-press flex min-h-[52px] items-center justify-center gap-2 rounded-2xl bg-gradient-to-l from-emerald-500 to-emerald-600 px-6 py-3 text-base font-extrabold text-white shadow-sm hover:from-emerald-600 hover:to-emerald-700 disabled:opacity-60 whitespace-nowrap"
                    >
                      {isTutorLoading ? (
                        <>
                          <Loader2 className="h-5 w-5 animate-spin" />
                          <span>جارٍ تحضير الشرح...</span>
                        </>
                      ) : (
                        <>
                          <PlayCircle className="h-5 w-5" />
                          <span>شرح الدرس</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Optional PDF Page Preview for selected Livre Lesson */}
                {showLivrePagePreview && (
                  <PdfPageViewer
                    ref={pdfViewerRef}
                    bookId={selectedBook.id}
                    bookName={selectedBook.name}
                    pageNumber={pageNumber}
                    printedPageNumber={printedPageNumber}
                    onPageNumberChange={(p) => {
                      setPageNumber(p);
                      setActiveImageSnapshot(null);
                    }}
                    onPrintedPageNumberChange={setPrintedPageNumber}
                    compact
                  />
                )}
              </section>
            ) : (
              /* WORKFLOW B: كتاب النشاطات (CAHIER D'ACTIVITÉS) ONLY */
              <section
                aria-label="مسار كتاب النشاطات"
                className="card-playful rounded-[28px] border-2 border-emerald-200/80 bg-white p-5 sm:p-6 space-y-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-emerald-100 pb-4">
                  <div className="flex items-center gap-3">
                    <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-100 to-amber-100 text-emerald-700 shadow-xs">
                      <ClipboardList className="h-6 w-6" />
                    </span>
                    <div>
                      <div className="text-xs font-bold text-emerald-700">
                        كتاب النشاطات · <span dir="ltr" className="ltr-inline">Cahier d’activités</span> ·{' '}
                        <span className="font-mono-num">{selectedBook.pageCount}</span> صفحة
                      </div>
                      <h2 className="font-display text-xl font-extrabold text-slate-900">
                        {selectedBook.name}
                      </h2>
                    </div>
                  </div>

                  {/* 1 & 2. زر «اختيار الصفحة» + حقل/قائمة لإدخال رقم الصفحة */}
                  <form
                    onSubmit={handleCahierQuickPageSubmit}
                    noValidate
                    className="flex flex-wrap items-center gap-2"
                  >
                    <button
                      type="submit"
                      className="btn-press flex min-h-[44px] items-center gap-1.5 rounded-2xl bg-gradient-to-l from-emerald-500 to-emerald-600 px-4 py-2 text-sm font-extrabold text-white shadow-xs hover:from-emerald-600 hover:to-emerald-700 whitespace-nowrap"
                    >
                      <span>اختيار الصفحة</span>
                    </button>
                    <input
                      type="number"
                      aria-label="إدخال رقم الصفحة في كتاب النشاطات"
                      value={cahierQuickPageInput}
                      onChange={(e) => setCahierQuickPageInput(e.target.value)}
                      className="font-mono-num h-[44px] w-20 rounded-2xl border-2 border-emerald-200 bg-[#FCFDFE] px-2 text-center text-sm font-extrabold text-slate-900 focus:border-emerald-500 focus:outline-none"
                    />
                    <div className="relative">
                      <select
                        aria-label="اختيار سريع لرقم الصفحة"
                        value={pageNumber}
                        onChange={(e) => {
                          const p = parseInt(e.target.value, 10);
                          setPageNumber(p);
                          setActivities([]);
                          setSelectedActivity(null);
                          setAnalyzeError('');
                          setUnreadableReason('');
                        }}
                        className="h-[44px] appearance-none rounded-2xl border-2 border-emerald-200 bg-white py-1 pr-3.5 pl-9 text-xs font-bold text-slate-800 transition-colors focus:border-emerald-500 focus:outline-none focus:ring-3 focus:ring-emerald-200/60"
                      >
                        {Array.from(
                          { length: Math.min(cahierTotalPages || selectedBook.pageCount || 1, 150) },
                          (_, idx) => idx + 1,
                        ).map((num) => (
                          <option key={num} value={num}>
                            صفحة {num}
                          </option>
                        ))}
                      </select>
                      <ChevronDown
                        aria-hidden="true"
                        className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-emerald-700"
                      />
                    </div>
                  </form>
                </div>

                {/* 3, 4, 5. معاينة الصفحة المختارة (PDF.js حقيقي) + أدوات التنقل والتكبير */}
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h3 className="font-display flex items-center gap-2 text-base font-extrabold text-slate-900">
                      <Eye className="h-5 w-5 text-violet-600" />
                      <span>معاينة الصفحة المختارة (صفحة {pageNumber})</span>
                    </h3>
                  </div>

                  <PdfPageViewer
                    ref={pdfViewerRef}
                    bookId={selectedBook.id}
                    bookName={selectedBook.name}
                    pageNumber={pageNumber}
                    printedPageNumber={printedPageNumber}
                    onTotalPagesLoaded={setCahierTotalPages}
                    onPageNumberChange={(p) => {
                      setPageNumber(p);
                      setActivities([]);
                      setSelectedActivity(null);
                      setActiveImageSnapshot(null);
                      setUnreadableReason('');
                      setAnalyzeError('');
                    }}
                    onPrintedPageNumberChange={setPrintedPageNumber}
                  />
                </div>

                {/* Analyze Errors */}
                {analyzeError && (
                  <div className="flex items-start gap-2.5 rounded-2xl border border-pink-300 bg-pink-50 px-4 py-3 text-sm font-bold text-pink-900">
                    <AlertCircle className="mt-0.5 h-5 w-5 shrink-0" />
                    <span>{analyzeError}</span>
                  </div>
                )}

                {unreadableReason && (
                  <div className="rounded-2xl border border-amber-300 bg-amber-50 p-4 text-sm font-bold text-amber-950">
                    {unreadableReason}
                  </div>
                )}

                {/* 6. زر «حلل الصفحة» */}
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={isAnalyzing}
                    onClick={handleAnalyze}
                    className="btn-press flex min-h-[52px] items-center justify-center gap-2 rounded-2xl bg-gradient-to-l from-sky-500 to-violet-600 px-6 py-3 text-base font-extrabold text-white shadow-sm hover:from-sky-600 hover:to-violet-700 disabled:opacity-60 whitespace-nowrap"
                  >
                    {isAnalyzing ? (
                      <>
                        <Loader2 className="h-5 w-5 animate-spin" />
                        <span>جارٍ تحليل الصفحة واستخراج الأنشطة...</span>
                      </>
                    ) : (
                      <>
                        <Sparkles className="h-5 w-5" />
                        <span>حلل الصفحة</span>
                      </>
                    )}
                  </button>

                  {activities.length > 0 && (
                    <button
                      type="button"
                      disabled={isTutorLoading}
                      onClick={() => handleStartActivity('step_by_step')}
                      className="btn-press flex min-h-[52px] items-center justify-center gap-2 rounded-2xl bg-gradient-to-l from-emerald-500 to-emerald-600 px-6 py-3 text-base font-extrabold text-white shadow-sm hover:from-emerald-600 hover:to-emerald-700 disabled:opacity-60 whitespace-nowrap"
                    >
                      {isTutorLoading ? (
                        <>
                          <Loader2 className="h-5 w-5 animate-spin" />
                          <span>جارٍ حل النشاط...</span>
                        </>
                      ) : (
                        <>
                          <PlayCircle className="h-5 w-5" />
                          <span>حل النشاط</span>
                        </>
                      )}
                    </button>
                  )}
                </div>

                {/* Extracted Activities List (Independent Buttons) */}
                {activities.length > 0 && (
                  <div className="space-y-3 border-t border-emerald-100 pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-display text-base font-extrabold text-slate-900">
                        الأنشطة المستخرجة من الصفحة ({activities.length}):
                      </h3>
                      <span className="text-xs font-bold text-slate-500">
                        اختر نشاطًا ثم اضغط «حل النشاط»
                      </span>
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      {activities.map((act) => {
                        const isSelected = selectedActivity?.id === act.id;
                        return (
                          <button
                            key={act.id}
                            type="button"
                            onClick={() => setSelectedActivity(act)}
                            className={`btn-press flex flex-col items-start gap-1.5 rounded-2xl border-2 p-4 text-right ${
                              isSelected
                                ? 'border-emerald-500 bg-gradient-to-br from-emerald-50 to-sky-50/70 ring-2 ring-emerald-300/50 shadow-xs'
                                : 'border-slate-200/80 bg-white hover:border-emerald-300 hover:bg-emerald-50/30'
                            }`}
                          >
                            <div className="flex w-full items-center justify-between gap-2 text-xs font-bold text-emerald-700">
                              <span>
                                {act.type} · رقم {act.number}
                              </span>
                              {isSelected && (
                                <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
                              )}
                            </div>
                            <div dir="auto" className="font-french text-base font-extrabold text-slate-900">
                              {act.title}
                            </div>
                            {act.firstLine && (
                              <p dir="auto" className="font-french line-clamp-2 text-sm text-slate-600">
                                {act.firstLine}
                              </p>
                            )}
                          </button>
                        );
                      })}

                      <button
                        type="button"
                        onClick={() => setSelectedActivity(wholePageOption)}
                        className={`btn-press flex flex-col items-start justify-center gap-1.5 rounded-2xl border-2 p-4 text-right ${
                          selectedActivity?.isWholePage
                            ? 'border-emerald-500 bg-gradient-to-br from-emerald-50 to-amber-50/70 ring-2 ring-emerald-300/50 shadow-xs'
                            : 'border-dashed border-violet-300 bg-[#FCF9FF] hover:border-emerald-400'
                        }`}
                      >
                        <div className="flex w-full items-center justify-between">
                          <span className="text-xs font-bold text-violet-700">خيار شامل</span>
                          {selectedActivity?.isWholePage && (
                            <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
                          )}
                        </div>
                        <div className="font-display text-base font-extrabold text-slate-900">
                          كل الصفحة
                        </div>
                        <p className="text-sm text-slate-600">
                          مساعدة في الصفحة كاملةً خطوة بخطوة
                        </p>
                      </button>
                    </div>
                  </div>
                )}
              </section>
            )}
          </>
        )}

        {/* PRESERVED EXTRA MODE: Paste Text */}
        {sourceMode === 'text' && (
          <section className="card-playful rounded-[28px] border-2 border-violet-200/80 bg-white p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-violet-100 pb-3">
              <div className="flex items-center gap-3">
                {foxPenguinFailed ? (
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-violet-100 text-violet-700">
                    <FileText className="h-6 w-6" />
                  </span>
                ) : (
                  <img
                    src={FOX_PENGUIN_IMAGE_URL}
                    alt="ثعلب وبطريق كرتونيان يقرآن كتابًا"
                    referrerPolicy="no-referrer"
                    onError={() => setFoxPenguinFailed(true)}
                    className="h-12 w-12 shrink-0 rounded-2xl border-2 border-violet-200 bg-violet-50 object-cover shadow-xs"
                  />
                )}
                <h2 className="font-display text-lg font-extrabold text-slate-900">
                  لصق نص درس أو نشاط فرنسي
                </h2>
              </div>
              <button
                type="button"
                onClick={() => handleSourceModeChange('book')}
                className="text-xs font-bold text-violet-700 hover:underline"
              >
                العودة إلى مكتبة الكتب
              </button>
            </div>

            <textarea
              id="pasted-activity-text"
              rows={5}
              value={pastedText}
              onChange={(e) => setPastedText(e.target.value)}
              placeholder='مثال: Activité 1 : Lis le dialogue : "Bonjour ! Je m’appelle Amine."'
              className="w-full rounded-2xl border-2 border-violet-200/80 bg-[#FCFDFE] p-4 text-base text-slate-900 focus:border-sky-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-sky-200/60"
            />

            <div className="flex flex-wrap items-end gap-3">
              <div className="w-48">
                <label htmlFor="pasted-page-note" className="mb-1 block text-xs font-bold text-slate-600">
                  رقم الصفحة (اختياري)
                </label>
                <input
                  id="pasted-page-note"
                  type="text"
                  value={pastedPageNote}
                  onChange={(e) => setPastedPageNote(e.target.value)}
                  placeholder="مثال: صفحة 18"
                  className="w-full rounded-2xl border-2 border-violet-200 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-sky-400 focus:outline-none"
                />
              </div>

              <button
                type="button"
                disabled={isAnalyzing}
                onClick={handleAnalyze}
                className="btn-press flex min-h-[48px] items-center gap-2 rounded-2xl bg-gradient-to-l from-sky-500 to-violet-600 px-6 py-2.5 text-base font-extrabold text-white shadow-sm hover:from-sky-600 hover:to-violet-700 disabled:opacity-60"
              >
                {isAnalyzing ? <Loader2 className="h-5 w-5 animate-spin" /> : <Sparkles className="h-5 w-5" />}
                <span>حلل النص</span>
              </button>
            </div>

            {analyzeError && (
              <div className="rounded-2xl border border-pink-300 bg-pink-50 px-4 py-3 text-sm font-bold text-pink-900">
                {analyzeError}
              </div>
            )}

            {activities.length > 0 && (
              <div className="space-y-3 border-t border-violet-100 pt-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {activities.map((act) => (
                    <button
                      key={act.id}
                      type="button"
                      onClick={() => setSelectedActivity(act)}
                      className={`btn-press flex flex-col items-start gap-1 rounded-2xl border-2 p-3.5 text-right ${
                        selectedActivity?.id === act.id
                          ? 'border-sky-500 bg-sky-50/80 shadow-xs'
                          : 'border-slate-200 bg-white hover:border-violet-300'
                      }`}
                    >
                      <span className="text-xs font-bold text-violet-700">
                        {act.type} · رقم {act.number}
                      </span>
                      <span dir="auto" className="font-french font-extrabold text-slate-900">
                        {act.title}
                      </span>
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-2.5">
                  <button
                    type="button"
                    disabled={isTutorLoading}
                    onClick={() => handleStartActivity('explain')}
                    className="btn-press flex min-h-[48px] items-center justify-center gap-2 rounded-2xl border-2 border-sky-500 bg-sky-50 px-5 py-2.5 text-sm font-extrabold text-sky-900 hover:bg-sky-100 disabled:opacity-60"
                  >
                    {isTutorLoading && learningMode === 'explain' ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>جارٍ التحضير...</span>
                      </>
                    ) : (
                      <span>شرح الدرس</span>
                    )}
                  </button>
                  <button
                    type="button"
                    disabled={isTutorLoading}
                    onClick={() => handleStartActivity('step_by_step')}
                    className="btn-press flex min-h-[48px] items-center justify-center gap-2 rounded-2xl bg-gradient-to-l from-emerald-500 to-emerald-600 px-5 py-2.5 text-sm font-extrabold text-white shadow-xs hover:from-emerald-600 hover:to-emerald-700 disabled:opacity-60"
                  >
                    {isTutorLoading && learningMode === 'step_by_step' ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span>جارٍ الحل...</span>
                      </>
                    ) : (
                      <span>حل النشاط</span>
                    )}
                  </button>
                </div>
              </div>
            )}
          </section>
        )}

        {/* PRESERVED EXTRA MODE: Photo / Camera */}
        {sourceMode === 'image' && (
          <section className="card-playful rounded-[28px] border-2 border-pink-200/80 bg-white p-5 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-pink-100 pb-3">
              <div className="flex items-center gap-3">
                {bearKittyFailed ? (
                  <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-pink-100 text-pink-700">
                    <Camera className="h-6 w-6" />
                  </span>
                ) : (
                  <img
                    src={BEAR_KITTY_IMAGE_URL}
                    alt="دب وقطة لطيفان مع فواكه مرحة"
                    referrerPolicy="no-referrer"
                    onError={() => setBearKittyFailed(true)}
                    className="h-12 w-12 shrink-0 rounded-2xl border-2 border-pink-200 bg-pink-50 object-cover shadow-xs"
                  />
                )}
                <h2 className="font-display text-lg font-extrabold text-slate-900">
                  صورة نشاط أو ورقة تمرين فرنسي
                </h2>
              </div>
              <button
                type="button"
                onClick={() => handleSourceModeChange('book')}
                className="text-xs font-bold text-violet-700 hover:underline"
              >
                العودة إلى مكتبة الكتب
              </button>
            </div>

            <input
              ref={cameraInputRef}
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handlePhotoSelect}
              className="hidden"
            />
            <input
              ref={imageFileInputRef}
              type="file"
              accept="image/*"
              onChange={handlePhotoSelect}
              className="hidden"
            />

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <button
                type="button"
                disabled={isCompressingImage}
                onClick={() => cameraInputRef.current?.click()}
                className="btn-press flex min-h-[56px] items-center justify-center gap-2.5 rounded-2xl border-2 border-sky-200 bg-sky-50/70 px-5 py-3 text-base font-bold text-slate-800 hover:bg-sky-100/70"
              >
                <Camera className="h-5 w-5 text-sky-600" />
                <span>التقاط صورة بالكاميرا</span>
              </button>

              <button
                type="button"
                disabled={isCompressingImage}
                onClick={() => imageFileInputRef.current?.click()}
                className="btn-press flex min-h-[56px] items-center justify-center gap-2.5 rounded-2xl border-2 border-emerald-200 bg-emerald-50/70 px-5 py-3 text-base font-bold text-slate-800 hover:bg-emerald-100/70"
              >
                <ImagePlus className="h-5 w-5 text-emerald-600" />
                <span>رفع صورة من الجهاز</span>
              </button>
            </div>

            {photoData && (
              <div className="rounded-2xl border-2 border-violet-200 bg-[#FCF9FF] p-3">
                <img
                  src={photoData.previewDataUrl}
                  alt="معاينة صورة النشاط"
                  className="mx-auto max-h-[340px] rounded-xl bg-white object-contain"
                />
              </div>
            )}

            <button
              type="button"
              disabled={isAnalyzing || !photoData}
              onClick={handleAnalyze}
              className="btn-press flex min-h-[48px] items-center gap-2 rounded-2xl bg-gradient-to-l from-sky-500 to-violet-600 px-6 py-2.5 text-base font-extrabold text-white shadow-sm hover:from-sky-600 hover:to-violet-700 disabled:opacity-50"
            >
              {isAnalyzing ? <Loader2 className="h-5 w-5 animate-spin" /> : <Sparkles className="h-5 w-5" />}
              <span>حلل الصورة</span>
            </button>

            {analyzeError && (
              <div className="rounded-2xl border border-pink-300 bg-pink-50 px-4 py-3 text-sm font-bold text-pink-900">
                {analyzeError}
              </div>
            )}

            {activities.length > 0 && (
              <div className="space-y-3 border-t border-pink-100 pt-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  {activities.map((act) => (
                    <button
                      key={act.id}
                      type="button"
                      onClick={() => setSelectedActivity(act)}
                      className={`btn-press flex flex-col items-start gap-1 rounded-2xl border-2 p-3.5 text-right ${
                        selectedActivity?.id === act.id
                          ? 'border-emerald-500 bg-emerald-50 shadow-xs'
                          : 'border-slate-200 bg-white hover:border-pink-300'
                      }`}
                    >
                      <span className="text-xs font-bold text-emerald-700">
                        {act.type} · رقم {act.number}
                      </span>
                      <span dir="auto" className="font-french font-extrabold text-slate-900">
                        {act.title}
                      </span>
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  disabled={isTutorLoading}
                  onClick={() => handleStartActivity('step_by_step')}
                  className="btn-press flex min-h-[48px] items-center justify-center gap-2 rounded-2xl bg-gradient-to-l from-emerald-500 to-emerald-600 px-5 py-2.5 text-sm font-extrabold text-white shadow-xs hover:from-emerald-600 hover:to-emerald-700 disabled:opacity-60"
                >
                  {isTutorLoading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      <span>جارٍ الحل...</span>
                    </>
                  ) : (
                    <span>حل النشاط</span>
                  )}
                </button>
              </div>
            )}
          </section>
        )}

        {/* BOTTOM AREA: Large Persistent Chat Workspace */}
        <div ref={chatSectionRef}>
          <TutorChatPanel
            subject={frenchSubject}
            contextTitle={chatContextTitle}
            contextSubtitle={chatContextSubtitle}
            selectedLesson={selectedLesson}
            activity={selectedActivity}
            mode={learningMode}
            messages={messages}
            isLoading={isTutorLoading}
            errorMsg={tutorError}
            draftText={chatDraftText}
            onDraftTextChange={setChatDraftText}
            onSendMessage={handleSendMessage}
            onQuickAction={handleQuickAction}
            onSwitchMode={handleSwitchModeInChat}
            showModeSwitcher={messages.length > 0}
          />
        </div>
      </main>

      {/* Upload / Replace Book Modal */}
      <UploadBookModal
        isOpen={isUploadModalOpen}
        bookToReplace={bookToReplace}
        onClose={() => {
          setIsUploadModalOpen(false);
          setBookToReplace(null);
        }}
        onUploaded={handleBookUploaded}
      />
    </div>
  );
}
