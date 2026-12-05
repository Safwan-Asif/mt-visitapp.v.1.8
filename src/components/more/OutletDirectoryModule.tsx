import React, { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  BarChart3,
  Check,
  ChevronRight,
  ClipboardList,
  Copy,
  FileEdit,
  Images,
  MapPin,
  Search,
  Store,
  Users
} from 'lucide-react';
import { CategoryAuditRecord, FieldRequestPrefill, Outlet, isSupervisorRole } from '../../types';
import {
  LivePjpDataset,
  matchesExecutiveIdentity
} from '../../services/pjpService';
import { normalizeSapCode } from '../../services/planogramService';
import {
  formatKpiNumber,
  isConfirmedCategoryAudit
} from '../../services/auditPersistenceService';
import { useAuditPersistence } from '../../context/AuditPersistenceContext';
import { getDohaDateKey } from '../../utils/dohaTime';
import { sanitizeUrlQueryValue } from '../../routing/routeConfig';
import { MoreSubViewHeader, formatDateOnly } from './MoreSharedUI';

export interface DirectoryOutletProfile {
  outlet: Outlet;
  sapCode: string;
  customerName: string;
  account: string;
  branch: string;
  area: string;
  channel: string;
  latitude: number | null;
  longitude: number | null;
  status: string;
  lastVisitDate: string;
  totalRecordedVisits: number;
  lastSosPct: number | null;
  lastPlanogramPct: number | null;
  visitFrequency: string;
  assignedExecutive: string;
  assignedRepId: string;
}

interface OutletDirectoryModuleProps {
  executiveName: string;
  executiveRepId?: string;
  executiveRole?: string;
  assignedOutlets: Outlet[];
  livePjpDataset: LivePjpDataset;
  audits: Record<string, CategoryAuditRecord>;
  onViewOutletAnalytics: (outlet: Outlet) => void;
  onViewVisitLogs: (outletName: string) => void;
  onViewGallery: (outletName: string) => void;
  onViewOnMap: (outlet: Outlet) => void;
  onRequestInfoCorrection?: (prefill: FieldRequestPrefill) => void;
  onBack: () => void;
}

export const OutletDirectoryModule: React.FC<OutletDirectoryModuleProps> = ({
  executiveName,
  executiveRepId,
  executiveRole,
  assignedOutlets,
  livePjpDataset,
  audits,
  onViewOutletAnalytics,
  onViewVisitLogs,
  onViewGallery,
  onViewOnMap,
  onRequestInfoCorrection,
  onBack
}) => {
  const isSupervisor = isSupervisorRole(executiveRole);
  const persistence = useAuditPersistence();
  const [searchParams, setSearchParams] = useSearchParams();
  const [searchQuery, setSearchQuery] = useState(() =>
    sanitizeUrlQueryValue(searchParams.get('q'))
  );
  const [accountFilter, setAccountFilter] = useState(() =>
    sanitizeUrlQueryValue(searchParams.get('account')) || 'All'
  );
  const [areaFilter, setAreaFilter] = useState(() =>
    sanitizeUrlQueryValue(searchParams.get('area')) || 'All'
  );
  const [execFilter, setExecFilter] = useState(() =>
    sanitizeUrlQueryValue(searchParams.get('exec')) || 'All'
  );
  const [selectedProfile, setSelectedProfile] = useState<DirectoryOutletProfile | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  useEffect(() => {
    const desired = new URLSearchParams();
    const safeQ = sanitizeUrlQueryValue(searchQuery);
    if (safeQ) desired.set('q', safeQ);
    if (accountFilter && accountFilter !== 'All') desired.set('account', sanitizeUrlQueryValue(accountFilter));
    if (areaFilter && areaFilter !== 'All') desired.set('area', sanitizeUrlQueryValue(areaFilter));
    if (isSupervisor && execFilter && execFilter !== 'All') desired.set('exec', sanitizeUrlQueryValue(execFilter));
    const nextStr = desired.toString();
    if (nextStr !== searchParams.toString()) {
      setSearchParams(desired, { replace: true });
    }
  }, [searchQuery, accountFilter, areaFilter, execFilter, isSupervisor, searchParams, setSearchParams]);

  const enrichedOutlets = useMemo<DirectoryOutletProfile[]>(() => {
    const todayDate = getDohaDateKey();

    const cmBySap = new Map(
      (livePjpDataset.customerMaster || [])
        .filter((cm) => cm.sapCode)
        .map((cm) => [normalizeSapCode(cm.sapCode), cm])
    );

    // 1. Verified Google Sheets V2 visits & confirmed category audits by SAP / outletId
    const lastV2VisitBySap = new Map<string, string>();
    const visitDatesBySap = new Map<string, Set<string>>();
    for (const v of persistence.visits) {
      const sap = normalizeSapCode(v.sapCode);
      if (!sap || !v.date) continue;
      const prev = lastV2VisitBySap.get(sap);
      if (!prev || v.date > prev) lastV2VisitBySap.set(sap, v.date);
      const set = visitDatesBySap.get(sap) || new Set<string>();
      set.add(v.date);
      visitDatesBySap.set(sap, set);
    }

    const auditsBySap = new Map<string, typeof persistence.historicalAudits>();
    for (const a of persistence.historicalAudits) {
      if (!isConfirmedCategoryAudit(a, persistence.unsyncedDrafts)) continue;
      const sap = normalizeSapCode(a.sapCode);
      if (!sap) continue;
      const list = auditsBySap.get(sap) || [];
      list.push(a);
      auditsBySap.set(sap, list);
      if (a.date) {
        const prev = lastV2VisitBySap.get(sap);
        if (!prev || a.date > prev) lastV2VisitBySap.set(sap, a.date);
        const set = visitDatesBySap.get(sap) || new Set<string>();
        set.add(a.date);
        visitDatesBySap.set(sap, set);
      }
    }

    // 2. Sheet 2 historical fallback
    const lastS2BySap = new Map<string, string>();
    (livePjpDataset.sheet2Visits || []).forEach((v) => {
      const sap = normalizeSapCode(v.sapCode);
      if (!sap || !v.date) return;
      const prev = lastS2BySap.get(sap);
      if (!prev || v.date > prev) lastS2BySap.set(sap, v.date);
      const set = visitDatesBySap.get(sap) || new Set<string>();
      set.add(v.date);
      visitDatesBySap.set(sap, set);
    });

    // 3. Assigned executive mapping by SAP (from Executive_Assignments, PJP_Schedule, and masterOutlets)
    const assignedExecBySap = new Map<string, { name: string; repId: string }>();
    const allAssigns = (livePjpDataset.assignments || []).filter((a) => a.isActive);
    const months = Array.from(new Set(allAssigns.map((a) => a.month).filter(Boolean))).sort();
    const latestMonth = months.length > 0 ? months[months.length - 1] : '';
    const activeAssigns = latestMonth ? allAssigns.filter((a) => a.month === latestMonth) : allAssigns;
    activeAssigns.forEach((a) => {
      const sap = normalizeSapCode(a.sapCode);
      if (sap && (a.executive || a.repId) && !assignedExecBySap.has(sap)) {
        assignedExecBySap.set(sap, {
          name: a.executive || a.repId,
          repId: a.repId || ''
        });
      }
    });
    (livePjpDataset.scheduleRows || []).forEach((sr) => {
      const sap = normalizeSapCode(sr.sapCode);
      if (sap && (sr.executive || sr.repId) && !assignedExecBySap.has(sap)) {
        assignedExecBySap.set(sap, {
          name: sr.executive || sr.repId,
          repId: sr.repId || ''
        });
      }
    });
    (livePjpDataset.masterOutlets || []).forEach((m) => {
      const sap = normalizeSapCode(m.code);
      if (sap && (m.executive || m.repId) && !assignedExecBySap.has(sap)) {
        assignedExecBySap.set(sap, {
          name: m.executive || m.repId || '',
          repId: m.repId || ''
        });
      }
    });

    const schedFreqBySap = new Map<string, number>();
    (livePjpDataset.scheduleRows || [])
      .filter((sr) =>
        isSupervisor
          ? true
          : matchesExecutiveIdentity(sr.executive, sr.repId, executiveName, executiveRepId)
      )
      .forEach((sr) => {
        const sap = normalizeSapCode(sr.sapCode);
        if (!sap) return;
        schedFreqBySap.set(sap, (schedFreqBySap.get(sap) || 0) + 1);
      });

    return assignedOutlets.map((o) => {
      const sap = normalizeSapCode(o.code);
      const cm = sap ? cmBySap.get(sap) : undefined;
      const areaFromAddr = o.address ? o.address.split(',')[0].trim() : '';

      // Confirmed today's audits (strictly excluding unsynced local drafts)
      const confirmedLocalDates = Object.values(audits)
        .filter((a) => {
          if (!isConfirmedCategoryAudit(a, persistence.unsyncedDrafts)) return false;
          return a.outletId === o.id || (sap && a.outletId === `out-sap-${sap}`);
        })
        .map((a) => (a.timestamp ? a.timestamp.slice(0, 10) : ''))
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
        .sort();

      const candidateDates = [
        confirmedLocalDates[confirmedLocalDates.length - 1] || '',
        (sap ? lastV2VisitBySap.get(sap) : '') || '',
        (sap ? lastS2BySap.get(sap) : '') || ''
      ]
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
        .sort();

      const lastVisitDate = candidateDates[candidateDates.length - 1] || '';

      // Compute latest verified SOS & Planogram from the most recent audited date for this outlet
      const outletHistAudits = sap ? auditsBySap.get(sap) || [] : [];
      const latestAuditDate = outletHistAudits.reduce(
        (max, a) => (a.date && a.date > max ? a.date : max),
        ''
      );
      const latestDateAudits = latestAuditDate
        ? outletHistAudits.filter((a) => a.date === latestAuditDate)
        : [];
      const sosVals = latestDateAudits
        .map((a) => a.shareOfShelfPct ?? a.primarySharePct)
        .filter((v): v is number => v !== undefined && v !== null && Number.isFinite(v));
      const pgVals = latestDateAudits
        .map((a) =>
          a.planogramCompliance?.hasPlanogram &&
          String(a.planogramCompliance.overallStatus || '').toUpperCase() !== 'NO_PLANOGRAM'
            ? a.planogramCompliance.overallScore
            : null
        )
        .filter((v): v is number => v !== null && Number.isFinite(v));

      const lastSosPct =
        sosVals.length > 0
          ? Math.round(sosVals.reduce((a, b) => a + b, 0) / sosVals.length)
          : null;
      const lastPlanogramPct =
        pgVals.length > 0
          ? Math.round(pgVals.reduce((a, b) => a + b, 0) / pgVals.length)
          : null;

      // Determine verified today visit status
      const todayConfirmedCats = new Set(
        outletHistAudits.filter((a) => a.date === todayDate).map((a) => a.category)
      );
      const verifiedStatus =
        todayConfirmedCats.size >= 3
          ? 'Completed'
          : todayConfirmedCats.size > 0
          ? 'In Progress'
          : cm?.status || 'Active';

      const scheduledCount = sap ? schedFreqBySap.get(sap) || 0 : 0;
      const visitFrequency =
        scheduledCount > 0 ? `${scheduledCount}× / PJP cycle` : 'Assigned Active';
      const assignedInfo = sap ? assignedExecBySap.get(sap) : undefined;
      const totalRecordedVisits = sap ? visitDatesBySap.get(sap)?.size || 0 : 0;

      return {
        outlet: o,
        sapCode: cm?.sapCode || o.code || 'N/A',
        customerName: cm?.custName || o.name,
        account: cm?.account || o.account || o.name.split(' - ')[0] || 'Modern Trade',
        branch: cm?.branch || o.branch || 'Doha',
        area: cm?.area || areaFromAddr || o.branch || 'Doha',
        channel: cm?.channel || 'Hypermarket',
        latitude: cm?.latitude ?? o.latitude ?? null,
        longitude: cm?.longitude ?? o.longitude ?? null,
        status: verifiedStatus,
        lastVisitDate,
        totalRecordedVisits,
        lastSosPct,
        lastPlanogramPct,
        visitFrequency,
        assignedExecutive: assignedInfo?.name || (isSupervisor ? 'Unassigned' : executiveName),
        assignedRepId: assignedInfo?.repId || (isSupervisor ? '' : executiveRepId || '')
      };
    });
  }, [
    assignedOutlets,
    livePjpDataset,
    audits,
    executiveName,
    executiveRepId,
    isSupervisor,
    persistence.visits,
    persistence.historicalAudits,
    persistence.unsyncedDrafts
  ]);

  const accounts = useMemo(
    () => Array.from(new Set(enrichedOutlets.map((p) => p.account).filter(Boolean))).sort(),
    [enrichedOutlets]
  );
  const areas = useMemo(
    () => Array.from(new Set(enrichedOutlets.map((p) => p.area).filter(Boolean))).sort(),
    [enrichedOutlets]
  );
  const executivesList = useMemo(
    () =>
      Array.from(
        new Set(
          enrichedOutlets
            .map((p) => p.assignedExecutive)
            .filter((n) => Boolean(n && n !== 'Unassigned'))
        )
      ).sort(),
    [enrichedOutlets]
  );

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enrichedOutlets.filter((p) => {
      if (accountFilter !== 'All' && p.account !== accountFilter) return false;
      if (areaFilter !== 'All' && p.area !== areaFilter) return false;
      if (isSupervisor && execFilter !== 'All' && p.assignedExecutive !== execFilter) return false;
      if (!q) return true;
      return (
        p.customerName.toLowerCase().includes(q) ||
        p.sapCode.toLowerCase().includes(q) ||
        p.account.toLowerCase().includes(q) ||
        p.area.toLowerCase().includes(q) ||
        p.branch.toLowerCase().includes(q) ||
        p.assignedExecutive.toLowerCase().includes(q)
      );
    });
  }, [enrichedOutlets, accountFilter, areaFilter, execFilter, isSupervisor, searchQuery]);

  const handleCopy = (label: string, text: string) => {
    try {
      navigator.clipboard.writeText(text);
      setCopiedKey(label);
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <MoreSubViewHeader
        eyebrow={isSupervisor ? 'FIELD OPERATIONS / TEAM MASTER' : 'FIELD OPERATIONS / MASTER'}
        title="OUTLET DIRECTORY"
        subtitle={`${filtered.length} of ${enrichedOutlets.length} ${
          isSupervisor ? 'team master outlets' : 'assigned outlets'
        } · Read-only master`}
        onBack={() => (selectedProfile ? setSelectedProfile(null) : onBack())}
      />

      {selectedProfile ? (
        <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4 pb-28 md:pb-8">
          <div className="max-w-4xl mx-auto space-y-4">
            <div className="cockpit-panel rounded-[16px] p-4 md:p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-[#0066FF]/15 border border-[#008DFF]/40 text-[10px] font-bold uppercase tracking-wider text-[#0066FF] dark:text-[#00C8FF]">
                    {selectedProfile.account} · {selectedProfile.channel}
                  </span>
                  <h2 className="font-heading text-2xl font-extrabold uppercase tracking-wide text-[var(--text-primary)] leading-tight">
                    {selectedProfile.customerName}
                  </h2>
                  <p className="text-xs text-[var(--text-secondary)]">
                    {selectedProfile.branch} · {selectedProfile.area}
                  </p>
                </div>
                <span className="px-2.5 py-1 rounded-full bg-[#22C55E]/15 border border-[#22C55E]/40 text-[11px] font-semibold text-emerald-700 dark:text-[#22C55E] shrink-0">
                  {selectedProfile.status}
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                {[
                  { label: 'SAP Code', value: selectedProfile.sapCode, mono: true },
                  { label: 'Customer Name', value: selectedProfile.customerName },
                  { label: 'Account', value: selectedProfile.account },
                  { label: 'Branch', value: selectedProfile.branch },
                  { label: 'Area', value: selectedProfile.area },
                  { label: 'Channel', value: selectedProfile.channel },
                  { label: 'Visit Frequency', value: selectedProfile.visitFrequency },
                  {
                    label: 'Assigned Executive',
                    value: selectedProfile.assignedRepId
                      ? `${selectedProfile.assignedExecutive} (${selectedProfile.assignedRepId})`
                      : selectedProfile.assignedExecutive
                  },
                  {
                    label: 'Recorded Visits',
                    value:
                      selectedProfile.totalRecordedVisits > 0
                        ? `${selectedProfile.totalRecordedVisits} visit${
                            selectedProfile.totalRecordedVisits === 1 ? '' : 's'
                          }`
                        : '0 visits',
                    mono: true
                  },
                  {
                    label: 'Last Visit Date',
                    value: selectedProfile.lastVisitDate
                      ? formatDateOnly(selectedProfile.lastVisitDate)
                      : 'N/A'
                  },
                  {
                    label: 'Last Verified SOS / PG',
                    value: `${formatKpiNumber(selectedProfile.lastSosPct, '%')} / ${formatKpiNumber(
                      selectedProfile.lastPlanogramPct,
                      '%'
                    )}`,
                    mono: true
                  },
                  {
                    label: 'Coordinates',
                    value:
                      selectedProfile.latitude !== null && selectedProfile.longitude !== null
                        ? `${selectedProfile.latitude.toFixed(5)}, ${selectedProfile.longitude.toFixed(5)}`
                        : 'N/A',
                    mono: true
                  }
                ].map((field) => (
                  <div
                    key={field.label}
                    className="cockpit-surface-elevated rounded-[12px] p-2.5 space-y-0.5"
                  >
                    <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                      {field.label}
                    </p>
                    <div className="flex items-center justify-between gap-1.5">
                      <p
                        className={`text-xs font-semibold text-[var(--text-primary)] truncate ${
                          field.mono ? 'font-mono ov-tabular' : ''
                        }`}
                      >
                        {field.value}
                      </p>
                      {(field.label === 'SAP Code' || field.label === 'Coordinates') &&
                        field.value !== 'N/A' && (
                          <button
                            type="button"
                            onClick={() => handleCopy(field.label, field.value)}
                            className="text-[#0066FF] dark:text-[#00C8FF] shrink-0 cursor-pointer"
                            title={`Copy ${field.label}`}
                          >
                            {copiedKey === field.label ? <Check size={13} /> : <Copy size={13} />}
                          </button>
                        )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* QUICK ACTIONS */}
            <div className="cockpit-panel rounded-[16px] p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <p className="font-heading text-sm font-bold uppercase tracking-wider text-[var(--text-secondary)]">
                  Quick Actions
                </p>
                <span className="text-[10px] font-semibold text-[var(--text-muted)]">
                  Master data is read-only in app
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() => onViewOutletAnalytics(selectedProfile.outlet)}
                  className="min-h-[46px] px-4 rounded-[14px] btn-electric-blue font-heading text-sm font-bold uppercase tracking-wider flex items-center justify-between cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <BarChart3 size={16} />
                    View Outlet Analytics
                  </span>
                  <ChevronRight size={16} />
                </button>
                <button
                  type="button"
                  onClick={() => onViewOnMap(selectedProfile.outlet)}
                  className="min-h-[46px] px-4 rounded-[14px] cockpit-surface-elevated hover:border-[#008DFF] font-heading text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] flex items-center justify-between cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <MapPin size={16} className="text-[#00C8FF]" />
                    View on Map
                  </span>
                  <ChevronRight size={16} />
                </button>
                <button
                  type="button"
                  onClick={() => onViewVisitLogs(selectedProfile.outlet.name)}
                  className="min-h-[46px] px-4 rounded-[14px] cockpit-surface-elevated hover:border-[#008DFF] font-heading text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] flex items-center justify-between cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <ClipboardList size={16} className="text-indigo-400" />
                    View Visit Logs
                  </span>
                  <ChevronRight size={16} />
                </button>
                <button
                  type="button"
                  onClick={() => onViewGallery(selectedProfile.outlet.name)}
                  className="min-h-[46px] px-4 rounded-[14px] cockpit-surface-elevated hover:border-[#008DFF] font-heading text-sm font-bold uppercase tracking-wider text-[var(--text-primary)] flex items-center justify-between cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <Images size={16} className="text-sky-400" />
                    View Gallery
                  </span>
                  <ChevronRight size={16} />
                </button>
                {onRequestInfoCorrection && (
                  <button
                    type="button"
                    onClick={() =>
                      onRequestInfoCorrection({
                        type: 'Outlet Information Correction',
                        outletId: selectedProfile.outlet.id,
                        outletSapCode:
                          selectedProfile.sapCode !== 'N/A' ? selectedProfile.sapCode : undefined,
                        outletName: selectedProfile.customerName,
                        priority: 'Normal',
                        description: `Outlet master correction for ${selectedProfile.customerName} (SAP ${selectedProfile.sapCode}): `,
                        nonce: Date.now()
                      })
                    }
                    className="sm:col-span-2 min-h-[46px] px-4 rounded-[14px] cockpit-surface-elevated border-amber-500/35 hover:border-amber-400 font-heading text-sm font-bold uppercase tracking-wider text-amber-700 dark:text-[#FFB800] flex items-center justify-between cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <FileEdit size={16} />
                      Request Outlet Info Correction
                    </span>
                    <ChevronRight size={16} />
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4 pb-28 md:pb-8">
          <div className="max-w-6xl mx-auto space-y-3.5">
            <div className={`grid grid-cols-1 ${isSupervisor ? 'md:grid-cols-4' : 'md:grid-cols-3'} gap-2.5`}>
              <div className="relative md:col-span-1">
                <Search
                  size={15}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search outlet name, SAP, account, area..."
                  className="w-full min-h-[44px] pl-10 pr-4 rounded-[14px] cockpit-surface-elevated text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[#008DFF]"
                />
              </div>

              <select
                value={accountFilter}
                onChange={(e) => setAccountFilter(e.target.value)}
                className="min-h-[44px] rounded-[14px] cockpit-surface-elevated px-3 text-xs font-semibold text-[var(--text-primary)]"
              >
                <option value="All">All Accounts ({accounts.length})</option>
                {accounts.map((a) => (
                  <option key={a} value={a}>
                    {a}
                  </option>
                ))}
              </select>

              <select
                value={areaFilter}
                onChange={(e) => setAreaFilter(e.target.value)}
                className="min-h-[44px] rounded-[14px] cockpit-surface-elevated px-3 text-xs font-semibold text-[var(--text-primary)]"
              >
                <option value="All">All Areas ({areas.length})</option>
                {areas.map((ar) => (
                  <option key={ar} value={ar}>
                    {ar}
                  </option>
                ))}
              </select>

              {isSupervisor && (
                <div className="relative">
                  <Users
                    size={14}
                    className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none"
                  />
                  <select
                    value={execFilter}
                    onChange={(e) => setExecFilter(e.target.value)}
                    aria-label="Filter by assigned executive"
                    className="w-full min-h-[44px] rounded-[14px] cockpit-surface-elevated pl-8 pr-3 text-xs font-semibold text-[var(--text-primary)]"
                  >
                    <option value="All">All Team Executives ({executivesList.length})</option>
                    {executivesList.map((ex) => (
                      <option key={ex} value={ex}>
                        {ex}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>

            {filtered.length === 0 ? (
              <div className="cockpit-panel rounded-[16px] p-8 text-center space-y-2">
                <Store size={24} className="mx-auto text-[#0066FF] dark:text-[#00C8FF]" />
                <p className="font-heading text-lg font-bold uppercase text-[var(--text-primary)]">
                  No Assigned Outlets Match
                </p>
                <p className="text-xs text-[var(--text-secondary)]">
                  Try clearing your search query or account/area filters.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {filtered.map((item) => (
                  <button
                    key={item.outlet.id}
                    type="button"
                    onClick={() => setSelectedProfile(item)}
                    className="cockpit-panel rounded-[15px] p-3.5 text-left hover:border-[#008DFF] transition-all cursor-pointer active:scale-[0.99] flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-[10px] font-bold px-2 py-0.5 rounded-[6px] bg-[#0066FF]/12 text-[#0066FF] dark:text-[#00C8FF] ov-tabular">
                          SAP {item.sapCode}
                        </span>
                        <span className="text-[10px] font-semibold uppercase text-[var(--text-muted)] truncate">
                          {item.account} · {item.area}
                        </span>
                      </div>
                      <p className="font-heading text-lg font-bold uppercase tracking-wide text-[var(--text-primary)] truncate leading-tight">
                        {item.customerName}
                      </p>
                      <p className="text-[11px] text-[var(--text-secondary)] truncate ov-tabular">
                        {item.branch} · Last visit:{' '}
                        {item.lastVisitDate ? formatDateOnly(item.lastVisitDate) : 'N/A'}
                        {item.lastSosPct !== null
                          ? ` · SOS ${formatKpiNumber(item.lastSosPct, '%')}`
                          : ''}
                      </p>
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <span className="px-2 py-0.5 rounded-full bg-[#22C55E]/15 text-[10px] font-semibold text-emerald-700 dark:text-[#22C55E]">
                        {item.status}
                      </span>
                      <ChevronRight size={16} className="text-[var(--text-muted)]" />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
