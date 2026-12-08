import {
  CategoryType,
  DetectionGranularity,
  OutletAssortmentRecord,
  ProductMasterRecord
} from '../types';
import { apiFetch } from '../utils/authSession';
import { normalizeSapCode } from './planogramService';

export type CatalogSyncState = 'live' | 'empty' | 'stale_cache' | 'unavailable';

export interface ProductMasterFetchResult {
  products: ProductMasterRecord[];
  configured: boolean;
  status: CatalogSyncState;
  source: string;
  fetchedAt: number;
  error?: string;
}

export interface OutletAssortmentFetchResult {
  assortment: OutletAssortmentRecord[];
  configured: boolean;
  status: CatalogSyncState;
  source: string;
  fetchedAt: number;
  error?: string;
}

export interface OutletSkuRequirementSummary {
  sapCode: string;
  category: CategoryType;
  totalListedSkus: number;
  mandatorySkus: Array<{
    product: ProductMasterRecord;
    assortment: OutletAssortmentRecord;
  }>;
  focusSkus: Array<{
    product: ProductMasterRecord;
    assortment: OutletAssortmentRecord;
  }>;
  detectionCapability: DetectionGranularity;
  brandLevelNote: string;
}

export interface FocusSkuEvaluationResult {
  sapCode: string;
  category: CategoryType;
  detectionGranularity: DetectionGranularity;
  totalFocusSkus: number;
  verifiedPresentCount: number | null;
  missingSkuCodes: string[];
  focusSkuCompliancePct: number | null;
  basisLabel: string;
}

let cachedProducts: ProductMasterFetchResult | null = null;
const cachedAssortmentByKey = new Map<string, OutletAssortmentFetchResult>();

export function clearProductMasterCache(): void {
  cachedProducts = null;
  cachedAssortmentByKey.clear();
}

export async function fetchProductMaster(
  options: { force?: boolean; category?: string } = {}
): Promise<ProductMasterFetchResult> {
  if (
    !options.force &&
    !options.category &&
    cachedProducts &&
    cachedProducts.status !== 'stale_cache' &&
    cachedProducts.status !== 'unavailable' &&
    Date.now() - cachedProducts.fetchedAt < 5 * 60 * 1000
  ) {
    return cachedProducts;
  }

  try {
    const params = new URLSearchParams();
    if (options.force) params.set('force', '1');
    if (options.category && options.category !== 'All') params.set('category', options.category);
    const qs = params.toString();

    const res = await apiFetch(`/api/products${qs ? `?${qs}` : ''}`);
    const json = await res.json().catch(() => null);

    if (res.ok && json?.ok === true && Array.isArray(json.products)) {
      const products = json.products as ProductMasterRecord[];
      const status: CatalogSyncState =
        json.status === 'stale_cache'
          ? 'stale_cache'
          : json.status === 'empty' || products.length === 0
          ? 'empty'
          : 'live';
      const result: ProductMasterFetchResult = {
        products,
        configured: Boolean(json.configured),
        status,
        source: String(json.source || 'pjp_master_sheet'),
        fetchedAt: Number(json.fetchedAt) || Date.now(),
        ...(typeof json.warning === 'string' ? { error: json.warning } : {})
      };
      if ((!options.category || options.category === 'All') && status !== 'stale_cache') {
        cachedProducts = result;
      }
      return result;
    }

    const errMsg = (json && typeof json.error === 'string' && json.error) || `HTTP ${res.status}`;
    if (cachedProducts) {
      return {
        ...cachedProducts,
        status: 'stale_cache',
        source: 'stale_cache',
        error: errMsg
      };
    }
    return {
      products: [],
      configured: false,
      status: 'unavailable',
      source: 'unavailable',
      fetchedAt: Date.now(),
      error: errMsg
    };
  } catch (err: any) {
    const errMsg = err?.message || 'Unable to fetch Product Master';
    if (cachedProducts) {
      return {
        ...cachedProducts,
        status: 'stale_cache',
        source: 'stale_cache',
        error: errMsg
      };
    }
    return {
      products: [],
      configured: false,
      status: 'unavailable',
      source: 'unavailable',
      fetchedAt: Date.now(),
      error: errMsg
    };
  }
}

export async function fetchOutletAssortment(
  options: { sapCode?: string; force?: boolean } = {}
): Promise<OutletAssortmentFetchResult> {
  const cleanSap = normalizeSapCode(options.sapCode);
  const cacheKey = cleanSap || '__all__';
  const existing = cachedAssortmentByKey.get(cacheKey);

  if (
    !options.force &&
    existing &&
    existing.status !== 'stale_cache' &&
    existing.status !== 'unavailable' &&
    Date.now() - existing.fetchedAt < 5 * 60 * 1000
  ) {
    return existing;
  }

  try {
    const params = new URLSearchParams();
    if (cleanSap) params.set('sapCode', cleanSap);
    if (options.force) params.set('force', '1');
    const qs = params.toString();

    const res = await apiFetch(`/api/products/assortment${qs ? `?${qs}` : ''}`);
    const json = await res.json().catch(() => null);

    if (res.ok && json?.ok === true && Array.isArray(json.assortment)) {
      const assortment = json.assortment as OutletAssortmentRecord[];
      const status: CatalogSyncState =
        json.status === 'stale_cache'
          ? 'stale_cache'
          : json.status === 'empty' || assortment.length === 0
          ? 'empty'
          : 'live';
      const result: OutletAssortmentFetchResult = {
        assortment,
        configured: Boolean(json.configured),
        status,
        source: String(json.source || 'pjp_master_sheet'),
        fetchedAt: Number(json.fetchedAt) || Date.now(),
        ...(typeof json.warning === 'string' ? { error: json.warning } : {})
      };
      if (status !== 'stale_cache') {
        cachedAssortmentByKey.set(cacheKey, result);
      }
      return result;
    }

    const errMsg = (json && typeof json.error === 'string' && json.error) || `HTTP ${res.status}`;
    if (existing) {
      return {
        ...existing,
        status: 'stale_cache',
        source: 'stale_cache',
        error: errMsg
      };
    }
    return {
      assortment: [],
      configured: false,
      status: 'unavailable',
      source: 'unavailable',
      fetchedAt: Date.now(),
      error: errMsg
    };
  } catch (err: any) {
    const errMsg = err?.message || 'Unable to fetch Outlet Assortment';
    if (existing) {
      return {
        ...existing,
        status: 'stale_cache',
        source: 'stale_cache',
        error: errMsg
      };
    }
    return {
      assortment: [],
      configured: false,
      status: 'unavailable',
      source: 'unavailable',
      fetchedAt: Date.now(),
      error: errMsg
    };
  }
}

/**
 * Connects authoritative Product_Master + Outlet_Assortment records to OOS tracking,
 * Focus SKU compliance, and Planogram SKU requirements for a given outlet & category.
 *
 * Explicitly preserves the distinction between:
 * - `brand_level`: Current Roboflow / n8n shelf computer vision (detects brands, not individual pack sizes/SKUs).
 * - `sku_level`: Requires SKU-level assortment mapping + SKU-level audit confirmation (or future SKU CV model).
 */
export function resolveOutletSkuRequirements(params: {
  sapCode: string;
  category: CategoryType;
  products: ProductMasterRecord[];
  assortment: OutletAssortmentRecord[];
}): OutletSkuRequirementSummary {
  const cleanSap = normalizeSapCode(params.sapCode);
  const prodBySku = new Map<string, ProductMasterRecord>();
  params.products.forEach((p) => {
    if (p.skuCode) prodBySku.set(p.skuCode.trim().toUpperCase(), p);
  });

  const activeListed = params.assortment.filter(
    (a) =>
      normalizeSapCode(a.sapCode) === cleanSap &&
      String(a.listingStatus || 'Listed').toLowerCase() === 'listed'
  );

  const paired = activeListed
    .map((a) => ({
      assortment: a,
      product: prodBySku.get(a.skuCode.trim().toUpperCase())
    }))
    .filter(
      (x): x is { assortment: OutletAssortmentRecord; product: ProductMasterRecord } =>
        Boolean(x.product && x.product.category === params.category && x.product.status === 'Active')
    );

  const mandatorySkus = paired.filter((x) => x.assortment.mandatoryFlag);
  const focusSkus = paired.filter((x) => x.assortment.focusSku || x.product.focusSku);
  const hasSkuLevelCapable = paired.some((x) => x.product.detectionGranularity === 'sku_level');

  return {
    sapCode: cleanSap,
    category: params.category,
    totalListedSkus: paired.length,
    mandatorySkus,
    focusSkus,
    detectionCapability: hasSkuLevelCapable ? 'sku_level' : 'brand_level',
    brandLevelNote: hasSkuLevelCapable
      ? 'SKU-level assortment configured; verify pack-level presence during audit.'
      : 'Current Vision AI detects at brand level; SKU-level OOS and Focus SKU status require manual confirmation or future SKU-level vision models.'
  };
}

/**
 * Evaluates Focus SKU compliance strictly from verified SKU-level data when available.
 * Never fabricates a score from Planogram Compliance or brand-level Vision AI alone.
 */
export function evaluateFocusSkuCompliance(params: {
  sapCode: string;
  category: CategoryType;
  products: ProductMasterRecord[];
  assortment: OutletAssortmentRecord[];
  confirmedPresentSkuCodes?: string[] | null;
}): FocusSkuEvaluationResult {
  const reqs = resolveOutletSkuRequirements(params);
  const totalFocusSkus = reqs.focusSkus.length;

  if (totalFocusSkus === 0) {
    return {
      sapCode: reqs.sapCode,
      category: params.category,
      detectionGranularity: reqs.detectionCapability,
      totalFocusSkus: 0,
      verifiedPresentCount: null,
      missingSkuCodes: [],
      focusSkuCompliancePct: null,
      basisLabel: 'N/A — No Focus SKUs configured for this outlet/category in Outlet_Assortment'
    };
  }

  // If no SKU-level confirmation array was captured (e.g., brand-level CV only), return null (N/A)
  if (!Array.isArray(params.confirmedPresentSkuCodes)) {
    return {
      sapCode: reqs.sapCode,
      category: params.category,
      detectionGranularity: 'brand_level',
      totalFocusSkus,
      verifiedPresentCount: null,
      missingSkuCodes: [],
      focusSkuCompliancePct: null,
      basisLabel:
        'N/A — Vision AI is brand-level only; SKU-level confirmation was not recorded for this audit'
    };
  }

  const presentSet = new Set(params.confirmedPresentSkuCodes.map((s) => s.trim().toUpperCase()));
  const missingSkuCodes: string[] = [];
  let presentCount = 0;

  for (const item of reqs.focusSkus) {
    const skuKey = item.product.skuCode.trim().toUpperCase();
    if (presentSet.has(skuKey)) {
      presentCount += 1;
    } else {
      missingSkuCodes.push(item.product.skuCode);
    }
  }

  return {
    sapCode: reqs.sapCode,
    category: params.category,
    detectionGranularity: 'sku_level',
    totalFocusSkus,
    verifiedPresentCount: presentCount,
    missingSkuCodes,
    focusSkuCompliancePct: Math.round((presentCount / totalFocusSkus) * 100),
    basisLabel: `SKU-level verified (${presentCount}/${totalFocusSkus} Focus SKUs present)`
  };
}
