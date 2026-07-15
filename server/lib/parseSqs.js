'use strict';

/**
 * SQS parsing + column auto-detection.
 *
 * SQS files share a layout but column header text may vary. We:
 *   1. Find the header row (the first row that contains recognisable columns).
 *   2. Auto-map the actual headers to our canonical field names.
 *   3. Read the data rows, forward-filling the hierarchy columns
 *      (Country / Building / Floor / Room) the way the SQS is authored.
 */

const XLSX = require('xlsx');

// Canonical fields the rest of the tool relies on, with header synonyms.
const FIELD_SYNONYMS = {
  Campus: ['campus', 'site', 'sitename', 'campusname'],
  Country: ['country'],
  Building: ['building', 'bldg', 'buildingname'],
  Floor: ['floor', 'level', 'floorname'],
  Room: ['room', 'roomname', 'space'],
  MainMeter: ['mainmetername', 'mainmeter', 'main'],
  Sub1Meter: ['sub1metername', 'sub1meter', 'sub1', 'submeter1'],
  Sub2Meter: ['sub2metername', 'sub2meter', 'sub2', 'submeter2'],
  ObjectName: ['objectname', 'object', 'datapoint', 'datapointname', 'pointname', 'point'],
  Description: ['description', 'desc'],
  ConsumptionGroup: ['consumptiongroup', 'consumption', 'group'],
  Unit: ['measuingunit', 'measuringunit', 'unit', 'uom'],
  Tags: ['tags', 'tag'],
};

// Hierarchy columns that should be forward-filled down the sheet.
// Campus is optional -- present only when the SQS distinguishes multiple campuses.
const FORWARD_FILL = ['Campus', 'Country', 'Building', 'Floor', 'Room'];

const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');

/**
 * Suggest a mapping { canonicalField: actualHeaderText | null } from a list of
 * actual header strings. Exact-ish synonym match first, then loose contains.
 */
function autoMapColumns(headers) {
  const normalizedHeaders = headers.map((h) => ({ raw: h, norm: norm(h) }));
  const mapping = {};
  const used = new Set();

  for (const [field, synonyms] of Object.entries(FIELD_SYNONYMS)) {
    let found = null;

    // 1) exact normalized match against synonyms
    for (const syn of synonyms) {
      const hit = normalizedHeaders.find((h) => !used.has(h.raw) && h.norm === syn);
      if (hit) { found = hit.raw; break; }
    }
    // 2) loose: header contains synonym or synonym contains header
    if (!found) {
      for (const syn of synonyms) {
        const hit = normalizedHeaders.find(
          (h) => !used.has(h.raw) && h.norm && (h.norm.includes(syn) || syn.includes(h.norm))
        );
        if (hit) { found = hit.raw; break; }
      }
    }

    mapping[field] = found;
    if (found) used.add(found);
  }
  return mapping;
}

/** Find the header row index by looking for Building + Floor (or several known cols). */
function findHeaderRow(rows) {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const cells = (rows[i] || []).map(norm);
    const hasBuilding = cells.includes('building');
    const hasFloor = cells.includes('floor');
    const hasCountry = cells.includes('country');
    if ((hasBuilding && hasFloor) || (hasBuilding && hasCountry)) return i;
  }
  return 0;
}

/**
 * Parse an SQS workbook buffer.
 * Returns { sheetName, headers, headerRowIndex, mapping, rows }
 * where `rows` are objects keyed by canonical field, hierarchy forward-filled.
 */
function parseSqs(buffer, overrideMapping) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const sheetName = wb.SheetNames[0];
  const ws = wb.Sheets[sheetName];
  const grid = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', blankrows: false });

  const headerRowIndex = findHeaderRow(grid);
  const headers = (grid[headerRowIndex] || []).map((h) => String(h).trim()).filter((h) => h !== '');
  const mapping = overrideMapping || autoMapColumns(headers);

  // Build a header -> column index lookup against the actual header row.
  const headerRow = grid[headerRowIndex] || [];
  const colIndex = {};
  headerRow.forEach((h, i) => { colIndex[String(h).trim()] = i; });

  const fieldCol = {};
  for (const [field, header] of Object.entries(mapping)) {
    fieldCol[field] = header != null && colIndex[header] !== undefined ? colIndex[header] : -1;
  }

  const ff = { Campus: '', Country: '', Building: '', Floor: '', Room: '' };
  const rows = [];
  for (let i = headerRowIndex + 1; i < grid.length; i++) {
    const r = grid[i];
    if (!r || r.length === 0) continue;
    const get = (field) => {
      const c = fieldCol[field];
      return c >= 0 && r[c] !== undefined ? String(r[c]).trim() : '';
    };

    for (const c of FORWARD_FILL) {
      const v = get(c);
      if (v !== '') ff[c] = v;
    }

    const obj = {
      Campus: ff.Campus,
      Country: ff.Country,
      Building: ff.Building,
      Floor: ff.Floor,
      Room: ff.Room,
      MainMeter: get('MainMeter'),
      Sub1Meter: get('Sub1Meter'),
      Sub2Meter: get('Sub2Meter'),
      ObjectName: get('ObjectName'),
      Description: get('Description'),
      ConsumptionGroup: get('ConsumptionGroup'),
      Unit: get('Unit'),
      Tags: get('Tags'),
    };

    // Skip rows that contain no useful payload.
    if (!obj.MainMeter && !obj.Sub1Meter && !obj.Sub2Meter && !obj.ObjectName) continue;
    rows.push(obj);
  }

  return { sheetName, headers, headerRowIndex, mapping, rows };
}

module.exports = { parseSqs, autoMapColumns, FIELD_SYNONYMS };
