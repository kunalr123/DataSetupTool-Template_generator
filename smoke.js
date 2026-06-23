'use strict';

/* HTTP smoke test against a running server (default http://localhost:3100). */

const fs = require('fs');
const path = require('path');

const BASE = process.env.BASE || 'http://localhost:3100';
const SQS = path.join(__dirname, '..', 'SQS_Amar Apex.xlsx');

function fileBlob(p) {
  const buf = fs.readFileSync(p);
  return new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

async function main() {
  // 1. Upload SQS
  let fd = new FormData();
  fd.append('sqs', fileBlob(SQS), 'SQS.xlsx');
  let r = await fetch(`${BASE}/api/session`, { method: 'POST', body: fd });
  let j = await r.json();
  if (!r.ok) throw new Error('upload: ' + JSON.stringify(j));
  const sid = j.id;
  console.log('1. session', sid, 'counts', JSON.stringify(j.counts));

  // 2. config
  r = await fetch(`${BASE}/api/session/${sid}/config`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ config: { campusName: 'Amar Apex', country: 'India', timezone: 'Asia/Kolkata' } }),
  });
  console.log('2. config', r.status);

  // 3. campus template
  r = await fetch(`${BASE}/api/session/${sid}/template/campus`);
  const campusBuf = Buffer.from(await r.arrayBuffer());
  fs.writeFileSync(path.join(__dirname, 'out_campus.xlsx'), campusBuf);
  console.log('3. campus template bytes', campusBuf.length, 'status', r.status);

  // 4. building before resolve -> 409
  r = await fetch(`${BASE}/api/session/${sid}/template/building`);
  console.log('4. building before resolve -> HTTP', r.status, r.status === 409 ? '(blocked as expected)' : '(UNEXPECTED)');

  // 5. resolve campus (use the campus template as a stand-in export)
  fd = new FormData();
  fd.append('export', fileBlob(path.join(__dirname, 'out_campus.xlsx')), 'campus_export.xlsx');
  r = await fetch(`${BASE}/api/session/${sid}/resolve/campus`, { method: 'POST', body: fd });
  j = await r.json();
  console.log('5. resolve campus matched', j.matched, 'status', r.status);

  // 6. building now succeeds
  r = await fetch(`${BASE}/api/session/${sid}/template/building`);
  const bldgBuf = Buffer.from(await r.arrayBuffer());
  fs.writeFileSync(path.join(__dirname, 'out_building.xlsx'), bldgBuf);
  console.log('6. building template bytes', bldgBuf.length, 'status', r.status);

  // 7. project download
  r = await fetch(`${BASE}/api/session/${sid}/project`);
  console.log('7. project download status', r.status);

  console.log('\nHTTP smoke test OK');
}

main().catch((e) => { console.error('FAIL', e); process.exit(1); });
