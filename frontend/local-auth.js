'use strict';

/**
 * local-auth.js — เข้าสู่ระบบด้วยบัญชีของระบบเอง (ชื่อผู้ใช้ + รหัสผ่าน) — AUTH_MODE=local
 *
 * ใช้ได้ทันทีโดยไม่ต้องมี Entra ID / ใบรับรอง — สร้างมาให้ตรงกับ auth.js (Entra) ทุกอย่างที่ server.js เรียกใช้:
 *   mount(app)  ติดตั้งเส้นทาง /auth/*        gate  ด่านหน้าของทุกคำขอ (ตั้ง req.user ให้ proxy เซ็นส่งต่อ backend)
 *
 * สิทธิ์จริงตรวจที่ backend (backend/src/auth.js) จาก roles ที่ frontend เซ็นส่งไป — ที่นี่แค่แมปบทบาทของบัญชีเป็นชื่อ App role เดิม
 *   viewer → AutoWeight.Viewer      qc → AutoWeight.Operator      supervisor → AutoWeight.Supervisor      admin → AutoWeight.Admin
 *
 *   GET  /auth/login            หน้าเข้าสู่ระบบ (และหน้าเปลี่ยนรหัสผ่าน)
 *   POST /auth/local/login      ตรวจรหัส → ออก session cookie (HttpOnly, SameSite=Lax, Secure เมื่อเป็น https)
 *   GET  /auth/logout           ลบ session → กลับหน้า login
 *   GET  /auth/me               ข้อมูลผู้ใช้ + roles ให้หน้าเว็บ
 *   POST /auth/change-password  เปลี่ยนรหัสผ่านของตัวเอง
 *   GET/POST/PUT /auth/users    จัดการผู้ใช้ (admin)        GET /auth/audit   บันทึกการเข้าใช้ (admin)
 *
 * ความปลอดภัย: รหัสผ่านเก็บเป็น scrypt + salt · เทียบแบบ timing-safe (ชื่อที่ไม่มีก็ใช้เวลาเท่ากัน) · ผิด 5 ครั้งล็อก 15 นาที
 *   limit การลองรหัสต่อ IP · session เป็น cookie เซ็น HMAC (SESSION_SECRET) ผูกกับ "เวอร์ชัน" ของบัญชี —
 *   เปลี่ยนรหัส/สิทธิ์/ปิดบัญชีแล้ว session เก่าใช้ไม่ได้ทันที · ไม่ใช้ library เพิ่ม
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const { safeReturnTo, parseCookies } = require('./auth');

const SESSION_COOKIE = 'aw_session';
const ROLE_NAMES = { viewer: 'AutoWeight.Viewer', qc: 'AutoWeight.Operator', supervisor: 'AutoWeight.Supervisor', admin: 'AutoWeight.Admin' };
const ROLE_LABEL = { viewer: 'ดูอย่างเดียว', qc: 'QC — เริ่ม/หยุด/แก้เอกสาร', supervisor: 'Supervisor — แก้เอกสารที่ปิดแล้ว/ค่าควบคุม', admin: 'ผู้ดูแลระบบ' };
const USERNAME_RE = /^[A-Za-z0-9._-]{2,50}$/;
const SCRYPT = { N: 32768, r: 8, p: 1 };
const KEYLEN = 64;
const MAXMEM = 128 * 1024 * 1024;
const b64url = (buf) => Buffer.from(buf).toString('base64url');

// ----------------------------------------------------------------- password
const scryptAsync = (pw, salt, o) => new Promise((resolve, reject) => {
  crypto.scrypt(String(pw).normalize('NFKC'), salt, KEYLEN, { ...o, maxmem: MAXMEM }, (e, k) => (e ? reject(e) : resolve(k)));
});

async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(pw, salt, SCRYPT);
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

async function verifyPassword(pw, stored) {
  const p = String(stored || '').split('$');
  if (p.length !== 6 || p[0] !== 'scrypt') return false;
  try {
    const exp = Buffer.from(p[5], 'base64url');
    const got = await scryptAsync(pw, Buffer.from(p[4], 'base64url'), { N: Number(p[1]), r: Number(p[2]), p: Number(p[3]) });
    return got.length === exp.length && crypto.timingSafeEqual(got, exp);
  } catch {
    return false;
  }
}

let dummy = null;
async function dummyVerify(pw) { // ชื่อที่ไม่มีอยู่ ก็เสียเวลาเท่ากับชื่อที่มี → เดาไม่ได้ว่ามีบัญชีนี้ไหม
  if (!dummy) dummy = await hashPassword(crypto.randomBytes(12).toString('hex'));
  await verifyPassword(pw, dummy);
}

/** กติการหัสผ่านใหม่ (บัญชี QC/QC เริ่มต้นไม่ต้องผ่านกติกานี้ — ให้เปลี่ยนเอง) */
function passwordPolicyError(pw, username) {
  const p = String(pw || '');
  if (p.length < 8) return 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร';
  if (p.length > 128) return 'รหัสผ่านยาวเกิน 128 ตัวอักษร';
  if (username && p.toLowerCase().includes(String(username).toLowerCase())) return 'รหัสผ่านต้องไม่มีชื่อผู้ใช้อยู่ในนั้น';
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(p)).length;
  if (kinds < 3) return 'รหัสผ่านต้องมีอย่างน้อย 3 ใน 4 แบบ: ตัวพิมพ์เล็ก, ตัวพิมพ์ใหญ่, ตัวเลข, สัญลักษณ์';
  return null;
}

// ----------------------------------------------------------------- ที่เก็บผู้ใช้ (ไฟล์ JSON นอก git — สิทธิ์อ่านเฉพาะเจ้าของ)
function createStore(file) {
  let mem = null;
  let mtime = 0;
  const load = () => {
    let st = null;
    try { st = fs.statSync(file); } catch { /* ยังไม่มีไฟล์ */ }
    if (mem && st && st.mtimeMs === mtime) return mem;
    if (mem && !st) return mem;
    try { mem = JSON.parse(fs.readFileSync(file, 'utf8')); mtime = st ? st.mtimeMs : 0; } catch { mem = { users: [], next: 1 }; }
    if (!Array.isArray(mem.users)) mem = { users: [], next: 1 };
    return mem;
  };
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(mem, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, file); // เขียนไฟล์ชั่วคราวแล้วสลับ — ไฟล์ไม่พังถ้าไฟดับกลางคัน
    try { mtime = fs.statSync(file).mtimeMs; } catch { /* ignore */ }
  };
  const find = (u) => load().users.find((x) => x.username.toLowerCase() === String(u).toLowerCase()) || null;
  return {
    count: () => load().users.length,
    find,
    all: () => load().users.slice().sort((a, b) => a.username.localeCompare(b.username)),
    create(u) {
      const m = load();
      if (find(u.username)) throw Object.assign(new Error('มีชื่อผู้ใช้นี้แล้ว'), { code: 'DUP' });
      const now = Date.now();
      const row = { id: m.next++, username: u.username, display_name: u.display_name || u.username, password_hash: u.password_hash, role: u.role,
        active: true, must_change: Boolean(u.must_change), ver: 1, failed: 0, locked_until: 0, last_login: 0, created: now };
      m.users.push(row); save();
      return row;
    },
    update(username, patch) {
      const row = find(username); if (!row) return null;
      Object.assign(row, patch); save();
      return row;
    },
  };
}

function createLocalAuth(opts) {
  const base = new URL(opts.publicBaseUrl);
  const secureCookies = base.protocol === 'https:';
  const cookiePath = base.pathname.endsWith('/') ? base.pathname : `${base.pathname}/`;
  const publicBase = opts.publicBaseUrl.replace(/\/$/, '');
  const ttlMs = Math.max(1, opts.sessionTtlHours) * 3600 * 1000;
  const maxFailed = opts.maxFailed || 5;
  const lockMs = (opts.lockMinutes || 15) * 60 * 1000;
  const store = createStore(opts.usersFile);
  const auditFile = opts.auditFile;
  const loginPage = fs.readFileSync(path.join(__dirname, 'views', 'local-login.html'), 'utf8').replace(/__BASE__/g, cookiePath);

  // ---------- session cookie เซ็น HMAC ----------
  const mac = (d) => crypto.createHmac('sha256', opts.sessionSecret).update(d).digest('base64url');
  const seal = (o) => { const b = b64url(JSON.stringify(o)); return `${b}.${mac(b)}`; };
  function unseal(v) {
    if (!v || typeof v !== 'string') return null;
    const i = v.lastIndexOf('.'); if (i <= 0) return null;
    const body = v.slice(0, i), sig = Buffer.from(v.slice(i + 1)), exp = Buffer.from(mac(body));
    if (sig.length !== exp.length || !crypto.timingSafeEqual(sig, exp)) return null;
    try { const o = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); return o && typeof o.exp === 'number' && o.exp > Date.now() ? o : null; } catch { return null; }
  }
  const cookie = (v, maxAgeMs) => {
    const parts = [`${SESSION_COOKIE}=${encodeURIComponent(v)}`, `Path=${cookiePath}`, 'HttpOnly', 'SameSite=Lax'];
    if (secureCookies) parts.push('Secure');
    parts.push(maxAgeMs > 0 ? `Max-Age=${Math.floor(maxAgeMs / 1000)}` : 'Max-Age=0');
    return parts.join('; ');
  };

  const toUser = (u) => ({ sub: `local:${u.username}`, name: u.display_name || u.username, upn: u.username, roles: [ROLE_NAMES[u.role] || ROLE_NAMES.viewer] });
  const publicUser = (u) => ({ username: u.username, display_name: u.display_name, role: u.role, role_label: ROLE_LABEL[u.role], must_change: u.must_change });

  /** อ่าน session → { user (ส่งให้ proxy เซ็น), acct (บัญชีในไฟล์) } หรือ null — ตรวจ active + เวอร์ชันของบัญชีทุกครั้ง */
  function readSession(req) {
    const s = unseal(parseCookies(req.headers.cookie)[SESSION_COOKIE]);
    if (!s || !s.u) return null;
    const acct = store.find(s.u);
    if (!acct || !acct.active || acct.ver !== s.v) return null;
    return { user: toUser(acct), acct };
  }

  // ---------- audit ----------
  const ipOf = (req) => String(req.ip || req.socket.remoteAddress || '').replace(/^::ffff:/, '').slice(0, 64);
  function audit(req, action, who, detail) {
    const line = { at: new Date().toISOString(), user: who || null, action, ip: ipOf(req), detail: detail || null };
    opts.log(`auth: ${action} user=${line.user || '-'} ip=${line.ip}${detail ? ` (${detail})` : ''}`);
    try { fs.mkdirSync(path.dirname(auditFile), { recursive: true }); fs.appendFileSync(auditFile, `${JSON.stringify(line)}\n`, { mode: 0o600 }); } catch { /* ไม่ให้ audit ล้มทั้งระบบ */ }
  }
  function readAudit(limit) {
    try {
      const lines = fs.readFileSync(auditFile, 'utf8').trim().split('\n').slice(-limit).reverse();
      return lines.map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch { return []; }
  }

  // ---------- rate limit การลองรหัส (ต่อ IP) ----------
  const hits = new Map();
  setInterval(() => { const n = Date.now(); for (const [k, v] of hits) if (v.reset <= n) hits.delete(k); }, 60000).unref();
  function limited(key, max, windowMs) {
    const n = Date.now(); let b = hits.get(key);
    if (!b || b.reset <= n) { b = { n: 0, reset: n + windowMs }; hits.set(key, b); }
    b.n += 1;
    return b.n > max ? Math.ceil((b.reset - n) / 1000) : 0;
  }

  async function seed() {
    if (store.count() > 0) return;
    if (opts.seedQc) {
      store.create({ username: 'QC', display_name: 'QC', password_hash: await hashPassword(opts.seedQcPassword), role: 'qc', must_change: opts.seedQcMustChange });
      opts.logWarn('auth(local): สร้างบัญชีเริ่มต้น QC แล้ว — เปลี่ยนรหัสผ่านโดยเร็ว (เมนูผู้ใช้ → เปลี่ยนรหัสผ่าน)');
    }
    if (opts.adminPassword) {
      store.create({ username: opts.adminUser, display_name: 'Administrator', password_hash: await hashPassword(opts.adminPassword), role: 'admin', must_change: true });
      opts.logWarn(`auth(local): สร้างบัญชีผู้ดูแล ${opts.adminUser} จาก LOCAL_ADMIN_PASSWORD แล้ว (ต้องเปลี่ยนรหัสตอนเข้าครั้งแรก) — ลบค่านี้ออกจาก .env ได้เลย`);
    }
  }

  const requireAdmin = (req, res, next) => {
    const s = readSession(req);
    if (!s) return res.status(401).json({ error: 'ต้องเข้าสู่ระบบ' });
    if (s.acct.role !== 'admin') return res.status(403).json({ error: 'เฉพาะผู้ดูแลระบบ (admin)' });
    req.sess = s; next();
  };

  function mount(app) {
    const json = express.json({ limit: '32kb' });

    app.get('/auth/login', (req, res) => {
      res.set({ 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'SAMEORIGIN' }).send(loginPage);
    });

    app.post('/auth/local/login', json, async (req, res) => {
      res.set('cache-control', 'no-store');
      const wait = limited(`login:${ipOf(req)}`, 20, 5 * 60 * 1000);
      if (wait) { audit(req, 'login_rate_limited', null); res.set('retry-after', String(wait)); return res.status(429).json({ error: `ลองเข้าสู่ระบบบ่อยเกินไป รออีก ${Math.ceil(wait / 60)} นาที` }); }
      const username = String((req.body && req.body.username) || '').trim();
      const password = String((req.body && req.body.password) || '');
      if (!USERNAME_RE.test(username) || !password || password.length > 128) return res.status(400).json({ error: 'กรุณากรอกชื่อผู้ใช้และรหัสผ่าน' });
      const bad = () => res.status(401).json({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' }); // ข้อความเดียวกันทุกกรณี
      try {
        const u = store.find(username);
        if (!u || !u.active) { await dummyVerify(password); audit(req, 'login_failed', username, u ? 'inactive' : 'unknown user'); return bad(); }
        if (u.locked_until > Date.now()) {
          await dummyVerify(password); audit(req, 'login_locked', u.username);
          return res.status(423).json({ error: `บัญชีถูกล็อกชั่วคราวเพราะใส่รหัสผิดหลายครั้ง ลองใหม่ใน ${Math.ceil((u.locked_until - Date.now()) / 60000)} นาที` });
        }
        if (!(await verifyPassword(password, u.password_hash))) {
          const failed = u.failed + 1, lock = failed >= maxFailed;
          store.update(u.username, { failed: lock ? 0 : failed, locked_until: lock ? Date.now() + lockMs : 0 });
          audit(req, lock ? 'account_locked' : 'login_failed', u.username, `failed=${failed}`);
          return bad();
        }
        store.update(u.username, { failed: 0, locked_until: 0, last_login: Date.now() });
        res.set('set-cookie', cookie(seal({ u: u.username, v: u.ver, exp: Date.now() + ttlMs }), ttlMs));
        audit(req, 'login', u.username);
        return res.json({ user: publicUser(u) });
      } catch (err) {
        opts.logErr(`auth/local/login: ${err.message}`);
        return res.status(503).json({ error: 'เข้าสู่ระบบไม่ได้ชั่วคราว' });
      }
    });

    app.get('/auth/logout', (req, res) => {
      const s = readSession(req);
      if (s) audit(req, 'logout', s.acct.username);
      res.set({ 'set-cookie': cookie('', 0), 'cache-control': 'no-store' });
      res.redirect(302, `${publicBase}/auth/login?logout=1`);
    });

    app.get('/auth/me', (req, res) => {
      res.set('cache-control', 'no-store');
      const s = readSession(req);
      if (!s) return res.status(401).json({ mode: 'local', error: 'ต้องเข้าสู่ระบบ' });
      return res.json({ mode: 'local', user: { name: s.user.name, upn: s.user.upn }, roles: s.user.roles, role: s.acct.role, role_label: ROLE_LABEL[s.acct.role], must_change: s.acct.must_change });
    });

    app.post('/auth/change-password', json, async (req, res) => {
      res.set('cache-control', 'no-store');
      const s = readSession(req);
      if (!s) return res.status(401).json({ error: 'ต้องเข้าสู่ระบบ' });
      const { current, next } = req.body || {};
      const u = s.acct;
      if (limited(`pw:${u.username}`, 10, 10 * 60 * 1000)) return res.status(429).json({ error: 'ลองบ่อยเกินไป รอสักครู่' });
      if (!(await verifyPassword(String(current || ''), u.password_hash))) { audit(req, 'password_change_failed', u.username); return res.status(403).json({ error: 'รหัสผ่านปัจจุบันไม่ถูกต้อง' }); }
      const bad = passwordPolicyError(next, u.username);
      if (bad) return res.status(400).json({ error: bad });
      if (await verifyPassword(String(next), u.password_hash)) return res.status(400).json({ error: 'รหัสใหม่ต้องไม่ซ้ำรหัสเดิม' });
      const row = store.update(u.username, { password_hash: await hashPassword(next), must_change: false, ver: u.ver + 1 }); // ver+1 = อุปกรณ์อื่นต้อง login ใหม่
      res.set('set-cookie', cookie(seal({ u: row.username, v: row.ver, exp: Date.now() + ttlMs }), ttlMs)); // เครื่องที่เปลี่ยนรหัสอยู่ต่อได้
      audit(req, 'password_changed', u.username);
      return res.json({ ok: true });
    });

    // ----- admin: ผู้ใช้ + audit
    app.get('/auth/users', requireAdmin, (_req, res) => {
      res.set('cache-control', 'no-store');
      res.json({ users: store.all().map((u) => ({ ...publicUser(u), active: u.active, locked: u.locked_until > Date.now(), last_login: u.last_login || null })) });
    });

    app.post('/auth/users', requireAdmin, json, async (req, res) => {
      const { username, password, role = 'qc', display_name: dn } = req.body || {};
      if (!USERNAME_RE.test(String(username || ''))) return res.status(400).json({ error: 'ชื่อผู้ใช้ใช้ได้เฉพาะ A-Z a-z 0-9 . _ - ยาว 2–50 ตัว' });
      if (!ROLE_NAMES[role]) return res.status(400).json({ error: 'role ต้องเป็น viewer, qc, supervisor หรือ admin' });
      const bad = passwordPolicyError(password, username);
      if (bad) return res.status(400).json({ error: bad });
      try {
        const u = store.create({ username, display_name: dn ? String(dn).slice(0, 100) : username, password_hash: await hashPassword(password), role, must_change: true });
        audit(req, 'user_created', req.sess.acct.username, `${username} role=${role}`);
        return res.status(201).json({ user: publicUser(u) });
      } catch (err) {
        if (err.code === 'DUP') return res.status(409).json({ error: err.message });
        throw err;
      }
    });

    app.put('/auth/users/:username', requireAdmin, json, async (req, res) => {
      const u = store.find(req.params.username);
      if (!u) return res.status(404).json({ error: 'ไม่พบผู้ใช้' });
      const { role, active, display_name: dn, password, unlock } = req.body || {};
      const patch = {};
      if (role !== undefined) { if (!ROLE_NAMES[role]) return res.status(400).json({ error: 'role ไม่ถูกต้อง' }); patch.role = role; }
      if (active !== undefined) patch.active = Boolean(active);
      if (dn !== undefined) patch.display_name = dn ? String(dn).slice(0, 100) : u.username;
      if (unlock) { patch.failed = 0; patch.locked_until = 0; }
      if (password !== undefined) {
        const bad = passwordPolicyError(password, u.username);
        if (bad) return res.status(400).json({ error: bad });
        patch.password_hash = await hashPassword(password); patch.must_change = true;
      }
      const self = u.username.toLowerCase() === req.sess.acct.username.toLowerCase();
      if (self && ((patch.role && patch.role !== 'admin') || patch.active === false)) return res.status(400).json({ error: 'ลดสิทธิ์หรือปิดบัญชีของตัวเองไม่ได้' });
      if (u.role === 'admin' && ((patch.role && patch.role !== 'admin') || patch.active === false)
        && !store.all().some((x) => x.role === 'admin' && x.active && x.username !== u.username)) return res.status(400).json({ error: 'ต้องเหลือผู้ดูแล (admin) อย่างน้อย 1 บัญชี' });
      if (patch.password_hash || patch.role || patch.active === false) patch.ver = u.ver + 1; // สิทธิ์/รหัสเปลี่ยน = session เก่าหมดอายุทันที
      const row = store.update(u.username, patch);
      audit(req, 'user_updated', req.sess.acct.username, `${u.username}: ${Object.keys(patch).filter((k) => !['password_hash', 'ver'].includes(k)).join(',')}${patch.password_hash ? ',password' : ''}`);
      return res.json({ user: publicUser(row) });
    });

    app.get('/auth/audit', requireAdmin, (req, res) => {
      res.set('cache-control', 'no-store');
      res.json({ rows: readAudit(Math.min(Math.max(Number.parseInt(req.query.limit, 10) || 200, 1), 2000)) });
    });
  }

  /**
   * ทุกคำขอ (ยกเว้น /auth/*, /healthz, ไฟล์ /assets/ ที่หน้า login ต้องใช้) ต้องมี session
   * หน้าเว็บ → ส่งไปหน้า login แล้วกลับมาหน้าเดิม · /api และไฟล์อื่น → 401
   * บัญชีที่ต้องเปลี่ยนรหัสก่อน → ใช้อย่างอื่นไม่ได้จนกว่าจะเปลี่ยน
   */
  function gate(req, res, next) {
    if (req.path.startsWith('/auth/') || req.path === '/healthz' || req.path.startsWith('/assets/')) return next();
    const s = readSession(req);
    const wantsPage = req.method === 'GET' && !req.path.startsWith('/api/') && (req.path === '/' || req.path.endsWith('.html') || !/\.[a-z0-9]+$/i.test(req.path));
    if (!s) {
      if (wantsPage) return res.redirect(302, `${publicBase}/auth/login?returnTo=${encodeURIComponent(safeReturnTo(req.originalUrl))}`);
      return res.status(401).json({ error: 'ต้องเข้าสู่ระบบ (session หมดอายุ — รีเฟรชหน้าเว็บ)' });
    }
    if (s.acct.must_change) {
      if (wantsPage) return res.redirect(302, `${publicBase}/auth/login?change=1&forced=1&returnTo=${encodeURIComponent(safeReturnTo(req.originalUrl))}`);
      return res.status(403).json({ error: 'ต้องเปลี่ยนรหัสผ่านก่อนใช้งาน', code: 'PASSWORD_CHANGE_REQUIRED' });
    }
    req.user = s.user;
    return next();
  }

  return { mount, gate, readSession, seed, store };
}

module.exports = { createLocalAuth, hashPassword, verifyPassword, passwordPolicyError, ROLE_NAMES };
