'use strict';

// รัน: cd backend && npm test   (node --test, ไม่ต้องติดตั้งอะไรเพิ่ม)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-test-'));
process.env.AUDIT_LOG_DIR = path.join(tmp, 'audit');
process.env.AUDIT_RETENTION_DAYS = '30';
const audit = require('../src/audit-log');

test('audit-log: normalizePath ตัด id + query + /api', () => {
  assert.equal(audit.normalizePath('/api/sessions/123/weights?limit=5&code=SECRET'), '/sessions/:id/weights');
  assert.equal(audit.normalizePath('/api/cw/16/live'), '/cw/:id/live');
  assert.equal(audit.normalizePath('/sessions?from=2026-01-01'), '/sessions');
});

test('audit-log: ชื่อฟังก์ชันอ่านรู้เรื่อง', () => {
  assert.equal(audit.functionName('POST', '/sessions/start'), 'เริ่มเอกสาร');
  assert.equal(audit.functionName('GET', '/sessions/:id/weights'), 'ดูค่าน้ำหนักของเอกสาร / PDF');
  assert.equal(audit.functionName('PATCH', '/unknown'), 'PATCH /unknown');
});

test('audit-log: เขียน JSONL รายวัน + ไม่มี query/body + ลบไฟล์เก่ากว่า retention', async () => {
  audit.write({ ts: '2026-12-01T01:02:03.000Z', user: 'QC', method: 'POST', fn: 'เริ่มเอกสาร', path: '/sessions/start', status: 200 });
  await new Promise((r) => setTimeout(r, 100));
  const files = fs.readdirSync(audit.DIR);
  assert.equal(files.length, 1);
  assert.match(files[0], /^audit-\d{4}-\d{2}-\d{2}\.jsonl$/);
  const line = JSON.parse(fs.readFileSync(path.join(audit.DIR, files[0]), 'utf8').trim());
  assert.equal(line.user, 'QC');
  // ไฟล์เก่า 60 วัน (เกิน 30) ต้องถูกลบ, ไฟล์ 5 วันต้องอยู่
  const d = (n) => { const x = new Date(Date.now() - n * 86400000); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; };
  fs.writeFileSync(path.join(audit.DIR, `audit-${d(60)}.jsonl`), '{}\n');
  fs.writeFileSync(path.join(audit.DIR, `audit-${d(5)}.jsonl`), '{}\n');
  assert.equal(audit.purgeOld(), 1);
  assert.ok(fs.existsSync(path.join(audit.DIR, `audit-${d(5)}.jsonl`)));
  assert.ok(!fs.existsSync(path.join(audit.DIR, `audit-${d(60)}.jsonl`)));
});

test('usage-report: รวมผู้ใช้/ฟังก์ชัน/เดือน จากไฟล์ audit', () => {
  const dir = path.join(tmp, 'audit2'); fs.mkdirSync(dir);
  const mk = (day, user, fn, status = 200) => JSON.stringify({ ts: `${day}T08:00:00.000Z`, user, fn, method: 'GET', path: '/x', status });
  fs.writeFileSync(path.join(dir, 'audit-2026-10-05.jsonl'), [mk('2026-10-05', 'QC', 'ดูประวัติเอกสาร'), mk('2026-10-05', 'QC', 'เริ่มเอกสาร'), mk('2026-10-05', 'admin', 'ดูประวัติเอกสาร', 403)].join('\n') + '\n');
  fs.writeFileSync(path.join(dir, 'audit-2026-11-02.jsonl'), mk('2026-11-02', 'QC', 'ดูประวัติเอกสาร') + '\n');
  const out = path.join(tmp, 'report');
  const res = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'usage-report.js'), '--from', '2026-10-01', '--to', '2026-11-30', '--out', out],
    { env: { ...process.env, AUDIT_LOG_DIR: dir, LOCAL_AUTH_DIR: path.join(tmp, 'none') }, encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /4 เหตุการณ์ · ผู้ใช้ 2 คน · ฟังก์ชัน 2 แบบ/);
  const users = fs.readFileSync(path.join(out, 'users.csv'), 'utf8');
  assert.match(users, /"QC","3","2"/);              // QC: 3 คำขอใน 2 วัน
  assert.match(users, /"admin","1","1".*"1"/s);     // admin: 1 คำขอ ถูกปฏิเสธ 1
  const monthly = fs.readFileSync(path.join(out, 'monthly_active_users.csv'), 'utf8');
  assert.match(monthly, /"2026-10","2"/); assert.match(monthly, /"2026-11","1"/);
});

test('healthcheck: เกณฑ์ OK / WARNING / CRITICAL', () => {
  const { evaluate } = require('../scripts/healthcheck');
  const now = Date.parse('2026-12-07T10:00:00Z');
  const ago = (min) => new Date(now - min * 60000).toISOString();
  const sc = (o) => ({ scale_id: 1, enabled: true, line: 'L1', connection_status: 'connected', active_session_id: 9, total_insert_failed: 0, last_received_at: ago(1), ...o });
  const db = { enabled: true, connected: true };
  assert.equal(evaluate({ db, scales: [sc({})] }, {}, now).code, 0);
  assert.equal(evaluate({ db, scales: [sc({ last_received_at: ago(10) })] }, {}, now).code, 1);        // เงียบ 10 นาที = WARNING
  assert.equal(evaluate({ db, scales: [sc({ last_received_at: ago(45) })] }, {}, now).code, 2);        // เงียบ 45 นาที = CRITICAL
  assert.equal(evaluate({ db, scales: [sc({ total_insert_failed: 5 })] }, { 1: 2 }, now).code, 1);      // insert ล้มเพิ่ม = WARNING
  assert.equal(evaluate({ db, scales: [sc({ active_session_id: null, last_received_at: ago(90) })] }, {}, now).code, 0); // ว่างไม่ใช่ปัญหา
  assert.equal(evaluate({ db, scales: [sc({ enabled: false, last_received_at: ago(90) })] }, {}, now).code, 0);          // ปิดใช้งานไม่นับ
  assert.equal(evaluate({ db: { enabled: true, connected: false, last_error: 'timeout' }, scales: [] }, {}, now).code, 2);
});

test('shift: ตั้งเวลาเริ่มกะผ่าน env ได้ และตรวจรูปแบบ', () => {
  const code = `const s=require('./src/shift');const d=(h,m)=>new Date(2026,11,7,h,m);
    console.log(JSON.stringify([s.classify(d(7,30)).shift, s.classify(d(6,30)).shift, s.classify(d(19,59)).shift, s.classify(d(20,0)).shift]))`;
  const run = (env) => spawnSync(process.execPath, ['-e', code], { cwd: path.join(__dirname, '..'), env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(run({}).stdout.trim(), '["DS","DS","NS","NS"]'.replace('"DS","DS","NS","NS"', '"DS","DS","NS","NS"')); // ค่าเริ่มต้น 06:00 / 17:30
  assert.equal(run({ SHIFT_DS_START: '07:00', SHIFT_NS_START: '20:00' }).stdout.trim(), '["DS","NS","DS","NS"]'); // โรงงานอื่น: 07:00–20:00
  assert.notEqual(run({ SHIFT_DS_START: 'abc' }).status, 0);
  assert.notEqual(run({ SHIFT_DS_START: '20:00', SHIFT_NS_START: '07:00' }).status, 0);
});

test('openapi.json ตรงกับ route จริง (ไม่มี route ตกหล่น)', () => {
  const res = spawnSync(process.execPath, [path.join(__dirname, '..', 'scripts', 'gen-openapi.js'), '--check'], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr || res.stdout);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
