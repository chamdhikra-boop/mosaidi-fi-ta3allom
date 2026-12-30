import { BookType, ExtractedLesson, ExtractedUnit, StoredBook, SubjectId } from '../types';

const DB_NAME = 'musaedi_learning_books_v1';
const DB_VERSION = 1;
const STORE_NAME = 'books';
const CHUNK_UPLOAD_THRESHOLD_BYTES = 4 * 1024 * 1024; // 4 MB
const CHUNK_SIZE_BYTES = 4 * 1024 * 1024; // Safe under Cloud Run ~32 MB HTTP request cap

interface BookRecord extends StoredBook {
  fileData: ArrayBuffer;
}

const syncingIds = new Set<string>();

function hasPdfSignature(buffer: ArrayBuffer): boolean {
  if (!buffer || buffer.byteLength < 5) return false;
  const view = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 1024));
  let head = '';
  for (let i = 0; i < view.length; i += 1) {
    head += String.fromCharCode(view[i]);
  }
  return head.includes('%PDF-');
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

function normalizeBookMeta(record: Omit<BookRecord, 'fileData'> & { fileData?: ArrayBuffer }): StoredBook {
  const { fileData: _ignored, ...rest } = record;
  return {
    ...rest,
    subject: (rest.subject || 'french') as SubjectId,
    bookType: rest.bookType === 'cahier' ? 'cahier' : 'livre',
    units: Array.isArray(rest.units) ? rest.units : undefined,
    lessons: Array.isArray(rest.lessons) ? rest.lessons : undefined,
  };
}

async function getLocalRecord(id: string): Promise<BookRecord | null> {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(id);
      req.onsuccess = () => resolve((req.result as BookRecord | undefined) ?? null);
      req.onerror = () => reject(new Error('تعذر قراءة بيانات الكتاب.'));
    });
  } catch {
    return null;
  }
}

async function getAllLocalRecordsForSubject(subject: SubjectId): Promise<BookRecord[]> {
  try {
    const db = await openDatabase();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.getAll();
      req.onsuccess = () => {
        const all = (req.result as BookRecord[]) || [];
        // Include records matching the subject (or legacy records missing a subject field)
        resolve(all.filter((r) => !r.subject || r.subject === subject));
      };
      req.onerror = () => reject(new Error('تعذر قراءة قائمة الكتب من المتصفح.'));
    });
  } catch {
    return [];
  }
}

async function putLocalRecord(record: BookRecord): Promise<void> {
  const db = await openDatabase();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    const store = tx.objectStore(STORE_NAME);
    const req = store.put(record);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(new Error('تعذر حفظ الكتاب في المتصفح. قد تكون مساحة التخزين ممتلئة.'));
  });
}

async function deleteLocalRecord(id: string): Promise<void> {
  try {
    const db = await openDatabase();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(new Error('تعذر حذف الكتاب.'));
    });
  } catch {
    // Ignore local deletion failures when IndexedDB is unavailable
  }
}

async function patchBookMetaOnServer(
  id: string,
  payload: {
    name?: string;
    bookType?: BookType;
    fileName?: string;
    pageCount?: number;
    units?: ExtractedUnit[];
    lessons?: ExtractedLesson[];
    clearStructure?: boolean;
  },
): Promise<StoredBook | null> {
  try {
    const res = await fetch(`/api/books/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { book?: StoredBook };
    return data.book ? normalizeBookMeta(data.book) : null;
  } catch {
    return null;
  }
}

async function uploadChunkWithRetry(
  uploadId: string,
  index: number,
  chunkData: ArrayBuffer,
  retries = 2,
): Promise<boolean> {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const res = await fetch(
        `/api/books/upload/${encodeURIComponent(uploadId)}/chunk/${index}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: chunkData,
        },
      );
      if (res.ok) return true;
    } catch {
      // Retry below
    }
    if (attempt < retries) {
      await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
    }
  }
  return false;
}

async function uploadBookChunkedToServer(
  record: BookRecord,
  options?: { replaceExisting?: boolean; clearStructure?: boolean },
): Promise<boolean> {
  try {
    const totalSize = record.fileData.byteLength;
    const totalChunks = Math.ceil(totalSize / CHUNK_SIZE_BYTES);
    const initRes = await fetch('/api/books/upload/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: record.id,
        subject: record.subject || 'french',
        bookType: record.bookType,
        name: record.name,
        fileName: record.fileName,
        pageCount: record.pageCount,
        totalSize,
        totalChunks,
        addedAt: record.addedAt,
        replaceExisting: Boolean(options?.replaceExisting),
        clearStructure: Boolean(options?.clearStructure),
      }),
    });
    if (!initRes.ok) return false;
    const { uploadId } = (await initRes.json()) as { uploadId?: string };
    if (!uploadId) return false;

    for (let i = 0; i < totalChunks; i += 1) {
      const start = i * CHUNK_SIZE_BYTES;
      const end = Math.min(totalSize, start + CHUNK_SIZE_BYTES);
      const chunk = record.fileData.slice(start, end);
      const ok = await uploadChunkWithRetry(uploadId, i, chunk);
      if (!ok) return false;
    }

    const completeRes = await fetch(
      `/api/books/upload/${encodeURIComponent(uploadId)}/complete`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          units: options?.clearStructure ? undefined : record.units,
          lessons: options?.clearStructure ? undefined : record.lessons,
        }),
      },
    );
    return completeRes.ok;
  } catch {
    return false;
  }
}

async function uploadBookToServer(record: BookRecord): Promise<boolean> {
  try {
    if (!hasPdfSignature(record.fileData)) return false;

    if (record.fileData.byteLength > CHUNK_UPLOAD_THRESHOLD_BYTES) {
      return await uploadBookChunkedToServer(record);
    }

    const res = await fetch('/api/books', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/pdf',
        'x-book-id': encodeURIComponent(record.id),
        'x-book-subject': encodeURIComponent(record.subject || 'french'),
        'x-book-type': encodeURIComponent(record.bookType),
        'x-book-name': encodeURIComponent(record.name),
        'x-book-filename': encodeURIComponent(record.fileName),
        'x-book-pages': encodeURIComponent(String(record.pageCount)),
        'x-book-added-at': encodeURIComponent(String(record.addedAt)),
      },
      body: record.fileData.slice(0),
    });
    if (!res.ok) return false;

    if ((record.units && record.units.length > 0) || (record.lessons && record.lessons.length > 0)) {
      await patchBookMetaOnServer(record.id, {
        units: record.units,
        lessons: record.lessons,
      });
    }
    return true;
  } catch {
    return false;
  }
}

async function fetchServerBooks(subject?: SubjectId): Promise<StoredBook[] | null> {
  try {
    const query = subject ? `?subject=${encodeURIComponent(subject)}` : '';
    const res = await fetch(`/api/books${query}`, { cache: 'no-store' });
    if (res.ok) {
      const data = (await res.json()) as { books?: StoredBook[] };
      if (Array.isArray(data.books)) {
        return data.books.map((b) => normalizeBookMeta(b));
      }
    }
  } catch {
    // Fallback to static bundled manifest below
  }

  try {
    const manifestRes = await fetch('/books/manifest.json', { cache: 'no-store' });
    if (!manifestRes.ok) return null;
    const list = (await manifestRes.json()) as StoredBook[];
    if (!Array.isArray(list)) return null;
    const filtered = subject ? list.filter((b) => !b.subject || b.subject === subject) : list;
    return filtered.map((b) => normalizeBookMeta(b));
  } catch {
    return null;
  }
}

function scheduleBackgroundSync(taskKey: string, runner: () => Promise<unknown>): void {
  if (syncingIds.has(taskKey)) return;
  syncingIds.add(taskKey);
  void runner().finally(() => {
    syncingIds.delete(taskKey);
  });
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

  let savedLocally = false;
  try {
    await putLocalRecord(record);
    savedLocally = true;
  } catch {
    // Still attempt saving to the shared server library if browser storage is full/restricted
  }

  const savedOnServer = await uploadBookToServer(record);
  if (!savedLocally && !savedOnServer) {
    throw new Error('تعذر حفظ الكتاب في المتصفح أو على الخادم. تحقّق من مساحة التخزين والاتصال ثم حاول مجددًا.');
  }

  return normalizeBookMeta(record);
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
  const existingLocal = await getLocalRecord(id);

  if (existingLocal) {
    const nextFileData = updates.fileData ?? existingLocal.fileData;
    const updated: BookRecord = {
      ...existingLocal,
      name: updates.name !== undefined ? updates.name.trim() : existingLocal.name,
      bookType: updates.bookType ?? existingLocal.bookType ?? 'livre',
      fileName: updates.fileName ?? existingLocal.fileName,
      pageCount: updates.pageCount ?? existingLocal.pageCount,
      fileSize: nextFileData.byteLength,
      units: updates.clearStructure
        ? undefined
        : updates.units !== undefined
        ? updates.units
        : existingLocal.units,
      lessons: updates.clearStructure
        ? undefined
        : updates.lessons !== undefined
        ? updates.lessons
        : existingLocal.lessons,
      fileData: nextFileData,
    };

    try {
      await putLocalRecord(updated);
    } catch {
      // Proceed to sync update to server
    }

    if (updates.fileData) {
      try {
        if (updates.fileData.byteLength > CHUNK_UPLOAD_THRESHOLD_BYTES) {
          await uploadBookChunkedToServer(updated, {
            replaceExisting: true,
            clearStructure: updates.clearStructure,
          });
        } else {
          const putRes = await fetch(`/api/books/${encodeURIComponent(id)}/file`, {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/pdf',
              'x-book-filename': encodeURIComponent(updated.fileName),
              'x-book-pages': encodeURIComponent(String(updated.pageCount)),
              'x-clear-structure': encodeURIComponent(updates.clearStructure ? 'true' : 'false'),
            },
            body: updates.fileData.slice(0),
          });
          if (putRes.status === 404) {
            await uploadBookToServer(updated);
          }
        }
      } catch {
        // Non-fatal if offline; local copy is updated
      }
    }

    await patchBookMetaOnServer(id, {
      name: updated.name,
      bookType: updated.bookType,
      fileName: updated.fileName,
      pageCount: updated.pageCount,
      units: updates.clearStructure ? undefined : updated.units,
      lessons: updates.clearStructure ? undefined : updated.lessons,
      clearStructure: updates.clearStructure,
    });

    return normalizeBookMeta(updated);
  }

  // Fallback when updating a book that currently lives on the shared server only
  if (updates.fileData) {
    try {
      if (updates.fileData.byteLength > CHUNK_UPLOAD_THRESHOLD_BYTES) {
        const metaList = await fetchServerBooks();
        const existingMeta = metaList?.find((b) => b.id === id);
        const ok = await uploadBookChunkedToServer(
          {
            id,
            subject: existingMeta?.subject || 'french',
            bookType: updates.bookType ?? existingMeta?.bookType ?? 'livre',
            name: updates.name !== undefined ? updates.name.trim() : existingMeta?.name || 'كتاب فرنسية',
            fileName: updates.fileName ?? existingMeta?.fileName ?? `${id}.pdf`,
            pageCount: updates.pageCount ?? existingMeta?.pageCount ?? 1,
            fileSize: updates.fileData.byteLength,
            units: updates.clearStructure ? undefined : updates.units ?? existingMeta?.units,
            lessons: updates.clearStructure ? undefined : updates.lessons ?? existingMeta?.lessons,
            addedAt: existingMeta?.addedAt || Date.now(),
            fileData: updates.fileData,
          },
          { replaceExisting: true, clearStructure: updates.clearStructure },
        );
        if (!ok) throw new Error('تعذر تحديث ملف الكتاب على الخادم.');
      } else {
        const putRes = await fetch(`/api/books/${encodeURIComponent(id)}/file`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/pdf',
            ...(updates.fileName ? { 'x-book-filename': encodeURIComponent(updates.fileName) } : {}),
            ...(updates.pageCount ? { 'x-book-pages': encodeURIComponent(String(updates.pageCount)) } : {}),
            'x-clear-structure': encodeURIComponent(updates.clearStructure ? 'true' : 'false'),
          },
          body: updates.fileData.slice(0),
        });
        if (!putRes.ok) {
          throw new Error('تعذر تحديث ملف الكتاب على الخادم.');
        }
      }
    } catch {
      throw new Error('تعذر تحديث ملف الكتاب على الخادم.');
    }
  }

  const serverUpdated = await patchBookMetaOnServer(id, {
    name: updates.name !== undefined ? updates.name.trim() : undefined,
    bookType: updates.bookType,
    fileName: updates.fileName,
    pageCount: updates.pageCount,
    units: updates.clearStructure ? undefined : updates.units,
    lessons: updates.clearStructure ? undefined : updates.lessons,
    clearStructure: updates.clearStructure,
  });

  if (!serverUpdated) {
    throw new Error('تعذر العثور على الكتاب لتحديثه.');
  }

  return serverUpdated;
}

export async function getBooksForSubject(subject: SubjectId): Promise<StoredBook[]> {
  const [localRecords, serverBooks] = await Promise.all([
    getAllLocalRecordsForSubject(subject),
    fetchServerBooks(subject),
  ]);

  const localById = new Map<string, BookRecord>();
  for (const rec of localRecords) {
    localById.set(rec.id, rec);
  }

  const serverById = new Map<string, StoredBook>();
  if (serverBooks) {
    for (const meta of serverBooks) {
      serverById.set(meta.id, meta);
    }
  }

  const mergedById = new Map<string, StoredBook>();

  // Merge server / bundled books first
  for (const [id, sMeta] of serverById.entries()) {
    const lRec = localById.get(id);
    if (!lRec) {
      mergedById.set(id, sMeta);
      continue;
    }

    const lMeta = normalizeBookMeta(lRec);
    const serverHasUnits = Boolean(sMeta.units && sMeta.units.length > 0);
    const localHasUnits = Boolean(lMeta.units && lMeta.units.length > 0);
    const serverHasLessons = Boolean(sMeta.lessons && sMeta.lessons.length > 0);
    const localHasLessons = Boolean(lMeta.lessons && lMeta.lessons.length > 0);

    const bestUnits = serverHasUnits ? sMeta.units : lMeta.units;
    const bestLessons = serverHasLessons ? sMeta.lessons : lMeta.lessons;

    mergedById.set(id, {
      ...sMeta,
      units: bestUnits,
      lessons: bestLessons,
    });

    if ((!serverHasUnits && localHasUnits) || (!serverHasLessons && localHasLessons)) {
      scheduleBackgroundSync(`patch_${id}`, () =>
        patchBookMetaOnServer(id, {
          units: !serverHasUnits && localHasUnits ? lMeta.units : undefined,
          lessons: !serverHasLessons && localHasLessons ? lMeta.lessons : undefined,
        }),
      );
    }
  }

  // Add local-only books and auto-sync them (using chunked upload for large PDFs!)
  for (const [id, lRec] of localById.entries()) {
    if (mergedById.has(id)) continue;
    mergedById.set(id, normalizeBookMeta(lRec));
    if (serverBooks !== null) {
      scheduleBackgroundSync(`upload_${id}`, () => uploadBookToServer(lRec));
    }
  }

  return Array.from(mergedById.values()).sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
}

export async function getBookFileData(id: string): Promise<ArrayBuffer | null> {
  const localRecord = await getLocalRecord(id);
  if (localRecord?.fileData && hasPdfSignature(localRecord.fileData)) {
    return localRecord.fileData;
  }

  const candidateUrls = [
    `/api/books/${encodeURIComponent(id)}/file`,
    `/books/${encodeURIComponent(id)}.pdf`,
  ];

  for (const url of candidateUrls) {
    try {
      const res = await fetch(url, { cache: 'no-store' });
      if (!res.ok) continue;
      const buffer = await res.arrayBuffer();
      if (!hasPdfSignature(buffer)) continue;

      // Best-effort cache in browser IndexedDB for faster repeat page loads
      try {
        const metaList = await fetchServerBooks();
        const meta = metaList?.find((b) => b.id === id);
        if (meta) {
          await putLocalRecord({
            ...meta,
            fileSize: buffer.byteLength,
            fileData: buffer.slice(0),
          });
        }
      } catch {
        // Ignore cache write errors (e.g., private browsing quota)
      }

      return buffer;
    } catch {
      // Try next URL candidate
    }
  }

  return null;
}

export async function deleteBookFromBrowser(id: string): Promise<void> {
  await deleteLocalRecord(id);
  try {
    await fetch(`/api/books/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  } catch {
    // Ignore non-fatal network errors during delete
  }
}
