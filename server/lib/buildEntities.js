'use strict';

/**
 * Derive the location hierarchy + equipment + data points from parsed SQS rows.
 *
 * The platform assigns the REAL id when an entity is created, so here we only:
 *   - enumerate the unique entities at each level,
 *   - give each a temporary own-id (the portal template requires a value),
 *   - record each entity's PARENT entity, so that once the parent's real id is
 *     known (from the portal export) we can fill the child's "Located at" column.
 *
 * Names must be unique within a level so a name->id map from the export is
 * unambiguous. We enforce that and report any auto-disambiguations. Children
 * always reference their parent by the parent's FINAL (possibly renamed) name.
 */

const floorLevel = (name) => {
  const n = String(name).trim();
  if (/park/i.test(n)) return -1;
  if (/ground|lobby|^g$/i.test(n)) return 0;
  const num = parseInt(n.replace(/[^0-9-]/g, ''), 10);
  return Number.isFinite(num) ? num : 0;
};

const pad = (n) => String(n).padStart(3, '0');

/**
 * Short, stable, base36 hash of a string. Used to salt temp IDs so two
 * sessions never collide even when the raw session ids share a prefix
 * (hashing the whole string, not just slicing the start, avoids that).
 */
function shortHash(str) {
  let h = 0;
  for (let i = 0; i < str.length; i++) {
    h = (Math.imul(31, h) + str.charCodeAt(i)) | 0;
  }
  return Math.abs(h).toString(36).toUpperCase().padStart(6, '0').slice(0, 6);
}

/** Ensure unique `name` within a list; append a suffix when needed. */
function dedupeNames(items, warnings, levelLabel) {
  const seen = new Set();
  for (const it of items) {
    const original = it.name;
    let name = original;
    if (seen.has(name)) {
      if (it.disambiguator) name = `${original} (${it.disambiguator})`;
      let k = 2;
      while (seen.has(name)) {
        name = it.disambiguator ? `${original} (${it.disambiguator}) ${k}` : `${original} (${k})`;
        k++;
      }
      warnings.push(`${levelLabel}: duplicate name "${original}" renamed to "${name}".`);
      it.name = name;
    }
    seen.add(name);
  }
  return items;
}

function buildEntities(rows, config) {
  const cfg = config || {};
  const warnings = [];

  // A session's generated temp IDs only need to be unique WITHIN that
  // session's own templates, but since customers commonly run this tool
  // across several SQS uploads against the SAME portal partition (e.g. one
  // building today, another next week), plain sequential IDs like "CAMP001"
  // would collide with entities already created by an earlier session and
  // the portal import fails with "ID already exists". Salting the IDs with
  // a short session-specific tag keeps them unique across sessions while
  // staying stable (and human-scannable) within a single session.
  const idSeed = cfg.sessionId ? shortHash(String(cfg.sessionId)) : '';

  const country = cfg.country || (rows[0] && rows[0].Country) || '';
  const timezone = cfg.timezone || 'Asia/Kolkata';

  // ---- Buildings (unique by name) ----
  const buildingNames = [...new Set(rows.map((r) => r.Building).filter(Boolean))];
  const defaultCampusName = cfg.campusName || buildingNames[0] || 'Campus';

  // A SQS may optionally carry a "Campus" column (forward-filled like
  // Building/Floor/Room) so a single upload can describe several campuses.
  // Without that column, everything falls back to one campus (as before),
  // using the config override / first building name.
  const buildingCampus = new Map(); // buildingName -> campus name
  for (const r of rows) {
    if (!r.Building || buildingCampus.has(r.Building)) continue;
    buildingCampus.set(r.Building, r.Campus || defaultCampusName);
  }

  const buildings = buildingNames.map((name, i) => ({
    tempId: 'BLDG' + idSeed + pad(i + 1),
    name,
    country,
    timezone,
    parentCampusName: buildingCampus.get(name) || defaultCampusName,
  }));

  // ---- Campuses (one per distinct name referenced by a building) ----
  const campusNames = [...new Set(buildingNames.map((name) => buildingCampus.get(name) || defaultCampusName))];
  if (campusNames.length === 0) campusNames.push(defaultCampusName);
  const campuses = campusNames.map((name, i) => ({
    tempId: 'CAMP' + idSeed + pad(i + 1),
    name,
    country,
  }));

  // ---- Floors (unique building+floor) ----
  const floors = [];
  const floorByKey = new Map(); // building||floor -> floor entity
  const floorKey = (b, f) => b + '||' + f;
  for (const r of rows) {
    if (!r.Building || !r.Floor) continue;
    const k = floorKey(r.Building, r.Floor);
    if (floorByKey.has(k)) continue;
    const ent = {
      tempId: 'FLOOR' + idSeed + pad(floors.length + 1),
      name: r.Floor,
      level: floorLevel(r.Floor),
      parentBuildingName: r.Building,
      disambiguator: buildingNames.length > 1 ? r.Building : null,
    };
    floors.push(ent);
    floorByKey.set(k, ent);
  }
  dedupeNames(floors, warnings, 'Floor');

  // ---- Rooms (unique building+floor+room) ----
  const rooms = [];
  const roomByKey = new Map(); // building||floor||room -> room entity
  const roomKey = (b, f, rm) => b + '||' + f + '||' + rm;
  for (const r of rows) {
    if (!r.Building || !r.Floor || !r.Room) continue;
    const k = roomKey(r.Building, r.Floor, r.Room);
    if (roomByKey.has(k)) continue;
    const floorEnt = floorByKey.get(floorKey(r.Building, r.Floor));
    const ent = {
      tempId: 'ROOM' + idSeed + pad(rooms.length + 1),
      name: r.Room,
      parentFloorName: floorEnt ? floorEnt.name : r.Floor, // FINAL floor name
      disambiguator: r.Floor,
    };
    rooms.push(ent);
    roomByKey.set(k, ent);
  }
  dedupeNames(rooms, warnings, 'Room');

  // ---- Equipment = unique meter names; located at most specific known level ----
  const equipment = [];
  const equipSeen = new Set();
  const addMeter = (name, r) => {
    if (!name || equipSeen.has(name)) return;
    equipSeen.add(name);
    let parentType = 'Building';
    let parentName = r.Building;
    if (r.Building && r.Floor && r.Room) {
      parentType = 'Room';
      const roomEnt = roomByKey.get(roomKey(r.Building, r.Floor, r.Room));
      parentName = roomEnt ? roomEnt.name : r.Room;
    } else if (r.Building && r.Floor) {
      parentType = 'Floor';
      const floorEnt = floorByKey.get(floorKey(r.Building, r.Floor));
      parentName = floorEnt ? floorEnt.name : r.Floor;
    }
    equipment.push({
      tempId: 'EQ' + idSeed + pad(equipment.length + 1),
      name,
      parentType, // Building | Floor | Room
      parentName, // FINAL parent name
      consumptionGroup: r.ConsumptionGroup,
      unit: r.Unit,
    });
  };
  for (const r of rows) {
    addMeter(r.MainMeter, r);
    addMeter(r.Sub1Meter, r);
    addMeter(r.Sub2Meter, r);
  }
  dedupeNames(equipment, warnings, 'Equipment');

  // ---- Data points (object-name rows) ----
  const dataPoints = [];
  const dpSeen = new Set();
  for (const r of rows) {
    const name = r.ObjectName;   // obejct name is a data point
    if (!name || dpSeen.has(name)) continue;
    dpSeen.add(name);
    dataPoints.push({
      name,
      description: r.Description,
      unit: r.Unit,
      consumptionGroup: r.ConsumptionGroup,
      tags: r.Tags,
    });
  }

  return { campuses, buildings, floors, rooms, equipment, dataPoints, warnings, country, timezone };
}

module.exports = { buildEntities, floorLevel };
