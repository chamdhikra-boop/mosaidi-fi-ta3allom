import { BookType, ExtractedLesson, ExtractedUnit, StoredBook, SubjectId } from '../types';

const DB_NAME = 'musaedi_learning_books_v1';
const DB_VERSION = 1;
const STORE_NAME = 'books';

interface BookRecord extends StoredBook {
  fileData: ArrayBuffer;
}

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('المتصفح لا يدعم حفظ الكتب محليًا.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('subject', 'subject', { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('تعذر فتح مخزن الكتب في المتصفح.'));
  });
}

function normalizeBookMeta(record: BookRecord): StoredBook {
  const { fileData: _ignored, ...rest } = record;
  return {
    ...rest,
    bookType: rest.bookType === 'cahier' ? 'cahier' : 'livre',
    units: Array.isArray(rest.units) ? rest.units : undefined,
    lessons: Array.isArray(rest.lessons) ? rest.lessons : undefined,
  };
}

export async function saveBookInBrowser(params: {
  subject: SubjectId;
  bookType: BookType;
  name: string;
  fileName: string;
  pageCount: number;
  fileData: ArrayBuffer;
  units?: ExtractedUnit[];
  lessons?: ExtractedLesson[];
}): Promise<StoredBook> {
  const db = await openDatabase();
  const id = `book_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const record: BookRecord = {
    id,
    subject: params.subject,
    bookType: params.bookType,
    name: params.name.trim(),
    fileName: params.fileName,
    pageCount: params.pageCount,
    fileSize: params.fileData.byteLength,
    units: params.units,
    lessons: params.lessons,
    addedAt: Date.now(),
    fileData: params.fileData,
  };

  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(record);
    req.onsuccess = () => resolve(normalizeBookMeta(record));
    req.onerror = () => reject(new Error('تعذر حفظ الكتاب في المتصفح. قد تكون مساحة التخزين ممتلئة.'));
  });
}

export async function updateBookInBrowser(
  id: string,
  updates: {
    name?: string;
    bookType?: BookType;
    fileName?: string;
    pageCount?: number;
    fileData?: ArrayBuffer;
    units?: ExtractedUnit[];
    lessons?: ExtractedLesson[];
    clearStructure?: boolean;
  },
): Promise<StoredBook> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const getReq = store.get(id);
    getReq.onsuccess = () => {
      const existing = getReq.result as BookRecord | undefined;
      if (!existing) {
        reject(new Error('تعذر العثور على الكتاب لتحديثه.'));
        return;
      }
      const nextFileData = updates.fileData ?? existing.fileData;
      const updated: BookRecord = {
        ...existing,
        name: updates.name !== undefined ? updates.name.trim() : existing.name,
        bookType: updates.bookType ?? existing.bookType ?? 'livre',
        fileName: updates.fileName ?? existing.fileName,
        pageCount: updates.pageCount ?? existing.pageCount,
        fileSize: nextFileData.byteLength,
        units: updates.clearStructure ? undefined : updates.units !== undefined ? updates.units : existing.units,
        lessons: updates.clearStructure ? undefined : updates.lessons !== undefined ? updates.lessons : existing.lessons,
        fileData: nextFileData,
      };
      const putReq = store.put(updated);
      putReq.onsuccess = () => resolve(normalizeBookMeta(updated));
      putReq.onerror = () => reject(new Error('تعذر تحديث بيانات الكتاب في المتصفح.'));
    };
    getReq.onerror = () => reject(new Error('تعذر قراءة بيانات الكتاب.'));
  });
}

export async function getBooksForSubject(subject: SubjectId): Promise<StoredBook[]> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const index = store.index('subject');
    const req = index.getAll(subject);
    req.onsuccess = () => {
      const records = (req.result as BookRecord[]) || [];
      const metas: StoredBook[] = records
        .map(normalizeBookMeta)
        .sort((a, b) => b.addedAt - a.addedAt);
      resolve(metas);
    };
    req.onerror = () => reject(new Error('تعذر قراءة قائمة الكتب من المتصفح.'));
  });
}

export async function getBookFileData(id: string): Promise<ArrayBuffer | null> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const store = tx.objectStore(STORE_NAME);
    const req = store.get(id);
    req.onsuccess = () => {
      const record = req.result as BookRecord | undefined;
      resolve(record ? record.fileData : null);
    };
    req.onerror = () => reject(new Error('تعذر فتح ملف الكتاب من المتصفح.'));
  });
}

export async function deleteBookFromBrowser(id: string): Promise<void> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.delete(id);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(new Error('تعذر حذف الكتاب.'));
  });
}
