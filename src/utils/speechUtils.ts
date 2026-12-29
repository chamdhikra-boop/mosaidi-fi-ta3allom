import { SpeechPlaybackMode, SpeechSpeed } from '../types';

export function supportsSpeechSynthesis(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function supportsSpeechRecognition(): boolean {
  if (typeof window === 'undefined') return false;
  const win = window as unknown as Record<string, unknown>;
  return Boolean(win.SpeechRecognition || win.webkitSpeechRecognition);
}

/**
 * Extracts French words and sentences from mixed Arabic+French text
 * so native French (fr-FR) TTS reads only French segments cleanly.
 */
export function extractForeignSegments(text: string): string {
  const matches = text.match(/[A-Za-zÀ-ÖØ-öø-ÿŒœÆæ][A-Za-zÀ-ÖØ-öø-ÿŒœÆæ0-9\s,'’"?!.;:-]*/g);
  if (!matches || matches.length === 0) {
    return '';
  }
  const cleaned = matches
    .map((m) => m.replace(/[\s:–—-]+$/g, '').trim())
    .filter((m) => /[A-Za-zÀ-ÖØ-öø-ÿŒœÆæ]/.test(m))
    .map((m) => (/[.?!]$/.test(m) ? m : `${m}.`));
  return cleaned.join(' ');
}

export function cleanFullSpeechText(text: string): string {
  return text
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/\*(.*?)\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#+\s*/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function prepareTtsText(text: string, mode: SpeechPlaybackMode): string {
  return mode === 'french' ? extractForeignSegments(text) : cleanFullSpeechText(text);
}

function selectBestFrenchVoice(
  voices: SpeechSynthesisVoice[],
  lang: 'fr-FR' = 'fr-FR',
): SpeechSynthesisVoice | null {
  if (!voices.length) return null;
  const target = lang.toLowerCase();
  const prefix = target.split('-')[0];

  const scoreVoice = (v: SpeechSynthesisVoice): number => {
    const vLang = v.lang.toLowerCase();
    const vName = v.name.toLowerCase();
    let score = 0;

    if (vLang === target) score += 100;
    else if (vLang.startsWith(prefix)) score += 30;
    else return -1;

    if (
      vName.includes('google') ||
      vName.includes('natural') ||
      vName.includes('neural') ||
      vName.includes('thomas') ||
      vName.includes('denise') ||
      vName.includes('henri') ||
      vName.includes('hortense') ||
      vName.includes('julie') ||
      vName.includes('paul')
    ) {
      score += 40;
    }

    if (vName.includes('espeak') || vName.includes('compact')) {
      score -= 25;
    }

    if (!v.localService) {
      score += 10;
    }

    return score;
  };

  let best: SpeechSynthesisVoice | null = null;
  let bestScore = -1;
  for (const voice of voices) {
    const s = scoreVoice(voice);
    if (s > bestScore) {
      bestScore = s;
      best = voice;
    }
  }
  return best;
}

export function speakText(
  text: string,
  lang: 'fr-FR' = 'fr-FR',
  onEnd?: () => void,
  onError?: () => void,
  speed: SpeechSpeed = 'normal',
): boolean {
  if (!supportsSpeechSynthesis()) {
    onError?.();
    return false;
  }

  const foreignOnly = extractForeignSegments(text);
  const toSpeak = foreignOnly || text;

  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(toSpeak);
    utterance.lang = lang;
    utterance.rate = speed === 'slow' ? 0.72 : 0.94;

    const voices = window.speechSynthesis.getVoices();
    const bestVoice = selectBestFrenchVoice(voices, lang);
    if (bestVoice) {
      utterance.voice = bestVoice;
    }

    utterance.onend = () => onEnd?.();
    utterance.onerror = () => onError?.();
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    onError?.();
    return false;
  }
}

const MAX_TTS_CACHE_ITEMS = 40;
const ttsBlobCache = new Map<string, string>();
let activeAudioEl: HTMLAudioElement | null = null;
let activeFetchAbort: AbortController | null = null;
let activePlaybackToken = 0;

function base64ToWavUrl(base64: string, mimeType: string): string {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const blob = new Blob([bytes], { type: mimeType || 'audio/wav' });
  return URL.createObjectURL(blob);
}

function setCachedTtsUrl(key: string, url: string) {
  if (ttsBlobCache.size >= MAX_TTS_CACHE_ITEMS) {
    const oldestKey = ttsBlobCache.keys().next().value;
    if (oldestKey) {
      const oldUrl = ttsBlobCache.get(oldestKey);
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      ttsBlobCache.delete(oldestKey);
    }
  }
  ttsBlobCache.set(key, url);
}

export function stopSpeaking(): void {
  activePlaybackToken += 1;
  if (activeFetchAbort) {
    activeFetchAbort.abort();
    activeFetchAbort = null;
  }
  if (activeAudioEl) {
    try {
      activeAudioEl.onended = null;
      activeAudioEl.onerror = null;
      activeAudioEl.pause();
      activeAudioEl.currentTime = 0;
    } catch {
      // ignore
    }
    activeAudioEl = null;
  }
  if (supportsSpeechSynthesis()) {
    window.speechSynthesis.cancel();
  }
}

export interface PlayTutorSpeechOptions {
  text: string;
  mode: SpeechPlaybackMode;
  speed: SpeechSpeed;
  onLoadingChange?: (loading: boolean) => void;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (message: string) => void;
}

export async function playTutorSpeech(options: PlayTutorSpeechOptions): Promise<void> {
  const { text, mode, speed, onLoadingChange, onStart, onEnd, onError } = options;

  stopSpeaking();
  const token = ++activePlaybackToken;

  const preparedText = prepareTtsText(text, mode);
  if (mode === 'french' && !preparedText) {
    onError?.('لا توجد كلمات أو جمل فرنسية في هذه الرسالة. يمكنك الضغط على «استمع للشرح».');
    return;
  }
  if (!preparedText) {
    onError?.('لا يوجد نص متاح للنطق الصوتي.');
    return;
  }

  const cacheKey = `${mode}:${speed}:${preparedText}`;
  let audioUrl = ttsBlobCache.get(cacheKey);

  if (!audioUrl) {
    onLoadingChange?.(true);
    const controller = new AbortController();
    activeFetchAbort = controller;
    const timeoutId = window.setTimeout(() => controller.abort(), 25_000);

    try {
      const response = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: preparedText,
          mode,
          speed,
        }),
        signal: controller.signal,
      });

      const data = (await response.json()) as {
        audioBase64?: string;
        mimeType?: string;
        error?: string;
      };

      if (token !== activePlaybackToken) {
        return;
      }

      if (!response.ok || !data.audioBase64) {
        throw new Error(data.error || 'تعذر توليد الصوت الآن. حاول مرة أخرى.');
      }

      audioUrl = base64ToWavUrl(data.audioBase64, data.mimeType || 'audio/wav');
      setCachedTtsUrl(cacheKey, audioUrl);
    } catch (err) {
      if (token !== activePlaybackToken) {
        return;
      }

      // Offline browser fallback only when network is genuinely offline and French speechSynthesis exists
      if (
        mode === 'french' &&
        typeof navigator !== 'undefined' &&
        !navigator.onLine &&
        supportsSpeechSynthesis()
      ) {
        onLoadingChange?.(false);
        onStart?.();
        const ok = speakText(
          preparedText,
          'fr-FR',
          () => {
            if (token === activePlaybackToken) onEnd?.();
          },
          () => {
            if (token === activePlaybackToken) {
              onError?.('تعذر تشغيل الصوت بدون اتصال بالإنترنت.');
            }
          },
          speed,
        );
        if (!ok && token === activePlaybackToken) {
          onError?.('تعذر تشغيل الصوت الآن.');
        }
        return;
      }

      onLoadingChange?.(false);
      const msg =
        err instanceof DOMException && err.name === 'AbortError'
          ? 'استغرق تحضير الصوت وقتًا طويلاً. حاول مرة أخرى.'
          : err instanceof Error
            ? err.message
            : 'تعذر تشغيل الصوت الآن.';
      onError?.(msg);
      return;
    } finally {
      window.clearTimeout(timeoutId);
      if (activeFetchAbort === controller) {
        activeFetchAbort = null;
      }
      if (token === activePlaybackToken) {
        onLoadingChange?.(false);
      }
    }
  }

  if (token !== activePlaybackToken || !audioUrl) {
    return;
  }

  try {
    const audio = new Audio(audioUrl);
    activeAudioEl = audio;
    audio.playbackRate = speed === 'slow' ? 0.88 : 1.0;
    if ('preservesPitch' in audio) {
      (audio as HTMLAudioElement & { preservesPitch: boolean }).preservesPitch = true;
    }

    audio.onended = () => {
      if (activeAudioEl === audio) activeAudioEl = null;
      if (token === activePlaybackToken) {
        onEnd?.();
      }
    };

    audio.onerror = () => {
      if (activeAudioEl === audio) activeAudioEl = null;
      if (token === activePlaybackToken) {
        onError?.('تعذر تشغيل الملف الصوتي في هذا المتصفح.');
      }
    };

    onStart?.();
    await audio.play();
  } catch {
    if (token === activePlaybackToken) {
      activeAudioEl = null;
      onError?.('تعذر بدء تشغيل الصوت. اضغط مجددًا للاستماع.');
    }
  }
}

export interface SpeechRecognitionHandle {
  stop: () => void;
}

export function startPronunciationRecognition(
  lang: 'fr-FR' = 'fr-FR',
  onResult: (transcript: string) => void,
  onEnd: () => void,
  onError: (message: string) => void,
): SpeechRecognitionHandle | null {
  if (!supportsSpeechRecognition()) {
    return null;
  }

  const win = window as unknown as {
    SpeechRecognition?: new () => {
      lang: string;
      interimResults: boolean;
      maxAlternatives: number;
      onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      onerror: ((event: { error?: string }) => void) | null;
      onend: (() => void) | null;
      start: () => void;
      stop: () => void;
    };
    webkitSpeechRecognition?: new () => {
      lang: string;
      interimResults: boolean;
      maxAlternatives: number;
      onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
      onerror: ((event: { error?: string }) => void) | null;
      onend: (() => void) | null;
      start: () => void;
      stop: () => void;
    };
  };

  const Ctor = win.SpeechRecognition || win.webkitSpeechRecognition;
  if (!Ctor) return null;

  const recognition = new Ctor();
  recognition.lang = lang;
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;

  recognition.onresult = (event) => {
    const transcript = event.results?.[0]?.[0]?.transcript?.trim() || '';
    if (transcript) {
      onResult(transcript);
    }
  };

  recognition.onerror = (event) => {
    const errCode = event?.error || '';
    if (errCode === 'not-allowed' || errCode === 'service-not-allowed') {
      onError('يرجى السماح للمتصفح باستخدام الميكروفون للتدرّب على النطق.');
    } else if (errCode === 'no-speech') {
      onError('لم أسمع صوتًا واضحًا. اضغط «انطق» وحاول التحدث بوضوح قرب الميكروفون.');
    } else {
      onError('تعذر التعرف على الصوت الآن. حاول مرة أخرى أو اكتب إجابتك.');
    }
  };

  recognition.onend = () => {
    onEnd();
  };

  try {
    recognition.start();
    return {
      stop: () => {
        try {
          recognition.stop();
        } catch {
          // ignore
        }
      },
    };
  } catch {
    onError('تعذر تشغيل الميكروفون في هذا المتصفح.');
    return null;
  }
}
