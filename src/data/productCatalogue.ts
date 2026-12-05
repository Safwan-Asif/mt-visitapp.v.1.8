import { CatalogSku } from '../types';

/**
 * MW-03 Governance Rule:
 * Synthetic/hardcoded QFI SKUs, fake barcodes, and placeholder packshots have been permanently removed.
 * Official SKU master records are served exclusively from the `Product_Master` and `Outlet_Assortment`
 * tabs in the PJP Master Data Google Spreadsheet via `/api/products` and `/api/products/assortment`.
 */
export const QFI_PRODUCT_CATALOGUE: CatalogSku[] = [];

export const PRODUCT_MASTER_SCHEMA_COLUMNS = [
  'sku_code',
  'sap_item_code',
  'barcode',
  'product_name',
  'brand',
  'category',
  'sub_category',
  'pack_size',
  'packaging_config',
  'unit_weight_g',
  'focus_sku',
  'oos_tracking_enabled',
  'detection_granularity',
  'status',
  'packshot_url',
  'description',
  'effective_from',
  'updated_at'
] as const;

export const OUTLET_ASSORTMENT_SCHEMA_COLUMNS = [
  'assortment_id',
  'sap_code',
  'sku_code',
  'mandatory_flag',
  'focus_sku',
  'target_facings',
  'planogram_row',
  'listing_status',
  'effective_from',
  'effective_to',
  'notes',
  'updated_at'
] as const;
