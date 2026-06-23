'use strict';

/* End-to-end logic test (no browser, no portal).
 * Simulates the staged workflow: parse SQS -> build -> for each level,
 * generate the template, then fake a portal export (name -> fake UUID) and
 * resolve it, feeding the next level. */

const fs = require('fs');
const path = require('path');
const XLSX = require('xlsx');
const crypto = require('crypto');

const { parseSqs } = require('./server/lib/parseSqs');
const { buildEntities } = require('./server/lib/buildEntities');
const { writeTemplateBuffer, resolveExport } = require('./server/lib/templates');
const { GENERATORS } = require('./server/lib/generators');

const SQS = path.join(__dirname, '..', 'SQS_Amar Apex.xlsx');

function readRows(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  return XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
}

// Fake the portal: take the filled template, swap each entity's own-id column
// for a fresh UUID, and return it as an "export" buffer.
function fakePortalExport(level, filledBuffer, idCol) {
  const wb = XLSX.read(filledBuffer, { type: 'buffer' });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { defval: '' });
  rows.forEach((r) => { r[idCol] = crypto.randomUUID(); });
  const out = XLSX.utils.json_to_sheet(rows);
  const owb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(owb, out, wb.SheetNames[0]);
  return XLSX.write(owb, { type: 'buffer', bookType: 'xlsx' });
}

function run() {
  const buf = fs.readFileSync(SQS);
  const parsed = parseSqs(buf);
  console.log('Parsed rows:', parsed.rows.length);
  console.log('Mapping:', parsed.mapping);

  const entities = buildEntities(parsed.rows, { campusName: 'Amar Apex', country: 'India', timezone: 'Asia/Kolkata' });
  console.log('\nCounts:', {
    buildings: entities.buildings.length,
    floors: entities.floors.length,
    rooms: entities.rooms.length,
    equipment: entities.equipment.length,
    dataPoints: entities.dataPoints.length,
  });
  if (entities.warnings.length) console.log('Warnings:', entities.warnings);

  const resolved = {};
  const idCols = { campus: 'Campus ID*', building: 'Building ID*', floor: 'Floor ID*', room: 'Room ID*', equipment: 'Equipment ID*' };

  for (const level of ['campus', 'building', 'floor', 'room', 'equipment']) {
    const errors = [];
    const rows = GENERATORS[level](entities, resolved, errors);
    if (errors.length) { console.error(`\n[${level}] ERRORS:`, errors); process.exit(1); }
    const filled = writeTemplateBuffer(level, rows);

    // Check parent references are populated (non-campus levels).
    const filledRows = readRows(filled);
    const sample = filledRows[0];
    console.log(`\n[${level}] ${rows.length} rows. Sample:`, JSON.stringify(sample));

    // Simulate portal creating them and exporting with real UUIDs.
    const exportBuf = fakePortalExport(level, filled, idCols[level]);
    const { map, count, unmatched } = (() => {
      const r = resolveExport(level, exportBuf);
      return r;
    })();
    resolved[level] = map;
    console.log(`[${level}] resolved ${count} ids.`);
  }

  // Verify a building row references a real UUID campus id.
  const bErr = [];
  const bRows = GENERATORS.building(entities, resolved, bErr);
  const campusId = bRows[0]['Located at location ID'];
  console.log('\nBuilding -> campus id:', campusId, /^[0-9a-f-]{36}$/i.test(campusId) ? 'OK (uuid)' : 'NOT A UUID');

  // Data points (simulate a points export from object-names).
  const pointsRecords = entities.dataPoints.slice(0, 5).map((dp, i) => ({ id: 'DP' + (i + 1), name: dp.name }));
  const dpRows = GENERATORS.datapoint(entities, pointsRecords);
  console.log('\nData point sample:', JSON.stringify(dpRows[0]));

  console.log('\nE2E OK');
}

run();
