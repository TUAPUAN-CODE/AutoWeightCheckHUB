'use strict';

/**
 * ระบบยืนยันตัวตน + สิทธิ์ของ API ทั้งหมด
 *
 *  ┌ ผู้ใช้กรอกชื่อ/รหัส → POST /api/auth/login
 *  │   ตรวจ rate limit (ต่อ IP) → ตรวจบัญชีล็อก → เทียบรหัส scrypt (เวลาเท่ากันแม้ไม่มีชื่อนี้)
 *  │   สำเร็จ: สุ่ม token 256 bit → เก็บ SHA-256 ของ token ใน AppSessions → ส่ง token ใน cookie
 *  │           aw_sid (HttpOnly = JavaScript อ่านไม่ได้, SameSite=Strict = เว็บอื่นส่งแทนไม่ได้, Secure เมื่อเป็น https)
 *  │   ผิด 5 ครั้ง: ล็อกบัญชี 15 นาที, ทุกครั้งบันทึกลง AuditLog
 *  └ ทุก request ถัดไป: authenticate → authorize (ตาราง RULES) → route เดิม → audit (เฉพาะการแก้ไข)
 *
 * ตั้งค่าใน .env (ดูรายละเอียดใน SECURITY_ARCHITECTURE.md)
 */

const crypto = require('crypto');
const express = require('express');
const store = require('./store');
const pw = require('./password');
const logger = require('../logger');

const env = (k, d) => (process.env[k] === undefined || process.env[k] === '' ? d : process.env[k]);
const num = (k, d) => { const v = Number(env(k, d)); return Number.isFinite(v) ? v : d; };

const CFG = {
  mode: String(env('AUTH_MODE', 'enforce')).toLowerCase(), // enforce | off (ฉุกเฉินเท่านั้น)
  cookie: 'aw_sid',
  idleMs: num('AUTH_IDLE_MIN', 720) * 60e3, // ไม่ใช้งานเกิน 12 ชม. (1 กะ) = ออกจากระบบ
  absoluteMs: num('AUTH_ABSOLUTE_HOURS', 24) * 3600e3, // login ค้างนานสุด 24 ชม. แม้ใช้งานตลอด
  maxFailed: num('AUTH_MAX_FAILED', 5),
  lockMs: num('AUTH_LOCK_MIN', 15) * 60e3,
  cookieSecure: String(env('COOKIE_SECURE', 'auto')).toLowerCase(), // auto | true | false
  trustedProxies: String(env('TRUST_PROXY_IPS', '127.0.0.1,::1,::ffff:127.0.0.1')).split(',').map((s) => s.trim()).filter(Boolean),
  trustedOrigins: String(env('TRUSTED_ORIGINS', '')).split(',').map((s) => s.trim().replace(/\/$/, '')).filter(Boolean),
  apiRateMax: num('API_RATE_PER_MIN', 1200),
  loginRateMax: num('LOGIN_RATE_PER_5MIN', 20),
};
const ROLES = { viewer: 1, qc: 2, admin: 3 };

// --------------------------------------------------------------- ข้อมูลผู้เรียก
/** เชื่อ X-Forwarded-* เฉพาะเมื่อมาจาก proxy ของเราเอง (frontend/server.js ในเครื่องเดียวกัน) — คนนอกปลอม header ไม่ได้ */
function clientInfo(req) {
  const peer = req.socket.remoteAddress || '';
  const viaProxy = CFG.trustedProxies.includes(peer);
  const xff = viaProxy ? String(req.headers['x-forwarded-for'] || '').split(',').map((s) => s.trim()).filter(Boolean) : [];
  return {
    ip: (xff.length ? xff[xff.length - 1] : peer).replace(/^::ffff:/, '').slice(0, 64),
    host: viaProxy && req.headers['x-forwarded-host'] ? String(req.headers['x-forwarded-host']) : String(req.headers.host || ''),
    https: viaProxy ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https' : Boolean(req.socket.encrypted),
    ua: String(req.headers['user-agent'] || '').slice(0, 300),
  };
}

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function readCookie(req, name) {
  const raw = String(req.headers.cookie || '');
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

function setSessionCookie(req, res, token, maxAgeMs) {
  const secure = CFG.cookieSecure === 'true' || (CFG.cookieSecure === 'auto' && clientInfo(req).https);
  const parts = [`${CFG.cookie}=${token}`, 'Path=/', 'HttpOnly', 'SameSite=Strict'];
  if (maxAgeMs > 0) parts.push(`Max-Age=${Math.floor(maxAgeMs / 1000)}`); else parts.push('Max-Age=0');
  if (secure) parts.push('Secure');
  res.append('Set-Cookie', parts.join('; '));
}

// --------------------------------------------------------------- rate limit (memory, ต่อ key)
const buckets = new Map();
function hit(key, max, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || b.reset <= now) { b = { n: 0, reset: now + windowMs }; buckets.set(key, b); }
  b.n += 1;
  return { ok: b.n <= max, retryAfter: Math.ceil((b.reset - now) / 1000) };
}
setInterval(() => { const now = Date.now(); for (const [k, b] of buckets) if (b.reset <= now) buckets.delete(k); }, 60e3).unref();

// --------------------------------------------------------------- audit
async function audit(req, action, extra = {}) {
  const c = clientInfo(req);
  const entry = {
    user_id: req.user ? req.user.id : extra.user_id ?? null,
    username: req.user ? req.user.username : extra.username ?? null,
    action, method: req.method, path: req.originalUrl.split('?')[0], status: extra.status ?? null, ip: c.ip, detail: extra.detail ?? null,
  };
  try { await store.audit(entry); } catch (err) { logger.warn(`audit write failed: ${err.message}`); }
  if (/fail|lock|denied|forbidden|csrf/.test(action)) logger.warn(`[security] ${action} user=${entry.username || '-'} ip=${entry.ip} ${entry.method} ${entry.path}${entry.detail ? ` (${entry.detail})` : ''}`);
}

// --------------------------------------------------------------- สิทธิ์ต่อ endpoint
// ตรวจจากบนลงล่าง ตัวแรกที่ตรง = ใช้ตัวนั้น · path ไม่มี /api นำหน้า (router ถูก mount ทั้งที่ /api และ / แบบเดิม)
const RULES = [
  { m: /^POST$/, p: /^\/auth\/login$/, role: null }, // สาธารณะ
  { m: /^POST$/, p: /^\/auth\/logout$/, role: null },
  { m: /^GET$/, p: /^\/health$/, role: null },
  { m: /.*/, p: /^\/auth\/(me|change-password)$/, role: 'viewer' }, // ทุกบัญชีดูข้อมูล/เปลี่ยนรหัสของตัวเองได้
  { m: /.*/, p: /^\/auth\/(users|audit)(\/|$)/, role: 'admin' }, // จัดการผู้ใช้ / ดูบันทึก
  { m: /^(POST|PUT|PATCH|DELETE)$/, p: /^\/scales(\/|$)/, role: 'admin' }, // เพิ่ม/แก้/ลบเครื่องชั่ง
  { m: /^(POST|PUT|PATCH|DELETE)$/, p: /.*/, role: 'qc' }, // แก้ไขข้อมูลอื่นทั้งหมด
  { m: /.*/, p: /.*/, role: 'viewer' }, // อ่านอย่างเดียว
];
const requiredRole = (method, p) => (RULES.find((r) => r.m.test(method) && r.p.test(p)) || { role: 'admin' }).role;

// --------------------------------------------------------------- API key (เครื่อง/ระบบอื่นที่ไม่ใช่คน)
// AUTH_API_KEYS=dochub-export:<คีย์ยาว ≥ 32 ตัว>:viewer,another:<key>:qc   ส่งมาใน header X-API-Key
const API_KEYS = String(env('AUTH_API_KEYS', '')).split(',').map((s) => s.trim()).filter(Boolean).map((s) => {
  const [name, key, role = 'viewer'] = s.split(':');
  return key && key.length >= 32 && ROLES[role] ? { name, hash: Buffer.from(sha256(key), 'hex'), role } : null;
}).filter(Boolean);
function apiKeyUser(req) {
  const k = req.headers['x-api-key'];
  if (!k || !API_KEYS.length) return null;
  const h = Buffer.from(sha256(String(k)), 'hex');
  const found = API_KEYS.find((a) => crypto.timingSafeEqual(a.hash, h));
  return found ? { id: null, username: `api:${found.name}`, role: found.role, apiKey: true } : null;
}

// --------------------------------------------------------------- middleware หลัก
async function loadSession(req) {
  const token = readCookie(req, CFG.cookie);
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const h = sha256(token);
  const s = await store.getSession(h);
  if (!s) return null;
  const now = new Date();
  if (s.expires_at < now || now - s.last_seen_at > CFG.idleMs) { await store.deleteSession(h); return null; }
  const u = await store.findUserById(s.user_id);
  if (!u || !u.active) { await store.deleteSession(h); return null; }
  if (now - s.last_seen_at > 60e3) store.touchSession(h, now).catch(() => {}); // อัปเดตทุก 1 นาทีพอ ไม่ให้ DB ทำงานทุก request
  return { user: u, tokenHash: h };
}

function publicUser(u) {
  return { id: u.id, username: u.username, display_name: u.display_name, role: u.role, must_change: Boolean(u.must_change) };
}

/** ตรวจ Origin ของคำขอที่แก้ไขข้อมูล — กัน CSRF (เว็บอื่นแอบยิง POST มาด้วย cookie ของผู้ใช้) */
function originOk(req) {
  const origin = req.headers.origin || (req.headers.referer ? (() => { try { return new URL(req.headers.referer).origin; } catch { return 'bad'; } })() : null);
  if (!origin) return true; // ไม่ใช่เบราว์เซอร์ (curl / ระบบอื่น) — เบราว์เซอร์สมัยใหม่ส่ง Origin กับ POST/PUT/DELETE เสมอ
  const o = origin.replace(/\/$/, '');
  const host = clientInfo(req).host;
  try { if (new URL(o).host === host) return true; } catch { return false; }
  return CFG.trustedOrigins.includes(o);
}

function guard() {
  return async (req, res, next) => {
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const c = clientInfo(req);

    // 1) จำกัดจำนวนคำขอต่อ IP (กันยิงถล่ม / ดูดข้อมูลรัว ๆ)
    const rl = hit(`api:${c.ip}`, CFG.apiRateMax, 60e3);
    if (!rl.ok) { res.set('Retry-After', String(rl.retryAfter)); return res.status(429).json({ error: 'เรียกถี่เกินไป กรุณารอสักครู่' }); }

    // 2) กัน CSRF สำหรับคำขอที่แก้ไขข้อมูล
    if (!['GET', 'OPTIONS'].includes(method) && !originOk(req)) {
      await audit(req, 'csrf_blocked', { status: 403, detail: `origin=${req.headers.origin || req.headers.referer}` });
      return res.status(403).json({ error: 'คำขอมาจากเว็บอื่น — ปฏิเสธ' });
    }

    const need = requiredRole(method, req.path);
    if (CFG.mode === 'off') { req.user = { id: null, username: 'auth-off', role: 'admin' }; return next(); }

    try {
      req.user = apiKeyUser(req);
      if (!req.user) {
        const s = await loadSession(req);
        if (s) { req.user = s.user; req.sessionHash = s.tokenHash; }
      }
    } catch (err) {
      logger.error(`auth lookup failed: ${err.message}`);
      return res.status(503).json({ error: 'ระบบตรวจสอบสิทธิ์ใช้งานไม่ได้ชั่วคราว' }); // ปิดไว้ก่อน (fail closed) ไม่ปล่อยผ่าน
    }

    if (need === null) return next();
    if (!req.user) return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบ', code: 'AUTH_REQUIRED' });
    // บัญชีที่ต้องเปลี่ยนรหัสก่อน: ใช้ได้แค่ดูข้อมูลตัวเอง / เปลี่ยนรหัส / ออกจากระบบ
    if (req.user.must_change && !/^\/auth\/(me|change-password|logout)$/.test(req.path)) {
      return res.status(403).json({ error: 'ต้องเปลี่ยนรหัสผ่านก่อนใช้งาน', code: 'PASSWORD_CHANGE_REQUIRED' });
    }
    if (ROLES[req.user.role] < ROLES[need]) {
      await audit(req, 'forbidden', { status: 403, detail: `need=${need} have=${req.user.role}` });
      return res.status(403).json({ error: 'บัญชีนี้ไม่มีสิทธิ์ทำรายการนี้', code: 'FORBIDDEN' });
    }

    // 3) บันทึกทุกการแก้ไขข้อมูล (ไม่เก็บ body — กันรหัสผ่านหลุดลง log)
    if (method !== 'GET' && !req.path.startsWith('/auth/')) {
      res.on('finish', () => { audit(req, method === 'DELETE' ? 'delete' : 'change', { status: res.statusCode }); });
    }
    next();
  };
}

/** ยืนยันรหัสผ่านซ้ำก่อนทำรายการอันตราย (ลบ) — header X-Confirm-Password */
function requirePasswordConfirm() {
  return async (req, res, next) => {
    if (CFG.mode === 'off' || (req.user && req.user.apiKey)) return next();
    const u = req.user && req.user.id ? await store.findUserById(req.user.id) : null;
    const given = req.headers['x-confirm-password'];
    if (!u || !given || !(await pw.verifyPassword(decodeURIComponent(String(given)), u.password_hash))) {
      await audit(req, 'confirm_failed', { status: 403 });
      return res.status(403).json({ error: 'ต้องยืนยันรหัสผ่านของคุณก่อนลบ', code: 'CONFIRM_REQUIRED' });
    }
    next();
  };
}

// --------------------------------------------------------------- routes /auth/*
const router = express.Router();
const USERNAME_RE = /^[A-Za-z0-9._-]{2,50}$/;

async function startSession(req, res, user) {
  const token = crypto.randomBytes(32).toString('base64url'); // 256 bit
  const now = new Date();
  const c = clientInfo(req);
  await store.createSession({ token_hash: sha256(token), user_id: user.id, created_at: now, last_seen_at: now, expires_at: new Date(now.getTime() + CFG.absoluteMs), ip: c.ip, user_agent: c.ua });
  setSessionCookie(req, res, token, CFG.absoluteMs);
}

router.post('/login', async (req, res) => {
  const c = clientInfo(req);
  const rl = hit(`login:${c.ip}`, CFG.loginRateMax, 5 * 60e3);
  if (!rl.ok) {
    res.set('Retry-After', String(rl.retryAfter));
    await audit(req, 'login_rate_limited', { status: 429 });
    return res.status(429).json({ error: `ลองเข้าสู่ระบบบ่อยเกินไป รออีก ${Math.ceil(rl.retryAfter / 60)} นาที` });
  }
  const username = String((req.body && req.body.username) || '').trim();
  const password = String((req.body && req.body.password) || '');
  if (!USERNAME_RE.test(username) || !password || password.length > 128) {
    return res.status(400).json({ error: 'กรุณากรอกชื่อผู้ใช้และรหัสผ่าน' });
  }
  const fail = () => res.status(401).json({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' }); // ข้อความเดียวกันทุกกรณี เดาไม่ได้ว่าชื่อไหนมีจริง
  try {
    const u = await store.findUserByName(username);
    if (!u || !u.active) { await pw.dummyVerify(password); await audit(req, 'login_failed', { username, status: 401, detail: u ? 'inactive' : 'unknown user' }); return fail(); }
    if (u.locked_until && u.locked_until > new Date()) {
      await pw.dummyVerify(password);
      await audit(req, 'login_locked', { user_id: u.id, username: u.username, status: 423 });
      const mins = Math.ceil((u.locked_until - new Date()) / 60e3);
      return res.status(423).json({ error: `บัญชีถูกล็อกชั่วคราวเพราะใส่รหัสผิดหลายครั้ง ลองใหม่ใน ${mins} นาที` });
    }
    if (!(await pw.verifyPassword(password, u.password_hash))) {
      const failed = u.failed_count + 1;
      const lock = failed >= CFG.maxFailed;
      await store.updateUser(u.id, { failed_count: lock ? 0 : failed, locked_until: lock ? new Date(Date.now() + CFG.lockMs) : undefined });
      await audit(req, lock ? 'account_locked' : 'login_failed', { user_id: u.id, username: u.username, status: 401, detail: `failed=${failed}` });
      return fail();
    }
    const upd = { failed_count: 0, locked_until: null, last_login_at: new Date() };
    if (pw.needsRehash(u.password_hash)) upd.password_hash = await pw.hashPassword(password);
    await store.updateUser(u.id, upd);
    // session fixation: ทิ้ง cookie เดิม (ถ้ามี) แล้วออก token ใหม่เสมอ
    const old = readCookie(req, CFG.cookie);
    if (old) await store.deleteSession(sha256(old)).catch(() => {});
    await startSession(req, res, u);
    req.user = u;
    await audit(req, 'login', { status: 200 });
    res.json({ user: publicUser(u) });
  } catch (err) {
    logger.error(`login error: ${err.message}`);
    res.status(503).json({ error: 'เข้าสู่ระบบไม่ได้ชั่วคราว (ฐานข้อมูล)' });
  }
});

router.post('/logout', async (req, res) => {
  const t = readCookie(req, CFG.cookie);
  if (t) await store.deleteSession(sha256(t)).catch(() => {});
  setSessionCookie(req, res, '', 0);
  if (req.user) await audit(req, 'logout', { status: 200 });
  res.json({ ok: true });
});

router.get('/me', (req, res) => res.json({ user: publicUser(req.user), mode: CFG.mode }));

router.post('/change-password', async (req, res) => {
  if (!req.user || !req.user.id) return res.status(400).json({ error: 'บัญชีนี้เปลี่ยนรหัสไม่ได้' });
  const { current, next: nextPw } = req.body || {};
  const u = await store.findUserById(req.user.id);
  if (!(await pw.verifyPassword(String(current || ''), u.password_hash))) {
    await audit(req, 'password_change_failed', { status: 403 });
    return res.status(403).json({ error: 'รหัสผ่านปัจจุบันไม่ถูกต้อง' });
  }
  const bad = pw.passwordPolicyError(nextPw, u.username);
  if (bad) return res.status(400).json({ error: bad });
  if (await pw.verifyPassword(String(nextPw), u.password_hash)) return res.status(400).json({ error: 'รหัสใหม่ต้องไม่ซ้ำรหัสเดิม' });
  await store.updateUser(u.id, { password_hash: await pw.hashPassword(nextPw), must_change: false, password_changed_at: new Date() });
  await store.deleteSessionsForUser(u.id, req.sessionHash); // อุปกรณ์อื่นที่ login ค้างไว้ ต้อง login ใหม่
  await audit(req, 'password_changed', { status: 200 });
  res.json({ ok: true });
});

// ----- admin: จัดการผู้ใช้
router.get('/users', async (_req, res) => {
  const users = await store.listUsers();
  res.json({ users: users.map((u) => ({ ...publicUser(u), active: u.active, locked: Boolean(u.locked_until && u.locked_until > new Date()), last_login_at: u.last_login_at, created_at: u.created_at })) });
});

router.post('/users', async (req, res) => {
  const { username, password, role = 'qc', display_name: displayName } = req.body || {};
  if (!USERNAME_RE.test(String(username || ''))) return res.status(400).json({ error: 'ชื่อผู้ใช้ใช้ได้เฉพาะ A-Z a-z 0-9 . _ - ยาว 2–50 ตัว' });
  if (!ROLES[role]) return res.status(400).json({ error: 'role ต้องเป็น viewer, qc หรือ admin' });
  const bad = pw.passwordPolicyError(password, username);
  if (bad) return res.status(400).json({ error: bad });
  try {
    const u = await store.createUser({ username, display_name: displayName ? String(displayName).slice(0, 100) : null, password_hash: await pw.hashPassword(password), role, must_change: true });
    await audit(req, 'user_created', { status: 201, detail: `${username} role=${role}` });
    res.status(201).json({ user: publicUser(u) });
  } catch (err) {
    if (err.number === 2601 || err.number === 2627) return res.status(409).json({ error: 'มีชื่อผู้ใช้นี้แล้ว' });
    throw err;
  }
});

router.put('/users/:id', async (req, res) => {
  const id = Number(req.params.id);
  const u = Number.isInteger(id) ? await store.findUserById(id) : null;
  if (!u) return res.status(404).json({ error: 'ไม่พบผู้ใช้' });
  const { role, active, display_name: displayName, password, unlock } = req.body || {};
  const f = {};
  if (role !== undefined) { if (!ROLES[role]) return res.status(400).json({ error: 'role ไม่ถูกต้อง' }); f.role = role; }
  if (active !== undefined) f.active = Boolean(active);
  if (displayName !== undefined) f.display_name = displayName ? String(displayName).slice(0, 100) : null;
  if (unlock) { f.failed_count = 0; f.locked_until = null; }
  if (password !== undefined) {
    const bad = pw.passwordPolicyError(password, u.username);
    if (bad) return res.status(400).json({ error: bad });
    f.password_hash = await pw.hashPassword(password); f.must_change = true; f.password_changed_at = new Date();
  }
  if (u.id === req.user.id && (f.role && f.role !== 'admin' || f.active === false)) return res.status(400).json({ error: 'ลดสิทธิ์หรือปิดบัญชีของตัวเองไม่ได้' });
  if ((f.role && f.role !== 'admin') || f.active === false) {
    const admins = (await store.listUsers()).filter((x) => x.role === 'admin' && x.active && x.id !== u.id);
    if (u.role === 'admin' && !admins.length) return res.status(400).json({ error: 'ต้องเหลือผู้ดูแล (admin) อย่างน้อย 1 บัญชี' });
  }
  const out = await store.updateUser(u.id, f);
  if (f.password_hash || f.active === false || f.role) await store.deleteSessionsForUser(u.id); // สิทธิ์เปลี่ยน = ต้อง login ใหม่
  await audit(req, 'user_updated', { status: 200, detail: `${u.username} ${Object.keys(f).filter((k) => k !== 'password_hash').join(',')}${f.password_hash ? ',password' : ''}` });
  res.json({ user: publicUser(out) });
});

router.get('/audit', async (req, res) => {
  const limit = Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 200, 1), 2000);
  res.json({ rows: await store.listAudit(limit) });
});

// --------------------------------------------------------------- เริ่มระบบ
async function init() {
  if (CFG.mode === 'off') { logger.warn('[security] AUTH_MODE=off — ทุกคนใช้งานได้โดยไม่ต้อง login (ใช้เฉพาะกรณีฉุกเฉิน)'); return; }
  try {
    await store.init();
    // บัญชีเริ่มต้นตามที่ขอ: QC / QC (role qc) — สร้างครั้งเดียวตอนยังไม่มีผู้ใช้ ตั้ง AUTH_SEED_QC=false เพื่อไม่สร้าง
    if ((await store.countUsers()) === 0 && String(env('AUTH_SEED_QC', 'true')) !== 'false') {
      await store.createUser({ username: 'QC', display_name: 'QC', password_hash: await pw.hashPassword(env('AUTH_SEED_QC_PASSWORD', 'QC')), role: 'qc', must_change: String(env('AUTH_SEED_QC_MUST_CHANGE', 'false')) === 'true' });
      logger.warn('[security] สร้างบัญชีเริ่มต้น QC แล้ว — แนะนำให้เปลี่ยนรหัสผ่านที่เมนูผู้ใช้');
    }
    const adminUser = env('AUTH_ADMIN_USER', 'admin');
    const adminPw = env('AUTH_ADMIN_PASSWORD', '');
    if (adminPw && !(await store.findUserByName(adminUser))) {
      await store.createUser({ username: adminUser, display_name: 'Administrator', password_hash: await pw.hashPassword(adminPw), role: 'admin', must_change: true });
      logger.warn(`[security] สร้างบัญชีผู้ดูแล ${adminUser} จาก AUTH_ADMIN_PASSWORD แล้ว — ลบค่านี้ออกจาก .env ได้เลย`);
    }
    if (API_KEYS.length) logger.info(`[security] API keys: ${API_KEYS.map((k) => `${k.name}(${k.role})`).join(', ')}`);
    setInterval(() => {
      const now = new Date();
      store.purgeExpired(now, new Date(now.getTime() - CFG.idleMs)).catch(() => {});
    }, 10 * 60e3).unref();
  } catch (err) {
    logger.error(`[security] เตรียมตารางผู้ใช้ไม่สำเร็จ: ${err.message} — รัน backend/sql/migrate_v10_security.sql ด้วยบัญชีที่มีสิทธิ์ CREATE TABLE`);
  }
}

module.exports = { guard, router, init, requirePasswordConfirm, audit, clientInfo, CFG, ROLES };
