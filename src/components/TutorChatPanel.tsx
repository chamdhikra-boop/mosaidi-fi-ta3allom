import React, { useEffect, useRef, useState } from 'react';
import MASCOT_IMAGE_URL from '../assets/images/bunny_teacher_avatar_1796632157976.jpg';
import CHAT_EMPTY_IMAGE_URL from '../assets/images/bear_kitty_fruits_1796632157516.jpg';
import {
  BookOpen,
  GraduationCap,
  HelpCircle,
  Lightbulb,
  Loader2,
  Mic,
  MicOff,
  Send,
  Sparkles,
  StepForward,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  ActivityItem,
  ChatMessage,
  ExtractedLesson,
  LearningMode,
  SpeechPlaybackMode,
  SpeechSpeed,
  SubjectMeta,
  TutorActionType,
} from '../types';
import {
  SpeechRecognitionHandle,
  playTutorSpeech,
  startPronunciationRecognition,
  stopSpeaking,
  supportsSpeechRecognition,
} from '../utils/speechUtils';
import {
  CuteHeartSvg,
  DaisyFlowerSvg,
  PlayfulFruitGarland,
  SmilingStarSvg,
} from './KidDecorations';

interface TutorChatPanelProps {
  subject: SubjectMeta;
  contextTitle: string;
  contextSubtitle: string;
  selectedLesson?: ExtractedLesson | null;
  activity?: ActivityItem | null;
  mode: LearningMode;
  messages: ChatMessage[];
  isLoading: boolean;
  errorMsg: string;
  externalListening?: boolean;
  onToggleVoiceInput?: () => void;
  draftText: string;
  onDraftTextChange: (val: string) => void;
  onSendMessage: (text: string) => void;
  onQuickAction: (action: Exclude<TutorActionType, 'start' | 'message'>) => void;
  onSwitchMode?: (newMode: LearningMode) => void;
  showModeSwitcher?: boolean;
}


/**
 * Splits mixed Arabic/French text so French segments render in clean LTR isolation.
 */
function renderBidiText(text: string): React.ReactNode {
  const parts = text.split(/([A-Za-zÀ-ÖØ-öø-ÿŒœÆæ][A-Za-zÀ-ÖØ-öø-ÿŒœÆæ0-9\s,'’"?!.;:-]*)/g);
  return parts.map((part, idx) => {
    if (part && /^[A-Za-zÀ-ÖØ-öø-ÿŒœÆæ]/.test(part)) {
      return (
        <span key={idx} dir="ltr" className="ltr-inline font-french font-bold text-indigo-950">
          {part}
        </span>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export const TutorChatPanel: React.FC<TutorChatPanelProps> = ({
  subject,
  contextTitle,
  contextSubtitle,
  selectedLesson,
  activity,
  mode,
  messages,
  isLoading,
  errorMsg,
  draftText,
  onDraftTextChange,
  onSendMessage,
  onQuickAction,
  onSwitchMode,
  showModeSwitcher = false,
}) => {
  const [speakingState, setSpeakingState] = useState<{
    msgId: string;
    mode: SpeechPlaybackMode;
  } | null>(null);
  const [loadingAudioKey, setLoadingAudioKey] = useState<string | null>(null);
  const [speechSpeed, setSpeechSpeed] = useState<SpeechSpeed>('normal');
  const [isListening, setIsListening] = useState(false);
  const [speechNotice, setSpeechNotice] = useState('');
  const [mascotFailed, setMascotFailed] = useState(false);
  const [emptyArtFailed, setEmptyArtFailed] = useState(false);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const recognitionRef = useRef<SpeechRecognitionHandle | null>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  const speechLang = subject.speechLang;
  const canRecognize = supportsSpeechRecognition();

  useEffect(() => {
    if (messages.length > 0 || isLoading) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  }, [messages.length, isLoading]);

  useEffect(() => {
    return () => {
      stopSpeaking();
      recognitionRef.current?.stop();
    };
  }, []);

  const lastSubmitAtRef = useRef<number>(0);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const now = Date.now();
    const trimmed = draftText.trim();
    if (!trimmed || isLoading || now - lastSubmitAtRef.current < 350) return;
    lastSubmitAtRef.current = now;
    onDraftTextChange('');
    setSpeechNotice('');
    onSendMessage(trimmed);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSubmit(e);
    }
  };

  const handleListenToggle = async (msg: ChatMessage, mode: SpeechPlaybackMode) => {
    setSpeechNotice('');
    const currentKey = `${msg.id}:${mode}`;
    const isSamePlaying = speakingState?.msgId === msg.id && speakingState?.mode === mode;

    if (isSamePlaying || loadingAudioKey === currentKey) {
      stopSpeaking();
      setSpeakingState(null);
      setLoadingAudioKey(null);
      return;
    }

    await playTutorSpeech({
      text: msg.text,
      mode,
      speed: speechSpeed,
      onLoadingChange: (loading) => {
        setLoadingAudioKey(loading ? currentKey : null);
      },
      onStart: () => {
        setSpeakingState({ msgId: msg.id, mode });
      },
      onEnd: () => {
        setSpeakingState(null);
        setLoadingAudioKey(null);
      },
      onError: (errMsg) => {
        setSpeakingState(null);
        setLoadingAudioKey(null);
        setSpeechNotice(errMsg);
      },
    });
  };

  const handleSpeedChange = (nextSpeed: SpeechSpeed) => {
    if (nextSpeed === speechSpeed) return;
    setSpeechSpeed(nextSpeed);
    if (speakingState || loadingAudioKey) {
      stopSpeaking();
      setSpeakingState(null);
      setLoadingAudioKey(null);
    }
  };

  const handleMicToggle = () => {
    setSpeechNotice('');

    if (!canRecognize) {
      setSpeechNotice('المتصفح الحالي لا يدعم الميكروفون للتحدث، يمكنك كتابة سؤالك أو إجابتك في الحقل.');
      inputRef.current?.focus();
      return;
    }

    if (isListening) {
      recognitionRef.current?.stop();
      setIsListening(false);
      return;
    }

    setIsListening(true);
    const handle = startPronunciationRecognition(
      speechLang,
      (transcript) => {
        onDraftTextChange(draftText ? `${draftText} ${transcript}` : transcript);
      },
      () => {
        setIsListening(false);
      },
      (err) => {
        setIsListening(false);
        setSpeechNotice(err);
      },
    );

    if (!handle) {
      setIsListening(false);
    } else {
      recognitionRef.current = handle;
    }
  };

  return (
    <section
      aria-label="محادثة معلّم الفرنسية الذكي"
      className="card-playful flex flex-col rounded-[28px] border-2 border-violet-200/80 bg-white"
    >
      {/* Tutor Header with Cartoon Teacher Character */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-t-[26px] border-b border-violet-100 bg-gradient-to-l from-sky-50 via-[#F8F5FF] to-emerald-50/75 px-4 py-4 sm:px-6">
        <div className="flex min-w-0 items-center gap-3.5">
          {mascotFailed ? (
            <div className="flex h-13 w-13 shrink-0 items-center justify-center rounded-2xl border-2 border-violet-200 bg-gradient-to-br from-sky-100 to-violet-100 text-violet-700 shadow-xs">
              <GraduationCap className="h-7 w-7" />
            </div>
          ) : (
            <img
              src={MASCOT_IMAGE_URL}
              alt="شخصية معلّم الفرنسية الذكي"
              referrerPolicy="no-referrer"
              onError={() => setMascotFailed(true)}
              className="h-13 w-13 shrink-0 rounded-2xl border-2 border-amber-300 bg-amber-50 object-cover ring-4 ring-violet-100/70"
            />
          )}

          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-bold text-violet-700">
              <span>معلّم الفرنسية الذكي – السنة الرابعة ابتدائي</span>
              {contextSubtitle && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-emerald-700">{contextSubtitle}</span>
                </>
              )}
            </div>
            <h3 className="font-display truncate text-base sm:text-lg font-extrabold text-slate-900">
              {contextTitle}
            </h3>
          </div>
        </div>

        {showModeSwitcher && onSwitchMode && (
          <div className="flex items-center gap-1 rounded-2xl border border-violet-200/70 bg-white/80 p-1 shrink-0">
            <button
              type="button"
              onClick={() => onSwitchMode('explain')}
              disabled={isLoading}
              className={`btn-press rounded-xl px-3.5 py-1.5 text-xs font-extrabold whitespace-nowrap shrink-0 ${
                mode === 'explain'
                  ? 'bg-sky-500 text-white shadow-xs'
                  : 'text-slate-600 hover:bg-sky-50 hover:text-slate-900'
              }`}
            >
              شرح تدريجي
            </button>
            <button
              type="button"
              onClick={() => onSwitchMode('step_by_step')}
              disabled={isLoading}
              className={`btn-press rounded-xl px-3.5 py-1.5 text-xs font-extrabold whitespace-nowrap shrink-0 ${
                mode === 'step_by_step'
                  ? 'bg-emerald-500 text-white shadow-xs'
                  : 'text-slate-600 hover:bg-emerald-50 hover:text-slate-900'
              }`}
            >
              حل خطوة بخطوة
            </button>
          </div>
        )}
      </div>

      {/* Conversation History Area */}
      <div className="bg-chat-dots min-h-[250px] max-h-[450px] flex-1 space-y-4 overflow-y-auto p-4 sm:p-6">
        {messages.length === 0 && !isLoading ? (
          <div className="relative flex flex-col items-center justify-center overflow-hidden rounded-3xl border-2 border-dashed border-violet-200 bg-gradient-to-b from-white via-[#FDFBFF] to-sky-50/60 px-5 py-7 text-center">
            <SmilingStarSvg className="pointer-events-none absolute right-5 top-4 h-9 w-9 opacity-80" />
            <DaisyFlowerSvg
              className="pointer-events-none absolute left-5 top-4 h-9 w-9 opacity-75"
              petalColor="#BAE6FD"
            />
            <CuteHeartSvg
              className="pointer-events-none absolute left-6 bottom-4 h-7 w-7 opacity-75"
              color="#FBCFE8"
            />
            {emptyArtFailed ? (
              <span className="flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-sky-100 via-violet-100 to-pink-100 text-violet-700 shadow-xs ring-2 ring-white">
                <BookOpen className="h-8 w-8" />
              </span>
            ) : (
              <img
                src={CHAT_EMPTY_IMAGE_URL}
                alt="دب وقطة كرتونيان فوق غيمة مع فواكه مرحة"
                referrerPolicy="no-referrer"
                onError={() => setEmptyArtFailed(true)}
                className="h-24 w-24 rounded-3xl border-2 border-amber-200 bg-amber-50 object-cover shadow-sm ring-4 ring-white"
              />
            )}
            <p className="font-display mt-3 text-base sm:text-lg font-extrabold text-slate-900">
              أهلًا بك! أنا معلّم الفرنسية الذكي
            </p>
            <p className="mt-1.5 max-w-lg text-sm text-slate-600 leading-relaxed">
              {selectedLesson
                ? `اخترت الدرس «${selectedLesson.title}». اضغط «شرح الدرس» في الأعلى أو اكتب سؤالك هنا لنبدأ معًا خطوة بخطوة.`
                : activity
                ? `اخترت «${activity.title}». اضغط «حل النشاط» في الأعلى أو اكتب محاولتك وسؤالك في الحقل بالأسفل.`
                : 'اختر درسًا أو صفحة من الأعلى، أو اكتب سؤالك هنا في حقل الدردشة وسأساعدك خطوة بخطوة!'}
            </p>
            <PlayfulFruitGarland className="mt-3 opacity-90" />
          </div>
        ) : (
          messages.map((msg) => {
            const isModel = msg.role === 'model';
            const isSpeakingFrench =
              speakingState?.msgId === msg.id && speakingState?.mode === 'french';
            const isSpeakingFull =
              speakingState?.msgId === msg.id && speakingState?.mode === 'full';
            const isLoadingFrench = loadingAudioKey === `${msg.id}:french`;
            const isLoadingFull = loadingAudioKey === `${msg.id}:full`;

            return (
              <div
                key={msg.id}
                className={`flex flex-col ${isModel ? 'items-start' : 'items-end'}`}
              >
                <div
                  className={`max-w-[92%] sm:max-w-[85%] rounded-3xl px-4 py-3.5 text-base leading-relaxed whitespace-pre-wrap ${
                    isModel
                      ? 'rounded-tr-lg border-2 border-sky-200/80 bg-white text-slate-800 shadow-xs'
                      : 'rounded-tl-lg bg-gradient-to-l from-sky-500 to-violet-500 text-white shadow-sm'
                  }`}
                >
                  <div className={`mb-1 text-xs font-bold ${isModel ? 'text-violet-700' : 'text-sky-50'}`}>
                    {isModel ? 'معلّم الفرنسية الذكي – السنة الرابعة ابتدائي' : 'أنت'}
                  </div>
                  <div>{isModel ? renderBidiText(msg.text) : msg.text}</div>

                  {isModel && (
                    <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-violet-100/80 pt-2.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleListenToggle(msg, 'french')}
                          className={`btn-press inline-flex min-h-[40px] items-center gap-1.5 rounded-2xl border px-3.5 py-1.5 text-xs font-bold ${
                            isSpeakingFrench
                              ? 'border-amber-400 bg-amber-100 text-amber-950'
                              : 'border-sky-200 bg-sky-50 text-sky-900 hover:bg-sky-100'
                          }`}
                        >
                          {isLoadingFrench ? (
                            <>
                              <Loader2 className="h-4 w-4 animate-spin text-sky-700" />
                              <span>جارٍ تحضير النطق...</span>
                            </>
                          ) : isSpeakingFrench ? (
                            <>
                              <VolumeX className="h-4 w-4" />
                              <span>إيقاف الصوت</span>
                            </>
                          ) : (
                            <>
                              <Volume2 className="h-4 w-4 text-sky-600" />
                              <span>استمع بالنطق الفرنسي</span>
                            </>
                          )}
                        </button>

                        <button
                          type="button"
                          onClick={() => handleListenToggle(msg, 'full')}
                          className={`btn-press inline-flex min-h-[40px] items-center gap-1.5 rounded-2xl border px-3.5 py-1.5 text-xs font-bold ${
                            isSpeakingFull
                              ? 'border-amber-400 bg-amber-100 text-amber-950'
                              : 'border-emerald-200 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                          }`}
                        >
                          {isLoadingFull ? (
                            <>
                              <Loader2 className="h-4 w-4 animate-spin text-emerald-700" />
                              <span>جارٍ تحضير الشرح...</span>
                            </>
                          ) : isSpeakingFull ? (
                            <>
                              <VolumeX className="h-4 w-4" />
                              <span>إيقاف الشرح</span>
                            </>
                          ) : (
                            <>
                              <Volume2 className="h-4 w-4 text-emerald-600" />
                              <span>استمع للشرح</span>
                            </>
                          )}
                        </button>
                      </div>

                      <div
                        role="group"
                        aria-label="سرعة النطق"
                        className="inline-flex items-center gap-1 rounded-2xl border border-violet-200 bg-[#FAF7FF] p-0.5"
                      >
                        <button
                          type="button"
                          onClick={() => handleSpeedChange('normal')}
                          className={`rounded-xl px-2.5 py-1 text-[11px] font-bold transition-colors ${
                            speechSpeed === 'normal'
                              ? 'bg-violet-600 text-white shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          سرعة طبيعية
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSpeedChange('slow')}
                          className={`rounded-xl px-2.5 py-1 text-[11px] font-bold transition-colors ${
                            speechSpeed === 'slow'
                              ? 'bg-violet-600 text-white shadow-xs'
                              : 'text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          سرعة بطيئة
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}

        {isLoading && (
          <div className="flex items-start">
            <div className="flex items-center gap-2.5 rounded-3xl border-2 border-violet-200 bg-white px-4 py-3 text-sm font-bold text-violet-950 shadow-xs">
              <Loader2 className="h-4 w-4 animate-spin text-violet-600" />
              <span>معلّم الفرنسية الذكي يحضّر الخطوة المناسبة...</span>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Error / Speech Notice */}
      {(errorMsg || speechNotice) && (
        <div className="mx-4 mt-2 rounded-2xl border border-amber-300 bg-amber-50 px-4 py-2.5 text-sm font-bold text-amber-950">
          {errorMsg || speechNotice}
        </div>
      )}

      {/* Quick Guidance Helper Buttons */}
      <div className="border-t border-violet-100 bg-gradient-to-l from-[#FAF7FF] via-white to-sky-50/50 px-4 py-3 sm:px-5">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={isLoading}
            onClick={() => onQuickAction('rephrase')}
            className="btn-press flex min-h-[42px] items-center gap-1.5 rounded-2xl border border-violet-200 bg-violet-50 px-4 py-2 text-sm font-bold text-violet-950 hover:bg-violet-100 disabled:opacity-50 whitespace-nowrap"
          >
            <HelpCircle className="h-4 w-4 text-violet-600" />
            <span>اشرح أكثر</span>
          </button>

          <button
            type="button"
            disabled={isLoading}
            onClick={() => onQuickAction('hint')}
            className="btn-press flex min-h-[42px] items-center gap-1.5 rounded-2xl border border-amber-300/80 bg-amber-50 px-4 py-2 text-sm font-bold text-amber-950 hover:bg-amber-100 disabled:opacity-50 whitespace-nowrap"
          >
            <Lightbulb className="h-4 w-4 text-amber-600" />
            <span>أعطني تلميحًا</span>
          </button>

          <button
            type="button"
            disabled={isLoading}
            onClick={() => onQuickAction('similar_exercise')}
            className="btn-press flex min-h-[42px] items-center gap-1.5 rounded-2xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-sm font-bold text-emerald-950 hover:bg-emerald-100 disabled:opacity-50 whitespace-nowrap"
          >
            <Sparkles className="h-4 w-4 text-emerald-600" />
            <span>مثال آخر</span>
          </button>

          <button
            type="button"
            disabled={isLoading}
            onClick={() => onQuickAction('next_step')}
            className="btn-press flex min-h-[42px] items-center gap-1.5 rounded-2xl border border-pink-200 bg-pink-50 px-4 py-2 text-sm font-bold text-pink-950 hover:bg-pink-100 disabled:opacity-50 whitespace-nowrap"
          >
            <StepForward className="h-4 w-4 text-pink-600" />
            <span>الخطوة التالية</span>
          </button>
        </div>
      </div>

      {/* Large Bottom Chat Input Bar */}
      <form
        onSubmit={handleSubmit}
        className="flex flex-col gap-2.5 rounded-b-[26px] border-t border-violet-100 bg-white p-4 sm:flex-row sm:items-end sm:p-5"
      >
        <div className="min-w-0 flex-1">
          <label htmlFor="student-chat-input" className="sr-only">
            اكتب سؤالك أو إجابتك لمعلّم الفرنسية
          </label>
          <textarea
            id="student-chat-input"
            ref={inputRef}
            rows={2}
            value={draftText}
            onChange={(e) => onDraftTextChange(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={isLoading}
            placeholder="اكتب سؤالك أو إجابتك هنا للتواصل مع المعلّم..."
            className="min-h-[58px] w-full resize-none rounded-2xl border-2 border-violet-200/80 bg-[#FCFDFE] px-4 py-3 text-base text-slate-900 placeholder:text-slate-400 transition-colors focus:border-sky-400 focus:bg-white focus:outline-none focus:ring-3 focus:ring-sky-200/70"
          />
        </div>

        <div className="flex items-center justify-end gap-2 shrink-0">
          <button
            type="button"
            onClick={handleMicToggle}
            disabled={isLoading}
            className={`btn-press flex min-h-[54px] items-center justify-center gap-2 rounded-2xl border-2 px-4 py-2.5 text-sm font-extrabold whitespace-nowrap shrink-0 ${
              isListening
                ? 'border-pink-400 bg-pink-50 text-pink-900'
                : 'border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100'
            }`}
            title="تحدّث بالميكروفون للتواصل مع المعلّم"
            aria-label="زر الميكروفون"
          >
            {isListening ? (
              <>
                <MicOff className="h-5 w-5" />
                <span>إيقاف</span>
              </>
            ) : (
              <>
                <Mic className="h-5 w-5 text-amber-600" />
                <span>الميكروفون</span>
              </>
            )}
          </button>

          <button
            type="submit"
            disabled={isLoading || !draftText.trim()}
            className="btn-press flex min-h-[54px] items-center justify-center gap-2 rounded-2xl bg-gradient-to-l from-sky-500 to-violet-600 px-6 py-2.5 text-base font-extrabold text-white shadow-sm hover:from-sky-600 hover:to-violet-700 disabled:opacity-45 whitespace-nowrap shrink-0"
          >
            <Send className="h-5 w-5" />
            <span>إرسال</span>
          </button>
        </div>
      </form>
    </section>
  );
};
