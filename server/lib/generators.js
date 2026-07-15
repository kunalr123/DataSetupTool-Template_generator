'use strict';

/**
 * Per-level row generators.
 *
 * Each generator returns an array of row objects keyed by TEMPLATE HEADER text.
 * `resolved` holds the name->realId maps harvested from portal exports of the
 * already-created parent levels, e.g. { campus: {...}, building: {...} }.
 *
 * The order of levels and their dependency on a parent:
 *   campus     -> (none)
 *   building   -> campus
 *   floor      -> building
 *   room       -> floor
 *   equipment  -> building | floor | room
 *   datapoint  -> (separate flow: keyed by existing Data point ID)
 */

const LEVELS = ['campus', 'building', 'floor', 'room', 'equipment', 'datapoint'];

const PARENT_OF = {
  campus: null,
  building: 'campus',
  floor: 'building',
  room: 'floor',
  equipment: null, // mixed (building/floor/room) — handled specially
  datapoint: null,
};

const DEFAULTS = {
  discipline: 'Energy',
  equipmentType: 'meter',
  dpStatus: 'Active',
  dpFunction: 'Sensor',
};

/** Lookup a parent id, collecting a clear error if missing. */
function lookup(map, name, level, errors) {
  if (!map) {
    errors.push(`No resolved ids available for the parent of "${name}" (level ${level}). Upload the parent export first.`);
    return '';
  }
  const id = map[name];
  if (!id) {
    errors.push(`Could not find parent "${name}" in the uploaded export for ${level}. Check the export contains this name.`);
    return '';
  }
  return id;
}

function generateCampus(entities) {
  return entities.campuses.map((c) => ({
    'Operation*': 'CREATE',
    'Campus ID*': c.tempId,
    'Name*': c.name,
    'Country*': c.country,
  }));
}

function generateBuilding(entities, resolved, errors) {
  const campusMap = resolved.campus;
  return entities.buildings.map((b) => ({
    'Operation*': 'CREATE',
    'Building ID*': b.tempId,
    'Name*': b.name,
    'Country*': b.country,
    'Time zone*': b.timezone,
    'Located at location type': 'Campus',
    'Located at location ID': lookup(campusMap, b.parentCampusName, 'building', errors),
  }));
}

function generateFloor(entities, resolved, errors) {
  const buildingMap = resolved.building;
  return entities.floors.map((f) => ({
    'Operation*': 'CREATE',
    'Floor ID*': f.tempId,
    'Name*': f.name,
    'Floor level*': f.level,
    'Located at building ID*': lookup(buildingMap, f.parentBuildingName, 'floor', errors),
  }));
}

function generateRoom(entities, resolved, errors) {
  const floorMap = resolved.floor;
  return entities.rooms.map((r) => ({
    'Operation*': 'CREATE',
    'Room ID*': r.tempId,
    'Name*': r.name,
    'Located at floor ID*': lookup(floorMap, r.parentFloorName, 'room', errors),
  }));
}

function generateEquipment(entities, resolved, errors) {
  return entities.equipment.map((e) => {
    let parentMap = null;
    if (e.parentType === 'Room') parentMap = resolved.room;
    else if (e.parentType === 'Floor') parentMap = resolved.floor;
    else parentMap = resolved.building;
    return {
      'Operation*': 'CREATE',
      'Equipment ID*': e.tempId,
      'Name*': e.name,
      'Discipline*': DEFAULTS.discipline,
      'Type*': DEFAULTS.equipmentType,
      'Located at location type': e.parentType,
      'Located at location ID': lookup(parentMap, e.parentName, 'equipment', errors),
    };
  });
}

/**
 * Data points are MODIFY operations keyed by an existing Data point ID.
 * The user uploads a "points export" (Data point ID + Current Name). We match
 * the SQS object-name to the desired name and emit a MODIFY row per match.
 * `pointsIndex` maps Data point ID -> { id, name } (parsed from the export).
 */
function generateDataPoint(entities, pointsRecords) {
  // pointsRecords: array of { id, name } from the uploaded points export.
  // Strategy: emit one MODIFY row per point in the export, applying SQS metadata
  // (description/unit) when an object-name matches by exact or normalized name.
  const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');
  const byName = new Map();
  for (const dp of entities.dataPoints) byName.set(norm(dp.name), dp);

  return (pointsRecords || []).map((p) => {
    const match = byName.get(norm(p.name));
    return {
      'Operation*': 'MODIFY',
      'Data point ID*': p.id,
      'Current name*': match ? match.name : p.name,
      'Current description': match ? match.description : '',
      'Current unit': match ? match.unit : '',
      'Status*': DEFAULTS.dpStatus,
    };
  });
}

const GENERATORS = {
  campus: generateCampus,
  building: generateBuilding,
  floor: generateFloor,
  room: generateRoom,
  equipment: generateEquipment,
  datapoint: generateDataPoint,
};

module.exports = { LEVELS, PARENT_OF, GENERATORS, DEFAULTS };
