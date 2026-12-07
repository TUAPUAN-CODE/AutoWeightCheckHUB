'use strict';

/**
 * audit-log.js — บันทึกการใช้งานแบบ JSON 1 บรรทัดต่อ 1 เหตุการณ์ (NF1.09 / NF4.01 / NF12.01 / NF12.02)
 *
 *   ไฟล์:  <AUDIT_LOG_DIR>/audit-YYYY-MM-DD.jsonl   (หมุนไฟล์รายวัน ลบไฟล์เก่ากว่า AUDIT_RETENTION_DAYS)
 *   บรรทัดละ:  {"ts","user","level","method","fn","path","status","ms","ip"}
 *
 * - ส่งเข้า SIEM ได้ด้วย agent อ่านไฟล์ (Splunk UF / Winlogbeat / NXLog / Elastic Filebeat) — รูปแบบ JSON ตายตัว ไม่ต้อง parse ข้อความ
 * - ไม่เก็บ body / query string / รหัสผ่าน / token (query อาจมีรหัสสินค้า-ช่วงเวลา จึงตัดทิ้งทั้งก้อน)
 * - ไม่บันทึกคำขอ polling ถี่ (น้ำหนักสด / สถานะเครื่อง) เพราะไม่ใช่การกระทำของผู้ใช้ — ไฟล์จะโตเป็น GB ต่อวัน
 * - เขียนไม่สำเร็จ (ดิสก์เต็ม ฯลฯ) ไม่ทำให้คำขอของผู้ใช้ล้ม — log ข้อความเตือนครั้งเดียวต่อชั่วโมง
 *
 * ปิดการเขียนไฟล์: AUDIT_LOG_DIR= (ว่าง)   ค่าเริ่มต้น: <โฟลเดอร์โปรเจกต์>/logs/audit
 */

const fs = require('fs');
const path = require('path');
const logger = require('./logger');

const DIR = process.env.AUDIT_LOG_DIR === undefined ? path.join(__dirname, '..', '..', 'logs', 'audit') : process.env.AUDIT_LOG_DIR;
const RETENTION_DAYS = Math.max(30, Number(process.env.AUDIT_RETENTION_DAYS || 400)); // ≥ 6 เดือนที่ NF12.02 ต้องการ + เผื่อ
const FILE_RE = /^audit-(\d{4}-\d{2}-\d{2})\.jsonl$/;

// คำขอ polling ที่ไม่บันทึก (หน้า Monitor / Dashboard ยิงทุก 1–5 วินาที)
const SKIP = [
  /^\/(api\/)?health(\/|$)/,
  /^\/(api\/)?status$/,
  /^\/(api\/)?scales$/,
  /^\/(api\/)?recent$/,
  /^\/(api\/)?weights(\/(history|range|scope-stats))?$/,
  /^\/(api\/)?cw\/\d+\/(live|pieces)$/,
];

/** ชื่อ "ฟังก์ชัน" ที่อ่านรู้เรื่อง ใช้ทำรายงานการใช้งาน (NF12.02) — เรียงจากเฉพาะเจาะจงไปทั่วไป */
const FUNCTIONS = [
  ['POST', /^\/sessions\/start$/, 'เริ่มเอกสาร'],
  ['POST', /^\/sessions\/stop$/, 'หยุดเอกสาร'],
  ['PUT', /^\/sessions\/:id$/, 'แก้ไขเอกสาร (เวลา/ผู้ตรวจ/หมายเหตุ)'],
  ['GET', /^\/sessions\/:id\/weights$/, 'ดูค่าน้ำหนักของเอกสาร / PDF'],
  ['GET', /^\/sessions\/:id$/, 'ดูรายละเอียดเอกสาร'],
  ['GET', /^\/sessions$/, 'ดูประวัติเอกสาร'],
  ['POST', /^\/scales$/, 'เพิ่มเครื่องชั่ง'],
  ['PUT', /^\/scales\/:id$/, 'แก้ไขเครื่องชั่ง'],
  ['DELETE', /^\/scales\/:id$/, 'ลบเครื่องชั่ง'],
  ['PUT', /^\/specs\/product$/, 'ปรับค่าควบคุมสินค้า'],
  ['DELETE', /^\/specs\/product$/, 'ล้างค่าควบคุมที่ปรับ'],
  ['POST', /^\/specs\/sync$/, 'ซิงก์ข้อมูลสินค้า'],
  ['PUT', /^\/settings$/, 'บันทึกการตั้งค่า'],
  ['POST', /^\/(start|stop)$/, 'เปิด/ปิดการอ่านค่าเครื่อง'],
  ['GET', /^\/weights\/.*$/, 'ดูข้อมูลน้ำหนัก / กราฟย้อนหลัง'],
  ['GET', /^\/analytics\//, 'วิเคราะห์ / กราฟย้อนหลัง'],
  ['GET', /^\/summary\//, 'สรุปผลรายไลน์'],
  ['GET', /^\/cw\//, 'ข้อมูล checkweigher'],
  ['GET', /^\/(codes|specs)\//, 'ดูรหัสสินค้า / ค่าควบคุม'],
  ['GET', /^\/settings$/, 'ดูการตั้งค่า'],
];

/** ตัดเลข id ออกจาก path เพื่อรวมสถิติได้ และไม่มีข้อมูลเฉพาะรายการหลุดลงไฟล์ */
function normalizePath(p) {
  return String(p || '').split('?')[0].replace(/\/\d+(?=\/|$)/g, '/:id').replace(/^\/api(?=\/)/, '');
}

function functionName(method, normPath) {
  for (const [m, re, name] of FUNCTIONS) if (m === method && re.test(normPath)) return name;
  return `${method} ${normPath}`;
}

let warnedAt = 0;
let lastPurgeDay = '';
const dayOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

function purgeOld(now = new Date()) {
  if (!DIR) return 0;
  let removed = 0;
  const cutoff = dayOf(new Date(now.getTime() - RETENTION_DAYS * 86400000));
  try {
    for (const f of fs.readdirSync(DIR)) {
      const m = FILE_RE.exec(f);
      if (m && m[1] < cutoff) { fs.unlinkSync(path.join(DIR, f)); removed += 1; }
    }
  } catch { /* โฟลเดอร์ยังไม่มี */ }
  return removed;
}

function write(entry, now = new Date()) {
  if (!DIR) return;
  const today = dayOf(now);
  try {
    fs.mkdirSync(DIR, { recursive: true });
    fs.appendFile(path.join(DIR, `audit-${today}.jsonl`), `${JSON.stringify(entry)}\n`, { mode: 0o600 }, (err) => {
      if (err && Date.now() - warnedAt > 3600000) { warnedAt = Date.now(); logger.warn(`audit-log: เขียนไฟล์ไม่ได้ (${err.message})`); }
    });
    if (lastPurgeDay !== today) { lastPurgeDay = today; purgeOld(now); }
  } catch (err) {
    if (Date.now() - warnedAt > 3600000) { warnedAt = Date.now(); logger.warn(`audit-log: ${err.message}`); }
  }
}

/** Express middleware — วางหลัง authenticate/authorize (ต้องมี req.user) */
function middleware(actor, levelNameOf) {
  return (req, res, next) => {
    const t0 = process.hrtime.bigint();
    res.on('finish', () => {
      const norm = normalizePath(req.originalUrl);
      if (req.method === 'GET' || req.method === 'HEAD') { if (SKIP.some((re) => re.test(norm))) return; }
      write({
        ts: new Date().toISOString(),
        user: actor(req) || 'anonymous',
        level: levelNameOf ? levelNameOf(req) : null,
        method: req.method,
        fn: functionName(req.method === 'HEAD' ? 'GET' : req.method, norm),
        path: norm,
        status: res.statusCode,
        ms: Math.round(Number(process.hrtime.bigint() - t0) / 1e6),
        ip: (req.user && req.user.ip) || null, // IP จริงของผู้ใช้ — frontend ใส่มาในข้อมูลที่เซ็นส่ง backend
      });
    });
    next();
  };
}

module.exports = { middleware, write, purgeOld, normalizePath, functionName, FILE_RE, DIR, RETENTION_DAYS };
