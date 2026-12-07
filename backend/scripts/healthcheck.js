'use strict';

/**
 * healthcheck.js — ตรวจสุขภาพ Auto Weight สำหรับระบบ monitoring (Zabbix / Nagios / Task Scheduler / PRTG / Splunk) — NF4.02 / NF4.03
 *
 *   node backend/scripts/healthcheck.js [--json] [--backend http://127.0.0.1:8000] [--state <ไฟล์>]
 *
 * รหัสออก (ตามมาตรฐาน Nagios):  0 = OK · 1 = WARNING · 2 = CRITICAL · 3 = UNKNOWN (ติดต่อ backend ไม่ได้)
 * บรรทัดแรกของผลลัพธ์เป็นข้อความสั้นอ่านง่าย (ใช้เป็นเนื้อหาแจ้งเตือนได้เลย) · --json = รายละเอียดทั้งหมด
 *
 * เกณฑ์ (ปรับได้ใน .env — ดู docs/MONITORING.md):
 *   CRITICAL  backend ตอบไม่ได้ · ฐานข้อมูลต่อไม่ได้ · เครื่องชั่งที่เปิดใช้งานไม่มีข้อมูลเข้า > HC_SCALE_CRIT_MIN (30) นาที
 *   WARNING   เครื่องชั่งที่เปิดใช้งานไม่มีข้อมูลเข้า > HC_SCALE_WARN_MIN (5) นาที · total_insert_failed เพิ่มขึ้นจากรอบก่อน
 *             (เฉพาะเครื่องที่เปิดเอกสารอยู่ — เครื่องที่ว่างไม่มีข้อมูลเข้าเป็นเรื่องปกติจึงไม่นับ)
 * ใช้ตัวตนบริการ (read-only Viewer) เซ็นด้วย INTERNAL_AUTH_SECRET จาก .env — รันบนเครื่อง server เท่านั้น
 */

const fs = require('fs');
const path = require('path');
require('dotenv').config({ path: process.env.AW_ENV_FILE || path.join(__dirname, '..', '..', '.env') });
const internalAuth = require('../../shared/internal-auth');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const BACKEND = (arg('backend', process.env.BACKEND_URL || `http://127.0.0.1:${process.env.PORT || 8000}`)).replace(/\/$/, '');
const STATE = arg('state', path.join(__dirname, '..', '..', 'logs', 'healthcheck-state.json'));
const WARN_MIN = Number(process.env.HC_SCALE_WARN_MIN || 5);
const CRIT_MIN = Number(process.env.HC_SCALE_CRIT_MIN || 30);
const AS_JSON = process.argv.includes('--json');

async function get(p) {
  const headers = { accept: 'application/json' };
  const secret = process.env.INTERNAL_AUTH_SECRET;
  if (secret) Object.assign(headers, internalAuth.sign(secret, 'GET', p, { sub: 'monitor', name: 'healthcheck', upn: 'healthcheck', roles: ['AutoWeight.Viewer'] }));
  const res = await fetch(BACKEND + p, { headers, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${p}`);
  return res.json();
}

function evaluate(status, prevFailed, now = Date.now()) {
  const crit = []; const warn = []; const info = { scales: 0, enabled: 0, connected: 0 };
  if (status.db && status.db.enabled && !status.db.connected) crit.push(`DB ต่อไม่ได้${status.db.last_error ? ` (${status.db.last_error})` : ''}`);
  const failed = {};
  for (const s of status.scales || []) {
    info.scales += 1;
    if (!s.enabled) continue;
    info.enabled += 1;
    const label = s.line || s.name || `#${s.scale_id}`;
    if (s.connection_status === 'connected') info.connected += 1;
    failed[s.scale_id] = s.total_insert_failed || 0;
    if (s.active_session_id) { // เฉพาะเครื่องที่กำลังทำเอกสาร
      const idleMin = s.last_received_at ? (now - Date.parse(s.last_received_at)) / 60000 : Infinity;
      if (idleMin > CRIT_MIN) crit.push(`${label}: ไม่มีข้อมูลเข้า ${Number.isFinite(idleMin) ? Math.round(idleMin) + ' นาที' : '(ไม่เคยได้รับ)'}`);
      else if (idleMin > WARN_MIN) warn.push(`${label}: ไม่มีข้อมูลเข้า ${Math.round(idleMin)} นาที`);
      if ((prevFailed[s.scale_id] ?? failed[s.scale_id]) < failed[s.scale_id]) warn.push(`${label}: บันทึกลง DB ไม่สำเร็จเพิ่มขึ้น (${prevFailed[s.scale_id]} → ${failed[s.scale_id]})`);
    }
  }
  return { code: crit.length ? 2 : warn.length ? 1 : 0, crit, warn, info, failed };
}

async function main() {
  let health = null; let status = null;
  try { health = await get('/api/health'); status = await get('/api/status'); } catch (err) {
    const out = { code: 3, message: `UNKNOWN - ติดต่อ backend ไม่ได้ (${err.message})` };
    console.log(AS_JSON ? JSON.stringify(out) : out.message); process.exit(3);
  }
  let prev = {};
  try { prev = JSON.parse(fs.readFileSync(STATE, 'utf8')).failed || {}; } catch { /* รอบแรก */ }
  const r = evaluate(status, prev);
  try { fs.mkdirSync(path.dirname(STATE), { recursive: true }); fs.writeFileSync(STATE, JSON.stringify({ at: new Date().toISOString(), failed: r.failed })); } catch { /* ไม่มีผลต่อการตรวจ */ }
  const label = ['OK', 'WARNING', 'CRITICAL'][r.code];
  const msg = `${label} - เครื่องชั่ง ${r.info.connected}/${r.info.enabled} ต่อติด · DB ${status.db && status.db.connected ? 'ปกติ' : status.db && status.db.enabled ? 'ผิดปกติ' : 'ปิดอยู่'}${r.crit.length ? ' · ' + r.crit.join('; ') : ''}${r.warn.length ? ' · ' + r.warn.join('; ') : ''}`;
  console.log(AS_JSON ? JSON.stringify({ code: r.code, message: msg, health, ...r.info, critical: r.crit, warning: r.warn }) : msg);
  process.exit(r.code);
}

if (require.main === module) main();
module.exports = { evaluate };
