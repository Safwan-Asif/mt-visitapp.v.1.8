import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { CATEGORIES, CATEGORY_BRANDS } from '../../constants';
import { getComplianceStatusFromPct, normalizeBrandAlias } from '../../config/planogramConfig';
import { CategoryAuditRecord, CategoryType, Outlet } from '../../types';
import { useAuditPersistence } from '../../context/AuditPersistenceContext';
import { isConfirmedCategoryAudit } from '../../services/auditPersistenceService';
import { normalizeSapCode } from '../../services/planogramService';
import { SyncedSheet2CategoryAudit, SyncedSheet2Visit } from '../../services/pjpService';
import {
  buildExecutivePjpAnalytics,
  CategoryFilter,
  DataProvenance,
  normalizeAccountLabel,
  parseFlexiblePjpDate
} from '../../utils/homeAnalyticsData';
import {
  CalendarDateValue,
  compareCalendarDates,
  diffCalendarDaysInclusive,
  formatCompactCalendarDate,
  formatShortCalendarDate
} from '../WheelDateRangePicker';
import { sanitizeUrlQueryValue } from '../../routing/routeConfig';
import {
  AccountDonutSegment,
  AccountGroupSummary,
  CanonicalPlanogramSummary,
  HomeAnalyticsScreenProps,
  IntelligenceInsight,
  OverviewDrilldown,
  PeriodPreset,
  PlanogramStoreEntry,
  PosmMetricRow,
  ScheduleMetricsBundle,
  SosTrendPoint,
  TrajectoryPoint
} from './overviewTypes';

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function getWeekdayShort(year: number, month: number, day: number): string {
  return DAY_NAMES[new Date(year, month - 1, day).getDay()] || 'Mon';
}

export function getDohaGreetingAndDate(): { greeting: string; dateLabel: string } {
  try {
    const now = new Date();
    const hourStr = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Qatar',
      hour: '2-digit',
      hour12: false
    }).format(now);
    const hr = Number(hourStr);
    const greeting =
      hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening';
    const dateLabel = new Intl.DateTimeFormat('en-US', {
      timeZone: 'Asia/Qatar',
      weekday: 'long',
      day: 'numeric',
      month: 'short'
    }).format(now);
    return { greeting, dateLabel };
  } catch {
    const now = new Date();
    const hr = now.getHours();
    return {
      greeting: hr < 12 ? 'Good morning' : hr < 17 ? 'Good afternoon' : 'Good evening',
      dateLabel: now.toLocaleDateString('en-US', {
        weekday: 'long',
        day: 'numeric',
        month: 'short'
      })
    };
  }
}

function parseIsoCalDate(raw?: string | null): CalendarDateValue | null {
  if (!raw || !/^\d{4}-\d{2}-\d{2}$/.test(raw.trim())) return null;
  const [y, m, d] = raw.trim().split('-').map(Number);
  if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { year: y, month: m, day: d };
}

function formatCalDateIso(val: CalendarDateValue): string {
  return `${val.year}-${String(val.month).padStart(2, '0')}-${String(val.day).padStart(2, '0')}`;
}

export function useOverviewAnalytics(
  props: HomeAnalyticsScreenProps & { isDark: boolean }
) {
  const {
    executive,
    outlets,
    pjpVisits,
    masterOutlets = [],
    sheet2Visits = [],
    sheet2Audits = [],
    audits,
    planograms,
    selectedMapOutlet = null,
    isDark
  } = props;

  const [searchParams, setSearchParams] = useSearchParams();
  const hasInitialUrlFiltersRef = useRef<boolean>(
    Boolean(
      searchParams.get('period') ||
        searchParams.get('from') ||
        searchParams.get('to') ||
        searchParams.get('category') ||
        searchParams.get('account') ||
        searchParams.get('outlet')
    )
  );

  // Global Filter State (hydrated from URL search params when valid)
  const [periodPreset, setPeriodPreset] = useState<PeriodPreset>(() => {
    const p = searchParams.get('period');
    return p === 'today' || p === 'wtd' || p === 'mtd' || p === 'custom' ? p : 'mtd';
  });
  const [fromDate, setFromDate] = useState<CalendarDateValue>(() => {
    return parseIsoCalDate(searchParams.get('from')) || { year: 2026, month: 10, day: 1 };
  });
  const [toDate, setToDate] = useState<CalendarDateValue>(() => {
    return parseIsoCalDate(searchParams.get('to')) || { year: 2026, month: 10, day: 17 };
  });
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>(() => {
    const c = searchParams.get('category');
    return c === 'Flour' || c === 'Edible Oil' || c === 'Pasta' ? c : 'All';
  });
  const [accountFilter, setAccountFilter] = useState<string>(
    () => sanitizeUrlQueryValue(searchParams.get('account')) || 'All'
  );
  const [outletFilter, setOutletFilter] = useState<string>(
    () => sanitizeUrlQueryValue(searchParams.get('outlet')) || 'All'
  );
  const [selectedDay, setSelectedDay] = useState<number>(17);

  const persistence = useAuditPersistence();

  const mergedSheet2Visits = useMemo<SyncedSheet2Visit[]>(() => {
    const byKey = new Map<string, SyncedSheet2Visit>();
    (sheet2Visits || []).forEach((v) => {
      const key = `${v.date}::${normalizeSapCode(v.sapCode)}`;
      byKey.set(key, v);
    });
    (persistence.visits || []).forEach((v) => {
      const sap = normalizeSapCode(v.sapCode);
      if (!v.date || !sap) return;
      const key = `${v.date}::${sap}`;
      if (!byKey.has(key)) {
        byKey.set(key, {
          date: v.date,
          sapCode: v.sapCode,
          repId: v.repId,
          visitStatus: v.visitStatus
        });
      }
    });
    return Array.from(byKey.values());
  }, [sheet2Visits, persistence.visits]);

  const mergedSheet2Audits = useMemo<SyncedSheet2CategoryAudit[]>(() => {
    const byKey = new Map<string, SyncedSheet2CategoryAudit>();
    (sheet2Audits || []).forEach((a) => {
      const key = `${a.date}::${normalizeSapCode(a.sapCode)}::${a.category}`;
      byKey.set(key, a);
    });
    (persistence.historicalAudits || []).forEach((a) => {
      if (!isConfirmedCategoryAudit(a, persistence.unsyncedDrafts)) return;
      const sap = normalizeSapCode(a.sapCode);
      if (!a.date || !sap) return;
      const key = `${a.date}::${sap}::${a.category}`;
      if (!byKey.has(key)) {
        byKey.set(key, {
          date: a.date,
          sapCode: a.sapCode,
          category: a.category,
          shareOfShelfPct: Number(a.shareOfShelfPct || 0),
          planogramCompliancePct: Number(a.planogramCompliance?.overallScore || 0),
          oosSkuCount: Number(a.oosSkuCount ?? 0),
          needsReview: Boolean(a.needsReview),
          issuesSummary: a.discrepancyLog || ''
        });
      }
    });
    return Array.from(byKey.values());
  }, [sheet2Audits, persistence.historicalAudits, persistence.unsyncedDrafts]);

  // Base Analytics Engine (unified with persisted Sheets V2 history)
  const basePjpData = useMemo(
    () =>
      buildExecutivePjpAnalytics(
        executive?.name || '',
        outlets,
        pjpVisits,
        audits,
        1,
        executive?.repId,
        masterOutlets,
        mergedSheet2Visits,
        mergedSheet2Audits,
        planograms
      ),
    [
      executive?.name,
      executive?.repId,
      outlets,
      pjpVisits,
      audits,
      masterOutlets,
      mergedSheet2Visits,
      mergedSheet2Audits,
      planograms
    ]
  );

  const scheduleMeta = basePjpData.scheduleMeta;

  const defaultFromDate = useMemo<CalendarDateValue>(
    () => ({ year: scheduleMeta.year, month: scheduleMeta.month, day: 1 }),
    [scheduleMeta.year, scheduleMeta.month]
  );
  const defaultToDate = useMemo<CalendarDateValue>(
    () => ({
      year: scheduleMeta.year,
      month: scheduleMeta.month,
      day: scheduleMeta.cutoffDay
    }),
    [scheduleMeta.year, scheduleMeta.month, scheduleMeta.cutoffDay]
  );

  // Preset Range Builder anchored cleanly to scheduleMeta.cutoffDay
  const getDatesForPreset = (preset: PeriodPreset): {
    from: CalendarDateValue;
    to: CalendarDateValue;
  } => {
    const y = scheduleMeta.year;
    const m = scheduleMeta.month;
    const cutoff = scheduleMeta.cutoffDay;
    if (preset === 'today') {
      return {
        from: { year: y, month: m, day: cutoff },
        to: { year: y, month: m, day: cutoff }
      };
    }
    if (preset === 'wtd') {
      const dow = new Date(y, m - 1, cutoff).getDay(); // 0=Sun..6=Sat (Gulf workweek starts Sun)
      const startDay = Math.max(1, cutoff - dow);
      return {
        from: { year: y, month: m, day: startDay },
        to: { year: y, month: m, day: cutoff }
      };
    }
    return {
      from: { year: y, month: m, day: 1 },
      to: { year: y, month: m, day: cutoff }
    };
  };

  const applyPeriodPreset = (preset: PeriodPreset) => {
    setPeriodPreset(preset);
    if (preset !== 'custom') {
      const next = getDatesForPreset(preset);
      setFromDate(next.from);
      setToDate(next.to);
    }
  };

  // Sync default dates when executive changes or initial non-custom preset anchors to PJP cycle
  const prevExecNameRef = useRef<string | undefined>(executive?.name);
  useEffect(() => {
    const execChanged =
      prevExecNameRef.current !== undefined &&
      executive?.name !== undefined &&
      prevExecNameRef.current !== executive?.name;
    prevExecNameRef.current = executive?.name;

    if (execChanged) {
      setPeriodPreset('mtd');
      setFromDate({ year: scheduleMeta.year, month: scheduleMeta.month, day: 1 });
      setToDate({
        year: scheduleMeta.year,
        month: scheduleMeta.month,
        day: scheduleMeta.cutoffDay
      });
      setSelectedDay(scheduleMeta.cutoffDay);
      setAccountFilter('All');
      setOutletFilter('All');
      return;
    }

    setSelectedDay(scheduleMeta.cutoffDay);
    if (!hasInitialUrlFiltersRef.current || periodPreset !== 'custom') {
      const next = getDatesForPreset(periodPreset);
      setFromDate(next.from);
      setToDate(next.to);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [executive?.name, scheduleMeta.month, scheduleMeta.year, scheduleMeta.cutoffDay]);

  // Apply GeoIntel "More Details" scope automatically (once per selection nonce or URL ?outlet=sap-...)
  const lastAppliedMapNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!selectedMapOutlet) {
      lastAppliedMapNonceRef.current = null;
      return;
    }
    if (lastAppliedMapNonceRef.current === selectedMapOutlet.nonce) return;

    const targetName = selectedMapOutlet.name.toLowerCase();
    const matchedOutlet =
      basePjpData.allOutlets.find((o) => o.id === selectedMapOutlet.id) ||
      basePjpData.allOutlets.find(
        (o) =>
          o.name.toLowerCase().includes(targetName) ||
          targetName.includes(o.branch.toLowerCase())
      );

    if (matchedOutlet) {
      setAccountFilter(matchedOutlet.account);
      setOutletFilter(matchedOutlet.id);
      lastAppliedMapNonceRef.current = selectedMapOutlet.nonce;
    } else {
      const matchedAcct = basePjpData.accounts.find((g) =>
        targetName.includes(g.account.toLowerCase().split(' ')[0])
      );
      if (matchedAcct) {
        setAccountFilter(matchedAcct.account);
        setOutletFilter('All');
        lastAppliedMapNonceRef.current = selectedMapOutlet.nonce;
      }
    }
  }, [selectedMapOutlet, basePjpData.allOutlets, basePjpData.accounts]);

  // Keep Overview filters synced in URL search params
  useEffect(() => {
    const next = new URLSearchParams(searchParams);
    if (periodPreset !== 'mtd') next.set('period', periodPreset);
    else next.delete('period');
    if (periodPreset === 'custom') {
      next.set('from', formatCalDateIso(fromDate));
      next.set('to', formatCalDateIso(toDate));
    } else {
      next.delete('from');
      next.delete('to');
    }
    if (categoryFilter !== 'All') next.set('category', categoryFilter);
    else next.delete('category');
    if (accountFilter !== 'All') next.set('account', sanitizeUrlQueryValue(accountFilter));
    else next.delete('account');
    if (outletFilter !== 'All') next.set('outlet', sanitizeUrlQueryValue(outletFilter));
    else next.delete('outlet');

    if (next.toString() !== searchParams.toString()) {
      setSearchParams(next, { replace: true });
    }
  }, [
    periodPreset,
    fromDate,
    toDate,
    categoryFilter,
    accountFilter,
    outletFilter,
    searchParams,
    setSearchParams
  ]);

  // Expanded Visual Intelligence multi-color palette synced with MARVIZ AI
  const palette = useMemo(
    () => ({
      electricBlue: '#0066FF',
      activeBlue: '#008DFF',
      cyan: isDark ? '#00C8FF' : '#0066FF',
      cyanBright: '#00E5E5',
      cyanText: isDark ? '#00C8FF' : '#0052CC',
      cyanSoftBg: isDark ? 'rgba(0, 200, 255, 0.15)' : 'rgba(0, 102, 255, 0.10)',
      violet: isDark ? '#8B5CF6' : '#7C3AED',
      lavender: isDark ? '#A78BFA' : '#8B5CF6',
      indigo: isDark ? '#6366F1' : '#4F46E5',
      emerald: isDark ? '#10B981' : '#059669',
      mint: isDark ? '#34D399' : '#10B981',
      teal: isDark ? '#14B8A6' : '#0D9488',
      tealSoftBg: isDark ? 'rgba(20, 184, 166, 0.16)' : 'rgba(13, 148, 136, 0.11)',
      amber: isDark ? '#FFB800' : '#D97706',
      orange: isDark ? '#F97316' : '#EA580C',
      coral: isDark ? '#FB7185' : '#E11D48',
      crimson: isDark ? '#EF4444' : '#DC2626',
      neutralTrack: isDark ? 'rgba(255, 255, 255, 0.08)' : '#E2E8F0',
      competitorBar: isDark ? '#334E73' : '#CBD5E1',
      primaryInk: isDark ? '#F5F7FA' : '#0B1D36',
      mutedInk: isDark ? '#A4B9D1' : '#647D9E',
      gridLine: isDark ? 'rgba(148, 185, 232, 0.10)' : '#E2E8F0',
      axisLine: isDark ? 'rgba(148, 185, 232, 0.18)' : '#CBD5E1',
      categoryColors: {
        Flour: {
          primary: isDark ? '#00C8FF' : '#0066FF',
          secondary: '#0066FF',
          gradient: 'linear-gradient(90deg, #0066FF 0%, #00C8FF 100%)',
          soft: isDark ? 'rgba(0, 200, 255, 0.16)' : 'rgba(0, 102, 255, 0.10)'
        },
        'Edible Oil': {
          primary: isDark ? '#F97316' : '#EA580C',
          secondary: '#FFB800',
          gradient: 'linear-gradient(90deg, #F97316 0%, #FBBF24 100%)',
          soft: isDark ? 'rgba(249, 115, 22, 0.16)' : 'rgba(234, 88, 12, 0.10)'
        },
        Pasta: {
          primary: isDark ? '#8B5CF6' : '#7C3AED',
          secondary: '#A78BFA',
          gradient: 'linear-gradient(90deg, #6366F1 0%, #A78BFA 100%)',
          soft: isDark ? 'rgba(139, 92, 246, 0.16)' : 'rgba(124, 58, 237, 0.10)'
        }
      } as Record<CategoryType, { primary: string; secondary: string; gradient: string; soft: string }>,
      accountPalette: [
        isDark ? '#008DFF' : '#0066FF',
        isDark ? '#8B5CF6' : '#7C3AED',
        isDark ? '#14B8A6' : '#0D9488',
        isDark ? '#F97316' : '#EA580C',
        isDark ? '#647D9E' : '#94A3B8'
      ]
    }),
    [isDark]
  );

  // Derived Period Bounds
  const totalSelectedDaysCount = diffCalendarDaysInclusive(fromDate, toDate);
  const isInsidePjpMonth =
    fromDate.year === scheduleMeta.year &&
    fromDate.month === scheduleMeta.month &&
    toDate.year === scheduleMeta.year &&
    toDate.month === scheduleMeta.month;

  const pjpCycleStart: CalendarDateValue = {
    year: scheduleMeta.year,
    month: scheduleMeta.month,
    day: 1
  };
  const pjpCycleEnd: CalendarDateValue = {
    year: scheduleMeta.year,
    month: scheduleMeta.month,
    day: scheduleMeta.cutoffDay
  };
  const overlapStart =
    compareCalendarDates(fromDate, pjpCycleStart) > 0 ? fromDate : pjpCycleStart;
  const overlapEnd =
    compareCalendarDates(toDate, pjpCycleEnd) < 0 ? toDate : pjpCycleEnd;
  const hasPjpOverlap = compareCalendarDates(overlapStart, overlapEnd) <= 0;

  const observedStartDay = hasPjpOverlap ? overlapStart.day : 1;
  const observedEndDay = hasPjpOverlap ? overlapEnd.day : scheduleMeta.cutoffDay;
  const sliceDaysCount = isInsidePjpMonth
    ? Math.max(1, observedEndDay - observedStartDay + 1)
    : totalSelectedDaysCount;
  const periodScale = sliceDaysCount / Math.max(1, scheduleMeta.cutoffDay);

  const availableOutletsForDropdown = useMemo(() => {
    if (accountFilter === 'All') return basePjpData.allOutlets;
    const foundGroup = basePjpData.accounts.find((g) => g.account === accountFilter);
    return foundGroup ? foundGroup.outlets : [];
  }, [basePjpData, accountFilter]);

  const handleAccountDropdownChange = (nextAccount: string) => {
    setAccountFilter(nextAccount);
    if (nextAccount === 'All') return;
    const stillValid = basePjpData.accounts
      .find((g) => g.account === nextAccount)
      ?.outlets.some((o) => o.id === outletFilter);
    if (!stillValid) {
      setOutletFilter('All');
    }
  };

  // Filtered Outlets — strictly honest, never falls back silently to allOutlets when empty!
  const scopedOutlets = useMemo(() => {
    let list = basePjpData.allOutlets;
    if (accountFilter !== 'All') {
      list = list.filter((o) => o.account === accountFilter);
    }
    if (outletFilter !== 'All') {
      list = list.filter((o) => o.id === outletFilter);
    }
    return list;
  }, [basePjpData, accountFilter, outletFilter]);

  const isEmptyScope = scopedOutlets.length === 0;
  const activeCategories = categoryFilter === 'All' ? CATEGORIES : [categoryFilter];

  // Canonical 85% / 70% Planogram Compliance (Live Session + Historical Sheet 2 Audits)
  const canonicalPlanogram = useMemo<CanonicalPlanogramSummary>(() => {
    const filteredRouteOutlets = outlets.filter((o) => {
      const acct = normalizeAccountLabel(o.account, o.name);
      if (accountFilter !== 'All' && acct !== accountFilter) return false;
      if (outletFilter !== 'All') {
        const targetOutlet = basePjpData.allOutlets.find((m) => m.id === outletFilter);
        if (targetOutlet) {
          const matchesId = o.id === targetOutlet.id;
          const matchesCode = Boolean(o.code && targetOutlet.code && o.code === targetOutlet.code);
          const matchesBranch = o.branch.toLowerCase() === targetOutlet.branch.toLowerCase();
          if (!matchesId && !matchesCode && !matchesBranch) return false;
        }
      }
      return true;
    });

    const entries: PlanogramStoreEntry[] = [];
    const seenStoreCat = new Set<string>();

    // 1. Live in-session audits with canonical 85/70 status normalization
    filteredRouteOutlets.forEach((outlet) => {
      activeCategories.forEach((cat) => {
        const record = audits[`${outlet.id}_${cat}`];
        if (record?.planogramCompliance?.hasPlanogram) {
          const score = Math.round(record.planogramCompliance.overallScore);
          const status = getComplianceStatusFromPct(score);
          seenStoreCat.add(`${outlet.id}::${cat}`);
          entries.push({
            outletId: outlet.id,
            outletName: outlet.name,
            branch: outlet.branch,
            account: normalizeAccountLabel(outlet.account, outlet.name),
            category: cat,
            score,
            brandPct: Math.round(record.planogramCompliance.brandWisePct),
            companyPct: Math.round(record.planogramCompliance.companyWisePct),
            status,
            provenance: 'live_verified'
          });
        }
      });
    });

    // 2. Historical Sheet 2 audits (from scopedOutlets not already audited live)
    scopedOutlets.forEach((mOutlet) => {
      activeCategories.forEach((cat) => {
        const score = mOutlet.planogramScoreByCategory[cat];
        const prov = mOutlet.planogramProvenanceByCategory[cat];
        if (score !== null && prov === 'historical_verified') {
          const alreadyLive = entries.some(
            (e) =>
              e.provenance === 'live_verified' &&
              e.category === cat &&
              (e.outletId === mOutlet.id || e.branch.toLowerCase() === mOutlet.branch.toLowerCase())
          );
          if (!alreadyLive) {
            entries.push({
              outletId: mOutlet.id,
              outletName: mOutlet.name,
              branch: mOutlet.branch,
              account: mOutlet.account,
              category: cat,
              score: Math.round(score),
              brandPct: null,
              companyPct: null,
              status: getComplianceStatusFromPct(score),
              provenance: 'historical_verified'
            });
          }
        }
      });
    });

    const liveAuditCount = entries.filter((e) => e.provenance === 'live_verified').length;
    const historicalAuditCount = entries.filter(
      (e) => e.provenance === 'historical_verified'
    ).length;

    if (entries.length === 0) {
      return {
        hasData: false,
        overallScore: 0,
        compliantCount: 0,
        partialCount: 0,
        nonCompliantCount: 0,
        evaluatedAudits: 0,
        liveAuditCount: 0,
        historicalAuditCount: 0,
        evaluatedStores: 0,
        totalPlannedStores: Math.max(filteredRouteOutlets.length, scopedOutlets.length),
        avgBrandPct: 0,
        avgCompanyPct: 0,
        activePlanogramTemplates: planograms.length,
        stores: [],
        provenance: 'unavailable'
      };
    }

    const totalScore = entries.reduce((s, e) => s + e.score, 0);
    const brandEntries = entries.filter((e) => e.brandPct !== null);
    const compEntries = entries.filter((e) => e.companyPct !== null);

    return {
      hasData: true,
      overallScore: Math.round(totalScore / entries.length),
      compliantCount: entries.filter((e) => e.status === 'COMPLIANT').length,
      partialCount: entries.filter((e) => e.status === 'PARTIAL').length,
      nonCompliantCount: entries.filter((e) => e.status === 'NON-COMPLIANT').length,
      evaluatedAudits: entries.length,
      liveAuditCount,
      historicalAuditCount,
      evaluatedStores: new Set(entries.map((e) => e.outletId)).size,
      totalPlannedStores: Math.max(filteredRouteOutlets.length, scopedOutlets.length),
      avgBrandPct:
        brandEntries.length > 0
          ? Math.round(
              brandEntries.reduce((s, e) => s + (e.brandPct || 0), 0) / brandEntries.length
            )
          : 0,
      avgCompanyPct:
        compEntries.length > 0
          ? Math.round(
              compEntries.reduce((s, e) => s + (e.companyPct || 0), 0) / compEntries.length
            )
          : 0,
      activePlanogramTemplates: planograms.length,
      stores: entries.sort((a, b) => a.score - b.score),
      provenance: liveAuditCount > 0 ? 'live_verified' : 'historical_verified'
    };
  }, [
    outlets,
    audits,
    planograms,
    accountFilter,
    outletFilter,
    basePjpData.allOutlets,
    scopedOutlets,
    activeCategories
  ]);

  // Core Metrics & Interactive Chart Series
  const metrics = useMemo(() => {
    const activeSet = scopedOutlets;

    // 1. Account aggregation
    const displayAccountGroups: AccountGroupSummary[] = basePjpData.accounts
      .filter((g) => accountFilter === 'All' || g.account === accountFilter)
      .map((g) => {
        const childList = g.outlets
          .filter((o) => outletFilter === 'All' || o.id === outletFilter)
          .map((o) => {
            const mton = activeCategories.reduce(
              (sum, cat) => sum + Number((o.mtonByCategory[cat] * periodScale).toFixed(1)),
              0
            );
            const sosAvg = Math.round(
              activeCategories.reduce((sum, cat) => sum + o.sosByCategory[cat], 0) /
                activeCategories.length
            );
            const totalOosSkus = activeCategories.reduce(
              (sum, cat) => sum + o.oosByCategory[cat],
              0
            );
            return {
              ...o,
              filteredMton: Number(mton.toFixed(1)),
              filteredSos: sosAvg,
              totalOosSkus
            };
          })
          .sort((a, b) => b.filteredMton - a.filteredMton);

        const accountMton = childList.reduce((sum, o) => sum + o.filteredMton, 0);
        const accountSos =
          childList.length > 0
            ? Math.round(
                childList.reduce((sum, o) => sum + o.filteredSos, 0) / childList.length
              )
            : 0;
        const oosVerifiedTotals: Record<CategoryType, boolean> = {
          Flour: childList.some((o) => o.oosProvenanceByCategory.Flour !== 'unavailable'),
          'Edible Oil': childList.some(
            (o) => o.oosProvenanceByCategory['Edible Oil'] !== 'unavailable'
          ),
          Pasta: childList.some((o) => o.oosProvenanceByCategory.Pasta !== 'unavailable')
        };
        const oosTotals: Record<CategoryType, number> = {
          Flour: childList.reduce(
            (s, o) => s + (o.oosProvenanceByCategory.Flour !== 'unavailable' ? o.oosByCategory.Flour : 0),
            0
          ),
          'Edible Oil': childList.reduce(
            (s, o) =>
              s +
              (o.oosProvenanceByCategory['Edible Oil'] !== 'unavailable'
                ? o.oosByCategory['Edible Oil']
                : 0),
            0
          ),
          Pasta: childList.reduce(
            (s, o) => s + (o.oosProvenanceByCategory.Pasta !== 'unavailable' ? o.oosByCategory.Pasta : 0),
            0
          )
        };

        return {
          account: g.account,
          outlets: childList,
          mton: Number(accountMton.toFixed(1)),
          sharePct: 0,
          sosPct: accountSos,
          oosTotals,
          oosVerifiedTotals
        };
      })
      .filter((g) => g.outlets.length > 0)
      .sort((a, b) => b.mton - a.mton);

    const totalMton = Number(
      displayAccountGroups.reduce((sum, g) => sum + g.mton, 0).toFixed(1)
    );
    displayAccountGroups.forEach((g) => {
      g.sharePct = totalMton > 0 ? Math.round((g.mton / totalMton) * 100) : 0;
    });

    // 2. SOS & OOS Proxy across activeSet (verified audits only; zero fabricated catalog guesses)
    const verifiedSosCells: number[] = [];
    activeSet.forEach((o) => {
      activeCategories.forEach((c) => {
        if (o.sosProvenanceByCategory[c] !== 'simulated' && o.sosProvenanceByCategory[c] !== 'unavailable') {
          verifiedSosCells.push(o.sosByCategory[c]);
        }
      });
    });
    const verifiedSosCount = activeSet.filter((o) =>
      activeCategories.some(
        (c) => o.sosProvenanceByCategory[c] !== 'simulated' && o.sosProvenanceByCategory[c] !== 'unavailable'
      )
    ).length;

    const avgSos =
      verifiedSosCells.length > 0
        ? Math.round(verifiedSosCells.reduce((s, v) => s + v, 0) / verifiedSosCells.length)
        : 0;

    // Availability Zero-Facing Proxy (only count verified evaluated category cells)
    const verifiedOosCells = activeSet.reduce(
      (count, o) =>
        count +
        activeCategories.filter((c) => o.oosProvenanceByCategory[c] !== 'unavailable').length,
      0
    );
    const totalOosSkus = activeSet.reduce(
      (sum, o) =>
        sum +
        activeCategories.reduce(
          (cs, c) => cs + (o.oosProvenanceByCategory[c] !== 'unavailable' ? o.oosByCategory[c] : 0),
          0
        ),
      0
    );
    const verifiedOosSkuSlots = Math.max(1, verifiedOosCells * 6);
    const oosPct =
      verifiedOosCells > 0
        ? Math.min(100, Math.round((totalOosSkus / verifiedOosSkuSlots) * 100))
        : 0;

    // 3. PJP Adherence
    const targetOutletObj =
      outletFilter !== 'All'
        ? basePjpData.allOutlets.find((o) => o.id === outletFilter)
        : null;
    let pjpPlannedTotal = 0;
    let pjpCompletedTotal = 0;
    let pjpVerifiedTotal = 0;
    for (let d = observedStartDay; d <= observedEndDay; d++) {
      const sched = scheduleMeta.scheduleByDay[d];
      if (!sched || sched.plannedCount === 0) continue;
      if (accountFilter === 'All' && outletFilter === 'All') {
        pjpPlannedTotal += sched.plannedCount;
        pjpCompletedTotal += sched.completedCount;
        pjpVerifiedTotal += sched.verifiedCompletedCount;
      } else {
        const matchingStores = sched.outlets.filter((s) => {
          if (accountFilter !== 'All' && s.account !== accountFilter) return false;
          if (targetOutletObj) {
            const codeMatch = Boolean(targetOutletObj.code && s.code === targetOutletObj.code);
            const branchMatch = s.name
              .toLowerCase()
              .includes(targetOutletObj.branch.toLowerCase());
            return codeMatch || branchMatch;
          }
          return true;
        });
        if (matchingStores.length > 0) {
          const dayAdhRatio = sched.completedCount / Math.max(1, sched.plannedCount);
          const dayVerifiedRatio =
            sched.verifiedCompletedCount / Math.max(1, sched.plannedCount);
          pjpPlannedTotal += matchingStores.length;
          pjpCompletedTotal += Math.round(matchingStores.length * dayAdhRatio);
          pjpVerifiedTotal += Math.round(matchingStores.length * dayVerifiedRatio);
        }
      }
    }
    const liveAuditedRouteCount = activeSet.filter(
      (o) => o.isRouteOutlet && o.hasLiveAudit
    ).length;
    const pjpBase =
      activeSet.length === 0
        ? 0
        : pjpPlannedTotal > 0
        ? Math.min(100, Math.round((pjpCompletedTotal / pjpPlannedTotal) * 100))
        : 0;
    const pjpProvenance: DataProvenance =
      scheduleMeta.hasVerifiedSheet2Visits && pjpVerifiedTotal > 0
        ? 'historical_verified'
        : liveAuditedRouteCount > 0
        ? 'live_verified'
        : 'unavailable';

    // 4. Sales Gauge & Cumulative Trajectory (ERP Sales Feed Disconnected -> Honest Pending State)
    const hasSalesData = false;
    const scaledTarget = 0;
    const mtdMton = 0;
    const achievementPct = 0;
    const paceDenom = isInsidePjpMonth
      ? scheduleMeta.daysInMonth
      : Math.max(30, totalSelectedDaysCount);
    const pacePct = Math.min(100, Math.round((sliceDaysCount / paceDenom) * 100));
    const phi = Math.PI * (pacePct / 100);
    const remainingMton = 0;
    const trajectoryPoints: TrajectoryPoint[] = [];

    // Sub-category breakdown (unavailable without ERP sales feed)
    const subCategories = CATEGORIES.map((cat) => ({
      label: cat,
      pct: 0,
      dimmed: categoryFilter !== 'All' && categoryFilter !== cat,
      onPace: false,
      widthPct: 0,
      hasData: false
    }));

    // Account Donut Segments (Top 4 + Other accounts) — uses MTON when connected, store mix otherwise
    const donutBuckets: Array<{ label: string; mton: number; outletCount: number; color: string }> = [];
    const sortedForMix =
      totalMton > 0
        ? displayAccountGroups
        : [...displayAccountGroups].sort((a, b) => b.outlets.length - a.outlets.length);
    const top4 = sortedForMix.slice(0, 4);
    top4.forEach((g, idx) => {
      donutBuckets.push({
        label: g.account,
        mton: g.mton,
        outletCount: g.outlets.length,
        color: palette.accountPalette[idx % palette.accountPalette.length]
      });
    });
    if (sortedForMix.length > 4) {
      const restMton = sortedForMix.slice(4).reduce((sum, g) => sum + g.mton, 0);
      const restOutlets = sortedForMix.slice(4).reduce((sum, g) => sum + g.outlets.length, 0);
      donutBuckets.push({
        label: 'Other accounts',
        mton: Number(restMton.toFixed(1)),
        outletCount: restOutlets,
        color: palette.accountPalette[4]
      });
    }
    const C = 251.327;
    let cumLen = 0;
    const metricValue = (b: { mton: number; outletCount: number }) =>
      totalMton > 0 ? b.mton : b.outletCount;
    const donutTotal = donutBuckets.reduce((s, b) => s + metricValue(b), 0);
    const hasMultipleSegs = donutBuckets.length > 1;
    const accountDonutSegments: AccountDonutSegment[] = donutBuckets.map((b) => {
      const val = metricValue(b);
      const rawLen = donutTotal > 0 ? (val / donutTotal) * C : 0;
      const drawnLen = hasMultipleSegs && rawLen > 4 ? rawLen - 2.2 : rawLen;
      const seg: AccountDonutSegment = {
        ...b,
        sharePct: donutTotal > 0 ? Math.round((val / donutTotal) * 100) : 0,
        dash: `${drawnLen.toFixed(1)} ${(C - drawnLen).toFixed(1)}`,
        off: (-cumLen).toFixed(1)
      };
      cumLen += rawLen;
      return seg;
    });

    // Shelf SOS rows (verified category observations only; zero fallback estimates)
    const sosCategoryRows = CATEGORIES.map((cat) => {
      const verifiedCategoryOutlets = activeSet.filter(
        (o) =>
          o.sosProvenanceByCategory[cat] !== 'simulated' &&
          o.sosProvenanceByCategory[cat] !== 'unavailable'
      );
      const verifiedOutletsInCat = verifiedCategoryOutlets.length;
      const avgCatSos =
        verifiedOutletsInCat > 0
          ? Math.round(
              verifiedCategoryOutlets.reduce((s, o) => s + o.sosByCategory[cat], 0) /
                verifiedOutletsInCat
            )
          : 0;
      return {
        category: cat,
        ownPct: avgCatSos,
        verifiedOutletsInCat,
        selected: categoryFilter === cat,
        dimmed: categoryFilter !== 'All' && categoryFilter !== cat
      };
    });

    // SOS Trend Points: populated strictly from real Sheet 2 historical observations
    const realSosObs = basePjpData.sheet2SosSeries.filter(
      (obs) => categoryFilter === 'All' || obs.category === categoryFilter
    );
    const sosTrendPoints: SosTrendPoint[] = [];
    if (realSosObs.length > 0 && accountFilter === 'All' && outletFilter === 'All') {
      const byDate = new Map<string, { sum: number; count: number }>();
      realSosObs.forEach((obs) => {
        const cur = byDate.get(obs.dateIso) || { sum: 0, count: 0 };
        cur.sum += obs.avgSosPct * obs.sampleCount;
        cur.count += obs.sampleCount;
        byDate.set(obs.dateIso, cur);
      });
      Array.from(byDate.entries())
        .sort((a, b) => a[0].localeCompare(b[0]))
        .forEach(([dateIso, val], idx) => {
          const parsed = parseFlexiblePjpDate(dateIso);
          sosTrendPoints.push({
            index: idx,
            label: parsed ? `${parsed.day} ${scheduleMeta.monthShort}` : dateIso,
            sosPct: Math.round(val.sum / Math.max(1, val.count)),
            sampleCount: val.count,
            provenance: 'historical_verified'
          });
        });
    }

    // Brand-Level Facings Breakdown from live audits in scopedOutlets
    const brandBreakdownByCategory = CATEGORIES.map((cat) => {
      const agg: Record<string, number> = {};
      const unmappedAgg: Record<string, number> = {};
      let auditedOutletCount = 0;

      activeSet.forEach((o) => {
        const ev = o.shelfEvidenceByCategory[cat];
        if (ev.provenance === 'live_verified' && Object.keys(ev.brandCounts).length > 0) {
          auditedOutletCount++;
          Object.entries(ev.brandCounts).forEach(([brandKey, count]) => {
            if (brandKey.startsWith('UNMAPPED:')) {
              const rawName = brandKey.replace(/^UNMAPPED:/, '');
              unmappedAgg[rawName] = (unmappedAgg[rawName] || 0) + count;
            } else {
              const norm = normalizeBrandAlias(brandKey, cat);
              const targetKey = norm.isUnmapped ? rawBrandSafe(brandKey) : norm.uiBrand;
              agg[targetKey] = (agg[targetKey] || 0) + count;
            }
          });
        }
      });

      const knownBrands = CATEGORY_BRANDS[cat];
      const rows = knownBrands.map((b) => {
        const norm = normalizeBrandAlias(b, cat);
        const faces = agg[b] || 0;
        return {
          brand: b,
          faces,
          isOwn: norm.isOwn,
          isCompetitor: norm.isCompetitor
        };
      });
      const unmappedRows = Object.entries(unmappedAgg).map(([brand, faces]) => ({
        brand,
        faces
      }));
      const totalFaces =
        rows.reduce((s, r) => s + r.faces, 0) +
        unmappedRows.reduce((s, r) => s + r.faces, 0);

      return {
        category: cat,
        auditedOutletCount,
        totalFaces,
        rows,
        unmappedRows
      };
    });

    // POSM Metrics (verified audits only; zero simulated fallback)
    const posmDefinitions: Array<{
      key: 'shelfStrips' | 'wobblers' | 'gondola' | 'priceTag';
      label: string;
    }> = [
      { key: 'shelfStrips', label: 'Shelf strips' },
      { key: 'wobblers', label: 'Wobblers' },
      { key: 'gondola', label: 'Gondola' },
      { key: 'priceTag', label: 'Price tag' }
    ];

    const posmMetrics: PosmMetricRow[] = posmDefinitions.map((def) => {
      const presentCount = activeSet.filter((o) => o.posmStates[def.key] === 'Present').length;
      const missingCount = activeSet.filter((o) => o.posmStates[def.key] === 'Missing').length;
      const naCount = activeSet.filter((o) => o.posmStates[def.key] === 'N/A').length;
      const notEvaluatedCount = activeSet.filter(
        (o) => o.posmStates[def.key] === 'Not Evaluated'
      ).length;
      const verifiedCount = presentCount + missingCount;
      const pct = verifiedCount > 0 ? Math.round((presentCount / verifiedCount) * 100) : 0;

      return {
        ...def,
        pct,
        presentCount,
        missingCount,
        naCount,
        notEvaluatedCount,
        totalCount: activeSet.length,
        verifiedCount,
        outletPreview: activeSet.slice(0, 14).map((o) => ({
          id: o.id,
          name: o.name,
          state: o.posmStates[def.key],
          isLive: o.hasLiveAudit
        }))
      };
    });

    // Flyer Promo Status (unavailable until dedicated flyer audit dataset is connected)
    const flyerDonut = {
      hasData: false,
      activePct: 0,
      missingPct: 0,
      naPct: 0,
      segments: [] as Array<{ dash: string; off: string; color: string }>
    };

    const flyerBreakdownRows: Array<{
      id: string;
      label: string;
      present: number;
      missing: number;
      wrongPrice: number;
    }> = [];

    // Competitor Promos Filtered (live questionnaire submissions only)
    const filteredCompetitorPromos = basePjpData.competitorPromos.filter((cp) => {
      if (categoryFilter !== 'All' && cp.category !== categoryFilter) return false;
      if (accountFilter !== 'All' && cp.account !== accountFilter) return false;
      if (outletFilter !== 'All') {
        const selectedOutletObj = basePjpData.allOutlets.find((o) => o.id === outletFilter);
        if (selectedOutletObj) {
          return (
            cp.outletName.toLowerCase().includes(selectedOutletObj.branch.toLowerCase()) ||
            cp.account === selectedOutletObj.account
          );
        }
      }
      return true;
    });

    const livePromos = filteredCompetitorPromos.filter((p) => p.provenance === 'live_verified');
    const demoPromos: typeof filteredCompetitorPromos = [];

    const auditedLiveOutletsCount = activeSet.filter((o) => o.hasLiveAudit).length;
    const auditedS2OutletsCount = activeSet.filter((o) => o.hasSheet2Audit).length;

    return {
      hasSalesData,
      totalMton,
      avgSos,
      verifiedSosCount,
      oosPct,
      totalOosSkus,
      verifiedOosCells,
      pjpBase,
      pjpPlannedTotal,
      pjpCompletedTotal,
      pjpProvenance,
      auditedLiveOutletsCount,
      auditedS2OutletsCount,
      gauge: {
        hasData: hasSalesData,
        pct: achievementPct,
        mtd: mtdMton,
        target: scaledTarget,
        pace: pacePct,
        remaining: remainingMton,
        perDay: '—',
        dash: '0 400',
        tx1: (163 - 83 * Math.cos(phi)).toFixed(1),
        ty1: (118 - 83 * Math.sin(phi)).toFixed(1),
        tx2: (163 - 107 * Math.cos(phi)).toFixed(1),
        ty2: (118 - 107 * Math.sin(phi)).toFixed(1)
      },
      trajectoryPoints,
      salesRangeLabels: {
        startLabel:
          fromDate.year === toDate.year
            ? formatCompactCalendarDate(fromDate)
            : formatShortCalendarDate(fromDate),
        midLabel:
          isInsidePjpMonth &&
          fromDate.day === 1 &&
          toDate.day >= scheduleMeta.cutoffDay
            ? `${scheduleMeta.cutoffDay} ${scheduleMeta.monthShort}`
            : undefined,
        endLabel:
          fromDate.year === toDate.year
            ? formatCompactCalendarDate(toDate)
            : formatShortCalendarDate(toDate)
      },
      subCategories,
      displayAccountGroups,
      accountDonutSegments,
      sosCategoryRows,
      sosTrendPoints,
      sosTrendProvenance:
        sosTrendPoints.some((p) => p.provenance === 'historical_verified')
          ? ('historical_verified' as const)
          : ('unavailable' as const),
      brandBreakdownByCategory,
      posmMetrics,
      flyerDonut,
      flyerBreakdownRows,
      filteredCompetitorPromos,
      livePromos,
      demoPromos
    };
  }, [
    scopedOutlets,
    basePjpData,
    scheduleMeta,
    accountFilter,
    outletFilter,
    categoryFilter,
    fromDate,
    toDate,
    isInsidePjpMonth,
    totalSelectedDaysCount,
    observedStartDay,
    observedEndDay,
    sliceDaysCount,
    periodScale,
    activeCategories,
    palette
  ]);

  // Schedule & Workhours Bundle
  const scheduleMetrics = useMemo<ScheduleMetricsBundle>(() => {
    const workingDaysAll = Object.keys(scheduleMeta.scheduleByDay)
      .map(Number)
      .sort((a, b) => a - b);

    const executedDays = workingDaysAll.filter((d) => d <= scheduleMeta.cutoffDay);
    const activeCalDay = scheduleMeta.scheduleByDay[selectedDay]
      ? selectedDay
      : executedDays[executedDays.length - 1] || workingDaysAll[0] || scheduleMeta.cutoffDay;

    const activeDayEntry = scheduleMeta.scheduleByDay[activeCalDay];
    const activeCount = activeDayEntry ? activeDayEntry.plannedCount : 0;
    const activeCompleted = activeDayEntry ? activeDayEntry.completedCount : 0;
    const isFutureDay = activeCalDay > scheduleMeta.cutoffDay;
    const isSimulatedDay = false;
    const wdLabel = getWeekdayShort(scheduleMeta.year, scheduleMeta.month, activeCalDay);

    const firstActivityLabel = '—';
    const lastActivityLabel = '—';
    const recordedSpanLabel = '—';
    const auditDurationLabel = '—';

    const daySummaryText = activeDayEntry
      ? isFutureDay
        ? `${wdLabel} ${activeCalDay} ${scheduleMeta.monthShort} · Planned route: ${activeCount} stops`
        : `${wdLabel} ${activeCalDay} ${scheduleMeta.monthShort} · ${activeCompleted} of ${activeCount} stops · Timestamp logs unavailable`
      : `${wdLabel} ${activeCalDay} ${scheduleMeta.monthShort} · No PJP stops scheduled`;

    const ganttDays: ScheduleMetricsBundle['ganttDays'] = [];
    const startTimeDots: ScheduleMetricsBundle['startTimeDots'] = [];

    const maxPlanned = Math.max(
      6,
      ...workingDaysAll.map((d) => scheduleMeta.scheduleByDay[d]?.plannedCount || 0)
    );
    const avgPlanned =
      workingDaysAll.length > 0
        ? Math.round(
            workingDaysAll.reduce(
              (s, d) => s + (scheduleMeta.scheduleByDay[d]?.plannedCount || 0),
              0
            ) / workingDaysAll.length
          )
        : 6;

    return {
      workingDaysAll,
      executedDays,
      activeCalDay,
      activeDayEntry,
      daySummaryText,
      isSimulatedDay,
      firstActivityLabel,
      lastActivityLabel,
      recordedSpanLabel,
      auditDurationLabel,
      ganttDays,
      startTimeDots,
      maxPlanned,
      targetLow: Math.max(3, avgPlanned - 1)
    };
  }, [scheduleMeta, selectedDay]);

  // Deterministic Intelligence Brief (Strictly Grounded in Verified Audit & Planogram Observations)
  const intelligenceBrief = useMemo<IntelligenceInsight[]>(() => {
    if (isEmptyScope) return [];
    const insights: IntelligenceInsight[] = [];

    // 1. Canonical Non-Compliant / Partial Planogram Alert (Live or Sheet 2 Verified)
    const criticalPlanogram = canonicalPlanogram.stores.find(
      (s) => s.status === 'NON-COMPLIANT'
    );
    if (criticalPlanogram) {
      insights.push({
        id: 'ins-planogram-critical',
        severity: 'critical',
        headline: `${criticalPlanogram.branch} scored ${criticalPlanogram.score}% in ${criticalPlanogram.category} Planogram`,
        context: `Below canonical 70% threshold · verified ${
          criticalPlanogram.provenance === 'live_verified' ? 'Live' : 'Sheet 2'
        } audit`,
        isDemo: false,
        provenanceLabel:
          criticalPlanogram.provenance === 'live_verified' ? 'Live audit' : 'Sheet 2',
        targetWorkspace: 'execution',
        targetDrilldown: {
          type: 'outlet',
          outletId:
            scopedOutlets.find((o) => o.branch === criticalPlanogram.branch)?.id ||
            criticalPlanogram.outletId,
          initialCategory: criticalPlanogram.category
        }
      });
    }

    // 2. Worst Verified Zero-Facing / OOS Outlet Category
    let worstOos: {
      outletId: string;
      branch: string;
      account: string;
      category: CategoryType;
      count: number;
    } | null = null;
    scopedOutlets.forEach((o) => {
      activeCategories.forEach((cat) => {
        const verified = o.oosProvenanceByCategory[cat] !== 'unavailable';
        if (!verified) return;
        const c = o.oosByCategory[cat];
        if (c >= 2 && (!worstOos || c > worstOos.count)) {
          worstOos = {
            outletId: o.id,
            branch: o.branch,
            account: o.account,
            category: cat,
            count: c
          };
        }
      });
    });

    if (worstOos) {
      const w = worstOos as {
        outletId: string;
        branch: string;
        account: string;
        category: CategoryType;
        count: number;
      };
      insights.push({
        id: 'ins-oos-risk',
        severity: w.count >= 3 ? 'critical' : 'attention',
        headline: `${w.account} ${w.branch} flags ${w.count} zero-facing ${w.category} brand classes`,
        context: 'Tap to inspect category availability & shelf photo',
        isDemo: false,
        provenanceLabel: 'Audited proxy',
        targetWorkspace: 'shelf',
        targetDrilldown: {
          type: 'availability',
          outletId: w.outletId,
          category: w.category
        }
      });
    }

    // 3. Lowest Verified SOS Category vs Target
    const verifiedSosCats = metrics.sosCategoryRows
      .filter((r) => r.verifiedOutletsInCat > 0)
      .sort((a, b) => a.ownPct - b.ownPct);
    const lowestSos = verifiedSosCats[0];
    if (lowestSos && insights.length < 3) {
      insights.push({
        id: 'ins-sos-cat',
        severity: lowestSos.ownPct < 30 ? 'attention' : 'positive',
        headline: `${lowestSos.category} leads audited category Share of Shelf at ${lowestSos.ownPct}%`,
        context: `${lowestSos.verifiedOutletsInCat} verified store audit${lowestSos.verifiedOutletsInCat === 1 ? '' : 's'} · isolate category trend`,
        isDemo: false,
        provenanceLabel: 'Audited',
        targetWorkspace: 'shelf',
        targetCategory: lowestSos.category
      });
    }

    return insights.slice(0, 3);
  }, [
    isEmptyScope,
    canonicalPlanogram.stores,
    scopedOutlets,
    activeCategories,
    metrics.sosCategoryRows,
    metrics.gauge
  ]);

  const hasFilters =
    periodPreset !== 'mtd' ||
    compareCalendarDates(fromDate, defaultFromDate) !== 0 ||
    compareCalendarDates(toDate, defaultToDate) !== 0 ||
    categoryFilter !== 'All' ||
    accountFilter !== 'All' ||
    outletFilter !== 'All';

  const handleResetFilters = () => {
    setPeriodPreset('mtd');
    setFromDate(defaultFromDate);
    setToDate(defaultToDate);
    setCategoryFilter('All');
    setAccountFilter('All');
    setOutletFilter('All');
    setSelectedDay(scheduleMeta.cutoffDay);
  };

  return {
    executive,
    basePjpData,
    scheduleMeta,
    palette,
    periodPreset,
    applyPeriodPreset,
    fromDate,
    setFromDate,
    toDate,
    setToDate,
    defaultFromDate,
    defaultToDate,
    categoryFilter,
    setCategoryFilter,
    accountFilter,
    setAccountFilter,
    handleAccountDropdownChange,
    outletFilter,
    setOutletFilter,
    selectedDay,
    setSelectedDay,
    availableOutletsForDropdown,
    scopedOutlets,
    isEmptyScope,
    activeCategories,
    totalSelectedDaysCount,
    isInsidePjpMonth,
    metrics,
    canonicalPlanogram,
    scheduleMetrics,
    intelligenceBrief,
    hasFilters,
    handleResetFilters
  };
}

function rawBrandSafe(b: string): string {
  return String(b || 'UNMAPPED').trim() || 'UNMAPPED';
}
