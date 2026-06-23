# SQS Template Filler

A web tool that turns a single **SQS** spreadsheet into the platform's
Campus / Building / Floor / Room / Equipment / Data point templates — filling
each level with the **real parent IDs** that the platform assigns.

## Why it works level by level

The platform generates its own ID when an entity is created, and a child's
`Located at …` column must contain the parent's **real** ID. That ID does not
exist until the parent has been created. So the tool follows the only workflow
that is possible without an API:

```
Upload SQS  ──►  Campus template ──► upload to portal ──► export created campus
                                                              │ (name + real ID)
                                                              ▼
              Building template (real campus ID) ──► upload ──► export building
                                                              │
                                                              ▼
                 Floor ──► Room ──► Equipment ──► Data points
```

At every level the tool reads the portal's **export** (entity `Name` + real
`ID`), builds a `name → realID` map, and injects those IDs as the parent
reference for the next level. Entity names are kept unique within each level so
the mapping is never ambiguous (duplicates are auto-renamed and reported).

## Run locally

```powershell
cd webapp
npm install
npm start
# open http://localhost:3000
```

## How a user uses it

1. **Upload SQS** – columns are auto-detected (header text may vary).
2. **Confirm details** – campus name, country, time zone; review the column map.
3. **For each level**:
   - Download the filled template.
   - Upload it to the portal; let the portal create the entities.
   - Export the created entities (with their real IDs) and upload that export
     back here.
   - The next level unlocks, pre-filled with the real parent IDs.
4. **Data points** – upload a points export (Data point ID + Current Name); the
   tool emits `MODIFY` rows applying the SQS names/units.
5. **Save project** – download a project file to resume later (no account).

## Project layout

```
webapp/
├── server/
│   ├── index.js              Express API + static hosting
│   └── lib/
│       ├── parseSqs.js       SQS parsing + column auto-detection
│       ├── buildEntities.js  hierarchy/equipment/datapoint derivation
│       ├── templates.js      read template headers, write xlsx, parse exports
│       ├── generators.js     per-level row builders
│       └── session.js        session store + project-file persistence
├── public/                   stepper web UI (index.html, app.js, style.css)
├── templates/                the 6 blank templates the output must match
├── test_e2e.js               offline full-chain test (simulated portal)
├── smoke.js                  HTTP smoke test (needs a running server)
├── Dockerfile / render.yaml  deployment
```

## API (for reference)

| Method | Route | Purpose |
| --- | --- | --- |
| POST | `/api/session` (file `sqs`) | parse SQS, build hierarchy |
| POST | `/api/session/:id/config` | set campus/country/timezone |
| GET | `/api/session/:id` | session summary |
| GET | `/api/session/:id/template/:level` | download filled template |
| POST | `/api/session/:id/resolve/:level` (file `export`) | learn real parent IDs |
| POST | `/api/session/:id/points` (file `points`) | load points export |
| GET | `/api/session/:id/project` | download project file |
| POST | `/api/project` | resume from a project file |

`level` ∈ `campus, building, floor, room, equipment, datapoint`.

## Deploy (public cloud)

**Render** (easiest): push this folder to a Git repo, then *New → Blueprint*
and pick `render.yaml`. Or *New → Web Service* with build `npm install`, start
`node server/index.js`.

**Docker** (any host):

```powershell
docker build -t sqs-filler .
docker run -p 3000:3000 sqs-filler
```

### Notes for production
- Sessions/projects are stored as JSON files under `data/`. On hosts with an
  ephemeral filesystem, rely on the **Download project file** feature, or attach
  a persistent disk (see the commented block in `render.yaml`).
- `xlsx` has a known upstream advisory; this tool only reads files the user
  uploads to their own session. Keep the upload size limit (20 MB) in place.
- Field defaults (Discipline = Energy, Equipment type = meter, Data point status
  = Active) live in `server/lib/generators.js` — adjust there if the portal
  expects different values.
