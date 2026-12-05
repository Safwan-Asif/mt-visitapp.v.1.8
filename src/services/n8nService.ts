import { CategoryType, BoundingBox, VisionJobStatus, VisionProcessingStage } from '../types';
import { resolveCategoryKey } from '../constants';
import { normalizeBrandAlias } from '../config/planogramConfig';
import {
  apiFetch,
  sanitizeExternalImageUrl,
  sanitizeExternalText
} from '../utils/authSession';

export const N8N_DEFAULT_WEBHOOK_URL = 'https://qfirestaurantchannel.n8n-wsk.com/webhook/mt-visit-audit';
export const N8N_PRODUCTION_WEBHOOK_URL = 'https://qfirestaurantchannel.n8n-wsk.com/webhook/mt-visit-audit';
export const N8N_VISIT_AUDIT_PROD_WEBHOOK_URL = 'https://qfirestaurantchannel.n8n-wsk.com/webhook/mt-visit-audit';
export const N8N_SHEET_WRITE_TEST_WEBHOOK_URL = 'https://qfirestaurantchannel.n8n-wsk.com/webhook-test/mt-sheet-write';
export const N8N_SHEET_WRITE_PROD_WEBHOOK_URL = 'https://qfirestaurantchannel.n8n-wsk.com/webhook/mt-sheet-write';
export const DEFAULT_N8N_WEBHOOK_URL = N8N_DEFAULT_WEBHOOK_URL;

export const STORAGE_KEY_N8N_URL = 'qfi_n8n_webhook_url';

export function isAllowedN8nWebhookUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:') return false;
    const configuredDefault = (import.meta as any).env?.VITE_N8N_WEBHOOK_URL;
    const allowedHosts = new Set<string>(['qfirestaurantchannel.n8n-wsk.com']);
    if (configuredDefault) {
      try {
        allowedHosts.add(new URL(String(configuredDefault)).hostname.toLowerCase());
      } catch {
        // ignore invalid env URL
      }
    }
    return allowedHosts.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function getN8nWebhookUrl(): string {
  const defaultUrl = (import.meta.env?.VITE_N8N_WEBHOOK_URL as string) || N8N_DEFAULT_WEBHOOK_URL;
  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem(STORAGE_KEY_N8N_URL);
    if (saved && saved.trim()) {
      const candidate = saved.trim();
      if (!(import.meta as any).env?.PROD || isAllowedN8nWebhookUrl(candidate)) {
        return candidate;
      }
    }
  }
  return defaultUrl;
}

export function setN8nWebhookUrl(url: string): void {
  if (typeof window !== 'undefined') {
    const trimmed = url.trim();
    if ((import.meta as any).env?.PROD && !isAllowedN8nWebhookUrl(trimmed)) {
      return;
    }
    localStorage.setItem(STORAGE_KEY_N8N_URL, trimmed);
  }
}

/**
 * Validates that an image URL is a strict HTTPS URL (never Base64 data: or blob:).
 * Returns cleaned HTTPS URL or empty string.
 */
export function validateHttpsDriveUrl(rawUrl?: string | null): string {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('data:') || lower.startsWith('blob:') || lower.startsWith('javascript:')) {
    return '';
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') return '';
    return parsed.toString();
  } catch {
    return '';
  }
}

/**
 * Extracts Google Drive file ID and HTTPS URL from n8n payloads.
 */
export function extractDriveFileIdAndUrl(obj: any): { driveId?: string; driveUrl?: string } {
  if (!obj || typeof obj !== 'object') return {};
  const scopes = [obj, obj.rawNormalized, obj.meta].filter(
    (s) => s && typeof s === 'object'
  );

  let driveId: string | undefined;
  let driveUrl: string | undefined;

  const idKeys = [
    'drive_id',
    'driveId',
    'drive_file_id',
    'driveFileId',
    'file_id',
    'fileId',
    'annotated_file_id',
    'annotatedFileId'
  ];
  const urlKeys = [
    'drive_url',
    'driveUrl',
    'annotated_drive_url',
    'annotatedDriveUrl',
    'annotated_drive_photo_url',
    'annotatedDrivePhotoUrl',
    'drive_photo_url',
    'drivePhotoUrl',
    'drive_image_url',
    'driveImageUrl',
    'webViewLink',
    'webContentLink',
    'alternateLink',
    'annotated_image',
    'annotatedImage',
    'annotated_image_url',
    'annotatedImageUrl',
    'annotatedImageUrl',
    'photo_url',
    'photoUrl'
  ];

  for (const scope of scopes) {
    if (!driveId) {
      for (const k of idKeys) {
        const val = scope[k];
        if (typeof val === 'string' && /^[a-zA-Z0-9_-]{10,120}$/.test(val.trim())) {
          driveId = val.trim();
          break;
        }
      }
    }
    if (!driveUrl) {
      for (const k of urlKeys) {
        const safe = validateHttpsDriveUrl(scope[k]);
        if (safe) {
          driveUrl = safe;
          break;
        }
      }
    }
  }

  if (!driveUrl) {
    const scanned = findGoogleDriveUrlInObject(obj);
    if (scanned) {
      const safe = validateHttpsDriveUrl(scanned.replace(/^http:\/\//i, 'https://'));
      if (safe) driveUrl = safe;
    }
  }

  if (driveUrl && !driveId) {
    try {
      const parsed = new URL(driveUrl);
      const mFile = parsed.pathname.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
      const mShort = parsed.pathname.match(/\/d\/([a-zA-Z0-9_-]+)/);
      const qId = parsed.searchParams.get('id');
      const candidate = (mFile?.[1] || mShort?.[1]?.split('=')[0] || qId || '').trim();
      if (/^[a-zA-Z0-9_-]{10,120}$/.test(candidate)) {
        driveId = candidate;
      }
    } catch {
      // Ignore malformed URL
    }
  }

  if (driveId && !driveUrl) {
    driveUrl = `https://drive.google.com/file/d/${driveId}/view`;
  }

  return { driveId, driveUrl };
}

/**
 * Generates a clean, URL-safe unique audit submission ID per confirmed capture.
 */
export function generateAuditSubmissionId(params: {
  visitId: string;
  outletId: string;
  category: string;
  bayKey: string;
  captureNonce?: string;
}): string {
  const clean = (s: string) =>
    String(s || '')
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 40);
  const nonce =
    params.captureNonce ||
    `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  return `aud_${clean(params.visitId)}_${clean(params.outletId)}_${clean(params.category)}_${clean(params.bayKey)}_${clean(nonce)}`.slice(
    0,
    150
  );
}

/**
 * Strictly normalizes product categories to canonical n8n routing values.
 * Returns null for unknown/empty categories rather than silently defaulting to Edible Oil.
 */
export function normalizeAuditCategoryKey(
  rawCategory?: string | null
): 'edible_oil' | 'flour' | 'pasta' | null {
  if (!rawCategory || typeof rawCategory !== 'string') return null;
  const cleaned = rawCategory.trim().toLowerCase().replace(/[\s_-]+/g, '_');
  if (!cleaned) return null;
  if (cleaned === 'edible_oil' || cleaned === 'oil') return 'edible_oil';
  if (cleaned === 'flour') return 'flour';
  if (cleaned === 'pasta') return 'pasta';
  return null;
}

export interface VisionJobClaimResponse {
  ok: boolean;
  allowed: boolean;
  deduplicated?: boolean;
  networkError?: boolean;
  persistentStoreUnavailable?: boolean;
  recoveredAbandonedClaim?: boolean;
  recoverableAbandonedClaim?: boolean;
  staleProcessing?: boolean;
  executionStillRunning?: boolean;
  requiresExecutionReconciliation?: boolean;
  ageMs?: number;
  audit_id: string;
  status?: VisionJobStatus;
  stage?: VisionProcessingStage | string;
  execution_id?: string;
  claim_token?: string;
  drive_id?: string;
  drive_url?: string;
  result?: any;
  error_message?: string;
  updated_at?: string;
}

export async function claimAuditVisionJob(params: {
  auditId: string;
  visitId?: string;
  outletId?: string;
  category?: string;
  bayKey?: string;
  allowFailedRetry?: boolean;
  allowStaleClaimRecovery?: boolean;
}): Promise<VisionJobClaimResponse> {
  try {
    const res = await apiFetch('/api/audits/jobs/claim', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audit_id: params.auditId,
        visit_id: params.visitId || '',
        outlet_id: params.outletId || '',
        category: params.category || '',
        bay_key: params.bayKey || '',
        allow_failed_retry: Boolean(params.allowFailedRetry),
        allow_stale_claim_recovery: params.allowStaleClaimRecovery !== false
      })
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      const storeUnavailable =
        res.status === 503 && Boolean(errBody?.persistent_store_unavailable);
      return {
        ok: false,
        allowed: false,
        persistentStoreUnavailable: storeUnavailable,
        networkError: !storeUnavailable && (res.status >= 500 || res.status === 0),
        audit_id: params.auditId,
        error_message: errBody?.error || `Job claim rejected (HTTP ${res.status})`
      };
    }

    const data = await res.json();
    return {
      ok: Boolean(data?.ok ?? true),
      allowed: Boolean(data?.allowed),
      deduplicated: Boolean(data?.deduplicated),
      recoveredAbandonedClaim: Boolean(data?.recovered_abandoned_claim),
      recoverableAbandonedClaim: Boolean(data?.recoverable_abandoned_claim),
      staleProcessing: Boolean(data?.stale_processing),
      executionStillRunning: Boolean(data?.execution_still_running),
      requiresExecutionReconciliation: Boolean(data?.requires_execution_reconciliation),
      ageMs: Number(data?.age_ms) || 0,
      audit_id: data?.audit_id || params.auditId,
      status: data?.status,
      stage: data?.stage,
      execution_id: data?.execution_id || '',
      claim_token: data?.claim_token || '',
      drive_id: data?.drive_id || '',
      drive_url: validateHttpsDriveUrl(data?.drive_url || ''),
      result: data?.result || null,
      error_message: data?.error_message || '',
      updated_at: data?.updated_at || ''
    };
  } catch (err: any) {
    return {
      ok: false,
      allowed: false,
      networkError: true,
      audit_id: params.auditId,
      error_message: err?.message || 'Network unavailable while claiming audit lock'
    };
  }
}

export async function updateAuditVisionJobState(params: {
  auditId: string;
  visitId?: string;
  outletId?: string;
  category?: string;
  bayKey?: string;
  status: VisionJobStatus;
  stage: VisionProcessingStage;
  executionId?: string;
  claimToken?: string;
  driveId?: string;
  driveUrl?: string;
  result?: any;
  errorMessage?: string;
}): Promise<void> {
  try {
    await apiFetch('/api/audits/jobs/state', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        audit_id: params.auditId,
        visit_id: params.visitId || '',
        outlet_id: params.outletId || '',
        category: params.category || '',
        bay_key: params.bayKey || '',
        status: params.status,
        stage: params.stage,
        execution_id: params.executionId || '',
        claim_token: params.claimToken || '',
        drive_id: params.driveId || '',
        drive_url: validateHttpsDriveUrl(params.driveUrl || ''),
        result: params.result || null,
        error_message: params.errorMessage || ''
      })
    });
  } catch {
    // Non-fatal state update failure
  }
}

export async function fetchAuditVisionJobStatus(auditId: string): Promise<{
  ok: boolean;
  found: boolean;
  networkError?: boolean;
  persistentStoreUnavailable?: boolean;
  recoverable_abandoned_claim?: boolean;
  stale_processing?: boolean;
  requires_execution_reconciliation?: boolean;
  age_ms?: number;
  audit_id: string;
  status?: VisionJobStatus;
  stage?: VisionProcessingStage;
  execution_id?: string;
  drive_id?: string;
  drive_url?: string;
  result?: any;
  error_message?: string;
  updated_at?: string;
}> {
  try {
    const res = await apiFetch(`/api/audits/jobs/${encodeURIComponent(auditId)}`, {
      method: 'GET'
    });
    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      const storeUnavailable =
        res.status === 503 && Boolean(errBody?.persistent_store_unavailable);
      return {
        ok: false,
        found: false,
        persistentStoreUnavailable: storeUnavailable,
        networkError: !storeUnavailable && res.status >= 500,
        audit_id: auditId,
        error_message: errBody?.error || undefined
      };
    }
    const data = await res.json();
    return {
      ok: Boolean(data?.ok),
      found: Boolean(data?.found),
      recoverable_abandoned_claim: Boolean(data?.recoverable_abandoned_claim),
      stale_processing: Boolean(data?.stale_processing),
      requires_execution_reconciliation: Boolean(data?.requires_execution_reconciliation),
      age_ms: Number(data?.age_ms) || 0,
      audit_id: data?.audit_id || auditId,
      status: data?.status,
      stage: data?.stage,
      execution_id: data?.execution_id || '',
      drive_id: data?.drive_id || '',
      drive_url: validateHttpsDriveUrl(data?.drive_url || ''),
      result: data?.result || null,
      error_message: data?.error_message || '',
      updated_at: data?.updated_at || ''
    };
  } catch {
    return {
      ok: false,
      found: false,
      networkError: true,
      audit_id: auditId
    };
  }
}

export interface N8nPayloadMetadata {
  auditId?: string;
  outletId: string;
  outletName: string;
  accountName?: string;
  outletCode?: string;
  category: CategoryType;
  aisle?: string;
  aisleLabel?: string;
  repName: string;
  repId: string;
  totalFacings?: number;
  primarySharePct?: number;
  shareOfShelfPct?: number;
  shareOfShelfLabel?: string;
  counts?: Record<string, number>;
  originalAiCounts?: Record<string, number>;
  discrepancyLog?: string;
  unmappedRemark?: string;
  latitude?: number;
  longitude?: number;
  locationSource?: string;
  priceTagOk: boolean;
  posmShelfSticker: boolean;
  posmWobblers: boolean;
  needsReview?: boolean;
  timestamp: string;
  /** Overlap with the previous bay. n8n drops boxes whose centre is left of cutFrac × image width. */
  seam?: {
    previousBay: string;
    cutFrac: number;
    overlapFrac: number;
    confidence: string;
    method: string;
  };
}

export interface SendAuditToN8nOptions {
  auditId?: string;
  visitId?: string;
  bayKey?: string;
  allowFailedRetry?: boolean;
  pollIntervalMs?: number;
  maxAsyncWaitMs?: number;
  onStageChange?: (stage: VisionProcessingStage) => void;
}

export interface N8nTransmissionResult {
  success: boolean;
  auditId?: string;
  jobStatus?: VisionJobStatus;
  processingStage?: VisionProcessingStage;
  deduplicated?: boolean;
  deduplicatedInProgress?: boolean;
  isNetworkInterrupted?: boolean;
  recoverableAbandonedClaim?: boolean;
  persistentStoreUnavailable?: boolean;
  driveId?: string;
  driveUrl?: string;
  source: 'n8n_remote' | 'simulated_fallback';
  statusCode?: number;
  message: string;
  isMissingRespondNode?: boolean;
  errorDetail?: string;
  counts: Record<string, number>;
  boxes: BoundingBox[];
  totalFacings?: number;
  needsReview?: boolean;
  planRows?: Array<{ row: number; faces: Record<string, number> }>;
  rowsFound?: number;
  unmappedBrands?: string[];
  replyText?: string;
  chatId?: number | string;
  annotatedImageUrl?: string;
  annotationStyle?: {
    thickness?: number;
    fontSize?: number;
    solidLabelBackground?: boolean;
    labelContent?: string;
  };
  rawResponse?: any;
  rawNormalized?: any;
  latencyMs: number;
  timestamp: string;
  payloadSummary: {
    endpoint: string;
    fields: Record<string, string | number | boolean>;
    fileSizeKb: number;
    fileName: string;
    mimeType: string;
    attachmentField?: string;
    attachmentCount?: number;
    base64FieldCount?: number;
    originalBytes?: number;
    compressedBytes?: number;
    sentDimensions?: { width: number; height: number };
  };
}

/**
 * Utility to extract image URL or Base64 string from various n8n payload structures
 */
export function extractImageUrl(val: any): string | undefined {
  if (!val) return undefined;
  if (typeof val === 'string') {
    const s = val.trim();
    if (!s) return undefined;
    if (s.startsWith('http://') || s.startsWith('https://') || s.startsWith('blob:') || s.startsWith('data:image/')) {
      return s;
    }
    // If it's a raw base64 string
    if (s.length > 50 && !s.includes(' ') && !s.includes('\n')) {
      const mime = s.startsWith('iVBORw') ? 'image/png' : 'image/jpeg';
      return `data:${mime};base64,${s}`;
    }
  } else if (typeof val === 'object') {
    const nestedStringKeys = [
      'annotated_image',
      'annotatedImage',
      'annotated_image_url',
      'annotatedImageUrl',
      'annotated_photo',
      'annotatedPhoto',
      'annotated_drive_url',
      'annotatedDriveUrl',
      'annotated_drive_photo_url',
      'annotatedDrivePhotoUrl',
      'drive_url',
      'driveUrl',
      'drive_photo_url',
      'drivePhotoUrl',
      'drive_image_url',
      'driveImageUrl',
      'webViewLink',
      'webContentLink',
      'alternateLink',
      'thumbnailLink',
      'url',
      'link',
      'imageUrl',
      'image_url',
      'photo_url',
      'photoUrl',
      'image',
      'base64'
    ];
    for (const k of nestedStringKeys) {
      if (val[k] !== undefined) {
        const extracted = extractImageUrl(val[k]);
        if (extracted) return extracted;
      }
    }
    if (typeof val.data === 'string') {
      if (typeof val.mimeType === 'string') {
        return `data:${val.mimeType};base64,${val.data}`;
      }
      return extractImageUrl(val.data);
    }
  }
  return undefined;
}

export function findGoogleDriveUrlInObject(obj: any, maxDepth = 4): string | undefined {
  const seen = new Set<any>();
  const walk = (node: any, depth: number): string | undefined => {
    if (!node || depth > maxDepth) return undefined;
    if (typeof node === 'string') {
      const trimmed = node.trim();
      if (
        /^https?:\/\/(drive\.google\.com|drive\.usercontent\.google\.com|lh\d+\.googleusercontent\.com|docs\.google\.com\/uc)/i.test(
          trimmed
        )
      ) {
        return trimmed;
      }
      return undefined;
    }
    if (typeof node !== 'object') return undefined;
    if (seen.has(node)) return undefined;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const item of node) {
        const found = walk(item, depth + 1);
        if (found) return found;
      }
      return undefined;
    }
    for (const [k, v] of Object.entries(node)) {
      if (k === 'rawResponse' || k === 'payloadSummary') continue;
      const found = walk(v, depth + 1);
      if (found) return found;
    }
    return undefined;
  };
  return walk(obj, 0);
}

export interface NormalizedN8nAuditResult {
  success: boolean;
  total_facings: number;
  counts: {
    YARA: number;
    ZAIN: number;
    'AL RAI': number;
    ADEERA: number;
    DAWI: number;
    OTHER: number;
    [brand: string]: number;
  };
  annotated_image?: string;
  drive_id?: string;
  drive_url?: string;
  boxes?: any[];
  dimensions?: { width: number; height: number };
  planRows?: Array<{ row: number; faces: Record<string, number> }>;
  rows_found?: number;
  unmapped_brands?: string[];
  needs_review?: boolean;
  replyText?: string;
  meta?: any;
  error?: string;
}

export const STANDARD_SHELF_BRANDS = ['YARA', 'ZAIN', 'AL RAI', 'ADEERA', 'DAWI', 'OTHER'] as const;

/**
 * Strict canonicalizer routing all brand labels through the single unified alias table
 * in planogramConfig. Preserves unmapped brand names instead of silently counting them as OTHER.
 */
export function canonicalizeBrand(brand: string, category?: string): string {
  return normalizeBrandAlias(brand, category).uiBrand;
}

/**
 * Diagnostic logger that prints information about n8n response without logging huge Base64 strings.
 * Conforms to Requirement 6: never logs entire base64 string, only prefix, suffix, and length.
 */
export function safeLogN8nDiagnostics(label: string, rawData: any, normalized?: NormalizedN8nAuditResult) {
  try {
    const rawShape = Array.isArray(rawData) ? `Array[${rawData.length}]` : typeof rawData;
    let imgInfo = 'none';
    const imgCandidate = normalized?.annotated_image || (typeof rawData === 'object' && rawData !== null ? rawData.annotated_image || rawData[0]?.annotated_image : undefined);
    if (typeof imgCandidate === 'string' && imgCandidate.trim()) {
      const s = imgCandidate.trim();
      const prefix = s.slice(0, 30);
      const suffix = s.slice(-10);
      imgInfo = `${prefix}...${suffix} (${s.length} bytes)`;
    }

    console.log(`[n8n Diagnostics] ${label}:`, {
      shape: rawShape,
      hasTotalFacings: normalized ? normalized.total_facings !== undefined : (rawData?.total_facings !== undefined || rawData?.[0]?.total_facings !== undefined),
      totalFacings: normalized?.total_facings,
      hasCounts: normalized ? Boolean(normalized.counts) : Boolean(rawData?.counts || rawData?.[0]?.counts),
      counts: normalized?.counts,
      annotatedImage: imgInfo,
      error: normalized?.error
    });
  } catch (err) {
    console.log(`[n8n Diagnostics] ${label} (log error):`, err);
  }
}

/**
 * Robust response normalizer for n8n webhook responses.
 * Guarantees fixed classes per category.
 */
export function normalizeN8nResponse(rawInput: any, category?: CategoryType): NormalizedN8nAuditResult {
  // 1. Parse JSON if string (handling potential double-stringification)
  let parsed = rawInput;
  if (typeof parsed === 'string') {
    const trimmed = parsed.trim();
    try {
      parsed = JSON.parse(trimmed);
      if (typeof parsed === 'string') {
        try {
          parsed = JSON.parse(parsed);
        } catch {
          // keep as parsed
        }
      }
    } catch (err: any) {
      if (trimmed.startsWith('data:image/') || trimmed.startsWith('http')) {
        parsed = { annotated_image: trimmed };
      } else {
        const defaultZeroCounts: Record<string, number> = {};
        const brands = category === 'Flour' 
          ? ['F1', 'F2', 'F3', 'PREM', 'SR', 'KFM', 'OTHER']
          : category === 'Pasta'
          ? ['QFM', 'QFM PREM', 'ZAIN', 'OTHER']
          : ['YARA', 'ZAIN', 'ADEERA', 'AL RAI', 'DAWI', 'OTHER'];
        brands.forEach((b) => { defaultZeroCounts[b] = 0; });
        return {
          success: false,
          total_facings: 0,
          counts: defaultZeroCounts as any,
          error: `Could not parse response as JSON: ${err?.message || 'Invalid format'}`
        };
      }
    }
  }

  // 2. Unwrap wrappers (e.g. [ { ... } ], { body: ... }, { json: ... }, { data: ... }, { result: ... })
  let curr = parsed;
  let depth = 0;
  while (curr && depth < 10) {
    depth++;
    if (Array.isArray(curr)) {
      if (curr.length === 0) {
        return {
          success: false,
          total_facings: 0,
          counts: { YARA: 0, ZAIN: 0, 'AL RAI': 0, ADEERA: 0, DAWI: 0, OTHER: 0 },
          error: 'Response array is empty.'
        };
      }
      curr = curr[0];
      continue;
    }
    if (typeof curr === 'string') {
      try {
        curr = JSON.parse(curr);
        continue;
      } catch {
        break;
      }
    }
    if (typeof curr === 'object' && curr !== null) {
      if (curr.body !== undefined) {
        curr = curr.body;
        continue;
      }
      // Common n8n node output item wrapper: { json: { ... }, binary: { ... } }
      if (curr.json !== undefined && curr.counts === undefined && curr.total_facings === undefined && curr.annotated_image === undefined) {
        curr = curr.json;
        continue;
      }
      if (curr.data !== undefined && curr.counts === undefined && curr.total_facings === undefined && curr.annotated_image === undefined) {
        curr = curr.data;
        continue;
      }
      if (curr.result !== undefined && curr.counts === undefined && curr.total_facings === undefined && curr.annotated_image === undefined) {
        curr = curr.result;
        continue;
      }
      if (curr.output !== undefined && curr.counts === undefined && curr.total_facings === undefined && curr.annotated_image === undefined) {
        curr = curr.output;
        continue;
      }
      if (curr.response !== undefined && curr.counts === undefined && curr.total_facings === undefined && curr.annotated_image === undefined) {
        curr = curr.response;
        continue;
      }
      if (curr.item !== undefined && curr.counts === undefined && curr.total_facings === undefined && curr.annotated_image === undefined) {
        curr = curr.item;
        continue;
      }
      break;
    }
    break;
  }

  const target = curr;

  if (!target || typeof target !== 'object') {
    return {
      success: false,
      total_facings: 0,
      counts: { YARA: 0, ZAIN: 0, 'AL RAI': 0, ADEERA: 0, DAWI: 0, OTHER: 0 },
      error: 'Unwrapped n8n response is not a valid object.'
    };
  }

  // Check if n8n returned a workflow error message
  if (target.message && /No Respond to Webhook node/i.test(target.message)) {
    return {
      success: false,
      total_facings: 0,
      counts: { YARA: 0, ZAIN: 0, 'AL RAI': 0, ADEERA: 0, DAWI: 0, OTHER: 0 },
      error: target.message
    };
  }

  // 3. Extract Counts using strict nullish checks (0 is a valid count!)
  let rawCounts = target.counts;
  if (typeof rawCounts === 'string') {
    try {
      rawCounts = JSON.parse(rawCounts);
    } catch {
      rawCounts = {};
    }
  }
  if (!rawCounts || typeof rawCounts !== 'object') {
    rawCounts = {};
  }

  const resolvedCounts: Record<string, number> = {};

  // Helper to extract a brand count with case-insensitivity
  const getBrandValue = (brandName: string): number | undefined => {
    if (rawCounts[brandName] !== undefined && rawCounts[brandName] !== null) {
      const n = Number(rawCounts[brandName]);
      return isNaN(n) ? undefined : n;
    }
    const cleanTarget = brandName.toUpperCase().replace(/[\s_-]+/g, '');
    for (const [k, v] of Object.entries(rawCounts)) {
      if (k.toUpperCase().replace(/[\s_-]+/g, '') === cleanTarget) {
        if (v !== undefined && v !== null) {
          const n = Number(v);
          return isNaN(n) ? undefined : n;
        }
      }
    }
    return undefined;
  };

  // Bind target brands (dynamically from rawCounts if present, or fallback to standard brands)
  const hasRawCounts = Object.keys(rawCounts).length > 0;
  const targetBrands = hasRawCounts ? Object.keys(rawCounts) : STANDARD_SHELF_BRANDS;

  for (const brand of targetBrands) {
    const val = getBrandValue(brand);
    // Explicit nullish check: zero MUST be 0
    resolvedCounts[brand] = (val !== undefined && val !== null) ? val : 0;
  }

  // If counts object was empty or missing, attempt to parse from replyText lines (e.g. "YARA: 3\nADEERA: 3")
  if (!hasRawCounts && typeof target.replyText === 'string') {
    const lines = target.replyText.split(/\r?\n/);
    for (const line of lines) {
      const match = line.match(/^([A-Za-z0-9 _-]+):\s*(\d+)/i);
      if (match) {
        const brand = match[1].trim().toUpperCase();
        if (brand !== 'TOTAL FACINGS' && brand !== 'TOTAL' && brand !== 'FACINGS') {
          const countNum = parseInt(match[2], 10);
          if (!isNaN(countNum)) {
            resolvedCounts[brand] = countNum;
          }
        }
      }
    }
  }

  // Canonical fixed classes per category:
  // Flour (7): F1, F2, F3, PREM, SR, KFM, OTHER
  // Edible Oil (6): YARA, ZAIN, ADEERA, AL RAI, DAWI, OTHER
  // Pasta (4): QFM, QFM PREM, ZAIN, OTHER
  const targetStandardBrands = category === 'Flour'
    ? ['F1', 'F2', 'F3', 'PREM', 'SR', 'KFM', 'OTHER']
    : category === 'Pasta'
    ? ['QFM', 'QFM PREM', 'ZAIN', 'OTHER']
    : ['YARA', 'ZAIN', 'ADEERA', 'AL RAI', 'DAWI', 'OTHER'];

  const normalizedCategoryCounts: Record<string, number> = {};
  for (const b of targetStandardBrands) {
    normalizedCategoryCounts[b] = 0;
  }

  const unmappedSet = new Set<string>();

  // Map any values from rawCounts or parsed lines via unified alias normalizer.
  // Unknown brands are kept under their normalized label & recorded in unmappedSet (never silently merged into OTHER).
  for (const [k, v] of Object.entries({ ...rawCounts, ...resolvedCounts })) {
    const aliasRes = normalizeBrandAlias(k, category);
    const countNum = Number(v);
    if (!isNaN(countNum)) {
      if (aliasRes.isUnmapped && countNum > 0) {
        unmappedSet.add(aliasRes.raw || aliasRes.uiBrand);
      }
      normalizedCategoryCounts[aliasRes.uiBrand] =
        (normalizedCategoryCounts[aliasRes.uiBrand] || 0) + countNum;
    }
  }

  // Check bounding boxes for any unmapped classes too
  if (Array.isArray(target?.boxes)) {
    for (const bx of target.boxes) {
      const rawBoxBrand = bx?.brand || bx?.class || bx?.label;
      if (rawBoxBrand) {
        const aliasRes = normalizeBrandAlias(String(rawBoxBrand), category);
        if (aliasRes.isUnmapped) {
          unmappedSet.add(aliasRes.raw || aliasRes.uiBrand);
        }
      }
    }
  }

  // Ensure all standard brands exist with at least 0
  for (const b of targetStandardBrands) {
    if (normalizedCategoryCounts[b] === undefined) {
      normalizedCategoryCounts[b] = 0;
    }
  }

  // 4. Extract Total Facings: strictly keep n8n's total_facings if provided
  let totalFacings: number | undefined = undefined;
  if (typeof target.total_facings === 'number') {
    totalFacings = target.total_facings;
  } else if (typeof target.totalFacings === 'number') {
    totalFacings = target.totalFacings;
  } else if (target.total_facings !== undefined && target.total_facings !== null && !isNaN(Number(target.total_facings))) {
    totalFacings = Number(target.total_facings);
  } else if (target.totalFacings !== undefined && target.totalFacings !== null && !isNaN(Number(target.totalFacings))) {
    totalFacings = Number(target.totalFacings);
  }

  // Fallback to sum of counts only if total_facings is completely absent
  if (totalFacings === undefined) {
    totalFacings = Object.values(resolvedCounts).reduce((acc, curr) => acc + (curr ?? 0), 0);
  }

  // 5. Extract exact annotated_image (supports Drive links, webViewLink, objects, binary, and raw base64)
  let annotatedImage: string | undefined = undefined;
  const candidateKeys = [
    'annotated_image',
    'annotatedImage',
    'annotated_image_url',
    'annotatedImageUrl',
    'annotated_photo',
    'annotatedPhoto',
    'annotated_photo_url',
    'annotatedPhotoUrl',
    'annotated_img',
    'annotated_drive_url',
    'annotatedDriveUrl',
    'annotated_drive_photo_url',
    'annotatedDrivePhotoUrl',
    'drive_url',
    'driveUrl',
    'drive_photo_url',
    'drivePhotoUrl',
    'drive_image_url',
    'driveImageUrl',
    'webViewLink',
    'webContentLink',
    'alternateLink',
    'thumbnailLink',
    'image',
    'imageUrl',
    'image_url',
    'photo_url',
    'photoUrl',
    'file_url',
    'fileUrl',
    'image_base64',
    'imageBase64',
    'base64',
    'base64_image',
    'output_image',
    'outputImage',
    'processed_image',
    'processedImage',
    'photo',
    'result_image',
    'resultImage',
    'url',
    'link'
  ];

  const candidateScopes = [target, parsed && typeof parsed === 'object' ? (Array.isArray(parsed) ? parsed[0] : parsed) : null].filter(Boolean);
  for (const scope of candidateScopes) {
    if (annotatedImage) break;
    for (const key of candidateKeys) {
      const extracted = extractImageUrl(scope[key]);
      if (extracted) {
        annotatedImage = extracted;
        break;
      }
    }
  }

  // Fallback: Drive file ID returned directly (e.g. drive_file_id / file_id / id alongside drive metadata)
  if (!annotatedImage) {
    const rawDriveId =
      target.drive_file_id ||
      target.driveFileId ||
      target.file_id ||
      target.fileId ||
      target.annotated_file_id ||
      target.annotatedFileId;
    if (typeof rawDriveId === 'string' && /^[a-zA-Z0-9_-]{15,120}$/.test(rawDriveId.trim())) {
      annotatedImage = `https://drive.google.com/file/d/${rawDriveId.trim()}/view`;
    }
  }

  // Fallback: scan shallow nested structure for any Google Drive URL returned anywhere in n8n JSON
  if (!annotatedImage) {
    annotatedImage = findGoogleDriveUrlInObject(target) || findGoogleDriveUrlInObject(parsed);
  }

  // If wrapped in n8n binary object on target or parsed root
  if (!annotatedImage) {
    const binaryObj = target.binary || (typeof parsed === 'object' && parsed !== null ? (Array.isArray(parsed) ? parsed[0]?.binary : parsed.binary) : undefined);
    if (binaryObj && typeof binaryObj === 'object') {
      for (const key of Object.keys(binaryObj)) {
        const extracted = extractImageUrl(binaryObj[key]);
        if (extracted) {
          annotatedImage = extracted;
          break;
        }
      }
    }
  }

  // Ensure Base64 has proper Data URL prefix if raw
  if (annotatedImage && !annotatedImage.startsWith('http://') && !annotatedImage.startsWith('https://') && !annotatedImage.startsWith('blob:') && !annotatedImage.startsWith('data:')) {
    const mime = annotatedImage.startsWith('iVBORw') ? 'image/png' : 'image/jpeg';
    annotatedImage = `data:${mime};base64,${annotatedImage}`;
  }

  const unmappedBrands = Array.from(unmappedSet).filter((u) => u && u !== 'UNMAPPED');
  const rawPlanRows = Array.isArray(target.planRows) ? target.planRows : undefined;
  const rowsFound =
    typeof target.rows_found === 'number'
      ? target.rows_found
      : typeof target.rowsFound === 'number'
      ? target.rowsFound
      : rawPlanRows
      ? rawPlanRows.length
      : undefined;

  const explicitSuccess =
    typeof target.success === 'string'
      ? target.success.trim().toLowerCase() !== 'false'
      : target.success !== undefined
      ? Boolean(target.success)
      : target.status === 'error'
      ? false
      : true;

  const rawErrorMsg =
    target.errorDetail ||
    target.error_message ||
    target.errorMessage ||
    (typeof target.error === 'string' ? target.error : undefined) ||
    (!explicitSuccess ? target.reason || target.message : undefined);

  const errorMessage =
    typeof rawErrorMsg === 'string' && rawErrorMsg.trim()
      ? rawErrorMsg.trim()
      : !explicitSuccess
      ? 'Vision AI workflow returned failure status.'
      : undefined;

  const safeAnnotatedImage =
    annotatedImage && (annotatedImage.startsWith('http') || annotatedImage.startsWith('data:'))
      ? sanitizeExternalImageUrl(annotatedImage, true) || undefined
      : annotatedImage;

  const { driveId, driveUrl } = extractDriveFileIdAndUrl({
    ...target,
    annotated_image: safeAnnotatedImage || annotatedImage
  });

  const explicitWidth = Number(
    target.imagemediametadata?.width ||
      target.imageMediaMetadata?.width ||
      target.image?.width ||
      target.meta?.width ||
      target.dimensions?.width ||
      0
  );
  const explicitHeight = Number(
    target.imagemediametadata?.height ||
      target.imageMediaMetadata?.height ||
      target.image?.height ||
      target.meta?.height ||
      target.dimensions?.height ||
      0
  );

  const result: NormalizedN8nAuditResult = {
    success: explicitSuccess && !errorMessage,
    total_facings: totalFacings,
    counts: (Object.keys(normalizedCategoryCounts).length > 0 ? normalizedCategoryCounts : resolvedCounts) as any,
    annotated_image: safeAnnotatedImage || driveUrl,
    drive_id: driveId,
    drive_url: driveUrl,
    boxes: Array.isArray(target.boxes) ? target.boxes : undefined,
    ...(explicitWidth > 0 && explicitHeight > 0
      ? { dimensions: { width: explicitWidth, height: explicitHeight } }
      : {}),
    planRows: rawPlanRows,
    rows_found: rowsFound,
    unmapped_brands: unmappedBrands.length > 0 ? unmappedBrands : undefined,
    needs_review: Boolean(target.needs_review ?? target.needsReview ?? false) || unmappedBrands.length > 0,
    replyText: target.replyText ? sanitizeExternalText(target.replyText, 2000) : undefined,
    meta: target.meta,
    ...(errorMessage ? { error: sanitizeExternalText(errorMessage, 500) } : {})
  };

  console.log('[n8n Dev Diagnostics] Normalized Response:', {
    keys: Object.keys(result),
    total_facings: result.total_facings,
    counts: result.counts,
    drive_id: result.drive_id,
    drive_url: result.drive_url,
    needs_review: result.needs_review
  });

  return result;
}

/**
 * Creates an annotated shelf image by drawing bounding boxes and labels
 * directly onto a canvas and exporting a high-quality JPEG data URL.
 */
/**
 * Creates an annotated shelf image by drawing bounding boxes and labels
 * directly onto a canvas and exporting a high-quality JPEG data URL.
 */
export function renderBoundingBoxesOnCanvas(
  imageSrc: string,
  boxes: BoundingBox[],
  styleOptions?: {
    thickness?: number;
    fontSize?: number;
    solidLabelBackground?: boolean;
    labelContent?: string;
  }
): Promise<string> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined') {
      return resolve(imageSrc);
    }

    const drawToCanvas = (img: HTMLImageElement) => {
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || 800;
        canvas.height = img.naturalHeight || 800;
        const ctx = canvas.getContext('2d');

        if (!ctx) {
          return resolve(imageSrc);
        }

        // 1. Draw base photo
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        // 2. Determine scaling factors
        const strokeThickness = styleOptions?.thickness || 4;
        const fontSize = styleOptions?.fontSize || 16;
        const scaleFactor = Math.max(1, canvas.width / 800);
        const actualStroke = Math.round(strokeThickness * scaleFactor);
        const actualFontSize = Math.round(fontSize * scaleFactor);

        ctx.font = `bold ${actualFontSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;

        // 3. Draw bounding boxes using normalized percentages (0-100%)
        for (const box of boxes) {
          const color = box.color || (box.brand === 'OTHER' ? '#DC2626' : box.brand === 'YARA' ? '#4B0082' : '#16A34A');
          const x = (box.left / 100) * canvas.width;
          const y = (box.top / 100) * canvas.height;
          const w = (box.width / 100) * canvas.width;
          const h = (box.height / 100) * canvas.height;

          // Box rectangle outline
          ctx.lineWidth = actualStroke;
          ctx.strokeStyle = color;
          ctx.strokeRect(x, y, w, h);

          // Subtle box fill tint
          ctx.fillStyle = `${color}25`;
          ctx.fillRect(x, y, w, h);

          // Label badge
          const brandText = box.label || box.brand || 'PRODUCT';
          const confText = box.confidence ? ` ${Math.round(box.confidence * 100)}%` : '';
          const labelText = `${brandText}${confText}`;
          const textMetrics = ctx.measureText(labelText);
          const badgeHeight = actualFontSize + 8;
          const badgeWidth = textMetrics.width + 12;
          const badgeY = Math.max(0, y - badgeHeight);

          ctx.fillStyle = box.labelBackground || color;
          ctx.fillRect(x, badgeY, badgeWidth, badgeHeight);

          ctx.fillStyle = '#FFFFFF';
          ctx.fillText(labelText, x + 6, badgeY + actualFontSize);
        }

        const annotatedDataUrl = canvas.toDataURL('image/jpeg', 0.92);
        resolve(annotatedDataUrl);
      } catch (err) {
        console.warn('Canvas rendering error:', err);
        resolve(imageSrc);
      }
    };

    const img = new Image();
    // Only set crossOrigin for remote http(s) URLs. For blob: or data: URLs, crossOrigin causes load errors in many browsers
    if (imageSrc.startsWith('http://') || imageSrc.startsWith('https://')) {
      img.crossOrigin = 'anonymous';
    }

    img.onload = () => drawToCanvas(img);

    img.onerror = () => {
      // If anonymous load failed (due to CORS headers missing on remote CDN), retry without crossOrigin
      if (img.crossOrigin) {
        const fallbackImg = new Image();
        fallbackImg.onload = () => drawToCanvas(fallbackImg);
        fallbackImg.onerror = () => resolve(imageSrc);
        fallbackImg.src = imageSrc;
      } else {
        resolve(imageSrc);
      }
    };

    img.src = imageSrc;
  });
}

/**
 * Normalizes raw bounding boxes from n8n response into standard BoundingBox objects.
 * Accurately handles pixel coordinate frames (~800x800 CV model resolution) without shrinking.
 */
export function normalizeN8nBoxes(
  rawBoxes: any[],
  refWidth: number = 800,
  refHeight: number = 800
): BoundingBox[] {
  if (!Array.isArray(rawBoxes)) return [];

  // Dynamically calculate coordinate bounds from the actual detected boxes
  let maxBoxX = 0;
  let maxBoxY = 0;
  for (const b of rawBoxes) {
    const bx = typeof b.x === 'number' ? b.x : (typeof b.left === 'number' && b.left > 100 ? b.left : 0);
    const by = typeof b.y === 'number' ? b.y : (typeof b.top === 'number' && b.top > 100 ? b.top : 0);
    const bw = typeof b.width === 'number' ? b.width : 0;
    const bh = typeof b.height === 'number' ? b.height : 0;
    if (bx + bw > maxBoxX) maxBoxX = bx + bw;
    if (by + bh > maxBoxY) maxBoxY = by + bh;
  }

  const isPixelMode = maxBoxX > 100 || maxBoxY > 100;
  // Respect actual transmitted inference dimensions (e.g. 1920x1080 compressed frame) when valid;
  // fall back to detection extents if caller did not supply explicit frame dimensions.
  const hasValidRef =
    Number.isFinite(refWidth) && Number.isFinite(refHeight) && refWidth > 100 && refHeight > 100;
  const spaceWidth = isPixelMode
    ? hasValidRef && maxBoxX <= refWidth * 1.05
      ? refWidth
      : Math.max(maxBoxX + 8, hasValidRef ? refWidth : 835)
    : 100;
  const spaceHeight = isPixelMode
    ? hasValidRef && maxBoxY <= refHeight * 1.05
      ? refHeight
      : Math.max(maxBoxY + 8, hasValidRef ? refHeight : 785)
    : 100;

  return rawBoxes.map((box, index) => {
    const id = box.id || `box-${index + 1}`;
    const brand = (box.brand || box.label || 'OTHER').toUpperCase().trim();
    const confidence = typeof box.confidence === 'number' ? box.confidence : 0.98;
    const color = box.color || (brand === 'OTHER' ? '#DC2626' : brand === 'YARA' ? '#4B0082' : '#16A34A');

    // If already clean percentage (< 100) and not pixel mode
    if (!isPixelMode && typeof box.top === 'number' && typeof box.left === 'number') {
      return {
        id,
        brand,
        top: box.top,
        left: box.left,
        width: typeof box.width === 'number' ? box.width : 15,
        height: typeof box.height === 'number' ? box.height : 25,
        confidence,
        color,
        label: box.label || brand,
        thickness: box.thickness,
        fontSize: box.fontSize,
        labelBackground: box.labelBackground || color
      };
    }

    // Absolute pixel coordinates (e.g. from OpenCV or Roboflow in n8n)
    const pxX = typeof box.x === 'number' ? box.x : (typeof box.left === 'number' ? box.left : 50);
    const pxY = typeof box.y === 'number' ? box.y : (typeof box.top === 'number' ? box.top : 150);
    const pxW = typeof box.width === 'number' ? box.width : 120;
    const pxH = typeof box.height === 'number' ? box.height : 280;

    const leftPct = Math.max(0, Math.min(100, (pxX / spaceWidth) * 100));
    const topPct = Math.max(0, Math.min(100, (pxY / spaceHeight) * 100));
    const widthPct = Math.max(1, Math.min(100, (pxW / spaceWidth) * 100));
    const heightPct = Math.max(1, Math.min(100, (pxH / spaceHeight) * 100));

    return {
      id,
      brand,
      top: Number(topPct.toFixed(2)),
      left: Number(leftPct.toFixed(2)),
      width: Number(widthPct.toFixed(2)),
      height: Number(heightPct.toFixed(2)),
      confidence,
      color,
      pixelCoords: {
        x: pxX,
        y: pxY,
        width: pxW,
        height: pxH
      },
      label: box.label || brand,
      thickness: box.thickness,
      fontSize: box.fontSize,
      labelBackground: box.labelBackground || color
    };
  });
}

/**
 * Transmits audit image (either Blob/File from native camera/gallery or URL) and compliance metadata
 * as Multipart Form-Data to the n8n webhook.
 * Automatically falls back to simulated AI if the n8n endpoint times out or fails.
 */
export async function prepareN8nImagePayload(
  photoSource: string | Blob | File
): Promise<{
  jpegBlob: Blob;
  base64DataUrl: string;
  rawBase64: string;
  fileName: string;
  originalBytes: number;
  compressedBytes: number;
  sentWidth?: number;
  sentHeight?: number;
}> {
  let base64DataUrl = '';
  let fileName = `shelf_capture_${Date.now()}.jpg`;
  let originalBytes = 0;

  if (photoSource instanceof File && photoSource.name) {
    fileName = photoSource.name;
  }

  // 1. Read input as Blob / DataURL to determine original byte footprint
  if (photoSource instanceof Blob) {
    originalBytes = photoSource.size;
    try {
      base64DataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result as string);
        reader.onerror = reject;
        reader.readAsDataURL(photoSource);
      });
    } catch {
      base64DataUrl = '';
    }
  } else if (typeof photoSource === 'string') {
    base64DataUrl = photoSource;
    if (photoSource.startsWith('data:')) {
      const b64 = photoSource.split(',')[1] || '';
      originalBytes = Math.round((b64.length * 3) / 4);
    }
  }

  if (!base64DataUrl || !base64DataUrl.startsWith('data:')) {
    try {
      const res = await fetch(photoSource as string);
      const blob = await res.blob();
      originalBytes = blob.size || originalBytes;
      base64DataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => resolve(reader.result as string);
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      });
    } catch {
      base64DataUrl =
        'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';
    }
  }

  // 2. High-detail compression profile: max 1920px dimension, JPEG at 85% quality
  let optimizedDataUrl = base64DataUrl;
  let jpegBlob: Blob | null = null;
  let sentWidth: number | undefined;
  let sentHeight: number | undefined;

  if (typeof window !== 'undefined' && typeof Image !== 'undefined' && base64DataUrl.startsWith('data:image/')) {
    try {
      const compressed = await new Promise<{
        dataUrl: string;
        blob: Blob | null;
        width?: number;
        height?: number;
      }>((resolve) => {
        const img = new Image();
        img.onload = () => {
          const MAX_DIM = 1920;
          let w = img.naturalWidth || 1280;
          let h = img.naturalHeight || 720;
          if (w > MAX_DIM || h > MAX_DIM) {
            if (w > h) {
              h = Math.round((h * MAX_DIM) / w);
              w = MAX_DIM;
            } else {
              w = Math.round((w * MAX_DIM) / h);
              h = MAX_DIM;
            }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) return resolve({ dataUrl: base64DataUrl, blob: null });
          ctx.drawImage(img, 0, 0, w, h);
          const outDataUrl = canvas.toDataURL('image/jpeg', 0.85);
          if (typeof canvas.toBlob === 'function') {
            canvas.toBlob(
              (b) => resolve({ dataUrl: outDataUrl, blob: b, width: w, height: h }),
              'image/jpeg',
              0.85
            );
          } else {
            resolve({ dataUrl: outDataUrl, blob: null, width: w, height: h });
          }
        };
        img.onerror = () => resolve({ dataUrl: base64DataUrl, blob: null });
        img.src = base64DataUrl;
      });
      optimizedDataUrl = compressed.dataUrl;
      jpegBlob = compressed.blob;
      sentWidth = compressed.width;
      sentHeight = compressed.height;
    } catch {
      optimizedDataUrl = base64DataUrl;
    }
  }

  const rawBase64 = optimizedDataUrl.split(',')[1] || optimizedDataUrl;
  if (!jpegBlob) {
    try {
      const res = await fetch(optimizedDataUrl);
      jpegBlob = await res.blob();
    } catch {
      try {
        const byteCharacters = atob(rawBase64);
        const byteNumbers = new Array(byteCharacters.length);
        for (let i = 0; i < byteCharacters.length; i++) {
          byteNumbers[i] = byteCharacters.charCodeAt(i);
        }
        jpegBlob = new Blob([new Uint8Array(byteNumbers)], { type: 'image/jpeg' });
      } catch {
        jpegBlob = new Blob(['simulated-binary-jpeg-data'], { type: 'image/jpeg' });
      }
    }
  }

  const finalBlob = jpegBlob || new Blob(['simulated-binary-jpeg-data'], { type: 'image/jpeg' });
  return {
    jpegBlob: finalBlob,
    base64DataUrl: optimizedDataUrl,
    rawBase64,
    fileName: fileName.replace(/\.(png|webp|heic|heif)$/i, '.jpg'),
    originalBytes: originalBytes || finalBlob.size,
    compressedBytes: finalBlob.size,
    sentWidth,
    sentHeight
  };
}

// Client-side single-flight deduplication guard keyed by auditId
const activeAuditSubmissions = new Map<string, Promise<N8nTransmissionResult>>();
const completedAuditResultsCache = new Map<string, N8nTransmissionResult>();

/**
 * Builds the canonical single-attachment multipart FormData payload for mt-visit-audit.
 * Strictly attaches ONLY ONE binary image field named `photo` and ZERO Base64 duplicates.
 */
export function buildAuditMultipartFormData(params: {
  auditId: string;
  jpegBlob: Blob;
  fileName: string;
  metadata: N8nPayloadMetadata;
}): FormData {
  const { auditId, jpegBlob, fileName, metadata } = params;
  const normalizedCatKey = normalizeAuditCategoryKey(metadata.category);
  if (!normalizedCatKey) {
    throw new Error(
      `Unsupported product category "${metadata.category}". Expected edible_oil, flour, or pasta.`
    );
  }
  const formData = new FormData();

  // Single canonical binary image attachment (no data/file/image clones, no base64 duplicates)
  formData.append('photo', jpegBlob, fileName);

  // Idempotency key & audit metadata (never transmit client-controlled callback URLs)
  formData.append('audit_id', auditId);
  formData.append('outlet_id', metadata.outletId);
  formData.append('outlet_name', metadata.outletName);
  formData.append('account_name', metadata.accountName || metadata.outletName.split(' - ')[0] || metadata.outletName);
  formData.append('outlet_code', metadata.outletCode || metadata.outletId);
  formData.append('category', normalizedCatKey);
  formData.append('category_label', metadata.category);
  formData.append('rep_name', metadata.repName);
  formData.append('rep_id', metadata.repId);
  formData.append('total_facings', String(metadata.totalFacings ?? 0));
  formData.append('primary_share_pct', String(metadata.primarySharePct ?? 0));
  formData.append('share_of_shelf_pct', String(metadata.shareOfShelfPct ?? metadata.primarySharePct ?? 0));
  formData.append('share_of_shelf_label', metadata.shareOfShelfLabel || (metadata.category === 'Edible Oil' ? 'QFI SOS' : 'QFM SOS'));
  formData.append('counts_json', JSON.stringify(metadata.counts || {}));
  formData.append(
    'brand_breakdown',
    metadata.counts
      ? Object.entries(metadata.counts)
          .map(([b, c]) => `${b}: ${c}`)
          .join(' | ')
      : ''
  );
  formData.append('original_ai_counts_json', JSON.stringify(metadata.originalAiCounts || metadata.counts || {}));
  formData.append('discrepancy_log', metadata.discrepancyLog || 'No manual overrides (AI counts accepted)');
  formData.append('unmapped_remark', metadata.unmappedRemark || '');
  formData.append('latitude', String(metadata.latitude ?? 25.2854));
  formData.append('longitude', String(metadata.longitude ?? 51.5310));
  formData.append('lat', String(metadata.latitude ?? 25.2854));
  formData.append('lng', String(metadata.longitude ?? 51.5310));
  formData.append('location_source', metadata.locationSource || 'device_gps');
  formData.append('price_tag_ok', String(metadata.priceTagOk));
  formData.append('posm_shelf_sticker', String(metadata.posmShelfSticker));
  formData.append('posm_wobblers', String(metadata.posmWobblers));
  formData.append('needs_review', String(Boolean(metadata.needsReview)));
  formData.append('timestamp', metadata.timestamp);
  formData.append('device_platform', 'mobile_web');
  formData.append('app_url', 'https://mt-visitapp-v-1-8.vercel.app/');
  formData.append('bay_key', metadata.aisle || '');
  formData.append('bay_label', metadata.aisleLabel || '');
  if (metadata.seam && metadata.seam.cutFrac > 0) {
    formData.append('seam_cut_frac', metadata.seam.cutFrac.toFixed(4));
    formData.append('seam_overlap_frac', metadata.seam.overlapFrac.toFixed(4));
    formData.append('seam_previous_bay', metadata.seam.previousBay);
    formData.append('seam_confidence', metadata.seam.confidence);
    formData.append('seam_method', metadata.seam.method);
  }
  return formData;
}

interface SinglePostOutcome {
  ok: boolean;
  status: number;
  contentType: string;
  text: string;
  blob?: Blob;
  interrupted: boolean;
  uploadCompleted: boolean;
  networkErrorMessage?: string;
}

async function postMultipartOnce(
  endpoint: string,
  formData: FormData,
  timeoutMs: number,
  onUploadComplete?: () => void
): Promise<SinglePostOutcome> {
  if (typeof XMLHttpRequest !== 'undefined') {
    return await new Promise<SinglePostOutcome>((resolve) => {
      const xhr = new XMLHttpRequest();
      let settled = false;
      let uploadCompleted = false;
      const done = (outcome: SinglePostOutcome) => {
        if (settled) return;
        settled = true;
        resolve(outcome);
      };

      xhr.open('POST', endpoint, true);
      xhr.timeout = timeoutMs;
      xhr.responseType = 'arraybuffer';

      if (xhr.upload) {
        xhr.upload.onload = () => {
          uploadCompleted = true;
          onUploadComplete?.();
        };
      }

      xhr.onload = () => {
        uploadCompleted = true;
        const contentType = xhr.getResponseHeader('content-type') || '';
        const status = xhr.status || 0;
        const buf = xhr.response instanceof ArrayBuffer ? xhr.response : new ArrayBuffer(0);

        if (status === 502 || status === 504) {
          done({
            ok: false,
            status,
            contentType,
            text: '',
            interrupted: true,
            uploadCompleted,
            networkErrorMessage: `Gateway interrupted (HTTP ${status}) — Vision AI may still be running.`
          });
          return;
        }

        if (contentType.includes('image/') || contentType.includes('application/octet-stream')) {
          done({
            ok: status >= 200 && status < 300,
            status,
            contentType,
            text: '',
            blob: new Blob([buf], { type: contentType || 'image/jpeg' }),
            interrupted: false,
            uploadCompleted
          });
          return;
        }

        let text = '';
        try {
          text = new TextDecoder('utf-8').decode(buf);
        } catch {
          text = '';
        }

        done({
          ok: status >= 200 && status < 300,
          status,
          contentType,
          text,
          interrupted: false,
          uploadCompleted
        });
      };

      xhr.ontimeout = () => {
        done({
          ok: false,
          status: 0,
          contentType: '',
          text: '',
          interrupted: true,
          uploadCompleted,
          networkErrorMessage: uploadCompleted
            ? 'Request timed out while waiting for Vision AI response.'
            : 'Upload timed out before reaching Vision AI.'
        });
      };

      xhr.onerror = () => {
        done({
          ok: false,
          status: 0,
          contentType: '',
          text: '',
          interrupted: true,
          uploadCompleted,
          networkErrorMessage: uploadCompleted
            ? 'Network disconnected while awaiting Vision AI response.'
            : 'Upload disconnected before reaching Vision AI.'
        });
      };

      xhr.onabort = () => {
        done({
          ok: false,
          status: 0,
          contentType: '',
          text: '',
          interrupted: true,
          uploadCompleted,
          networkErrorMessage: 'Connection aborted.'
        });
      };

      xhr.send(formData);
    });
  }

  // Fallback for non-XHR runtimes (e.g. Node automated tests)
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let uploadCompleted = false;
  try {
    const res = await fetch(endpoint, {
      method: 'POST',
      body: formData,
      signal: controller.signal
    });
    clearTimeout(timer);
    uploadCompleted = true;
    onUploadComplete?.();

    const contentType = res.headers.get('content-type') || '';
    if (res.status === 502 || res.status === 504) {
      return {
        ok: false,
        status: res.status,
        contentType,
        text: '',
        interrupted: true,
        uploadCompleted: true,
        networkErrorMessage: `Gateway interrupted (HTTP ${res.status}) — Vision AI may still be running.`
      };
    }
    if (contentType.includes('image/') || contentType.includes('application/octet-stream')) {
      const blob = await res.blob();
      return { ok: res.ok, status: res.status, contentType, text: '', blob, interrupted: false, uploadCompleted: true };
    }
    const text = await res.text().catch(() => '');
    return { ok: res.ok, status: res.status, contentType, text, interrupted: false, uploadCompleted: true };
  } catch (err: any) {
    clearTimeout(timer);
    return {
      ok: false,
      status: 0,
      contentType: '',
      text: '',
      interrupted: true,
      uploadCompleted,
      networkErrorMessage: err?.message || 'Network interrupted during Vision AI request.'
    };
  }
}

/**
 * Reconstructs a normalized N8nTransmissionResult from persisted job status JSON.
 */
export function buildTransmissionResultFromJob(params: {
  auditId: string;
  jobData: any;
  category: CategoryType;
  endpoint: string;
  imageDimensions?: { width: number; height: number };
}): N8nTransmissionResult | null {
  const { auditId, jobData, category, endpoint, imageDimensions } = params;
  if (!jobData) return null;

  const stored = jobData.result || jobData;
  const catKey = resolveCategoryKey(category);
  const normalized = normalizeN8nResponse(stored, catKey);
  const driveId = sanitizeExternalText(jobData.drive_id || normalized.drive_id || '', 120) || undefined;
  const driveUrl =
    validateHttpsDriveUrl(jobData.drive_url || normalized.drive_url || '') || undefined;

  const refW = normalized.dimensions?.width || imageDimensions?.width || 800;
  const refH = normalized.dimensions?.height || imageDimensions?.height || 800;
  const boxes =
    normalized.boxes && normalized.boxes.length > 0
      ? normalizeN8nBoxes(normalized.boxes, refW, refH)
      : [];

  return {
    success: true,
    auditId,
    jobStatus: 'completed',
    processingStage: 'analysis_complete',
    deduplicated: true,
    driveId,
    driveUrl,
    source: 'n8n_remote',
    statusCode: 200,
    message: `Analysis complete — ${normalized.total_facings} facings recovered`,
    counts: normalized.counts,
    boxes,
    totalFacings: normalized.total_facings,
    needsReview: Boolean(normalized.needs_review),
    planRows: normalized.planRows,
    rowsFound: normalized.rows_found,
    unmappedBrands: normalized.unmapped_brands,
    replyText: normalized.replyText,
    annotatedImageUrl: driveUrl || normalized.annotated_image,
    rawResponse: stored,
    rawNormalized: normalized,
    latencyMs: 0,
    timestamp: new Date().toLocaleTimeString(),
    payloadSummary: {
      endpoint,
      fields: { audit_id: auditId, category: normalizeAuditCategoryKey(category) || category },
      fileSizeKb: 0,
      fileName: '',
      mimeType: 'image/jpeg',
      attachmentField: 'photo',
      attachmentCount: 1,
      base64FieldCount: 0,
      ...(normalized.dimensions ? { sentDimensions: normalized.dimensions } : {})
    }
  };
}

/**
 * Single-path Vision AI submission with end-to-end idempotency (`audit_id`),
 * persistent atomic locking, single binary attachment (`photo`), and zero auto-retries.
 */
export async function sendAuditToN8n(
  photoSource: string | Blob | File,
  metadata: N8nPayloadMetadata,
  timeoutMs: number = 180000,
  imageDimensions?: { width: number; height: number },
  options?: SendAuditToN8nOptions
): Promise<N8nTransmissionResult> {
  const startTime = performance.now();
  const targetEndpoint = getN8nWebhookUrl();
  const auditId =
    options?.auditId ||
    metadata.auditId ||
    generateAuditSubmissionId({
      visitId: options?.visitId || 'visit',
      outletId: metadata.outletId,
      category: metadata.category,
      bayKey: options?.bayKey || metadata.aisle || 'bay_1'
    });

  const normalizedCategoryKey = normalizeAuditCategoryKey(metadata.category);
  if (!normalizedCategoryKey) {
    const errMsg = `Unsupported audit category "${metadata.category}". Expected edible_oil, flour, or pasta.`;
    options?.onStageChange?.('failed');
    return {
      success: false,
      auditId,
      jobStatus: 'failed',
      processingStage: 'failed',
      source: 'simulated_fallback',
      errorDetail: errMsg,
      message: errMsg,
      counts: {},
      boxes: [],
      latencyMs: Math.round(performance.now() - startTime),
      timestamp: new Date().toLocaleTimeString(),
      payloadSummary: {
        endpoint: targetEndpoint,
        fields: { audit_id: auditId, category: String(metadata.category || '') },
        fileSizeKb: 0,
        fileName: '',
        mimeType: 'image/jpeg'
      }
    };
  }

  // Return cached completed result immediately on repeated click / retry
  if (!options?.allowFailedRetry) {
    const cached = completedAuditResultsCache.get(auditId);
    if (cached && cached.success) {
      options?.onStageChange?.('analysis_complete');
      return { ...cached, deduplicated: true };
    }
  }

  // Coalesce identical concurrent client requests for the same audit_id
  const inFlightPromise = activeAuditSubmissions.get(auditId);
  if (inFlightPromise) {
    return inFlightPromise;
  }

  const run = async (): Promise<N8nTransmissionResult> => {
    const emitStage = (stage: VisionProcessingStage) => {
      try {
        options?.onStageChange?.(stage);
      } catch {
        // Ignore observer errors
      }
    };

    emitStage('preparing_image');

    const { jpegBlob, fileName, originalBytes, compressedBytes, sentWidth, sentHeight } =
      await prepareN8nImagePayload(photoSource);

    const effectiveDims =
      sentWidth && sentHeight ? { width: sentWidth, height: sentHeight } : imageDimensions;

    const payloadSummary = {
      endpoint: targetEndpoint,
      fields: {
        audit_id: auditId,
        outlet_id: metadata.outletId,
        outlet_name: metadata.outletName,
        account_name: metadata.accountName || metadata.outletName,
        category: normalizedCategoryKey,
        rep_name: metadata.repName,
        rep_id: metadata.repId,
        total_facings: metadata.totalFacings ?? 0,
        counts: metadata.counts ? Object.keys(metadata.counts).length : 0,
        latitude: metadata.latitude ?? 25.2854,
        longitude: metadata.longitude ?? 51.5310,
        price_tag_ok: metadata.priceTagOk,
        posm_shelf_sticker: metadata.posmShelfSticker,
        posm_wobblers: metadata.posmWobblers,
        timestamp: metadata.timestamp,
        app_url: 'https://mt-visitapp-v-1-8.vercel.app/'
      },
      fileSizeKb: Math.max(1, Math.round(jpegBlob.size / 1024)),
      fileName,
      mimeType: jpegBlob.type || 'image/jpeg',
      attachmentField: 'photo',
      attachmentCount: 1,
      base64FieldCount: 0,
      originalBytes,
      compressedBytes,
      ...(effectiveDims ? { sentDimensions: effectiveDims } : {})
    };

    // Acquire persistent atomic lock before transmitting image to n8n
    const claim = await claimAuditVisionJob({
      auditId,
      visitId: options?.visitId,
      outletId: metadata.outletId,
      category: normalizedCategoryKey,
      bayKey: options?.bayKey || metadata.aisle || 'bay_1',
      allowFailedRetry: Boolean(options?.allowFailedRetry)
    });

    if (claim.persistentStoreUnavailable) {
      emitStage('failed');
      return {
        success: false,
        auditId,
        jobStatus: 'failed',
        processingStage: 'failed',
        persistentStoreUnavailable: true,
        source: 'simulated_fallback',
        errorDetail: claim.error_message || 'Persistent audit lock store unavailable in production.',
        message: 'Audit lock service is temporarily unavailable. Please verify backend connectivity and tap Retry.',
        counts: {},
        boxes: [],
        latencyMs: Math.round(performance.now() - startTime),
        timestamp: new Date().toLocaleTimeString(),
        payloadSummary
      };
    }

    if (claim.networkError) {
      emitStage('interrupted');
      return {
        success: false,
        auditId,
        jobStatus: 'submitted',
        processingStage: 'interrupted',
        isNetworkInterrupted: true,
        source: 'n8n_remote',
        message: 'Network unavailable while acquiring audit lock. Tap Reconnect when online.',
        errorDetail: claim.error_message,
        counts: {},
        boxes: [],
        latencyMs: Math.round(performance.now() - startTime),
        timestamp: new Date().toLocaleTimeString(),
        payloadSummary
      };
    }

    if (claim.ok && !claim.allowed) {
      if (claim.status === 'completed' && (claim.result || claim.drive_url)) {
        const recovered = buildTransmissionResultFromJob({
          auditId,
          jobData: claim,
          category: metadata.category,
          endpoint: targetEndpoint,
          imageDimensions: effectiveDims
        });
        if (recovered) {
          completedAuditResultsCache.set(auditId, recovered);
          emitStage('analysis_complete');
          return { ...recovered, payloadSummary };
        }
      }

      if (claim.status === 'submitted' || claim.status === 'processing') {
        const activeStage = (claim.stage as VisionProcessingStage) || 'ai_analysis_in_progress';
        emitStage('interrupted');
        const conflictMsg = claim.executionStillRunning
          ? 'Existing n8n Vision AI execution is still running. Reconnect instead of starting a duplicate analysis.'
          : claim.requiresExecutionReconciliation
          ? 'Processing lease expired without callback and n8n execution status could not be confirmed yet. Tap Reconnect or check n8n Executions before retrying.'
          : 'Vision AI is already processing this audit. Reconnect to check for results.';
        return {
          success: false,
          auditId,
          jobStatus: claim.status,
          processingStage: activeStage,
          deduplicated: true,
          deduplicatedInProgress: true,
          isNetworkInterrupted: true,
          driveId: claim.drive_id || undefined,
          driveUrl: claim.drive_url || undefined,
          source: 'n8n_remote',
          message: claim.error_message || conflictMsg,
          counts: {},
          boxes: [],
          latencyMs: Math.round(performance.now() - startTime),
          timestamp: new Date().toLocaleTimeString(),
          payloadSummary
        };
      }

      emitStage('failed');
      return {
        success: false,
        auditId,
        jobStatus: 'failed',
        processingStage: 'failed',
        deduplicated: true,
        source: 'simulated_fallback',
        errorDetail: claim.error_message || 'Previous Vision AI attempt failed.',
        message: claim.error_message || 'Previous Vision AI attempt failed.',
        counts: {},
        boxes: [],
        latencyMs: Math.round(performance.now() - startTime),
        timestamp: new Date().toLocaleTimeString(),
        payloadSummary
      };
    }

    const activeClaimToken = claim.claim_token || '';

    // Lock acquired -> build compact single-attachment multipart FormData (fixed callback lives inside n8n)
    const formData = buildAuditMultipartFormData({
      auditId,
      jpegBlob,
      fileName,
      metadata
    });

    emitStage('uploading_image');
    await updateAuditVisionJobState({
      auditId,
      visitId: options?.visitId,
      outletId: metadata.outletId,
      category: normalizedCategoryKey,
      bayKey: options?.bayKey || metadata.aisle || 'bay_1',
      status: 'processing',
      stage: 'uploading_image',
      claimToken: activeClaimToken
    });

    const outcome = await postMultipartOnce(
      targetEndpoint,
      formData,
      timeoutMs,
      () => {
        emitStage('ai_analysis_in_progress');
        void updateAuditVisionJobState({
          auditId,
          visitId: options?.visitId,
          outletId: metadata.outletId,
          category: normalizedCategoryKey,
          bayKey: options?.bayKey || metadata.aisle || 'bay_1',
          status: 'processing',
          stage: 'ai_analysis_in_progress',
          claimToken: activeClaimToken
        });
      }
    );

    const latencyMs = Math.round(performance.now() - startTime);

    // Interrupted submission:
    // - If photo never finished uploading -> mark upload_interrupted (abandoned claim, safe to retry cleanly)
    // - If photo uploaded to n8n -> mark interrupted (stay recoverable via polling; never auto-resubmit)
    if (outcome.interrupted) {
      if (!outcome.uploadCompleted) {
        emitStage('upload_interrupted');
        await updateAuditVisionJobState({
          auditId,
          visitId: options?.visitId,
          outletId: metadata.outletId,
          category: normalizedCategoryKey,
          bayKey: options?.bayKey || metadata.aisle || 'bay_1',
          status: 'submitted',
          stage: 'upload_interrupted',
          claimToken: activeClaimToken,
          errorMessage: outcome.networkErrorMessage || 'Upload did not finish before connection dropped.'
        });
        return {
          success: false,
          auditId,
          jobStatus: 'submitted',
          processingStage: 'upload_interrupted',
          recoverableAbandonedClaim: true,
          isNetworkInterrupted: false,
          source: 'simulated_fallback',
          statusCode: outcome.status || undefined,
          message:
            outcome.networkErrorMessage ||
            'Upload stopped before reaching Vision AI. Tap Retry Vision AI to transmit once.',
          errorDetail: outcome.networkErrorMessage,
          counts: {},
          boxes: [],
          latencyMs,
          timestamp: new Date().toLocaleTimeString(),
          payloadSummary
        };
      }

      emitStage('interrupted');
      await updateAuditVisionJobState({
        auditId,
        visitId: options?.visitId,
        outletId: metadata.outletId,
        category: normalizedCategoryKey,
        bayKey: options?.bayKey || metadata.aisle || 'bay_1',
        status: 'processing',
        stage: 'interrupted',
        claimToken: activeClaimToken,
        errorMessage: outcome.networkErrorMessage || 'Connection interrupted during Vision AI processing.'
      });

      return {
        success: false,
        auditId,
        jobStatus: 'processing',
        processingStage: 'interrupted',
        isNetworkInterrupted: true,
        source: 'n8n_remote',
        statusCode: outcome.status || undefined,
        message:
          outcome.networkErrorMessage ||
          'Connection interrupted. Tap Reconnect to retrieve existing audit results without re-uploading.',
        errorDetail: outcome.networkErrorMessage,
        counts: {},
        boxes: [],
        latencyMs,
        timestamp: new Date().toLocaleTimeString(),
        payloadSummary
      };
    }

    if (!outcome.ok) {
      const errMsg = `Vision AI returned HTTP ${outcome.status}`;
      emitStage('failed');
      await updateAuditVisionJobState({
        auditId,
        visitId: options?.visitId,
        outletId: metadata.outletId,
        category: normalizedCategoryKey,
        bayKey: options?.bayKey || metadata.aisle || 'bay_1',
        status: 'failed',
        stage: 'failed',
        claimToken: activeClaimToken,
        errorMessage: errMsg
      });
      return {
        success: false,
        auditId,
        jobStatus: 'failed',
        processingStage: 'failed',
        source: 'simulated_fallback',
        statusCode: outcome.status,
        errorDetail: errMsg,
        message: "Couldn't analyze this photo. Retry or enter facings manually.",
        counts: {},
        boxes: [],
        rawResponse: outcome.text,
        latencyMs,
        timestamp: new Date().toLocaleTimeString(),
        payloadSummary
      };
    }

    // Binary image response support
    if (outcome.blob) {
      const objectUrl = URL.createObjectURL(outcome.blob);
      emitStage('finalizing_results');
      await updateAuditVisionJobState({
        auditId,
        visitId: options?.visitId,
        outletId: metadata.outletId,
        category: normalizedCategoryKey,
        bayKey: options?.bayKey || metadata.aisle || 'bay_1',
        status: 'completed',
        stage: 'analysis_complete',
        claimToken: activeClaimToken,
        result: { success: true, total_facings: 0, counts: {} }
      });
      emitStage('analysis_complete');
      const binaryRes: N8nTransmissionResult = {
        success: true,
        auditId,
        jobStatus: 'completed',
        processingStage: 'analysis_complete',
        source: 'n8n_remote',
        statusCode: outcome.status,
        message: 'Received processed image',
        counts: {},
        boxes: [],
        annotatedImageUrl: objectUrl,
        latencyMs,
        timestamp: new Date().toLocaleTimeString(),
        payloadSummary
      };
      completedAuditResultsCache.set(auditId, binaryRes);
      return binaryRes;
    }

    // Detect Asynchronous HTTP 202 Acceptance -> record execution_id ownership & poll GET /api/audits/jobs/:auditId
    let parsedAckPayload: any = null;
    try {
      parsedAckPayload = outcome.text ? JSON.parse(outcome.text) : null;
    } catch {
      parsedAckPayload = null;
    }
    const ackObj = Array.isArray(parsedAckPayload) ? parsedAckPayload[0] : parsedAckPayload;
    const isAsyncAccepted =
      outcome.status === 202 ||
      ackObj?.accepted === true ||
      ackObj?.async === true ||
      (String(ackObj?.status || '').toLowerCase() === 'processing' &&
        ackObj?.counts === undefined &&
        ackObj?.boxes === undefined &&
        ackObj?.total_facings === undefined);

    if (isAsyncAccepted) {
      const ackExecutionId = String(ackObj?.execution_id || ackObj?.executionId || '').trim();
      emitStage('ai_analysis_in_progress');
      await updateAuditVisionJobState({
        auditId,
        visitId: options?.visitId,
        outletId: metadata.outletId,
        category: normalizedCategoryKey,
        bayKey: options?.bayKey || metadata.aisle || 'bay_1',
        status: 'processing',
        stage: 'ai_analysis_in_progress',
        executionId: ackExecutionId,
        claimToken: activeClaimToken
      });

      const maxWaitMs = options?.maxAsyncWaitMs ?? Math.max(60000, Math.min(timeoutMs, 150000));
      const baseInterval = options?.pollIntervalMs ?? 2000;
      const pollDeadline = Date.now() + maxWaitMs;
      let pollCount = 0;

      while (Date.now() < pollDeadline) {
        const waitMs =
          options?.pollIntervalMs !== undefined
            ? baseInterval
            : pollCount < 2
            ? 2000
            : pollCount < 5
            ? 3000
            : 4500;
        await new Promise((r) => setTimeout(r, waitMs));
        pollCount++;

        const job = await fetchAuditVisionJobStatus(auditId);
        if (job.found && job.status === 'completed' && (job.result || job.drive_url)) {
          emitStage('processing_shelf_detections');
          const built = buildTransmissionResultFromJob({
            auditId,
            jobData: job,
            category: metadata.category,
            endpoint: targetEndpoint,
            imageDimensions: effectiveDims
          });
          if (built) {
            emitStage('finalizing_results');
            emitStage('analysis_complete');
            const completedRes: N8nTransmissionResult = {
              ...built,
              deduplicated: false,
              latencyMs: Math.round(performance.now() - startTime),
              payloadSummary
            };
            completedAuditResultsCache.set(auditId, completedRes);
            return completedRes;
          }
        }

        if (job.found && job.status === 'failed') {
          const failErr = job.error_message || 'Vision AI callback reported processing failure.';
          emitStage('failed');
          return {
            success: false,
            auditId,
            jobStatus: 'failed',
            processingStage: 'failed',
            source: 'simulated_fallback',
            statusCode: outcome.status,
            errorDetail: failErr,
            message: failErr,
            counts: {},
            boxes: [],
            latencyMs: Math.round(performance.now() - startTime),
            timestamp: new Date().toLocaleTimeString(),
            payloadSummary
          };
        }

        if (job.found && job.recoverable_abandoned_claim) {
          emitStage('upload_interrupted');
          return {
            success: false,
            auditId,
            jobStatus: 'submitted',
            processingStage: 'upload_interrupted',
            recoverableAbandonedClaim: true,
            isNetworkInterrupted: false,
            source: 'simulated_fallback',
            message: 'Upload claim expired before reaching n8n. Tap Retry Vision AI to submit cleanly.',
            counts: {},
            boxes: [],
            latencyMs: Math.round(performance.now() - startTime),
            timestamp: new Date().toLocaleTimeString(),
            payloadSummary
          };
        }

        if (
          job.found &&
          (job.stage === 'processing_shelf_detections' || job.stage === 'finalizing_results')
        ) {
          emitStage(job.stage);
        }
      }

      emitStage('interrupted');
      await updateAuditVisionJobState({
        auditId,
        visitId: options?.visitId,
        outletId: metadata.outletId,
        category: normalizedCategoryKey,
        bayKey: options?.bayKey || metadata.aisle || 'bay_1',
        status: 'processing',
        stage: 'interrupted',
        executionId: ackExecutionId,
        claimToken: activeClaimToken,
        errorMessage: 'Vision AI callback pending — tap Reconnect without re-uploading.'
      });
      return {
        success: false,
        auditId,
        jobStatus: 'processing',
        processingStage: 'interrupted',
        isNetworkInterrupted: true,
        source: 'n8n_remote',
        statusCode: outcome.status,
        message: 'Vision AI is still finalizing results in n8n. Tap Reconnect in a few seconds without re-uploading.',
        counts: {},
        boxes: [],
        latencyMs: Math.round(performance.now() - startTime),
        timestamp: new Date().toLocaleTimeString(),
        payloadSummary
      };
    }

    emitStage('processing_shelf_detections');
    const catKey = resolveCategoryKey(metadata.category);
    const normalized = normalizeN8nResponse(outcome.text, catKey);
    safeLogN8nDiagnostics(`Processed Webhook Response [${targetEndpoint}]`, outcome.text.slice(0, 200), normalized);

    if (!normalized.success || normalized.error) {
      const errText = normalized.error || 'Vision AI analysis returned failure status.';
      emitStage('failed');
      await updateAuditVisionJobState({
        auditId,
        visitId: options?.visitId,
        outletId: metadata.outletId,
        category: normalizedCategoryKey,
        bayKey: options?.bayKey || metadata.aisle || 'bay_1',
        status: 'failed',
        stage: 'failed',
        claimToken: activeClaimToken,
        errorMessage: errText
      });
      return {
        success: false,
        auditId,
        jobStatus: 'failed',
        processingStage: 'failed',
        source: 'simulated_fallback',
        statusCode: outcome.status,
        isMissingRespondNode: /No Respond to Webhook node/i.test(errText),
        errorDetail: errText,
        message: errText,
        counts: {},
        boxes: [],
        rawResponse: outcome.text,
        rawNormalized: normalized,
        latencyMs,
        timestamp: new Date().toLocaleTimeString(),
        payloadSummary
      };
    }

    emitStage('finalizing_results');
    const refW = normalized.dimensions?.width || effectiveDims?.width || 800;
    const refH = normalized.dimensions?.height || effectiveDims?.height || 800;
    const boxes =
      normalized.boxes && normalized.boxes.length > 0
        ? normalizeN8nBoxes(normalized.boxes, refW, refH)
        : [];

    const driveId = normalized.drive_id || undefined;
    const driveUrl = validateHttpsDriveUrl(normalized.drive_url || normalized.annotated_image || '') || undefined;

    await updateAuditVisionJobState({
      auditId,
      visitId: options?.visitId,
      outletId: metadata.outletId,
      category: normalizedCategoryKey,
      bayKey: options?.bayKey || metadata.aisle || 'bay_1',
      status: 'completed',
      stage: 'analysis_complete',
      claimToken: activeClaimToken,
      driveId: driveId || '',
      driveUrl: driveUrl || '',
      result: normalized
    });

    emitStage('analysis_complete');
    const finalResult: N8nTransmissionResult = {
      success: true,
      auditId,
      jobStatus: 'completed',
      processingStage: 'analysis_complete',
      driveId,
      driveUrl,
      source: 'n8n_remote',
      statusCode: outcome.status,
      message: `Analysis complete — ${normalized.total_facings} facings detected`,
      counts: normalized.counts,
      boxes,
      totalFacings: normalized.total_facings,
      needsReview: Boolean(normalized.needs_review),
      planRows: normalized.planRows,
      rowsFound: normalized.rows_found,
      unmappedBrands: normalized.unmapped_brands,
      replyText: normalized.replyText,
      annotatedImageUrl: driveUrl || normalized.annotated_image,
      rawResponse: outcome.text,
      rawNormalized: normalized,
      latencyMs,
      timestamp: new Date().toLocaleTimeString(),
      payloadSummary
    };

    completedAuditResultsCache.set(auditId, finalResult);
    return finalResult;
  };

  const promise = run().finally(() => {
    activeAuditSubmissions.delete(auditId);
  });
  activeAuditSubmissions.set(auditId, promise);
  return promise;
}

/**
 * Complete 14-bottle detection output from the user's n8n workflow.
 * Can be copied into n8n or simulated in the app with 100% fidelity.
 */
export const SAMPLE_N8N_OUTPUT_JSON = JSON.stringify(
  [
    {
      success: true,
      total_facings: 12,
      counts: {
        YARA: 3,
        ZAIN: 0,
        "AL RAI": 0,
        ADEERA: 3,
        DAWI: 0,
        OTHER: 6
      },
      boxes: [
        {
          id: "box-1",
          brand: "OTHER",
          confidence: 0.95,
          x: 50,
          y: 150,
          width: 101,
          height: 299,
          color: "#DC2626",
          thickness: 5,
          fontSize: 18,
          labelBackground: "#DC2626",
          labelColor: "#FFFFFF",
          label: "OTHER",
          labelContent: "brand only",
          labelBackgroundStyle: "solid"
        }
      ],
      annotated_image: "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
      replyText: "QFI Shelf Audit\nTotal facings: 12\nYARA: 3\nZAIN: 0\nAL RAI: 0\nADEERA: 3\nDAWI: 0\nOTHER: 6\nNeeds review: No",
      needs_review: false
    }
  ],
  null,
  2
);

const completedSheetWriteAuditIds = new Set<string>();
const inFlightSheetWriteAuditIds = new Map<string, Promise<{ success: boolean; message: string }>>();

/**
 * Sends a clean, deduplicated single audit row to the production mt-sheet-write webhook
 * with HTTPS-only photo_url + preserved drive_id / drive_url (never Base64 or blob: URIs).
 */
export async function sendAuditToSheetWriteN8n(
  metadata: N8nPayloadMetadata & {
    photoUrl?: string;
    driveId?: string;
    driveUrl?: string;
    replyText?: string;
    auditId?: string;
    forceRetry?: boolean;
  }
): Promise<{ success: boolean; message: string; deduplicated?: boolean }> {
  const endpoint = N8N_SHEET_WRITE_PROD_WEBHOOK_URL;
  const auditKey = metadata.auditId || `${metadata.outletId}|${metadata.category}|${metadata.timestamp || ''}`;

  if (!metadata.forceRetry && completedSheetWriteAuditIds.has(auditKey)) {
    return { success: true, deduplicated: true, message: '✓ Audit already synced to Sheets' };
  }

  const existingFlight = inFlightSheetWriteAuditIds.get(auditKey);
  if (existingFlight) {
    return existingFlight;
  }

  const run = async (): Promise<{ success: boolean; message: string }> => {
    const safeHttpsPhotoUrl = validateHttpsDriveUrl(metadata.driveUrl || metadata.photoUrl || '');
    const cleanDriveId = sanitizeExternalText(metadata.driveId || '', 120);

    const brandBreakdownStr = metadata.counts
      ? Object.entries(metadata.counts)
          .map(([b, c]) => `${b}: ${c}`)
          .join(' | ')
      : '';

    const payload = {
      ...(metadata.auditId ? { audit_id: metadata.auditId } : {}),
      outlet_id: metadata.outletId,
      outlet_name: metadata.outletName,
      account_name: metadata.accountName || metadata.outletName,
      outlet_code: metadata.outletCode || metadata.outletId,
      category: metadata.category,
      rep_name: metadata.repName,
      rep_id: metadata.repId,
      total_facings: metadata.totalFacings ?? 0,
      primary_share_pct: metadata.primarySharePct ?? 0,
      share_of_shelf_pct: metadata.shareOfShelfPct ?? metadata.primarySharePct ?? 0,
      shareOfShelfPct: metadata.shareOfShelfPct ?? metadata.primarySharePct ?? 0,
      share_of_shelf_label: metadata.shareOfShelfLabel || 'QFI SOS',
      counts: metadata.counts || {},
      counts_json: JSON.stringify(metadata.counts || {}),
      brand_breakdown: brandBreakdownStr,
      original_ai_counts_json: JSON.stringify(metadata.originalAiCounts || metadata.counts || {}),
      discrepancy_log: metadata.discrepancyLog || 'No manual overrides (AI counts accepted)',
      unmapped_remark: metadata.unmappedRemark || '',
      latitude: metadata.latitude ?? 25.2854,
      longitude: metadata.longitude ?? 51.5310,
      location_source: metadata.locationSource || 'device_gps',
      price_tag_ok: metadata.priceTagOk,
      posm_shelf_sticker: metadata.posmShelfSticker,
      posm_wobblers: metadata.posmWobblers,
      needs_review: Boolean(metadata.needsReview),
      timestamp: metadata.timestamp || new Date().toISOString(),
      drive_id: cleanDriveId,
      drive_url: safeHttpsPhotoUrl,
      photo_url: safeHttpsPhotoUrl,
      replyText: metadata.replyText || 'QFI Visit Audit Record'
    };

    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      if (response.ok) {
        completedSheetWriteAuditIds.add(auditKey);
        return { success: true, message: '✓ Audit saved' };
      }
      return { success: false, message: `Could not save audit record (HTTP ${response.status})` };
    } catch {
      return { success: false, message: 'Could not save audit record. Please try again' };
    }
  };

  const promise = run().finally(() => {
    inFlightSheetWriteAuditIds.delete(auditKey);
  });
  inFlightSheetWriteAuditIds.set(auditKey, promise);
  return promise;
}


