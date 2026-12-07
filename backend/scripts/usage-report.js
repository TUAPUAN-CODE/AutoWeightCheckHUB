'use strict';

/**
 * usage-report.js — รายงานการใช้งานระบบจากไฟล์ audit (NF12.01 ปริมาณ/ความถี่ผู้ใช้ · NF12.02 ฟังก์ชันที่ใช้ × ผู้ใช้ ย้อนหลัง 6 เดือน)
 *
 *   node backend/scripts/usage-report.js [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--out <โฟลเดอร์>]
 *   ไม่ใส่ --from = ย้อนหลัง 183 วัน (6 เดือน)   ไม่ใส่ --out = พิมพ์สรุปบนจอ
 *
 * อ่าน AUDIT_LOG_DIR (audit-YYYY-MM-DD.jsonl จาก backend) และ local-audit.log ของโหมด AUTH_MODE=local (ถ้ามี — นับ login)
 * ผลลัพธ์ CSV (UTF-8 มี BOM เปิดใน Excel ได้): users.csv · functions.csv · user_function.csv · monthly_active_users.csv
 */

const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: process.env.AW_ENV_FILE || path.join(__dirname, '..', '..', '.env') });
const { DIR, FILE_RE } = require('../src/audit-log');

const arg = (n) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : null; };
const iso = (d) => d.toISOString().slice(0, 10);
const to = arg('to') || iso(new Date());
const from = arg('from') || iso(new Date(Date.now() - 183 * 86400000));
const outDir = arg('out');

function readJsonl(file, onRow) {
  let text = '';
  try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const line of text.split('\n')) { if (!line) continue; try { onRow(JSON.parse(line)); } catch { /* บรรทัดเสีย ข้าม */ } }
}

const users = new Map();      // user -> {requests, days:Set, first, last, logins, denied}
const funcs = new Map();      // fn -> {requests, users:Set}
const matrix = new Map();     // `${user}\t${fn}` -> count
const months = new Map();     // YYYY-MM -> Set(user)
let total = 0;

const bump = (m, k, init) => { if (!m.has(k)) m.set(k, init()); return m.get(k); };
function add(ts, user, fn, status) {
  const day = String(ts).slice(0, 10);
  if (day < from || day > to) return;
  total += 1;
  const u = bump(users, user, () => ({ requests: 0, days: new Set(), first: ts, last: ts, denied: 0 }));
  u.requests += 1; u.days.add(day); if (ts < u.first) u.first = ts; if (ts > u.last) u.last = ts; if (status === 401 || status === 403) u.denied += 1;
  const f = bump(funcs, fn, () => ({ requests: 0, users: new Set() })); f.requests += 1; f.users.add(user);
  matrix.set(`${user}\t${fn}`, (matrix.get(`${user}\t${fn}`) || 0) + 1);
  bump(months, day.slice(0, 7), () => new Set()).add(user);
}

if (DIR && fs.existsSync(DIR)) {
  for (const f of fs.readdirSync(DIR).sort()) {
    const m = FILE_RE.exec(f);
    if (m && m[1] >= from && m[1] <= to) readJsonl(path.join(DIR, f), (r) => add(r.ts, r.user || 'anonymous', r.fn || `${r.method} ${r.path}`, r.status));
  }
}
// เหตุการณ์ login ของโหมด local (frontend/data/local-audit.log)
const localAudit = path.join(process.env.LOCAL_AUTH_DIR || path.join(__dirname, '..', '..', 'frontend', 'data'), 'local-audit.log');
readJsonl(localAudit, (r) => { if (r.action === 'login') add(r.at, r.user || 'unknown', 'เข้าสู่ระบบ', 200); });

const csv = (rows) => '﻿' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n') + '\r\n';
const sortedUsers = [...users.entries()].sort((a, b) => b[1].requests - a[1].requests);
const sortedFuncs = [...funcs.entries()].sort((a, b) => b[1].requests - a[1].requests);

const tables = {
  'users.csv': [['user', 'requests', 'active_days', 'first_seen', 'last_seen', 'denied_401_403'], ...sortedUsers.map(([k, v]) => [k, v.requests, v.days.size, v.first, v.last, v.denied])],
  'functions.csv': [['function', 'requests', 'distinct_users'], ...sortedFuncs.map(([k, v]) => [k, v.requests, v.users.size])],
  'user_function.csv': [['user', 'function', 'requests'], ...[...matrix.entries()].map(([k, n]) => [...k.split('\t'), n]).sort((a, b) => a[0].localeCompare(b[0]) || b[2] - a[2])],
  'monthly_active_users.csv': [['month', 'active_users'], ...[...months.entries()].sort().map(([m, s]) => [m, s.size])],
};

console.log(`ช่วง ${from} ถึง ${to}: ${total} เหตุการณ์ · ผู้ใช้ ${users.size} คน · ฟังก์ชัน ${funcs.size} แบบ`);
if (outDir) {
  fs.mkdirSync(outDir, { recursive: true });
  for (const [name, rows] of Object.entries(tables)) fs.writeFileSync(path.join(outDir, name), csv(rows));
  console.log(`เขียนไฟล์แล้ว: ${Object.keys(tables).join(', ')} → ${outDir}`);
} else {
  for (const [name, rows] of Object.entries(tables)) { console.log(`\n# ${name}`); for (const r of rows.slice(0, 15)) console.log(r.join('\t')); }
}
if (total === 0) console.log(`(ไม่พบข้อมูล — ตรวจ AUDIT_LOG_DIR = ${DIR || '(ปิดอยู่)'} · ระบบต้องเปิดใช้งานด้วย AUTH_MODE แล้วมีผู้ใช้เข้ามา)`);
