'use strict';

/**
 * Template reading/writing and portal-export resolution.
 */

const path = require('path');
const XLSX = require('xlsx');

const TEMPLATE_DIR = path.join(__dirname, '..', '..', 'templates');

const TEMPLATE_FILE = {
  campus: 'campus.xlsx',
  building: 'building.xlsx',
  floor: 'floor.xlsx',
  room: 'room.xlsx',
  equipment: 'equipment.xlsx',
  datapoint: 'datapoint.xlsx',
};

// The column in each level's EXPORT that holds the entity's real id,
// plus the column holding the entity name. Used to build name -> realId.
const LEVEL_ID_COLUMN = {
  campus: 'Campus ID*',
  building: 'Building ID*',
  floor: 'Floor ID*',
  room: 'Room ID*',
  equipment: 'Equipment ID*',
  datapoint: 'Data point ID*',
};
const LEVEL_NAME_COLUMN = {
  campus: 'Name*',
  building: 'Name*',
  floor: 'Name*',
  room: 'Name*',
  equipment: 'Name*',
  datapoint: 'Current name*',
};

const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');

/** Read a template's header row (in order) and its sheet name. */
function readTemplate(level) {
  const file = TEMPLATE_FILE[level];
  if (!file) throw new Error('Unknown level: ' + level);
  const wb = XLSX.readFile(path.join(TEMPLATE_DIR, file));
  const sheetName = wb.SheetNames[0];
  const grid = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '' });
  const headers = (grid[0] || []).map((h) => String(h));
  return { sheetName, headers };
}

/** Get just the ordered headers for a level (for the UI / mapping). */
function templateHeaders(level) {
  return readTemplate(level).headers;
}

/**
 * Build an xlsx buffer for a level given row objects keyed by template header.
 * Unknown headers are left blank; header order + sheet name are preserved.
 */
function writeTemplateBuffer(level, rowObjects) {
  const { sheetName, headers } = readTemplate(level);
  const aoa = [headers, ...rowObjects.map((o) => headers.map((h) => (o[h] !== undefined && o[h] !== null ? o[h] : '')))];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, sheetName.substring(0, 31));
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

/** Find a header in an arbitrary export by fuzzy match to a wanted name. */
function findHeader(headers, wanted) {
  const want = norm(wanted);
  // exact normalized
  let hit = headers.find((h) => norm(h) === want);
  if (hit) return hit;
  // contains either way
  hit = headers.find((h) => norm(h).includes(want) || want.includes(norm(h)));
  return hit || null;
}

/**
 * Parse a portal export buffer for a given level and return:
 *   { map: { entityName: realId }, count, idHeader, nameHeader, rows }
 *
 * Robust to exports where the id/name columns are named slightly differently.
 */
function resolveExport(level, buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const records = XLSX.utils.sheet_to_json(ws, { defval: '' });
  if (records.length === 0) return { map: {}, count: 0, idHeader: null, nameHeader: null, rows: [] };

  const headers = Object.keys(records[0]);
  const idHeader = findHeader(headers, LEVEL_ID_COLUMN[level]) || findHeader(headers, 'ID');
  const nameHeader = findHeader(headers, LEVEL_NAME_COLUMN[level]) || findHeader(headers, 'Name');

  const map = {};
  let count = 0;
  for (const rec of records) {
    const name = nameHeader ? String(rec[nameHeader]).trim() : '';
    const id = idHeader ? String(rec[idHeader]).trim() : '';
    if (name && id) {
      map[name] = id;
      count++;
    }
  }
  return { map, count, idHeader, nameHeader, rows: records };
}

module.exports = {
  readTemplate,
  templateHeaders,
  writeTemplateBuffer,
  resolveExport,
  LEVEL_ID_COLUMN,
  LEVEL_NAME_COLUMN,
  TEMPLATE_FILE,
};
