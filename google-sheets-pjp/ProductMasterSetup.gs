/**
 * MARVIZ AI — MW-03 Product Master & Outlet Assortment Setup Script
 *
 * Target Spreadsheet: PJP Master Data Spreadsheet (ID: 1utP_XvGTmAmduJOujPZO31BWVnd9kRV1lez-8Wh5FTI)
 *
 * Instructions:
 * 1. Open the PJP Master Data Google Spreadsheet.
 * 2. Go to Extensions -> Apps Script.
 * 3. Paste this file into a new script file (e.g., ProductMasterSetup.gs) and save.
 * 4. Run `setupProductMasterTabs()` once from the Apps Script editor.
 *    - Existing tabs and rows are NEVER overwritten or deleted.
 *    - Missing headers are appended safely if a tab already exists.
 * 5. Populate official QFI SKUs in `Product_Master` and outlet-level listings in `Outlet_Assortment`
 *    using the CSV templates in `/templates/Product_Master_template.csv` and
 *    `/templates/Outlet_Assortment_template.csv`.
 */

var PRODUCT_MASTER_HEADERS = [
  "sku_code",
  "sap_item_code",
  "barcode",
  "product_name",
  "brand",
  "category",
  "sub_category",
  "pack_size",
  "packaging_config",
  "unit_weight_g",
  "focus_sku",
  "oos_tracking_enabled",
  "detection_granularity",
  "status",
  "packshot_url",
  "description",
  "effective_from",
  "updated_at"
];

var OUTLET_ASSORTMENT_HEADERS = [
  "assortment_id",
  "sap_code",
  "sku_code",
  "mandatory_flag",
  "focus_sku",
  "target_facings",
  "planogram_row",
  "listing_status",
  "effective_from",
  "effective_to",
  "notes",
  "updated_at"
];

function setupProductMasterTabs() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var pmResult = ensureMasterSheetWithHeaders(ss, "Product_Master", PRODUCT_MASTER_HEADERS, "#0B2542");
  var oaResult = ensureMasterSheetWithHeaders(ss, "Outlet_Assortment", OUTLET_ASSORTMENT_HEADERS, "#0D47A1");

  applyProductMasterValidations(ss.getSheetByName("Product_Master"));
  applyOutletAssortmentValidations(ss.getSheetByName("Outlet_Assortment"));

  Logger.log("MARVIZ MW-03 Setup Complete: " + JSON.stringify({
    Product_Master: pmResult,
    Outlet_Assortment: oaResult
  }));
}

function ensureMasterSheetWithHeaders(ss, tabName, expectedHeaders, headerBgHex) {
  var sheet = ss.getSheetByName(tabName);
  var created = false;
  if (!sheet) {
    sheet = ss.insertSheet(tabName);
    created = true;
  }

  var lastCol = sheet.getLastColumn();
  if (lastCol === 0 || sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, expectedHeaders.length).setValues([expectedHeaders]);
    var headerRange = sheet.getRange(1, 1, 1, expectedHeaders.length);
    headerRange.setFontWeight("bold");
    headerRange.setBackground(headerBgHex);
    headerRange.setFontColor("#FFFFFF");
    sheet.setFrozenRows(1);
    return { created: created, added_columns: expectedHeaders.length, gid: sheet.getSheetId() };
  }

  var existingHeaders = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function(h) {
    return String(h || "").trim().toLowerCase();
  });

  var added = 0;
  for (var i = 0; i < expectedHeaders.length; i++) {
    if (existingHeaders.indexOf(expectedHeaders[i].toLowerCase()) === -1) {
      var nextCol = sheet.getLastColumn() + 1;
      var cell = sheet.getRange(1, nextCol);
      cell.setValue(expectedHeaders[i]);
      cell.setFontWeight("bold");
      cell.setBackground(headerBgHex);
      cell.setFontColor("#FFFFFF");
      added++;
    }
  }
  sheet.setFrozenRows(1);
  return { created: created, added_columns: added, gid: sheet.getSheetId() };
}

function applyProductMasterValidations(sheet) {
  if (!sheet) return;
  var maxRows = Math.max(sheet.getMaxRows() - 1, 500);
  var categoryRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(["Edible Oil", "Flour", "Pasta"], true)
    .setAllowInvalid(false)
    .build();
  var boolRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(["TRUE", "FALSE"], true)
    .setAllowInvalid(true)
    .build();
  var granularityRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(["brand_level", "sku_level"], true)
    .setAllowInvalid(false)
    .build();
  var statusRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(["Active", "Inactive", "Delisted", "Seasonal"], true)
    .setAllowInvalid(false)
    .build();

  sheet.getRange(2, 6, maxRows, 1).setDataValidation(categoryRule);
  sheet.getRange(2, 11, maxRows, 2).setDataValidation(boolRule);
  sheet.getRange(2, 13, maxRows, 1).setDataValidation(granularityRule);
  sheet.getRange(2, 14, maxRows, 1).setDataValidation(statusRule);
}

function applyOutletAssortmentValidations(sheet) {
  if (!sheet) return;
  var maxRows = Math.max(sheet.getMaxRows() - 1, 1000);
  var boolRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(["TRUE", "FALSE"], true)
    .setAllowInvalid(true)
    .build();
  var statusRule = SpreadsheetApp.newDataValidation()
    .requireValueInList(["Listed", "Delisted", "Seasonal", "Pending"], true)
    .setAllowInvalid(false)
    .build();

  sheet.getRange(2, 4, maxRows, 2).setDataValidation(boolRule);
  sheet.getRange(2, 8, maxRows, 1).setDataValidation(statusRule);
}
