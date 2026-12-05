import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertTriangle,
  Download,
  ExternalLink,
  Filter,
  Images,
  Loader2,
  Minus,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  X
} from 'lucide-react';
import { CATEGORIES } from '../../constants';
import { CategoryAuditRecord, CategoryType, Outlet, UserProfile, isSupervisorRole } from '../../types';
import { getDohaDateKey } from '../../utils/dohaTime';
import { normalizeSapCode } from '../../services/planogramService';
import {
  HydratedCategoryAudit,
  formatKpiNumber,
  isConfirmedCategoryAudit
} from '../../services/auditPersistenceService';
import { GalleryPhotoItem, useAuditPersistence } from '../../context/AuditPersistenceContext';
import { sanitizeUrlQueryValue } from '../../routing/routeConfig';
import { apiFetch } from '../../utils/authSession';
import {
  MoreSubViewHeader,
  ResilientDriveImage,
  formatDateOnly,
  formatShortDateTime
} from './MoreSharedUI';

export interface GalleryPhotoRecord {
  id: string;
  visitId: string;
  auditId?: string;
  outletId: string;
  sapCode?: string;
  outletName: string;
  branch: string;
  account: string;
  category: CategoryType | string;
  auditType: 'Shelf AI Audit' | 'Visit Evidence';
  capturedBy: string;
  capturedAt: string;
  dateGroupKey: string;
  originalUrl: string;
  analyzedUrl?: string;
  sosPct: number | null;
  planogramPct: number | null;
  oosCount: number | null;
}

interface GalleryModuleProps {
  executive: UserProfile;
  assignedOutlets: Outlet[];
  audits: Record<string, CategoryAuditRecord>;
  initialOutletFilter?: string;
  executivesList?: Array<{ repId: string; name: string }>;
  onOpenVisit?: (visitId: string) => void;
  onBack: () => void;
}

const SERVER_PAGE_SIZE = 48;
const CLIENT_PAGE_SIZE = 24;

function toDateKeySafe(ts?: string): string {
  if (!ts) return getDohaDateKey();
  const trimmed = ts.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = Date.parse(trimmed);
  if (!Number.isNaN(parsed)) return getDohaDateKey(new Date(parsed));
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  return getDohaDateKey();
}

function getAuditPlanogramPct(rec?: CategoryAuditRecord | HydratedCategoryAudit): number | null {
  if (!rec?.planogramCompliance) return null;
  if (
    !rec.planogramCompliance.hasPlanogram ||
    String(rec.planogramCompliance.overallStatus || '').toUpperCase() === 'NO_PLANOGRAM'
  ) {
    return null;
  }
  return Number.isFinite(rec.planogramCompliance.overallScore)
    ? rec.planogramCompliance.overallScore
    : null;
}

function getAuditOosVal(rec?: CategoryAuditRecord | HydratedCategoryAudit): number | null {
  if (!rec) return null;
  const hydrated = rec as Partial<HydratedCategoryAudit>;
  if (
    hydrated.oosSkuCount !== undefined &&
    hydrated.oosSkuCount !== null &&
    Number.isFinite(hydrated.oosSkuCount)
  ) {
    return hydrated.oosSkuCount;
  }
  if (
    rec.planogramCompliance?.hasPlanogram &&
    String(rec.planogramCompliance.overallStatus || '').toUpperCase() !== 'NO_PLANOGRAM'
  ) {
    return Array.isArray(rec.planogramCompliance.missingOwnBrands)
      ? rec.planogramCompliance.missingOwnBrands.length
      : 0;
  }
  return null;
}

export function buildHistoricalGalleryItems(params: {
  galleryItems: GalleryPhotoItem[];
  historicalAudits: HydratedCategoryAudit[];
  confirmedTodayAudits: Record<string, CategoryAuditRecord>;
  assignedOutlets: Outlet[];
  defaultRepName: string;
}): GalleryPhotoRecord[] {
  const {
    galleryItems,
    historicalAudits,
    confirmedTodayAudits,
    assignedOutlets,
    defaultRepName
  } = params;

  const outletById = new Map<string, Outlet>();
  const outletBySap = new Map<string, Outlet>();
  const outletByName = new Map<string, Outlet>();
  assignedOutlets.forEach((o) => {
    outletById.set(o.id, o);
    const sap = normalizeSapCode(o.code);
    if (sap) outletBySap.set(sap, o);
    if (o.name) outletByName.set(o.name.trim().toLowerCase(), o);
  });

  // Index confirmed Sheets V2 audits to enrich gallery items with verified SOS / PG / OOS metrics
  const auditByAuditId = new Map<string, HydratedCategoryAudit>();
  const auditByVisitCat = new Map<string, HydratedCategoryAudit>();
  for (const a of historicalAudits) {
    if (a.source !== 'sheets_v2' || a.syncStatus !== 'synced') continue;
    if (a.auditId) auditByAuditId.set(a.auditId, a);
    if (a.visitId && a.category) {
      auditByVisitCat.set(`${a.visitId}|${a.category.toLowerCase()}`, a);
    }
  }

  // Pair original + annotated records returned by /api/gallery by (audit_id) or (visit_id|category|sap|date)
  const grouped = new Map<string, GalleryPhotoRecord>();

  for (const item of galleryItems) {
    const resolvedUrl = item.proxy_url || item.drive_url || '';
    if (!resolvedUrl) continue;

    const sap = normalizeSapCode(item.sap_code);
    const matchedOutlet =
      (sap ? outletBySap.get(sap) : undefined) ||
      (item.outlet_name ? outletByName.get(item.outlet_name.trim().toLowerCase()) : undefined);

    const cat = String(item.category || '').trim() || 'Shelf Audit';
    const dateKey = toDateKeySafe(item.date || item.timestamp);
    const isAnnotated =
      String(item.photo_type || '').toLowerCase().includes('annotated') ||
      String(item.photo_type || '').toLowerCase().includes('analyzed');
    const isCategoryAudit = String(item.source_table || '').toLowerCase() === 'category_audits';

    const pairKey = item.audit_id
      ? `audit:${item.audit_id}`
      : item.visit_id && isCategoryAudit
      ? `visit:${item.visit_id}|${cat.toLowerCase()}`
      : `item:${item.id || `${item.visit_id}_${item.drive_id}_${item.photo_type}`}`;

    const matchedAudit =
      (item.audit_id ? auditByAuditId.get(item.audit_id) : undefined) ||
      (item.visit_id ? auditByVisitCat.get(`${item.visit_id}|${cat.toLowerCase()}`) : undefined);

    const existing = grouped.get(pairKey);
    if (existing) {
      if (isAnnotated) {
        existing.analyzedUrl = resolvedUrl;
        existing.auditType = 'Shelf AI Audit';
      } else if (!existing.originalUrl || existing.originalUrl === existing.analyzedUrl) {
        existing.originalUrl = resolvedUrl;
      }
      if (!existing.originalUrl) existing.originalUrl = resolvedUrl;
      continue;
    }

    const sosRaw = matchedAudit?.shareOfShelfPct ?? matchedAudit?.primarySharePct;
    grouped.set(pairKey, {
      id: pairKey,
      visitId: item.visit_id || `visit_${sap || dateKey}`,
      auditId: item.audit_id || undefined,
      outletId: matchedOutlet?.id || (sap ? `out-sap-${sap}` : ''),
      sapCode: item.sap_code || matchedOutlet?.code || '',
      outletName: matchedOutlet?.name || item.outlet_name || (sap ? `Outlet ${sap}` : 'Recorded Store'),
      branch: matchedOutlet?.branch || 'Doha',
      account:
        matchedAudit?.accountName ||
        matchedOutlet?.account ||
        matchedOutlet?.name?.split(' - ')[0] ||
        'Modern Trade',
      category: cat,
      auditType: isAnnotated || isCategoryAudit ? 'Shelf AI Audit' : 'Visit Evidence',
      capturedBy: item.rep_name || matchedAudit?.repName || defaultRepName,
      capturedAt: item.timestamp || item.date || dateKey,
      dateGroupKey: dateKey,
      originalUrl: isAnnotated ? resolvedUrl : resolvedUrl,
      analyzedUrl: isAnnotated ? resolvedUrl : undefined,
      sosPct: sosRaw !== undefined && Number.isFinite(sosRaw) ? Math.round(sosRaw) : null,
      planogramPct: getAuditPlanogramPct(matchedAudit),
      oosCount: getAuditOosVal(matchedAudit)
    });
  }

  // Supplement with backend-confirmed Sheets V2 audits (including confirmed today audits) that weren't in galleryItems yet
  const confirmedSupplement: Array<HydratedCategoryAudit | CategoryAuditRecord> = [
    ...historicalAudits.filter((a) => a.source === 'sheets_v2' && a.syncStatus === 'synced'),
    ...Object.values(confirmedTodayAudits).filter((a) => isConfirmedCategoryAudit(a))
  ];

  for (const rec of confirmedSupplement) {
    const hydrated = rec as Partial<HydratedCategoryAudit>;
    const originalUrl =
      (rec.photoUrl && !rec.photoUrl.startsWith('data:') ? rec.photoUrl : '') ||
      (rec.photoDataUrl && !rec.photoDataUrl.startsWith('data:') ? rec.photoDataUrl : '');
    const analyzedUrl =
      hydrated.driveProxyUrl ||
      (rec.annotatedPhotoUrl && !rec.annotatedPhotoUrl.startsWith('data:')
        ? rec.annotatedPhotoUrl
        : '') ||
      (rec.annotatedImage && !rec.annotatedImage.startsWith('data:') ? rec.annotatedImage : '') ||
      rec.driveUrl ||
      '';

    if (!originalUrl && !analyzedUrl) continue;

    const pairKey = rec.auditId
      ? `audit:${rec.auditId}`
      : rec.visitId
      ? `visit:${rec.visitId}|${rec.category.toLowerCase()}`
      : `audit_fallback:${rec.outletId}|${rec.category}|${toDateKeySafe(hydrated.date || rec.timestamp)}`;

    const existing = grouped.get(pairKey);
    if (existing) {
      if (analyzedUrl && !existing.analyzedUrl) {
        existing.analyzedUrl = analyzedUrl;
      }
      if (originalUrl && existing.originalUrl === existing.analyzedUrl && originalUrl !== analyzedUrl) {
        existing.originalUrl = originalUrl;
      }
      continue;
    }

    const sap = normalizeSapCode(hydrated.sapCode);
    const outlet = outletById.get(rec.outletId) || (sap ? outletBySap.get(sap) : undefined);
    const ts = rec.timestamp || hydrated.syncedAt || hydrated.date || new Date().toISOString();
    const dateKey = toDateKeySafe(hydrated.date || ts);
    const sosRaw = rec.shareOfShelfPct ?? rec.primarySharePct;

    grouped.set(pairKey, {
      id: pairKey,
      visitId: rec.visitId || outlet?.visitId || `visit_${rec.outletId}_${dateKey}`,
      auditId: rec.auditId,
      outletId: outlet?.id || rec.outletId,
      sapCode: hydrated.sapCode || outlet?.code || '',
      outletName: outlet?.name || hydrated.outletName || rec.outletId,
      branch: outlet?.branch || 'Doha',
      account:
        hydrated.accountName ||
        outlet?.account ||
        outlet?.name?.split(' - ')[0] ||
        'Modern Trade',
      category: rec.category,
      auditType: 'Shelf AI Audit',
      capturedBy: hydrated.repName || defaultRepName,
      capturedAt: ts,
      dateGroupKey: dateKey,
      originalUrl: originalUrl || analyzedUrl,
      analyzedUrl: analyzedUrl && analyzedUrl !== originalUrl ? analyzedUrl : analyzedUrl || undefined,
      sosPct: sosRaw !== undefined && Number.isFinite(sosRaw) ? Math.round(sosRaw) : null,
      planogramPct: getAuditPlanogramPct(rec),
      oosCount: getAuditOosVal(rec)
    });
  }

  return Array.from(grouped.values()).sort(
    (a, b) => (Date.parse(b.capturedAt) || 0) - (Date.parse(a.capturedAt) || 0)
  );
}

export const GalleryModule: React.FC<GalleryModuleProps> = ({
  executive,
  assignedOutlets,
  executivesList = [],
  initialOutletFilter = 'All',
  onOpenVisit,
  onBack
}) => {
  const persistence = useAuditPersistence();
  const [searchParams, setSearchParams] = useSearchParams();
  const isSupervisor = isSupervisorRole(executive.role);

  const [galleryItems, setGalleryItems] = useState<GalleryPhotoItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMoreServer, setIsLoadingMoreServer] = useState(false);
  const [galleryError, setGalleryError] = useState<string | null>(null);
  const [serverHasMore, setServerHasMore] = useState(false);
  const [serverNextCursor, setServerNextCursor] = useState<number | null>(null);

  const [searchQuery, setSearchQuery] = useState(() =>
    sanitizeUrlQueryValue(searchParams.get('q'))
  );
  const [showFilters, setShowFilters] = useState(false);
  const [outletFilter, setOutletFilter] = useState<string>(
    () => sanitizeUrlQueryValue(searchParams.get('outlet')) || initialOutletFilter || 'All'
  );
  const [accountFilter, setAccountFilter] = useState<string>(
    () => sanitizeUrlQueryValue(searchParams.get('account')) || 'All'
  );
  const [categoryFilter, setCategoryFilter] = useState<string>(
    () => sanitizeUrlQueryValue(searchParams.get('category')) || 'All'
  );
  const [auditTypeFilter, setAuditTypeFilter] = useState<string>(
    () => sanitizeUrlQueryValue(searchParams.get('type')) || 'All'
  );
  const [repFilter, setRepFilter] = useState<string>(
    () => sanitizeUrlQueryValue(searchParams.get('rep')) || 'All'
  );
  const [dateFrom, setDateFrom] = useState<string>(() => {
    const raw = searchParams.get('from') || '';
    return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '';
  });
  const [dateTo, setDateTo] = useState<string>(() => {
    const raw = searchParams.get('to') || '';
    return /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : '';
  });
  const [visibleCount, setVisibleCount] = useState<number>(CLIENT_PAGE_SIZE);

  // Full-screen viewer state (AI-annotated shelf photos only; original toggle removed per MW-02)
  const [activePhoto, setActivePhoto] = useState<GalleryPhotoRecord | null>(null);
  const [zoomScale, setZoomScale] = useState<number>(1);
  const [pinchStartDist, setPinchStartDist] = useState<number | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);

  const fetchSeqRef = useRef(0);

  useEffect(() => {
    if (initialOutletFilter && initialOutletFilter !== 'All') {
      setOutletFilter(initialOutletFilter);
    }
  }, [initialOutletFilter]);

  useEffect(() => {
    const desired = new URLSearchParams();
    const safeQ = sanitizeUrlQueryValue(searchQuery);
    if (safeQ) desired.set('q', safeQ);
    if (outletFilter && outletFilter !== 'All') desired.set('outlet', sanitizeUrlQueryValue(outletFilter));
    if (accountFilter && accountFilter !== 'All') desired.set('account', sanitizeUrlQueryValue(accountFilter));
    if (categoryFilter && categoryFilter !== 'All') desired.set('category', sanitizeUrlQueryValue(categoryFilter));
    if (auditTypeFilter && auditTypeFilter !== 'All') desired.set('type', sanitizeUrlQueryValue(auditTypeFilter));
    if (isSupervisor && repFilter && repFilter !== 'All') desired.set('rep', sanitizeUrlQueryValue(repFilter));
    if (dateFrom) desired.set('from', dateFrom);
    if (dateTo) desired.set('to', dateTo);
    const nextStr = desired.toString();
    if (nextStr !== searchParams.toString()) {
      setSearchParams(desired, { replace: true });
    }
  }, [
    searchQuery,
    outletFilter,
    accountFilter,
    categoryFilter,
    auditTypeFilter,
    isSupervisor,
    repFilter,
    dateFrom,
    dateTo,
    searchParams,
    setSearchParams
  ]);

  const selectedOutletSap = useMemo(() => {
    if (outletFilter === 'All') return undefined;
    const match = assignedOutlets.find((o) => o.name === outletFilter);
    return match?.code ? normalizeSapCode(match.code) : undefined;
  }, [outletFilter, assignedOutlets]);

  const loadGallery = useCallback(
    async (opts?: { append?: boolean; cursor?: number }) => {
      const seq = ++fetchSeqRef.current;
      const append = Boolean(opts?.append);
      if (append) {
        setIsLoadingMoreServer(true);
      } else {
        setIsLoading(true);
      }
      setGalleryError(null);

      try {
        const res = await persistence.fetchGalleryPage({
          from: dateFrom || undefined,
          to: dateTo || undefined,
          sapCode: selectedOutletSap,
          category: categoryFilter !== 'All' ? categoryFilter : undefined,
          repId: isSupervisor && repFilter !== 'All' ? repFilter : undefined,
          cursor: opts?.cursor ?? 0,
          limit: SERVER_PAGE_SIZE
        });
        if (seq !== fetchSeqRef.current) return;

        if (res) {
          setGalleryItems((prev) => {
            if (!append) return res.items;
            const byId = new Map<string, GalleryPhotoItem>();
            prev.forEach((it) => byId.set(it.id, it));
            res.items.forEach((it) => byId.set(it.id, it));
            return Array.from(byId.values());
          });
          setServerHasMore(Boolean(res.hasMore));
          const parsedNext = res.nextCursor !== null ? Number(res.nextCursor) : NaN;
          setServerNextCursor(Number.isFinite(parsedNext) ? parsedNext : null);
        }
      } catch (err: any) {
        if (seq !== fetchSeqRef.current) return;
        setGalleryError(err?.message || 'Unable to load gallery archive from backend.');
      } finally {
        if (seq === fetchSeqRef.current) {
          setIsLoading(false);
          setIsLoadingMoreServer(false);
        }
      }
    },
    [
      persistence.fetchGalleryPage,
      dateFrom,
      dateTo,
      selectedOutletSap,
      categoryFilter,
      isSupervisor,
      repFilter
    ]
  );

  useEffect(() => {
    setVisibleCount(CLIENT_PAGE_SIZE);
    void loadGallery({ append: false, cursor: 0 });
  }, [loadGallery]);

  const allPhotos = useMemo(
    () =>
      buildHistoricalGalleryItems({
        galleryItems,
        historicalAudits: persistence.historicalAudits,
        confirmedTodayAudits: persistence.confirmedTodayAuditsByKey,
        assignedOutlets,
        defaultRepName: executive.name
      }),
    [
      galleryItems,
      persistence.historicalAudits,
      persistence.confirmedTodayAuditsByKey,
      assignedOutlets,
      executive.name
    ]
  );

  const uniqueAccounts = useMemo(
    () => Array.from(new Set(allPhotos.map((p) => p.account).filter(Boolean))).sort(),
    [allPhotos]
  );
  const uniqueOutlets = useMemo(
    () =>
      Array.from(
        new Set([
          ...assignedOutlets.map((o) => o.name),
          ...allPhotos.map((p) => p.outletName)
        ].filter(Boolean))
      ).sort(),
    [allPhotos, assignedOutlets]
  );

  const filteredPhotos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allPhotos.filter((p) => {
      if (outletFilter !== 'All' && p.outletName !== outletFilter) return false;
      if (accountFilter !== 'All' && p.account !== accountFilter) return false;
      if (categoryFilter !== 'All' && p.category !== categoryFilter) return false;
      if (auditTypeFilter !== 'All' && p.auditType !== auditTypeFilter) return false;
      if (dateFrom && p.dateGroupKey < dateFrom) return false;
      if (dateTo && p.dateGroupKey > dateTo) return false;
      if (!q) return true;
      return (
        p.outletName.toLowerCase().includes(q) ||
        p.branch.toLowerCase().includes(q) ||
        p.account.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.visitId.toLowerCase().includes(q) ||
        (p.sapCode || '').toLowerCase().includes(q)
      );
    });
  }, [
    allPhotos,
    outletFilter,
    accountFilter,
    categoryFilter,
    auditTypeFilter,
    dateFrom,
    dateTo,
    searchQuery
  ]);

  const pagedPhotos = useMemo(
    () => filteredPhotos.slice(0, visibleCount),
    [filteredPhotos, visibleCount]
  );

  const groupedByDate = useMemo(() => {
    const groups = new Map<string, GalleryPhotoRecord[]>();
    pagedPhotos.forEach((p) => {
      const arr = groups.get(p.dateGroupKey) || [];
      arr.push(p);
      groups.set(p.dateGroupKey, arr);
    });
    return Array.from(groups.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [pagedPhotos]);

  const openViewer = (photo: GalleryPhotoRecord) => {
    setActivePhoto(photo);
    setZoomScale(1);
  };

  const handleDownloadActivePhoto = async () => {
    if (!activePhoto || isDownloading) return;
    const src = activePhoto.analyzedUrl || activePhoto.originalUrl;
    if (!src) return;
    setIsDownloading(true);
    try {
      const safeOutlet = (activePhoto.outletName || 'outlet')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .slice(0, 40);
      const safeCat = String(activePhoto.category || 'shelf')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .slice(0, 20);
      const safeDate = (activePhoto.dateGroupKey || 'photo').replace(/[^0-9-]+/g, '');
      const baseFilename = `${safeOutlet}_${safeCat}_${safeDate}`;

      let downloadBlobUrl = '';
      if (src.startsWith('data:image/')) {
        downloadBlobUrl = src;
      } else {
        const dlUrl = src.startsWith('/api/drive/image')
          ? `${src}${src.includes('?') ? '&' : '?'}download=1&filename=${encodeURIComponent(baseFilename)}`
          : src;
        const res = await apiFetch(dlUrl);
        if (!res.ok) throw new Error(`Download failed (${res.status})`);
        const blob = await res.blob();
        downloadBlobUrl = URL.createObjectURL(blob);
      }

      const a = document.createElement('a');
      a.href = downloadBlobUrl;
      a.download = `${baseFilename}.jpg`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      if (downloadBlobUrl.startsWith('blob:')) {
        window.setTimeout(() => URL.revokeObjectURL(downloadBlobUrl), 2500);
      }
    } catch (err: any) {
      setGalleryError(err?.message || 'Unable to download image.');
    } finally {
      setIsDownloading(false);
    }
  };

  const handleLoadMore = async () => {
    if (visibleCount < filteredPhotos.length) {
      setVisibleCount((prev) => prev + CLIENT_PAGE_SIZE);
      return;
    }
    if (serverHasMore && serverNextCursor !== null) {
      setVisibleCount((prev) => prev + SERVER_PAGE_SIZE);
      await loadGallery({ append: true, cursor: serverNextCursor });
    }
  };

  const handleTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      setPinchStartDist(Math.hypot(dx, dy));
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (e.touches.length === 2 && pinchStartDist) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.hypot(dx, dy);
      const ratio = dist / pinchStartDist;
      setZoomScale((prev) => Math.min(3.5, Math.max(1, Number((prev * ratio).toFixed(2)))));
      setPinchStartDist(dist);
    }
  };

  const handleTouchEnd = () => {
    setPinchStartDist(null);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <MoreSubViewHeader
        eyebrow="FIELD OPERATIONS / ARCHIVE"
        title="GALLERY"
        subtitle={`${filteredPhotos.length} verified shelf & visit photo${filteredPhotos.length === 1 ? '' : 's'}`}
        onBack={onBack}
        rightSlot={
          <button
            type="button"
            onClick={() => setShowFilters((v) => !v)}
            className={`min-h-[44px] px-3.5 rounded-[14px] text-xs font-bold uppercase tracking-wider font-heading flex items-center gap-1.5 cursor-pointer transition-colors ${
              showFilters
                ? 'bg-[#0066FF] text-white'
                : 'cockpit-surface-elevated text-[var(--text-primary)]'
            }`}
          >
            <Filter size={15} />
            <span>Filter</span>
          </button>
        }
      />

      <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4 pb-28 md:pb-8">
        <div className="max-w-6xl mx-auto space-y-4">
          {(galleryError || persistence.isStale) && (
            <div className="cockpit-panel rounded-[14px] px-3.5 py-2.5 border-amber-500/40 bg-amber-500/10 flex items-center gap-2 text-xs text-amber-700 dark:text-amber-300">
              <AlertTriangle size={14} className="shrink-0" />
              <span>
                {galleryError || 'Showing last synced shelf photos while reconnecting to backend.'}
              </span>
            </div>
          )}

          {/* Search Bar */}
          <div className="relative">
            <Search
              size={15}
              className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
            />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search outlet, branch, account, category, or visit ID..."
              className="w-full min-h-[44px] pl-10 pr-4 rounded-[14px] cockpit-surface-elevated text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[#008DFF]"
            />
          </div>

          {/* Filter Panel */}
          {showFilters && (
            <div className="cockpit-panel rounded-[16px] p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  Outlet
                </label>
                <select
                  value={outletFilter}
                  onChange={(e) => setOutletFilter(e.target.value)}
                  className="mt-1 w-full min-h-[40px] rounded-[10px] cockpit-surface-elevated px-2.5 text-xs text-[var(--text-primary)]"
                >
                  <option value="All">All Outlets</option>
                  {uniqueOutlets.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  Account
                </label>
                <select
                  value={accountFilter}
                  onChange={(e) => setAccountFilter(e.target.value)}
                  className="mt-1 w-full min-h-[40px] rounded-[10px] cockpit-surface-elevated px-2.5 text-xs text-[var(--text-primary)]"
                >
                  <option value="All">All Accounts</option>
                  {uniqueAccounts.map((a) => (
                    <option key={a} value={a}>
                      {a}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  Product Category
                </label>
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="mt-1 w-full min-h-[40px] rounded-[10px] cockpit-surface-elevated px-2.5 text-xs text-[var(--text-primary)]"
                >
                  <option value="All">All Categories</option>
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  Audit Type
                </label>
                <select
                  value={auditTypeFilter}
                  onChange={(e) => setAuditTypeFilter(e.target.value)}
                  className="mt-1 w-full min-h-[40px] rounded-[10px] cockpit-surface-elevated px-2.5 text-xs text-[var(--text-primary)]"
                >
                  <option value="All">All Audit Types</option>
                  <option value="Shelf AI Audit">Shelf AI Audit</option>
                  <option value="Visit Evidence">Visit Evidence</option>
                </select>
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  From Date
                </label>
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="mt-1 w-full min-h-[40px] rounded-[10px] cockpit-surface-elevated px-2.5 text-xs text-[var(--text-primary)]"
                />
              </div>
              <div>
                <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                  To Date
                </label>
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="mt-1 w-full min-h-[40px] rounded-[10px] cockpit-surface-elevated px-2.5 text-xs text-[var(--text-primary)]"
                />
              </div>
              {isSupervisor && executivesList.length > 0 && (
                <div>
                  <label className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                    Executive (Team Scope)
                  </label>
                  <select
                    value={repFilter}
                    onChange={(e) => setRepFilter(e.target.value)}
                    className="mt-1 w-full min-h-[40px] rounded-[10px] cockpit-surface-elevated px-2.5 text-xs text-[var(--text-primary)]"
                  >
                    <option value="All">All Team Executives</option>
                    {executivesList.map((ex) => (
                      <option key={ex.repId} value={ex.repId}>
                        {ex.name} ({ex.repId})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {/* Grid */}
          {(isLoading || persistence.isBootstrapping) && allPhotos.length === 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
              {Array.from({ length: 8 }).map((_, i) => (
                <div
                  key={i}
                  className="cockpit-panel rounded-[14px] h-44 animate-pulse"
                />
              ))}
            </div>
          ) : groupedByDate.length === 0 ? (
            <div className="cockpit-panel rounded-[16px] p-8 text-center space-y-2">
              <div className="w-12 h-12 rounded-[14px] cockpit-surface-elevated mx-auto flex items-center justify-center text-[#38BDF8]">
                <Images size={22} />
              </div>
              <p className="font-heading text-lg font-bold uppercase text-[var(--text-primary)]">
                No Historical Shelf Photos Found
              </p>
              <p className="text-xs text-[var(--text-secondary)] max-w-sm mx-auto">
                Verified shelf audits synced to Google Sheets V2 and Google Drive will appear here grouped by capture date.
              </p>
            </div>
          ) : (
            <div className="space-y-5">
              {groupedByDate.map(([dateKey, photos]) => (
                <section key={dateKey} className="space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h2 className="font-heading text-sm font-bold uppercase tracking-[0.14em] text-[#0066FF] dark:text-[#00C8FF]">
                      {formatDateOnly(dateKey)}
                    </h2>
                    <span className="text-[11px] text-[var(--text-muted)] ov-tabular">
                      {photos.length} photo{photos.length === 1 ? '' : 's'}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
                    {photos.map((photo) => (
                      <button
                        key={photo.id}
                        type="button"
                        onClick={() => openViewer(photo)}
                        className="group cockpit-panel rounded-[14px] overflow-hidden text-left hover:border-[#008DFF] transition-all cursor-pointer active:scale-[0.98]"
                      >
                        <div className="relative aspect-[4/3] bg-[#EBF1FA] dark:bg-[#04152B] overflow-hidden">
                          <ResilientDriveImage
                            src={photo.analyzedUrl || photo.originalUrl}
                            alt={`${photo.outletName} ${photo.category}`}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                          />
                          {photo.analyzedUrl && (
                            <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded-[6px] bg-[#020D1F]/80 border border-[#00C8FF]/45 text-[9px] font-bold uppercase text-[#00C8FF] flex items-center gap-1">
                              <Sparkles size={9} />
                              AI
                            </span>
                          )}
                          <span className="absolute bottom-2 left-2 px-2 py-0.5 rounded-[6px] bg-[#020D1F]/80 text-[10px] font-semibold text-[#F1F5FF]">
                            {photo.category}
                          </span>
                        </div>
                        <div className="p-2.5 space-y-0.5">
                          <p className="text-xs font-bold text-[var(--text-primary)] truncate">
                            {photo.outletName}
                          </p>
                          <p className="text-[10px] text-[var(--text-muted)] truncate ov-tabular">
                            {photo.branch}
                            {photo.sosPct !== null ? ` · SOS ${formatKpiNumber(photo.sosPct, '%')}` : ''}
                          </p>
                        </div>
                      </button>
                    ))}
                  </div>
                </section>
              ))}

              {(visibleCount < filteredPhotos.length || serverHasMore) && (
                <div className="flex justify-center pt-2">
                  <button
                    type="button"
                    disabled={isLoadingMoreServer}
                    onClick={handleLoadMore}
                    className="min-h-[44px] px-5 rounded-[14px] cockpit-surface-elevated text-xs font-bold uppercase tracking-wider font-heading text-[#0066FF] dark:text-[#00C8FF] hover:border-[#008DFF] cursor-pointer disabled:opacity-60 inline-flex items-center gap-2"
                  >
                    {isLoadingMoreServer && <Loader2 size={14} className="animate-spin" />}
                    <span>
                      {isLoadingMoreServer
                        ? 'Loading More Photos...'
                        : visibleCount < filteredPhotos.length
                        ? `Load More (${filteredPhotos.length - visibleCount} remaining)`
                        : 'Load Older Photos'}
                    </span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* FULL-SCREEN IMAGE VIEWER */}
      {activePhoto && (
        <div className="fixed inset-0 z-50 bg-[#F4F7FB]/98 dark:bg-[#020D1F]/95 backdrop-blur-xl flex flex-col">
          <div className="px-4 py-3 border-b border-[#D5E2F2] dark:border-[#104878] flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-wider text-[#0066FF] dark:text-[#00C8FF] truncate">
                {activePhoto.category} · {activePhoto.auditType}
              </p>
              <h3 className="font-heading text-lg font-bold uppercase text-[var(--text-primary)] truncate">
                {activePhoto.outletName}
              </h3>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {onOpenVisit && activePhoto.visitId && activePhoto.visitId !== 'N/A' && (
                <button
                  type="button"
                  onClick={() => {
                    const vid = activePhoto.visitId;
                    setActivePhoto(null);
                    onOpenVisit(vid);
                  }}
                  className="min-h-[40px] px-3 rounded-[10px] cockpit-surface-elevated hover:border-[#008DFF] text-[11px] font-semibold text-[#0066FF] dark:text-[#00C8FF] flex items-center gap-1.5 cursor-pointer"
                >
                  <ExternalLink size={13} />
                  <span className="hidden sm:inline">View Visit</span>
                </button>
              )}
              <button
                type="button"
                disabled={isDownloading}
                onClick={handleDownloadActivePhoto}
                className="min-h-[40px] px-3 rounded-[10px] bg-[#0066FF] hover:bg-[#0077FF] text-[11px] font-semibold text-white flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
              >
                {isDownloading ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : (
                  <Download size={13} />
                )}
                <span className="hidden sm:inline">Download</span>
              </button>
              <button
                type="button"
                onClick={() => setActivePhoto(null)}
                aria-label="Close Viewer"
                className="min-h-[44px] min-w-[44px] rounded-[12px] cockpit-surface-elevated flex items-center justify-center text-[var(--text-primary)] cursor-pointer"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          <div
            className="flex-1 overflow-auto flex items-center justify-center p-4 touch-pan-x touch-pan-y"
            onTouchStart={handleTouchStart}
            onTouchMove={handleTouchMove}
            onTouchEnd={handleTouchEnd}
          >
            <div
              style={{ transform: `scale(${zoomScale})`, transformOrigin: 'center center' }}
              className="transition-transform duration-150 max-w-full max-h-full"
            >
              <ResilientDriveImage
                src={activePhoto.analyzedUrl || activePhoto.originalUrl}
                alt={activePhoto.outletName}
                loading="eager"
                className="max-h-[62dvh] w-auto object-contain rounded-[12px] border border-[#D5E2F2] dark:border-[#104878]"
              />
            </div>
          </div>

          {/* Zoom Controls + Metadata */}
          <div className="bg-white/95 dark:bg-[#04152B] border-t border-[#D5E2F2] dark:border-[#104878] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 max-w-4xl mx-auto">
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setZoomScale((z) => Math.max(1, Number((z - 0.5).toFixed(2))))}
                  className="min-h-[38px] min-w-[38px] rounded-[10px] cockpit-surface-elevated flex items-center justify-center text-[var(--text-primary)] cursor-pointer"
                >
                  <Minus size={15} />
                </button>
                <span className="text-xs font-mono text-[var(--text-secondary)] px-2 ov-tabular">
                  {Math.round(zoomScale * 100)}%
                </span>
                <button
                  type="button"
                  onClick={() => setZoomScale((z) => Math.min(3.5, Number((z + 0.5).toFixed(2))))}
                  className="min-h-[38px] min-w-[38px] rounded-[10px] cockpit-surface-elevated flex items-center justify-center text-[var(--text-primary)] cursor-pointer"
                >
                  <Plus size={15} />
                </button>
                {zoomScale !== 1 && (
                  <button
                    type="button"
                    onClick={() => setZoomScale(1)}
                    className="min-h-[38px] px-2.5 rounded-[10px] cockpit-surface-elevated text-[11px] text-[#0066FF] dark:text-[#00C8FF] flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw size={12} />
                    Reset
                  </button>
                )}
              </div>

              <div className="flex items-center gap-3 text-xs ov-tabular">
                <span className="text-[#0066FF] dark:text-[#00C8FF] font-bold">
                  SOS {formatKpiNumber(activePhoto.sosPct, '%')}
                </span>
                <span className="text-emerald-600 dark:text-[#22C55E] font-bold">
                  Planogram {formatKpiNumber(activePhoto.planogramPct, '%')}
                </span>
                <span className="text-amber-600 dark:text-[#FFB800] font-bold">
                  OOS {formatKpiNumber(activePhoto.oosCount)}
                </span>
              </div>
            </div>

            <div className="max-w-4xl mx-auto grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] text-[var(--text-secondary)]">
              <div>
                <span className="text-[var(--text-muted)] block text-[10px] uppercase">Branch</span>
                <span className="text-[var(--text-primary)] font-semibold">{activePhoto.branch}</span>
              </div>
              <div>
                <span className="text-[var(--text-muted)] block text-[10px] uppercase">Captured By</span>
                <span className="text-[var(--text-primary)] font-semibold">{activePhoto.capturedBy}</span>
              </div>
              <div>
                <span className="text-[var(--text-muted)] block text-[10px] uppercase">Capture Time</span>
                <span className="text-[var(--text-primary)] font-semibold ov-tabular">
                  {formatShortDateTime(activePhoto.capturedAt)}
                </span>
              </div>
              <div>
                <span className="text-[var(--text-muted)] block text-[10px] uppercase">Visit Ref</span>
                {onOpenVisit && activePhoto.visitId && activePhoto.visitId !== 'N/A' ? (
                  <button
                    type="button"
                    onClick={() => {
                      const vid = activePhoto.visitId;
                      setActivePhoto(null);
                      onOpenVisit(vid);
                    }}
                    className="text-[#0066FF] dark:text-[#00C8FF] hover:underline font-mono truncate block text-left cursor-pointer"
                  >
                    {activePhoto.visitId}
                  </button>
                ) : (
                  <span className="text-[var(--text-primary)] font-mono truncate block">{activePhoto.visitId}</span>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
