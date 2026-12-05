/**
 * MARVIZ AI — Governed Planogram Library Apps Script (MW-04)
 *
 * Compatible with existing Planograms sheet columns (`planogram_id`, `sap_code`,
 * `cust_name`, `category`, `version`, `status`, `bays_json`, `brand_totals_json`,
 * `total_faces`, `rows_found`, `image_original_url`, `image_annotated_url`,
 * `target_sos`, `notes`, `created_by`, `created_at`, `updated_by`, `updated_at`,
 * `superseded_at`) plus MW-04 governance columns:
 * - `effective_from`, `effective_to`, `approved_by`, `approved_at`,
 *   `change_request_id`, `sku_requirements_json`
 *
 * Security & Governance:
 * - Shared API key (`PLANOGRAM_API_KEY` Script Property) enforced on all writes and
 *   on reads whenever configured.
 * - `LockService.getScriptLock()` prevents concurrent race conditions.
 * - 5-state lifecycle: Draft -> Approved -> Scheduled -> Active -> Superseded.
 * - Immutable versioning: new revisions create a new row with incremented version.
 * - Atomic superseding: activating a planogram marks any prior Active version for
 *   the same (sap_code, category) as Superseded with `superseded_at`.
 * - Scheduled auto-activation: Scheduled planograms whose `effective_from <= now`
 *   activate automatically on read/write.
 */

var DEFAULT_PLANOGRAM_SHEET_NAME = 'Planograms';

var REQUIRED_HEADERS = [
  'planogram_id',
  'sap_code',
  'cust_name',
  'category',
  'version',
  'status',
  'target_sos',
  'bays_json',
  'brand_totals_json',
  'total_faces',
  'rows_found',
  'image_original_url',
  'image_annotated_url',
  'notes',
  'created_by',
  'created_at',
  'updated_by',
  'updated_at',
  'effective_from',
  'effective_to',
  'approved_by',
  'approved_at',
  'superseded_at',
  'change_request_id',
  'sku_requirements_json',
];

var VALID_STATUSES = {
  Draft: true,
  Approved: true,
  Scheduled: true,
  Active: true,
  Superseded: true,
};

var ALLOWED_TRANSITIONS = {
  Draft: ['Approved'],
  Approved: ['Scheduled', 'Active'],
  Scheduled: ['Active'],
  Active: ['Superseded'],
  Superseded: [],
};

function getConfig_() {
  var props = PropertiesService.getScriptProperties();
  return {
    apiKey: String(props.getProperty('PLANOGRAM_API_KEY') || '').trim(),
    sheetName: String(props.getProperty('PLANOGRAM_SHEET_NAME') || DEFAULT_PLANOGRAM_SHEET_NAME).trim(),
  };
}

function getPlanogramSheet_() {
  var cfg = getConfig_();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(cfg.sheetName) || ss.getSheets()[0];
  if (!sheet) {
    sheet = ss.insertSheet(cfg.sheetName);
  }
  return sheet;
}

/**
 * Non-destructively appends missing MW-04 governance columns to row 1.
 */
function setupPlanogramGovernanceSchema() {
  var sheet = getPlanogramSheet_();
  var lastCol = Math.max(sheet.getLastColumn(), 1);
  var existing = sheet.getLastRow() > 0
    ? sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (v) { return String(v || '').trim(); })
    : [];

  if (existing.filter(Boolean).length === 0) {
    sheet.getRange(1, 1, 1, REQUIRED_HEADERS.length).setValues([REQUIRED_HEADERS]);
    sheet.setFrozenRows(1);
    return { ok: true, createdHeaders: REQUIRED_HEADERS };
  }

  var existingLower = {};
  for (var i = 0; i < existing.length; i++) {
    if (existing[i]) existingLower[existing[i].toLowerCase()] = i + 1;
  }

  var appended = [];
  for (var j = 0; j < REQUIRED_HEADERS.length; j++) {
    var h = REQUIRED_HEADERS[j];
    if (!existingLower[h.toLowerCase()]) {
      appended.push(h);
    }
  }

  if (appended.length > 0) {
    sheet.getRange(1, existing.length + 1, 1, appended.length).setValues([appended]);
  }
  sheet.setFrozenRows(1);
  return { ok: true, appendedHeaders: appended };
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function verifyApiKey_(provided, requireForRead) {
  var cfg = getConfig_();
  if (!cfg.apiKey) {
    if (requireForRead === false) {
      return { ok: true, configured: false };
    }
    return { ok: false, configured: false, error: 'PLANOGRAM_API_KEY script property is not configured.' };
  }
  if (!provided || String(provided).trim() !== cfg.apiKey) {
    return { ok: false, configured: true, error: 'Unauthorized: invalid PLANOGRAM_API_KEY.' };
  }
  return { ok: true, configured: true };
}

function readHeaderMap_(sheet) {
  var lastCol = sheet.getLastColumn();
  if (lastCol < 1 || sheet.getLastRow() < 1) {
    setupPlanogramGovernanceSchema();
    lastCol = sheet.getLastColumn();
  }
  var raw = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  var map = {};
  var headers = [];
  for (var i = 0; i < raw.length; i++) {
    var name = String(raw[i] || '').trim();
    headers.push(name);
    if (name) {
      map[name.toLowerCase()] = i;
    }
  }
  return { headers: headers, map: map };
}

function normalizeStatus_(raw) {
  var s = String(raw || '').trim().toLowerCase();
  if (s === 'draft') return 'Draft';
  if (s === 'approved') return 'Approved';
  if (s === 'scheduled') return 'Scheduled';
  if (s === 'active') return 'Active';
  if (s === 'superseded' || s === 'archived' || s === 'inactive') return 'Superseded';
  return 'Active';
}

function normalizeSap_(val) {
  return String(val === null || val === undefined ? '' : val).trim().replace(/\.0+$/, '').toLowerCase();
}

function parseJsonSafe_(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  if (typeof raw !== 'string') return raw;
  try {
    return JSON.parse(raw);
  } catch (e) {
    return fallback;
  }
}

function rowToRecord_(row, map) {
  function getVal(key) {
    var idx = map[key.toLowerCase()];
    if (idx === undefined) return '';
    var v = row[idx];
    if (v instanceof Date) return v.toISOString();
    return v === null || v === undefined ? '' : String(v);
  }

  var sapCode = getVal('sap_code') || getVal('sap') || getVal('outlet_id');
  var custName = getVal('cust_name') || getVal('outlet_name');
  var baysRaw = getVal('bays_json') || getVal('bays');
  var bays = parseJsonSafe_(baysRaw, []);
  if (!Array.isArray(bays)) bays = [];

  var brandTotalsRaw = getVal('brand_totals_json');
  var brandTotals = parseJsonSafe_(brandTotalsRaw, {});
  if (!brandTotals || typeof brandTotals !== 'object' || Array.isArray(brandTotals)) brandTotals = {};

  var skuRaw = getVal('sku_requirements_json');
  var skuRequirements = parseJsonSafe_(skuRaw, []);
  if (!Array.isArray(skuRequirements)) skuRequirements = [];

  var targetSosRaw = getVal('target_sos');
  var targetSos = targetSosRaw !== '' && !isNaN(Number(targetSosRaw)) ? Number(targetSosRaw) : null;
  var versionNum = Number(String(getVal('version') || '1').replace(/^v/i, ''));
  if (isNaN(versionNum) || versionNum < 1) versionNum = 1;

  return {
    planogram_id: getVal('planogram_id') || getVal('id'),
    sap_code: sapCode,
    cust_name: custName,
    category: getVal('category'),
    version: versionNum,
    status: normalizeStatus_(getVal('status') || 'Active'),
    target_sos: targetSos,
    bays_json: bays,
    brand_totals_json: brandTotals,
    total_faces: Number(getVal('total_faces') || 0) || 0,
    rows_found: Number(getVal('rows_found') || 0) || 0,
    image_original_url: getVal('image_original_url'),
    image_annotated_url: getVal('image_annotated_url'),
    notes: getVal('notes'),
    created_by: getVal('created_by'),
    created_at: getVal('created_at'),
    updated_by: getVal('updated_by'),
    updated_at: getVal('updated_at'),
    effective_from: getVal('effective_from'),
    effective_to: getVal('effective_to'),
    approved_by: getVal('approved_by'),
    approved_at: getVal('approved_at'),
    superseded_at: getVal('superseded_at'),
    change_request_id: getVal('change_request_id'),
    sku_requirements_json: skuRequirements,
  };
}

function recordToRow_(record, headers) {
  var row = [];
  for (var i = 0; i < headers.length; i++) {
    var key = String(headers[i] || '').trim().toLowerCase();
    var val = record[key];
    if (key === 'bays_json') {
      val = typeof record.bays_json === 'string' ? record.bays_json : JSON.stringify(record.bays_json || []);
    } else if (key === 'brand_totals_json') {
      val = typeof record.brand_totals_json === 'string' ? record.brand_totals_json : JSON.stringify(record.brand_totals_json || {});
    } else if (key === 'sku_requirements_json') {
      val = typeof record.sku_requirements_json === 'string' ? record.sku_requirements_json : JSON.stringify(record.sku_requirements_json || []);
    }
    row.push(val === undefined || val === null ? '' : val);
  }
  return row;
}

function autoActivateScheduled_(sheet, headerInfo) {
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) return;
  var map = headerInfo.map;
  var statusCol = map['status'];
  var effFromCol = map['effective_from'];
  var sapCol = map['sap_code'] !== undefined ? map['sap_code'] : map['outlet_id'];
  var catCol = map['category'];
  var supersededCol = map['superseded_at'];
  var updatedCol = map['updated_at'];
  if (statusCol === undefined || effFromCol === undefined) return;

  var nowMs = Date.now();
  var nowIso = new Date(nowMs).toISOString();
  var values = sheet.getRange(2, 1, lastRow - 1, headerInfo.headers.length).getValues();
  var changed = false;

  for (var i = 0; i < values.length; i++) {
    if (normalizeStatus_(values[i][statusCol]) !== 'Scheduled') continue;
    var effRaw = values[i][effFromCol];
    if (!effRaw) continue;
    var effMs = effRaw instanceof Date ? effRaw.getTime() : Date.parse(String(effRaw));
    if (isNaN(effMs) || effMs > nowMs) continue;

    var targetSap = normalizeSap_(values[i][sapCol]);
    var targetCat = String(values[i][catCol] || '').trim().toLowerCase();

    for (var j = 0; j < values.length; j++) {
      if (j === i) continue;
      if (normalizeStatus_(values[j][statusCol]) !== 'Active') continue;
      if (normalizeSap_(values[j][sapCol]) === targetSap && String(values[j][catCol] || '').trim().toLowerCase() === targetCat) {
        values[j][statusCol] = 'Superseded';
        if (supersededCol !== undefined) values[j][supersededCol] = nowIso;
        if (updatedCol !== undefined) values[j][updatedCol] = nowIso;
      }
    }

    values[i][statusCol] = 'Active';
    if (updatedCol !== undefined) values[i][updatedCol] = nowIso;
    changed = true;
  }

  if (changed) {
    sheet.getRange(2, 1, values.length, headerInfo.headers.length).setValues(values);
  }
}

function listPlanograms_(params) {
  var lock = LockService.getScriptLock();
  var hasLock = false;
  try {
    hasLock = lock.tryLock(10000);
    var sheet = getPlanogramSheet_();
    var headerInfo = readHeaderMap_(sheet);
    if (hasLock) {
      autoActivateScheduled_(sheet, headerInfo);
    }

    var lastRow = sheet.getLastRow();
    if (lastRow < 2) {
      return { ok: true, planograms: [], total: 0 };
    }

    var includeHistory =
      String(params.include_history || params.includeHistory || '').toLowerCase() === 'true' ||
      String(params.include_history || params.includeHistory || '') === '1';
    var statusFilter = String(params.status || '').trim().toLowerCase();
    var sapFilter = normalizeSap_(params.sap_code || params.outlet_id || '');
    var categoryFilter = String(params.category || '').trim().toLowerCase();

    var rows = sheet.getRange(2, 1, lastRow - 1, headerInfo.headers.length).getValues();
    var list = [];
    for (var i = 0; i < rows.length; i++) {
      var rec = rowToRecord_(rows[i], headerInfo.map);
      if (!rec.planogram_id && !rec.sap_code && !rec.cust_name) continue;
      if (!includeHistory && !statusFilter && rec.status !== 'Active') continue;
      if (statusFilter && rec.status.toLowerCase() !== statusFilter) continue;
      if (sapFilter && normalizeSap_(rec.sap_code) !== sapFilter) continue;
      if (categoryFilter && String(rec.category || '').trim().toLowerCase() !== categoryFilter) continue;
      list.push(rec);
    }

    return { ok: true, planograms: list, total: list.length };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  } finally {
    if (hasLock) lock.releaseLock();
  }
}

function doGet(e) {
  var params = (e && e.parameter) || {};
  var keyCheck = verifyApiKey_(params.api_key || '', false);
  if (!keyCheck.ok) {
    return jsonOut_({ ok: false, error: keyCheck.error });
  }
  return jsonOut_(listPlanograms_(params));
}

function doPost(e) {
  var body = {};
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
  } catch (parseErr) {
    return jsonOut_({ ok: false, error: 'Invalid JSON request body.' });
  }

  var action = String(body.action || 'planograms').trim();

  // Read action (legacy compatible with { action: 'planograms' })
  if (action === 'planograms' || action === 'list_planograms') {
    var readKeyCheck = verifyApiKey_(body.api_key || '', false);
    if (!readKeyCheck.ok) {
      return jsonOut_({ ok: false, error: readKeyCheck.error });
    }
    return jsonOut_(listPlanograms_(body));
  }

  // All mutating actions STRICTLY require PLANOGRAM_API_KEY
  var writeKeyCheck = verifyApiKey_(body.api_key || '', true);
  if (!writeKeyCheck.ok) {
    return jsonOut_({ ok: false, error: writeKeyCheck.error });
  }

  if (action === 'setup_schema') {
    return jsonOut_(setupPlanogramGovernanceSchema());
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(15000)) {
    return jsonOut_({ ok: false, error: 'Planogram sheet is busy. Please retry.' });
  }

  try {
    setupPlanogramGovernanceSchema();
    var sheet = getPlanogramSheet_();
    var headerInfo = readHeaderMap_(sheet);
    var map = headerInfo.map;

    if (action === 'create_planogram') {
      var p = body.planogram || {};
      var nowIso = new Date().toISOString();
      var sapCode = String(p.sap_code || '').trim();
      var custName = String(p.cust_name || '').trim();
      var category = String(p.category || '').trim();

      if (!sapCode || !custName || !category) {
        return jsonOut_({ ok: false, error: 'sap_code, cust_name, and category are required.' });
      }

      // Compute next immutable version number automatically for (sap_code, category)
      var lastRow = sheet.getLastRow();
      var maxVersion = 0;
      if (lastRow >= 2) {
        var existingRows = sheet.getRange(2, 1, lastRow - 1, headerInfo.headers.length).getValues();
        var sapCol = map['sap_code'];
        var catCol = map['category'];
        var verCol = map['version'];
        for (var i = 0; i < existingRows.length; i++) {
          if (
            normalizeSap_(existingRows[i][sapCol]) === normalizeSap_(sapCode) &&
            String(existingRows[i][catCol] || '').trim().toLowerCase() === category.toLowerCase()
          ) {
            var vNum = Number(String(existingRows[i][verCol] || '0').replace(/^v/i, '')) || 0;
            if (vNum > maxVersion) maxVersion = vNum;
          }
        }
      }

      var nextVersion = Math.max(Number(p.version) || 0, maxVersion + 1);
      var planogramId = String(p.planogram_id || '').trim() || (
        'PLG-' + sapCode + '-V' + nextVersion + '-' + Utilities.getUuid().replace(/-/g, '').slice(0, 6).toUpperCase()
      );
      var bays = Array.isArray(p.bays_json) ? p.bays_json : Array.isArray(p.bays) ? p.bays : [];
      var brandTotals = p.brand_totals_json && typeof p.brand_totals_json === 'object' ? p.brand_totals_json : {};
      var skuReqs = Array.isArray(p.sku_requirements_json) ? p.sku_requirements_json : Array.isArray(p.sku_requirements) ? p.sku_requirements : [];
      var actor = String(p.created_by || body.actor || '').trim();

      var record = {
        planogram_id: planogramId,
        sap_code: sapCode,
        cust_name: custName,
        category: category,
        version: nextVersion,
        status: 'Draft',
        target_sos: p.target_sos !== undefined && p.target_sos !== null && String(p.target_sos) !== '' ? Number(p.target_sos) : '',
        bays_json: bays,
        brand_totals_json: brandTotals,
        total_faces: Number(p.total_faces || 0) || 0,
        rows_found: Number(p.rows_found || 0) || 0,
        image_original_url: String(p.image_original_url || '').trim(),
        image_annotated_url: String(p.image_annotated_url || '').trim(),
        notes: String(p.notes || '').trim(),
        created_by: actor,
        created_at: nowIso,
        updated_by: actor,
        updated_at: nowIso,
        effective_from: String(p.effective_from || '').trim(),
        effective_to: String(p.effective_to || '').trim(),
        approved_by: '',
        approved_at: '',
        superseded_at: '',
        change_request_id: String(p.change_request_id || '').trim(),
        sku_requirements_json: skuReqs,
      };

      sheet.appendRow(recordToRow_(record, headerInfo.headers));
      return jsonOut_({ ok: true, planogram: record });
    }

    if (action === 'transition_status') {
      var targetId = String(body.planogram_id || '').trim();
      var nextStatus = normalizeStatus_(body.next_status || '');
      var actor2 = String(body.actor || '').trim();
      var effectiveFrom = String(body.effective_from || '').trim();
      var effectiveTo = String(body.effective_to || '').trim();
      var notesOverride = body.notes !== undefined ? String(body.notes || '').trim() : null;

      if (!targetId || !VALID_STATUSES[nextStatus]) {
        return jsonOut_({ ok: false, error: 'Valid planogram_id and next_status are required.' });
      }

      var lastRow2 = sheet.getLastRow();
      if (lastRow2 < 2) {
        return jsonOut_({ ok: false, error: 'Planogram not found.' });
      }

      var values = sheet.getRange(2, 1, lastRow2 - 1, headerInfo.headers.length).getValues();
      var idCol = map['planogram_id'] !== undefined ? map['planogram_id'] : map['id'];
      var statusCol = map['status'];
      var sapCol2 = map['sap_code'];
      var catCol2 = map['category'];

      var foundIdx = -1;
      for (var k = 0; k < values.length; k++) {
        if (String(values[k][idCol] || '').trim() === targetId) {
          foundIdx = k;
          break;
        }
      }

      if (foundIdx < 0) {
        return jsonOut_({ ok: false, error: 'Planogram not found: ' + targetId });
      }

      var currentStatus = normalizeStatus_(values[foundIdx][statusCol]);
      var allowed = ALLOWED_TRANSITIONS[currentStatus] || [];
      if (allowed.indexOf(nextStatus) === -1) {
        return jsonOut_({
          ok: false,
          error: 'Invalid lifecycle transition from ' + currentStatus + ' to ' + nextStatus + '.',
        });
      }

      if (nextStatus === 'Scheduled' && !effectiveFrom && !values[foundIdx][map['effective_from']]) {
        return jsonOut_({ ok: false, error: 'effective_from is required to schedule a planogram.' });
      }

      var nowIso2 = new Date().toISOString();
      var supersededIds = [];

      if (nextStatus === 'Active') {
        var targetSap2 = normalizeSap_(values[foundIdx][sapCol2]);
        var targetCat2 = String(values[foundIdx][catCol2] || '').trim().toLowerCase();
        for (var j = 0; j < values.length; j++) {
          if (j === foundIdx) continue;
          if (normalizeStatus_(values[j][statusCol]) !== 'Active') continue;
          if (normalizeSap_(values[j][sapCol2]) === targetSap2 && String(values[j][catCol2] || '').trim().toLowerCase() === targetCat2) {
            values[j][statusCol] = 'Superseded';
            if (map['superseded_at'] !== undefined) values[j][map['superseded_at']] = nowIso2;
            if (map['updated_at'] !== undefined) values[j][map['updated_at']] = nowIso2;
            if (map['updated_by'] !== undefined && actor2) values[j][map['updated_by']] = actor2;
            supersededIds.push(String(values[j][idCol] || '').trim());
          }
        }
      }

      values[foundIdx][statusCol] = nextStatus;
      if (map['updated_at'] !== undefined) values[foundIdx][map['updated_at']] = nowIso2;
      if (map['updated_by'] !== undefined && actor2) values[foundIdx][map['updated_by']] = actor2;
      if (effectiveFrom && map['effective_from'] !== undefined) values[foundIdx][map['effective_from']] = effectiveFrom;
      if (effectiveTo && map['effective_to'] !== undefined) values[foundIdx][map['effective_to']] = effectiveTo;
      if (nextStatus === 'Approved') {
        if (map['approved_by'] !== undefined) values[foundIdx][map['approved_by']] = actor2;
        if (map['approved_at'] !== undefined) values[foundIdx][map['approved_at']] = nowIso2;
      }
      if (nextStatus === 'Active' && map['effective_from'] !== undefined && !values[foundIdx][map['effective_from']]) {
        values[foundIdx][map['effective_from']] = nowIso2;
      }
      if (nextStatus === 'Superseded' && map['superseded_at'] !== undefined) {
        values[foundIdx][map['superseded_at']] = nowIso2;
      }
      if (notesOverride !== null && map['notes'] !== undefined) {
        values[foundIdx][map['notes']] = notesOverride;
      }

      sheet.getRange(2, 1, values.length, headerInfo.headers.length).setValues(values);
      return jsonOut_({ ok: true, planogram: rowToRecord_(values[foundIdx], map), supersededIds: supersededIds });
    }

    return jsonOut_({ ok: false, error: 'Unsupported action: ' + action });
  } catch (err2) {
    return jsonOut_({ ok: false, error: String(err2 && err2.message ? err2.message : err2) });
  } finally {
    lock.releaseLock();
  }
}
