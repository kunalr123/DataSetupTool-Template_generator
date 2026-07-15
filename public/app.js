'use strict';

/* SQS Template Filler — front-end wizard logic. */

const state = {
  sessionId: null,
  summary: null,
};

const $ = (id) => document.getElementById(id);

// Levels in order, with the parent export they depend on.
const LEVELS = [
  { key: 'campus', label: 'Campus', parent: null, resolvable: true },
  { key: 'building', label: 'Building', parent: 'campus', resolvable: true },
  { key: 'floor', label: 'Floor', parent: 'building', resolvable: true },
  { key: 'room', label: 'Room', parent: 'floor', resolvable: true },
  { key: 'equipment', label: 'Equipment', parent: 'room', resolvable: true },
  { key: 'datapoint', label: 'Data points', parent: null, resolvable: false, points: true },
];

const FIELD_LABELS = {
  Campus: 'Campus', Country: 'Country', Building: 'Building', Floor: 'Floor', Room: 'Room',
  MainMeter: 'Main meter name', Sub1Meter: 'Sub1 meter name', Sub2Meter: 'Sub2 meter name',
  ObjectName: 'Object / data point name', Description: 'Description',
  ConsumptionGroup: 'Consumption group', Unit: 'Unit', Tags: 'Tags',
};

async function api(url, opts) {
  const res = await fetch(url, opts);
  const isJson = (res.headers.get('content-type') || '').includes('application/json');
  const body = isJson ? await res.json() : await res.blob();
  if (!res.ok) {
    const msg = isJson ? (body.error || JSON.stringify(body)) : 'Request failed';
    const err = new Error(msg);
    err.details = isJson ? body.details : null;
    throw err;
  }
  return body;
}

/* ---------- Step 1: upload SQS ---------- */
$('uploadBtn').addEventListener('click', async () => {
  const f = $('sqsFile').files[0];
  const msg = $('uploadMsg');
  if (!f) { msg.className = 'msg error'; msg.textContent = 'Pick an SQS file first.'; return; }
  msg.className = 'msg'; msg.innerHTML = '<span class="spinner"></span> Analyzing…';
  try {
    const fd = new FormData();
    fd.append('sqs', f);
    const data = await api('/api/session', { method: 'POST', body: fd });
    state.sessionId = data.id;
    state.summary = data;
    msg.className = 'msg ok'; msg.textContent = 'SQS analyzed.';
    renderConfig(data);
  } catch (e) {
    msg.className = 'msg error'; msg.textContent = e.message;
  }
});

/* Resume project */
$('projectFile').addEventListener('change', async (ev) => {
  const f = ev.target.files[0];
  if (!f) return;
  const msg = $('uploadMsg');
  msg.className = 'msg'; msg.innerHTML = '<span class="spinner"></span> Loading project…';
  try {
    const json = JSON.parse(await f.text());
    const data = await api('/api/project', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(json),
    });
    state.sessionId = data.id;
    state.summary = data;
    msg.className = 'msg ok'; msg.textContent = 'Project loaded.';
    renderConfig(data);
    renderWizard(data);
  } catch (e) {
    msg.className = 'msg error'; msg.textContent = e.message;
  }
});
document.querySelector('label[for="projectFile"]').addEventListener('click', () => $('projectFile').click());

/* ---------- Step 2: config + column map ---------- */
function renderConfig(data) {
  $('step-config').classList.remove('hidden');
  $('campusName').value = data.config.campusName || '';
  $('country').value = data.config.country || '';
  $('timezone').value = data.config.timezone || 'Asia/Kolkata';

  if (data.mapping) {
    const rows = Object.entries(data.mapping).map(([field, header]) => `
      <tr>
        <td>${FIELD_LABELS[field] || field}</td>
        <td class="${header ? '' : 'miss'}">${header || '— not found —'}</td>
      </tr>`).join('');
    $('columnMap').innerHTML = `
      <p class="muted">Detected columns from your SQS:</p>
      <table><thead><tr><th>Needed field</th><th>Your column</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  const w = data.warnings || [];
  $('warnings').innerHTML = w.length
    ? `<p class="muted">Notes:</p>` + w.map((x) => `<div class="w">${x}</div>`).join('')
    : '';
}

$('saveConfig').addEventListener('click', async () => {
  const cfg = {
    campusName: $('campusName').value.trim(),
    country: $('country').value.trim(),
    timezone: $('timezone').value.trim() || 'Asia/Kolkata',
  };
  try {
    const data = await api(`/api/session/${state.sessionId}/config`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config: cfg }),
    });
    state.summary = data;
    renderWizard(data);
  } catch (e) {
    alert(e.message);
  }
});

/* ---------- Step 3: wizard ---------- */
function levelStatus(level, summary) {
  if (level.points) {
    return summary.hasPoints ? 'ready' : 'todo';
  }
  // ready when its parent has been resolved (or no parent)
  const parentDone = !level.parent || (summary.completed && summary.completed[level.parent]);
  if (summary.completed && summary.completed[level.key]) return 'done';
  return parentDone ? 'ready' : 'todo';
}

function renderWizard(summary) {
  $('wizard').classList.remove('hidden');
  $('step-save').classList.remove('hidden');
  const host = $('levels');
  host.innerHTML = '';

  LEVELS.forEach((level) => {
    const status = levelStatus(level, summary);
    const count = summary.counts[level.key] || 0;
    const div = document.createElement('div');
    div.className = 'level' + (status === 'todo' ? ' locked' : '') + (status === 'done' ? ' done' : '');

    const badge = status === 'done' ? '<span class="badge done">Resolved</span>'
      : status === 'ready' ? '<span class="badge ready">Ready</span>'
      : '<span class="badge todo">Waiting for parent</span>';

    const parentHint = level.parent
      ? `Needs the <b>${LEVELS.find((l) => l.key === level.parent).label}</b> export resolved first.`
      : level.points ? 'Upload a points export (Data point ID + Current Name).'
      : 'No parent needed.';

    div.innerHTML = `
      <h3>${level.label} ${badge}</h3>
      <div class="count">${count} ${level.label.toLowerCase()} ${count === 1 ? 'entity' : 'entities'}</div>
      <div class="hint">${parentHint}</div>
      <div class="actions" data-level="${level.key}"></div>
      <div class="resolveMsg" id="rmsg-${level.key}"></div>
    `;
    host.appendChild(div);

    const actions = div.querySelector('.actions');

    // Points upload (datapoint level)
    if (level.points) {
      const pinput = document.createElement('input');
      pinput.type = 'file'; pinput.accept = '.xlsx,.xls'; pinput.style.display = 'none';
      const pbtn = document.createElement('button');
      pbtn.className = 'ghost'; pbtn.textContent = summary.hasPoints ? 'Re-upload points export' : 'Upload points export';
      pbtn.onclick = () => pinput.click();
      pinput.onchange = () => uploadPoints(level, pinput.files[0]);
      actions.appendChild(pbtn); actions.appendChild(pinput);
    }

    // Download template button (enabled when ready or done)
    const dl = document.createElement('button');
    dl.textContent = `Download ${level.label} template`;
    dl.disabled = status === 'todo';
    dl.onclick = () => downloadTemplate(level);
    actions.appendChild(dl);

    // Resolve export upload (for resolvable levels)
    if (level.resolvable) {
      const rinput = document.createElement('input');
      rinput.type = 'file'; rinput.accept = '.xlsx,.xls'; rinput.style.display = 'none';
      const rbtn = document.createElement('button');
      rbtn.className = 'ghost';
      rbtn.textContent = status === 'done' ? 'Re-upload export' : 'Upload created export';
      rbtn.disabled = status === 'todo';
      rbtn.onclick = () => rinput.click();
      rinput.onchange = () => resolveExport(level, rinput.files[0]);
      actions.appendChild(rbtn); actions.appendChild(rinput);
    }
  });
}

async function downloadTemplate(level) {
  const msg = $(`rmsg-${level.key}`);
  msg.className = 'resolveMsg'; msg.innerHTML = '<span class="spinner"></span> Building…';
  try {
    const blob = await api(`/api/session/${state.sessionId}/template/${level.key}`);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = `Filled_${level.label}.xlsx`; a.click();
    URL.revokeObjectURL(url);
    msg.className = 'resolveMsg'; msg.style.color = '#16a34a';
    msg.textContent = 'Downloaded. Upload it to the portal, then bring back the export.';
  } catch (e) {
    msg.className = 'resolveMsg'; msg.style.color = '#dc2626';
    msg.innerHTML = e.message + (e.details ? '<br>' + e.details.join('<br>') : '');
  }
}

async function resolveExport(level, file) {
  if (!file) return;
  const msg = $(`rmsg-${level.key}`);
  msg.className = 'resolveMsg'; msg.innerHTML = '<span class="spinner"></span> Reading export…';
  try {
    const fd = new FormData();
    fd.append('export', file);
    const data = await api(`/api/session/${state.sessionId}/resolve/${level.key}`, { method: 'POST', body: fd });
    state.summary = data.summary;
    let txt = `Matched ${data.matched} ids.`;
    if (data.unmatched && data.unmatched.length) {
      txt += ` ${data.unmatched.length} not found: ${data.unmatched.slice(0, 5).join(', ')}${data.unmatched.length > 5 ? '…' : ''}`;
    }
    renderWizard(state.summary);
    const m2 = $(`rmsg-${level.key}`);
    m2.style.color = data.unmatched && data.unmatched.length ? '#b45309' : '#16a34a';
    m2.textContent = txt;
  } catch (e) {
    msg.style.color = '#dc2626'; msg.textContent = e.message;
  }
}

async function uploadPoints(level, file) {
  if (!file) return;
  const msg = $(`rmsg-${level.key}`);
  msg.className = 'resolveMsg'; msg.innerHTML = '<span class="spinner"></span> Reading points…';
  try {
    const fd = new FormData();
    fd.append('points', file);
    const data = await api(`/api/session/${state.sessionId}/points`, { method: 'POST', body: fd });
    state.summary = data.summary;
    renderWizard(state.summary);
    const m2 = $(`rmsg-${level.key}`);
    m2.style.color = '#16a34a';
    m2.textContent = `Loaded ${data.count} points. You can download the data point template now.`;
  } catch (e) {
    msg.style.color = '#dc2626'; msg.textContent = e.message;
  }
}

/* ---------- Save project ---------- */
$('downloadProject').addEventListener('click', () => {
  if (!state.sessionId) return;
  window.location = `/api/session/${state.sessionId}/project`;
});
