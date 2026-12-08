export type EnvClassification =
  | 'mandatory_production'
  | 'required_per_integration'
  | 'optional'
  | 'deprecated_redundant';

export type EnvScope = 'server_only' | 'browser_safe_public';

export interface EnvChecklistItem {
  key: string;
  classification: EnvClassification;
  scope: EnvScope;
  integration: string;
  configured: boolean;
  valid: boolean;
  issue?: string;
}

export interface ServerConfig {
  isProductionRuntime: boolean;
  isPreviewRuntime: boolean;
  isVercelRuntime: boolean;
  appUrl: string;
  trustedAppOrigins: string[];
  sessionSecret: string;
  allowDemoLoginEnv: string;
  pjpDefaultSecurityPin: string;
  execPinHashesJson: string;
  useSheetsV2: boolean;
  sheetsV2Url: string;
  sheetsV2ApiKey: string;
  appsScriptUrl: string;
  adminConfigSecret: string;
  auditSpreadsheetId: string;
  auditSpreadsheetUrl: string;
  auditDriveFolderId: string;
  auditDriveFolderUrl: string;
  pjpMasterSheetId: string;
  pjpMasterSheetUrl: string;
  pjpTabGids: {
    customerMaster: string;
    executiveAssignments: string;
    pjpSchedule: string;
    executives: string;
    productMaster: string;
    outletAssortment: string;
  };
  planogramsWebAppUrl: string;
  planogramApiKey: string;
  n8nWebhookUrl: string;
  n8nSheetWriteWebhookUrl: string;
  n8nCallbackSecret: string;
  n8nApiUrl: string;
  n8nApiKey: string;
  allowLocalVisionJobStore: boolean;
  auditHistoryDefaultDays: number;
  googleMapsClientKey: string;
  googleMapsServerKey: string;
  googleMapsMapId: string;
}

function readEnv(key: string): string {
  return String(process.env[key] || '').trim();
}

function normalizeUrlOriginOrRaw(raw: string): string {
  const clean = raw.trim().replace(/\/+$/, '');
  if (!clean) return '';
  return clean;
}

function isValidHttpsUrl(raw: string): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:' && Boolean(parsed.hostname);
  } catch {
    return false;
  }
}

export function isValidSheetGid(raw: string | number | undefined | null): boolean {
  if (raw === undefined || raw === null) return false;
  const trimmed = String(raw).trim();
  return trimmed !== '' && /^\d+$/.test(trimmed);
}

export function isProductionRuntime(): boolean {
  return process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production';
}

export function isPreviewOrVercelRuntime(): boolean {
  return Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
}

export function getServerConfig(): ServerConfig {
  const isProd = isProductionRuntime();
  const isPreview = process.env.VERCEL_ENV === 'preview';
  const isVercel = isPreviewOrVercelRuntime();

  const auditSpreadsheetId = readEnv('AUDIT_SPREADSHEET_ID');
  const auditDriveFolderId = readEnv('AUDIT_DRIVE_FOLDER_ID');
  const pjpMasterSheetId = readEnv('PJP_MASTER_SHEET_ID');

  const trustedRaw = readEnv('TRUSTED_APP_ORIGINS');
  const trustedOrigins = new Set<string>();
  const appUrl = normalizeUrlOriginOrRaw(readEnv('APP_URL'));
  if (appUrl) trustedOrigins.add(appUrl);
  const vercelProdUrl = readEnv('VERCEL_PROJECT_PRODUCTION_URL');
  if (vercelProdUrl) trustedOrigins.add(`https://${vercelProdUrl.replace(/^https?:\/\//i, '')}`);
  const vercelUrl = readEnv('VERCEL_URL');
  if (vercelUrl) trustedOrigins.add(`https://${vercelUrl.replace(/^https?:\/\//i, '')}`);
  if (trustedRaw) {
    for (const part of trustedRaw.split(',')) {
      const clean = normalizeUrlOriginOrRaw(part);
      if (clean) trustedOrigins.add(clean);
    }
  }

  const pjpMasterSheetUrl = pjpMasterSheetId
    ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(pjpMasterSheetId)}/edit?usp=sharing`
    : '';

  const auditSpreadsheetUrl = auditSpreadsheetId
    ? `https://docs.google.com/spreadsheets/d/${encodeURIComponent(auditSpreadsheetId)}/edit`
    : '';

  const auditDriveFolderUrl = auditDriveFolderId
    ? `https://drive.google.com/drive/folders/${encodeURIComponent(auditDriveFolderId)}`
    : '';

  const rawDefaultDays = Number(readEnv('AUDIT_HISTORY_DEFAULT_DAYS') || 30);
  const auditHistoryDefaultDays = Math.min(
    90,
    Math.max(1, Number.isFinite(rawDefaultDays) ? rawDefaultDays : 30)
  );

  return {
    isProductionRuntime: isProd,
    isPreviewRuntime: isPreview,
    isVercelRuntime: isVercel,
    appUrl,
    trustedAppOrigins: Array.from(trustedOrigins),
    sessionSecret: readEnv('SESSION_SECRET'),
    allowDemoLoginEnv: readEnv('ALLOW_DEMO_LOGIN').toLowerCase(),
    pjpDefaultSecurityPin: readEnv('PJP_DEFAULT_SECURITY_PIN'),
    execPinHashesJson: readEnv('EXEC_PIN_HASHES_JSON'),
    useSheetsV2: readEnv('USE_SHEETS_V2').toLowerCase() === 'true',
    sheetsV2Url: readEnv('SHEETS_V2_URL'),
    sheetsV2ApiKey: readEnv('SHEETS_V2_API_KEY'),
    appsScriptUrl: readEnv('APPS_SCRIPT_URL'),
    adminConfigSecret: readEnv('ADMIN_CONFIG_SECRET'),
    auditSpreadsheetId,
    auditSpreadsheetUrl,
    auditDriveFolderId,
    auditDriveFolderUrl,
    pjpMasterSheetId,
    pjpMasterSheetUrl,
    pjpTabGids: {
      customerMaster: readEnv('PJP_GID_CUSTOMER_MASTER'),
      executiveAssignments: readEnv('PJP_GID_ASSIGNMENTS'),
      pjpSchedule: readEnv('PJP_GID_SCHEDULE'),
      executives: readEnv('PJP_GID_EXECUTIVES'),
      productMaster: readEnv('PJP_GID_PRODUCT_MASTER'),
      outletAssortment: readEnv('PJP_GID_OUTLET_ASSORTMENT')
    },
    planogramsWebAppUrl: readEnv('PLANOGRAMS_WEB_APP_URL'),
    planogramApiKey: readEnv('PLANOGRAM_API_KEY'),
    n8nWebhookUrl: readEnv('N8N_WEBHOOK_URL') || readEnv('VITE_N8N_WEBHOOK_URL'),
    n8nSheetWriteWebhookUrl:
      readEnv('N8N_SHEET_WRITE_WEBHOOK_URL') || readEnv('VITE_N8N_SHEET_WRITE_WEBHOOK_URL'),
    n8nCallbackSecret: readEnv('N8N_CALLBACK_SECRET'),
    n8nApiUrl: readEnv('N8N_API_URL').replace(/\/+$/, ''),
    n8nApiKey: readEnv('N8N_API_KEY'),
    allowLocalVisionJobStore:
      !isProd && !isVercel
        ? readEnv('ALLOW_LOCAL_VISION_JOB_STORE').toLowerCase() !== 'false'
        : readEnv('ALLOW_LOCAL_VISION_JOB_STORE').toLowerCase() === 'true',
    auditHistoryDefaultDays,
    googleMapsClientKey: readEnv('VITE_GOOGLE_MAPS_API_KEY') || readEnv('GOOGLE_MAPS_API_KEY'),
    googleMapsServerKey:
      readEnv('GOOGLE_MAPS_API_KEY') ||
      readEnv('GOOGLE_MAPS_SERVER_API_KEY') ||
      readEnv('VITE_GOOGLE_MAPS_API_KEY') ||
      readEnv('MAPS_API_KEY'),
    googleMapsMapId: readEnv('VITE_GOOGLE_MAPS_MAP_ID') || readEnv('GOOGLE_MAPS_MAP_ID')
  };
}

export function isPjpCoreConfigured(cfg: ServerConfig = getServerConfig()): boolean {
  return Boolean(
    cfg.pjpMasterSheetId &&
      isValidSheetGid(cfg.pjpTabGids.customerMaster) &&
      isValidSheetGid(cfg.pjpTabGids.executiveAssignments) &&
      isValidSheetGid(cfg.pjpTabGids.pjpSchedule) &&
      isValidSheetGid(cfg.pjpTabGids.executives)
  );
}

export function isExecutivesSheetConfigured(cfg: ServerConfig = getServerConfig()): boolean {
  return Boolean(cfg.pjpMasterSheetId && isValidSheetGid(cfg.pjpTabGids.executives));
}

export interface EnvValidationReport {
  okForProduction: boolean;
  isProductionRuntime: boolean;
  summary: {
    mandatoryTotal: number;
    mandatoryValid: number;
    integrationTotal: number;
    integrationValid: number;
  };
  missingMandatory: string[];
  checks: EnvChecklistItem[];
}

/**
 * Generates a strictly secret-free validation checklist of environment variables.
 * Never returns raw secrets, URLs, keys, or credential hashes.
 */
export function getEnvValidationReport(cfg: ServerConfig = getServerConfig()): EnvValidationReport {
  let validExecJson = true;
  if (cfg.execPinHashesJson) {
    try {
      const parsed = JSON.parse(cfg.execPinHashesJson);
      validExecJson = Boolean(parsed && typeof parsed === 'object' && !Array.isArray(parsed));
    } catch {
      validExecJson = false;
    }
  }

  const demoEnvSafeForProd = cfg.allowDemoLoginEnv === '' || cfg.allowDemoLoginEnv === 'false';
  const sessionSecretValid = cfg.sessionSecret.length >= 32;
  const localStoreSafeForProd = !cfg.allowLocalVisionJobStore;

  const checks: EnvChecklistItem[] = [
    {
      key: 'SESSION_SECRET',
      classification: 'mandatory_production',
      scope: 'server_only',
      integration: 'auth',
      configured: Boolean(cfg.sessionSecret),
      valid: sessionSecretValid,
      ...(sessionSecretValid ? {} : { issue: 'Must be configured with at least 32 characters in production.' })
    },
    {
      key: 'ALLOW_DEMO_LOGIN',
      classification: 'mandatory_production',
      scope: 'server_only',
      integration: 'auth',
      configured: Boolean(cfg.allowDemoLoginEnv),
      valid: demoEnvSafeForProd,
      ...(demoEnvSafeForProd ? {} : { issue: 'Must not be "true" in production or preview environments.' })
    },
    {
      key: 'ALLOW_LOCAL_VISION_JOB_STORE',
      classification: 'mandatory_production',
      scope: 'server_only',
      integration: 'vision_jobs',
      configured: Boolean(readEnv('ALLOW_LOCAL_VISION_JOB_STORE')),
      valid: localStoreSafeForProd,
      ...(localStoreSafeForProd ? {} : { issue: 'Must be "false" in production serverless deployments.' })
    },
    {
      key: 'PJP_MASTER_SHEET_ID',
      classification: 'mandatory_production',
      scope: 'server_only',
      integration: 'pjp_master',
      configured: Boolean(cfg.pjpMasterSheetId),
      valid: Boolean(cfg.pjpMasterSheetId),
      ...(cfg.pjpMasterSheetId ? {} : { issue: 'Required for Executives, Customer Master, Assignments, and PJP Schedule.' })
    },
    {
      key: 'PJP_GID_EXECUTIVES',
      classification: 'mandatory_production',
      scope: 'server_only',
      integration: 'pjp_master',
      configured: cfg.pjpTabGids.executives !== '',
      valid: isValidSheetGid(cfg.pjpTabGids.executives),
      ...(isValidSheetGid(cfg.pjpTabGids.executives)
        ? {}
        : { issue: 'Required numeric Executives sheet tab GID (0 is valid).' })
    },
    {
      key: 'PJP_GID_CUSTOMER_MASTER',
      classification: 'mandatory_production',
      scope: 'server_only',
      integration: 'pjp_master',
      configured: cfg.pjpTabGids.customerMaster !== '',
      valid: isValidSheetGid(cfg.pjpTabGids.customerMaster),
      ...(isValidSheetGid(cfg.pjpTabGids.customerMaster)
        ? {}
        : { issue: 'Required numeric Customer_Master sheet tab GID (0 is valid).' })
    },
    {
      key: 'PJP_GID_ASSIGNMENTS',
      classification: 'mandatory_production',
      scope: 'server_only',
      integration: 'pjp_master',
      configured: cfg.pjpTabGids.executiveAssignments !== '',
      valid: isValidSheetGid(cfg.pjpTabGids.executiveAssignments),
      ...(isValidSheetGid(cfg.pjpTabGids.executiveAssignments)
        ? {}
        : { issue: 'Required numeric Executive_Assignments sheet tab GID (0 is valid).' })
    },
    {
      key: 'PJP_GID_SCHEDULE',
      classification: 'mandatory_production',
      scope: 'server_only',
      integration: 'pjp_master',
      configured: cfg.pjpTabGids.pjpSchedule !== '',
      valid: isValidSheetGid(cfg.pjpTabGids.pjpSchedule),
      ...(isValidSheetGid(cfg.pjpTabGids.pjpSchedule)
        ? {}
        : { issue: 'Required numeric PJP_Schedule sheet tab GID (0 is valid).' })
    },
    {
      key: 'SHEETS_V2_URL',
      classification: 'mandatory_production',
      scope: 'server_only',
      integration: 'sheets_v2',
      configured: Boolean(cfg.sheetsV2Url),
      valid: cfg.useSheetsV2 && isValidHttpsUrl(cfg.sheetsV2Url),
      ...(cfg.useSheetsV2 && isValidHttpsUrl(cfg.sheetsV2Url)
        ? {}
        : { issue: 'Required HTTPS Apps Script V2 Web App URL when USE_SHEETS_V2="true".' })
    },
    {
      key: 'SHEETS_V2_API_KEY',
      classification: 'mandatory_production',
      scope: 'server_only',
      integration: 'sheets_v2',
      configured: Boolean(cfg.sheetsV2ApiKey),
      valid: Boolean(cfg.sheetsV2ApiKey),
      ...(cfg.sheetsV2ApiKey ? {} : { issue: 'Required server API key for Sheets V2 persistence.' })
    },
    {
      key: 'PLANOGRAMS_WEB_APP_URL',
      classification: 'required_per_integration',
      scope: 'server_only',
      integration: 'planograms',
      configured: Boolean(cfg.planogramsWebAppUrl),
      valid: isValidHttpsUrl(cfg.planogramsWebAppUrl),
      ...(isValidHttpsUrl(cfg.planogramsWebAppUrl)
        ? {}
        : { issue: 'Required HTTPS Planograms Apps Script endpoint for planogram sync/governance.' })
    },
    {
      key: 'PLANOGRAM_API_KEY',
      classification: 'required_per_integration',
      scope: 'server_only',
      integration: 'planograms',
      configured: Boolean(cfg.planogramApiKey),
      valid: Boolean(cfg.planogramApiKey),
      ...(cfg.planogramApiKey ? {} : { issue: 'Required for supervisor planogram writes/lifecycle updates.' })
    },
    {
      key: 'VITE_N8N_WEBHOOK_URL',
      classification: 'required_per_integration',
      scope: 'browser_safe_public',
      integration: 'n8n_vision',
      configured: Boolean(cfg.n8nWebhookUrl),
      valid: isValidHttpsUrl(cfg.n8nWebhookUrl),
      ...(isValidHttpsUrl(cfg.n8nWebhookUrl)
        ? {}
        : { issue: 'Required HTTPS n8n webhook URL for shelf image CV audits.' })
    },
    {
      key: 'N8N_CALLBACK_SECRET',
      classification: 'required_per_integration',
      scope: 'server_only',
      integration: 'n8n_vision',
      configured: Boolean(cfg.n8nCallbackSecret),
      valid: Boolean(cfg.n8nCallbackSecret),
      ...(cfg.n8nCallbackSecret ? {} : { issue: 'Recommended dedicated secret for n8n async job callbacks.' })
    },
    {
      key: 'N8N_API_URL',
      classification: 'required_per_integration',
      scope: 'server_only',
      integration: 'n8n_reconciliation',
      configured: Boolean(cfg.n8nApiUrl),
      valid: isValidHttpsUrl(cfg.n8nApiUrl),
      ...(isValidHttpsUrl(cfg.n8nApiUrl) ? {} : { issue: 'Required HTTPS base URL for n8n execution reconciliation.' })
    },
    {
      key: 'N8N_API_KEY',
      classification: 'required_per_integration',
      scope: 'server_only',
      integration: 'n8n_reconciliation',
      configured: Boolean(cfg.n8nApiKey),
      valid: Boolean(cfg.n8nApiKey),
      ...(cfg.n8nApiKey ? {} : { issue: 'Required API key for n8n execution reconciliation.' })
    },
    {
      key: 'VITE_GOOGLE_MAPS_API_KEY',
      classification: 'required_per_integration',
      scope: 'browser_safe_public',
      integration: 'google_maps',
      configured: Boolean(cfg.googleMapsClientKey),
      valid: Boolean(cfg.googleMapsClientKey),
      ...(cfg.googleMapsClientKey ? {} : { issue: 'Required public key for GeoIntel Google Map rendering.' })
    },
    {
      key: 'GOOGLE_MAPS_API_KEY',
      classification: 'required_per_integration',
      scope: 'server_only',
      integration: 'google_maps',
      configured: Boolean(cfg.googleMapsServerKey),
      valid: Boolean(cfg.googleMapsServerKey),
      ...(cfg.googleMapsServerKey ? {} : { issue: 'Required server key for /api/map/route & /api/pjp/optimize-route.' })
    },
    {
      key: 'ADMIN_CONFIG_SECRET',
      classification: 'optional',
      scope: 'server_only',
      integration: 'admin',
      configured: Boolean(cfg.adminConfigSecret),
      valid: true
    },
    {
      key: 'EXEC_PIN_HASHES_JSON',
      classification: 'optional',
      scope: 'server_only',
      integration: 'auth',
      configured: Boolean(cfg.execPinHashesJson),
      valid: validExecJson,
      ...(validExecJson ? {} : { issue: 'Must be valid JSON mapping username to PIN or scrypt hash.' })
    },
    {
      key: 'PJP_GID_PRODUCT_MASTER',
      classification: 'optional',
      scope: 'server_only',
      integration: 'product_master',
      configured: isValidSheetGid(cfg.pjpTabGids.productMaster),
      valid: true
    },
    {
      key: 'PJP_GID_OUTLET_ASSORTMENT',
      classification: 'optional',
      scope: 'server_only',
      integration: 'product_master',
      configured: isValidSheetGid(cfg.pjpTabGids.outletAssortment),
      valid: true
    },
    {
      key: 'PJP_DEFAULT_SECURITY_PIN',
      classification: 'deprecated_redundant',
      scope: 'server_only',
      integration: 'auth',
      configured: Boolean(cfg.pjpDefaultSecurityPin),
      valid: !cfg.pjpDefaultSecurityPin,
      ...(cfg.pjpDefaultSecurityPin
        ? { issue: 'Deprecated shared fallback PIN; ignored in production. Use Executives sheet PINs or EXEC_PIN_HASHES_JSON.' }
        : {})
    }
  ];

  const mandatory = checks.filter((c) => c.classification === 'mandatory_production');
  const integrations = checks.filter((c) => c.classification === 'required_per_integration');
  const missingMandatory = mandatory.filter((c) => !c.valid).map((c) => c.key);

  return {
    okForProduction: missingMandatory.length === 0,
    isProductionRuntime: cfg.isProductionRuntime,
    summary: {
      mandatoryTotal: mandatory.length,
      mandatoryValid: mandatory.filter((c) => c.valid).length,
      integrationTotal: integrations.length,
      integrationValid: integrations.filter((c) => c.valid).length
    },
    missingMandatory,
    checks
  };
}
