/**
 * MT Visit Audit - Google Sheet & Apps Script V2 Backend
 * 
 * Features:
 * - 9 Structured Tabs with exact snake_case columns
 * - Idempotent upserts keyed on row_key (updates existing row or batch-appends new)
 * - Header-name based dynamic column mapping (resilient to column reordering)
 * - Concurrency control via LockService (30-second lock timeout)
 * - Hierarchical Google Drive Photo storage: "MT Visit Photos / YYYY-MM / <outlet> /"
 * - API Key authentication stored in Script Properties
 * - Built-in setupSheet() one-click configuration and testSync() verification
 * 
 * Timezone: Asia/Qatar
 */

// ============================================================================
// 1. CONFIGURATION & SCHEMA DEFINITIONS
// ============================================================================

var SCHEMAS = {
  our_market_intel: [
    "row_key", "visit_id", "date", "time", "rep", "outlet", "gps_lat", "gps_lng", "category",
    "price_tag_ok", "price_tag_photo", "shelf_strip_present", "wobblers_present",
    "shelf_position", "promo_tag_present", "damaged_or_expired", "damaged_photo",
    "promoter_present", "fixed_anything", "fixed_note", "gondola_present",
    "gondola_photo", "our_promo_pallet", "our_pallet_photo", "sos_percent", "facings", "oos_skus", "synced_at",
    "rep_id", "sap_code"
  ],
  competitor_intel: [
    "row_key", "visit_id", "date", "time", "rep", "outlet", "gps_lat", "gps_lng", "category",
    "type", "brand", "brand_other", "promo_mechanic", "pack_size", "price_qar",
    "price_change", "sub_category", "photo_url", "synced_at",
    "rep_id", "sap_code"
  ],
  new_product_intel: [
    "row_key", "visit_id", "date", "time", "rep", "outlet", "gps_lat", "gps_lng", "category",
    "brand", "brand_other", "sub_category", "pack_size", "price_qar",
    "sku_description", "photo_url", "synced_at",
    "rep_id", "sap_code"
  ],
  store_intel: [
    "row_key", "visit_id", "date", "time", "rep", "outlet", "gps_lat", "gps_lng", "category",
    "back_store_visited", "backroom_stock", "oos_reason", "backroom_photo",
    "last_delivery", "oos_found", "synced_at",
    "rep_id", "sap_code"
  ],
  sales_intel: [
    "row_key", "visit_id", "date", "time", "rep", "outlet", "gps_lat", "gps_lng", "category",
    "order_received", "order_sku_count", "order_mton", "data_confidence", "synced_at",
    "rep_id", "sap_code"
  ],
  visits: [
    "visit_id", "date", "start_time", "end_time", "rep", "outlet",
    "gps_lat", "gps_lng", "data_confidence", "categories_completed", "app_version", "synced_at",
    "rep_id", "sap_code", "visit_status"
  ],
  category_audits: [
    "row_key", "timestamp", "rep_id", "rep_name", "account_name", "outlet_code",
    "outlet_name", "category", "total_facings", "share_of_shelf", "brand_breakdown",
    "discrepancy_log", "latitude", "longitude", "location_source", "price_tag_ok",
    "posm_sticker", "posm_wobbler", "needs_review", "annotated_drive_photo_url",
    "overall_score", "compliance_status", "brand_wise_pct", "company_wise_pct",
    "sos_actual_pct", "sos_target_pct", "planogram_id", "planogram_version",
    "unmapped_brands", "edited_by_rep", "synced_at",
    "audit_id", "visit_id", "date", "oos_sku_count", "original_photo_drive_url", "annotated_drive_id", "focus_sku_compliance_pct"
  ],
  planogram_compliance: [
    "row_key", "visit_id", "date", "time", "rep", "sap_code", "outlet", "category",
    "planogram_id", "planogram_version", "bay_index", "row_index", "brand",
    "planned_faces", "actual_faces", "miss_faces", "compliance_type",
    "edited_by_rep", "is_extra_bay", "synced_at"
  ],
  planogram_scorecard_acks: [
    "row_key", "visit_id", "date", "time", "rep", "sap_code", "outlet", "category",
    "planogram_id", "planogram_version", "overall_score", "compliance_status",
    "brand_compliant", "company_compliant", "edited_by_rep", "acknowledged_at",
    "executive_note", "synced_at"
  ],
  vision_jobs: [
    "audit_id", "visit_id", "outlet_id", "category", "bay_key", "rep_id", "rep_name",
    "status", "stage", "execution_id", "claim_token", "callback_id", "drive_id", "drive_url",
    "result_json", "error_message", "attempt_count", "created_at", "updated_at"
  ],
  sync_log: [
    "timestamp", "visit_id", "action", "status", "message"
  ],
  masters: [
    "brand", "category", "own_or_competitor"
  ],
  migration_log: [
    "migration_id", "run_at", "backup_spreadsheet_id", "backup_url",
    "sheets_reconciled", "rows_backfilled", "unmatched_count", "status", "notes"
  ],
  migration_unmatched: [
    "migration_id", "sheet_name", "row_number", "row_key",
    "reason", "raw_rep", "raw_outlet", "raw_date", "logged_at"
  ],
  field_requests: [
    "request_id", "client_request_id", "reference_code", "type", "priority", "status",
    "outlet_id", "outlet_sap_code", "outlet_name", "category",
    "planogram_id", "planogram_version", "description",
    "attachment_drive_id", "attachment_drive_url", "diagnostics_json",
    "created_by_rep_id", "created_by_name", "created_by_role", "created_at",
    "reviewed_by_rep_id", "reviewed_by_name", "reviewed_at", "manager_remarks",
    "resolved_at", "updated_at", "synced_at"
  ],
  field_request_history: [
    "history_id", "request_id", "reference_code", "transition_id",
    "from_status", "to_status", "actor_rep_id", "actor_name", "actor_role",
    "note", "timestamp", "synced_at"
  ]
};

var DEFAULT_MASTERS = [
  // Flour
  ["F1", "Flour", "Own"],
  ["F2", "Flour", "Own"],
  ["F3", "Flour", "Own"],
  ["SR PREM", "Flour", "Own"],
  ["KFM", "Flour", "Competitor"],
  ["Other", "Flour", "Competitor"],
  // Edible Oil
  ["Yara", "Edible Oil", "Own"],
  ["Adeera", "Edible Oil", "Own"],
  ["Zain", "Edible Oil", "Own"],
  ["Dawi", "Edible Oil", "Own"],
  ["Al Rai", "Edible Oil", "Own"],
  ["Other", "Edible Oil", "Competitor"],
  // Pasta
  ["QFM", "Pasta", "Own"],
  ["QFM PREM", "Pasta", "Own"],
  ["Zain", "Pasta", "Own"],
  ["Other", "Pasta", "Competitor"]
];

var THEME = {
  emerald: "#047857",
  teal: "#065F46",
  darkForest: "#064E3B",
  headerText: "#FFFFFF"
};

// ============================================================================
// 2. ONE-CLICK SHEET SETUP (run once)
// ============================================================================

/**
 * Creates every required tab with exact headers, frozen header rows, bold styling,
 * AutoFilters, and sensible column widths.
 */
function setupSheet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheetNames = Object.keys(SCHEMAS);

  sheetNames.forEach(function(name, idx) {
    var sheet = ss.getSheetByName(name);
    var headers = SCHEMAS[name];
    var bgColor = idx % 2 === 0 ? THEME.emerald : THEME.teal;
    if (name === "sync_log" || name === "migration_log" || name === "migration_unmatched") bgColor = "#1E293B";
    if (name === "masters") bgColor = THEME.darkForest;

    if (!sheet) {
      sheet = ss.insertSheet(name);
    }

    // If sheet already has historical rows, reconcile non-destructively (append missing headers only)
    if (sheet.getLastRow() > 1 && sheet.getLastColumn() >= 1) {
      reconcileSheetSchemaNonDestructive(ss, name, bgColor);
      return;
    }

    var cols = headers.length;

    // Ensure enough columns
    if (sheet.getMaxColumns() < cols) {
      sheet.insertColumnsAfter(sheet.getMaxColumns(), cols - sheet.getMaxColumns());
    }

    // Write header row on new/empty sheet
    var headerRange = sheet.getRange(1, 1, 1, cols);
    headerRange.setValues([headers]);
    headerRange.setFontWeight("bold");
    headerRange.setFontColor(THEME.headerText);
    headerRange.setBackground(bgColor);

    // Freeze top row
    sheet.setFrozenRows(1);

    // Setup auto filter
    try {
      var currentFilter = sheet.getFilter();
      if (currentFilter) currentFilter.remove();
      sheet.getRange(1, 1, Math.max(2, sheet.getMaxRows()), cols).createFilter();
    } catch (err) {
      Logger.log("Filter notice for " + name + ": " + err.message);
    }

    // Set sensible column widths
    for (var c = 1; c <= cols; c++) {
      var colHeader = headers[c - 1];
      if (colHeader === "row_key" || colHeader === "visit_id") {
        sheet.setColumnWidth(c, 190);
      } else if (colHeader.indexOf("photo") > -1 || colHeader.indexOf("url") > -1) {
        sheet.setColumnWidth(c, 240);
      } else if (colHeader === "outlet" || colHeader === "brand_breakdown" || colHeader === "discrepancy_log") {
        sheet.setColumnWidth(c, 220);
      } else if (colHeader === "message" || colHeader === "sku_description") {
        sheet.setColumnWidth(c, 260);
      } else if (colHeader === "date" || colHeader === "time" || colHeader === "rep" || colHeader === "category") {
        sheet.setColumnWidth(c, 120);
      } else {
        sheet.setColumnWidth(c, 130);
      }
    }

    // Populate masters sheet with seed taxonomy if empty
    if (name === "masters" && sheet.getLastRow() <= 1) {
      sheet.getRange(2, 1, DEFAULT_MASTERS.length, 3).setValues(DEFAULT_MASTERS);
    }
  });

  // Remove default 'Sheet1' if present and other sheets exist
  var defaultSheet = ss.getSheetByName("Sheet1");
  if (defaultSheet && ss.getSheets().length > 1) {
    try { ss.deleteSheet(defaultSheet); } catch (e) {}
  }

  // Ensure API_KEY exists in Script Properties using a strong random key if unset
  var props = PropertiesService.getScriptProperties();
  if (!props.getProperty("API_KEY")) {
    var generatedKey = "mta_" + Utilities.getUuid().replace(/-/g, "");
    props.setProperty("API_KEY", generatedKey);
    Logger.log("Generated new Script Property API_KEY. Copy it from Project Settings -> Script Properties into SHEETS_V2_API_KEY.");
  }

  Logger.log("✓ All 9 tabs successfully created and configured!");
  return "✓ setupSheet completed successfully. Configured tabs: " + sheetNames.join(", ");
}

// ============================================================================
// 3. HTTP GET (Health Check)
// ============================================================================

function doGet(e) {
  return ContentService.createTextOutput(JSON.stringify({
    ok: true,
    service: "mt-visit-audit",
    version: "2.0.0",
    timezone: "Asia/Qatar",
    spreadsheet_name: SpreadsheetApp.getActiveSpreadsheet().getName(),
    timestamp: Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM-dd'T'HH:mm:ss'Z'")
  })).setMimeType(ContentService.MimeType.JSON);
}

// ============================================================================
// 4. HTTP POST (sync_visit & upload_drive_photo)
// ============================================================================

function doPost(e) {
  var lock = LockService.getScriptLock();
  var hasLock = false;

  try {
    // Basic per-request size limit (10MB)
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ ok: false, error: "Empty request body" }, 400);
    }
    if (e.postData.contents.length > 10 * 1024 * 1024) {
      return jsonResponse({ ok: false, error: "Request body exceeds 10MB limit" }, 413);
    }

    var data;
    try {
      data = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return jsonResponse({ ok: false, error: "Malformed JSON payload" }, 400);
    }

    // Validate API Key from Script Properties (fail closed if not configured)
    var configuredApiKey = String(PropertiesService.getScriptProperties().getProperty("API_KEY") || "").trim();
    if (!configuredApiKey) {
      return jsonResponse({ ok: false, error: "Server configuration error: API_KEY Script Property is not set" }, 503);
    }
    var incomingKey = data.api_key || (e.parameter && e.parameter.api_key);
    if (!incomingKey || incomingKey !== configuredApiKey) {
      logSync("N/A", data.action || "unknown", "REJECTED", "Invalid or missing API key");
      return jsonResponse({ ok: false, error: "Unauthorized access: invalid api_key" }, 401);
    }

    // Non-locking Read APIs (fast, API-key authenticated, never block write locks)
    if (data.action === "query_sync_digest") {
      return handleQuerySyncDigest(data);
    }
    if (data.action === "query_audit_history") {
      return handleQueryAuditHistory(data);
    }
    if (data.action === "query_visit_detail") {
      return handleQueryVisitDetail(data);
    }
    if (data.action === "query_gallery") {
      return handleQueryGallery(data);
    }
    if (data.action === "query_performance_summary") {
      return handleQueryPerformanceSummary(data);
    }
    if (data.action === "get_active_vision_jobs") {
      return handleGetActiveVisionJobs(data);
    }
    if (data.action === "get_requests") {
      return handleGetRequests(data);
    }
    if (data.action === "get_request_by_id") {
      return handleGetRequestById(data);
    }
    if (data.action === "verify_request_attachment_owner") {
      return handleVerifyRequestAttachmentOwner(data);
    }
    if (data.action === "verify_drive_file_owner") {
      return handleVerifyDriveFileOwner(data);
    }
    if (data.action === "fetch_drive_file_content") {
      return handleFetchDriveFileContent(data);
    }

    // Acquire write lock (wait up to 30 seconds for concurrent reps)
    try {
      lock.waitLock(30000);
      hasLock = true;
    } catch (lockErr) {
      logSync(data.visit_id || "N/A", data.action || "unknown", "BUSY", "Lock acquisition timeout (30s)");
      return jsonResponse({ ok: false, error: "Server busy, please retry in a few moments" }, 503);
    }

    // Action 1: Upload Photo to Google Drive
    if (data.action === "upload_drive_photo") {
      return handleUploadDrivePhoto(data);
    }

    // Action 2: Sync Visit / Category Tables
    if (data.action === "sync_visit") {
      return handleSyncVisit(data);
    }

    // Action 3: Atomic Vision AI Job Lock & Deduplication
    if (data.action === "claim_vision_job") {
      return handleClaimVisionJob(data);
    }

    // Action 4: Update Persistent Vision Job State & Results
    if (data.action === "update_vision_job") {
      return handleUpdateVisionJob(data);
    }

    // Action 5: Query Existing Vision Job State / Results
    if (data.action === "get_vision_job") {
      return handleGetVisionJob(data);
    }

    // Action 6: Authoritative Idempotent n8n Async Callback Completion / Failure
    if (data.action === "callback_vision_job") {
      return handleCallbackVisionJob(data);
    }

    // Action 7: Safe n8n Execution Reconciliation (for expired processing leases)
    if (data.action === "reconcile_vision_job") {
      return handleReconcileVisionJob(data);
    }

    // Action 8: Schema Reconciliation & Idempotent Historical Backfill
    if (data.action === "run_migration_backfill") {
      return handleRunMigrationBackfill(data);
    }

    // Action 9: MW-01 Field Requests Management (Idempotent Creation, Atomic Transitions & Drive Attachment Deduplication)
    if (data.action === "upload_request_attachment") {
      return handleUploadRequestAttachment(data);
    }
    if (data.action === "create_request") {
      return handleCreateRequest(data);
    }
    if (data.action === "update_request_status") {
      return handleUpdateRequestStatus(data);
    }
    if (data.action === "setup_field_requests") {
      return jsonResponse(backupAndSetupFieldRequests({ create_backup: data.create_backup !== false }));
    }

    // Unknown action
    return jsonResponse({ ok: false, error: "Unsupported action: " + data.action }, 400);

  } catch (fatalErr) {
    Logger.log("Fatal doPost error: " + fatalErr.message);
    logSync(data && data.visit_id ? data.visit_id : "N/A", data && data.action ? data.action : "error", "FATAL", fatalErr.message);
    return jsonResponse({ ok: false, error: "Internal processing error: " + fatalErr.message }, 500);
  } finally {
    if (hasLock) {
      try { lock.releaseLock(); } catch (e) {}
    }
  }
}

// ============================================================================
// 5. DATA INGESTION ENGINE (Idempotent & Header-Mapped)
// ============================================================================

function handleSyncVisit(data) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var nowStr = Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM-dd HH:mm:ss");
  var visitId = data.visit ? data.visit.visit_id : (data.visit_id || "unknown_visit");

  var writtenCounts = {};
  var updatedCounts = {};
  var errors = [];

  // 1. Process Master Visit Row (if provided)
  if (data.visit) {
    try {
      reconcileSheetSchemaNonDestructive(ss, "visits");
      var safeVisit = Object.assign({}, data.visit);
      if (!safeVisit.visit_status) {
        safeVisit.visit_status = String(safeVisit.categories_completed || "").trim() ? "completed" : "partial";
      }
      var vRes = upsertRow(ss, "visits", safeVisit, "visit_id", nowStr);
      if (vRes.updated) updatedCounts["visits"] = 1;
      else writtenCounts["visits"] = 1;
    } catch (vErr) {
      errors.push("visits: " + vErr.message);
    }
  }

  // 2. Process Multi-Table Datasets
  var tables = data.tables || {};
  var targetTableNames = [
    "our_market_intel",
    "competitor_intel",
    "new_product_intel",
    "store_intel",
    "sales_intel",
    "category_audits",
    "planogram_compliance",
    "planogram_scorecard_acks"
  ];

  var visitRepId = data.visit && data.visit.rep_id ? String(data.visit.rep_id) : "";
  var visitSapCode = data.visit && data.visit.sap_code ? String(data.visit.sap_code) : "";
  var visitDateStr = data.visit && data.visit.date ? normalizeDateToQatarIso(data.visit.date) : "";

  targetTableNames.forEach(function(tableName) {
    var rows = tables[tableName];
    if (!rows || !Array.isArray(rows) || rows.length === 0) {
      return;
    }

    reconcileSheetSchemaNonDestructive(ss, tableName);

    rows = rows.map(function(row) {
      if (!row || typeof row !== "object") return row;
      var safeRow = Object.assign({}, row);
      if (visitRepId && !safeRow.rep_id) safeRow.rep_id = visitRepId;
      if (visitSapCode && !safeRow.sap_code && !safeRow.outlet_code) safeRow.sap_code = visitSapCode;

      if (tableName === "category_audits") {
        safeRow.annotated_drive_photo_url = sanitizeHttpsUrlForSheet(safeRow.annotated_drive_photo_url);
        if (safeRow.original_photo_drive_url) {
          safeRow.original_photo_drive_url = sanitizeHttpsUrlForSheet(safeRow.original_photo_drive_url);
        }
        if (!safeRow.visit_id && safeRow.row_key && String(safeRow.row_key).indexOf("|") > -1) {
          safeRow.visit_id = String(safeRow.row_key).split("|")[0];
        } else if (!safeRow.visit_id && visitId && visitId !== "unknown_visit") {
          safeRow.visit_id = visitId;
        }
        if (!safeRow.date) {
          safeRow.date = visitDateStr || normalizeDateToQatarIso(safeRow.timestamp) || normalizeDateToQatarIso(new Date());
        }
        if (!safeRow.annotated_drive_id && safeRow.annotated_drive_photo_url) {
          safeRow.annotated_drive_id = extractDriveIdFromUrlForSheet(safeRow.annotated_drive_photo_url);
        }
        if (!safeRow.audit_id && data.audit_id) {
          safeRow.audit_id = String(data.audit_id);
        }
      }
      return safeRow;
    });

    try {
      var tRes = upsertBatch(ss, tableName, rows, "row_key", nowStr);
      writtenCounts[tableName] = tRes.written;
      updatedCounts[tableName] = tRes.updated;
      if (tRes.errors && tRes.errors.length > 0) {
        errors = errors.concat(tRes.errors);
      }
    } catch (tErr) {
      errors.push(tableName + ": " + tErr.message);
    }
  });

  var syncDigest = bumpSyncDigest(ss, nowStr);
  var status = errors.length === 0 ? "SUCCESS" : (Object.keys(writtenCounts).length > 0 || Object.keys(updatedCounts).length > 0 ? "PARTIAL" : "ERROR");
  var message = "Written: " + JSON.stringify(writtenCounts) + " | Updated: " + JSON.stringify(updatedCounts);
  if (errors.length > 0) message += " | Errors: " + errors.join("; ");

  logSync(visitId, "sync_visit", status, message);

  return jsonResponse({
    ok: errors.length === 0,
    visit_id: visitId,
    status: status,
    written: writtenCounts,
    updated: updatedCounts,
    errors: errors,
    sync_digest: syncDigest
  });
}

/**
 * Upserts a batch of rows into a target sheet by matching uniqueKeyField ('row_key' or 'visit_id').
 * Updates existing rows in place via setValues, and appends new rows in a single batch setValues.
 */
function upsertBatch(ss, sheetName, rows, keyField, nowStr) {
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    setupSheet();
    sheet = ss.getSheetByName(sheetName);
    if (!sheet) throw new Error("Sheet tab " + sheetName + " does not exist and could not be created");
  }

  var lastRow = sheet.getLastRow();
  var cols = sheet.getLastColumn();
  if (lastRow === 0 || cols === 0) {
    setupSheet();
    lastRow = sheet.getLastRow();
    cols = sheet.getLastColumn();
  }

  // Read header row
  var headerRow = sheet.getRange(1, 1, 1, cols).getValues()[0];
  var keyColIdx = -1;
  for (var c = 0; c < headerRow.length; c++) {
    if (headerRow[c] === keyField) {
      keyColIdx = c;
      break;
    }
  }

  if (keyColIdx === -1) {
    throw new Error("Key column '" + keyField + "' not found in headers of " + sheetName);
  }

  // Build index map of existing keys -> row index (1-based sheet row)
  var existingKeyMap = {};
  if (lastRow > 1) {
    var existingKeys = sheet.getRange(2, keyColIdx + 1, lastRow - 1, 1).getValues();
    for (var r = 0; r < existingKeys.length; r++) {
      var k = String(existingKeys[r][0]);
      if (k) {
        existingKeyMap[k] = r + 2; // Sheet row number
      }
    }
  }

  var writtenCount = 0;
  var updatedCount = 0;
  var errors = [];
  var newRowsToWrite = [];

  rows.forEach(function(rowObj) {
    var keyValue = rowObj[keyField];
    if (!keyValue) {
      // Generate synthetic row_key if missing
      keyValue = (rowObj.visit_id || "v") + "|" + (rowObj.category || "c") + "|" + sheetName + "|" + Math.random().toString(36).substring(2, 7);
      rowObj[keyField] = keyValue;
    }

    var rowArray = mapObjectToHeaderRow(rowObj, headerRow, nowStr);

    var existingRowNumber = existingKeyMap[String(keyValue)];
    if (existingRowNumber) {
      // Update existing row
      sheet.getRange(existingRowNumber, 1, 1, cols).setValues([rowArray]);
      updatedCount++;
    } else {
      // Queue for batch insert
      newRowsToWrite.push(rowArray);
      existingKeyMap[String(keyValue)] = lastRow + newRowsToWrite.length;
      writtenCount++;
    }
  });

  // Batch insert new rows
  if (newRowsToWrite.length > 0) {
    var startRow = sheet.getLastRow() + 1;
    sheet.getRange(startRow, 1, newRowsToWrite.length, cols).setValues(newRowsToWrite);
  }

  return { written: writtenCount, updated: updatedCount, errors: errors };
}

/**
 * Single row upsert helper (used for visits)
 */
function upsertRow(ss, sheetName, rowObj, keyField, nowStr) {
  var batchRes = upsertBatch(ss, sheetName, [rowObj], keyField, nowStr);
  return { updated: batchRes.updated > 0, written: batchRes.written > 0 };
}

/**
 * Maps a JSON object's properties onto sheet columns strictly according to the header names.
 * Ensures numbers remain numbers, nulls become empty strings, and synced_at is stamped.
 */
function escapeSheetFormulaCellForSheet(rawStr) {
  var s = String(rawStr);
  if (!s) return "";
  if (/^[=+\-@\t\r]/.test(s)) {
    return "'" + s;
  }
  return s;
}

function mapObjectToHeaderRow(obj, headers, nowStr) {
  var row = [];
  for (var i = 0; i < headers.length; i++) {
    var colName = headers[i];

    if (colName === "synced_at") {
      row.push(nowStr);
      continue;
    }

    var val = obj[colName];

    if (val === undefined || val === null) {
      row.push("");
    } else if (typeof val === "boolean") {
      row.push(val ? "Yes" : "No");
    } else if (typeof val === "number") {
      row.push(isNaN(val) ? "" : val);
    } else {
      row.push(escapeSheetFormulaCellForSheet(String(val)));
    }
  }
  return row;
}

// ============================================================================
// 6. PHOTO STORAGE IN GOOGLE DRIVE
// ============================================================================

/**
 * Stores non-aisle photos in hierarchical Drive folders:
 * "MT Visit Photos / YYYY-MM / <outlet> /"
 * File name: <visit_id>_<category>_<field>_<timestamp>.jpg
 * Permissions: Anyone with link can view (so dashboards & managers can open directly)
 */
function handleUploadDrivePhoto(data) {
  var imageBase64 = data.data_base64 || data.image || data.photo_base64;
  if (!imageBase64) {
    return jsonResponse({ ok: false, error: "Missing image base64 data" }, 400);
  }

  var mimeType = data.mime_type || "image/jpeg";
  if (!mimeType.match(/^image\//i)) {
    return jsonResponse({ ok: false, error: "Invalid mime type: only images allowed" }, 400);
  }

  // Strip data URL scheme prefix if present
  if (imageBase64.indexOf(",") > -1) {
    imageBase64 = imageBase64.split(",")[1];
  }

  // Check size limit (~5MB binary, roughly 7MB base64)
  if (imageBase64.length > 7 * 1024 * 1024) {
    return jsonResponse({ ok: false, error: "Image size exceeds 5MB limit" }, 413);
  }

  var visitId = String(data.visit_id || "visit").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80);
  var rawOutlet = String(data.outlet || "General_Outlet").replace(/[\\/\0\r\n]/g, " ").replace(/\.\./g, "_").trim();
  var outletName = (rawOutlet.replace(/[^a-zA-Z0-9 _()-]/g, "_").trim() || "General_Outlet").slice(0, 80);
  var category = String(data.category || "General").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
  var field = String(data.field || "photo").replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 40);
  var monthStr = Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM");
  var timestampStr = Utilities.formatDate(new Date(), "Asia/Qatar", "yyyyMMdd_HHmmss");

  // 1. Resolve or create root folder: "MT Visit Photos"
  var rootFolder = getOrCreateFolder(DriveApp.getRootFolder(), "MT Visit Photos");

  // 2. Resolve or create month folder: "YYYY-MM"
  var monthFolder = getOrCreateFolder(rootFolder, monthStr);

  // 3. Resolve or create outlet folder: "<outlet>"
  var outletFolder = getOrCreateFolder(monthFolder, outletName);

  // 4. Create image file
  var fileName = visitId + "_" + category + "_" + field + "_" + timestampStr + ".jpg";
  var decodedBytes = Utilities.base64Decode(imageBase64);
  var blob = Utilities.newBlob(decodedBytes, mimeType, fileName);
  var file = outletFolder.createFile(blob);

  // 5. Configure access: Anyone with link can view
  file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

  var fileUrl = file.getUrl();
  var fileId = file.getId();

  logSync(visitId, "upload_drive_photo", "SUCCESS", "Uploaded " + fileName + " (" + Math.round(blob.getBytes().length / 1024) + " KB)");

  return jsonResponse({
    ok: true,
    file_id: fileId,
    url: fileUrl,
    filename: fileName,
    folder_path: "MT Visit Photos/" + monthStr + "/" + outletName
  });
}

function getOrCreateFolder(parent, name) {
  var folders = parent.getFoldersByName(name);
  if (folders.hasNext()) {
    return folders.next();
  }
  return parent.createFolder(name);
}

// ============================================================================
// 6B. ATOMIC VISION JOB LOCKING & DEDUPLICATION (vision_jobs + CacheService)
// ============================================================================

function sanitizeHttpsUrlForSheet(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  var trimmed = rawUrl.trim();
  if (!trimmed) return "";
  if (/^https:\/\//i.test(trimmed)) return trimmed;
  return "";
}

function getOrInitVisionJobsSheet(ss) {
  var sheet = ss.getSheetByName("vision_jobs");
  if (!sheet) {
    setupSheet();
    sheet = ss.getSheetByName("vision_jobs");
    return sheet;
  }

  // Non-destructively reconcile any newly added schema columns (e.g. callback_id)
  var requiredHeaders = SCHEMAS.vision_jobs;
  var existingCols = Math.max(1, sheet.getLastColumn());
  var currentHeaders = sheet.getRange(1, 1, 1, existingCols).getValues()[0].map(function(h) {
    return String(h || "").trim();
  });
  var missingHeaders = requiredHeaders.filter(function(h) {
    return currentHeaders.indexOf(h) === -1;
  });

  if (missingHeaders.length > 0) {
    var startCol = existingCols + 1;
    if (sheet.getMaxColumns() < existingCols + missingHeaders.length) {
      sheet.insertColumnsAfter(sheet.getMaxColumns(), existingCols + missingHeaders.length - sheet.getMaxColumns());
    }
    var addedRange = sheet.getRange(1, startCol, 1, missingHeaders.length);
    addedRange.setValues([missingHeaders]);
    addedRange.setFontWeight("bold");
    addedRange.setFontColor(THEME.headerText);
    addedRange.setBackground(THEME.teal);
  }

  return sheet;
}

function readVisionJobRowByAuditId(sheet, auditId) {
  var lastRow = sheet.getLastRow();
  var cols = sheet.getLastColumn();
  if (lastRow <= 1 || cols === 0) return null;

  var headers = sheet.getRange(1, 1, 1, cols).getValues()[0];
  var idColIdx = headers.indexOf("audit_id");
  if (idColIdx === -1) return null;

  var keyValues = sheet.getRange(2, idColIdx + 1, lastRow - 1, 1).getValues();
  for (var r = keyValues.length - 1; r >= 0; r--) {
    if (String(keyValues[r][0]).trim() === auditId) {
      var rowNumber = r + 2;
      var rowVals = sheet.getRange(rowNumber, 1, 1, cols).getValues()[0];
      var record = {};
      for (var c = 0; c < headers.length; c++) {
        record[headers[c]] = rowVals[c];
      }
      var parsedResult = null;
      if (record.result_json && typeof record.result_json === "string") {
        try {
          parsedResult = JSON.parse(record.result_json);
        } catch (e) {
          parsedResult = null;
        }
      }
      return {
        rowNumber: rowNumber,
        headers: headers,
        cols: cols,
        record: record,
        parsedResult: parsedResult
      };
    }
  }
  return null;
}

var VISION_ABANDONED_PRE_UPLOAD_TTL_MS = 45 * 1000;
var VISION_ABANDONED_UPLOADING_TTL_MS = 90 * 1000;
var VISION_ACTIVE_PROCESSING_LEASE_MS = 300 * 1000;

function normalizeAuditCategoryStrictForSheet(rawCategory) {
  if (rawCategory === undefined || rawCategory === null) return "";
  var cleaned = String(rawCategory).trim().toLowerCase().replace(/[\s_-]+/g, "_");
  if (!cleaned) return "";
  if (cleaned === "edible_oil" || cleaned === "oil") return "edible_oil";
  if (cleaned === "flour") return "flour";
  if (cleaned === "pasta") return "pasta";
  return null;
}

function generateVisionClaimToken(auditId, attemptCount) {
  var rand = Math.random().toString(36).slice(2, 10);
  return "clm_" + String(auditId || "job").slice(-16) + "_a" + String(attemptCount || 1) + "_" + Date.now().toString(36) + "_" + rand;
}

function isLargeBase64StringForSheet(val) {
  if (typeof val !== "string") return false;
  var s = val.trim();
  if (!s) return false;
  if (/^data:image\//i.test(s)) return true;
  // Raw Base64 image blobs (>500 chars with no spaces and not an HTTPS URL)
  if (s.length > 500 && !/^https?:\/\//i.test(s) && s.indexOf(" ") === -1 && /^[A-Za-z0-9+/=_\r\n]+$/.test(s)) {
    return true;
  }
  return false;
}

function stripLargeBase64FromObj(val, depth) {
  if (depth === undefined) depth = 0;
  if (val === null || val === undefined || depth > 8) return val;
  if (typeof val === "string") {
    return isLargeBase64StringForSheet(val) ? "" : val;
  }
  if (typeof val !== "object") return val;
  if (Object.prototype.toString.call(val) === "[object Array]") {
    return val.map(function(item) {
      return stripLargeBase64FromObj(item, depth + 1);
    });
  }
  var imageKeys = {
    annotated_image: true, annotatedImage: true, image_base64: true, imageBase64: true,
    base64: true, base64_image: true, processed_image: true, processedImage: true,
    output_image: true, outputImage: true, result_image: true, resultImage: true,
    photo: true, raw_image: true, rawImage: true, image_data: true
  };
  var out = {};
  var keys = Object.keys(val);
  for (var i = 0; i < keys.length; i++) {
    var k = keys[i];
    if (k === "rawResponse") continue;
    var v = val[k];
    if (imageKeys[k] && typeof v === "string" && !/^https:\/\//i.test(v.trim())) {
      out[k] = "";
      continue;
    }
    if (typeof v === "string" && isLargeBase64StringForSheet(v)) {
      out[k] = "";
      continue;
    }
    out[k] = stripLargeBase64FromObj(v, depth + 1);
  }
  return out;
}

function computeVisionJobLifecycleMeta(rec) {
  var curStatus = String(rec.status || "").trim().toLowerCase();
  var curStage = String(rec.stage || "").trim().toLowerCase();
  var execId = String(rec.execution_id || "").trim();
  var updatedMs = rec.updated_at ? new Date(rec.updated_at).getTime() : 0;
  var ageMs = updatedMs > 0 && !isNaN(updatedMs) ? Math.max(0, Date.now() - updatedMs) : 0;

  // Abandoned pre-upload ONLY if n8n has NOT assigned an execution_id yet
  var isAbandonedPreUpload =
    !execId &&
    (curStatus === "submitted" || curStatus === "processing") &&
    (curStage === "upload_interrupted" ||
      (curStatus === "submitted" && curStage === "preparing_image" && ageMs >= VISION_ABANDONED_PRE_UPLOAD_TTL_MS) ||
      (curStage === "uploading_image" && ageMs >= VISION_ABANDONED_UPLOADING_TTL_MS));

  var isStaleProcessing =
    (curStatus === "submitted" || curStatus === "processing") &&
    !isAbandonedPreUpload &&
    ageMs >= VISION_ACTIVE_PROCESSING_LEASE_MS;

  return {
    curStatus: curStatus,
    curStage: curStage,
    executionId: execId,
    ageMs: ageMs,
    recoverableAbandonedClaim: isAbandonedPreUpload,
    staleProcessing: isStaleProcessing
  };
}

function handleClaimVisionJob(data) {
  var auditId = String(data.audit_id || "").trim();
  if (!auditId) {
    return jsonResponse({ ok: false, error: "audit_id is required" }, 400);
  }

  var normalizedCat = normalizeAuditCategoryStrictForSheet(data.category);
  if (normalizedCat === null) {
    return jsonResponse({
      ok: false,
      error: "Unsupported category '" + String(data.category) + "'. Expected edible_oil, flour, or pasta."
    }, 400);
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = getOrInitVisionJobsSheet(ss);
  var nowIso = new Date().toISOString();
  var allowFailedRetry = Boolean(data.allow_failed_retry);
  var allowStaleRecovery = data.allow_stale_claim_recovery !== false;

  var existing = readVisionJobRowByAuditId(sheet, auditId);
  if (existing) {
    var rec = existing.record;
    var meta = computeVisionJobLifecycleMeta(rec);
    var curStatus = meta.curStatus;

    if (curStatus === "completed") {
      return jsonResponse({
        ok: true,
        allowed: false,
        deduplicated: true,
        audit_id: auditId,
        rep_id: String(rec.rep_id || ""),
        rep_name: String(rec.rep_name || ""),
        status: "completed",
        stage: rec.stage || "analysis_complete",
        execution_id: String(rec.execution_id || ""),
        claim_token: String(rec.claim_token || ""),
        callback_id: String(rec.callback_id || ""),
        drive_id: String(rec.drive_id || ""),
        drive_url: sanitizeHttpsUrlForSheet(String(rec.drive_url || "")),
        result: existing.parsedResult,
        updated_at: rec.updated_at || nowIso
      });
    }

    if (curStatus === "submitted" || curStatus === "processing") {
      // ONLY pre-upload claims with NO execution_id can be reclaimed directly.
      // Expired processing leases require explicit execution reconciliation first.
      var canReclaimPreUpload = allowStaleRecovery && meta.recoverableAbandonedClaim;

      if (!canReclaimPreUpload) {
        return jsonResponse({
          ok: true,
          allowed: false,
          deduplicated: true,
          audit_id: auditId,
          rep_id: String(rec.rep_id || ""),
          rep_name: String(rec.rep_name || ""),
          status: curStatus,
          stage: rec.stage || (curStatus === "submitted" ? "preparing_image" : "ai_analysis_in_progress"),
          execution_id: meta.executionId,
          claim_token: String(rec.claim_token || ""),
          drive_id: String(rec.drive_id || ""),
          drive_url: sanitizeHttpsUrlForSheet(String(rec.drive_url || "")),
          recoverable_abandoned_claim: meta.recoverableAbandonedClaim,
          stale_processing: meta.staleProcessing,
          requires_execution_reconciliation: meta.staleProcessing,
          age_ms: meta.ageMs,
          updated_at: rec.updated_at || nowIso
        });
      }

      var reclaimedAttempt = (Number(rec.attempt_count) || 1) + 1;
      var newClaimToken = generateVisionClaimToken(auditId, reclaimedAttempt);
      var reclaimedObj = Object.assign({}, rec, {
        status: "submitted",
        stage: "preparing_image",
        execution_id: "",
        claim_token: newClaimToken,
        callback_id: "",
        error_message: "",
        attempt_count: reclaimedAttempt,
        updated_at: nowIso
      });
      var reclaimedRow = existing.headers.map(function(h) {
        return reclaimedObj[h] !== undefined && reclaimedObj[h] !== null ? reclaimedObj[h] : "";
      });
      sheet.getRange(existing.rowNumber, 1, 1, existing.cols).setValues([reclaimedRow]);

      return jsonResponse({
        ok: true,
        allowed: true,
        deduplicated: false,
        recovered_abandoned_claim: true,
        audit_id: auditId,
        status: "submitted",
        stage: "preparing_image",
        claim_token: newClaimToken,
        attempt_count: reclaimedAttempt,
        updated_at: nowIso
      });
    }

    if (curStatus === "failed" && !allowFailedRetry) {
      return jsonResponse({
        ok: true,
        allowed: false,
        deduplicated: true,
        audit_id: auditId,
        rep_id: String(rec.rep_id || ""),
        rep_name: String(rec.rep_name || ""),
        status: "failed",
        stage: "failed",
        execution_id: String(rec.execution_id || ""),
        error_message: String(rec.error_message || "Previous analysis attempt failed"),
        updated_at: rec.updated_at || nowIso
      });
    }

    // Re-claiming a confirmed failed job when explicit retry is requested
    var nextAttempt = (Number(rec.attempt_count) || 1) + 1;
    var retryClaimToken = generateVisionClaimToken(auditId, nextAttempt);
    var updatedObj = Object.assign({}, rec, {
      status: "submitted",
      stage: "preparing_image",
      execution_id: "",
      claim_token: retryClaimToken,
      callback_id: "",
      error_message: "",
      attempt_count: nextAttempt,
      updated_at: nowIso
    });
    var updatedRow = existing.headers.map(function(h) {
      return updatedObj[h] !== undefined && updatedObj[h] !== null ? updatedObj[h] : "";
    });
    sheet.getRange(existing.rowNumber, 1, 1, existing.cols).setValues([updatedRow]);

    return jsonResponse({
      ok: true,
      allowed: true,
      deduplicated: false,
      audit_id: auditId,
      status: "submitted",
      stage: "preparing_image",
      claim_token: retryClaimToken,
      attempt_count: nextAttempt,
      updated_at: nowIso
    });
  }

  var initialClaimToken = generateVisionClaimToken(auditId, 1);
  var cols = sheet.getLastColumn();
  var headers = sheet.getRange(1, 1, 1, cols).getValues()[0];
  var newRecord = {
    audit_id: auditId,
    visit_id: String(data.visit_id || ""),
    outlet_id: String(data.outlet_id || ""),
    category: normalizedCat,
    bay_key: String(data.bay_key || ""),
    rep_id: String(data.rep_id || ""),
    rep_name: String(data.rep_name || ""),
    status: "submitted",
    stage: "preparing_image",
    execution_id: "",
    claim_token: initialClaimToken,
    callback_id: "",
    drive_id: "",
    drive_url: "",
    result_json: "",
    error_message: "",
    attempt_count: 1,
    created_at: nowIso,
    updated_at: nowIso
  };
  var rowValues = headers.map(function(h) {
    return newRecord[h] !== undefined && newRecord[h] !== null ? newRecord[h] : "";
  });
  sheet.appendRow(rowValues);

  return jsonResponse({
    ok: true,
    allowed: true,
    deduplicated: false,
    audit_id: auditId,
    status: "submitted",
    stage: "preparing_image",
    claim_token: initialClaimToken,
    attempt_count: 1,
    created_at: nowIso,
    updated_at: nowIso
  });
}

function serializeVisionResult(resultObj) {
  if (resultObj === undefined || resultObj === null) return "";
  var cleaned = stripLargeBase64FromObj(resultObj, 0);
  var serialized = JSON.stringify(cleaned);
  // Google Sheets hard limit is 50,000 characters per cell. Drop optional debug metadata rather than truncating JSON!
  if (serialized.length > 46000 && typeof cleaned === "object" && cleaned !== null) {
    var compact = Object.assign({}, cleaned);
    delete compact.meta;
    delete compact.rawResponse;
    serialized = JSON.stringify(compact);
    if (serialized.length > 46000) {
      delete compact.replyText;
      serialized = JSON.stringify(compact);
    }
    if (serialized.length > 46000 && compact.boxes && compact.boxes.length) {
      // Preserve counts, planRows, total_facings, drive_url cleanly even on extreme density shelves
      compact.boxes_omitted_for_cell_limit = true;
      compact.boxes_count = compact.boxes.length;
      delete compact.boxes;
      serialized = JSON.stringify(compact);
    }
  }
  return serialized;
}

function handleUpdateVisionJob(data) {
  var auditId = String(data.audit_id || "").trim();
  if (!auditId) {
    return jsonResponse({ ok: false, error: "audit_id is required" }, 400);
  }

  var normalizedCat = normalizeAuditCategoryStrictForSheet(data.category);
  if (normalizedCat === null) {
    return jsonResponse({
      ok: false,
      error: "Unsupported category '" + String(data.category) + "'. Expected edible_oil, flour, or pasta."
    }, 400);
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = getOrInitVisionJobsSheet(ss);
  var nowIso = new Date().toISOString();
  var existing = readVisionJobRowByAuditId(sheet, auditId);

  var incomingStatus = String(data.status || "").trim().toLowerCase();
  var validStatuses = { submitted: true, processing: true, completed: true, failed: true };
  var nextStatus = validStatuses[incomingStatus] ? incomingStatus : (existing ? String(existing.record.status || "processing") : "processing");

  var safeDriveUrl = sanitizeHttpsUrlForSheet(String(data.drive_url || ""));
  var safeDriveId = String(data.drive_id || "").trim();
  var incomingExecId = String(data.execution_id || "").trim();
  var incomingClaimToken = String(data.claim_token || "").trim();

  if (existing) {
    var currentStatus = String(existing.record.status || "").toLowerCase();
    var existingClaimToken = String(existing.record.claim_token || "").trim();

    // Never regress an already completed job back to processing/submitted/failed
    if (currentStatus === "completed" && nextStatus !== "completed") {
      return jsonResponse({
        ok: true,
        deduplicated: true,
        audit_id: auditId,
        status: "completed",
        stage: existing.record.stage || "analysis_complete",
        execution_id: String(existing.record.execution_id || ""),
        claim_token: existingClaimToken,
        callback_id: String(existing.record.callback_id || ""),
        drive_id: String(existing.record.drive_id || ""),
        drive_url: sanitizeHttpsUrlForSheet(String(existing.record.drive_url || "")),
        result: existing.parsedResult,
        updated_at: existing.record.updated_at || nowIso
      });
    }

    // Ownership guard: reject state overwrite if another claim_token owns this job
    if (existingClaimToken && incomingClaimToken && existingClaimToken !== incomingClaimToken) {
      return jsonResponse({
        ok: true,
        deduplicated: true,
        reason: "stale_claim_owner",
        audit_id: auditId,
        status: currentStatus,
        stage: String(existing.record.stage || ""),
        execution_id: String(existing.record.execution_id || ""),
        updated_at: String(existing.record.updated_at || nowIso)
      });
    }

    var serializedResult =
      data.result !== undefined && data.result !== null
        ? serializeVisionResult(data.result)
        : String(existing.record.result_json || "");

    var merged = Object.assign({}, existing.record, {
      status: nextStatus,
      stage: String(data.stage || existing.record.stage || nextStatus),
      execution_id: incomingExecId || String(existing.record.execution_id || ""),
      claim_token: existingClaimToken || incomingClaimToken,
      callback_id: data.callback_id ? String(data.callback_id) : String(existing.record.callback_id || ""),
      drive_id: safeDriveId || existing.record.drive_id || "",
      drive_url: safeDriveUrl || sanitizeHttpsUrlForSheet(String(existing.record.drive_url || "")),
      result_json: serializedResult,
      error_message: data.error_message !== undefined ? String(data.error_message || "") : String(existing.record.error_message || ""),
      updated_at: nowIso
    });
    var updatedRow = existing.headers.map(function(h) {
      return merged[h] !== undefined && merged[h] !== null ? merged[h] : "";
    });
    sheet.getRange(existing.rowNumber, 1, 1, existing.cols).setValues([updatedRow]);

    return jsonResponse({
      ok: true,
      audit_id: auditId,
      rep_id: String(merged.rep_id || ""),
      rep_name: String(merged.rep_name || ""),
      status: merged.status,
      stage: merged.stage,
      execution_id: merged.execution_id,
      claim_token: merged.claim_token,
      callback_id: merged.callback_id,
      drive_id: merged.drive_id,
      drive_url: merged.drive_url,
      result: data.result ? stripLargeBase64FromObj(data.result, 0) : (existing.parsedResult || null),
      updated_at: nowIso
    });
  }

  var cols = sheet.getLastColumn();
  var headers = sheet.getRange(1, 1, 1, cols).getValues()[0];
  var created = {
    audit_id: auditId,
    visit_id: String(data.visit_id || ""),
    outlet_id: String(data.outlet_id || ""),
    category: normalizedCat,
    bay_key: String(data.bay_key || ""),
    rep_id: String(data.rep_id || ""),
    rep_name: String(data.rep_name || ""),
    status: nextStatus,
    stage: String(data.stage || nextStatus),
    execution_id: incomingExecId,
    claim_token: incomingClaimToken || generateVisionClaimToken(auditId, 1),
    callback_id: String(data.callback_id || ""),
    drive_id: safeDriveId,
    drive_url: safeDriveUrl,
    result_json: serializeVisionResult(data.result),
    error_message: String(data.error_message || ""),
    attempt_count: 1,
    created_at: nowIso,
    updated_at: nowIso
  };
  var rowValues = headers.map(function(h) {
    return created[h] !== undefined && created[h] !== null ? created[h] : "";
  });
  sheet.appendRow(rowValues);

  return jsonResponse({
    ok: true,
    audit_id: auditId,
    status: created.status,
    stage: created.stage,
    execution_id: created.execution_id,
    claim_token: created.claim_token,
    callback_id: created.callback_id,
    drive_id: created.drive_id,
    drive_url: created.drive_url,
    result: data.result ? stripLargeBase64FromObj(data.result, 0) : null,
    updated_at: nowIso
  });
}

function handleReconcileVisionJob(data) {
  var auditId = String(data.audit_id || "").trim();
  if (!auditId) {
    return jsonResponse({ ok: false, error: "audit_id is required" }, 400);
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = getOrInitVisionJobsSheet(ss);
  var existing = readVisionJobRowByAuditId(sheet, auditId);
  var nowIso = new Date().toISOString();

  if (!existing) {
    return jsonResponse({ ok: true, found: false, audit_id: auditId });
  }

  var rec = existing.record;
  var curStatus = String(rec.status || "").trim().toLowerCase();
  var storedExecId = String(rec.execution_id || "").trim();
  var incomingExecId = String(data.execution_id || "").trim();
  var outcome = String(data.outcome || "").trim().toLowerCase();

  // Never override an already completed job
  if (curStatus === "completed") {
    return jsonResponse({
      ok: true,
      audit_id: auditId,
      status: "completed",
      stage: rec.stage || "analysis_complete",
      execution_id: storedExecId,
      drive_id: String(rec.drive_id || ""),
      drive_url: sanitizeHttpsUrlForSheet(String(rec.drive_url || "")),
      result: existing.parsedResult,
      updated_at: String(rec.updated_at || nowIso)
    });
  }

  // Ensure reconciliation targets the actual owning execution
  if (storedExecId && incomingExecId && storedExecId !== incomingExecId) {
    return jsonResponse({
      ok: true,
      deduplicated: true,
      reason: "stale_execution_owner",
      audit_id: auditId,
      status: curStatus,
      execution_id: storedExecId,
      updated_at: String(rec.updated_at || nowIso)
    });
  }

  if (outcome === "still_running") {
    var extended = Object.assign({}, rec, {
      status: "processing",
      stage: "ai_analysis_in_progress",
      execution_id: storedExecId || incomingExecId,
      updated_at: nowIso
    });
    var extRow = existing.headers.map(function(h) {
      return extended[h] !== undefined && extended[h] !== null ? extended[h] : "";
    });
    sheet.getRange(existing.rowNumber, 1, 1, existing.cols).setValues([extRow]);
    return jsonResponse({
      ok: true,
      reconciled: true,
      execution_still_running: true,
      audit_id: auditId,
      status: "processing",
      stage: "ai_analysis_in_progress",
      execution_id: extended.execution_id,
      updated_at: nowIso
    });
  }

  if (outcome === "confirmed_failed") {
    var failedObj = Object.assign({}, rec, {
      status: "failed",
      stage: "failed",
      execution_id: storedExecId || incomingExecId,
      error_message: String(data.error_message || "Confirmed n8n execution failure during reconciliation."),
      updated_at: nowIso
    });
    var failedRow = existing.headers.map(function(h) {
      return failedObj[h] !== undefined && failedObj[h] !== null ? failedObj[h] : "";
    });
    sheet.getRange(existing.rowNumber, 1, 1, existing.cols).setValues([failedRow]);
    logSync(String(rec.visit_id || auditId), "reconcile_vision_job", "FAILED", "Reconciled dead execution " + failedObj.execution_id);
    return jsonResponse({
      ok: true,
      reconciled: true,
      confirmed_failed: true,
      audit_id: auditId,
      status: "failed",
      stage: "failed",
      execution_id: failedObj.execution_id,
      error_message: failedObj.error_message,
      updated_at: nowIso
    });
  }

  return jsonResponse({
    ok: true,
    audit_id: auditId,
    status: curStatus,
    stage: String(rec.stage || ""),
    execution_id: storedExecId,
    updated_at: String(rec.updated_at || nowIso)
  });
}

function handleCallbackVisionJob(data) {
  var auditId = String(data.audit_id || "").trim();
  if (!auditId) {
    return jsonResponse({ ok: false, error: "audit_id is required" }, 400);
  }

  var callbackId = String(data.callback_id || "").trim();
  var incomingExecId = String(data.execution_id || "").trim();
  var incomingStatus = String(data.status || "completed").trim().toLowerCase() === "failed" ? "failed" : "completed";
  var incomingStage = incomingStatus === "completed" ? "analysis_complete" : "failed";
  var safeDriveUrl = sanitizeHttpsUrlForSheet(String(data.drive_url || ""));
  var safeDriveId = String(data.drive_id || "").trim();
  var nowIso = new Date().toISOString();

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = getOrInitVisionJobsSheet(ss);
  var existing = readVisionJobRowByAuditId(sheet, auditId);

  if (existing) {
    var rec = existing.record;
    var currentStatus = String(rec.status || "").trim().toLowerCase();
    var existingCallbackId = String(rec.callback_id || "").trim();
    var existingExecId = String(rec.execution_id || "").trim();

    // Execution ownership protection: reject callback from a superseded execution_id
    if (existingExecId && incomingExecId && existingExecId !== incomingExecId) {
      return jsonResponse({
        ok: true,
        deduplicated: true,
        reason: "stale_execution_owner",
        audit_id: auditId,
        status: currentStatus,
        stage: String(rec.stage || ""),
        execution_id: existingExecId,
        callback_id: existingCallbackId,
        drive_id: String(rec.drive_id || ""),
        drive_url: sanitizeHttpsUrlForSheet(String(rec.drive_url || "")),
        result: existing.parsedResult,
        error_message: String(rec.error_message || ""),
        updated_at: String(rec.updated_at || nowIso)
      });
    }

    // Strictly idempotent callback protection:
    // 1) Never overwrite an already completed audit (protects Drive URL, counts, and Boxes from duplicate callbacks)
    // 2) Reject/deduplicate exact duplicate callback_id delivery
    // 3) Ignore duplicate failed callbacks once already failed
    if (
      currentStatus === "completed" ||
      (callbackId && existingCallbackId && existingCallbackId === callbackId) ||
      (currentStatus === "failed" && incomingStatus === "failed")
    ) {
      return jsonResponse({
        ok: true,
        deduplicated: true,
        reason: currentStatus === "completed" ? "already_completed" : (callbackId && existingCallbackId === callbackId ? "duplicate_callback_id" : "already_failed"),
        audit_id: auditId,
        status: currentStatus,
        stage: String(rec.stage || (currentStatus === "completed" ? "analysis_complete" : "failed")),
        execution_id: existingExecId || incomingExecId,
        callback_id: existingCallbackId || callbackId,
        drive_id: String(rec.drive_id || ""),
        drive_url: sanitizeHttpsUrlForSheet(String(rec.drive_url || "")),
        result: existing.parsedResult,
        error_message: String(rec.error_message || ""),
        updated_at: String(rec.updated_at || nowIso)
      });
    }

    var merged = Object.assign({}, rec, {
      status: incomingStatus,
      stage: incomingStage,
      execution_id: existingExecId || incomingExecId,
      callback_id: callbackId || existingCallbackId,
      drive_id: safeDriveId || rec.drive_id || "",
      drive_url: safeDriveUrl || sanitizeHttpsUrlForSheet(String(rec.drive_url || "")),
      result_json: incomingStatus === "completed" ? serializeVisionResult(data.result) : String(rec.result_json || ""),
      error_message: incomingStatus === "failed" ? String(data.error_message || "Vision AI processing failed") : "",
      updated_at: nowIso
    });
    var updatedRow = existing.headers.map(function(h) {
      return merged[h] !== undefined && merged[h] !== null ? merged[h] : "";
    });
    sheet.getRange(existing.rowNumber, 1, 1, existing.cols).setValues([updatedRow]);
    bumpSyncDigest(ss, nowIso);

    logSync(String(rec.visit_id || auditId), "callback_vision_job", incomingStatus.toUpperCase(), "audit_id=" + auditId + (callbackId ? " cb=" + callbackId : ""));

    return jsonResponse({
      ok: true,
      deduplicated: false,
      audit_id: auditId,
      status: merged.status,
      stage: merged.stage,
      execution_id: merged.execution_id,
      callback_id: merged.callback_id,
      drive_id: merged.drive_id,
      drive_url: merged.drive_url,
      result: data.result ? stripLargeBase64FromObj(data.result, 0) : null,
      error_message: merged.error_message,
      updated_at: nowIso
    });
  }

  var cols = sheet.getLastColumn();
  var headers = sheet.getRange(1, 1, 1, cols).getValues()[0];
  var created = {
    audit_id: auditId,
    visit_id: String(data.visit_id || ""),
    outlet_id: String(data.outlet_id || ""),
    category: String(data.category || ""),
    bay_key: String(data.bay_key || ""),
    rep_id: String(data.rep_id || ""),
    rep_name: String(data.rep_name || ""),
    status: incomingStatus,
    stage: incomingStage,
    execution_id: incomingExecId,
    claim_token: "",
    callback_id: callbackId,
    drive_id: safeDriveId,
    drive_url: safeDriveUrl,
    result_json: incomingStatus === "completed" ? serializeVisionResult(data.result) : "",
    error_message: incomingStatus === "failed" ? String(data.error_message || "Vision AI processing failed") : "",
    attempt_count: 1,
    created_at: nowIso,
    updated_at: nowIso
  };
  var rowValues = headers.map(function(h) {
    return created[h] !== undefined && created[h] !== null ? created[h] : "";
  });
  sheet.appendRow(rowValues);
  bumpSyncDigest(ss, nowIso);
  logSync(auditId, "callback_vision_job", incomingStatus.toUpperCase(), "created_from_callback audit_id=" + auditId);

  return jsonResponse({
    ok: true,
    deduplicated: false,
    audit_id: auditId,
    status: created.status,
    stage: created.stage,
    execution_id: created.execution_id,
    callback_id: created.callback_id,
    drive_id: created.drive_id,
    drive_url: created.drive_url,
    result: data.result ? stripLargeBase64FromObj(data.result, 0) : null,
    error_message: created.error_message,
    updated_at: nowIso
  });
}

function handleGetVisionJob(data) {
  var auditId = String(data.audit_id || "").trim();
  if (!auditId) {
    return jsonResponse({ ok: false, error: "audit_id is required" }, 400);
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = getOrInitVisionJobsSheet(ss);
  var existing = readVisionJobRowByAuditId(sheet, auditId);
  if (!existing) {
    return jsonResponse({
      ok: true,
      found: false,
      audit_id: auditId
    });
  }

  var rec = existing.record;
  var meta = computeVisionJobLifecycleMeta(rec);
  return jsonResponse({
    ok: true,
    found: true,
    audit_id: auditId,
    visit_id: String(rec.visit_id || ""),
    outlet_id: String(rec.outlet_id || ""),
    category: String(rec.category || ""),
    bay_key: String(rec.bay_key || ""),
    rep_id: String(rec.rep_id || ""),
    rep_name: String(rec.rep_name || ""),
    status: String(rec.status || "processing"),
    stage: String(rec.stage || "ai_analysis_in_progress"),
    execution_id: meta.executionId,
    claim_token: String(rec.claim_token || ""),
    callback_id: String(rec.callback_id || ""),
    drive_id: String(rec.drive_id || ""),
    drive_url: sanitizeHttpsUrlForSheet(String(rec.drive_url || "")),
    result: existing.parsedResult,
    error_message: String(rec.error_message || ""),
    attempt_count: Number(rec.attempt_count) || 1,
    recoverable_abandoned_claim: meta.recoverableAbandonedClaim,
    stale_processing: meta.staleProcessing,
    requires_execution_reconciliation: meta.staleProcessing,
    age_ms: meta.ageMs,
    updated_at: String(rec.updated_at || "")
  });
}

// ============================================================================
// 7. AUDIT LOGGING & HELPERS
// ============================================================================

function logSync(visitId, action, status, message) {
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName("sync_log");
    if (!sheet) {
      setupSheet();
      sheet = ss.getSheetByName("sync_log");
    }
    if (sheet) {
      var nowStr = Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM-dd HH:mm:ss");
      sheet.appendRow([nowStr, String(visitId), String(action), String(status), String(message)]);
    }
  } catch (err) {
    Logger.log("Failed to write sync_log: " + err.message);
  }
}

function jsonResponse(obj, statusCode) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ============================================================================
// 8. TEST RUNNER (Self-Test inside Apps Script)
// ============================================================================

/**
 * Runs a self-contained test sync with sample data to verify setup, column mapping,
 * and idempotency (running twice updates without duplicating rows).
 */
function testSync() {
  Logger.log("--- Starting MT Visit Audit Self-Test ---");

  // Step 1: Ensure sheets are configured
  setupSheet();

  var testVisitId = "test_visit_" + Utilities.formatDate(new Date(), "Asia/Qatar", "yyyyMMdd_HHmmss");

  var samplePayload = {
    api_key: PropertiesService.getScriptProperties().getProperty("API_KEY") || "mta_secret_key_2026",
    action: "sync_visit",
    visit: {
      visit_id: testVisitId,
      date: Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM-dd"),
      start_time: "09:15",
      end_time: "09:45",
      rep: "Safwan Asif",
      outlet: "Lulu Hypermarket - D Ring",
      gps_lat: 25.2854,
      gps_lng: 51.5310,
      data_confidence: "High",
      categories_completed: "Flour, Edible Oil, Pasta",
      app_version: "2.0.0"
    },
    tables: {
      our_market_intel: [
        {
          row_key: testVisitId + "|Flour|our_market_intel|0",
          visit_id: testVisitId,
          date: Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM-dd"),
          time: "09:20",
          rep: "Safwan Asif",
          outlet: "Lulu Hypermarket - D Ring",
          gps_lat: 25.2854,
          gps_lng: 51.5310,
          category: "Flour",
          price_tag_ok: "Yes",
          shelf_strip_present: "Yes",
          wobblers_present: "Yes",
          shelf_position: "Eye level",
          promo_tag_present: "No",
          damaged_or_expired: "No",
          promoter_present: "None",
          fixed_anything: "No",
          gondola_present: "No",
          our_promo_pallet: "No",
          sos_percent: 68.5,
          facings: 24,
          oos_skus: "None"
        }
      ],
      competitor_intel: [
        {
          row_key: testVisitId + "|Flour|competitor_intel|0",
          visit_id: testVisitId,
          date: Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM-dd"),
          time: "09:22",
          rep: "Safwan Asif",
          outlet: "Lulu Hypermarket - D Ring",
          gps_lat: 25.2854,
          gps_lng: 51.5310,
          category: "Flour",
          type: "promo",
          brand: "KFM",
          promo_mechanic: "Price off",
          pack_size: "1kg",
          price_qar: 4.75,
          price_change: "Down"
        }
      ],
      new_product_intel: [
        {
          row_key: testVisitId + "|Flour|new_product_intel|0",
          visit_id: testVisitId,
          date: Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM-dd"),
          time: "09:24",
          rep: "Safwan Asif",
          outlet: "Lulu Hypermarket - D Ring",
          gps_lat: 25.2854,
          gps_lng: 51.5310,
          category: "Flour",
          brand: "KFM",
          sub_category: "Chakki Fresh Atta",
          pack_size: "5kg",
          price_qar: 18.50,
          sku_description: "New paper pack with ziplock"
        }
      ],
      store_intel: [
        {
          row_key: testVisitId + "|Flour|store_intel|0",
          visit_id: testVisitId,
          date: Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM-dd"),
          time: "09:26",
          rep: "Safwan Asif",
          outlet: "Lulu Hypermarket - D Ring",
          gps_lat: 25.2854,
          gps_lng: 51.5310,
          category: "Flour",
          back_store_visited: "No",
          backroom_stock: "",
          oos_reason: "",
          backroom_photo: "",
          last_delivery: "",
          oos_found: "No"
        }
      ],
      sales_intel: [
        {
          row_key: testVisitId + "|Flour|sales_intel|0",
          visit_id: testVisitId,
          date: Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM-dd"),
          time: "09:28",
          rep: "Safwan Asif",
          outlet: "Lulu Hypermarket - D Ring",
          gps_lat: 25.2854,
          gps_lng: 51.5310,
          category: "Flour",
          order_received: "No",
          order_sku_count: "",
          order_mton: "",
          data_confidence: "High"
        }
      ],
      category_audits: [
        {
          row_key: testVisitId + "|Flour|category_audits|0",
          timestamp: Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM-dd HH:mm:ss"),
          rep_id: "#9",
          rep_name: "Safwan Asif",
          account_name: "Lulu Hypermarket",
          outlet_code: "LULU-DRING",
          outlet_name: "Lulu Hypermarket - D Ring",
          category: "Flour",
          total_facings: 24,
          share_of_shelf: 68.5,
          brand_breakdown: "F1: 12 | F2: 8 | F3: 4",
          discrepancy_log: "No manual overrides (AI counts accepted)",
          latitude: 25.2854,
          longitude: 51.5310,
          location_source: "device_gps",
          price_tag_ok: "Yes",
          posm_sticker: "Yes",
          posm_wobbler: "Yes",
          needs_review: "No",
          annotated_drive_photo_url: "https://drive.google.com/sample_preview"
        }
      ]
    }
  };

  // Run 1: First write (inserts)
  Logger.log("Executing Run 1 (Initial Insert)...");
  var res1 = handleSyncVisit(samplePayload);
  var body1 = JSON.parse(res1.getContent());
  Logger.log("Run 1 Result: " + JSON.stringify(body1));

  // Run 2: Second write with same row_keys (idempotent updates)
  Logger.log("Executing Run 2 (Idempotent Update)...");
  // Change one value to verify update
  samplePayload.tables.our_market_intel[0].fixed_anything = "Yes";
  samplePayload.tables.our_market_intel[0].fixed_note = "Straightened facing row during self-test";
  var res2 = handleSyncVisit(samplePayload);
  var body2 = JSON.parse(res2.getContent());
  Logger.log("Run 2 Result: " + JSON.stringify(body2));

  // Verification Assertions
  if (body1.written && body1.written.our_market_intel === 1 && body2.updated && body2.updated.our_market_intel === 1) {
    Logger.log("✓ SUCCESS: testSync verified both initial batch insert and idempotent in-place update!");
    return "✓ testSync passed! Insert count: " + JSON.stringify(body1.written) + " | Update count: " + JSON.stringify(body2.updated);
  } else {
    Logger.log("⚠️ WARNING: Unexpected counts in testSync. Run 1: " + JSON.stringify(body1) + " | Run 2: " + JSON.stringify(body2));
    return "testSync finished with warnings. Check Execution Log.";
  }
}

// ============================================================================
// 9. NON-DESTRUCTIVE SCHEMA RECONCILER, BACKUP & IDEMPOTENT BACKFILL
// ============================================================================

function reconcileSheetSchemaNonDestructive(ss, sheetName, headerBgColor) {
  var requiredHeaders = SCHEMAS[sheetName];
  if (!requiredHeaders || !requiredHeaders.length) return false;
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
  }
  if (sheet.getLastRow() === 0 || sheet.getLastColumn() === 0) {
    var cols = requiredHeaders.length;
    if (sheet.getMaxColumns() < cols) {
      sheet.insertColumnsAfter(sheet.getMaxColumns(), cols - sheet.getMaxColumns());
    }
    var hdrRange = sheet.getRange(1, 1, 1, cols);
    hdrRange.setValues([requiredHeaders]);
    hdrRange.setFontWeight("bold");
    hdrRange.setFontColor(THEME.headerText);
    hdrRange.setBackground(headerBgColor || THEME.emerald);
    sheet.setFrozenRows(1);
    return true;
  }

  var existingCols = sheet.getLastColumn();
  var currentHeaders = sheet.getRange(1, 1, 1, existingCols).getValues()[0].map(function(h) {
    return String(h || "").trim();
  });
  var missingHeaders = requiredHeaders.filter(function(h) {
    return currentHeaders.indexOf(h) === -1;
  });

  if (missingHeaders.length > 0) {
    var startCol = existingCols + 1;
    if (sheet.getMaxColumns() < existingCols + missingHeaders.length) {
      sheet.insertColumnsAfter(sheet.getMaxColumns(), existingCols + missingHeaders.length - sheet.getMaxColumns());
    }
    var addedRange = sheet.getRange(1, startCol, 1, missingHeaders.length);
    addedRange.setValues([missingHeaders]);
    addedRange.setFontWeight("bold");
    addedRange.setFontColor(THEME.headerText);
    addedRange.setBackground(headerBgColor || THEME.teal);
    return true;
  }
  return false;
}

function reconcileAllSchemas() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var updated = [];
  Object.keys(SCHEMAS).forEach(function(name, idx) {
    var bg = idx % 2 === 0 ? THEME.emerald : THEME.teal;
    if (name === "sync_log" || name === "migration_log" || name === "migration_unmatched") bg = "#1E293B";
    if (name === "masters") bg = THEME.darkForest;
    if (reconcileSheetSchemaNonDestructive(ss, name, bg)) {
      updated.push(name);
    }
  });
  return updated;
}

function createPreMigrationBackup(label) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var stamp = Utilities.formatDate(new Date(), "Asia/Qatar", "yyyyMMdd_HHmmss");
  var prefix = label ? String(label).replace(/[^a-zA-Z0-9_-]/g, "_") : "BACKUP_PRE_MIGRATION";
  var backupName = prefix + "_" + ss.getName() + "_" + stamp;
  var sourceFile = DriveApp.getFileById(ss.getId());
  var parents = sourceFile.getParents();
  var copyFile = parents.hasNext()
    ? sourceFile.makeCopy(backupName, parents.next())
    : sourceFile.makeCopy(backupName);
  return {
    backup_spreadsheet_id: copyFile.getId(),
    backup_url: copyFile.getUrl(),
    backup_name: backupName
  };
}

function cleanRepIdTokenForSheet(raw) {
  var s = String(raw || "").trim();
  if (!s) return "";
  return s.charAt(0) === "#" ? s : "#" + s;
}

function cleanSapTokenForSheet(raw) {
  return String(raw || "").trim().replace(/\.0+$/, "");
}

function extractDriveIdFromUrlForSheet(url) {
  var s = sanitizeHttpsUrlForSheet(url);
  if (!s) return "";
  var m1 = s.match(/\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (m1 && m1[1]) return m1[1];
  var m2 = s.match(/\/d\/([a-zA-Z0-9_-]+)/);
  if (m2 && m2[1]) return m2[1].split("=")[0];
  var m3 = s.match(/[?&]id=([a-zA-Z0-9_-]+)/);
  return m3 && m3[1] ? m3[1] : "";
}

function normalizeDateToQatarIso(val) {
  if (val === undefined || val === null || val === "") return "";
  if (Object.prototype.toString.call(val) === "[object Date]" && !isNaN(val.getTime())) {
    return Utilities.formatDate(val, "Asia/Qatar", "yyyy-MM-dd");
  }
  var s = String(val).trim();
  if (!s) return "";
  var isoMatch = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (isoMatch) {
    return isoMatch[1] + "-" + ("0" + isoMatch[2]).slice(-2) + "-" + ("0" + isoMatch[3]).slice(-2);
  }
  var slashMatch = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})/);
  if (slashMatch) {
    var a = Number(slashMatch[1]);
    var b = Number(slashMatch[2]);
    var y = slashMatch[3];
    // Treat DD/MM/YYYY as default (Qatar format) unless month > 12
    var dd = a <= 31 ? a : b;
    var mm = b <= 12 ? b : a;
    if (b > 12 && a <= 12) {
      mm = a;
      dd = b;
    }
    return y + "-" + ("0" + mm).slice(-2) + "-" + ("0" + dd).slice(-2);
  }
  var parsed = new Date(s);
  if (!isNaN(parsed.getTime())) {
    return Utilities.formatDate(parsed, "Asia/Qatar", "yyyy-MM-dd");
  }
  return "";
}

function readSheetObjectsRaw(ss, sheetName) {
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) return { sheet: null, headers: [], rows: [] };
  var lastRow = sheet.getLastRow();
  var lastCol = sheet.getLastColumn();
  if (lastRow <= 1 || lastCol === 0) return { sheet: sheet, headers: [], rows: [] };
  var values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  var headers = values[0].map(function(h) { return String(h || "").trim(); });
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var obj = { _rowNumber: r + 1 };
    var hasAny = false;
    for (var c = 0; c < headers.length; c++) {
      var hdr = headers[c];
      if (!hdr) continue;
      var v = values[r][c];
      if (Object.prototype.toString.call(v) === "[object Date]" && !isNaN(v.getTime())) {
        if (hdr === "date") {
          v = Utilities.formatDate(v, "Asia/Qatar", "yyyy-MM-dd");
        } else if (hdr === "time" || hdr === "start_time" || hdr === "end_time") {
          v = Utilities.formatDate(v, "Asia/Qatar", "HH:mm");
        } else {
          v = Utilities.formatDate(v, "Asia/Qatar", "yyyy-MM-dd HH:mm:ss");
        }
      }
      if (v !== "" && v !== null && v !== undefined) hasAny = true;
      obj[hdr] = v;
    }
    if (hasAny) rows.push(obj);
  }
  return { sheet: sheet, headers: headers, rows: rows };
}

function backupAndMigrateHistoricalRecords() {
  return backfillHistoricalLinks({ create_backup: true, dry_run: false });
}

function backfillHistoricalLinks(options) {
  options = options || {};
  var dryRun = Boolean(options.dry_run);
  var shouldBackup = options.create_backup !== false && !dryRun;
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var migrationId = "mig_" + Utilities.formatDate(new Date(), "Asia/Qatar", "yyyyMMdd_HHmmss");
  var nowIso = Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM-dd HH:mm:ss");

  var backupInfo = { backup_spreadsheet_id: "", backup_url: "" };
  if (shouldBackup) {
    backupInfo = createPreMigrationBackup("BACKUP_PRE_PHASE1");
  }

  var reconciledSheets = reconcileAllSchemas();

  // Build rep_name -> rep_id and outlet_name -> sap_code dictionaries
  var repMap = {};
  var outletMap = {};

  if (options.rep_map && typeof options.rep_map === "object") {
    Object.keys(options.rep_map).forEach(function(k) {
      var cleanKey = String(k || "").trim().toLowerCase();
      var val = cleanRepIdTokenForSheet(options.rep_map[k]);
      if (cleanKey && val) repMap[cleanKey] = val;
    });
  }
  if (options.outlet_map && typeof options.outlet_map === "object") {
    Object.keys(options.outlet_map).forEach(function(k) {
      var cleanKey = String(k || "").trim().toLowerCase();
      var val = cleanSapTokenForSheet(options.outlet_map[k]);
      if (cleanKey && val) outletMap[cleanKey] = val;
    });
  }

  var catData = readSheetObjectsRaw(ss, "category_audits");
  var visitData = readSheetObjectsRaw(ss, "visits");
  var vjData = readSheetObjectsRaw(ss, "vision_jobs");
  var pgCompData = readSheetObjectsRaw(ss, "planogram_compliance");
  var pgAckData = readSheetObjectsRaw(ss, "planogram_scorecard_acks");
  var storeData = readSheetObjectsRaw(ss, "store_intel");

  catData.rows.forEach(function(r) {
    var rn = String(r.rep_name || "").trim().toLowerCase();
    var ri = cleanRepIdTokenForSheet(r.rep_id);
    if (rn && ri && !repMap[rn]) repMap[rn] = ri;
    var on = String(r.outlet_name || "").trim().toLowerCase();
    var oc = cleanSapTokenForSheet(r.outlet_code);
    if (on && oc && !outletMap[on]) outletMap[on] = oc;
  });
  pgCompData.rows.concat(pgAckData.rows).forEach(function(r) {
    var on = String(r.outlet || "").trim().toLowerCase();
    var sc = cleanSapTokenForSheet(r.sap_code);
    if (on && sc && !outletMap[on]) outletMap[on] = sc;
  });
  vjData.rows.forEach(function(r) {
    var rn = String(r.rep_name || "").trim().toLowerCase();
    var ri = cleanRepIdTokenForSheet(r.rep_id);
    if (rn && ri && !repMap[rn]) repMap[rn] = ri;
  });

  // Index visit_id -> { rep_id, sap_code, date }
  var visitLookup = {};
  visitData.rows.forEach(function(v) {
    var vid = String(v.visit_id || "").trim();
    if (!vid) return;
    var rName = String(v.rep || "").trim().toLowerCase();
    var oName = String(v.outlet || "").trim().toLowerCase();
    visitLookup[vid] = {
      rep_id: cleanRepIdTokenForSheet(v.rep_id) || repMap[rName] || "",
      sap_code: cleanSapTokenForSheet(v.sap_code) || outletMap[oName] || "",
      date: normalizeDateToQatarIso(v.date)
    };
  });

  // Index vision_jobs by (visit_id|catLower) and drive_url
  var vjByVisitCat = {};
  var vjByDriveUrl = {};
  vjData.rows.forEach(function(vj) {
    var key = String(vj.visit_id || "").trim() + "|" + String(vj.category || "").trim().toLowerCase();
    if (vj.visit_id && vj.category) vjByVisitCat[key] = vj;
    var dUrl = sanitizeHttpsUrlForSheet(String(vj.drive_url || ""));
    if (dUrl) vjByDriveUrl[dUrl] = vj;
  });

  // Index OOS counts from store_intel by (visit_id|catLower)
  var oosByVisitCat = {};
  storeData.rows.forEach(function(st) {
    var vid = String(st.visit_id || "").trim();
    var cat = String(st.category || "").trim().toLowerCase();
    if (vid && cat && String(st.oos_found || "").trim().toLowerCase() === "yes") {
      oosByVisitCat[vid + "|" + cat] = 1;
    }
  });

  var rowsBackfilled = 0;
  var unmatchedEntries = [];
  var seenUnmatchedKeys = {};
  var existingUnmatched = readSheetObjectsRaw(ss, "migration_unmatched");
  existingUnmatched.rows.forEach(function(u) {
    seenUnmatchedKeys[String(u.sheet_name) + "|" + String(u.row_number) + "|" + String(u.reason)] = true;
  });

  function recordUnmatched(sheetName, rowNumber, rowKey, reason, rawRep, rawOutlet, rawDate) {
    var dedupKey = sheetName + "|" + String(rowNumber) + "|" + reason;
    if (seenUnmatchedKeys[dedupKey]) return;
    seenUnmatchedKeys[dedupKey] = true;
    unmatchedEntries.push([
      migrationId,
      sheetName,
      rowNumber,
      String(rowKey || ""),
      reason,
      String(rawRep || ""),
      String(rawOutlet || ""),
      String(rawDate || ""),
      nowIso
    ]);
  }

  function applyRowUpdates(sheetInfo, updatesByColAndRow) {
    if (dryRun || !sheetInfo.sheet || updatesByColAndRow.length === 0) return;
    updatesByColAndRow.forEach(function(u) {
      sheetInfo.sheet.getRange(u.rowNumber, u.colIndex + 1).setValue(u.value);
    });
  }

  // 1. Backfill visits (rep_id, sap_code, visit_status)
  var vHeaders = visitData.headers;
  var vUpdates = [];
  var vRepIdCol = vHeaders.indexOf("rep_id");
  var vSapCol = vHeaders.indexOf("sap_code");
  var vStatusCol = vHeaders.indexOf("visit_status");
  visitData.rows.forEach(function(r) {
    var rName = String(r.rep || "").trim().toLowerCase();
    var oName = String(r.outlet || "").trim().toLowerCase();
    var resolvedRepId = cleanRepIdTokenForSheet(r.rep_id) || repMap[rName] || "";
    var resolvedSap = cleanSapTokenForSheet(r.sap_code) || outletMap[oName] || "";
    var rowChanged = false;
    if (vRepIdCol >= 0 && !String(r.rep_id || "").trim() && resolvedRepId) {
      vUpdates.push({ rowNumber: r._rowNumber, colIndex: vRepIdCol, value: resolvedRepId });
      rowChanged = true;
    }
    if (vSapCol >= 0 && !String(r.sap_code || "").trim() && resolvedSap) {
      vUpdates.push({ rowNumber: r._rowNumber, colIndex: vSapCol, value: resolvedSap });
      rowChanged = true;
    }
    if (vStatusCol >= 0 && !String(r.visit_status || "").trim()) {
      var st = String(r.categories_completed || "").trim() ? "completed" : "partial";
      vUpdates.push({ rowNumber: r._rowNumber, colIndex: vStatusCol, value: st });
      rowChanged = true;
    }
    if (rowChanged) rowsBackfilled++;
    if (!resolvedRepId || !resolvedSap) {
      recordUnmatched(
        "visits",
        r._rowNumber,
        r.visit_id,
        !resolvedRepId && !resolvedSap ? "missing_rep_id_and_sap_code" : (!resolvedRepId ? "missing_rep_id" : "missing_sap_code"),
        r.rep,
        r.outlet,
        r.date
      );
    }
  });
  applyRowUpdates(visitData, vUpdates);

  // 2. Backfill category_audits (audit_id, visit_id, date, annotated_drive_id, oos_sku_count)
  var cHeaders = catData.headers;
  var cUpdates = [];
  var cAuditIdCol = cHeaders.indexOf("audit_id");
  var cVisitIdCol = cHeaders.indexOf("visit_id");
  var cDateCol = cHeaders.indexOf("date");
  var cDriveIdCol = cHeaders.indexOf("annotated_drive_id");
  var cOosCol = cHeaders.indexOf("oos_sku_count");
  var cOutletCodeCol = cHeaders.indexOf("outlet_code");
  var cRepIdCol = cHeaders.indexOf("rep_id");

  catData.rows.forEach(function(r) {
    var rk = String(r.row_key || "").trim();
    var inferredVisitId = String(r.visit_id || "").trim() || (rk.indexOf("|") > -1 ? rk.split("|")[0] : "");
    var vMeta = visitLookup[inferredVisitId] || {};
    var inferredDate = normalizeDateToQatarIso(r.date) || vMeta.date || normalizeDateToQatarIso(r.timestamp);
    var safeDriveUrl = sanitizeHttpsUrlForSheet(String(r.annotated_drive_photo_url || ""));
    var vjMatch = vjByDriveUrl[safeDriveUrl] || vjByVisitCat[inferredVisitId + "|" + String(r.category || "").trim().toLowerCase()];
    var inferredAuditId = String(r.audit_id || "").trim() || (vjMatch ? String(vjMatch.audit_id || "") : "") || rk;
    var inferredDriveId = String(r.annotated_drive_id || "").trim() || (vjMatch ? String(vjMatch.drive_id || "") : "") || extractDriveIdFromUrlForSheet(safeDriveUrl);
    var resolvedRepId = cleanRepIdTokenForSheet(r.rep_id) || vMeta.rep_id || repMap[String(r.rep_name || "").trim().toLowerCase()] || "";
    var resolvedSap = cleanSapTokenForSheet(r.outlet_code) || vMeta.sap_code || outletMap[String(r.outlet_name || "").trim().toLowerCase()] || "";

    var rowChanged = false;
    if (cAuditIdCol >= 0 && !String(r.audit_id || "").trim() && inferredAuditId) {
      cUpdates.push({ rowNumber: r._rowNumber, colIndex: cAuditIdCol, value: inferredAuditId });
      rowChanged = true;
    }
    if (cVisitIdCol >= 0 && !String(r.visit_id || "").trim() && inferredVisitId) {
      cUpdates.push({ rowNumber: r._rowNumber, colIndex: cVisitIdCol, value: inferredVisitId });
      rowChanged = true;
    }
    if (cDateCol >= 0 && !String(r.date || "").trim() && inferredDate) {
      cUpdates.push({ rowNumber: r._rowNumber, colIndex: cDateCol, value: inferredDate });
      rowChanged = true;
    }
    if (cDriveIdCol >= 0 && !String(r.annotated_drive_id || "").trim() && inferredDriveId) {
      cUpdates.push({ rowNumber: r._rowNumber, colIndex: cDriveIdCol, value: inferredDriveId });
      rowChanged = true;
    }
    if (cOosCol >= 0 && (r.oos_sku_count === "" || r.oos_sku_count === undefined || r.oos_sku_count === null)) {
      var oosKey = inferredVisitId + "|" + String(r.category || "").trim().toLowerCase();
      if (oosByVisitCat[oosKey] !== undefined) {
        cUpdates.push({ rowNumber: r._rowNumber, colIndex: cOosCol, value: oosByVisitCat[oosKey] });
        rowChanged = true;
      }
    }
    if (cRepIdCol >= 0 && !String(r.rep_id || "").trim() && resolvedRepId) {
      cUpdates.push({ rowNumber: r._rowNumber, colIndex: cRepIdCol, value: resolvedRepId });
      rowChanged = true;
    }
    if (cOutletCodeCol >= 0 && !String(r.outlet_code || "").trim() && resolvedSap) {
      cUpdates.push({ rowNumber: r._rowNumber, colIndex: cOutletCodeCol, value: resolvedSap });
      rowChanged = true;
    }
    if (rowChanged) rowsBackfilled++;

    if (!resolvedRepId || !resolvedSap || !inferredDate) {
      recordUnmatched(
        "category_audits",
        r._rowNumber,
        r.row_key,
        !resolvedSap ? "missing_sap_code" : (!resolvedRepId ? "missing_rep_id" : "missing_date"),
        r.rep_name,
        r.outlet_name,
        r.timestamp
      );
    }
  });
  applyRowUpdates(catData, cUpdates);

  // 3. Backfill rep_id and sap_code on all 5 field intel sheets
  var intelSheets = ["our_market_intel", "competitor_intel", "new_product_intel", "store_intel", "sales_intel"];
  intelSheets.forEach(function(sheetName) {
    var info = readSheetObjectsRaw(ss, sheetName);
    var repIdIdx = info.headers.indexOf("rep_id");
    var sapIdx = info.headers.indexOf("sap_code");
    var updates = [];
    info.rows.forEach(function(r) {
      var vid = String(r.visit_id || "").trim();
      var vMeta = visitLookup[vid] || {};
      var rName = String(r.rep || "").trim().toLowerCase();
      var oName = String(r.outlet || "").trim().toLowerCase();
      var resolvedRepId = cleanRepIdTokenForSheet(r.rep_id) || vMeta.rep_id || repMap[rName] || "";
      var resolvedSap = cleanSapTokenForSheet(r.sap_code) || vMeta.sap_code || outletMap[oName] || "";
      var changed = false;
      if (repIdIdx >= 0 && !String(r.rep_id || "").trim() && resolvedRepId) {
        updates.push({ rowNumber: r._rowNumber, colIndex: repIdIdx, value: resolvedRepId });
        changed = true;
      }
      if (sapIdx >= 0 && !String(r.sap_code || "").trim() && resolvedSap) {
        updates.push({ rowNumber: r._rowNumber, colIndex: sapIdx, value: resolvedSap });
        changed = true;
      }
      if (changed) rowsBackfilled++;
      if (!resolvedRepId || !resolvedSap) {
        recordUnmatched(sheetName, r._rowNumber, r.row_key, !resolvedSap ? "missing_sap_code" : "missing_rep_id", r.rep, r.outlet, r.date);
      }
    });
    applyRowUpdates(info, updates);
  });

  if (!dryRun) {
    var unmatchedSheet = ss.getSheetByName("migration_unmatched");
    if (unmatchedSheet && unmatchedEntries.length > 0) {
      var startUnmatched = unmatchedSheet.getLastRow() + 1;
      unmatchedSheet.getRange(startUnmatched, 1, unmatchedEntries.length, 9).setValues(unmatchedEntries);
    }
    var migSheet = ss.getSheetByName("migration_log");
    if (migSheet) {
      migSheet.appendRow([
        migrationId,
        nowIso,
        backupInfo.backup_spreadsheet_id,
        backupInfo.backup_url,
        reconciledSheets.join(", "),
        rowsBackfilled,
        unmatchedEntries.length,
        "COMPLETED",
        dryRun ? "dry_run" : "applied_idempotent_backfill"
      ]);
    }
    bumpSyncDigest(ss, nowIso);
  }

  return {
    ok: true,
    migration_id: migrationId,
    dry_run: dryRun,
    backup: backupInfo,
    reconciled_sheets: reconciledSheets,
    rows_backfilled: rowsBackfilled,
    unmatched_count: unmatchedEntries.length
  };
}

function handleRunMigrationBackfill(data) {
  var result = backfillHistoricalLinks({
    dry_run: Boolean(data.dry_run),
    create_backup: data.create_backup !== false,
    rep_map: data.rep_map || {},
    outlet_map: data.outlet_map || {}
  });
  return jsonResponse(result);
}

// ============================================================================
// 10. PERSISTENT SYNC DIGEST & AUTHENTICATED PAGINATED READ APIS
// ============================================================================

function computeSyncDigestSnapshot(ss, timestampStr) {
  var visitsSheet = ss.getSheetByName("visits");
  var auditsSheet = ss.getSheetByName("category_audits");
  var visitsCount = visitsSheet ? Math.max(0, visitsSheet.getLastRow() - 1) : 0;
  var auditsCount = auditsSheet ? Math.max(0, auditsSheet.getLastRow() - 1) : 0;
  var props = PropertiesService.getScriptProperties();
  var seq = Number(props.getProperty("SYNC_DIGEST_SEQ") || "0") + 1;
  props.setProperty("SYNC_DIGEST_SEQ", String(seq));
  var digest = {
    version: "v2_" + Date.now().toString(36) + "_" + seq,
    latest_synced_at: timestampStr || Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM-dd HH:mm:ss"),
    visits_count: visitsCount,
    audits_count: auditsCount
  };
  props.setProperty("SYNC_DIGEST_JSON", JSON.stringify(digest));
  return digest;
}

function bumpSyncDigest(ss, timestampStr) {
  return computeSyncDigestSnapshot(ss || SpreadsheetApp.getActiveSpreadsheet(), timestampStr);
}

function getSyncDigestSnapshot(ss) {
  var props = PropertiesService.getScriptProperties();
  var raw = props.getProperty("SYNC_DIGEST_JSON");
  if (raw) {
    try {
      var parsed = JSON.parse(raw);
      if (parsed && parsed.version) return parsed;
    } catch (e) {}
  }
  return computeSyncDigestSnapshot(ss || SpreadsheetApp.getActiveSpreadsheet());
}

function handleQuerySyncDigest() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var digest = getSyncDigestSnapshot(ss);
  return jsonResponse(Object.assign({ ok: true }, digest));
}

function matchesScopeFilterForRow(row, filter) {
  // 1. Executive scoping (if rep_id or rep_name is supplied, row must match executive OR allowed_sap_codes if explicitly provided)
  var targetRepId = cleanRepIdTokenForSheet(filter.rep_id).replace(/^#/, "").replace(/^0+/, "").toLowerCase();
  var targetRepName = String(filter.rep_name || "").trim().toLowerCase();
  var rowRepId = cleanRepIdTokenForSheet(row.rep_id).replace(/^#/, "").replace(/^0+/, "").toLowerCase();
  var rowRepName = String(row.rep_name || row.rep || "").trim().toLowerCase();
  var rowSap = cleanSapTokenForSheet(row.sap_code || row.outlet_code || "");

  if (targetRepId || targetRepName) {
    var repMatch =
      (targetRepId && rowRepId && targetRepId === rowRepId) ||
      (targetRepName && rowRepName && targetRepName === rowRepName);
    if (!repMatch) return false;
  }

  // 2. SAP / Outlet filter
  var targetSap = cleanSapTokenForSheet(filter.sap_code || "");
  if (targetSap && rowSap !== targetSap) return false;

  if (filter.allowed_sap_codes && filter.allowed_sap_codes.length > 0) {
    if (rowSap && filter.allowed_sap_codes.indexOf(rowSap) === -1 && !(targetRepId || targetRepName)) {
      return false;
    }
  }

  // 3. Category filter
  if (filter.category && String(filter.category).toLowerCase() !== "all") {
    var rowCat = String(row.category || "").trim().toLowerCase();
    var targetCat = String(filter.category).trim().toLowerCase();
    if (rowCat && rowCat !== targetCat) return false;
  }

  // 4. Date window (Asia/Qatar YYYY-MM-DD)
  var rowDate = normalizeDateToQatarIso(row.date || row.timestamp || row.created_at || "");
  if (filter.since_date && rowDate && rowDate < filter.since_date) return false;
  if (filter.until_date && rowDate && rowDate > filter.until_date) return false;

  return true;
}

function sanitizeRowUrlsForOutput(row) {
  var copy = Object.assign({}, row);
  delete copy._rowNumber;
  var urlFields = [
    "annotated_drive_photo_url", "original_photo_drive_url", "drive_url",
    "price_tag_photo", "damaged_photo", "gondola_photo", "our_pallet_photo",
    "photo_url", "backroom_photo"
  ];
  urlFields.forEach(function(f) {
    if (copy[f] !== undefined && copy[f] !== null && copy[f] !== "") {
      copy[f] = sanitizeHttpsUrlForSheet(String(copy[f]));
    }
  });
  return copy;
}

function buildFilterFromQueryData(data) {
  var allowedSaps = Array.isArray(data.allowed_sap_codes)
    ? data.allowed_sap_codes.map(function(s) { return cleanSapTokenForSheet(s); }).filter(Boolean)
    : [];
  return {
    since_date: normalizeDateToQatarIso(data.since_date || ""),
    until_date: normalizeDateToQatarIso(data.until_date || ""),
    rep_id: String(data.rep_id || "").trim(),
    rep_name: String(data.rep_name || "").trim(),
    sap_code: String(data.sap_code || "").trim(),
    allowed_sap_codes: allowedSaps,
    category: String(data.category || "").trim()
  };
}

function handleQueryAuditHistory(data) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var filter = buildFilterFromQueryData(data);
  var limit = Math.min(250, Math.max(1, Number(data.limit) || 100));
  var cursor = Math.max(0, Number(data.cursor) || 0);
  var includeIntel = data.include_intel !== false;

  var allAudits = readSheetObjectsRaw(ss, "category_audits").rows
    .map(function(r) {
      if (!r.visit_id && r.row_key && String(r.row_key).indexOf("|") > -1) {
        r.visit_id = String(r.row_key).split("|")[0];
      }
      if (!r.date) {
        r.date = normalizeDateToQatarIso(r.timestamp);
      }
      return r;
    })
    .filter(function(r) { return matchesScopeFilterForRow(r, filter); });

  // Sort newest-first by date then timestamp/synced_at
  allAudits.sort(function(a, b) {
    var da = String(a.date || "") + "|" + String(a.synced_at || a.timestamp || "");
    var db = String(b.date || "") + "|" + String(b.synced_at || b.timestamp || "");
    return db.localeCompare(da);
  });

  var pagedAudits = allAudits.slice(cursor, cursor + limit).map(sanitizeRowUrlsForOutput);
  var hasMore = cursor + limit < allAudits.length;
  var nextCursor = hasMore ? String(cursor + limit) : null;

  // Visits matching date/rep/sap scope (or referenced by pagedAudits)
  var visitFilter = Object.assign({}, filter, { category: "" });
  var allVisits = readSheetObjectsRaw(ss, "visits").rows
    .filter(function(r) { return matchesScopeFilterForRow(r, visitFilter); })
    .sort(function(a, b) {
      var da = String(a.date || "") + "|" + String(a.synced_at || a.end_time || "");
      var db = String(b.date || "") + "|" + String(b.synced_at || b.end_time || "");
      return db.localeCompare(da);
    })
    .slice(0, 250)
    .map(sanitizeRowUrlsForOutput);

  var result = {
    ok: true,
    total_matched: allAudits.length,
    cursor: String(cursor),
    next_cursor: nextCursor,
    has_more: hasMore,
    visits: allVisits,
    category_audits: pagedAudits,
    sync_digest: getSyncDigestSnapshot(ss)
  };

  if (includeIntel) {
    var intelFilter = Object.assign({}, filter);
    var mapScoped = function(tabName) {
      return readSheetObjectsRaw(ss, tabName).rows
        .filter(function(r) { return matchesScopeFilterForRow(r, intelFilter); })
        .slice(-250)
        .map(sanitizeRowUrlsForOutput);
    };
    result.our_market_intel = mapScoped("our_market_intel");
    result.competitor_intel = mapScoped("competitor_intel");
    result.new_product_intel = mapScoped("new_product_intel");
    result.store_intel = mapScoped("store_intel");
    result.sales_intel = mapScoped("sales_intel");
    result.planogram_scorecard_acks = mapScoped("planogram_scorecard_acks");
  }

  return jsonResponse(result);
}

function handleQueryVisitDetail(data) {
  var visitId = String(data.visit_id || "").trim();
  var sapCode = cleanSapTokenForSheet(data.sap_code || "");
  var dateStr = normalizeDateToQatarIso(data.date || "");
  if (!visitId && !(sapCode && dateStr)) {
    return jsonResponse({ ok: false, error: "visit_id or (sap_code + date) is required" }, 400);
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var visits = readSheetObjectsRaw(ss, "visits").rows;
  var matchedVisit = null;
  for (var i = visits.length - 1; i >= 0; i--) {
    var v = visits[i];
    if (visitId && String(v.visit_id || "").trim() === visitId) {
      matchedVisit = v;
      break;
    }
    if (!visitId && sapCode && dateStr && cleanSapTokenForSheet(v.sap_code || "") === sapCode && normalizeDateToQatarIso(v.date) === dateStr) {
      matchedVisit = v;
      visitId = String(v.visit_id || "").trim();
      break;
    }
  }

  var matchByVisitId = function(r) {
    var rVid = String(r.visit_id || "").trim();
    if (!rVid && r.row_key && String(r.row_key).indexOf("|") > -1) {
      rVid = String(r.row_key).split("|")[0];
    }
    return visitId ? rVid === visitId : false;
  };

  var catAudits = readSheetObjectsRaw(ss, "category_audits").rows
    .filter(matchByVisitId)
    .map(sanitizeRowUrlsForOutput);

  if (!matchedVisit && catAudits.length === 0) {
    return jsonResponse({ ok: true, found: false, visit_id: visitId });
  }

  var filterTab = function(tabName) {
    return readSheetObjectsRaw(ss, tabName).rows
      .filter(matchByVisitId)
      .map(sanitizeRowUrlsForOutput);
  };

  return jsonResponse({
    ok: true,
    found: true,
    visit_id: visitId,
    visit: matchedVisit ? sanitizeRowUrlsForOutput(matchedVisit) : null,
    category_audits: catAudits,
    planogram_compliance: filterTab("planogram_compliance"),
    planogram_scorecard_acks: filterTab("planogram_scorecard_acks"),
    our_market_intel: filterTab("our_market_intel"),
    competitor_intel: filterTab("competitor_intel"),
    new_product_intel: filterTab("new_product_intel"),
    store_intel: filterTab("store_intel"),
    sales_intel: filterTab("sales_intel"),
    vision_jobs: readSheetObjectsRaw(ss, "vision_jobs").rows
      .filter(function(vj) { return String(vj.visit_id || "").trim() === visitId; })
      .map(sanitizeRowUrlsForOutput),
    sync_digest: getSyncDigestSnapshot(ss)
  });
}

function handleQueryGallery(data) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var filter = buildFilterFromQueryData(data);
  var limit = Math.min(120, Math.max(1, Number(data.limit) || 60));
  var cursor = Math.max(0, Number(data.cursor) || 0);

  var items = [];
  var seenIds = {};

  function pushMedia(url, meta) {
    var safeUrl = sanitizeHttpsUrlForSheet(url);
    if (!safeUrl) return;
    var driveId = extractDriveIdFromUrlForSheet(safeUrl);
    var dedupKey = (driveId || safeUrl) + "|" + meta.photo_type + "|" + meta.category;
    if (seenIds[dedupKey]) return;
    seenIds[dedupKey] = true;
    items.push({
      id: dedupKey,
      drive_id: driveId,
      drive_url: safeUrl,
      photo_type: meta.photo_type,
      source_table: meta.source_table,
      visit_id: meta.visit_id || "",
      audit_id: meta.audit_id || "",
      date: meta.date || "",
      timestamp: meta.timestamp || "",
      rep_id: meta.rep_id || "",
      rep_name: meta.rep_name || "",
      sap_code: meta.sap_code || "",
      outlet_name: meta.outlet_name || "",
      category: meta.category || "",
      caption: meta.caption || ""
    });
  }

  readSheetObjectsRaw(ss, "category_audits").rows
    .filter(function(r) { return matchesScopeFilterForRow(r, filter); })
    .forEach(function(r) {
      var vid = String(r.visit_id || (r.row_key ? String(r.row_key).split("|")[0] : ""));
      var d = normalizeDateToQatarIso(r.date || r.timestamp);
      var metaBase = {
        visit_id: vid,
        audit_id: String(r.audit_id || r.row_key || ""),
        date: d,
        timestamp: String(r.timestamp || d),
        rep_id: String(r.rep_id || ""),
        rep_name: String(r.rep_name || ""),
        sap_code: cleanSapTokenForSheet(r.outlet_code || ""),
        outlet_name: String(r.outlet_name || ""),
        category: String(r.category || "")
      };
      if (r.annotated_drive_photo_url) {
        pushMedia(r.annotated_drive_photo_url, Object.assign({}, metaBase, {
          photo_type: "annotated",
          source_table: "category_audits",
          caption: (r.category || "Shelf") + " AI Annotated"
        }));
      }
      if (r.original_photo_drive_url) {
        pushMedia(r.original_photo_drive_url, Object.assign({}, metaBase, {
          photo_type: "original",
          source_table: "category_audits",
          caption: (r.category || "Shelf") + " Original"
        }));
      }
    });

  var intelMediaDefs = [
    { tab: "our_market_intel", fields: [["price_tag_photo", "Price Tag"], ["damaged_photo", "Damaged Stock"], ["gondola_photo", "Gondola"], ["our_pallet_photo", "Promo Pallet"]] },
    { tab: "competitor_intel", fields: [["photo_url", "Competitor Promo / Display"]] },
    { tab: "new_product_intel", fields: [["photo_url", "New Product"]] },
    { tab: "store_intel", fields: [["backroom_photo", "Backroom Stock"]] }
  ];

  intelMediaDefs.forEach(function(def) {
    readSheetObjectsRaw(ss, def.tab).rows
      .filter(function(r) { return matchesScopeFilterForRow(r, filter); })
      .forEach(function(r) {
        def.fields.forEach(function(pair) {
          var field = pair[0];
          var label = pair[1];
          if (r[field]) {
            pushMedia(r[field], {
              photo_type: "field_intel",
              source_table: def.tab,
              visit_id: String(r.visit_id || ""),
              audit_id: String(r.row_key || ""),
              date: normalizeDateToQatarIso(r.date),
              timestamp: String(r.date || "") + (r.time ? " " + r.time : ""),
              rep_id: String(r.rep_id || ""),
              rep_name: String(r.rep || ""),
              sap_code: cleanSapTokenForSheet(r.sap_code || ""),
              outlet_name: String(r.outlet || ""),
              category: String(r.category || ""),
              caption: label
            });
          }
        });
      });
  });

  items.sort(function(a, b) {
    return String(b.date + "|" + b.timestamp).localeCompare(String(a.date + "|" + a.timestamp));
  });

  var paged = items.slice(cursor, cursor + limit);
  var hasMore = cursor + limit < items.length;

  return jsonResponse({
    ok: true,
    total: items.length,
    cursor: String(cursor),
    next_cursor: hasMore ? String(cursor + limit) : null,
    has_more: hasMore,
    items: paged,
    sync_digest: getSyncDigestSnapshot(ss)
  });
}

function handleQueryPerformanceSummary(data) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var filter = buildFilterFromQueryData(data);
  var visitFilter = Object.assign({}, filter, { category: "" });

  var visits = readSheetObjectsRaw(ss, "visits").rows
    .filter(function(r) { return matchesScopeFilterForRow(r, visitFilter); })
    .map(sanitizeRowUrlsForOutput);
  var categoryAudits = readSheetObjectsRaw(ss, "category_audits").rows
    .map(function(r) {
      if (!r.date) r.date = normalizeDateToQatarIso(r.timestamp);
      return r;
    })
    .filter(function(r) { return matchesScopeFilterForRow(r, filter); })
    .map(sanitizeRowUrlsForOutput);
  var planogramCompliance = readSheetObjectsRaw(ss, "planogram_compliance").rows
    .filter(function(r) { return matchesScopeFilterForRow(r, filter); })
    .map(sanitizeRowUrlsForOutput);
  var storeIntel = readSheetObjectsRaw(ss, "store_intel").rows
    .filter(function(r) { return matchesScopeFilterForRow(r, filter); })
    .map(sanitizeRowUrlsForOutput);
  var ourMarketIntel = readSheetObjectsRaw(ss, "our_market_intel").rows
    .filter(function(r) { return matchesScopeFilterForRow(r, filter); })
    .map(sanitizeRowUrlsForOutput);
  var salesIntel = readSheetObjectsRaw(ss, "sales_intel").rows
    .filter(function(r) { return matchesScopeFilterForRow(r, filter); })
    .map(sanitizeRowUrlsForOutput);

  return jsonResponse({
    ok: true,
    visits: visits,
    category_audits: categoryAudits,
    planogram_compliance: planogramCompliance,
    store_intel: storeIntel,
    our_market_intel: ourMarketIntel,
    sales_intel: salesIntel,
    sync_digest: getSyncDigestSnapshot(ss)
  });
}

function handleGetActiveVisionJobs(data) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = getOrInitVisionJobsSheet(ss);
  var rows = readSheetObjectsRaw(ss, "vision_jobs").rows;
  var filter = buildFilterFromQueryData(data);

  var activeJobs = rows
    .filter(function(r) {
      var st = String(r.status || "").trim().toLowerCase();
      if (st !== "submitted" && st !== "processing") return false;
      var meta = computeVisionJobLifecycleMeta(r);
      // Skip dead jobs older than 6 hours
      if (meta.ageMs > 6 * 60 * 60 * 1000) return false;
      return matchesScopeFilterForRow(r, filter);
    })
    .map(function(r) {
      var meta = computeVisionJobLifecycleMeta(r);
      return {
        audit_id: String(r.audit_id || ""),
        visit_id: String(r.visit_id || ""),
        outlet_id: String(r.outlet_id || ""),
        category: String(r.category || ""),
        bay_key: String(r.bay_key || ""),
        rep_id: String(r.rep_id || ""),
        rep_name: String(r.rep_name || ""),
        status: String(r.status || "processing"),
        stage: String(r.stage || "ai_analysis_in_progress"),
        execution_id: String(r.execution_id || ""),
        drive_id: String(r.drive_id || ""),
        drive_url: sanitizeHttpsUrlForSheet(String(r.drive_url || "")),
        recoverable_abandoned_claim: meta.recoverableAbandonedClaim,
        stale_processing: meta.staleProcessing,
        updated_at: String(r.updated_at || "")
      };
    });

  return jsonResponse({
    ok: true,
    jobs: activeJobs
  });
}

// ============================================================================
// 11. MW-01 FIELD REQUESTS MANAGEMENT ENGINE (Authoritative Sheets V2 + Drive)
// ============================================================================

var FIELD_REQUEST_TYPES = [
  "Manager Visit",
  "Planogram Change",
  "PJP Modification",
  "POSM Requirement",
  "Outlet Information Correction",
  "Technical Support",
  "Other"
];

var FIELD_REQUEST_PRIORITIES = ["Normal", "High", "Urgent"];

var FIELD_REQUEST_STATUSES = [
  "Pending",
  "Approved",
  "Rejected",
  "Completed",
  "Cancelled"
];

var FIELD_REQUEST_TRANSITIONS = {
  Pending: ["Approved", "Rejected", "Completed", "Cancelled"],
  Approved: ["Completed", "Rejected", "Cancelled"],
  Rejected: [],
  Completed: [],
  Cancelled: []
};

function ensureFieldRequestsSheets(ss) {
  reconcileSheetSchemaNonDestructive(ss, "field_requests", THEME.emerald);
  reconcileSheetSchemaNonDestructive(ss, "field_request_history", THEME.teal);
}

function backupAndSetupFieldRequests(options) {
  options = options || {};
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var nowIso = Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM-dd HH:mm:ss");
  var migrationId = "mw01_" + Utilities.formatDate(new Date(), "Asia/Qatar", "yyyyMMdd_HHmmss");
  var backupInfo = { backup_spreadsheet_id: "", backup_url: "", backup_name: "" };

  if (options.create_backup !== false) {
    backupInfo = createPreMigrationBackup("BACKUP_PRE_MW01");
  }

  var updatedTabs = [];
  if (reconcileSheetSchemaNonDestructive(ss, "field_requests", THEME.emerald)) {
    updatedTabs.push("field_requests");
  }
  if (reconcileSheetSchemaNonDestructive(ss, "field_request_history", THEME.teal)) {
    updatedTabs.push("field_request_history");
  }
  reconcileSheetSchemaNonDestructive(ss, "migration_log", "#1E293B");

  var migSheet = ss.getSheetByName("migration_log");
  if (migSheet) {
    migSheet.appendRow([
      migrationId,
      nowIso,
      backupInfo.backup_spreadsheet_id,
      backupInfo.backup_url,
      updatedTabs.join(", "),
      0,
      0,
      "COMPLETED",
      "MW-01 non-destructive field_requests & field_request_history setup"
    ]);
  }

  var digest = bumpSyncDigest(ss, nowIso);
  return {
    ok: true,
    migration_id: migrationId,
    backup: backupInfo,
    updated_tabs: updatedTabs,
    sync_digest: digest
  };
}

function normalizeRepIdForCompare(raw) {
  return String(raw || "").trim().replace(/^#/, "").replace(/^0+/, "").toLowerCase();
}

function requestMatchesActorIdentity(rowRepId, rowRepName, filterRepId, filterRepName) {
  var targetId = normalizeRepIdForCompare(filterRepId);
  var targetName = String(filterRepName || "").trim().toLowerCase();
  if (!targetId && !targetName) return true;
  var rId = normalizeRepIdForCompare(rowRepId);
  var rName = String(rowRepName || "").trim().toLowerCase();
  if (targetId && rId && targetId === rId) return true;
  if (targetName && rName && targetName === rName) return true;
  return false;
}

function computeClientRequestHash(clientRequestId) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(clientRequestId || ""));
  var hex = "";
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i] < 0 ? bytes[i] + 256 : bytes[i];
    hex += ("0" + b.toString(16)).slice(-2);
  }
  return hex.slice(0, 24);
}

function getNextRequestReferenceCode(ss) {
  var year = Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy");
  var propKey = "REQ_SEQ_" + year;
  var props = PropertiesService.getScriptProperties();
  var propSeq = Number(props.getProperty(propKey) || "0") || 0;

  var sheetMaxSeq = 0;
  var prefix = "REQ-" + year + "-";
  var existingRows = readSheetObjectsRaw(ss, "field_requests").rows;
  for (var i = 0; i < existingRows.length; i++) {
    var ref = String(existingRows[i].reference_code || "").trim();
    if (ref.indexOf(prefix) === 0) {
      var num = Number(ref.slice(prefix.length));
      if (!isNaN(num) && num > sheetMaxSeq) {
        sheetMaxSeq = num;
      }
    }
  }

  var nextSeq = Math.max(propSeq, sheetMaxSeq) + 1;
  props.setProperty(propKey, String(nextSeq));
  return prefix + ("0000" + nextSeq).slice(-4);
}

function formatHistoryRowForOutput(row) {
  return {
    history_id: String(row.history_id || ""),
    request_id: String(row.request_id || ""),
    reference_code: String(row.reference_code || ""),
    transition_id: String(row.transition_id || ""),
    from_status: String(row.from_status || ""),
    to_status: String(row.to_status || row.status || "Pending"),
    actor_rep_id: String(row.actor_rep_id || ""),
    actor_name: String(row.actor_name || ""),
    actor_role: String(row.actor_role || ""),
    note: String(row.note || ""),
    timestamp: String(row.timestamp || row.synced_at || "")
  };
}

function parseHistorySequence(historyId) {
  var s = String(historyId || "");
  var idx = s.lastIndexOf("|");
  if (idx === -1) return 0;
  var n = Number(s.slice(idx + 1));
  return isNaN(n) ? 0 : n;
}

function readHistoryGroupedByRequestId(ss) {
  var rows = readSheetObjectsRaw(ss, "field_request_history").rows;
  var byReqId = {};
  for (var i = 0; i < rows.length; i++) {
    var r = rows[i];
    var reqId = String(r.request_id || "").trim();
    if (!reqId) continue;
    if (!byReqId[reqId]) byReqId[reqId] = [];
    byReqId[reqId].push(formatHistoryRowForOutput(r));
  }
  Object.keys(byReqId).forEach(function(reqId) {
    byReqId[reqId].sort(function(a, b) {
      var sa = parseHistorySequence(a.history_id);
      var sb = parseHistorySequence(b.history_id);
      if (sa !== sb) return sa - sb;
      return String(a.timestamp || "").localeCompare(String(b.timestamp || ""));
    });
  });
  return byReqId;
}

function formatRequestRowForOutput(row, historyList) {
  var safeDriveUrl = sanitizeHttpsUrlForSheet(String(row.attachment_drive_url || ""));
  var driveId = String(row.attachment_drive_id || "").trim() || extractDriveIdFromUrlForSheet(safeDriveUrl);
  var versionVal = row.planogram_version !== "" && row.planogram_version !== null && row.planogram_version !== undefined
    ? Number(row.planogram_version)
    : null;
  if (versionVal !== null && isNaN(versionVal)) versionVal = null;

  return {
    request_id: String(row.request_id || ""),
    client_request_id: String(row.client_request_id || ""),
    reference_code: String(row.reference_code || ""),
    type: String(row.type || "Other"),
    priority: String(row.priority || "Normal"),
    status: String(row.status || "Pending"),
    outlet_id: String(row.outlet_id || ""),
    outlet_sap_code: String(row.outlet_sap_code || ""),
    outlet_name: String(row.outlet_name || ""),
    category: String(row.category || ""),
    planogram_id: String(row.planogram_id || ""),
    planogram_version: versionVal,
    description: String(row.description || ""),
    attachment_drive_id: driveId,
    attachment_drive_url: safeDriveUrl,
    diagnostics_json: String(row.diagnostics_json || ""),
    created_by_rep_id: String(row.created_by_rep_id || ""),
    created_by_name: String(row.created_by_name || ""),
    created_by_role: String(row.created_by_role || ""),
    created_at: String(row.created_at || ""),
    reviewed_by_rep_id: String(row.reviewed_by_rep_id || ""),
    reviewed_by_name: String(row.reviewed_by_name || ""),
    reviewed_at: String(row.reviewed_at || ""),
    manager_remarks: String(row.manager_remarks || ""),
    resolved_at: String(row.resolved_at || ""),
    updated_at: String(row.updated_at || row.created_at || ""),
    status_history: Array.isArray(historyList) ? historyList : []
  };
}

function getRequestAttachmentsParentFolder() {
  var configuredParentId = String(PropertiesService.getScriptProperties().getProperty("REQUEST_ATTACHMENTS_PARENT_FOLDER_ID") || "").trim();
  if (configuredParentId) {
    try {
      return DriveApp.getFolderById(configuredParentId);
    } catch (e) {
      Logger.log("Fallback to Drive root; invalid REQUEST_ATTACHMENTS_PARENT_FOLDER_ID: " + e.message);
    }
  }
  return DriveApp.getRootFolder();
}

function handleUploadRequestAttachment(data) {
  var clientRequestId = String(data.client_request_id || "").trim();
  if (!clientRequestId) {
    return jsonResponse({ ok: false, status_code: 400, error: "client_request_id is required for attachment upload" }, 400);
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureFieldRequestsSheets(ss);

  // Deduplication Check 1: Already linked on an existing field_requests row
  var existingReqs = readSheetObjectsRaw(ss, "field_requests").rows;
  for (var i = 0; i < existingReqs.length; i++) {
    if (String(existingReqs[i].client_request_id || "").trim() === clientRequestId) {
      var existingDriveId = String(existingReqs[i].attachment_drive_id || "").trim();
      var existingDriveUrl = sanitizeHttpsUrlForSheet(String(existingReqs[i].attachment_drive_url || ""));
      if (existingDriveId && existingDriveUrl) {
        return jsonResponse({
          ok: true,
          reused: true,
          file_id: existingDriveId,
          url: existingDriveUrl,
          request_id: String(existingReqs[i].request_id || "")
        });
      }
    }
  }

  // Deduplication Check 2: Cached upload mapping for a prior attempt whose create_request retried
  var props = PropertiesService.getScriptProperties();
  var attHash = computeClientRequestHash(clientRequestId);
  var propCacheKey = "REQ_ATT_" + attHash;
  var cachedRaw = props.getProperty(propCacheKey);
  if (cachedRaw) {
    try {
      var cachedObj = JSON.parse(cachedRaw);
      if (cachedObj && cachedObj.file_id) {
        var existingFile = DriveApp.getFileById(cachedObj.file_id);
        if (existingFile && !existingFile.isTrashed()) {
          return jsonResponse({
            ok: true,
            reused: true,
            file_id: existingFile.getId(),
            url: sanitizeHttpsUrlForSheet(existingFile.getUrl()),
            filename: existingFile.getName()
          });
        }
      }
    } catch (cacheErr) {
      props.deleteProperty(propCacheKey);
    }
  }

  var imageBase64 = String(data.data_base64 || "");
  if (!imageBase64) {
    return jsonResponse({ ok: false, status_code: 400, error: "Missing image data_base64" }, 400);
  }

  var mimeType = String(data.mime_type || "image/jpeg").trim().toLowerCase();
  var allowedMimes = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif"
  };
  var ext = allowedMimes[mimeType];
  if (!ext) {
    return jsonResponse({ ok: false, status_code: 400, error: "Unsupported image mime_type" }, 400);
  }

  if (imageBase64.indexOf(",") > -1) {
    imageBase64 = imageBase64.split(",")[1];
  }
  imageBase64 = imageBase64.replace(/\s+/g, "");
  if (!imageBase64 || imageBase64.length > 7 * 1024 * 1024) {
    return jsonResponse({ ok: false, status_code: 413, error: "Attachment exceeds 5MB limit" }, 413);
  }

  var monthStr = Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM");
  var parentFolder = getRequestAttachmentsParentFolder();
  var rootFolder = getOrCreateFolder(parentFolder, "MT Request Attachments");
  var monthFolder = getOrCreateFolder(rootFolder, monthStr);

  var fileName = "req_" + attHash + ext;

  // Deduplication Check 3: Exact deterministic filename already exists in current month folder
  var matchingFiles = monthFolder.getFilesByName(fileName);
  while (matchingFiles.hasNext()) {
    var existingByName = matchingFiles.next();
    if (!existingByName.isTrashed()) {
      var reusedUrl = sanitizeHttpsUrlForSheet(existingByName.getUrl());
      props.setProperty(propCacheKey, JSON.stringify({ file_id: existingByName.getId(), url: reusedUrl, created_at: new Date().toISOString() }));
      return jsonResponse({
        ok: true,
        reused: true,
        file_id: existingByName.getId(),
        url: reusedUrl,
        filename: existingByName.getName(),
        folder_path: "MT Request Attachments/" + monthStr
      });
    }
  }

  var decodedBytes = Utilities.base64Decode(imageBase64);
  if (decodedBytes.length > 5 * 1024 * 1024) {
    return jsonResponse({ ok: false, status_code: 413, error: "Decoded attachment exceeds 5MB limit" }, 413);
  }

  var blob = Utilities.newBlob(decodedBytes, mimeType === "image/jpg" ? "image/jpeg" : mimeType, fileName);
  var createdFile = monthFolder.createFile(blob);

  // Security default (MW-01): keep request attachments private to Drive owner/GAS service account.
  // Backend /api/drive/image streams private files securely via fetch_drive_file_content after ownership checks.
  // Only enable public link sharing if explicitly opted in via REQUEST_ATTACHMENTS_PUBLIC_VIEW="true".
  var allowPublicLink = String(props.getProperty("REQUEST_ATTACHMENTS_PUBLIC_VIEW") || "").toLowerCase() === "true";
  if (allowPublicLink) {
    createdFile.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  }

  var fileId = createdFile.getId();
  var fileUrl = sanitizeHttpsUrlForSheet(createdFile.getUrl());
  props.setProperty(propCacheKey, JSON.stringify({ file_id: fileId, url: fileUrl, created_at: new Date().toISOString() }));

  logSync(clientRequestId, "upload_request_attachment", "SUCCESS", "Uploaded " + fileName + " (" + Math.round(decodedBytes.length / 1024) + " KB)");

  return jsonResponse({
    ok: true,
    reused: false,
    file_id: fileId,
    url: fileUrl,
    filename: fileName,
    folder_path: "MT Request Attachments/" + monthStr
  });
}

function handleCreateRequest(data) {
  var clientRequestId = String(data.client_request_id || "").trim();
  if (!clientRequestId) {
    return jsonResponse({ ok: false, status_code: 400, error: "client_request_id is required" }, 400);
  }

  var reqType = String(data.type || "").trim();
  if (FIELD_REQUEST_TYPES.indexOf(reqType) === -1) {
    return jsonResponse({ ok: false, status_code: 400, error: "Unsupported request type: " + reqType }, 400);
  }

  var priority = String(data.priority || "Normal").trim();
  if (FIELD_REQUEST_PRIORITIES.indexOf(priority) === -1) {
    return jsonResponse({ ok: false, status_code: 400, error: "Unsupported priority: " + priority }, 400);
  }

  var description = String(data.description || "").trim();
  if (!description) {
    return jsonResponse({ ok: false, status_code: 400, error: "Description is required" }, 400);
  }

  var outletSapCode = cleanSapTokenForSheet(data.outlet_sap_code || "");
  var outletName = String(data.outlet_name || "").trim();
  if (reqType === "Outlet Information Correction" && !outletSapCode) {
    return jsonResponse({ ok: false, status_code: 400, error: "SAP outlet code is required for Outlet Information Correction requests" }, 400);
  }
  if (reqType !== "Technical Support" && !outletName) {
    return jsonResponse({ ok: false, status_code: 400, error: "Target outlet is required for " + reqType + " requests" }, 400);
  }
  if (reqType === "Technical Support" && !outletName) {
    outletName = "Application / General";
  }

  var createdByRepId = cleanRepIdTokenForSheet(data.created_by_rep_id || "");
  var createdByName = String(data.created_by_name || "").trim();
  var createdByRole = String(data.created_by_role || "Modern Trade Executive").trim();
  if (!createdByRepId || !createdByName) {
    return jsonResponse({ ok: false, status_code: 400, error: "Authenticated creator identity is required" }, 400);
  }

  var safeAttachmentUrl = sanitizeHttpsUrlForSheet(String(data.attachment_drive_url || ""));
  var safeAttachmentId = String(data.attachment_drive_id || "").trim() || extractDriveIdFromUrlForSheet(safeAttachmentUrl);
  if (data.attachment_drive_url && !safeAttachmentUrl) {
    return jsonResponse({ ok: false, status_code: 400, error: "Invalid attachment_drive_url; only https:// URLs are allowed" }, 400);
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureFieldRequestsSheets(ss);

  var nowIso = new Date().toISOString();
  var nowStr = Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM-dd HH:mm:ss");

  var existingRows = readSheetObjectsRaw(ss, "field_requests").rows;
  var existingRow = null;
  for (var i = 0; i < existingRows.length; i++) {
    if (String(existingRows[i].client_request_id || "").trim() === clientRequestId) {
      existingRow = existingRows[i];
      break;
    }
  }

  if (existingRow) {
    var existingId = String(existingRow.request_id || "").trim();
    var existingRef = String(existingRow.reference_code || "").trim();

    // Partial-failure recovery: backfill attachment if retry supplies one and existing lacks it
    if (safeAttachmentId && !String(existingRow.attachment_drive_id || "").trim()) {
      existingRow.attachment_drive_id = safeAttachmentId;
      existingRow.attachment_drive_url = safeAttachmentUrl;
      upsertRow(ss, "field_requests", existingRow, "request_id", nowStr);
    }

    // Partial-failure recovery: ensure initial history row exists
    var historyMapExisting = readHistoryGroupedByRequestId(ss);
    var existingHist = historyMapExisting[existingId] || [];
    if (existingHist.length === 0) {
      var recoveredInitHistory = {
        history_id: existingId + "|1",
        request_id: existingId,
        reference_code: existingRef,
        transition_id: "init_" + clientRequestId,
        from_status: "",
        to_status: "Pending",
        actor_rep_id: String(existingRow.created_by_rep_id || createdByRepId),
        actor_name: String(existingRow.created_by_name || createdByName),
        actor_role: String(existingRow.created_by_role || createdByRole),
        note: "Request submitted",
        timestamp: String(existingRow.created_at || nowIso)
      };
      upsertRow(ss, "field_request_history", recoveredInitHistory, "history_id", nowStr);
      existingHist = [formatHistoryRowForOutput(recoveredInitHistory)];
    }

    return jsonResponse({
      ok: true,
      deduplicated: true,
      request: formatRequestRowForOutput(existingRow, existingHist),
      sync_digest: getSyncDigestSnapshot(ss)
    });
  }

  var requestId = "req_" + Utilities.getUuid().replace(/-/g, "").slice(0, 16);
  var referenceCode = getNextRequestReferenceCode(ss);

  var planogramVersion = "";
  if (data.planogram_version !== undefined && data.planogram_version !== null && data.planogram_version !== "") {
    var pv = Number(data.planogram_version);
    if (!isNaN(pv) && pv > 0) planogramVersion = pv;
  }

  var diagnosticsJson = "";
  if (data.diagnostics_json) {
    diagnosticsJson = String(data.diagnostics_json).slice(0, 4000);
  }

  var newRow = {
    request_id: requestId,
    client_request_id: clientRequestId,
    reference_code: referenceCode,
    type: reqType,
    priority: priority,
    status: "Pending",
    outlet_id: String(data.outlet_id || "").trim(),
    outlet_sap_code: outletSapCode,
    outlet_name: outletName,
    category: String(data.category || "").trim(),
    planogram_id: String(data.planogram_id || "").trim(),
    planogram_version: planogramVersion,
    description: description.slice(0, 4000),
    attachment_drive_id: safeAttachmentId,
    attachment_drive_url: safeAttachmentUrl,
    diagnostics_json: diagnosticsJson,
    created_by_rep_id: createdByRepId,
    created_by_name: createdByName,
    created_by_role: createdByRole,
    created_at: nowIso,
    reviewed_by_rep_id: "",
    reviewed_by_name: "",
    reviewed_at: "",
    manager_remarks: "",
    resolved_at: "",
    updated_at: nowIso
  };

  upsertRow(ss, "field_requests", newRow, "request_id", nowStr);

  var initHistory = {
    history_id: requestId + "|1",
    request_id: requestId,
    reference_code: referenceCode,
    transition_id: "init_" + clientRequestId,
    from_status: "",
    to_status: "Pending",
    actor_rep_id: createdByRepId,
    actor_name: createdByName,
    actor_role: createdByRole,
    note: "Request submitted",
    timestamp: nowIso
  };
  upsertRow(ss, "field_request_history", initHistory, "history_id", nowStr);

  // Clean up temporary attachment dedup cache entry now that field_requests owns the reference
  try {
    PropertiesService.getScriptProperties().deleteProperty("REQ_ATT_" + computeClientRequestHash(clientRequestId));
  } catch (e) {}

  var digest = bumpSyncDigest(ss, nowStr);
  logSync(requestId, "create_request", "SUCCESS", referenceCode + " (" + reqType + ")");

  return jsonResponse({
    ok: true,
    deduplicated: false,
    request: formatRequestRowForOutput(newRow, [formatHistoryRowForOutput(initHistory)]),
    sync_digest: digest
  });
}

function handleUpdateRequestStatus(data) {
  var requestId = String(data.request_id || "").trim();
  if (!requestId) {
    return jsonResponse({ ok: false, status_code: 400, error: "request_id is required" }, 400);
  }

  var nextStatus = String(data.status || "").trim();
  if (FIELD_REQUEST_STATUSES.indexOf(nextStatus) === -1 || nextStatus === "Pending") {
    return jsonResponse({ ok: false, status_code: 400, error: "Invalid target status: " + nextStatus }, 400);
  }

  var actorRepId = cleanRepIdTokenForSheet(data.actor_rep_id || "");
  var actorName = String(data.actor_name || "").trim();
  var actorRole = String(data.actor_role || "").trim();
  var actorIsSupervisor = Boolean(data.actor_is_supervisor);
  if (!actorRepId || !actorName) {
    return jsonResponse({ ok: false, status_code: 400, error: "Authenticated actor identity is required" }, 400);
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ensureFieldRequestsSheets(ss);

  var rows = readSheetObjectsRaw(ss, "field_requests").rows;
  var existingRow = null;
  for (var i = 0; i < rows.length; i++) {
    if (String(rows[i].request_id || "").trim() === requestId) {
      existingRow = rows[i];
      break;
    }
  }
  if (!existingRow) {
    return jsonResponse({ ok: false, status_code: 404, error: "Request not found" }, 404);
  }

  // Defense-in-depth RBAC inside Apps Script
  if (!actorIsSupervisor) {
    var isOwner = requestMatchesActorIdentity(
      existingRow.created_by_rep_id,
      existingRow.created_by_name,
      actorRepId,
      actorName
    );
    if (!isOwner) {
      return jsonResponse({ ok: false, status_code: 403, error: "Forbidden: cannot modify another executive's request" }, 403);
    }
    if (nextStatus !== "Cancelled") {
      return jsonResponse({ ok: false, status_code: 403, error: "Forbidden: only supervisors can approve, reject, or complete requests" }, 403);
    }
  }

  var historyMap = readHistoryGroupedByRequestId(ss);
  var existingHist = historyMap[requestId] || [];

  // Idempotent transition retry check via transition_id
  var transitionId = String(data.transition_id || "").trim();
  if (transitionId) {
    for (var h = 0; h < existingHist.length; h++) {
      if (String(existingHist[h].transition_id || "").trim() === transitionId) {
        return jsonResponse({
          ok: true,
          deduplicated: true,
          request: formatRequestRowForOutput(existingRow, existingHist),
          sync_digest: getSyncDigestSnapshot(ss)
        });
      }
    }
  }

  var currentStatus = String(existingRow.status || "Pending").trim();
  var currentUpdatedAt = String(existingRow.updated_at || existingRow.created_at || "").trim();

  // Optimistic concurrency guards for concurrent supervisor actions
  if (data.expected_status && String(data.expected_status).trim() !== currentStatus) {
    return jsonResponse({
      ok: false,
      status_code: 409,
      conflict: true,
      current_status: currentStatus,
      current_updated_at: currentUpdatedAt,
      request: formatRequestRowForOutput(existingRow, existingHist),
      error: "Request was already updated to '" + currentStatus + "' by " + (existingRow.reviewed_by_name || "another user") + ". Please refresh."
    }, 409);
  }
  if (data.expected_updated_at) {
    var expStr = String(data.expected_updated_at).trim();
    var expMs = Date.parse(expStr);
    var curMs = Date.parse(currentUpdatedAt);
    var tsMatches = expStr === currentUpdatedAt || (!isNaN(expMs) && !isNaN(curMs) && Math.abs(expMs - curMs) < 1000);
    if (!tsMatches) {
      return jsonResponse({
        ok: false,
        status_code: 409,
        conflict: true,
        current_status: currentStatus,
        current_updated_at: currentUpdatedAt,
        request: formatRequestRowForOutput(existingRow, existingHist),
        error: "Request was modified concurrently by another user. Please refresh and review the latest status."
      }, 409);
    }
  }

  // Validate state machine transition
  var allowedNext = FIELD_REQUEST_TRANSITIONS[currentStatus] || [];
  if (allowedNext.indexOf(nextStatus) === -1) {
    return jsonResponse({
      ok: false,
      status_code: 409,
      conflict: true,
      current_status: currentStatus,
      current_updated_at: currentUpdatedAt,
      request: formatRequestRowForOutput(existingRow, existingHist),
      error: "Invalid status transition from '" + currentStatus + "' to '" + nextStatus + "'."
    }, 409);
  }

  var nowIso = new Date().toISOString();
  var nowStr = Utilities.formatDate(new Date(), "Asia/Qatar", "yyyy-MM-dd HH:mm:ss");
  var cleanRemarks = String(data.manager_remarks || "").trim().slice(0, 1000);

  var updatedRow = Object.assign({}, existingRow);
  delete updatedRow._rowNumber;
  updatedRow.status = nextStatus;
  updatedRow.updated_at = nowIso;

  if (actorIsSupervisor) {
    updatedRow.reviewed_by_rep_id = actorRepId;
    updatedRow.reviewed_by_name = actorName;
    updatedRow.reviewed_at = nowIso;
    if (cleanRemarks) {
      updatedRow.manager_remarks = cleanRemarks;
    }
  } else if (nextStatus === "Cancelled" && cleanRemarks) {
    updatedRow.manager_remarks = cleanRemarks;
  }

  if (nextStatus === "Completed" || nextStatus === "Rejected" || nextStatus === "Cancelled") {
    updatedRow.resolved_at = nowIso;
  }

  upsertRow(ss, "field_requests", updatedRow, "request_id", nowStr);

  var maxSeq = 0;
  for (var s = 0; s < existingHist.length; s++) {
    var seqNum = parseHistorySequence(existingHist[s].history_id);
    if (seqNum > maxSeq) maxSeq = seqNum;
  }
  var nextSeq = Math.max(existingHist.length, maxSeq) + 1;

  var historyEntry = {
    history_id: requestId + "|" + nextSeq,
    request_id: requestId,
    reference_code: String(updatedRow.reference_code || ""),
    transition_id: transitionId || (requestId + "|" + nextSeq + "|" + nextStatus),
    from_status: currentStatus,
    to_status: nextStatus,
    actor_rep_id: actorRepId,
    actor_name: actorName,
    actor_role: actorRole,
    note: cleanRemarks || (nextStatus === "Cancelled" ? "Cancelled by requester" : "Marked as " + nextStatus),
    timestamp: nowIso
  };
  upsertRow(ss, "field_request_history", historyEntry, "history_id", nowStr);

  var nextHistory = existingHist.concat([formatHistoryRowForOutput(historyEntry)]);
  var digest = bumpSyncDigest(ss, nowStr);
  logSync(requestId, "update_request_status", "SUCCESS", updatedRow.reference_code + ": " + currentStatus + " -> " + nextStatus);

  return jsonResponse({
    ok: true,
    deduplicated: false,
    request: formatRequestRowForOutput(updatedRow, nextHistory),
    sync_digest: digest
  });
}

function handleGetRequests(data) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var reqRows = readSheetObjectsRaw(ss, "field_requests").rows;
  var historyMap = readHistoryGroupedByRequestId(ss);

  var filterRepId = String(data.rep_id || "").trim();
  var filterRepName = String(data.rep_name || "").trim();
  var filterStatus = String(data.status || "").trim();
  var filterType = String(data.type || "").trim();
  var filterSap = cleanSapTokenForSheet(data.sap_code || "");

  var filtered = [];
  for (var i = 0; i < reqRows.length; i++) {
    var r = reqRows[i];
    if (!String(r.request_id || "").trim()) continue;
    if ((filterRepId || filterRepName) && !requestMatchesActorIdentity(r.created_by_rep_id, r.created_by_name, filterRepId, filterRepName)) {
      continue;
    }
    if (filterStatus && filterStatus !== "All" && String(r.status || "").trim() !== filterStatus) {
      continue;
    }
    if (filterType && filterType !== "All" && String(r.type || "").trim() !== filterType) {
      continue;
    }
    if (filterSap && cleanSapTokenForSheet(r.outlet_sap_code || "") !== filterSap) {
      continue;
    }
    var reqId = String(r.request_id).trim();
    filtered.push(formatRequestRowForOutput(r, historyMap[reqId] || []));
  }

  filtered.sort(function(a, b) {
    return String(b.created_at || "").localeCompare(String(a.created_at || ""));
  });

  return jsonResponse({
    ok: true,
    total: filtered.length,
    requests: filtered,
    sync_digest: getSyncDigestSnapshot(ss)
  });
}

function handleGetRequestById(data) {
  var requestId = String(data.request_id || "").trim();
  if (!requestId) {
    return jsonResponse({ ok: false, status_code: 400, error: "request_id is required" }, 400);
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var reqRows = readSheetObjectsRaw(ss, "field_requests").rows;
  var matched = null;
  for (var i = 0; i < reqRows.length; i++) {
    if (String(reqRows[i].request_id || "").trim() === requestId) {
      matched = reqRows[i];
      break;
    }
  }
  if (!matched) {
    return jsonResponse({ ok: true, found: false, request_id: requestId });
  }

  var filterRepId = String(data.rep_id || "").trim();
  var filterRepName = String(data.rep_name || "").trim();
  if ((filterRepId || filterRepName) && !requestMatchesActorIdentity(matched.created_by_rep_id, matched.created_by_name, filterRepId, filterRepName)) {
    return jsonResponse({ ok: false, status_code: 403, error: "Forbidden: request is outside your scope" }, 403);
  }

  var historyMap = readHistoryGroupedByRequestId(ss);
  return jsonResponse({
    ok: true,
    found: true,
    request: formatRequestRowForOutput(matched, historyMap[requestId] || []),
    sync_digest: getSyncDigestSnapshot(ss)
  });
}

function handleVerifyRequestAttachmentOwner(data) {
  var fileId = String(data.file_id || "").trim();
  if (!fileId) {
    return jsonResponse({ ok: false, status_code: 400, error: "file_id is required" }, 400);
  }

  var filterRepId = String(data.rep_id || "").trim();
  var filterRepName = String(data.rep_name || "").trim();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var reqRows = readSheetObjectsRaw(ss, "field_requests").rows;

  for (var i = 0; i < reqRows.length; i++) {
    var r = reqRows[i];
    var rowDriveId = String(r.attachment_drive_id || "").trim() || extractDriveIdFromUrlForSheet(String(r.attachment_drive_url || ""));
    if (rowDriveId !== fileId) continue;

    if (!filterRepId && !filterRepName) {
      return jsonResponse({ ok: true, authorized: true, request_id: String(r.request_id || "") });
    }
    if (requestMatchesActorIdentity(r.created_by_rep_id, r.created_by_name, filterRepId, filterRepName)) {
      return jsonResponse({ ok: true, authorized: true, request_id: String(r.request_id || "") });
    }
    return jsonResponse({ ok: true, authorized: false, reason: "owner_mismatch" });
  }

  return jsonResponse({ ok: true, authorized: false, reason: "not_found" });
}

/**
 * Non-destructive orphan detector for Drive files in "MT Request Attachments"
 * that are older than 24 hours and unreferenced by any row in field_requests.
 * Pass dryRun = false only when ready to move orphaned files to Drive Trash.
 */
function cleanupOrphanedRequestAttachments(dryRun) {
  var isDryRun = dryRun !== false;
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var referencedIds = {};
  readSheetObjectsRaw(ss, "field_requests").rows.forEach(function(r) {
    var id = String(r.attachment_drive_id || "").trim() || extractDriveIdFromUrlForSheet(String(r.attachment_drive_url || ""));
    if (id) referencedIds[id] = true;
  });

  var parentFolder = getRequestAttachmentsParentFolder();
  var rootIter = parentFolder.getFoldersByName("MT Request Attachments");
  if (!rootIter.hasNext()) {
    return { ok: true, dry_run: isDryRun, orphaned_count: 0, orphaned_files: [] };
  }

  var cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
  var rootFolder = rootIter.next();
  var monthFolders = rootFolder.getFolders();
  var orphaned = [];

  while (monthFolders.hasNext()) {
    var mf = monthFolders.next();
    var files = mf.getFiles();
    while (files.hasNext()) {
      var f = files.next();
      if (f.isTrashed()) continue;
      if (f.getDateCreated().getTime() > cutoffMs) continue;
      if (!referencedIds[f.getId()]) {
        orphaned.push({ file_id: f.getId(), name: f.getName(), folder: mf.getName() });
        if (!isDryRun) {
          f.setTrashed(true);
        }
      }
    }
  }

  return {
    ok: true,
    dry_run: isDryRun,
    orphaned_count: orphaned.length,
    orphaned_files: orphaned
  };
}

/**
 * MW-02 Scalable Record-Level Drive Photo Authorization (no 250-photo cap).
 * Verifies whether a given Google Drive file_id belongs to any audit, vision job,
 * field intelligence record, or field request owned by the requested executive.
 */
function handleVerifyDriveFileOwner(data) {
  var fileId = String(data.file_id || "").trim();
  if (!fileId) {
    return jsonResponse({ ok: false, status_code: 400, error: "file_id is required" }, 400);
  }

  var filterRepId = String(data.rep_id || "").trim();
  var filterRepName = String(data.rep_name || "").trim();
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  // Build visit_id -> { rep_id, rep_name } lookup for tables that reference visit_id
  var visitOwnerMap = {};
  var visitRows = readSheetObjectsRaw(ss, "visits").rows;
  for (var v = 0; v < visitRows.length; v++) {
    var vid = String(visitRows[v].visit_id || "").trim();
    if (vid) {
      visitOwnerMap[vid] = {
        rep_id: String(visitRows[v].rep_id || ""),
        rep_name: String(visitRows[v].rep || visitRows[v].rep_name || "")
      };
    }
  }

  var checkMatchesFile = function(candidateId, candidateUrl) {
    var cleanId = String(candidateId || "").trim() || extractDriveIdFromUrlForSheet(String(candidateUrl || ""));
    return cleanId === fileId;
  };

  var checkOwner = function(rowRepId, rowRepName, visitId) {
    if (!filterRepId && !filterRepName) return true;
    if (requestMatchesActorIdentity(rowRepId, rowRepName, filterRepId, filterRepName)) return true;
    if (visitId && visitOwnerMap[visitId]) {
      var vo = visitOwnerMap[visitId];
      if (requestMatchesActorIdentity(vo.rep_id, vo.rep_name, filterRepId, filterRepName)) return true;
    }
    return false;
  };

  // 1. category_audits (all historical rows, no 250-row limit)
  var auditRows = readSheetObjectsRaw(ss, "category_audits").rows;
  for (var a = 0; a < auditRows.length; a++) {
    var ar = auditRows[a];
    if (
      checkMatchesFile(ar.drive_id, ar.drive_url) ||
      checkMatchesFile(ar.annotated_drive_id, ar.annotated_drive_url) ||
      checkMatchesFile("", ar.photo_url)
    ) {
      if (checkOwner(ar.rep_id, ar.rep_name, String(ar.visit_id || "").trim())) {
        return jsonResponse({ ok: true, authorized: true, source_table: "category_audits", record_id: String(ar.audit_id || "") });
      }
      return jsonResponse({ ok: true, authorized: false, source_table: "category_audits", reason: "owner_mismatch" });
    }
  }

  // 2. vision_jobs
  var jobRows = readSheetObjectsRaw(ss, "vision_jobs").rows;
  for (var j = 0; j < jobRows.length; j++) {
    var jr = jobRows[j];
    if (checkMatchesFile(jr.drive_id, jr.drive_url)) {
      if (checkOwner(jr.rep_id, jr.rep_name, String(jr.visit_id || "").trim())) {
        return jsonResponse({ ok: true, authorized: true, source_table: "vision_jobs", record_id: String(jr.audit_id || "") });
      }
      return jsonResponse({ ok: true, authorized: false, source_table: "vision_jobs", reason: "owner_mismatch" });
    }
  }

  // 3. Field intelligence tables
  var intelTables = ["our_market_intel", "competitor_intel", "new_product_intel", "store_intel"];
  for (var t = 0; t < intelTables.length; t++) {
    var tableName = intelTables[t];
    var rows = readSheetObjectsRaw(ss, tableName).rows;
    for (var r = 0; r < rows.length; r++) {
      var row = rows[r];
      var foundInRow = false;
      var keys = Object.keys(row);
      for (var k = 0; k < keys.length; k++) {
        var key = keys[k];
        if (key.indexOf("photo") !== -1 || key.indexOf("drive") !== -1 || key.indexOf("image") !== -1) {
          var val = String(row[key] || "").trim();
          if (val && (val === fileId || extractDriveIdFromUrlForSheet(val) === fileId || val.indexOf(fileId) !== -1)) {
            foundInRow = true;
            break;
          }
        }
      }
      if (foundInRow) {
        if (checkOwner(row.rep_id, row.rep_name, String(row.visit_id || "").trim())) {
          return jsonResponse({ ok: true, authorized: true, source_table: tableName, record_id: String(row.row_key || row.visit_id || "") });
        }
        return jsonResponse({ ok: true, authorized: false, source_table: tableName, reason: "owner_mismatch" });
      }
    }
  }

  // 4. field_requests attachments
  var reqRows = readSheetObjectsRaw(ss, "field_requests").rows;
  for (var q = 0; q < reqRows.length; q++) {
    var qr = reqRows[q];
    if (checkMatchesFile(qr.attachment_drive_id, qr.attachment_drive_url)) {
      if (checkOwner(qr.created_by_rep_id, qr.created_by_name, "")) {
        return jsonResponse({ ok: true, authorized: true, source_table: "field_requests", record_id: String(qr.request_id || "") });
      }
      return jsonResponse({ ok: true, authorized: false, source_table: "field_requests", reason: "owner_mismatch" });
    }
  }

  return jsonResponse({ ok: true, authorized: false, reason: "not_found" });
}

/**
 * MW-01 Secure Private Drive File Streamer (API_KEY authenticated).
 * Allows MARVIZ backend /api/drive/image to serve restricted Drive image files
 * to authenticated & authorized users without making files ANYONE_WITH_LINK public.
 */
function handleFetchDriveFileContent(data) {
  var fileId = String(data.file_id || "").trim();
  if (!fileId || !/^[A-Za-z0-9_-]{10,120}$/.test(fileId)) {
    return jsonResponse({ ok: false, status_code: 400, error: "Valid file_id is required" }, 400);
  }
  try {
    var file = DriveApp.getFileById(fileId);
    if (!file || file.isTrashed()) {
      return jsonResponse({ ok: false, status_code: 404, error: "Drive file not found" }, 404);
    }
    var blob = file.getBlob();
    var mimeType = String(blob.getContentType() || "image/jpeg").toLowerCase();
    if (mimeType.indexOf("image/") !== 0 || mimeType.indexOf("svg") !== -1) {
      return jsonResponse({ ok: false, status_code: 415, error: "Unsupported non-image Drive file" }, 415);
    }
    var bytes = blob.getBytes();
    if (bytes.length > 10 * 1024 * 1024) {
      return jsonResponse({ ok: false, status_code: 413, error: "Image exceeds 10MB proxy limit" }, 413);
    }
    return jsonResponse({
      ok: true,
      file_id: fileId,
      mime_type: mimeType,
      size_bytes: bytes.length,
      data_base64: Utilities.base64Encode(bytes)
    });
  } catch (err) {
    return jsonResponse({ ok: false, status_code: 404, error: "Unable to read Drive file: " + err.message }, 404);
  }
}



