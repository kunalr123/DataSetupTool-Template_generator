'use strict';

const path = require('path');
const express = require('express');
const multer = require('multer');
const XLSX = require('xlsx');

const { parseSqs, autoMapColumns } = require('./lib/parseSqs');
const { buildEntities } = require('./lib/buildEntities');
const { writeTemplateBuffer, resolveExport, templateHeaders } = require('./lib/templates');
const { GENERATORS, LEVELS } = require('./lib/generators');
const { createSession, getSession, updateSession, importProject } = require('./lib/session');

const app = express();
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } });

app.use(express.json({ limit: '10mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

const norm = (s) => String(s == null ? '' : s).toLowerCase().replace(/[^a-z0-9]/g, '');

// Rebuild entities from stored rows + config.
function rebuild(session) {
  const entities = buildEntities(session.rows, { ...session.config, sessionId: session.id });
  session.entities = entities;
  return entities;
}

// Compact summary returned to the UI.
function summary(session) {
  const e = session.entities || {};
  return {
    id: session.id,
    config: session.config,
    mapping: session.mapping,
    counts: {
      campus: (e.campuses || []).length,
      building: (e.buildings || []).length,
      floor: (e.floors || []).length,
      room: (e.rooms || []).length,
      equipment: (e.equipment || []).length,
      datapoint: (e.dataPoints || []).length,
    },
    warnings: (e.warnings || []),
    completed: session.completed || {},
    resolvedCounts: Object.fromEntries(
      Object.entries(session.resolved || {}).map(([k, v]) => [k, Object.keys(v).length])
    ),
    hasPoints: Array.isArray(session.pointsRecords) ? session.pointsRecords.length : 0,
  };
}

// ---- 1. Upload SQS, parse, build ----
app.post('/api/session', upload.single('sqs'), (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'No SQS file uploaded (field name "sqs").' });
    const parsed = parseSqs(req.file.buffer);
    if (parsed.rows.length === 0) {
      return res.status(400).json({ error: 'No data rows detected. Check the SQS layout/columns.' });
    }
    const config = {
      campusName: '',
      country: parsed.rows[0].Country || '',
      timezone: 'Asia/Kolkata',
    };
    const session = createSession({ rows: parsed.rows, mapping: parsed.mapping, config });
    rebuild(session);
    updateSession(session.id, { entities: session.entities });
    res.json({ ...summary(session), headers: parsed.headers });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---- 2. Update config / column mapping, rebuild ----
app.post('/api/session/:id/config', upload.single('sqs'), (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found.' });
  try {
    const body = req.body || {};
    // Optional re-mapping: if a mapping JSON is provided, re-parse the stored
    // SQS isn't possible (buffer not kept), so mapping changes apply to config only.
    if (body.config) {
      const cfg = typeof body.config === 'string' ? JSON.parse(body.config) : body.config;
      session.config = { ...session.config, ...cfg };
    }
    rebuild(session);
    updateSession(session.id, { config: session.config, entities: session.entities });
    res.json(summary(session));
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---- 3. Get session summary ----
app.get('/api/session/:id', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found.' });
  res.json(summary(session));
});

// ---- 4. Download a filled template for a level ----
function sendXlsx(res, buffer, filename) {
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(buffer);
}

app.get('/api/session/:id/template/:level', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found.' });
  const level = req.params.level;
  if (!LEVELS.includes(level)) return res.status(400).json({ error: 'Unknown level.' });
  if (!session.entities) return res.status(409).json({ error: 'Upload an SQS first.' });

  const errors = [];
  let rows;
  try {
    if (level === 'datapoint') {
      if (!session.pointsRecords || session.pointsRecords.length === 0) {
        return res.status(409).json({ error: 'Upload a points export first (Data point ID + Current Name).' });
      }
      rows = GENERATORS.datapoint(session.entities, session.pointsRecords);
    } else {
      rows = GENERATORS[level](session.entities, session.resolved || {}, errors);
    }
  } catch (e) {
    return res.status(500).json({ error: e.message });
  }

  if (errors.length) {
    return res.status(409).json({ error: 'Missing parent ids. Resolve the parent level export first.', details: errors });
  }

  const buffer = writeTemplateBuffer(level, rows);
  sendXlsx(res, buffer, `Filled_${level}.xlsx`);
});

// ---- 5. Upload a portal export to resolve a level's real ids ----
app.post('/api/session/:id/resolve/:level', upload.single('export'), (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found.' });
  const level = req.params.level;
  if (!['campus', 'building', 'floor', 'room', 'equipment'].includes(level)) {
    return res.status(400).json({ error: 'Cannot resolve this level.' });
  }
  if (!req.file) return res.status(400).json({ error: 'No export file uploaded (field name "export").' });

  try {
    const { map, count, idHeader, nameHeader } = resolveExport(level, req.file.buffer);
    if (count === 0) {
      return res.status(400).json({
        error: 'No name/id pairs found in the export. Check it contains a Name and an ID column.',
        detected: { idHeader, nameHeader },
      });
    }
    // Report which expected entities were/weren't matched.
    const expected = {
      campus: session.entities.campus ? [session.entities.campus.name] : [],
      building: (session.entities.buildings || []).map((x) => x.name),
      floor: (session.entities.floors || []).map((x) => x.name),
      room: (session.entities.rooms || []).map((x) => x.name),
      equipment: (session.entities.equipment || []).map((x) => x.name),
    }[level] || [];
    const unmatched = expected.filter((n) => !(n in map));

    session.resolved = session.resolved || {};
    session.resolved[level] = map;
    session.completed = session.completed || {};
    session.completed[level] = true;
    updateSession(session.id, { resolved: session.resolved, completed: session.completed });

    res.json({ level, matched: count, idHeader, nameHeader, unmatched, summary: summary(session) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---- 6. Upload a points export (for the data point level) ----
app.post('/api/session/:id/points', upload.single('points'), (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found.' });
  if (!req.file) return res.status(400).json({ error: 'No points file uploaded (field name "points").' });
  try {
    const wb = XLSX.read(req.file.buffer, { type: 'buffer' });
    const records = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
    if (records.length === 0) return res.status(400).json({ error: 'Points export is empty.' });
    const headers = Object.keys(records[0]);
    const idH = headers.find((h) => norm(h).includes('datapointid')) ||
                headers.find((h) => norm(h) === 'id' || norm(h).includes('pointid')) ||
                headers.find((h) => norm(h).includes('id'));
    const nameH = headers.find((h) => norm(h).includes('currentname')) ||
                  headers.find((h) => norm(h).includes('name'));
    if (!idH || !nameH) {
      return res.status(400).json({ error: 'Could not find Data point ID / Name columns.', headers });
    }
    const pointsRecords = records
      .map((r) => ({ id: String(r[idH]).trim(), name: String(r[nameH]).trim() }))
      .filter((p) => p.id);
    updateSession(session.id, { pointsRecords });
    res.json({ count: pointsRecords.length, idHeader: idH, nameHeader: nameH, summary: summary(session) });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// ---- 7. Project file: download / resume ----
app.get('/api/session/:id/project', (req, res) => {
  const session = getSession(req.params.id);
  if (!session) return res.status(404).json({ error: 'Session not found.' });
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="sqs-project-${session.id}.json"`);
  res.send(JSON.stringify(session, null, 2));
});

app.post('/api/project', (req, res) => {
  try {
    const session = importProject(req.body);
    if (session.rows && session.config) rebuild(session);
    updateSession(session.id, { entities: session.entities });
    res.json(summary(session));
  } catch (e) {
    res.status(400).json({ error: 'Invalid project file: ' + e.message });
  }
});

// ---- Template headers (debug/info) ----
app.get('/api/templates/:level/headers', (req, res) => {
  try {
    res.json({ level: req.params.level, headers: templateHeaders(req.params.level) });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`SQS template filler running on http://localhost:${PORT}`));

module.exports = app;
