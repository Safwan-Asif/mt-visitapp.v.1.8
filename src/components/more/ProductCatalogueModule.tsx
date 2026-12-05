import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Barcode,
  BookOpen,
  Check,
  Copy,
  Database,
  Eye,
  Layers,
  Loader2,
  Package,
  RefreshCw,
  Search,
  ShieldAlert,
  Star,
  Store
} from 'lucide-react';
import { CATEGORIES } from '../../constants';
import { Outlet, OutletAssortmentRecord, ProductMasterRecord } from '../../types';
import {
  fetchOutletAssortment,
  fetchProductMaster,
  resolveOutletSkuRequirements
} from '../../services/productMasterService';
import { normalizeSapCode } from '../../services/planogramService';
import { MoreSubViewHeader, ResilientDriveImage } from './MoreSharedUI';

interface ProductCatalogueModuleProps {
  assignedOutlets?: Outlet[];
  onBack: () => void;
}

const PackshotFrame: React.FC<{ sku: ProductMasterRecord; large?: boolean }> = ({
  sku,
  large = false
}) => {
  const frameClass = large ? 'h-48' : 'h-32';
  if (sku.packshotUrl) {
    return (
      <div
        className={`relative w-full ${frameClass} rounded-[12px] overflow-hidden border border-[var(--border-glass)] bg-[#EBF1FA] dark:bg-[#04152B] flex items-center justify-center`}
      >
        <ResilientDriveImage
          src={sku.packshotUrl}
          alt={sku.name}
          className="w-full h-full object-contain p-2"
        />
      </div>
    );
  }

  return (
    <div
      className={`relative w-full ${frameClass} rounded-[12px] overflow-hidden border border-[var(--border-glass)] bg-gradient-to-br from-[#EBF1FA] via-[#F4F8FD] to-[#E2ECF8] dark:from-[#061C35] dark:via-[#0B2542] dark:to-[#04152B] flex flex-col items-center justify-center gap-1.5 text-center px-3`}
    >
      <div
        className="w-10 h-10 rounded-[10px] border flex items-center justify-center"
        style={{
          borderColor: `${sku.brandColor || '#008DFF'}66`,
          backgroundColor: `${sku.brandColor || '#008DFF'}22`
        }}
      >
        <Package size={18} style={{ color: sku.brandColor || '#008DFF' }} />
      </div>
      <span className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-secondary)]">
        {sku.brand || 'QFI'} · {sku.packSize || 'No Packshot'}
      </span>
      <span className="text-[9px] text-[var(--text-muted)]">Official packshot URL not uploaded</span>
    </div>
  );
};

export const ProductCatalogueModule: React.FC<ProductCatalogueModuleProps> = ({
  assignedOutlets = [],
  onBack
}) => {
  const [products, setProducts] = useState<ProductMasterRecord[]>([]);
  const [assortment, setAssortment] = useState<OutletAssortmentRecord[]>([]);
  const [isConfigured, setIsConfigured] = useState<boolean>(true);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [dataSource, setDataSource] = useState<string>('pjp_master_sheet');

  const [categoryFilter, setCategoryFilter] = useState<string>('All');
  const [brandFilter, setBrandFilter] = useState<string>('All');
  const [outletSapFilter, setOutletSapFilter] = useState<string>('All');
  const [focusOnly, setFocusOnly] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSku, setSelectedSku] = useState<ProductMasterRecord | null>(null);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const loadMasterData = useCallback(async (force: boolean = false) => {
    setIsLoading(true);
    setLoadError(null);
    const [prodRes, assortRes] = await Promise.all([
      fetchProductMaster({ force }),
      fetchOutletAssortment({ force })
    ]);

    setProducts(prodRes.products);
    setIsConfigured(prodRes.configured);
    setDataSource(prodRes.source);
    setAssortment(assortRes.assortment);
    if (prodRes.error) {
      setLoadError(prodRes.error);
    }
    setIsLoading(false);
  }, []);

  useEffect(() => {
    void loadMasterData(false);
  }, [loadMasterData]);

  const brands = useMemo(
    () => Array.from(new Set(products.map((p) => p.brand).filter(Boolean))).sort(),
    [products]
  );

  const assortmentBySkuForOutlet = useMemo(() => {
    const map = new Map<string, OutletAssortmentRecord>();
    if (outletSapFilter === 'All') return map;
    const targetSap = normalizeSapCode(outletSapFilter);
    assortment.forEach((row) => {
      if (normalizeSapCode(row.sapCode) === targetSap) {
        map.set(row.skuCode.trim().toUpperCase(), row);
      }
    });
    return map;
  }, [assortment, outletSapFilter]);

  const outletRequirementSummary = useMemo(() => {
    if (outletSapFilter === 'All' || categoryFilter === 'All') return null;
    if (categoryFilter !== 'Edible Oil' && categoryFilter !== 'Flour' && categoryFilter !== 'Pasta') {
      return null;
    }
    return resolveOutletSkuRequirements({
      sapCode: outletSapFilter,
      category: categoryFilter,
      products,
      assortment
    });
  }, [outletSapFilter, categoryFilter, products, assortment]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((sku) => {
      if (sku.status === 'Inactive' || sku.status === 'Delisted') return false;
      if (categoryFilter !== 'All' && sku.category !== categoryFilter) return false;
      if (brandFilter !== 'All' && sku.brand !== brandFilter) return false;
      if (outletSapFilter !== 'All') {
        const listed = assortmentBySkuForOutlet.get(sku.skuCode.trim().toUpperCase());
        if (!listed || listed.listingStatus !== 'Listed') return false;
      }
      if (focusOnly) {
        const listed = assortmentBySkuForOutlet.get(sku.skuCode.trim().toUpperCase());
        if (!sku.focusSku && !listed?.focusSku) return false;
      }
      if (!q) return true;
      return (
        sku.name.toLowerCase().includes(q) ||
        sku.brand.toLowerCase().includes(q) ||
        sku.skuCode.toLowerCase().includes(q) ||
        sku.sapItemCode.toLowerCase().includes(q) ||
        sku.barcode.toLowerCase().includes(q) ||
        sku.packSize.toLowerCase().includes(q)
      );
    });
  }, [
    products,
    categoryFilter,
    brandFilter,
    outletSapFilter,
    assortmentBySkuForOutlet,
    focusOnly,
    searchQuery
  ]);

  const outletsWithSap = useMemo(
    () =>
      assignedOutlets
        .filter((o) => Boolean(o.code))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [assignedOutlets]
  );

  const handleCopy = (label: string, val: string) => {
    try {
      navigator.clipboard.writeText(val);
      setCopiedField(label);
      window.setTimeout(() => setCopiedField(null), 1600);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      <MoreSubViewHeader
        eyebrow="RESOURCE LIBRARY / MASTER DATA"
        title="PRODUCT CATALOGUE"
        subtitle={
          products.length > 0
            ? `${filtered.length} of ${products.length} official SKUs`
            : 'QFI Product & Outlet Assortment Catalogue'
        }
        onBack={() => (selectedSku ? setSelectedSku(null) : onBack())}
        rightSlot={
          <button
            type="button"
            disabled={isLoading}
            onClick={() => void loadMasterData(true)}
            className="min-h-[42px] px-3 rounded-[12px] cockpit-surface-elevated hover:border-[#008DFF] text-xs font-bold uppercase tracking-wider font-heading text-[var(--text-primary)] flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <RefreshCw size={14} className={isLoading ? 'animate-spin text-[#00C8FF]' : ''} />
            <span className="hidden sm:inline">Refresh</span>
          </button>
        }
      />

      {selectedSku ? (
        <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4 pb-28 md:pb-8">
          <div className="max-w-3xl mx-auto space-y-4">
            <div className="cockpit-panel rounded-[16px] p-4 md:p-5 space-y-4">
              <PackshotFrame sku={selectedSku} large />

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase tracking-wider text-white"
                    style={{ backgroundColor: selectedSku.brandColor || '#0066FF' }}
                  >
                    {selectedSku.brand}
                  </span>
                  <span className="text-[11px] font-semibold text-[#0066FF] dark:text-[#00C8FF]">
                    {selectedSku.category}
                    {selectedSku.subCategory ? ` · ${selectedSku.subCategory}` : ''}
                  </span>
                  {selectedSku.focusSku && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/35 text-[10px] font-bold text-amber-600 dark:text-[#FFB800]">
                      <Star size={10} />
                      Focus SKU
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-sky-500/12 border border-sky-500/30 text-[10px] font-semibold text-sky-600 dark:text-sky-300">
                    <Eye size={10} />
                    {selectedSku.detectionGranularity === 'sku_level'
                      ? 'SKU-Level Tracking'
                      : 'Brand-Level Vision AI'}
                  </span>
                </div>
                <h2 className="font-heading text-2xl font-extrabold uppercase text-[var(--text-primary)]">
                  {selectedSku.name}
                </h2>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  {selectedSku.description || 'No product description available.'}
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {[
                  { label: 'SKU Code', value: selectedSku.skuCode || 'N/A', mono: true },
                  { label: 'SAP Item Code', value: selectedSku.sapItemCode || 'N/A', mono: true },
                  { label: 'Barcode (EAN-13)', value: selectedSku.barcode || 'N/A', mono: true },
                  { label: 'Pack Size', value: selectedSku.packSize || 'N/A' },
                  { label: 'Case / Carton Config', value: selectedSku.packagingConfig || 'N/A' },
                  {
                    label: 'OOS Tracking',
                    value: selectedSku.oosTrackingEnabled ? 'Enabled' : 'Disabled'
                  },
                  {
                    label: 'Vision Detection Scope',
                    value:
                      selectedSku.detectionGranularity === 'sku_level'
                        ? 'SKU-Level (Assortment + Audit)'
                        : 'Brand-Level (Current Roboflow/n8n)'
                  },
                  { label: 'Master Status', value: selectedSku.status }
                ].map((f) => (
                  <div
                    key={f.label}
                    className="cockpit-surface-elevated rounded-[12px] p-3 flex items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <p className="text-[10px] font-bold uppercase tracking-wider text-[var(--text-muted)]">
                        {f.label}
                      </p>
                      <p
                        className={`text-xs font-semibold text-[var(--text-primary)] truncate ${
                          f.mono ? 'font-mono ov-tabular' : ''
                        }`}
                      >
                        {f.value}
                      </p>
                    </div>
                    {f.mono && f.value !== 'N/A' && (
                      <button
                        type="button"
                        onClick={() => handleCopy(f.label, f.value)}
                        className="text-[#0066FF] dark:text-[#00C8FF] shrink-0 cursor-pointer"
                        title={`Copy ${f.label}`}
                      >
                        {copiedField === f.label ? <Check size={14} /> : <Copy size={14} />}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="flex-1 overflow-y-auto px-4 md:px-6 py-4 pb-28 md:pb-8">
          <div className="max-w-6xl mx-auto space-y-3.5">
            {/* Brand-Level vs SKU-Level Architecture Notice */}
            <div className="cockpit-panel rounded-[14px] px-3.5 py-2.5 border-[#008DFF]/30 flex items-start gap-2.5 text-xs text-[var(--text-secondary)]">
              <Layers size={15} className="text-[#0066FF] dark:text-[#00C8FF] shrink-0 mt-0.5" />
              <div className="space-y-0.5">
                <p className="font-semibold text-[var(--text-primary)]">
                  Brand-Level Vision AI vs. SKU-Level Master Data
                </p>
                <p className="text-[11px] leading-relaxed">
                  Shelf recognition currently tracks performance at the <strong>brand level</strong>.
                  Official SKU codes, Focus SKU priority flags, and store assortments are managed
                  centrally in the QFI Product Master.
                </p>
              </div>
            </div>

            {loadError && (
              <div className="cockpit-panel rounded-[14px] px-3.5 py-2.5 border-amber-500/40 bg-amber-500/10 flex items-center gap-2 text-xs text-amber-700 dark:text-amber-300">
                <AlertTriangle size={14} className="shrink-0" />
                <span>{loadError}</span>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5">
              <div className="relative md:col-span-2">
                <Search
                  size={15}
                  className="absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
                />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search SKU name, brand, SAP item code, or barcode..."
                  className="w-full min-h-[44px] pl-10 pr-4 rounded-[14px] cockpit-surface-elevated text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[#008DFF]"
                />
              </div>

              <select
                value={brandFilter}
                onChange={(e) => setBrandFilter(e.target.value)}
                className="min-h-[44px] rounded-[14px] cockpit-surface-elevated px-3 text-xs font-semibold text-[var(--text-primary)]"
              >
                <option value="All">All Brands ({brands.length})</option>
                {brands.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>

              <div className="relative">
                <Store
                  size={14}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-[var(--text-muted)] pointer-events-none"
                />
                <select
                  value={outletSapFilter}
                  onChange={(e) => setOutletSapFilter(e.target.value)}
                  aria-label="Filter by outlet assortment"
                  className="w-full min-h-[44px] rounded-[14px] cockpit-surface-elevated pl-8 pr-3 text-xs font-semibold text-[var(--text-primary)]"
                >
                  <option value="All">All Outlets (Full Master)</option>
                  {outletsWithSap.map((o) => (
                    <option key={o.id} value={o.code}>
                      {o.name} (SAP {o.code})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {['All', ...CATEGORIES].map((cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`min-h-[38px] px-3.5 rounded-[12px] text-xs font-semibold cursor-pointer ${
                      categoryFilter === cat
                        ? 'bg-[#0066FF] text-white'
                        : 'cockpit-surface-elevated text-[var(--text-secondary)]'
                    }`}
                  >
                    {cat}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setFocusOnly((v) => !v)}
                className={`min-h-[38px] px-3 rounded-[12px] text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                  focusOnly
                    ? 'bg-amber-500 text-white'
                    : 'cockpit-surface-elevated text-[var(--text-secondary)]'
                }`}
              >
                <Star size={12} />
                Focus SKUs Only
              </button>
            </div>

            {outletRequirementSummary && (
              <div className="cockpit-surface-elevated rounded-[14px] p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="space-y-0.5">
                  <p className="font-bold text-[var(--text-primary)]">
                    Outlet Assortment Summary · SAP {outletRequirementSummary.sapCode} ({outletRequirementSummary.category})
                  </p>
                  <p className="text-[11px] text-[var(--text-secondary)]">
                    {outletRequirementSummary.brandLevelNote}
                  </p>
                </div>
                <div className="flex items-center gap-3 font-mono text-[11px] ov-tabular">
                  <span className="text-[#0066FF] dark:text-[#00C8FF] font-bold">
                    Listed: {outletRequirementSummary.totalListedSkus}
                  </span>
                  <span className="text-emerald-600 dark:text-[#22C55E] font-bold">
                    Mandatory: {outletRequirementSummary.mandatorySkus.length}
                  </span>
                  <span className="text-amber-600 dark:text-[#FFB800] font-bold">
                    Focus: {outletRequirementSummary.focusSkus.length}
                  </span>
                </div>
              </div>
            )}

            {isLoading ? (
              <div className="cockpit-panel rounded-[16px] p-10 flex flex-col items-center justify-center gap-2 text-xs text-[var(--text-secondary)]">
                <Loader2 size={22} className="animate-spin text-[#008DFF]" />
                <span>Loading QFI product catalogue…</span>
              </div>
            ) : products.length === 0 ? (
              <div className="cockpit-panel rounded-[16px] p-8 text-center space-y-3">
                <div className="w-12 h-12 rounded-[14px] cockpit-surface-elevated mx-auto flex items-center justify-center text-amber-500">
                  {isConfigured ? <Database size={22} /> : <ShieldAlert size={22} />}
                </div>
                <p className="font-heading text-lg font-bold uppercase text-[var(--text-primary)]">
                  Product Catalogue Unavailable
                </p>
                <p className="text-xs text-[var(--text-secondary)] max-w-lg mx-auto leading-relaxed">
                  No active SKU records have been published to the catalogue yet. Please contact your
                  Modern Trade Supervisor if you need outlet assortment details.
                </p>
              </div>
            ) : filtered.length === 0 ? (
              <div className="cockpit-panel rounded-[16px] p-8 text-center space-y-2">
                <BookOpen size={24} className="mx-auto text-amber-600 dark:text-[#FFB800]" />
                <p className="font-heading text-lg font-bold uppercase text-[var(--text-primary)]">
                  No Matching SKUs
                </p>
                <p className="text-xs text-[var(--text-secondary)]">
                  {outletSapFilter !== 'All'
                    ? 'No active assortment records match the selected outlet and filters.'
                    : 'Clear search or adjust category, brand, or Focus SKU filters.'}
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {filtered.map((sku) => {
                  const outletListing = assortmentBySkuForOutlet.get(sku.skuCode.trim().toUpperCase());
                  return (
                    <button
                      key={sku.skuCode}
                      type="button"
                      onClick={() => setSelectedSku(sku)}
                      className="cockpit-panel rounded-[15px] p-3 text-left hover:border-[#008DFF] transition-all cursor-pointer active:scale-[0.99] space-y-2.5"
                    >
                      <PackshotFrame sku={sku} />
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span
                            className="px-2 py-0.5 rounded-[6px] text-[10px] font-bold uppercase text-white"
                            style={{ backgroundColor: sku.brandColor || '#0066FF' }}
                          >
                            {sku.brand}
                          </span>
                          <div className="flex items-center gap-1.5">
                            {(sku.focusSku || outletListing?.focusSku) && (
                              <span className="px-1.5 py-0.5 rounded-[5px] bg-amber-500/15 text-[9px] font-bold uppercase text-amber-600 dark:text-[#FFB800]">
                                Focus
                              </span>
                            )}
                            {outletListing?.mandatoryFlag && (
                              <span className="px-1.5 py-0.5 rounded-[5px] bg-emerald-500/15 text-[9px] font-bold uppercase text-emerald-600 dark:text-[#22C55E]">
                                Mandatory
                              </span>
                            )}
                            <span className="text-[10px] font-semibold text-[var(--text-muted)]">
                              {sku.category}
                            </span>
                          </div>
                        </div>
                        <p className="font-heading text-base font-bold uppercase text-[var(--text-primary)] leading-tight truncate">
                          {sku.name}
                        </p>
                        <div className="flex items-center justify-between text-[10px] text-[var(--text-secondary)] font-mono ov-tabular">
                          <span>SAP {sku.sapItemCode || 'N/A'}</span>
                          <span>{sku.packSize || 'N/A'}</span>
                        </div>
                        <div className="flex items-center justify-between gap-1 text-[10px] text-[var(--text-muted)] font-mono ov-tabular">
                          <span className="flex items-center gap-1 truncate">
                            <Barcode size={11} />
                            {sku.barcode || 'No barcode'}
                          </span>
                          {outletListing?.targetFacings !== null &&
                            outletListing?.targetFacings !== undefined && (
                              <span className="text-[#0066FF] dark:text-[#00C8FF] font-semibold shrink-0">
                                {outletListing.targetFacings} facings
                              </span>
                            )}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
