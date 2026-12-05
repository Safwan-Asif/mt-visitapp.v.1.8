import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  AlertCircle,
  Calendar,
  CheckCircle2,
  Clock,
  FileEdit,
  GitBranch,
  History,
  LayoutGrid,
  Loader2,
  Minus,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  X
} from 'lucide-react';
import { BRAND_COLORS, CATEGORIES } from '../../constants';
import { PLANOGRAM_OWN_BRANDS } from '../../config/planogramConfig';
import {
  CategoryType,
  FieldRequestPrefill,
  Outlet,
  PlanogramBay,
  PlanogramRecord,
  UserProfile,
  isSupervisorRole
} from '../../types';
import { LivePjpDataset } from '../../services/pjpService';
import {
  createPlanogramVersion,
  fetchAllPlanograms,
  normalizeSapCode,
  transitionPlanogramStatus
} from '../../services/planogramService';
import { sanitizeUrlQueryValue } from '../../routing/routeConfig';
import {
  MoreSubViewHeader,
  ResilientDriveImage,
  formatDateOnly
} from './MoreSharedUI';

interface PlanogramLibraryModuleProps {
  executive?: UserProfile;
  planograms: PlanogramRecord[];
  assignedOutlets?: Outlet[];
  livePjpDataset: LivePjpDataset;
  onPlanogramsChanged?: () => void;
  onRequestPlanogramChange: (prefill: Omit<FieldRequestPrefill, 'nonce'>) => void;
  onBack: () => void;
}

type StatusTab = 'active' | 'draft' | 'approved' | 'scheduled' | 'superseded' | 'all';

const STATUS_BADGE_STYLES: Record<string, string> = {
  active: 'bg-white/92 dark:bg-[#020D1F]/85 border-emerald-500/45 dark:border-[#22C55E]/55 text-emerald-700 dark:text-[#22C55E]',
  approved: 'bg-white/92 dark:bg-[#020D1F]/85 border-[#008DFF]/45 dark:border-[#00C8FF]/55 text-[#0066FF] dark:text-[#00C8FF]',
  scheduled: 'bg-white/92 dark:bg-[#020D1F]/85 border-amber-500/50 dark:border-[#FFB800]/55 text-amber-700 dark:text-[#FFB800]',
  draft: 'bg-white/92 dark:bg-[#020D1F]/85 border-slate-400/50 text-slate-700 dark:text-slate-300',
  superseded: 'bg-white/92 dark:bg-[#020D1F]/85 border-slate-400/45 text-slate-600 dark:text-slate-400'
};

interface DraftRowInput {
  row: number;
  faces: Record<string, number>;
}

export const PlanogramLibraryModule: React.FC<PlanogramLibraryModuleProps> = ({
  executive,
  planograms,
  assignedOutlets = [],
  livePjpDataset,
  onPlanogramsChanged,
  onRequestPlanogramChange,
  onBack
}) => {
  const isSupervisor = isSupervisorRole(executive?.role);
  const [searchParams, setSearchParams] = useSearchParams();

  const [allRecords, setAllRecords] = useState<PlanogramRecord[]>(planograms);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [statusTab, setStatusTab] = useState<StatusTab>('active');
  const [searchQuery, setSearchQuery] = useState(() => sanitizeUrlQueryValue(searchParams.get('q')));
  const [retailerFilter, setRetailerFilter] = useState(
    () => sanitizeUrlQueryValue(searchParams.get('retailer')) || 'All'
  );
  const [outletFilter, setOutletFilter] = useState(
    () => sanitizeUrlQueryValue(searchParams.get('outlet')) || 'All'
  );
  const [categoryFilter, setCategoryFilter] = useState(
    () => sanitizeUrlQueryValue(searchParams.get('category')) || 'All'
  );
  const [selectedPlanogram, setSelectedPlanogram] = useState<
    (PlanogramRecord & { retailer: string }) | null
  >(null);
  const [zoomScale, setZoomScale] = useState(1);

  // Governance action banner & loading state
  const [actionBanner, setActionBanner] = useState<{
    tone: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [isTransitioningId, setIsTransitioningId] = useState<string | null>(null);
  const [scheduleDateInput, setScheduleDateInput] = useState<string>('');
  const [showSchedulePicker, setShowSchedulePicker] = useState(false);

  // Supervisor Create / New Version Modal
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [draftSapCode, setDraftSapCode] = useState('');
  const [draftCustName, setDraftCustName] = useState('');
  const [draftCategory, setDraftCategory] = useState<CategoryType>('Flour');
  const [draftTargetSos, setDraftTargetSos] = useState<string>('');
  const [draftEffectiveFrom, setDraftEffectiveFrom] = useState<string>('');
  const [draftEffectiveTo, setDraftEffectiveTo] = useState<string>('');
  const [draftChangeReqId, setDraftChangeReqId] = useState<string>('');
  const [draftNotes, setDraftNotes] = useState<string>('');
  const [draftRows, setDraftRows] = useState<DraftRowInput[]>([
    { row: 1, faces: {} },
    { row: 2, faces: {} }
  ]);
  const [isCreating, setIsCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const loadFullHistory = useCallback(async (force = false) => {
    setIsLoadingHistory(true);
    try {
      const res = await fetchAllPlanograms(force);
      if (res.ok) {
        setAllRecords(res.planograms);
      }
    } finally {
      setIsLoadingHistory(false);
    }
  }, []);

  useEffect(() => {
    void loadFullHistory(false);
  }, [loadFullHistory]);

  useEffect(() => {
    if (allRecords.length === 0 && planograms.length > 0) {
      setAllRecords(planograms);
    }
  }, [planograms, allRecords.length]);

  useEffect(() => {
    const desired = new URLSearchParams();
    const safeQ = sanitizeUrlQueryValue(searchQuery);
    if (safeQ) desired.set('q', safeQ);
    if (retailerFilter && retailerFilter !== 'All') desired.set('retailer', sanitizeUrlQueryValue(retailerFilter));
    if (outletFilter && outletFilter !== 'All') desired.set('outlet', sanitizeUrlQueryValue(outletFilter));
    if (categoryFilter && categoryFilter !== 'All') desired.set('category', sanitizeUrlQueryValue(categoryFilter));
    const nextStr = desired.toString();
    if (nextStr !== searchParams.toString()) {
      setSearchParams(desired, { replace: true });
    }
  }, [searchQuery, retailerFilter, outletFilter, categoryFilter, searchParams, setSearchParams]);

  const cmBySap = useMemo(() => {
    const map = new Map<string, { account: string; branch: string; custName: string }>();
    (livePjpDataset.customerMaster || []).forEach((cm) => {
      const sap = normalizeSapCode(cm.sapCode);
      if (sap) {
        map.set(sap, {
          account: cm.account || 'Modern Trade',
          branch: cm.branch || cm.area || '',
          custName: cm.custName
        });
      }
    });
    return map;
  }, [livePjpDataset.customerMaster]);

  const enrichedAll = useMemo(() => {
    return allRecords.map((p) => {
      const cm = cmBySap.get(normalizeSapCode(p.sap_code));
      const inferredRetailer =
        cm?.account || (p.cust_name ? p.cust_name.split(/[\s-]+/)[0] : 'Modern Trade');
      return {
        ...p,
        status: String(p.status || 'active').toLowerCase(),
        retailer: inferredRetailer
      };
    });
  }, [allRecords, cmBySap]);

  const statusCounts = useMemo(() => {
    const counts: Record<StatusTab, number> = {
      active: 0,
      draft: 0,
      approved: 0,
      scheduled: 0,
      superseded: 0,
      all: enrichedAll.length
    };
    enrichedAll.forEach((p) => {
      const st = p.status as StatusTab;
      if (st in counts) counts[st] += 1;
    });
    return counts;
  }, [enrichedAll]);

  const scopedByTab = useMemo(() => {
    if (statusTab === 'all') return enrichedAll;
    return enrichedAll.filter((p) => p.status === statusTab);
  }, [enrichedAll, statusTab]);

  const retailers = useMemo(
    () => Array.from(new Set(scopedByTab.map((p) => p.retailer).filter(Boolean))).sort(),
    [scopedByTab]
  );
  const outletNames = useMemo(
    () => Array.from(new Set(scopedByTab.map((p) => p.cust_name).filter(Boolean))).sort(),
    [scopedByTab]
  );

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return scopedByTab.filter((p) => {
      if (retailerFilter !== 'All' && p.retailer !== retailerFilter) return false;
      if (outletFilter !== 'All' && p.cust_name !== outletFilter) return false;
      if (categoryFilter !== 'All' && p.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        p.cust_name.toLowerCase().includes(q) ||
        p.sap_code.toLowerCase().includes(q) ||
        p.planogram_id.toLowerCase().includes(q) ||
        p.category.toLowerCase().includes(q) ||
        p.retailer.toLowerCase().includes(q)
      );
    });
  }, [scopedByTab, retailerFilter, outletFilter, categoryFilter, searchQuery]);

  // All versions for the currently selected (sap_code, category)
  const selectedVersionHistory = useMemo(() => {
    if (!selectedPlanogram) return [];
    const targetSap = normalizeSapCode(selectedPlanogram.sap_code);
    const targetCat = String(selectedPlanogram.category).toLowerCase();
    return enrichedAll
      .filter(
        (p) =>
          normalizeSapCode(p.sap_code) === targetSap &&
          String(p.category).toLowerCase() === targetCat
      )
      .sort((a, b) => b.version - a.version);
  }, [selectedPlanogram, enrichedAll]);

  const openPlanogram = (p: PlanogramRecord & { retailer: string }) => {
    setSelectedPlanogram(p);
    setZoomScale(1);
    setShowSchedulePicker(false);
    setScheduleDateInput(p.effective_from ? p.effective_from.slice(0, 10) : '');
    setActionBanner(null);
  };

  const openCreateModal = (basePlanogram?: PlanogramRecord) => {
    setCreateError(null);
    if (basePlanogram) {
      setDraftSapCode(basePlanogram.sap_code);
      setDraftCustName(basePlanogram.cust_name);
      const cat = (CATEGORIES.includes(basePlanogram.category as CategoryType)
        ? basePlanogram.category
        : 'Flour') as CategoryType;
      setDraftCategory(cat);
      setDraftTargetSos(basePlanogram.target_sos ? String(basePlanogram.target_sos) : '');
      setDraftEffectiveFrom('');
      setDraftEffectiveTo('');
      setDraftChangeReqId(basePlanogram.change_request_id || '');
      setDraftNotes(`Revision based on ${basePlanogram.planogram_id} v${basePlanogram.version}`);
      const firstBay = basePlanogram.bays_json?.[0];
      const existingRows = (firstBay?.rows || firstBay?.planRows || []).map((r: any, idx: number) => ({
        row: Number(r.row) || idx + 1,
        faces: { ...(r.faces || {}) }
      }));
      setDraftRows(existingRows.length > 0 ? existingRows : [{ row: 1, faces: {} }]);
    } else {
      const firstOutlet = assignedOutlets[0];
      setDraftSapCode(firstOutlet?.code || '');
      setDraftCustName(firstOutlet?.name || '');
      setDraftCategory('Flour');
      setDraftTargetSos('');
      setDraftEffectiveFrom('');
      setDraftEffectiveTo('');
      setDraftChangeReqId('');
      setDraftNotes('');
      setDraftRows([
        { row: 1, faces: {} },
        { row: 2, faces: {} }
      ]);
    }
    setShowCreateModal(true);
  };

  const handleTransition = async (
    planogram: PlanogramRecord & { retailer: string },
    nextStatus: 'Approved' | 'Scheduled' | 'Active' | 'Superseded',
    effectiveFrom?: string
  ) => {
    setIsTransitioningId(planogram.planogram_id);
    setActionBanner(null);
    try {
      const res = await transitionPlanogramStatus(planogram.planogram_id, {
        currentStatus: planogram.status,
        nextStatus,
        effectiveFrom
      });
      if (!res.ok || !res.planogram) {
        setActionBanner({
          tone: 'err',
          text: res.error || `Failed to transition ${planogram.planogram_id} to ${nextStatus}.`
        });
        return;
      }
      setActionBanner({
        tone: 'ok',
        text: `${planogram.planogram_id} v${planogram.version} moved to ${nextStatus}${
          res.supersededIds && res.supersededIds.length > 0
            ? ` (superseded ${res.supersededIds.join(', ')})`
            : ''
        }.`
      });
      setShowSchedulePicker(false);
      await loadFullHistory(true);
      onPlanogramsChanged?.();
      setSelectedPlanogram((prev) =>
        prev && prev.planogram_id === planogram.planogram_id
          ? { ...res.planogram!, status: res.planogram!.status.toLowerCase(), retailer: prev.retailer }
          : prev
      );
    } finally {
      setIsTransitioningId(null);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);
    if (!draftSapCode.trim() || !draftCustName.trim()) {
      setCreateError('Please select or enter an outlet SAP code and name.');
      return;
    }

    const brandTotals: Record<string, number> = {};
    const cleanRows = draftRows.map((r, idx) => {
      const faces: Record<string, number> = {};
      Object.entries(r.faces).forEach(([brand, cnt]) => {
        const n = Math.max(0, Math.round(Number(cnt) || 0));
        if (n > 0) {
          faces[brand] = n;
          brandTotals[brand] = (brandTotals[brand] || 0) + n;
        }
      });
      return { row: idx + 1, faces };
    });

    const totalFaces = Object.values(brandTotals).reduce((a, b) => a + b, 0);
    if (totalFaces <= 0) {
      setCreateError('Enter at least 1 planned brand facing across the shelf rows.');
      return;
    }

    const bays: PlanogramBay[] = [
      {
        bayIndex: 1,
        label: 'Bay 1',
        rows: cleanRows.map((r) => ({ row: r.row, faces: r.faces }))
      }
    ];

    setIsCreating(true);
    try {
      const res = await createPlanogramVersion({
        sap_code: draftSapCode.trim(),
        cust_name: draftCustName.trim(),
        category: draftCategory,
        target_sos: draftTargetSos.trim() ? Number(draftTargetSos) : null,
        bays_json: bays,
        brand_totals_json: brandTotals,
        total_faces: totalFaces,
        rows_found: cleanRows.length,
        effective_from: draftEffectiveFrom || undefined,
        effective_to: draftEffectiveTo || undefined,
        change_request_id: draftChangeReqId.trim() || undefined,
        notes: draftNotes.trim() || undefined
      });
      if (!res.ok || !res.planogram) {
        setCreateError(res.error || 'Failed to create draft planogram version.');
        return;
      }
      setShowCreateModal(false);
      setStatusTab('draft');
      setActionBanner({
        tone: 'ok',
        text: `Created Draft planogram ${res.planogram.planogram_id} v${res.planogram.version}. Review and approve to activate.`
      });
      await loadFullHistory(true);
      onPlanogramsChanged?.();
    } finally {
      setIsCreating(false);
    }
  };

  const categoryBrands = useMemo(() => {
    const own = PLANOGRAM_OWN_BRANDS[draftCategory] || [];
    return [...own, 'OTHER'];
  }, [draftCategory]);

  const availableTabs: Array<{ id: StatusTab; label: string }> = isSupervisor
    ? [
        { id: 'active', label: `Active (${statusCounts.active})` },
        { id: 'draft', label: `Draft (${statusCounts.draft})` },
        { id: 'approved', label: `Approved (${statusCounts.approved})` },
        { id: 'scheduled', label: `Scheduled (${statusCounts.scheduled})` },
        { id: 'superseded', label: `Superseded (${statusCounts.superseded})` },
        { id: 'all', label: `All (${statusCounts.all})` }
      ]
    : [
        { id: 'active', label: `Active (${statusCounts.active})` },
        { id: 'superseded', label: `History (${statusCounts.superseded})` }
      ];

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <MoreSubViewHeader
        eyebrow="RESOURCE LIBRARY / GOVERNANCE"
        title="PLANOGRAM LIBRARY"
        subtitle={
          isSupervisor
            ? `${filtered.length} governed planogram version${filtered.length === 1 ? '' : 's'} · Supervisor Controls Active`
            : `${filtered.length} approved shelf layout${filtered.length === 1 ? '' : 's'}`
        }
        onBack={onBack}
        rightSlot={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadFullHistory(true)}
              disabled={isLoadingHistory}
              aria-label="Refresh Planograms"
              className="min-h-[40px] min-w-[40px] rounded-[12px] cockpit-surface-elevated flex items-center justify-center text-[var(--text-primary)] hover:border-[#008DFF] cursor-pointer"
            >
              <RefreshCw size={15} className={isLoadingHistory ? 'animate-spin' : ''} />
            </button>
            <button
              type="button"
              onClick={() => {
                onRequestPlanogramChange({
                  type: 'Planogram Change',
                  priority: 'High',
                  description: 'Planogram change requested from Planogram Library.'
                });
              }}
              className="min-h-[40px] px-3.5 rounded-[12px] btn-electric-blue font-heading text-xs font-bold uppercase tracking-wider inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FileEdit size={14} />
              <span>Request Change</span>
            </button>
          </div>
        }
      />

      <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4 pb-28 md:pb-8">
        <div className="max-w-6xl mx-auto space-y-3.5">
          {actionBanner && (
            <div
              className={`rounded-[14px] px-4 py-3 text-xs flex items-center justify-between gap-2 border ${
                actionBanner.tone === 'ok'
                  ? 'bg-[#22C55E]/12 border-[#22C55E]/40 text-[#22C55E]'
                  : 'bg-[#FF3B5C]/12 border-[#FF3B5C]/40 text-[#FF3B5C]'
              }`}
            >
              <div className="flex items-center gap-2">
                {actionBanner.tone === 'ok' ? (
                  <CheckCircle2 size={15} className="shrink-0" />
                ) : (
                  <AlertCircle size={15} className="shrink-0" />
                )}
                <span>{actionBanner.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setActionBanner(null)}
                className="text-current opacity-70 hover:opacity-100 cursor-pointer"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {/* Lifecycle Status Tabs */}
          <div className="flex flex-wrap items-center gap-1.5">
            {availableTabs.map((t) => {
              const active = statusTab === t.id;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setStatusTab(t.id)}
                  className={`min-h-[36px] px-3 rounded-[10px] text-[11px] font-bold uppercase tracking-wider border transition-colors cursor-pointer ov-tabular ${
                    active
                      ? 'bg-[#0066FF]/15 border-[#008DFF] text-[#0066FF] dark:text-[#00C8FF]'
                      : 'cockpit-surface-elevated text-[var(--text-secondary)] hover:border-[#008DFF]/50'
                  }`}
                >
                  {t.label}
                </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
            <div className="relative">
              <Search
                size={15}
                className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search outlet, SAP, ID..."
                className="w-full min-h-[44px] pl-10 pr-4 rounded-[14px] cockpit-surface-elevated text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[#008DFF]"
              />
            </div>

            <select
              value={retailerFilter}
              onChange={(e) => setRetailerFilter(e.target.value)}
              className="min-h-[44px] rounded-[14px] cockpit-surface-elevated px-3 text-xs font-semibold text-[var(--text-primary)]"
            >
              <option value="All">All Retailers</option>
              {retailers.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>

            <select
              value={outletFilter}
              onChange={(e) => setOutletFilter(e.target.value)}
              className="min-h-[44px] rounded-[14px] cockpit-surface-elevated px-3 text-xs font-semibold text-[var(--text-primary)]"
            >
              <option value="All">All Outlets</option>
              {outletNames.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </select>

            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="min-h-[44px] rounded-[14px] cockpit-surface-elevated px-3 text-xs font-semibold text-[var(--text-primary)]"
            >
              <option value="All">All Categories</option>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </div>

          {filtered.length === 0 ? (
            <div className="cockpit-panel rounded-[16px] p-8 text-center space-y-2">
              <LayoutGrid size={24} className="mx-auto text-[#22C55E]" />
              <p className="font-heading text-lg font-bold uppercase text-[var(--text-primary)]">
                No {statusTab === 'all' ? '' : statusTab} Planograms Found
              </p>
              <p className="text-xs text-[var(--text-secondary)] max-w-sm mx-auto">
                {isSupervisor
                  ? 'Use "New Version" to author a governed draft planogram, or switch lifecycle tabs.'
                  : 'Approved store shelf planograms synced from the master planogram repository will appear here.'}
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {filtered.map((p) => {
                const thumbUrl = p.image_annotated_url || p.image_original_url || '';
                const topBrands = Object.entries(p.brand_totals_json || {}).slice(0, 4);
                const badgeStyle = STATUS_BADGE_STYLES[p.status] || STATUS_BADGE_STYLES.active;
                return (
                  <button
                    key={`${p.planogram_id}-v${p.version}`}
                    type="button"
                    onClick={() => openPlanogram(p)}
                    className="cockpit-panel rounded-[16px] overflow-hidden text-left hover:border-[#008DFF] transition-all cursor-pointer active:scale-[0.99] flex flex-col"
                  >
                    <div className="relative h-36 bg-[#EBF1FA] dark:bg-[#04152B] border-b border-[#D5E2F2] dark:border-[#104878] overflow-hidden">
                      {thumbUrl ? (
                        <ResilientDriveImage
                          src={thumbUrl}
                          alt={`${p.cust_name} ${p.category}`}
                          className="w-full h-full object-cover"
                        />
                      ) : (
                        <div className="w-full h-full p-3 flex flex-col justify-center gap-1.5">
                          {(p.bays_json || []).slice(0, 1).map((bay, bIdx) => (
                            <div key={bIdx} className="space-y-1">
                              {(bay.rows || bay.planRows || []).slice(0, 3).map((r: any, rIdx: number) => (
                                <div key={rIdx} className="flex gap-1 h-4">
                                  {Object.entries(r.faces || {}).slice(0, 5).map(([b, cnt]) => (
                                    <div
                                      key={b}
                                      style={{
                                        backgroundColor: BRAND_COLORS[b] || '#0066FF',
                                        flex: Math.max(1, Number(cnt) || 1)
                                      }}
                                      className="rounded-[3px] text-[8px] font-bold text-white flex items-center justify-center truncate px-1"
                                    >
                                      {b}
                                    </div>
                                  ))}
                                </div>
                              ))}
                            </div>
                          ))}
                          {(!p.bays_json || p.bays_json.length === 0) && (
                            <div className="flex flex-wrap gap-1.5 justify-center">
                              {topBrands.map(([b, cnt]) => (
                                <span
                                  key={b}
                                  style={{ backgroundColor: BRAND_COLORS[b] || '#0066FF' }}
                                  className="px-2 py-1 rounded-[6px] text-[10px] font-bold text-white ov-tabular"
                                >
                                  {b}: {cnt}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                      <span
                        className={`absolute top-2.5 left-2.5 px-2 py-0.5 rounded-[6px] border text-[10px] font-bold uppercase ${badgeStyle}`}
                      >
                        {p.status} · v{p.version}
                      </span>
                      <span className="absolute bottom-2.5 right-2.5 px-2 py-0.5 rounded-[6px] bg-white/92 dark:bg-[#020D1F]/85 border border-[#D5E2F2] dark:border-[#104878] text-[10px] font-semibold text-[#0B1D36] dark:text-[#F1F5FF]">
                        {p.category}
                      </span>
                    </div>

                    <div className="p-3.5 space-y-1.5 flex-1 flex flex-col justify-between">
                      <div>
                        <p className="text-[10px] font-bold uppercase tracking-wider text-[#0066FF] dark:text-[#00C8FF]">
                          {p.retailer} · SAP {p.sap_code}
                        </p>
                        <p className="font-heading text-lg font-bold uppercase text-[var(--text-primary)] truncate">
                          {p.cust_name}
                        </p>
                        {p.effective_from && (
                          <p className="text-[10px] text-[var(--text-muted)] ov-tabular">
                            Effective: {formatDateOnly(p.effective_from)}
                            {p.effective_to ? ` – ${formatDateOnly(p.effective_to)}` : ''}
                          </p>
                        )}
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)] pt-1 border-t border-[#D5E2F2]/70 dark:border-[#104878]/60 ov-tabular">
                        <span>{p.total_faces} planned facings</span>
                        <span>
                          {p.updated_at ? formatDateOnly(p.updated_at) : p.created_at ? formatDateOnly(p.created_at) : p.status}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* FULL-SCREEN PLANOGRAM DETAIL, VERSION HISTORY & SUPERVISOR GOVERNANCE VIEWER */}
      {selectedPlanogram && (
        <div className="fixed inset-0 z-50 bg-[#F4F7FB]/98 dark:bg-[#020D1F]/96 backdrop-blur-xl flex flex-col">
          <div className="px-4 py-3 border-b border-[#D5E2F2] dark:border-[#104878] flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-600 dark:text-[#22C55E] truncate">
                {selectedPlanogram.status.toUpperCase()} PLANOGRAM · v{selectedPlanogram.version} ·{' '}
                {selectedPlanogram.category}
              </p>
              <h3 className="font-heading text-xl font-bold uppercase text-[var(--text-primary)] truncate">
                {selectedPlanogram.cust_name}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setSelectedPlanogram(null)}
              aria-label="Close Planogram Viewer"
              className="min-h-[44px] min-w-[44px] rounded-[12px] cockpit-surface-elevated flex items-center justify-center text-[var(--text-primary)] cursor-pointer"
            >
              <X size={18} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 md:p-6">
            <div className="max-w-5xl mx-auto space-y-4">
              {actionBanner && (
                <div
                  className={`rounded-[12px] px-3.5 py-2.5 text-xs flex items-center gap-2 border ${
                    actionBanner.tone === 'ok'
                      ? 'bg-[#22C55E]/12 border-[#22C55E]/40 text-emerald-700 dark:text-[#22C55E]'
                      : 'bg-[#FF3B5C]/12 border-[#FF3B5C]/40 text-rose-700 dark:text-[#FF3B5C]'
                  }`}
                >
                  {actionBanner.tone === 'ok' ? <CheckCircle2 size={14} /> : <AlertCircle size={14} />}
                  <span>{actionBanner.text}</span>
                </div>
              )}

              {/* Supervisor Lifecycle Governance Actions */}
              {isSupervisor && (
                <div className="rounded-[16px] cockpit-panel border-[#008DFF]/45 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <ShieldCheck size={16} className="text-[#0066FF] dark:text-[#00C8FF]" />
                      <h4 className="font-heading text-sm font-bold uppercase tracking-wider text-[var(--text-primary)]">
                        Supervisor Lifecycle Governance ({selectedPlanogram.status.toUpperCase()})
                      </h4>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        const base = selectedPlanogram;
                        setSelectedPlanogram(null);
                        openCreateModal(base);
                      }}
                      className="min-h-[36px] px-3 rounded-[10px] cockpit-surface-elevated hover:border-[#008DFF] text-xs font-semibold text-[#0066FF] dark:text-[#00C8FF] inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      <GitBranch size={13} />
                      <span>Clone as New Revision</span>
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {selectedPlanogram.status === 'draft' && (
                      <button
                        type="button"
                        disabled={isTransitioningId === selectedPlanogram.planogram_id}
                        onClick={() => void handleTransition(selectedPlanogram, 'Approved')}
                        className="min-h-[40px] px-4 rounded-[10px] bg-[#0066FF] hover:bg-[#008DFF] text-xs font-bold uppercase text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        {isTransitioningId === selectedPlanogram.planogram_id && (
                          <Loader2 size={13} className="animate-spin" />
                        )}
                        <span>Approve Version</span>
                      </button>
                    )}

                    {selectedPlanogram.status === 'approved' && (
                      <>
                        <button
                          type="button"
                          disabled={isTransitioningId === selectedPlanogram.planogram_id}
                          onClick={() => void handleTransition(selectedPlanogram, 'Active')}
                          className="min-h-[40px] px-4 rounded-[10px] bg-[#22C55E] hover:bg-emerald-500 text-xs font-bold uppercase text-white dark:text-[#020D1F] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                        >
                          {isTransitioningId === selectedPlanogram.planogram_id && (
                            <Loader2 size={13} className="animate-spin" />
                          )}
                          <span>Activate Immediately</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowSchedulePicker((v) => !v)}
                          className="min-h-[40px] px-4 rounded-[10px] bg-amber-500/15 border border-amber-500/45 text-xs font-bold uppercase text-amber-700 dark:text-[#FFB800] inline-flex items-center gap-1.5 cursor-pointer"
                        >
                          <Calendar size={13} />
                          <span>Schedule Activation</span>
                        </button>
                      </>
                    )}

                    {selectedPlanogram.status === 'scheduled' && (
                      <button
                        type="button"
                        disabled={isTransitioningId === selectedPlanogram.planogram_id}
                        onClick={() => void handleTransition(selectedPlanogram, 'Active')}
                        className="min-h-[40px] px-4 rounded-[10px] bg-[#22C55E] hover:bg-emerald-500 text-xs font-bold uppercase text-white dark:text-[#020D1F] inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        <span>Activate Now</span>
                      </button>
                    )}

                    {selectedPlanogram.status === 'active' && (
                      <button
                        type="button"
                        disabled={isTransitioningId === selectedPlanogram.planogram_id}
                        onClick={() => void handleTransition(selectedPlanogram, 'Superseded')}
                        className="min-h-[40px] px-4 rounded-[10px] bg-slate-500/15 border border-slate-400/45 text-xs font-bold uppercase text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                      >
                        <span>Mark Superseded</span>
                      </button>
                    )}

                    {selectedPlanogram.status === 'superseded' && (
                      <span className="text-xs text-[var(--text-muted)]">
                        Archived immutable historical version. Historical audit scores remain preserved.
                      </span>
                    )}
                  </div>

                  {showSchedulePicker && selectedPlanogram.status === 'approved' && (
                    <div className="flex flex-wrap items-end gap-2 pt-2 border-t border-[#D5E2F2] dark:border-[#104878]">
                      <div>
                        <label className="text-[10px] uppercase text-[var(--text-muted)] block mb-1">
                          Effective From Date
                        </label>
                        <input
                          type="date"
                          value={scheduleDateInput}
                          onChange={(e) => setScheduleDateInput(e.target.value)}
                          className="min-h-[38px] px-3 rounded-[10px] cockpit-surface-elevated text-xs text-[var(--text-primary)]"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={!scheduleDateInput || isTransitioningId === selectedPlanogram.planogram_id}
                        onClick={() =>
                          void handleTransition(selectedPlanogram, 'Scheduled', scheduleDateInput)
                        }
                        className="min-h-[38px] px-4 rounded-[10px] bg-[#FFB800] text-xs font-bold uppercase text-[#020D1F] cursor-pointer disabled:opacity-50"
                      >
                        Confirm Schedule
                      </button>
                    </div>
                  )}
                </div>
              )}

              {(selectedPlanogram.image_annotated_url || selectedPlanogram.image_original_url) && (
                <div className="rounded-[16px] cockpit-panel p-3 overflow-auto flex flex-col items-center gap-3">
                  <div
                    style={{ transform: `scale(${zoomScale})`, transformOrigin: 'top center' }}
                    className="transition-transform duration-150"
                  >
                    <ResilientDriveImage
                      src={
                        selectedPlanogram.image_annotated_url ||
                        selectedPlanogram.image_original_url ||
                        ''
                      }
                      alt={selectedPlanogram.cust_name}
                      loading="eager"
                      className="max-h-[48dvh] w-auto object-contain rounded-[10px]"
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setZoomScale((z) => Math.max(1, Number((z - 0.5).toFixed(2))))}
                      className="min-h-[38px] min-w-[38px] rounded-[10px] cockpit-surface-elevated flex items-center justify-center text-[var(--text-primary)] cursor-pointer"
                    >
                      <Minus size={14} />
                    </button>
                    <span className="text-xs font-mono text-[var(--text-secondary)] ov-tabular">
                      {Math.round(zoomScale * 100)}%
                    </span>
                    <button
                      type="button"
                      onClick={() => setZoomScale((z) => Math.min(3, Number((z + 0.5).toFixed(2))))}
                      className="min-h-[38px] min-w-[38px] rounded-[10px] cockpit-surface-elevated flex items-center justify-center text-[var(--text-primary)] cursor-pointer"
                    >
                      <Plus size={14} />
                    </button>
                    {zoomScale !== 1 && (
                      <button
                        type="button"
                        onClick={() => setZoomScale(1)}
                        className="min-h-[38px] px-2.5 rounded-[10px] cockpit-surface-elevated text-xs text-[#0066FF] dark:text-[#00C8FF] flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw size={12} />
                        Reset
                      </button>
                    )}
                  </div>
                </div>
              )}

              {/* Shelf Layout Matrix */}
              <div className="rounded-[16px] cockpit-panel p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h4 className="font-heading text-base font-bold uppercase tracking-wider text-[var(--text-primary)]">
                    Approved Bay &amp; Shelf Allocation
                  </h4>
                  <span className="text-xs font-mono text-[#0066FF] dark:text-[#00C8FF] ov-tabular">
                    Total Planned: {selectedPlanogram.total_faces} facings
                    {selectedPlanogram.target_sos ? ` · Target SOS ${selectedPlanogram.target_sos}%` : ''}
                  </span>
                </div>

                {selectedPlanogram.bays_json && selectedPlanogram.bays_json.length > 0 ? (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {selectedPlanogram.bays_json.map((bay, idx) => (
                      <div
                        key={idx}
                        className="rounded-[12px] cockpit-surface-elevated p-3 space-y-2"
                      >
                        <p className="text-xs font-bold uppercase text-[#0066FF] dark:text-[#00C8FF]">
                          {bay.label || `Bay ${bay.bayIndex || idx + 1}`}
                        </p>
                        {(bay.rows || bay.planRows || []).map((r: any, rIdx: number) => {
                          const facesMap: Record<string, number> = { ...(r.faces || {}) };
                          if (Array.isArray(r.slots)) {
                            r.slots.forEach((s: any) => {
                              facesMap[s.brand] = (facesMap[s.brand] || 0) + (Number(s.width) || 1);
                            });
                          }
                          return (
                            <div key={rIdx} className="space-y-1">
                              <span className="text-[10px] text-[var(--text-muted)] uppercase ov-tabular">
                                Shelf Row {r.row || rIdx + 1}
                              </span>
                              <div className="flex gap-1">
                                {Object.entries(facesMap).map(([brand, cnt]) => (
                                  <div
                                    key={brand}
                                    style={{
                                      backgroundColor: BRAND_COLORS[brand] || '#0066FF',
                                      flex: Math.max(1, Number(cnt) || 1)
                                    }}
                                    className="px-2 py-1 rounded-[5px] text-[10px] font-bold text-white text-center truncate ov-tabular"
                                  >
                                    {brand} ({cnt})
                                  </div>
                                ))}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {Object.entries(selectedPlanogram.brand_totals_json || {}).map(([b, cnt]) => (
                      <span
                        key={b}
                        style={{ backgroundColor: BRAND_COLORS[b] || '#0066FF' }}
                        className="px-3 py-1.5 rounded-[8px] text-xs font-bold text-white ov-tabular"
                      >
                        {b}: {cnt} facings
                      </span>
                    ))}
                  </div>
                )}

                {selectedPlanogram.sku_requirements_json &&
                  selectedPlanogram.sku_requirements_json.length > 0 && (
                    <div className="pt-3 border-t border-[#D5E2F2] dark:border-[#104878] space-y-2">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[#0066FF] dark:text-[#00C8FF]">
                        Linked SKU Requirements ({selectedPlanogram.sku_requirements_json.length})
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {selectedPlanogram.sku_requirements_json.map((req, idx) => (
                          <span
                            key={`${req.sku_code}-${idx}`}
                            className="px-2.5 py-1 rounded-[8px] cockpit-surface-elevated text-[11px] text-[var(--text-primary)] ov-tabular"
                          >
                            {req.sku_code} {req.brand ? `· ${req.brand}` : ''} · {req.target_facings} faces
                            {req.mandatory ? ' · Mandatory' : ''}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
              </div>

              {/* Governance Metadata & Contextual Request CTA */}
              <div className="rounded-[16px] cockpit-panel p-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs flex-1">
                  <div>
                    <span className="text-[10px] uppercase text-[var(--text-muted)] block">Planogram ID</span>
                    <span className="font-mono text-[var(--text-primary)] truncate block">
                      {selectedPlanogram.planogram_id}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-[var(--text-muted)] block">Applicable Outlet</span>
                    <span className="text-[var(--text-primary)] font-semibold">
                      {selectedPlanogram.cust_name} (SAP {selectedPlanogram.sap_code})
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-[var(--text-muted)] block">Lifecycle / Window</span>
                    <span className="text-emerald-600 dark:text-[#22C55E] font-semibold uppercase block">
                      {selectedPlanogram.status} · v{selectedPlanogram.version}
                    </span>
                    <span className="text-[10px] text-[var(--text-muted)] ov-tabular">
                      {selectedPlanogram.effective_from
                        ? `From ${formatDateOnly(selectedPlanogram.effective_from)}`
                        : 'Effective window N/A'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[10px] uppercase text-[var(--text-muted)] block">Approval / Audit</span>
                    <span className="text-[var(--text-primary)] block truncate">
                      {selectedPlanogram.approved_by || selectedPlanogram.updated_by || 'N/A'}
                    </span>
                    <span className="text-[10px] text-[var(--text-muted)] ov-tabular">
                      {selectedPlanogram.approved_at
                        ? formatDateOnly(selectedPlanogram.approved_at)
                        : formatDateOnly(selectedPlanogram.updated_at || selectedPlanogram.created_at)}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const p = selectedPlanogram;
                    setSelectedPlanogram(null);
                    onRequestPlanogramChange({
                      type: 'Planogram Change',
                      outletSapCode: p.sap_code,
                      outletName: p.cust_name,
                      priority: 'High',
                      description: `Planogram change requested for ${p.cust_name} (SAP ${p.sap_code}) · ${p.category} · Planogram ${p.planogram_id} v${p.version}.`,
                      planogramRef: {
                        planogramId: p.planogram_id,
                        version: p.version,
                        category: p.category
                      }
                    });
                  }}
                  className="min-h-[46px] px-4 rounded-[14px] btn-electric-blue font-heading text-sm font-bold uppercase tracking-wider flex items-center justify-center gap-2 shrink-0 cursor-pointer"
                >
                  <FileEdit size={16} />
                  <span>Request Planogram Change</span>
                </button>
              </div>

              {/* Version History Timeline for Same Outlet + Category */}
              {selectedVersionHistory.length > 0 && (
                <div className="rounded-[16px] cockpit-panel p-4 space-y-2.5">
                  <div className="flex items-center gap-2">
                    <History size={15} className="text-[#0066FF] dark:text-[#00C8FF]" />
                    <h4 className="font-heading text-sm font-bold uppercase tracking-wider text-[var(--text-primary)]">
                      Version History ({selectedVersionHistory.length})
                    </h4>
                  </div>
                  <div className="space-y-1.5">
                    {selectedVersionHistory.map((ver) => {
                      const isCurrent = ver.planogram_id === selectedPlanogram.planogram_id;
                      return (
                        <button
                          key={`${ver.planogram_id}-hist`}
                          type="button"
                          onClick={() => openPlanogram(ver)}
                          className={`w-full rounded-[10px] px-3 py-2 text-left flex flex-wrap items-center justify-between gap-2 border cursor-pointer ${
                            isCurrent
                              ? 'bg-[#0066FF]/12 dark:bg-[#0066FF]/15 border-[#008DFF] text-[var(--text-primary)]'
                              : 'cockpit-surface-elevated text-[var(--text-secondary)] hover:border-[#008DFF]/50'
                          }`}
                        >
                          <div className="flex items-center gap-2 text-xs">
                            <span className="font-mono font-bold">v{ver.version}</span>
                            <span className="uppercase text-[10px] font-bold px-1.5 py-0.5 rounded bg-black/5 dark:bg-[#020D1F] border border-[#D5E2F2] dark:border-[#104878]">
                              {ver.status}
                            </span>
                            <span className="font-mono text-[11px]">{ver.planogram_id}</span>
                            {ver.change_request_id && (
                              <span className="text-[10px] text-[#0066FF] dark:text-[#00C8FF]">
                                Req: {ver.change_request_id}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-3 text-[11px] text-[var(--text-muted)] ov-tabular">
                            <span>{ver.total_faces} faces</span>
                            <span className="inline-flex items-center gap-1">
                              <Clock size={11} />
                              {ver.superseded_at
                                ? `Superseded ${formatDateOnly(ver.superseded_at)}`
                                : formatDateOnly(ver.updated_at || ver.created_at)}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* SUPERVISOR CREATE / NEW VERSION MODAL */}
      {isSupervisor && showCreateModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/45 dark:bg-[#020D1F]/90 backdrop-blur-md flex items-center justify-center p-4">
          <div className="w-full max-w-2xl max-h-[90dvh] overflow-y-auto cockpit-panel rounded-[20px] p-5 space-y-4">
            <div className="flex items-center justify-between gap-2 border-b border-[#D5E2F2] dark:border-[#104878] pb-3">
              <div>
                <p className="text-[10px] font-bold uppercase tracking-wider text-[#0066FF] dark:text-[#00C8FF]">
                  SUPERVISOR PLANOGRAM AUTHORING
                </p>
                <h3 className="font-heading text-xl font-bold uppercase text-[var(--text-primary)]">
                  Create Draft Planogram Version
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="min-h-[38px] min-w-[38px] rounded-[10px] cockpit-surface-elevated flex items-center justify-center text-[var(--text-primary)] cursor-pointer"
              >
                <X size={16} />
              </button>
            </div>

            {createError && (
              <div className="rounded-[12px] bg-[#FF3B5C]/12 border border-[#FF3B5C]/40 px-3 py-2 text-xs text-[#FF3B5C] flex items-center gap-2">
                <AlertCircle size={14} className="shrink-0" />
                <span>{createError}</span>
              </div>
            )}

            <form onSubmit={handleCreateSubmit} className="space-y-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label className="text-[10px] font-bold uppercase text-[var(--text-muted)] block mb-1">
                    Select Outlet
                  </label>
                  <select
                    value={draftSapCode}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDraftSapCode(val);
                      const found = assignedOutlets.find((o) => o.code === val);
                      if (found) setDraftCustName(found.name);
                    }}
                    className="w-full min-h-[42px] rounded-[12px] cockpit-surface-elevated px-3 text-xs font-semibold text-[var(--text-primary)]"
                  >
                    <option value="">-- Choose Assigned Outlet --</option>
                    {assignedOutlets.map((o) => (
                      <option key={o.id} value={o.code || o.id}>
                        {o.name} (SAP {o.code})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="text-[10px] font-bold uppercase text-[var(--text-muted)] block mb-1">
                    Category
                  </label>
                  <select
                    value={draftCategory}
                    onChange={(e) => setDraftCategory(e.target.value as CategoryType)}
                    className="w-full min-h-[42px] rounded-[12px] cockpit-surface-elevated px-3 text-xs font-semibold text-[var(--text-primary)]"
                  >
                    {CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="text-[10px] font-bold uppercase text-[var(--text-muted)] block mb-1">
                    Target SOS % (Optional)
                  </label>
                  <input
                    type="number"
                    min={0}
                    max={100}
                    step="0.5"
                    value={draftTargetSos}
                    onChange={(e) => setDraftTargetSos(e.target.value)}
                    placeholder="e.g. 45"
                    className="w-full min-h-[40px] rounded-[12px] cockpit-surface-elevated px-3 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold uppercase text-[var(--text-muted)] block mb-1">
                    Effective From
                  </label>
                  <input
                    type="date"
                    value={draftEffectiveFrom}
                    onChange={(e) => setDraftEffectiveFrom(e.target.value)}
                    className="w-full min-h-[40px] rounded-[12px] cockpit-surface-elevated px-3 text-xs text-[var(--text-primary)]"
                  />
                </div>
                <div>
                  <label className="text-[10px] font-bold uppercase text-[var(--text-muted)] block mb-1">
                    Change Request ID (Optional)
                  </label>
                  <input
                    type="text"
                    value={draftChangeReqId}
                    onChange={(e) => setDraftChangeReqId(e.target.value)}
                    placeholder="REQ-..."
                    className="w-full min-h-[40px] rounded-[12px] cockpit-surface-elevated px-3 text-xs font-mono text-[var(--text-primary)]"
                  />
                </div>
              </div>

              {/* Shelf Row Facing Builder */}
              <div className="cockpit-surface-elevated rounded-[14px] p-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#0066FF] dark:text-[#00C8FF]">
                    Bay 1 Shelf Row Brand Facings
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setDraftRows((prev) => [...prev, { row: prev.length + 1, faces: {} }])
                    }
                    className="text-[11px] font-bold text-[#0066FF] dark:text-[#00C8FF] hover:underline cursor-pointer"
                  >
                    + Add Row
                  </button>
                </div>

                {draftRows.map((rowObj, rIdx) => (
                  <div
                    key={rIdx}
                    className="rounded-[10px] cockpit-panel p-2.5 space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-bold text-[var(--text-primary)]">
                        Shelf Row {rIdx + 1}
                      </span>
                      {draftRows.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setDraftRows((prev) => prev.filter((_, idx) => idx !== rIdx))
                          }
                          className="text-[10px] text-[#FF3B5C] hover:underline cursor-pointer"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                      {categoryBrands.map((brand) => (
                        <label
                          key={brand}
                          className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-secondary)]"
                        >
                          <span className="truncate font-semibold">{brand}</span>
                          <input
                            type="number"
                            min={0}
                            max={50}
                            value={rowObj.faces[brand] ?? ''}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              setDraftRows((prev) =>
                                prev.map((r, i) =>
                                  i === rIdx
                                    ? {
                                        ...r,
                                        faces: {
                                          ...r.faces,
                                          [brand]: Number.isFinite(val) && val > 0 ? val : 0
                                        }
                                      }
                                    : r
                                )
                              );
                            }}
                            placeholder="0"
                            className="w-16 min-h-[32px] rounded-[8px] cockpit-surface-elevated px-2 text-xs text-right font-mono text-[var(--text-primary)]"
                          />
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              <div>
                <label className="text-[10px] font-bold uppercase text-[var(--text-muted)] block mb-1">
                  Governance Notes
                </label>
                <textarea
                  value={draftNotes}
                  onChange={(e) => setDraftNotes(e.target.value)}
                  rows={2}
                  placeholder="Reason for planogram creation or revision..."
                  className="w-full rounded-[12px] cockpit-surface-elevated px-3 py-2 text-xs text-[var(--text-primary)]"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="min-h-[42px] px-4 rounded-[12px] cockpit-surface-elevated text-xs font-bold uppercase text-[var(--text-secondary)] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isCreating}
                  className="min-h-[42px] px-5 rounded-[12px] btn-electric-blue font-heading text-sm font-bold uppercase tracking-wider inline-flex items-center gap-2 cursor-pointer disabled:opacity-60"
                >
                  {isCreating && <Loader2 size={14} className="animate-spin" />}
                  <span>Save Draft Version</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
