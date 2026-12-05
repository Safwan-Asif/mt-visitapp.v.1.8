import {
  FieldRequest,
  FieldRequestDiagnostics,
  FieldRequestPriority,
  FieldRequestStatus,
  FieldRequestType
} from '../types';
import { apiFetch } from '../utils/authSession';
import {
  buildRequestAttachmentIdbKey,
  deleteRequestAttachmentFromIndexedDB,
  getRequestAttachmentFromIndexedDB,
  saveRequestAttachmentToIndexedDB
} from '../utils/photoStorage';

const LEGACY_REQUESTS_STORAGE_KEY = 'mta_field_requests_v1';
const REQUESTS_CACHE_PREFIX = 'mta_field_requests_cache_v2__';
const REQUESTS_OUTBOX_PREFIX = 'mta_field_requests_outbox_v2__';

export interface RequestUserScope {
  username: string;
  repId: string;
  name?: string;
  role?: string;
}

export interface QueuedFieldRequestDraft {
  ownerUsername: string;
  ownerRepId: string;
  clientRequestId: string;
  tempReferenceCode: string;
  payload: {
    type: FieldRequestType;
    outletId?: string;
    outletSapCode?: string;
    outletName: string;
    category?: string;
    priority: FieldRequestPriority;
    description: string;
    planogramRef?: {
      planogramId?: string;
      version?: number;
      category?: string;
    };
    diagnostics?: FieldRequestDiagnostics;
  };
  attachmentDataUrl?: string;
  attachmentIdbKey?: string;
  uploadedAttachment?: {
    driveId: string;
    driveUrl: string;
  };
  createdByName: string;
  createdByRole: string;
  syncState: 'pending_sync' | 'sync_failed';
  syncError?: string;
  retryCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface CreateFieldRequestInput {
  type: FieldRequestType;
  outletId?: string;
  outletSapCode?: string;
  outletName?: string;
  category?: string;
  priority: FieldRequestPriority;
  description: string;
  attachmentDataUrl?: string;
  planogramRef?: {
    planogramId?: string;
    version?: number;
    category?: string;
  };
  diagnostics?: FieldRequestDiagnostics;
  clientRequestId?: string;
}

export interface FetchFieldRequestsResult {
  requests: FieldRequest[];
  source: 'sheets_v2' | 'offline_cache';
  pendingSyncCount: number;
  error?: string;
}

export interface CreateFieldRequestResult {
  request: FieldRequest | null;
  synced: boolean;
  queued: boolean;
  deduplicated?: boolean;
  retryable?: boolean;
  error?: string;
}

export interface FlushOutboxResult {
  syncedRequests: FieldRequest[];
  failedCount: number;
  remainingCount: number;
  authRequired?: boolean;
}

export interface UpdateFieldRequestStatusResult {
  request: FieldRequest | null;
  synced: boolean;
  conflict?: boolean;
  error?: string;
}

const activeFlushPromises = new Map<string, Promise<FlushOutboxResult>>();

function getStorage(): Storage | null {
  try {
    if (typeof globalThis !== 'undefined' && 'localStorage' in globalThis && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Storage unavailable
  }
  return null;
}

function isNavigatorOnline(): boolean {
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean') {
      return navigator.onLine;
    }
  } catch {
    // Default to true in non-browser runtimes
  }
  return true;
}

function normalizeUserSlug(username?: string | null): string {
  const clean = String(username || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.-]+/g, '_');
  return clean;
}

function normalizeRepKey(repId?: string | null): string {
  return String(repId || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function cacheKeyFor(username: string): string {
  return `${REQUESTS_CACHE_PREFIX}${normalizeUserSlug(username)}`;
}

function outboxKeyFor(username: string): string {
  return `${REQUESTS_OUTBOX_PREFIX}${normalizeUserSlug(username)}`;
}

const VALID_LEGACY_TYPES: FieldRequestType[] = [
  'Manager Visit',
  'Planogram Change',
  'PJP Modification',
  'POSM Requirement',
  'Outlet Information Correction',
  'Technical Support',
  'Other'
];

const VALID_LEGACY_PRIORITIES: FieldRequestPriority[] = ['Normal', 'High', 'Urgent'];

function migrateOrPurgeLegacyStorage(scope?: RequestUserScope | null): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const raw = storage.getItem(LEGACY_REQUESTS_STORAGE_KEY);
    if (raw === null) return;

    // If a signed-in user scope is present, preserve any legitimate unsynced legacy requests
    // owned by that exact user into their isolated outbox before clearing the unscoped key.
    if (scope?.username) {
      const slug = normalizeUserSlug(scope.username);
      const scopeRep = normalizeRepKey(scope.repId);
      const scopeName = String(scope.name || '').trim().toLowerCase();
      let parsed: any[] = [];
      try {
        const json = JSON.parse(raw);
        if (Array.isArray(json)) parsed = json;
      } catch {
        parsed = [];
      }

      const migratedForUser: QueuedFieldRequestDraft[] = [];
      const remainingOtherUsers: any[] = [];

      for (const item of parsed) {
        if (!item || typeof item !== 'object') continue;
        const itemRep = normalizeRepKey(item.createdByRepId || item.repId || '');
        const itemName = String(item.createdByName || item.createdBy || '').trim().toLowerCase();
        const isOwnedByScope =
          (scopeRep && itemRep && scopeRep === itemRep) ||
          (scopeName && itemName && scopeName === itemName);

        const desc = String(item.description || '').trim();
        const isUnsynced = item.syncState !== 'synced' && (!item.status || item.status === 'Pending');

        if (isOwnedByScope && isUnsynced && desc) {
          const reqType: FieldRequestType = VALID_LEGACY_TYPES.includes(item.type)
            ? item.type
            : 'Other';
          const priority: FieldRequestPriority = VALID_LEGACY_PRIORITIES.includes(item.priority)
            ? item.priority
            : 'Normal';
          const cid =
            typeof item.clientRequestId === 'string' && item.clientRequestId.trim()
              ? item.clientRequestId.trim()
              : `cid_legacy_${slug}_${String(item.id || Date.now()).replace(/[^a-zA-Z0-9_-]/g, '')}`;
          const nowIso = item.createdAt || new Date().toISOString();
          migratedForUser.push({
            ownerUsername: scope.username,
            ownerRepId: scope.repId,
            clientRequestId: cid,
            tempReferenceCode: item.referenceCode || `LEGACY-${cid.slice(-6).toUpperCase()}`,
            payload: {
              type: reqType,
              outletId: item.outletId || undefined,
              outletSapCode: item.outletSapCode || undefined,
              outletName:
                String(item.outletName || '').trim() ||
                (reqType === 'Technical Support' ? 'Application / General' : 'Legacy Outlet'),
              category: item.category || undefined,
              priority,
              description: desc,
              planogramRef: item.planogramRef,
              diagnostics: item.diagnostics
            },
            attachmentDataUrl:
              typeof item.attachmentDataUrl === 'string' && item.attachmentDataUrl.startsWith('data:image/')
                ? item.attachmentDataUrl
                : undefined,
            createdByName: scope.name || scope.username,
            createdByRole: scope.role || 'Modern Trade Executive',
            syncState: 'pending_sync',
            syncError: 'Migrated from legacy device storage — ready to sync to Google Sheets',
            retryCount: 0,
            createdAt: nowIso,
            updatedAt: new Date().toISOString()
          });
        } else if (!isOwnedByScope && isUnsynced && desc && (itemRep || itemName)) {
          // Preserve unowned legitimate legacy drafts temporarily for their actual owner;
          // they are NEVER exposed to the current user.
          remainingOtherUsers.push(item);
        }
      }

      if (migratedForUser.length > 0 && slug) {
        const existingRaw = storage.getItem(outboxKeyFor(slug));
        let existing: QueuedFieldRequestDraft[] = [];
        try {
          const arr = existingRaw ? JSON.parse(existingRaw) : [];
          if (Array.isArray(arr)) existing = arr;
        } catch {
          existing = [];
        }
        const existingCids = new Set(existing.map((d) => d.clientRequestId));
        const merged = [
          ...existing,
          ...migratedForUser.filter((d) => !existingCids.has(d.clientRequestId))
        ];
        storage.setItem(outboxKeyFor(slug), JSON.stringify(merged.slice(0, 50)));
      }

      if (remainingOtherUsers.length > 0) {
        storage.setItem(LEGACY_REQUESTS_STORAGE_KEY, JSON.stringify(remainingOtherUsers));
      } else {
        storage.removeItem(LEGACY_REQUESTS_STORAGE_KEY);
      }
      return;
    }

    // No user scope (e.g. explicit logout purge): remove legacy unscoped key if empty/unowned
    storage.removeItem(LEGACY_REQUESTS_STORAGE_KEY);
  } catch {
    // Ignore storage error
  }
}

function matchesDraftOwner(draft: QueuedFieldRequestDraft, scope: RequestUserScope): boolean {
  const scopeSlug = normalizeUserSlug(scope.username);
  const draftSlug = normalizeUserSlug(draft.ownerUsername);
  if (!scopeSlug || !draftSlug || scopeSlug !== draftSlug) return false;
  const scopeRep = normalizeRepKey(scope.repId);
  const draftRep = normalizeRepKey(draft.ownerRepId);
  if (scopeRep && draftRep && scopeRep !== draftRep) return false;
  return true;
}

function readSyncedCache(scope: RequestUserScope): FieldRequest[] {
  migrateOrPurgeLegacyStorage(scope);
  const slug = normalizeUserSlug(scope.username);
  const storage = getStorage();
  if (!slug || !storage) return [];
  try {
    const raw = storage.getItem(cacheKeyFor(slug));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((r) => r && typeof r.id === 'string')
      .map((r) => ({ ...r, syncState: 'synced' as const }));
  } catch {
    return [];
  }
}

function writeSyncedCache(scope: RequestUserScope, items: FieldRequest[]): void {
  const slug = normalizeUserSlug(scope.username);
  const storage = getStorage();
  if (!slug || !storage) return;
  try {
    const clean = items
      .filter((r) => r && r.syncState === 'synced')
      .slice(0, 250)
      .map((r) => ({ ...r, syncState: 'synced' as const }));
    storage.setItem(cacheKeyFor(slug), JSON.stringify(clean));
  } catch {
    // Ignore read-cache quota issues
  }
}

export function readUserOutbox(scope: RequestUserScope): QueuedFieldRequestDraft[] {
  migrateOrPurgeLegacyStorage(scope);
  const slug = normalizeUserSlug(scope.username);
  const storage = getStorage();
  if (!slug || !storage) return [];
  try {
    const raw = storage.getItem(outboxKeyFor(slug));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (entry: QueuedFieldRequestDraft) =>
        entry && typeof entry.clientRequestId === 'string' && matchesDraftOwner(entry, scope)
    );
  } catch {
    return [];
  }
}

function writeUserOutbox(
  scope: RequestUserScope,
  drafts: QueuedFieldRequestDraft[]
): { ok: boolean; error?: string } {
  const slug = normalizeUserSlug(scope.username);
  const storage = getStorage();
  if (!slug || !storage) {
    return { ok: false, error: 'Local storage is unavailable on this device.' };
  }
  const owned = drafts.filter((d) => matchesDraftOwner(d, scope)).slice(0, 50);
  const key = outboxKeyFor(slug);
  try {
    if (owned.length === 0) {
      storage.removeItem(key);
    } else {
      storage.setItem(key, JSON.stringify(owned));
    }
    return { ok: true };
  } catch {
    // If quota exceeded and some drafts already have uploadedAttachment on Drive, drop redundant base64 preview
    const slimmed = owned.map((d) =>
      d.uploadedAttachment?.driveId ? { ...d, attachmentDataUrl: undefined } : d
    );
    try {
      storage.setItem(key, JSON.stringify(slimmed));
      return { ok: true };
    } catch {
      return {
        ok: false,
        error: 'Device storage is full. Clear old offline drafts or submit without a large image.'
      };
    }
  }
}

function draftToFieldRequest(draft: QueuedFieldRequestDraft): FieldRequest {
  return {
    id: draft.clientRequestId,
    clientRequestId: draft.clientRequestId,
    referenceCode: draft.tempReferenceCode,
    type: draft.payload.type,
    outletId: draft.payload.outletId,
    outletSapCode: draft.payload.outletSapCode,
    outletName: draft.payload.outletName || 'Application / General',
    category: draft.payload.category || draft.payload.planogramRef?.category,
    priority: draft.payload.priority,
    description: draft.payload.description,
    attachmentDataUrl: draft.attachmentDataUrl,
    attachmentDriveId: draft.uploadedAttachment?.driveId,
    planogramRef: draft.payload.planogramRef,
    diagnostics: draft.payload.diagnostics,
    status: 'Pending',
    createdByName: draft.createdByName,
    createdByRepId: draft.ownerRepId,
    createdByRole: draft.createdByRole,
    createdAt: draft.createdAt,
    updatedAt: draft.updatedAt,
    statusHistory: [
      {
        status: 'Pending',
        actor: draft.createdByName,
        actorRepId: draft.ownerRepId,
        actorRole: draft.createdByRole,
        timestamp: draft.createdAt,
        note:
          draft.syncState === 'sync_failed'
            ? `Saved locally — sync failed${draft.syncError ? ` (${draft.syncError})` : ''}`
            : 'Saved offline — awaiting synchronization to Google Sheets'
      }
    ],
    syncState: draft.syncState,
    syncError: draft.syncError
  };
}

function mergeRequestsWithOutbox(
  scope: RequestUserScope,
  syncedList: FieldRequest[],
  outbox: QueuedFieldRequestDraft[]
): { merged: FieldRequest[]; prunedOutbox: QueuedFieldRequestDraft[] } {
  const syncedClientIds = new Set<string>();
  const byId = new Map<string, FieldRequest>();

  for (const item of syncedList) {
    if (!item || !item.id) continue;
    byId.set(item.id, { ...item, syncState: 'synced', syncError: undefined });
    if (item.clientRequestId) {
      syncedClientIds.add(item.clientRequestId);
    }
  }

  // Prune any outbox item that is now confirmed in the authoritative server list
  const removedDrafts = outbox.filter((draft) => syncedClientIds.has(draft.clientRequestId));
  const prunedOutbox = outbox.filter((draft) => !syncedClientIds.has(draft.clientRequestId));
  if (prunedOutbox.length !== outbox.length) {
    writeUserOutbox(scope, prunedOutbox);
    removedDrafts.forEach((d) => {
      if (d.attachmentIdbKey) void deleteRequestAttachmentFromIndexedDB(d.attachmentIdbKey);
    });
  }

  for (const draft of prunedOutbox) {
    if (!byId.has(draft.clientRequestId)) {
      byId.set(draft.clientRequestId, draftToFieldRequest(draft));
    }
  }

  const merged = Array.from(byId.values()).sort(
    (a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0)
  );

  return { merged, prunedOutbox };
}

function generateClientRequestId(username: string): string {
  const slug = normalizeUserSlug(username).slice(0, 24) || 'user';
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 10)
      : Math.random().toString(36).slice(2, 12);
  return `cid_${slug}_${Date.now()}_${rand}`;
}

function generateTransitionId(): string {
  const rand =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '').slice(0, 10)
      : Math.random().toString(36).slice(2, 12);
  return `trn_${Date.now()}_${rand}`;
}

export function getCachedFieldRequests(scope?: RequestUserScope | null): FieldRequest[] {
  migrateOrPurgeLegacyStorage(scope);
  if (!scope?.username) return [];
  const synced = readSyncedCache(scope);
  const outbox = readUserOutbox(scope);
  return mergeRequestsWithOutbox(scope, synced, outbox).merged;
}

export function getPendingOutboxCount(scope?: RequestUserScope | null): number {
  if (!scope?.username) return 0;
  return readUserOutbox(scope).length;
}

/**
 * Clears ONLY the synced read cache on logout/account switch.
 * User-scoped offline outbox drafts are intentionally preserved under each user's isolated key
 * so unsynced field submissions are never lost and never visible to another user.
 */
export function clearFieldRequestsReadCache(username?: string | null): void {
  const storage = getStorage();
  if (!storage) return;
  try {
    const slug = normalizeUserSlug(username);
    if (slug) {
      storage.removeItem(cacheKeyFor(slug));
      return;
    }
    const keysToRemove: string[] = [];
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (k && k.startsWith(REQUESTS_CACHE_PREFIX)) {
        keysToRemove.push(k);
      }
    }
    keysToRemove.forEach((k) => storage.removeItem(k));
  } catch {
    // Ignore storage removal errors
  }
}

export const clearFieldRequestsCache = clearFieldRequestsReadCache;

export async function fetchFieldRequests(
  scope: RequestUserScope,
  options: {
    force?: boolean;
    repId?: string;
    status?: string;
    type?: string;
  } = {}
): Promise<FetchFieldRequestsResult> {
  migrateOrPurgeLegacyStorage(scope);
  if (!scope?.username) {
    return { requests: [], source: 'offline_cache', pendingSyncCount: 0 };
  }

  const cachedSynced = readSyncedCache(scope);
  const outbox = readUserOutbox(scope);

  const params = new URLSearchParams();
  if (options.force) params.set('force', '1');
  if (options.repId) params.set('repId', options.repId);
  if (options.status && options.status !== 'All') params.set('status', options.status);
  if (options.type && options.type !== 'All') params.set('type', options.type);
  const qs = params.toString();

  try {
    const res = await apiFetch(`/api/requests${qs ? `?${qs}` : ''}`);
    const json = await res.json().catch(() => null);

    if (res.ok && json?.ok === true && Array.isArray(json.requests)) {
      const serverList: FieldRequest[] = json.requests.map((r: FieldRequest) => ({
        ...r,
        syncState: 'synced' as const
      }));
      // Only overwrite full synced cache when fetching unfiltered list
      if (!options.repId && (!options.status || options.status === 'All') && (!options.type || options.type === 'All')) {
        writeSyncedCache(scope, serverList);
      }
      const { merged, prunedOutbox } = mergeRequestsWithOutbox(scope, serverList, outbox);
      return {
        requests: merged,
        source: 'sheets_v2',
        pendingSyncCount: prunedOutbox.length
      };
    }

    const errMsg =
      (json && typeof json.error === 'string' && json.error) ||
      `Failed to sync requests (HTTP ${res.status})`;
    const { merged, prunedOutbox } = mergeRequestsWithOutbox(scope, cachedSynced, outbox);
    return {
      requests: merged,
      source: 'offline_cache',
      pendingSyncCount: prunedOutbox.length,
      error: errMsg
    };
  } catch (err: any) {
    const { merged, prunedOutbox } = mergeRequestsWithOutbox(scope, cachedSynced, outbox);
    return {
      requests: merged,
      source: 'offline_cache',
      pendingSyncCount: prunedOutbox.length,
      error: err?.message || 'Unable to reach server — showing cached requests.'
    };
  }
}

export async function createFieldRequest(
  scope: RequestUserScope,
  input: CreateFieldRequestInput
): Promise<CreateFieldRequestResult> {
  migrateOrPurgeLegacyStorage(scope);
  if (!scope?.username) {
    return {
      request: null,
      synced: false,
      queued: false,
      retryable: false,
      error: 'You must be signed in to submit a request.'
    };
  }

  const nowIso = new Date().toISOString();
  const clientRequestId = input.clientRequestId || generateClientRequestId(scope.username);
  const tempReferenceCode = `PENDING-${clientRequestId.slice(-6).toUpperCase()}`;
  const outletName = (input.outletName || '').trim() || (input.type === 'Technical Support' ? 'Application / General' : '');
  const idbKey = buildRequestAttachmentIdbKey(normalizeUserSlug(scope.username), clientRequestId);

  const buildDraftAsync = async (
    syncState: 'pending_sync' | 'sync_failed',
    syncError?: string,
    uploadedAttachment?: { driveId: string; driveUrl: string }
  ): Promise<QueuedFieldRequestDraft> => {
    let attachmentDataUrl: string | undefined = uploadedAttachment?.driveId
      ? undefined
      : input.attachmentDataUrl;
    let attachmentIdbKey: string | undefined;

    // Store offline image binary in IndexedDB (mta_photos_db) so localStorage stays lean
    if (attachmentDataUrl && !uploadedAttachment?.driveId) {
      const savedToIdb = await saveRequestAttachmentToIndexedDB(idbKey, attachmentDataUrl);
      if (savedToIdb) {
        attachmentIdbKey = idbKey;
        attachmentDataUrl = undefined;
      }
    }

    return {
      ownerUsername: scope.username,
      ownerRepId: scope.repId,
      clientRequestId,
      tempReferenceCode,
      payload: {
        type: input.type,
        outletId: input.outletId || undefined,
        outletSapCode: input.outletSapCode || undefined,
        outletName,
        category: input.category || input.planogramRef?.category || undefined,
        priority: input.priority,
        description: input.description.trim(),
        planogramRef: input.planogramRef,
        diagnostics: input.diagnostics
      },
      attachmentDataUrl,
      attachmentIdbKey,
      uploadedAttachment,
      createdByName: scope.name || scope.username,
      createdByRole: scope.role || 'Modern Trade Executive',
      syncState,
      syncError,
      retryCount: 0,
      createdAt: nowIso,
      updatedAt: nowIso
    };
  };

  // If browser explicitly reports offline, queue immediately in user-scoped outbox (+ IndexedDB for image)
  if (!isNavigatorOnline()) {
    const draft = await buildDraftAsync('pending_sync', 'Device is currently offline');
    const currentOutbox = readUserOutbox(scope).filter((d) => d.clientRequestId !== clientRequestId);
    const saved = writeUserOutbox(scope, [draft, ...currentOutbox]);
    if (!saved.ok) {
      if (draft.attachmentIdbKey) void deleteRequestAttachmentFromIndexedDB(draft.attachmentIdbKey);
      return {
        request: null,
        synced: false,
        queued: false,
        retryable: false,
        error: saved.error
      };
    }
    return {
      request: {
        ...draftToFieldRequest(draft),
        attachmentDataUrl: input.attachmentDataUrl
      },
      synced: false,
      queued: true,
      retryable: true,
      error: 'Saved offline — will automatically sync when connection returns.'
    };
  }

  try {
    const res = await apiFetch('/api/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        clientRequestId,
        type: input.type,
        outletId: input.outletId || undefined,
        outletSapCode: input.outletSapCode || undefined,
        outletName,
        category: input.category || input.planogramRef?.category || undefined,
        priority: input.priority,
        description: input.description.trim(),
        attachmentDataUrl: input.attachmentDataUrl || undefined,
        planogramRef: input.planogramRef,
        diagnostics: input.diagnostics
      })
    });

    const json = await res.json().catch(() => null);

    if (res.ok && json?.ok === true && json?.sheetsSynced === true && json?.request) {
      const saved: FieldRequest = {
        ...json.request,
        syncState: 'synced',
        syncError: undefined
      };
      // Remove any matching outbox draft and update synced cache
      const remainingOutbox = readUserOutbox(scope).filter(
        (d) => d.clientRequestId !== clientRequestId
      );
      writeUserOutbox(scope, remainingOutbox);

      const currentCache = readSyncedCache(scope).filter(
        (r) => r.id !== saved.id && r.clientRequestId !== clientRequestId
      );
      writeSyncedCache(scope, [saved, ...currentCache]);

      return {
        request: saved,
        synced: true,
        queued: false,
        deduplicated: Boolean(json.deduplicated)
      };
    }

    const errMsg =
      (json && typeof json.error === 'string' && json.error) ||
      `Request submission failed (HTTP ${res.status})`;

    // Non-retryable client validation or permission errors MUST NOT be queued
    const isClientValidationOrAuth =
      res.status >= 400 &&
      res.status < 500 &&
      res.status !== 408 &&
      res.status !== 429 &&
      json?.retryable !== true;

    if (isClientValidationOrAuth) {
      return {
        request: null,
        synced: false,
        queued: false,
        retryable: false,
        error: errMsg
      };
    }

    // Retryable backend/Sheets outage: preserve draft (and reuse any already-uploaded Drive attachment!)
    const uploadedAttachment =
      json?.uploadedAttachment?.driveId && json?.uploadedAttachment?.driveUrl
        ? {
            driveId: String(json.uploadedAttachment.driveId),
            driveUrl: String(json.uploadedAttachment.driveUrl)
          }
        : undefined;

    const draft = await buildDraftAsync('sync_failed', errMsg, uploadedAttachment);
    const currentOutbox = readUserOutbox(scope).filter((d) => d.clientRequestId !== clientRequestId);
    const persisted = writeUserOutbox(scope, [draft, ...currentOutbox]);
    if (!persisted.ok) {
      if (draft.attachmentIdbKey) void deleteRequestAttachmentFromIndexedDB(draft.attachmentIdbKey);
      return {
        request: null,
        synced: false,
        queued: false,
        retryable: true,
        error: `${errMsg}. ${persisted.error || ''}`.trim()
      };
    }

    return {
      request: {
        ...draftToFieldRequest(draft),
        attachmentDataUrl: uploadedAttachment?.driveId ? undefined : input.attachmentDataUrl
      },
      synced: false,
      queued: true,
      retryable: true,
      error: errMsg
    };
  } catch (err: any) {
    const errMsg = err?.message || 'Network error while submitting request';
    const draft = await buildDraftAsync(isNavigatorOnline() ? 'sync_failed' : 'pending_sync', errMsg);
    const currentOutbox = readUserOutbox(scope).filter((d) => d.clientRequestId !== clientRequestId);
    const persisted = writeUserOutbox(scope, [draft, ...currentOutbox]);
    if (!persisted.ok) {
      if (draft.attachmentIdbKey) void deleteRequestAttachmentFromIndexedDB(draft.attachmentIdbKey);
      return {
        request: null,
        synced: false,
        queued: false,
        retryable: true,
        error: `${errMsg}. ${persisted.error || ''}`.trim()
      };
    }

    return {
      request: {
        ...draftToFieldRequest(draft),
        attachmentDataUrl: input.attachmentDataUrl
      },
      synced: false,
      queued: true,
      retryable: true,
      error: errMsg
    };
  }
}

async function syncSingleDraftInternal(
  scope: RequestUserScope,
  draft: QueuedFieldRequestDraft
): Promise<
  | { status: 'synced'; request: FieldRequest }
  | { status: 'auth_required' }
  | { status: 'failed'; updatedDraft: QueuedFieldRequestDraft; error: string }
> {
  if (!matchesDraftOwner(draft, scope)) {
    return {
      status: 'failed',
      updatedDraft: draft,
      error: 'Draft belongs to a different account'
    };
  }

  try {
    const bodyPayload: Record<string, any> = {
      clientRequestId: draft.clientRequestId,
      type: draft.payload.type,
      outletId: draft.payload.outletId || undefined,
      outletSapCode: draft.payload.outletSapCode || undefined,
      outletName: draft.payload.outletName,
      category: draft.payload.category || draft.payload.planogramRef?.category || undefined,
      priority: draft.payload.priority,
      description: draft.payload.description,
      planogramRef: draft.payload.planogramRef,
      diagnostics: draft.payload.diagnostics
    };

    if (draft.uploadedAttachment?.driveId && draft.uploadedAttachment?.driveUrl) {
      bodyPayload.attachmentDriveId = draft.uploadedAttachment.driveId;
      bodyPayload.attachmentDriveUrl = draft.uploadedAttachment.driveUrl;
    } else if (draft.attachmentIdbKey) {
      const idbDataUrl = await getRequestAttachmentFromIndexedDB(draft.attachmentIdbKey);
      if (idbDataUrl) {
        bodyPayload.attachmentDataUrl = idbDataUrl;
      } else if (draft.attachmentDataUrl) {
        bodyPayload.attachmentDataUrl = draft.attachmentDataUrl;
      }
    } else if (draft.attachmentDataUrl) {
      bodyPayload.attachmentDataUrl = draft.attachmentDataUrl;
    }

    const res = await apiFetch('/api/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(bodyPayload)
    });

    if (res.status === 401) {
      return { status: 'auth_required' };
    }

    const json = await res.json().catch(() => null);
    if (res.ok && json?.ok === true && json?.sheetsSynced === true && json?.request) {
      if (draft.attachmentIdbKey) {
        void deleteRequestAttachmentFromIndexedDB(draft.attachmentIdbKey);
      }
      const saved: FieldRequest = {
        ...json.request,
        syncState: 'synced',
        syncError: undefined
      };
      return { status: 'synced', request: saved };
    }

    const errMsg =
      (json && typeof json.error === 'string' && json.error) ||
      `Sync failed (HTTP ${res.status})`;

    const uploadedAttachment =
      json?.uploadedAttachment?.driveId && json?.uploadedAttachment?.driveUrl
        ? {
            driveId: String(json.uploadedAttachment.driveId),
            driveUrl: String(json.uploadedAttachment.driveUrl)
          }
        : draft.uploadedAttachment;

    if (uploadedAttachment?.driveId && draft.attachmentIdbKey) {
      void deleteRequestAttachmentFromIndexedDB(draft.attachmentIdbKey);
    }

    return {
      status: 'failed',
      error: errMsg,
      updatedDraft: {
        ...draft,
        uploadedAttachment,
        attachmentDataUrl: uploadedAttachment?.driveId ? undefined : draft.attachmentDataUrl,
        attachmentIdbKey: uploadedAttachment?.driveId ? undefined : draft.attachmentIdbKey,
        syncState: 'sync_failed',
        syncError: errMsg,
        retryCount: (draft.retryCount || 0) + 1,
        updatedAt: new Date().toISOString()
      }
    };
  } catch (err: any) {
    const errMsg = err?.message || 'Network unavailable';
    return {
      status: 'failed',
      error: errMsg,
      updatedDraft: {
        ...draft,
        syncState: isNavigatorOnline() ? 'sync_failed' : 'pending_sync',
        syncError: errMsg,
        retryCount: (draft.retryCount || 0) + 1,
        updatedAt: new Date().toISOString()
      }
    };
  }
}

export async function flushPendingFieldRequests(
  scope: RequestUserScope
): Promise<FlushOutboxResult> {
  migrateOrPurgeLegacyStorage(scope);
  const slug = normalizeUserSlug(scope?.username);
  if (!slug) {
    return { syncedRequests: [], failedCount: 0, remainingCount: 0 };
  }

  const existing = activeFlushPromises.get(slug);
  if (existing) {
    return existing;
  }

  const runPromise = (async (): Promise<FlushOutboxResult> => {
    const drafts = readUserOutbox(scope);
    if (drafts.length === 0) {
      return { syncedRequests: [], failedCount: 0, remainingCount: 0 };
    }

    if (!isNavigatorOnline()) {
      return { syncedRequests: [], failedCount: 0, remainingCount: drafts.length };
    }

    // Flush oldest-first for chronological submission
    const ordered = [...drafts].sort(
      (a, b) => (Date.parse(a.createdAt || '') || 0) - (Date.parse(b.createdAt || '') || 0)
    );

    const syncedRequests: FieldRequest[] = [];
    const remaining: QueuedFieldRequestDraft[] = [];
    let failedCount = 0;
    let authRequired = false;

    for (let i = 0; i < ordered.length; i += 1) {
      const draft = ordered[i];
      if (authRequired) {
        remaining.push(draft);
        continue;
      }

      const outcome = await syncSingleDraftInternal(scope, draft);
      if (outcome.status === 'synced') {
        syncedRequests.push(outcome.request);
      } else if (outcome.status === 'auth_required') {
        authRequired = true;
        remaining.push(draft);
      } else {
        failedCount += 1;
        remaining.push(outcome.updatedDraft);
      }
    }

    writeUserOutbox(scope, remaining);

    if (syncedRequests.length > 0) {
      const syncedIds = new Set(syncedRequests.map((r) => r.id));
      const syncedClientIds = new Set(
        syncedRequests.map((r) => r.clientRequestId).filter(Boolean) as string[]
      );
      const prevCache = readSyncedCache(scope).filter(
        (r) => !syncedIds.has(r.id) && (!r.clientRequestId || !syncedClientIds.has(r.clientRequestId))
      );
      writeSyncedCache(scope, [...syncedRequests, ...prevCache]);
    }

    return {
      syncedRequests,
      failedCount,
      remainingCount: remaining.length,
      ...(authRequired ? { authRequired: true } : {})
    };
  })().finally(() => {
    activeFlushPromises.delete(slug);
  });

  activeFlushPromises.set(slug, runPromise);
  return runPromise;
}

export async function retryQueuedFieldRequest(
  scope: RequestUserScope,
  clientRequestId: string
): Promise<CreateFieldRequestResult> {
  const drafts = readUserOutbox(scope);
  const target = drafts.find((d) => d.clientRequestId === clientRequestId);
  if (!target) {
    return {
      request: null,
      synced: false,
      queued: false,
      error: 'Queued draft not found.'
    };
  }

  const outcome = await syncSingleDraftInternal(scope, target);
  if (outcome.status === 'synced') {
    const remaining = drafts.filter((d) => d.clientRequestId !== clientRequestId);
    writeUserOutbox(scope, remaining);
    const prevCache = readSyncedCache(scope).filter(
      (r) => r.id !== outcome.request.id && r.clientRequestId !== clientRequestId
    );
    writeSyncedCache(scope, [outcome.request, ...prevCache]);
    return {
      request: outcome.request,
      synced: true,
      queued: false
    };
  }

  if (outcome.status === 'auth_required') {
    return {
      request: draftToFieldRequest(target),
      synced: false,
      queued: true,
      error: 'Session expired. Please sign in again to sync.'
    };
  }

  const updatedList = drafts.map((d) =>
    d.clientRequestId === clientRequestId ? outcome.updatedDraft : d
  );
  writeUserOutbox(scope, updatedList);
  return {
    request: draftToFieldRequest(outcome.updatedDraft),
    synced: false,
    queued: true,
    retryable: true,
    error: outcome.error
  };
}

export function discardQueuedFieldRequest(
  scope: RequestUserScope,
  clientRequestId: string
): boolean {
  const drafts = readUserOutbox(scope);
  const removed = drafts.find((d) => d.clientRequestId === clientRequestId);
  const next = drafts.filter((d) => d.clientRequestId !== clientRequestId);
  if (next.length === drafts.length) return false;
  if (removed?.attachmentIdbKey) {
    void deleteRequestAttachmentFromIndexedDB(removed.attachmentIdbKey);
  }
  writeUserOutbox(scope, next);
  return true;
}

export async function updateFieldRequestStatus(
  scope: RequestUserScope,
  params: {
    id: string;
    status: Exclude<FieldRequestStatus, 'Pending'>;
    managerRemarks?: string;
    expectedStatus?: FieldRequestStatus;
    expectedUpdatedAt?: string;
    transitionId?: string;
  }
): Promise<UpdateFieldRequestStatusResult> {
  if (!scope?.username) {
    return {
      request: null,
      synced: false,
      error: 'You must be signed in to update a request.'
    };
  }

  if (!isNavigatorOnline()) {
    return {
      request: null,
      synced: false,
      error: 'Status updates require an active network connection to sync with Google Sheets.'
    };
  }

  const transitionId = params.transitionId || generateTransitionId();

  try {
    const res = await apiFetch(`/api/requests/${encodeURIComponent(params.id)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status: params.status,
        managerRemarks: params.managerRemarks || '',
        ...(params.expectedStatus ? { expectedStatus: params.expectedStatus } : {}),
        ...(params.expectedUpdatedAt ? { expectedUpdatedAt: params.expectedUpdatedAt } : {}),
        transitionId
      })
    });

    const json = await res.json().catch(() => null);

    // Handle 409 Conflict cleanly by refreshing local cache with authoritative record if returned
    if (res.status === 409 || json?.conflict) {
      let latestReq: FieldRequest | null = null;
      if (json?.request && json.request.id) {
        const syncedLatest: FieldRequest = { ...json.request, syncState: 'synced' as const };
        latestReq = syncedLatest;
        const current = readSyncedCache(scope);
        const idx = current.findIndex((r) => r.id === syncedLatest.id);
        if (idx >= 0) {
          current[idx] = syncedLatest;
          writeSyncedCache(scope, current);
        } else {
          writeSyncedCache(scope, [syncedLatest, ...current]);
        }
      }
      return {
        request: latestReq,
        synced: false,
        conflict: true,
        error:
          (json && typeof json.error === 'string' && json.error) ||
          'This request was updated by another user. Latest status has been loaded.'
      };
    }

    if (!res.ok || json?.ok !== true || json?.sheetsSynced !== true || !json?.request) {
      return {
        request: null,
        synced: false,
        error:
          (json && typeof json.error === 'string' && json.error) ||
          `Failed to update request status (HTTP ${res.status})`
      };
    }

    const updated: FieldRequest = { ...json.request, syncState: 'synced' };
    const current = readSyncedCache(scope);
    const idx = current.findIndex((r) => r.id === updated.id);
    if (idx >= 0) {
      current[idx] = updated;
      writeSyncedCache(scope, current);
    } else {
      writeSyncedCache(scope, [updated, ...current]);
    }

    return {
      request: updated,
      synced: true,
      conflict: false
    };
  } catch (err: any) {
    return {
      request: null,
      synced: false,
      error:
        err?.message ||
        'Network error — request status was not updated. Please try again when online.'
    };
  }
}
