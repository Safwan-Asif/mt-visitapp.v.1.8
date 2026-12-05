/**
 * IndexedDB storage layer for questionnaire photos.
 * Keeps large photo data out of localStorage to prevent quota exhaustion,
 * and coordinates separate uploads to Google Drive outside the main Apps Script payload.
 */

import { apiFetch, sanitizeExternalImageUrl } from './authSession';

const DB_NAME = 'mta_photos_db';
const DB_VERSION = 1;
const STORE_NAME = 'questionnaire_photos';

interface StoredPhotoRecord {
  id: string;
  visitId: string;
  dataUrl: string;
  driveUrl?: string;
  uploaded: boolean;
  timestamp: number;
}

function openPhotoDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB is not supported'));
      return;
    }

    const request = indexedDB.open(DB_NAME, DB_VERSION);

    request.onupgradeneeded = (event) => {
      const db = (event.target as IDBOpenDBRequest).result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        const store = db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        store.createIndex('visitId', 'visitId', { unique: false });
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function savePhotoToIndexedDB(
  id: string,
  visitId: string,
  dataUrl: string
): Promise<void> {
  try {
    const db = await openPhotoDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const record: StoredPhotoRecord = {
        id,
        visitId,
        dataUrl,
        uploaded: false,
        timestamp: Date.now()
      };
      const req = store.put(record);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  } catch (err) {
    console.warn('[PhotoStorage] IndexedDB save fallback:', err);
  }
}

export async function getPhotoRecordFromIndexedDB(id: string): Promise<StoredPhotoRecord | null> {
  try {
    const db = await openPhotoDb();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const req = store.get(id);
      req.onsuccess = () => resolve((req.result as StoredPhotoRecord) || null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}

export async function getPhotoFromIndexedDB(id: string): Promise<string | null> {
  const rec = await getPhotoRecordFromIndexedDB(id);
  return rec ? rec.dataUrl : null;
}

export async function markPhotoUploadedInIndexedDB(id: string, driveUrl: string): Promise<void> {
  try {
    const db = await openPhotoDb();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const existing = getReq.result as StoredPhotoRecord | undefined;
        if (!existing) {
          resolve();
          return;
        }
        const putReq = store.put({
          ...existing,
          driveUrl,
          uploaded: true
        });
        putReq.onsuccess = () => resolve();
        putReq.onerror = () => resolve();
      };
      getReq.onerror = () => resolve();
    });
  } catch {
    // Non-fatal
  }
}

export async function getPendingPhotosForVisit(visitId: string): Promise<StoredPhotoRecord[]> {
  try {
    const db = await openPhotoDb();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const store = tx.objectStore(STORE_NAME);
      const index = store.index('visitId');
      const req = index.getAll(IDBKeyRange.only(visitId));
      req.onsuccess = () => {
        const rows = Array.isArray(req.result) ? (req.result as StoredPhotoRecord[]) : [];
        resolve(rows.filter((r) => !r.uploaded || !r.driveUrl));
      };
      req.onerror = () => resolve([]);
    });
  } catch {
    return [];
  }
}

export async function deletePhotoFromIndexedDB(id: string): Promise<void> {
  try {
    const db = await openPhotoDb();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const req = store.delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
    });
  } catch {
    // Ignore error
  }
}

export async function clearVisitPhotosFromIndexedDB(visitId: string): Promise<void> {
  try {
    const db = await openPhotoDb();
    return new Promise((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const index = store.index('visitId');
      const req = index.openCursor(IDBKeyRange.only(visitId));

      req.onsuccess = (e) => {
        const cursor = (e.target as IDBRequest).result as IDBCursorWithValue | null;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        } else {
          resolve();
        }
      };
      req.onerror = () => resolve();
    });
  } catch {
    // Ignore error
  }
}

export interface DrivePhotoUploadResult {
  success: boolean;
  driveUrl: string;
  retryable: boolean;
  error?: string;
}

/**
 * Uploads a single photo to Google Drive via backend proxy.
 * Never fabricates a synthetic Drive URL on failure; keeps local IndexedDB copy intact for retry.
 */
export async function uploadQuestionnairePhotoWithStatus(
  photoId: string,
  dataUrl: string,
  visitId: string,
  photoLabel: string
): Promise<DrivePhotoUploadResult> {
  if (!dataUrl || typeof dataUrl !== 'string') {
    return {
      success: false,
      driveUrl: '',
      retryable: false,
      error: 'No image data available to upload'
    };
  }

  if (dataUrl.startsWith('http://') || dataUrl.startsWith('https://')) {
    return { success: true, driveUrl: dataUrl, retryable: false };
  }

  try {
    const response = await apiFetch('/api/upload-drive-photo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        photoId,
        visitId,
        photoLabel,
        image: dataUrl
      })
    });

    const data = await response.json().catch(() => ({}));
    const confirmedUrl = sanitizeExternalImageUrl(data?.driveUrl, false);
    if (response.ok && data?.success !== false && confirmedUrl) {
      await markPhotoUploadedInIndexedDB(photoId, confirmedUrl);
      return {
        success: true,
        driveUrl: confirmedUrl,
        retryable: false
      };
    }

    return {
      success: false,
      driveUrl: '',
      retryable: Boolean(data?.retryable ?? (response.status >= 500 || response.status === 429)),
      error: data?.error || `Upload failed with status ${response.status}`
    };
  } catch (err: any) {
    return {
      success: false,
      driveUrl: '',
      retryable: true,
      error: err?.message || 'Network error while uploading photo'
    };
  }
}

/**
 * Compatibility wrapper returning the confirmed Google Drive URL or empty string on failure.
 */
export async function uploadQuestionnairePhotoToDrive(
  photoId: string,
  dataUrl: string,
  visitId: string,
  photoLabel: string
): Promise<string> {
  const result = await uploadQuestionnairePhotoWithStatus(photoId, dataUrl, visitId, photoLabel);
  return result.success ? result.driveUrl : '';
}

const QUESTIONNAIRE_PHOTO_FIELDS = [
  'os_price_tag_photo',
  'os_damaged_photo',
  'dn_gondola_photo',
  'dn_our_pallet_photo',
  'ci_promo_photo',
  'dn_comp_pallet_photo',
  'dn_secondary_photo',
  'bs_photo'
] as const;

/**
 * Resolves locally stored questionnaire photo IDs into confirmed Drive URLs before sheet sync.
 * Failed uploads remain in IndexedDB (`uploaded: false`) and are omitted rather than fabricated.
 */
export async function resolveQuestionnairePhotoUrlsForPayload(
  answers: Record<string, any>,
  newProducts: Array<Record<string, any>>,
  visitId: string
): Promise<{
  resolvedAnswers: Record<string, any>;
  resolvedNewProducts: Array<Record<string, any>>;
  failedPhotoIds: string[];
  errors: string[];
}> {
  const resolvedAnswers: Record<string, any> = { ...(answers || {}) };
  const resolvedNewProducts: Array<Record<string, any>> = (newProducts || []).map((p) => ({ ...p }));
  const failedPhotoIds: string[] = [];
  const errors: string[] = [];

  const resolveField = async (rawVal: any, label: string): Promise<string> => {
    if (typeof rawVal !== 'string' || !rawVal.trim()) return '';
    const trimmed = rawVal.trim();
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      return trimmed;
    }

    if (trimmed.startsWith('data:')) {
      const res = await uploadQuestionnairePhotoWithStatus(`${label}_${Date.now()}`, trimmed, visitId, label);
      if (res.success && res.driveUrl) return res.driveUrl;
      failedPhotoIds.push(label);
      if (res.error) errors.push(`${label}: ${res.error}`);
      return '';
    }

    const stored = await getPhotoRecordFromIndexedDB(trimmed);
    if (!stored) return '';
    if (stored.uploaded && stored.driveUrl) {
      return stored.driveUrl;
    }

    const res = await uploadQuestionnairePhotoWithStatus(trimmed, stored.dataUrl, visitId, label);
    if (res.success && res.driveUrl) {
      return res.driveUrl;
    }
    failedPhotoIds.push(trimmed);
    if (res.error) errors.push(`${label}: ${res.error}`);
    return '';
  };

  for (const field of QUESTIONNAIRE_PHOTO_FIELDS) {
    if (resolvedAnswers[field]) {
      resolvedAnswers[field] = await resolveField(resolvedAnswers[field], field);
    }
  }

  for (let i = 0; i < resolvedNewProducts.length; i++) {
    if (resolvedNewProducts[i]?.np_photo) {
      resolvedNewProducts[i].np_photo = await resolveField(
        resolvedNewProducts[i].np_photo,
        `np_photo_${i}`
      );
    }
  }

  if (resolvedAnswers.np_photo) {
    resolvedAnswers.np_photo = await resolveField(resolvedAnswers.np_photo, 'np_photo');
  }

  return {
    resolvedAnswers,
    resolvedNewProducts,
    failedPhotoIds,
    errors
  };
}

export function buildRequestAttachmentIdbKey(usernameSlug: string, clientRequestId: string): string {
  return `req_att__${usernameSlug}__${clientRequestId}`;
}

export async function saveRequestAttachmentToIndexedDB(
  key: string,
  dataUrl: string
): Promise<boolean> {
  if (!key || !dataUrl || typeof window === 'undefined' || !('indexedDB' in window)) {
    return false;
  }
  try {
    const db = await openPhotoDb();
    return await new Promise<boolean>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      const store = tx.objectStore(STORE_NAME);
      const record: StoredPhotoRecord = {
        id: key,
        visitId: 'field_request_outbox',
        dataUrl,
        uploaded: false,
        timestamp: Date.now()
      };
      const req = store.put(record);
      req.onsuccess = () => resolve(true);
      req.onerror = () => resolve(false);
    });
  } catch {
    return false;
  }
}

export async function getRequestAttachmentFromIndexedDB(key: string): Promise<string | null> {
  if (!key || typeof window === 'undefined' || !('indexedDB' in window)) {
    return null;
  }
  return getPhotoFromIndexedDB(key);
}

export async function deleteRequestAttachmentFromIndexedDB(key: string): Promise<void> {
  if (!key || typeof window === 'undefined' || !('indexedDB' in window)) {
    return;
  }
  await deletePhotoFromIndexedDB(key);
}

