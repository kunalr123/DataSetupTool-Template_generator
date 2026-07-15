'use strict';

/* Regression test for multi-campus / multi-building support + cross-session
 * temp-ID uniqueness. Uses synthetic rows (no external SQS file needed). */

const assert = require('assert');
const { buildEntities } = require('./server/lib/buildEntities');
const { GENERATORS } = require('./server/lib/generators');

function row(overrides) {
  return {
    Campus: '', Country: 'India', Building: '', Floor: '', Room: '',
    MainMeter: '', Sub1Meter: '', Sub2Meter: '', ObjectName: '',
    Description: '', ConsumptionGroup: '', Unit: '', Tags: '',
    ...overrides,
  };
}

// Two campuses, two buildings each, via the optional Campus column.
const rows = [
  row({ Campus: 'Campus A', Building: 'Bldg A1', Floor: 'F1', Room: 'R1', MainMeter: 'M1', ObjectName: 'OA1' }),
  row({ Campus: 'Campus A', Building: 'Bldg A2', Floor: 'F1', Room: 'R1', MainMeter: 'M2', ObjectName: 'OA2' }),
  row({ Campus: 'Campus B', Building: 'Bldg B1', Floor: 'F1', Room: 'R1', MainMeter: 'M3', ObjectName: 'OB1' }),
  row({ Campus: 'Campus B', Building: 'Bldg B2', Floor: 'F1', Room: 'R1', MainMeter: 'M4', ObjectName: 'OB2' }),
];

function testMultiCampusGrouping() {
  const entities = buildEntities(rows, { country: 'India', timezone: 'Asia/Kolkata' });
  assert.strictEqual(entities.campuses.length, 2, 'expected 2 campuses');
  assert.strictEqual(entities.buildings.length, 4, 'expected 4 buildings');

  const campusNames = entities.campuses.map((c) => c.name).sort();
  assert.deepStrictEqual(campusNames, ['Campus A', 'Campus B']);

  const a1 = entities.buildings.find((b) => b.name === 'Bldg A1');
  const b2 = entities.buildings.find((b) => b.name === 'Bldg B2');
  assert.strictEqual(a1.parentCampusName, 'Campus A');
  assert.strictEqual(b2.parentCampusName, 'Campus B');

  // Building generator must reference the correct campus id once resolved.
  const campusMap = Object.fromEntries(entities.campuses.map((c) => [c.name, 'uuid-' + c.name]));
  const errors = [];
  const buildingRows = GENERATORS.building(entities, { campus: campusMap }, errors);
  assert.strictEqual(errors.length, 0);
  const a1Row = buildingRows.find((r) => r['Name*'] === 'Bldg A1');
  const b2Row = buildingRows.find((r) => r['Name*'] === 'Bldg B2');
  assert.strictEqual(a1Row['Located at location ID'], 'uuid-Campus A');
  assert.strictEqual(b2Row['Located at location ID'], 'uuid-Campus B');

  console.log('OK: multi-campus grouping (2 campuses, 4 buildings, correct parent linkage)');
}

function testNoCampusColumnFallsBackToOne() {
  const single = rows.map((r) => ({ ...r, Campus: '' }));
  const entities = buildEntities(single, { campusName: 'Fallback Campus', country: 'India', timezone: 'Asia/Kolkata' });
  assert.strictEqual(entities.campuses.length, 1, 'expected single fallback campus');
  assert.strictEqual(entities.campuses[0].name, 'Fallback Campus');
  console.log('OK: no Campus column falls back to single campus');
}

function testCrossSessionIdsDontCollide() {
  const e1 = buildEntities(rows, { country: 'India', timezone: 'Asia/Kolkata', sessionId: 'session-one-111' });
  const e2 = buildEntities(rows, { country: 'India', timezone: 'Asia/Kolkata', sessionId: 'session-two-222' });

  const ids1 = new Set([...e1.campuses.map((c) => c.tempId), ...e1.buildings.map((b) => b.tempId)]);
  const ids2 = new Set([...e2.campuses.map((c) => c.tempId), ...e2.buildings.map((b) => b.tempId)]);

  for (const id of ids1) assert.ok(!ids2.has(id), `tempId collided across sessions: ${id}`);
  console.log('OK: temp IDs salted by session do not collide across sessions', [...ids1], [...ids2]);
}

testMultiCampusGrouping();
testNoCampusColumnFallsBackToOne();
testCrossSessionIdsDontCollide();
console.log('\nALL MULTI-CAMPUS TESTS PASSED');
