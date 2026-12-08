import { Outlet, CategoryType } from './types';

export const CATEGORIES: CategoryType[] = ['Edible Oil', 'Flour', 'Pasta'];

export const INITIAL_OUTLETS: Outlet[] = [];

// Strict, fixed classes specified per category:
// Flour (7 classes): F1, F2, F3, PREM, SR, KFM, OTHER
// Edible Oil (6 classes): YARA, ZAIN, ADEERA, AL RAI, DAWI, OTHER
// Pasta (4 classes): QFM, QFM PREM, ZAIN, OTHER
export const CATEGORY_BRANDS: Record<CategoryType, string[]> = {
  'Flour': ['F1', 'F2', 'F3', 'PREM', 'SR', 'KFM', 'OTHER'],
  'Edible Oil': ['YARA', 'ZAIN', 'ADEERA', 'AL RAI', 'DAWI', 'OTHER'],
  'Pasta': ['QFM', 'QFM PREM', 'ZAIN', 'OTHER']
};

export const PRODUCT_CATEGORY_BRANDS: Record<string, string[]> = {
  'flour': ['F1', 'F2', 'F3', 'PREM', 'SR', 'KFM', 'OTHER'],
  'Flour': ['F1', 'F2', 'F3', 'PREM', 'SR', 'KFM', 'OTHER'],
  'oil': ['YARA', 'ZAIN', 'ADEERA', 'AL RAI', 'DAWI', 'OTHER'],
  'edible oil': ['YARA', 'ZAIN', 'ADEERA', 'AL RAI', 'DAWI', 'OTHER'],
  'Edible Oil': ['YARA', 'ZAIN', 'ADEERA', 'AL RAI', 'DAWI', 'OTHER'],
  'pasta': ['QFM', 'QFM PREM', 'ZAIN', 'OTHER'],
  'Pasta': ['QFM', 'QFM PREM', 'ZAIN', 'OTHER']
};

export function resolveCategoryKey(cat?: string): CategoryType {
  if (!cat) return 'Edible Oil';
  const clean = cat.trim().toLowerCase();
  if (clean.includes('flour')) return 'Flour';
  if (clean.includes('pasta')) return 'Pasta';
  return 'Edible Oil';
}

export function getCategoryValidBrands(category?: string): string[] {
  const catKey = resolveCategoryKey(category);
  return CATEGORY_BRANDS[catKey];
}

export const BRAND_COLORS: Record<string, string> = {
  // Flour (7 classes)
  'F1': '#4B0082',
  'F2': '#2563EB',
  'F3': '#059669',
  'PREM': '#7C3AED',
  'SR': '#D97706',
  'KFM': '#2563EB',
  'OTHER': '#DC2626',

  // Edible Oil (6 classes)
  'YARA': '#4B0082',
  'ZAIN': '#EAB308',
  'ADEERA': '#16A34A',
  'AL RAI': '#F97316',
  'DAWI': '#9333EA',

  // Pasta (4 classes)
  'QFM': '#4B0082',
  'QFM PREM': '#7C3AED',

  // Common display normalization keys
  'PREMIUM': '#7C3AED',
  'QFM Premium': '#7C3AED',
  'QFM PREMIUM': '#7C3AED',
  'Other': '#DC2626'
};

export interface MasterOutletOption {
  id: string;
  name: string;
  rawName?: string;
  branch: string;
  address: string;
  executive: string;
  repId?: string;
  code?: string;
  account?: string;
  channel?: 'Hypermarket' | 'Supermarket' | 'Express';
  latitude?: number;
  longitude?: number;
}
