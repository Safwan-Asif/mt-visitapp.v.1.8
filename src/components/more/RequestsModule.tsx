import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Clock,
  CloudOff,
  FilePlus2,
  Filter,
  Image as ImageIcon,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  ShieldCheck,
  Store,
  Trash2,
  X,
  XCircle
} from 'lucide-react';
import {
  FieldRequest,
  FieldRequestDiagnostics,
  FieldRequestPrefill,
  FieldRequestPriority,
  FieldRequestStatus,
  FieldRequestType,
  Outlet,
  UserProfile,
  isSupervisorRole
} from '../../types';
import {
  RequestUserScope,
  createFieldRequest,
  discardQueuedFieldRequest,
  retryQueuedFieldRequest,
  updateFieldRequestStatus
} from '../../services/requestsService';
import { apiFetch } from '../../utils/authSession';
import { sanitizeUrlQueryValue } from '../../routing/routeConfig';
import { MoreSubViewHeader, formatShortDateTime } from './MoreSharedUI';

interface RequestsModuleProps {
  executive: UserProfile;
  assignedOutlets: Outlet[];
  requests: FieldRequest[];
  isLoading: boolean;
  syncError?: string | null;
  onRefresh: () => void;
  onFlushQueue?: () => Promise<void> | void;
  onRequestCreated: (req: FieldRequest) => void;
  onRequestUpdated: (req: FieldRequest) => void;
  onRequestDiscarded?: (clientRequestId: string) => void;
  prefill?: FieldRequestPrefill | null;
  onConsumePrefill?: () => void;
  onBack: () => void;
}

const REQUEST_TYPES: FieldRequestType[] = [
  'Manager Visit',
  'Planogram Change',
  'PJP Modification',
  'POSM Requirement',
  'Outlet Information Correction',
  'Technical Support',
  'Other'
];

const PRIORITIES: FieldRequestPriority[] = ['Normal', 'High', 'Urgent'];

const STATUS_TABS: Array<'All' | FieldRequestStatus> = [
  'All',
  'Pending',
  'Approved',
  'Rejected',
  'Completed',
  'Cancelled'
];

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif'
]);

const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024; // 5 MB

function statusStyle(status: FieldRequestStatus): {
  badge: string;
  dot: string;
  text: string;
} {
  switch (status) {
    case 'Pending':
      return {
        badge: 'bg-[#FFB800]/15 border-[#FFB800]/40 text-amber-700 dark:text-[#FFB800]',
        dot: 'bg-[#FFB800]',
        text: 'Pending'
      };
    case 'Approved':
      return {
        badge: 'bg-[#008DFF]/15 border-[#008DFF]/40 text-[#0066FF] dark:text-[#00C8FF]',
        dot: 'bg-[#008DFF]',
        text: 'Approved'
      };
    case 'Rejected':
      return {
        badge: 'bg-[#EF4444]/15 border-[#EF4444]/40 text-rose-700 dark:text-[#EF4444]',
        dot: 'bg-[#EF4444]',
        text: 'Rejected'
      };
    case 'Completed':
      return {
        badge: 'bg-[#22C55E]/15 border-[#22C55E]/40 text-emerald-700 dark:text-[#22C55E]',
        dot: 'bg-[#22C55E]',
        text: 'Completed'
      };
    case 'Cancelled':
      return {
        badge: 'bg-slate-400/15 border-slate-400/40 text-slate-600 dark:text-slate-300',
        dot: 'bg-slate-400',
        text: 'Cancelled'
      };
  }
}

function priorityStyle(priority: FieldRequestPriority): string {
  switch (priority) {
    case 'Urgent':
      return 'bg-[#EF4444]/15 text-rose-700 dark:text-[#EF4444] border-[#EF4444]/35';
    case 'High':
      return 'bg-[#FFB800]/15 text-amber-700 dark:text-[#FFB800] border-[#FFB800]/35';
    default:
      return 'bg-[#0066FF]/10 text-[#0066FF] dark:text-[#A5B8D5] border-[#0066FF]/25 dark:border-[#104878]';
  }
}

function estimateBase64Bytes(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx < 0) return dataUrl.length;
  const b64 = dataUrl.slice(commaIdx + 1).replace(/\s+/g, '');
  return Math.floor((b64.length * 3) / 4);
}

async function compressAttachmentImage(file: File): Promise<string> {
  if (!ALLOWED_IMAGE_MIME_TYPES.has((file.type || '').toLowerCase())) {
    throw new Error('Only JPEG, PNG, WebP, or GIF image attachments are supported.');
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const rawDataUrl = String(reader.result || '');
      const img = new Image();
      img.onload = () => {
        const maxW = 1280;
        const scale = img.width > maxW ? maxW / img.width : 1;
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.width * scale));
        canvas.height = Math.max(1, Math.round(img.height * scale));
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawDataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const compressed = canvas.toDataURL('image/jpeg', 0.8);
        if (estimateBase64Bytes(compressed) > MAX_ATTACHMENT_BYTES) {
          const fallback = canvas.toDataURL('image/jpeg', 0.62);
          if (estimateBase64Bytes(fallback) > MAX_ATTACHMENT_BYTES) {
            reject(new Error('Image exceeds the 5 MB attachment limit even after compression.'));
            return;
          }
          resolve(fallback);
          return;
        }
        resolve(compressed);
      };
      img.onerror = () => reject(new Error('Selected file could not be decoded as a valid image.'));
      img.src = rawDataUrl;
    };
    reader.onerror = () => reject(new Error('Failed to read selected image file.'));
    reader.readAsDataURL(file);
  });
}

function collectLightweightDiagnostics(): FieldRequestDiagnostics {
  return {
    appVersion: 'MARVIZ-MW01',
    route: typeof window !== 'undefined' ? window.location.pathname : '/more/requests',
    online: typeof navigator !== 'undefined' ? navigator.onLine : true,
    userAgent: typeof navigator !== 'undefined' ? navigator.userAgent.slice(0, 180) : undefined,
    capturedAt: new Date().toISOString()
  };
}

/**
 * Loads Drive proxy images via authenticated apiFetch (supports both HttpOnly cookie and Bearer token sessions)
 * and falls back cleanly to local base64 preview for unsynced offline drafts.
 */
const RequestAttachmentPreview: React.FC<{
  proxyUrl?: string;
  localDataUrl?: string;
  alt: string;
}> = ({ proxyUrl, localDataUrl, alt }) => {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(localDataUrl || null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [isLoadingImg, setIsLoadingImg] = useState<boolean>(Boolean(proxyUrl && !localDataUrl));

  useEffect(() => {
    if (!proxyUrl) {
      setResolvedUrl(localDataUrl || null);
      setLoadError(null);
      setIsLoadingImg(false);
      return;
    }

    let cancelled = false;
    let objectUrl: string | null = null;
    setIsLoadingImg(true);
    setLoadError(null);

    apiFetch(proxyUrl, { method: 'GET' })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(
            res.status === 403
              ? 'Not authorized to view this attachment.'
              : `Unable to load attachment (HTTP ${res.status}).`
          );
        }
        const blob = await res.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setResolvedUrl(objectUrl);
      })
      .catch((err: any) => {
        if (cancelled) return;
        if (localDataUrl) {
          setResolvedUrl(localDataUrl);
        } else {
          setLoadError(err?.message || 'Attachment image could not be loaded.');
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoadingImg(false);
      });

    return () => {
      cancelled = true;
      if (objectUrl) {
        URL.revokeObjectURL(objectUrl);
      }
    };
  }, [proxyUrl, localDataUrl]);

  if (isLoadingImg) {
    return (
      <div className="h-44 rounded-[14px] cockpit-surface-elevated flex items-center justify-center text-xs text-[var(--text-muted)] gap-2">
        <RefreshCw size={14} className="animate-spin" />
        <span>Loading authenticated evidence...</span>
      </div>
    );
  }

  if (loadError) {
    return (
      <div className="rounded-[14px] cockpit-surface-elevated border border-amber-500/35 px-3.5 py-3 text-xs text-amber-600 dark:text-amber-400 flex items-center gap-2">
        <AlertTriangle size={14} className="shrink-0" />
        <span>{loadError}</span>
      </div>
    );
  }

  if (!resolvedUrl) return null;

  return (
    <img
      src={resolvedUrl}
      alt={alt}
      className="w-full max-h-72 object-contain rounded-[14px] border border-[#104878]/60 bg-black/30"
    />
  );
};

export const RequestsModule: React.FC<RequestsModuleProps> = ({
  executive,
  assignedOutlets,
  requests,
  isLoading,
  syncError,
  onRefresh,
  onFlushQueue,
  onRequestCreated,
  onRequestUpdated,
  onRequestDiscarded,
  prefill,
  onConsumePrefill,
  onBack
}) => {
  const canApprove = isSupervisorRole(executive.role);
  const userScope: RequestUserScope = useMemo(
    () => ({
      username: executive.username,
      repId: executive.repId,
      name: executive.name,
      role: executive.role
    }),
    [executive.username, executive.repId, executive.name, executive.role]
  );

  const [searchParams, setSearchParams] = useSearchParams();

  const [statusFilter, setStatusFilter] = useState<'All' | FieldRequestStatus>(() => {
    const raw = searchParams.get('status');
    return raw === 'Pending' ||
      raw === 'Approved' ||
      raw === 'Rejected' ||
      raw === 'Completed' ||
      raw === 'Cancelled'
      ? raw
      : 'All';
  });
  const [executiveFilter, setExecutiveFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState(() => sanitizeUrlQueryValue(searchParams.get('q')));
  const [selectedRequest, setSelectedRequest] = useState<FieldRequest | null>(null);
  const [isComposerOpen, setIsComposerOpen] = useState(false);

  useEffect(() => {
    const desired = new URLSearchParams();
    const safeQ = sanitizeUrlQueryValue(searchQuery);
    if (safeQ) desired.set('q', safeQ);
    if (statusFilter !== 'All') desired.set('status', statusFilter);
    const nextStr = desired.toString();
    if (nextStr !== searchParams.toString()) {
      setSearchParams(desired, { replace: true });
    }
  }, [searchQuery, statusFilter, searchParams, setSearchParams]);

  // Keep open detail view synchronized when background outbox flush or refresh updates the list
  useEffect(() => {
    if (!selectedRequest) return;
    const match = requests.find(
      (r) =>
        r.id === selectedRequest.id ||
        (selectedRequest.clientRequestId && r.clientRequestId === selectedRequest.clientRequestId)
    );
    if (match && match !== selectedRequest) {
      setSelectedRequest(match);
    }
  }, [requests, selectedRequest]);

  // Composer form state
  const [formType, setFormType] = useState<FieldRequestType>('Manager Visit');
  const [outletSearch, setOutletSearch] = useState('');
  const [selectedOutletId, setSelectedOutletId] = useState<string>('');
  const [selectedOutletName, setSelectedOutletName] = useState<string>('');
  const [selectedOutletSap, setSelectedOutletSap] = useState<string>('');
  const [formPriority, setFormPriority] = useState<FieldRequestPriority>('Normal');
  const [formDescription, setFormDescription] = useState('');
  const [formAttachment, setFormAttachment] = useState<string>('');
  const [formPlanogramId, setFormPlanogramId] = useState<string>('');
  const [formPlanogramVersion, setFormPlanogramVersion] = useState<string>('');
  const [formCategory, setFormCategory] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [toast, setToast] = useState<{ text: string; tone: 'info' | 'warn' | 'error' } | null>(null);

  // Action states
  const [managerRemarks, setManagerRemarks] = useState('');
  const [cancelReason, setCancelReason] = useState('');
  const [isUpdatingStatus, setIsUpdatingStatus] = useState(false);
  const [isRetryingDraft, setIsRetryingDraft] = useState(false);
  const [isFlushingQueue, setIsFlushingQueue] = useState(false);

  useEffect(() => {
    if (!prefill) return;
    setFormType(prefill.type || 'Planogram Change');
    setSelectedOutletId(prefill.outletId || '');
    setSelectedOutletSap(prefill.outletSapCode || '');
    setSelectedOutletName(prefill.outletName || '');
    setOutletSearch(prefill.outletName || '');
    setFormPriority(prefill.priority || 'High');
    setFormDescription(prefill.description || '');
    setFormPlanogramId(prefill.planogramRef?.planogramId || '');
    setFormPlanogramVersion(
      prefill.planogramRef?.version !== undefined ? String(prefill.planogramRef.version) : ''
    );
    setFormCategory(prefill.category || prefill.planogramRef?.category || '');
    setFormAttachment('');
    setFormError(null);
    setIsComposerOpen(true);
    onConsumePrefill?.();
  }, [prefill?.nonce]);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 4500);
    return () => window.clearTimeout(t);
  }, [toast]);

  const counts = useMemo(() => {
    return {
      All: requests.length,
      Pending: requests.filter((r) => r.status === 'Pending').length,
      Approved: requests.filter((r) => r.status === 'Approved').length,
      Rejected: requests.filter((r) => r.status === 'Rejected').length,
      Completed: requests.filter((r) => r.status === 'Completed').length,
      Cancelled: requests.filter((r) => r.status === 'Cancelled').length
    };
  }, [requests]);

  const unsyncedDrafts = useMemo(
    () => requests.filter((r) => r.syncState === 'pending_sync' || r.syncState === 'sync_failed'),
    [requests]
  );

  const executiveOptions = useMemo(() => {
    if (!canApprove) return [];
    const seen = new Map<string, string>();
    for (const r of requests) {
      const key = (r.createdByRepId || r.createdByName || '').trim();
      if (key && !seen.has(key)) {
        seen.set(key, `${r.createdByName || key}${r.createdByRepId ? ` (${r.createdByRepId})` : ''}`);
      }
    }
    return Array.from(seen.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [canApprove, requests]);

  const filteredRequests = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return requests.filter((req) => {
      if (statusFilter !== 'All' && req.status !== statusFilter) return false;
      if (canApprove && executiveFilter !== 'ALL') {
        const key = (req.createdByRepId || req.createdByName || '').trim();
        if (key !== executiveFilter) return false;
      }
      if (!q) return true;
      return (
        req.referenceCode.toLowerCase().includes(q) ||
        req.outletName.toLowerCase().includes(q) ||
        (req.outletSapCode || '').toLowerCase().includes(q) ||
        req.type.toLowerCase().includes(q) ||
        req.description.toLowerCase().includes(q) ||
        req.createdByName.toLowerCase().includes(q)
      );
    });
  }, [requests, statusFilter, executiveFilter, canApprove, searchQuery]);

  const outletOptions = useMemo(() => {
    const q = outletSearch.trim().toLowerCase();
    const base =
      formType === 'Outlet Information Correction'
        ? assignedOutlets.filter((o) => Boolean((o.code || '').trim()))
        : assignedOutlets;
    if (!q) return base.slice(0, 30);
    return base
      .filter(
        (o) =>
          o.name.toLowerCase().includes(q) ||
          (o.branch || '').toLowerCase().includes(q) ||
          (o.code || '').toLowerCase().includes(q) ||
          (o.account || '').toLowerCase().includes(q)
      )
      .slice(0, 30);
  }, [assignedOutlets, outletSearch, formType]);

  const handleOpenNew = () => {
    setFormType('Manager Visit');
    setOutletSearch('');
    setSelectedOutletId('');
    setSelectedOutletSap('');
    setSelectedOutletName('');
    setFormPriority('Normal');
    setFormDescription('');
    setFormAttachment('');
    setFormPlanogramId('');
    setFormPlanogramVersion('');
    setFormCategory('');
    setFormError(null);
    setIsComposerOpen(true);
  };

  const handleAttachmentChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setFormError(null);
    try {
      const dataUrl = await compressAttachmentImage(file);
      setFormAttachment(dataUrl);
    } catch (err: any) {
      setFormError(err?.message || 'Unable to attach selected image file.');
    }
  };

  const isOutletOptional = formType === 'Technical Support';
  const requiresSapCode = formType === 'Outlet Information Correction';

  const canSubmitForm = useMemo(() => {
    if (isSubmitting) return false;
    if (!formDescription.trim()) return false;
    if (requiresSapCode && !selectedOutletSap.trim()) return false;
    if (!isOutletOptional && !(selectedOutletName.trim() || outletSearch.trim())) return false;
    return true;
  }, [
    isSubmitting,
    formDescription,
    requiresSapCode,
    selectedOutletSap,
    isOutletOptional,
    selectedOutletName,
    outletSearch
  ]);

  const handleSubmitNewRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    const targetOutletName = selectedOutletName.trim() || outletSearch.trim();
    if (!formDescription.trim()) {
      setFormError('Please provide a clear description for your request.');
      return;
    }
    if (requiresSapCode && !selectedOutletSap.trim()) {
      setFormError(
        'Please select an assigned outlet with an existing SAP code for Outlet Information Correction.'
      );
      return;
    }
    if (!isOutletOptional && !targetOutletName) {
      setFormError('Please select or enter a target outlet.');
      return;
    }

    const parsedVersion =
      formPlanogramVersion.trim() && Number.isFinite(Number(formPlanogramVersion))
        ? Number(formPlanogramVersion)
        : undefined;

    const planogramRef =
      formType === 'Planogram Change' && (formPlanogramId.trim() || parsedVersion !== undefined)
        ? {
            ...(formPlanogramId.trim() ? { planogramId: formPlanogramId.trim() } : {}),
            ...(parsedVersion !== undefined ? { version: parsedVersion } : {}),
            ...(formCategory.trim() ? { category: formCategory.trim() } : {})
          }
        : undefined;

    const diagnostics =
      formType === 'Technical Support' ? collectLightweightDiagnostics() : undefined;

    setIsSubmitting(true);
    try {
      const result = await createFieldRequest(userScope, {
        type: formType,
        outletId: selectedOutletId || undefined,
        outletSapCode: selectedOutletSap.trim() || undefined,
        outletName: targetOutletName || (isOutletOptional ? 'Application / General' : ''),
        category: formCategory.trim() || undefined,
        priority: formPriority,
        description: formDescription.trim(),
        attachmentDataUrl: formAttachment || undefined,
        planogramRef,
        diagnostics
      });

      if (!result.request) {
        setFormError(result.error || 'Failed to submit request.');
        return;
      }

      onRequestCreated(result.request);
      setIsComposerOpen(false);
      setSelectedRequest(result.request);

      if (result.synced) {
        setToast({
          text: `${result.request.referenceCode} synced to Google Sheets`,
          tone: 'info'
        });
      } else {
        setToast({
          text: `${result.request.referenceCode} saved offline — pending sync (${result.error || 'retry when online'})`,
          tone: 'warn'
        });
      }
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleStatusTransition = async (
    nextStatus: Exclude<FieldRequestStatus, 'Pending'>,
    remarksText: string
  ) => {
    if (!selectedRequest) return;
    if (selectedRequest.syncState && selectedRequest.syncState !== 'synced') {
      setToast({
        text: 'Sync this draft to Google Sheets before changing its status.',
        tone: 'warn'
      });
      return;
    }

    setIsUpdatingStatus(true);
    try {
      const result = await updateFieldRequestStatus(userScope, {
        id: selectedRequest.id,
        status: nextStatus,
        managerRemarks: remarksText.trim(),
        expectedStatus: selectedRequest.status,
        expectedUpdatedAt: selectedRequest.updatedAt
      });

      if (result.conflict) {
        if (result.request) {
          onRequestUpdated(result.request);
          setSelectedRequest(result.request);
        }
        setToast({
          text:
            result.error ||
            'Request was already updated by another supervisor. Latest state loaded.',
          tone: 'warn'
        });
        return;
      }

      if (!result.synced || !result.request) {
        setToast({
          text: result.error || 'Unable to update request status.',
          tone: 'error'
        });
        return;
      }

      onRequestUpdated(result.request);
      setSelectedRequest(result.request);
      setManagerRemarks('');
      setCancelReason('');
      setToast({
        text: `${result.request.referenceCode} updated to ${nextStatus} in Google Sheets`,
        tone: 'info'
      });
    } finally {
      setIsUpdatingStatus(false);
    }
  };

  const handleRetrySingleDraft = async (draft: FieldRequest) => {
    const cid = draft.clientRequestId || draft.id;
    setIsRetryingDraft(true);
    try {
      const res = await retryQueuedFieldRequest(userScope, cid);
      if (res.synced && res.request) {
        onRequestDiscarded?.(cid);
        onRequestCreated(res.request);
        setSelectedRequest(res.request);
        setToast({
          text: `${res.request.referenceCode} synchronized to Google Sheets`,
          tone: 'info'
        });
      } else if (res.request) {
        onRequestUpdated(res.request);
        setSelectedRequest(res.request);
        setToast({
          text: res.error || 'Sync retry failed — draft remains queued locally.',
          tone: 'warn'
        });
      }
    } finally {
      setIsRetryingDraft(false);
    }
  };

  const handleDiscardDraft = (draft: FieldRequest) => {
    const cid = draft.clientRequestId || draft.id;
    if (discardQueuedFieldRequest(userScope, cid)) {
      onRequestDiscarded?.(cid);
      setSelectedRequest(null);
      setToast({ text: 'Unsynced local draft discarded.', tone: 'info' });
    }
  };

  const handleTriggerFlush = async () => {
    if (!onFlushQueue) return;
    setIsFlushingQueue(true);
    try {
      await onFlushQueue();
    } finally {
      setIsFlushingQueue(false);
    }
  };

  const isSelectedDraft =
    selectedRequest !== null &&
    (selectedRequest.syncState === 'pending_sync' || selectedRequest.syncState === 'sync_failed');

  const isSelectedTerminal =
    selectedRequest !== null &&
    (selectedRequest.status === 'Rejected' ||
      selectedRequest.status === 'Completed' ||
      selectedRequest.status === 'Cancelled');

  const normalizeRepId = (raw?: string) =>
    String(raw || '')
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9]/g, '');

  const isSelectedOwner =
    selectedRequest !== null &&
    ((normalizeRepId(selectedRequest.createdByRepId) !== '' &&
      normalizeRepId(executive.repId) !== '' &&
      normalizeRepId(selectedRequest.createdByRepId) === normalizeRepId(executive.repId)) ||
      selectedRequest.createdByName.trim().toLowerCase() === executive.name.trim().toLowerCase());

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <MoreSubViewHeader
        eyebrow="FIELD OPERATIONS / INBOX"
        title="REQUESTS"
        subtitle="Operational escalations & supervisor approvals"
        onBack={() => (selectedRequest ? setSelectedRequest(null) : onBack())}
        rightSlot={
          !selectedRequest ? (
            <>
              <button
                type="button"
                onClick={onRefresh}
                aria-label="Sync Requests"
                className="min-h-[44px] min-w-[44px] rounded-[14px] cockpit-surface-elevated flex items-center justify-center text-[var(--text-secondary)] hover:text-[#00C8FF] transition-colors cursor-pointer"
              >
                <RefreshCw size={17} className={isLoading ? 'animate-spin' : ''} />
              </button>
              <button
                type="button"
                onClick={handleOpenNew}
                className="min-h-[44px] px-3.5 rounded-[14px] btn-electric-blue font-heading text-sm font-bold uppercase tracking-wider flex items-center gap-1.5 cursor-pointer active:scale-95"
              >
                <FilePlus2 size={16} />
                <span>New Request</span>
              </button>
            </>
          ) : null
        }
      />

      {toast && (
        <div className="px-4 md:px-6 pt-2.5 max-w-6xl w-full mx-auto">
          <div
            className={`rounded-[12px] border px-3.5 py-2 text-xs font-semibold flex items-center justify-between gap-2 ${
              toast.tone === 'error'
                ? 'bg-[#EF4444]/15 border-[#EF4444]/45 text-rose-700 dark:text-[#EF4444]'
                : toast.tone === 'warn'
                ? 'bg-[#FFB800]/15 border-[#FFB800]/45 text-amber-800 dark:text-[#FFB800]'
                : 'bg-[#0066FF]/15 border-[#008DFF]/45 text-[#0066FF] dark:text-[#00C8FF]'
            }`}
          >
            <span>{toast.text}</span>
            <button type="button" onClick={() => setToast(null)} className="cursor-pointer">
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* DETAIL VIEW */}
      {selectedRequest ? (
        <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4 pb-28 md:pb-8">
          <div className="max-w-4xl mx-auto space-y-4">
            {/* Unsynced Draft Banner */}
            {isSelectedDraft && (
              <div className="rounded-[16px] border border-[#FFB800]/45 bg-[#FFB800]/10 p-4 flex flex-wrap items-center justify-between gap-3">
                <div className="space-y-0.5 min-w-0">
                  <p className="text-xs font-bold uppercase tracking-wider text-amber-800 dark:text-[#FFB800] flex items-center gap-1.5">
                    <CloudOff size={14} />
                    <span>
                      {selectedRequest.syncState === 'sync_failed'
                        ? 'Sync Failed — Stored Locally'
                        : 'Pending Offline Sync'}
                    </span>
                  </p>
                  <p className="text-xs text-[var(--text-secondary)]">
                    {selectedRequest.syncError ||
                      'This draft has not been confirmed in Google Sheets yet.'}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={isRetryingDraft}
                    onClick={() => handleRetrySingleDraft(selectedRequest)}
                    className="min-h-[38px] px-3 rounded-[10px] bg-[#0066FF] hover:bg-[#008DFF] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw size={13} className={isRetryingDraft ? 'animate-spin' : ''} />
                    <span>{isRetryingDraft ? 'Retrying...' : 'Retry Sync'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={isRetryingDraft}
                    onClick={() => handleDiscardDraft(selectedRequest)}
                    className="min-h-[38px] px-3 rounded-[10px] bg-[#EF4444]/15 border border-[#EF4444]/35 text-rose-700 dark:text-[#EF4444] text-xs font-bold flex items-center gap-1 cursor-pointer disabled:opacity-50"
                  >
                    <Trash2 size={13} />
                    <span>Discard</span>
                  </button>
                </div>
              </div>
            )}

            <div className="cockpit-panel rounded-[16px] p-4 md:p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-bold text-[#0066FF] dark:text-[#00C8FF] ov-tabular">
                      {selectedRequest.referenceCode}
                    </span>
                    <span
                      className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-semibold ${
                        statusStyle(selectedRequest.status).badge
                      }`}
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          statusStyle(selectedRequest.status).dot
                        }`}
                      />
                      {selectedRequest.status}
                    </span>
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[11px] font-semibold ${priorityStyle(
                        selectedRequest.priority
                      )}`}
                    >
                      {selectedRequest.priority} Priority
                    </span>
                  </div>
                  <h2 className="font-heading text-2xl font-bold uppercase tracking-wide text-[var(--text-primary)]">
                    {selectedRequest.type}
                  </h2>
                  <p className="text-xs text-[var(--text-secondary)] flex items-center gap-1.5">
                    <Store size={13} className="text-[#00C8FF]" />
                    <span className="font-semibold text-[var(--text-primary)]">
                      {selectedRequest.outletName}
                    </span>
                    {selectedRequest.outletSapCode && (
                      <span className="font-mono text-[11px] text-[var(--text-muted)] ov-tabular">
                        · SAP {selectedRequest.outletSapCode}
                      </span>
                    )}
                  </p>
                </div>

                <div className="text-right text-[11px] text-[var(--text-muted)] ov-tabular">
                  <p>
                    Submitted by {selectedRequest.createdByName}
                    {selectedRequest.createdByRepId ? ` (${selectedRequest.createdByRepId})` : ''}
                  </p>
                  <p>{formatShortDateTime(selectedRequest.createdAt)}</p>
                  {selectedRequest.resolvedAt && (
                    <p className="text-emerald-600 dark:text-[#22C55E]">
                      Resolved {formatShortDateTime(selectedRequest.resolvedAt)}
                    </p>
                  )}
                </div>
              </div>

              {(selectedRequest.planogramRef?.planogramId ||
                selectedRequest.planogramRef?.version !== undefined) && (
                <div className="cockpit-surface-elevated rounded-[12px] px-3 py-2 text-xs text-[var(--text-secondary)] flex flex-wrap items-center gap-3">
                  <span className="font-semibold text-[#22C55E]">Linked Planogram:</span>
                  {selectedRequest.planogramRef.planogramId && (
                    <span className="font-mono">{selectedRequest.planogramRef.planogramId}</span>
                  )}
                  {selectedRequest.planogramRef.category && (
                    <span>Category: {selectedRequest.planogramRef.category}</span>
                  )}
                  {selectedRequest.planogramRef.version !== undefined && (
                    <span className="ov-tabular">v{selectedRequest.planogramRef.version}</span>
                  )}
                </div>
              )}

              {selectedRequest.diagnostics && (
                <div className="cockpit-surface-elevated rounded-[12px] px-3 py-2 text-[11px] text-[var(--text-muted)] flex flex-wrap items-center gap-x-4 gap-y-1">
                  <span className="font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                    App Diagnostics:
                  </span>
                  {selectedRequest.diagnostics.appVersion && (
                    <span className="font-mono">{selectedRequest.diagnostics.appVersion}</span>
                  )}
                  {selectedRequest.diagnostics.route && (
                    <span className="font-mono">{selectedRequest.diagnostics.route}</span>
                  )}
                  {typeof selectedRequest.diagnostics.online === 'boolean' && (
                    <span>
                      Network: {selectedRequest.diagnostics.online ? 'Online' : 'Offline'}
                    </span>
                  )}
                </div>
              )}

              <div className="cockpit-surface-elevated rounded-[14px] p-3.5 space-y-1.5">
                <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  Request Details
                </p>
                <p className="text-sm text-[var(--text-primary)] leading-relaxed whitespace-pre-wrap">
                  {selectedRequest.description}
                </p>
              </div>

              {(selectedRequest.attachmentProxyUrl || selectedRequest.attachmentDataUrl) && (
                <div className="space-y-1.5">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                    Attached Evidence
                  </p>
                  <RequestAttachmentPreview
                    proxyUrl={selectedRequest.attachmentProxyUrl}
                    localDataUrl={selectedRequest.attachmentDataUrl}
                    alt={`Evidence for ${selectedRequest.referenceCode}`}
                  />
                </div>
              )}

              {selectedRequest.managerRemarks && (
                <div className="rounded-[14px] bg-[#0066FF]/10 border border-[#008DFF]/35 p-3.5 space-y-1">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-[#0066FF] dark:text-[#00C8FF]">
                    Supervisor Remarks
                    {selectedRequest.reviewedBy ? ` · ${selectedRequest.reviewedBy}` : ''}
                  </p>
                  <p className="text-sm text-[var(--text-primary)] whitespace-pre-wrap">
                    {selectedRequest.managerRemarks}
                  </p>
                </div>
              )}
            </div>

            {/* STATE-MACHINE-GATED SUPERVISOR DECISION CONTROLS */}
            {canApprove && !isSelectedDraft && (
              <div className="cockpit-panel rounded-[16px] p-4 md:p-5 space-y-3 border-[#008DFF]/40">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ShieldCheck size={16} className="text-[#00C8FF]" />
                    <h3 className="font-heading text-base font-bold uppercase tracking-wider text-[var(--text-primary)]">
                      Supervisor Decision Controls
                    </h3>
                  </div>
                  <span className="text-[10px] font-mono uppercase text-[var(--text-muted)]">
                    Current: {selectedRequest.status}
                  </span>
                </div>

                {isSelectedTerminal ? (
                  <p className="text-xs text-[var(--text-secondary)]">
                    This request is finalized ({selectedRequest.status}) and no further status
                    transitions are permitted.
                  </p>
                ) : (
                  <>
                    <textarea
                      value={managerRemarks}
                      onChange={(e) => setManagerRemarks(e.target.value)}
                      rows={2}
                      placeholder="Optional manager remarks, resolution notes, or execution instructions..."
                      className="w-full rounded-[12px] cockpit-surface-elevated px-3 py-2.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[#008DFF]"
                    />
                    <div className="flex flex-wrap gap-2">
                      {selectedRequest.status === 'Pending' && (
                        <button
                          type="button"
                          disabled={isUpdatingStatus}
                          onClick={() => handleStatusTransition('Approved', managerRemarks)}
                          className="flex-1 min-w-[110px] min-h-[44px] rounded-[12px] bg-[#0066FF] hover:bg-[#008DFF] text-white font-heading text-sm font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                        >
                          <CheckCircle2 size={15} />
                          <span>Approve</span>
                        </button>
                      )}
                      {(selectedRequest.status === 'Pending' ||
                        selectedRequest.status === 'Approved') && (
                        <>
                          <button
                            type="button"
                            disabled={isUpdatingStatus}
                            onClick={() => handleStatusTransition('Completed', managerRemarks)}
                            className="flex-1 min-w-[110px] min-h-[44px] rounded-[12px] bg-[#22C55E]/15 hover:bg-[#22C55E]/25 border border-[#22C55E]/40 text-emerald-700 dark:text-[#22C55E] font-heading text-sm font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <CheckCircle2 size={15} />
                            <span>Complete</span>
                          </button>
                          <button
                            type="button"
                            disabled={isUpdatingStatus}
                            onClick={() => handleStatusTransition('Rejected', managerRemarks)}
                            className="flex-1 min-w-[110px] min-h-[44px] rounded-[12px] bg-[#EF4444]/15 hover:bg-[#EF4444]/25 border border-[#EF4444]/40 text-rose-600 dark:text-[#EF4444] font-heading text-sm font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <XCircle size={15} />
                            <span>Reject</span>
                          </button>
                          <button
                            type="button"
                            disabled={isUpdatingStatus}
                            onClick={() => handleStatusTransition('Cancelled', managerRemarks)}
                            className="min-w-[110px] min-h-[44px] px-3 rounded-[12px] cockpit-surface-elevated border border-slate-400/40 text-[var(--text-secondary)] font-heading text-sm font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                          >
                            <Ban size={14} />
                            <span>Cancel</span>
                          </button>
                        </>
                      )}
                    </div>
                  </>
                )}
              </div>
            )}

            {/* EXECUTIVE SELF-CANCELLATION (OWN PENDING SYNCED REQUESTS ONLY) */}
            {!canApprove &&
              !isSelectedDraft &&
              isSelectedOwner &&
              selectedRequest.status === 'Pending' && (
                <div className="cockpit-panel rounded-[16px] p-4 md:p-5 space-y-3 border-slate-400/35">
                  <div className="flex items-center gap-2">
                    <Ban size={15} className="text-[var(--text-secondary)]" />
                    <h3 className="font-heading text-base font-bold uppercase tracking-wider text-[var(--text-primary)]">
                      Cancel Pending Request
                    </h3>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <input
                      type="text"
                      value={cancelReason}
                      onChange={(e) => setCancelReason(e.target.value)}
                      placeholder="Optional reason for cancelling this request..."
                      className="flex-1 min-h-[44px] rounded-[12px] cockpit-surface-elevated px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[#008DFF]"
                    />
                    <button
                      type="button"
                      disabled={isUpdatingStatus}
                      onClick={() => handleStatusTransition('Cancelled', cancelReason)}
                      className="min-h-[44px] px-4 rounded-[12px] bg-[#EF4444]/15 hover:bg-[#EF4444]/25 border border-[#EF4444]/40 text-rose-600 dark:text-[#EF4444] font-heading text-sm font-bold uppercase tracking-wider flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      <Ban size={14} />
                      <span>{isUpdatingStatus ? 'Cancelling...' : 'Cancel Request'}</span>
                    </button>
                  </div>
                </div>
              )}

            {/* CHRONOLOGICAL STATUS TIMELINE */}
            <div className="cockpit-panel rounded-[16px] p-4 md:p-5 space-y-3">
              <h3 className="font-heading text-base font-bold uppercase tracking-wider text-[var(--text-primary)]">
                Status History
              </h3>
              <div className="space-y-3">
                {(selectedRequest.statusHistory || []).map((entry, idx) => (
                  <div
                    key={entry.historyId || `${entry.timestamp}-${idx}`}
                    className="flex items-start gap-3 text-xs"
                  >
                    <div
                      className={`mt-1 w-2.5 h-2.5 rounded-full shrink-0 ${
                        statusStyle(entry.status).dot
                      }`}
                    />
                    <div className="flex-1 min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-1">
                        <span className="font-semibold text-[var(--text-primary)]">
                          {entry.fromStatus ? `${entry.fromStatus} → ${entry.status}` : entry.status}
                          {' · '}
                          {entry.actor}
                          {entry.actorRole ? (
                            <span className="font-normal text-[var(--text-muted)]">
                              {' '}
                              ({entry.actorRole})
                            </span>
                          ) : null}
                        </span>
                        <span className="text-[11px] text-[var(--text-muted)] ov-tabular">
                          {formatShortDateTime(entry.timestamp)}
                        </span>
                      </div>
                      {entry.note && (
                        <p className="text-[var(--text-secondary)] mt-0.5 whitespace-pre-wrap">
                          {entry.note}
                        </p>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* LIST VIEW */
        <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4 pb-28 md:pb-8">
          <div className="max-w-6xl mx-auto space-y-4">
            {/* Offline Queue / Sync Error Banner */}
            {(unsyncedDrafts.length > 0 || syncError) && (
              <div className="rounded-[14px] border border-[#FFB800]/45 bg-[#FFB800]/10 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2.5 min-w-0">
                  <CloudOff size={16} className="text-amber-700 dark:text-[#FFB800] shrink-0 mt-0.5" />
                  <div className="text-xs">
                    {unsyncedDrafts.length > 0 ? (
                      <p className="font-semibold text-amber-900 dark:text-[#FFB800]">
                        {unsyncedDrafts.length} request{unsyncedDrafts.length === 1 ? '' : 's'}{' '}
                        waiting to sync to Google Sheets
                      </p>
                    ) : null}
                    {syncError && (
                      <p className="text-[var(--text-secondary)]">{syncError}</p>
                    )}
                  </div>
                </div>
                {unsyncedDrafts.length > 0 && onFlushQueue && (
                  <button
                    type="button"
                    disabled={isFlushingQueue}
                    onClick={handleTriggerFlush}
                    className="min-h-[36px] px-3 rounded-[10px] bg-[#0066FF] hover:bg-[#008DFF] text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    <RefreshCw size={13} className={isFlushingQueue ? 'animate-spin' : ''} />
                    <span>{isFlushingQueue ? 'Syncing...' : 'Sync Now'}</span>
                  </button>
                )}
              </div>
            )}

            {/* Summary Strip */}
            <div className="grid grid-cols-4 gap-2.5">
              {[
                { label: 'Total', value: counts.All, tone: 'text-[var(--text-primary)]' },
                { label: 'Pending', value: counts.Pending, tone: 'text-amber-600 dark:text-[#FFB800]' },
                { label: 'Approved', value: counts.Approved, tone: 'text-[#008DFF] dark:text-[#00C8FF]' },
                { label: 'Done', value: counts.Completed, tone: 'text-emerald-600 dark:text-[#22C55E]' }
              ].map((stat) => (
                <div
                  key={stat.label}
                  className="cockpit-panel rounded-[14px] px-3 py-2.5 text-center"
                >
                  <p className={`font-heading text-2xl font-extrabold ov-tabular ${stat.tone}`}>
                    {stat.value}
                  </p>
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    {stat.label}
                  </p>
                </div>
              ))}
            </div>

            {/* Search, Supervisor Executive Filter & Status Tabs */}
            <div className="space-y-2.5">
              <div className="flex flex-col sm:flex-row gap-2">
                <div className="relative flex-1">
                  <Search
                    size={15}
                    className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
                  />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search by ref #, outlet, SAP code, executive, or keyword..."
                    className="w-full min-h-[44px] pl-10 pr-4 rounded-[14px] cockpit-surface-elevated text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[#008DFF]"
                  />
                </div>

                {canApprove && executiveOptions.length > 0 && (
                  <div className="relative sm:w-60">
                    <Filter
                      size={14}
                      className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none"
                    />
                    <select
                      aria-label="Filter by Executive"
                      value={executiveFilter}
                      onChange={(e) => setExecutiveFilter(e.target.value)}
                      className="w-full min-h-[44px] pl-8 pr-3 rounded-[14px] cockpit-surface-elevated text-xs font-semibold text-[var(--text-primary)] focus:outline-none focus:border-[#008DFF]"
                    >
                      <option value="ALL">All Executives</option>
                      {executiveOptions.map(([key, label]) => (
                        <option key={key} value={key}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>

              <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-0.5">
                {STATUS_TABS.map((tab) => {
                  const active = statusFilter === tab;
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setStatusFilter(tab)}
                      className={`min-h-[38px] px-3 rounded-[12px] text-xs font-semibold whitespace-nowrap transition-all cursor-pointer flex items-center gap-1.5 ${
                        active
                          ? 'bg-[#0066FF] text-white shadow-[0_6px_18px_-4px_rgba(0,102,255,0.5)]'
                          : 'cockpit-surface-elevated text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                      }`}
                    >
                      <span>{tab}</span>
                      <span className="text-[10px] opacity-80 ov-tabular">({counts[tab]})</span>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Chronological Cards */}
            {filteredRequests.length === 0 ? (
              <div className="cockpit-panel rounded-[16px] p-8 text-center space-y-3">
                <div className="w-12 h-12 rounded-[14px] cockpit-surface-elevated mx-auto flex items-center justify-center text-[#00C8FF]">
                  <Clock size={22} />
                </div>
                <div>
                  <p className="font-heading text-lg font-bold uppercase text-[var(--text-primary)]">
                    No {statusFilter === 'All' ? '' : statusFilter} Requests Found
                  </p>
                  <p className="text-xs text-[var(--text-secondary)] mt-1 max-w-sm mx-auto">
                    Submit operational requests for manager visits, planogram changes, PJP updates,
                    POSM replenishment, outlet corrections, or technical support.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleOpenNew}
                  className="min-h-[44px] px-4 rounded-[14px] btn-electric-blue font-heading text-sm font-bold uppercase tracking-wider inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <FilePlus2 size={16} />
                  <span>Submit First Request</span>
                </button>
              </div>
            ) : (
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                {filteredRequests.map((req) => {
                  const st = statusStyle(req.status);
                  const isUnsynced =
                    req.syncState === 'pending_sync' || req.syncState === 'sync_failed';
                  return (
                    <button
                      key={req.id}
                      type="button"
                      onClick={() => setSelectedRequest(req)}
                      className="cockpit-panel rounded-[16px] p-4 text-left hover:border-[#008DFF] transition-all cursor-pointer active:scale-[0.99] space-y-2.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                          <span className="font-mono text-[11px] font-bold text-[#0066FF] dark:text-[#00C8FF] ov-tabular">
                            {req.referenceCode}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold ${priorityStyle(
                              req.priority
                            )}`}
                          >
                            {req.priority}
                          </span>
                          {isUnsynced && (
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-semibold ${
                                req.syncState === 'sync_failed'
                                  ? 'bg-[#EF4444]/15 border-[#EF4444]/40 text-rose-700 dark:text-[#EF4444]'
                                  : 'bg-[#FFB800]/15 border-[#FFB800]/40 text-amber-800 dark:text-[#FFB800]'
                              }`}
                            >
                              <CloudOff size={10} />
                              <span>
                                {req.syncState === 'sync_failed' ? 'Sync Failed' : 'Pending Sync'}
                              </span>
                            </span>
                          )}
                        </div>
                        <span
                          className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full border text-[10px] font-semibold shrink-0 ${st.badge}`}
                        >
                          <span className={`w-1.5 h-1.5 rounded-full ${st.dot}`} />
                          {st.text}
                        </span>
                      </div>

                      <div>
                        <p className="font-heading text-lg font-bold uppercase tracking-wide text-[var(--text-primary)] leading-tight">
                          {req.type}
                        </p>
                        <p className="text-xs font-medium text-[var(--text-secondary)] truncate mt-0.5">
                          {req.outletName}
                          {req.outletSapCode ? ` · SAP ${req.outletSapCode}` : ''}
                        </p>
                      </div>

                      <p className="text-xs text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                        {req.description}
                      </p>

                      {req.managerRemarks && (
                        <p className="text-[11px] text-[#0066FF] dark:text-[#00C8FF] truncate bg-[#0066FF]/10 rounded-[10px] px-2.5 py-1.5">
                          Remark: {req.managerRemarks}
                        </p>
                      )}

                      <div className="flex items-center justify-between text-[10px] text-[var(--text-muted)] pt-1 border-t border-[#D5E2F2]/70 dark:border-[#104878]/60 ov-tabular">
                        <span>{req.createdByName}</span>
                        <span className="flex items-center gap-2">
                          {(req.attachmentProxyUrl || req.attachmentDataUrl) && (
                            <Paperclip size={11} />
                          )}
                          {formatShortDateTime(req.createdAt)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* NEW REQUEST MODAL / SHEET */}
      {isComposerOpen && (
        <div className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-end md:items-center justify-center p-0 md:p-4">
          <form
            onSubmit={handleSubmitNewRequest}
            className="w-full md:max-w-xl max-h-[92dvh] flex flex-col cockpit-panel rounded-t-[20px] md:rounded-[20px] overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-[#D5E2F2] dark:border-[#104878] flex items-center justify-between">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-[0.16em] text-[#0066FF] dark:text-[#00C8FF]">
                  NEW FIELD REQUEST
                </p>
                <h2 className="font-heading text-xl font-bold uppercase text-[var(--text-primary)]">
                  Submit Operational Request
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setIsComposerOpen(false)}
                className="min-h-[44px] min-w-[44px] rounded-[12px] cockpit-surface-elevated flex items-center justify-center text-[var(--text-secondary)] cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {formError && (
                <div className="rounded-[12px] bg-[#EF4444]/15 border border-[#EF4444]/40 px-3.5 py-2.5 text-xs font-semibold text-rose-700 dark:text-[#EF4444] flex items-start gap-2">
                  <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                  <span>{formError}</span>
                </div>
              )}

              {/* Type */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                  Request Type
                </label>
                <select
                  value={formType}
                  onChange={(e) => {
                    setFormType(e.target.value as FieldRequestType);
                    setFormError(null);
                  }}
                  className="w-full min-h-[44px] rounded-[12px] cockpit-surface-elevated px-3 text-sm text-[var(--text-primary)] focus:outline-none focus:border-[#008DFF]"
                >
                  {REQUEST_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>

              {/* Searchable Outlet Selector */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)] flex items-center justify-between">
                  <span>
                    Target Outlet{isOutletOptional ? ' (Optional)' : ''}
                  </span>
                  {selectedOutletSap && (
                    <span className="font-mono text-[10px] text-[#0066FF] dark:text-[#00C8FF] ov-tabular">
                      SAP {selectedOutletSap}
                    </span>
                  )}
                </label>
                <input
                  type="text"
                  value={outletSearch}
                  onChange={(e) => {
                    setOutletSearch(e.target.value);
                    setSelectedOutletName(e.target.value);
                    setSelectedOutletId('');
                    setSelectedOutletSap('');
                  }}
                  placeholder={
                    isOutletOptional
                      ? 'Optional — leave blank for app-wide technical issue'
                      : requiresSapCode
                      ? 'Select assigned outlet with SAP code...'
                      : 'Search assigned outlet or SAP code...'
                  }
                  className="w-full min-h-[44px] rounded-[12px] cockpit-surface-elevated px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[#008DFF]"
                />
                {requiresSapCode && (
                  <p className="text-[11px] text-[var(--text-muted)]">
                    Select an outlet with an existing SAP code. Outlet master data is reviewed and
                    updated by your supervisor after approval.
                  </p>
                )}
                {outletOptions.length > 0 && (!selectedOutletId || outletSearch !== selectedOutletName) && (
                  <div className="max-h-36 overflow-y-auto rounded-[12px] cockpit-surface-elevated divide-y divide-[#D5E2F2]/60 dark:divide-[#104878]/60">
                    {outletOptions.map((o) => (
                      <button
                        key={o.id}
                        type="button"
                        onClick={() => {
                          setSelectedOutletId(o.id);
                          setSelectedOutletSap(o.code || '');
                          setSelectedOutletName(o.name);
                          setOutletSearch(o.name);
                          setFormError(null);
                        }}
                        className="w-full px-3 py-2 text-left text-xs hover:bg-[#0066FF]/10 flex items-center justify-between gap-2 cursor-pointer"
                      >
                        <span className="font-semibold text-[var(--text-primary)] truncate">
                          {o.name}
                        </span>
                        <span className="font-mono text-[10px] text-[var(--text-muted)] shrink-0 ov-tabular">
                          {o.code || o.branch}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              {/* Optional Planogram Metadata for Planogram Change */}
              {formType === 'Planogram Change' && (
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                      Planogram ID (Optional)
                    </label>
                    <input
                      type="text"
                      value={formPlanogramId}
                      onChange={(e) => setFormPlanogramId(e.target.value)}
                      placeholder="e.g. POG-CP-01"
                      className="w-full min-h-[40px] rounded-[10px] cockpit-surface-elevated px-2.5 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[#008DFF]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                      Version (Optional)
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={formPlanogramVersion}
                      onChange={(e) => setFormPlanogramVersion(e.target.value)}
                      placeholder="e.g. 2"
                      className="w-full min-h-[40px] rounded-[10px] cockpit-surface-elevated px-2.5 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[#008DFF]"
                    />
                  </div>
                  <div className="space-y-1">
                    <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                      Category (Optional)
                    </label>
                    <input
                      type="text"
                      value={formCategory}
                      onChange={(e) => setFormCategory(e.target.value)}
                      placeholder="e.g. Chillers"
                      className="w-full min-h-[40px] rounded-[10px] cockpit-surface-elevated px-2.5 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[#008DFF]"
                    />
                  </div>
                </div>
              )}

              {/* Priority */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                  Priority
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {PRIORITIES.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => setFormPriority(p)}
                      className={`min-h-[44px] rounded-[12px] text-xs font-bold border transition-all cursor-pointer ${
                        formPriority === p
                          ? 'bg-[#0066FF] border-[#00C8FF] text-white'
                          : 'cockpit-surface-elevated text-[var(--text-secondary)]'
                      }`}
                    >
                      {p}
                    </button>
                  ))}
                </div>
              </div>

              {/* Description */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                  Description
                </label>
                <textarea
                  required
                  rows={3}
                  value={formDescription}
                  onChange={(e) => setFormDescription(e.target.value)}
                  placeholder={
                    formType === 'Technical Support'
                      ? 'Describe the app issue, error message, or workflow problem...'
                      : 'Describe the field issue, planogram discrepancy, POSM needed, or PJP adjustment...'
                  }
                  className="w-full rounded-[12px] cockpit-surface-elevated p-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[#008DFF]"
                />
              </div>

              {/* Optional Attachment */}
              <div className="space-y-1.5">
                <label className="text-[11px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                  Image Attachment (Optional · JPEG, PNG, WebP, GIF · Max 5 MB)
                </label>
                <div className="flex items-center gap-3">
                  <label className="min-h-[44px] px-3.5 rounded-[12px] cockpit-surface-elevated text-xs font-semibold text-[#0066FF] dark:text-[#00C8FF] inline-flex items-center gap-2 cursor-pointer hover:border-[#008DFF]">
                    <ImageIcon size={15} />
                    <span>{formAttachment ? 'Replace Photo' : 'Attach Evidence Photo'}</span>
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp,image/gif"
                      onChange={handleAttachmentChange}
                      className="hidden"
                    />
                  </label>
                  {formAttachment && (
                    <button
                      type="button"
                      onClick={() => setFormAttachment('')}
                      className="text-xs text-rose-500 font-semibold cursor-pointer"
                    >
                      Remove
                    </button>
                  )}
                </div>
                {formAttachment && (
                  <img
                    src={formAttachment}
                    alt="Attachment preview"
                    className="h-28 rounded-[12px] object-cover border border-[#104878]"
                  />
                )}
              </div>

              {/* Auto-associated Metadata */}
              <div className="cockpit-surface-elevated rounded-[12px] px-3 py-2 text-[11px] text-[var(--text-muted)] flex items-center justify-between">
                <span>
                  Executive: <strong className="text-[var(--text-primary)]">{executive.name}</strong> ({executive.repId})
                </span>
                <span className="ov-tabular">
                  {formType === 'Technical Support' ? 'Diagnostics attached' : 'Auto-timestamped'}
                </span>
              </div>
            </div>

            <div className="px-5 py-3.5 border-t border-[#D5E2F2] dark:border-[#104878] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setIsComposerOpen(false)}
                className="min-h-[44px] px-4 rounded-[12px] cockpit-surface-elevated text-xs font-bold text-[var(--text-secondary)] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!canSubmitForm}
                className="min-h-[44px] px-5 rounded-[12px] btn-electric-blue font-heading text-sm font-bold uppercase tracking-wider flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                <Send size={14} />
                <span>{isSubmitting ? 'Syncing...' : 'Submit Request'}</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
};
