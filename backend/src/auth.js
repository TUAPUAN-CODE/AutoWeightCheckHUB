'use strict';

/**
 * auth.js — ตรวจว่าคำขอมาจาก frontend จริง + บังคับสิทธิ์ตาม role (ARB ACR-001 / ACR-004)
 *
 * ลำดับ:
 *   1) authenticate — ถ้าตั้ง INTERNAL_AUTH_SECRET (บังคับเมื่อ AUTH_MODE=entra) ทุกคำขอต้องมีลายเซ็นจาก frontend
 *      → req.user = { sub, name, upn, roles, level }
 *   2) authorize    — AUTH_MODE=entra: เทียบ method + path กับตาราง RULES ด้านล่าง ระดับไม่ถึง = 403
 *
 * ระดับสิทธิ์ (สูงกว่าทำได้ทุกอย่างของระดับที่ต่ำกว่า) — ชื่อ App role ใน Entra ID แมปที่ config.auth.roleMap
 *   viewer     ดูข้อมูลทุกหน้า (GET ทั้งหมด)
 *   operator   เริ่ม/หยุดเอกสาร, แก้เวลา/ผู้ตรวจ/หมายเหตุของเอกสารที่ยังเปิดอยู่, เปิด/ปิดการอ่านค่าเครื่อง
 *   supervisor แก้เอกสารที่ปิดแล้ว (หน้า ประวัติ), ปรับค่าควบคุมรายสินค้า
 *   admin      จัดการเครื่องชั่ง, ตั้งค่าระบบ, ซิงก์ข้อมูลสินค้า
 */

const config = require('./config');
const logger = require('./logger');
const internalAuth = require('../../shared/internal-auth');

const LEVELS = { viewer: 1, operator: 2, supervisor: 3, admin: 4 };

// [method, path (ไม่รวม /api นำหน้า), ระดับขั้นต่ำ] — ไม่ตรงข้อใด: GET/HEAD = viewer, อื่น ๆ = admin
const RULES = [
  ['POST', /^\/sessions\/(start|stop)$/, 'operator'],
  ['POST', /^\/(start|stop)$/, 'operator'],
  ['PUT', /^\/sessions\/\d+$/, 'operator'], // เอกสารที่ปิดแล้วต้อง supervisor — ตรวจซ้ำใน route (ต้องรู้สถานะเอกสารก่อน)
  ['PUT', /^\/specs\/product$/, 'supervisor'],
  ['DELETE', /^\/specs\/product$/, 'supervisor'],
];

const PUBLIC_PATHS = new Set(['/api/health', '/health']);

const enforced = () => config.auth.mode === 'entra' || config.auth.mode === 'local';

/** ตรวจค่าตั้งตอน start — AUTH_MODE=entra / local ต้องมี INTERNAL_AUTH_SECRET ที่ยาวพอ ไม่งั้นไม่ยอม start */
function checkConfig() {
  const problem = config.auth.internalSecret ? internalAuth.secretProblem(config.auth.internalSecret) : null;
  if (enforced()) {
    const missing = internalAuth.secretProblem(config.auth.internalSecret);
    if (missing) throw new Error(`AUTH_MODE=${config.auth.mode}: ${missing}`);
  } else {
    if (problem) throw new Error(problem);
    logger.warn('AUTH_MODE=off — ไม่มีการยืนยันตัวตน/สิทธิ์ ใช้ได้เฉพาะช่วงทดสอบ ห้ามใช้ใน production (ARB ACR-001)');
  }
}

function levelOf(roles) {
  let best = 0;
  for (const role of roles || []) {
    const level = LEVELS[config.auth.roleMap[role]] || 0;
    if (level > best) best = level;
  }
  return best;
}

function levelName(level) {
  return Object.keys(LEVELS).find((k) => LEVELS[k] === level) || null;
}

function requiredLevel(method, pathNoApi) {
  const m = method.toUpperCase();
  for (const [rm, re, lvl] of RULES) {
    if (rm === m && re.test(pathNoApi)) return LEVELS[lvl];
  }
  return m === 'GET' || m === 'HEAD' ? LEVELS.viewer : LEVELS.admin;
}

/** ผู้ใช้คนนี้มีสิทธิ์ระดับนี้ไหม — AUTH_MODE=off ถือว่ามีทุกระดับ (พฤติกรรมเดิม) */
function hasLevel(req, name) {
  if (!enforced()) return true;
  return Boolean(req.user) && req.user.level >= LEVELS[name];
}

function authenticate(req, res, next) {
  if (PUBLIC_PATHS.has(req.path)) return next();
  const secret = config.auth.internalSecret;
  if (!secret) {
    req.user = null; // AUTH_MODE=off และไม่ได้ตั้ง secret — พฤติกรรมเดิม (backend ผูกไว้ที่ 127.0.0.1)
    return next();
  }
  const result = internalAuth.verify(secret, req.method, req.originalUrl, req.headers);
  if (!result.ok) {
    logger.warn(`auth: ปฏิเสธ ${req.method} ${req.path} จาก ${req.socket.remoteAddress} (${result.reason})`);
    return res.status(401).json({ error: 'ต้องเข้าสู่ระบบผ่านหน้าเว็บ' });
  }
  const user = result.user;
  user.level = levelOf(user.roles);
  req.user = user;
  next();
}

function authorize(req, res, next) {
  if (!enforced() || PUBLIC_PATHS.has(req.path)) return next();
  const pathNoApi = req.path.replace(/^\/api(?=\/|$)/, '') || '/';
  const need = requiredLevel(req.method, pathNoApi);
  const have = req.user ? req.user.level : 0;
  if (have >= need) return next();
  logger.warn(`auth: ${req.user && (req.user.upn || req.user.sub)} ไม่มีสิทธิ์ ${req.method} ${req.path} (ต้องการ ${levelName(need)})`);
  return res.status(403).json({
    error: have === 0 ? 'บัญชีนี้ยังไม่ได้รับสิทธิ์ใช้งานระบบ' : 'ไม่มีสิทธิ์ทำรายการนี้',
    required: levelName(need),
  });
}

/** ชื่อผู้ใช้สำหรับบันทึกว่าใครแก้ (null = ไม่ทราบ) */
function actor(req) {
  return req.user && !req.user.anonymous ? req.user.upn || req.user.name || req.user.sub || null : null;
}

module.exports = { checkConfig, authenticate, authorize, hasLevel, actor, levelOf, levelName, LEVELS, RULES };
