export type SubjectId = 'french';

export type BookType = 'livre' | 'cahier';

export type InputSourceMode = 'book' | 'text' | 'image';

export type LearningMode = 'explain' | 'step_by_step';

export type ActivityType = 'درس' | 'نشاط' | 'تمرين';

export type TutorActionType =
  | 'start'
  | 'message'
  | 'next_step'
  | 'hint'
  | 'rephrase'
  | 'similar_exercise';

export interface ExtractedUnit {
  id: string;
  number: string;
  title: string;
  pageNumber: number;
  isManual?: boolean;
}

export interface ExtractedLesson {
  id: string;
  number: string;
  title: string;
  pageNumber: number;
  unitId?: string;
  unitNumber?: string;
  summary?: string;
}

export interface SubjectMeta {
  id: SubjectId;
  name: string;
  gradeLabel: string;
  shortDesc: string;
  accentBg: string;
  accentText: string;
  accentBorder: string;
  solidBg: string;
  solidHover: string;
  speechLang: 'fr-FR';
}

export const FRENCH_SUBJECT: SubjectMeta = {
  id: 'french',
  name: 'اللغة الفرنسية',
  gradeLabel: 'السنة الرابعة ابتدائي (9–10 سنوات)',
  shortDesc: 'القراءة، الفهم، الكتابة، الحوار والنطق الصحيح',
  accentBg: 'bg-sky-50',
  accentText: 'text-sky-700',
  accentBorder: 'border-sky-300',
  solidBg: 'bg-sky-600',
  solidHover: 'hover:bg-sky-700',
  speechLang: 'fr-FR',
};

export interface StoredBook {
  id: string;
  subject: SubjectId;
  bookType: BookType;
  name: string;
  fileName: string;
  pageCount: number;
  fileSize: number;
  units?: ExtractedUnit[];
  lessons?: ExtractedLesson[];
  addedAt: number;
}

export interface ActivityItem {
  id: string;
  number: string;
  title: string;
  firstLine: string;
  type: ActivityType;
  isWholePage?: boolean;
}

export interface AnalyzeResponse {
  readable: boolean;
  unreadableReason?: string;
  printedPageDetected?: string;
  activities: ActivityItem[];
}

export type ComprehensionStatus =
  | 'initial'
  | 'understood'
  | 'needs_example'
  | 'needs_reexplain'
  | 'ready_for_challenge';

export type SpeechSpeed = 'normal' | 'slow';

export type SpeechPlaybackMode = 'french' | 'full';

export interface ChatMessage {
  id: string;
  role: 'user' | 'model';
  text: string;
  timestamp: number;
  comprehensionStatus?: ComprehensionStatus;
}

export interface LivreReferencePayload {
  livreAvailable: boolean;
  livreBookName?: string;
  referenceFound: boolean;
  matchedUnitTitle?: string;
  matchedLessonTitle?: string;
  matchedPageNumber?: number;
  livrePageText?: string;
  livreImageBase64?: string;
  livreImageMimeType?: 'image/jpeg';
  lessonCatalog?: Array<{
    number: string;
    title: string;
    pageNumber: number;
    unitTitle?: string;
  }>;
}
