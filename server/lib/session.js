'use strict';

/**
 * In-memory session store with disk persistence so progress survives restarts
 * and the multi-step (multi-day) workflow. Each session holds the parsed SQS,
 * the built entities, the chosen config, and the resolved parent-id maps.
 *
 * A session can also be exported as a portable "project file" (JSON) that the
 * user downloads and re-uploads to resume — useful on stateless hosting.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname, '..', '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const sessions = new Map();

const filePath = (id) => path.join(DATA_DIR, `${id}.json`);

function persist(session) {
  try {
    fs.writeFileSync(filePath(session.id), JSON.stringify(session));
  } catch (e) {
    // Non-fatal: persistence is best-effort.
    console.error('persist failed', e.message);
  }
}

function createSession(initial) {
  const id = crypto.randomBytes(9).toString('hex');
  const session = {
    id,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    config: { campusName: '', country: '', timezone: 'Asia/Kolkata' },
    mapping: null,
    rows: [],
    entities: null,
    resolved: {}, // level -> { name: realId }
    completed: {}, // level -> true once its export is resolved
    ...initial,
  };
  sessions.set(id, session);
  persist(session);
  return session;
}

function getSession(id) {
  if (sessions.has(id)) return sessions.get(id);
  // Lazy-load from disk.
  try {
    if (fs.existsSync(filePath(id))) {
      const s = JSON.parse(fs.readFileSync(filePath(id), 'utf8'));
      sessions.set(id, s);
      return s;
    }
  } catch (e) {
    console.error('load failed', e.message);
  }
  return null;
}

function updateSession(id, patch) {
  const s = getSession(id);
  if (!s) return null;
  Object.assign(s, patch, { updatedAt: new Date().toISOString() });
  persist(s);
  return s;
}

function importProject(projectJson) {
  const id = projectJson.id && !sessions.has(projectJson.id)
    ? projectJson.id
    : crypto.randomBytes(9).toString('hex');
  const session = { ...projectJson, id, updatedAt: new Date().toISOString() };
  sessions.set(id, session);
  persist(session);
  return session;
}

module.exports = { createSession, getSession, updateSession, importProject };
