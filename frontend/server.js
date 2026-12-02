'use strict';

/**
 * Frontend server — เสิร์ฟ SPC dashboard (static) + proxy /api ไปที่ backend
 *
 * proxy ทำให้ browser คุยกับ origin เดียว (พอร์ต frontend) ไม่ต้องยุ่งกับ CORS
 * และเวลาย้ายเครื่อง/เปลี่ยนพอร์ต backend ก็แก้แค่ตัวแปร BACKEND_URL
 */

const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const express = require('express');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
require('dotenv').config({ path: path.join(__dirname, '.env'), override: true });

const PORT = Number(process.env.FRONTEND_PORT || 3000);
const BACKEND_URL = (process.env.BACKEND_URL || `http://127.0.0.1:${process.env.PORT || 8000}`).replace(/\/$/, '');
const PROXY_TIMEOUT_MS = Number(process.env.PROXY_TIMEOUT_MS || 15000);

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', false); // ไม่เชื่อ X-Forwarded-* ที่ผู้ใช้ส่งมาเอง — ตัวเองเป็นคนเติมให้ backend

// ---- security headers ของหน้าเว็บ ----
// CSP: โหลดสคริปต์/สไตล์/ฟอนต์จากเครื่องนี้เท่านั้น (ไม่มี CDN) · ฝังได้เฉพาะ Sketchfab (หน้า 3D)
// frame-ancestors: ให้ DocHUB ฝังได้ (ผ่าน proxy = origin เดียวกัน 'self') + โดเมนใน FRAME_ANCESTORS
const FRAME_ANCESTORS = ["'self'", ...String(process.env.FRAME_ANCESTORS || '').split(/[ ,]+/).filter(Boolean)].join(' ');
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'", // หน้าเดิมมีสคริปต์ในไฟล์ HTML — ดู SECURITY_ARCHITECTURE.md ข้อ "ความเสี่ยงที่เหลือ"
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-src https://sketchfab.com",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  `frame-ancestors ${FRAME_ANCESTORS}`,
].join('; ');
app.use((req, res, next) => {
  res.set({
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
  });
  if (String(req.headers['x-forwarded-proto'] || '').startsWith('https') || req.secure) {
    res.set('Strict-Transport-Security', 'max-age=15552000');
  }
  next();
});

/** header ที่ส่งต่อให้ backend — cookie (session) / origin (กัน CSRF) / รหัสยืนยัน + บอก IP จริงของผู้ใช้ */
const FORWARD = ['content-type', 'accept', 'cookie', 'origin', 'referer', 'user-agent', 'x-api-key', 'x-confirm-password', 'x-edit-password'];
function upstreamHeaders(req) {
  const h = {};
  for (const k of FORWARD) if (req.headers[k]) h[k] = String(req.headers[k]);
  const peer = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  h['x-forwarded-for'] = peer; // เฉพาะ IP ที่ต่อเข้ามาจริง (ไม่ต่อท้าย XFF ที่ผู้ใช้ปลอมได้)
  h['x-forwarded-host'] = String(req.headers.host || '');
  h['x-forwarded-proto'] = String(req.headers['x-forwarded-proto'] || 'http').split(',')[0].trim() === 'https' ? 'https' : 'http';
  return h;
}

const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const log = (msg) => process.stdout.write(`${stamp()} [INFO] ${msg}\n`);
const logErr = (msg) => process.stderr.write(`${stamp()} [ERROR] ${msg}\n`);

app.use('/api', express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const target = `${BACKEND_URL}/api${req.url}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);

  try {
    const init = { method: req.method, headers: upstreamHeaders(req), signal: controller.signal, redirect: 'manual' };
    if (!['GET', 'HEAD'].includes(req.method) && Buffer.isBuffer(req.body) && req.body.length) {
      init.body = req.body;
    }

    const upstream = await fetch(target, init);
    const body = Buffer.from(await upstream.arrayBuffer());

    res.status(upstream.status);
    const ct = upstream.headers.get('content-type');
    if (ct) res.set('content-type', ct);
    res.set('cache-control', 'no-store');
    // cookie ของ session (Set-Cookie) + header ที่ผู้ใช้ต้องเห็น ส่งกลับตามจริง
    const cookies = typeof upstream.headers.getSetCookie === 'function' ? upstream.headers.getSetCookie() : [];
    if (cookies.length) res.set('set-cookie', cookies);
    for (const k of ['retry-after', 'x-request-id']) { const v = upstream.headers.get(k); if (v) res.set(k, v); }
    // คำตอบใหญ่ (ข้อมูลทั้งกะ / ทั้งเอกสาร หลาย MB) บีบอัดก่อนส่ง — JSON ตัวเลขเล็กลงราว 8–10 เท่า
    if (body.length > 32 * 1024 && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))) {
      zlib.gzip(body, { level: 6 }, (err, gz) => {
        if (err) { res.send(body); return; }
        res.set('content-encoding', 'gzip');
        res.set('vary', 'accept-encoding');
        res.send(gz);
      });
      return;
    }
    res.send(body);
  } catch (err) {
    const reason = err.name === 'AbortError' ? 'backend timeout' : err.message;
    logErr(`proxy ${req.method} ${target} -> ${reason}`);
    res.status(502).json({ error: `ต่อ backend ไม่ได้ (${BACKEND_URL}): ${reason}` });
  } finally {
    clearTimeout(timer);
  }
});

// ---- ด่านหน้าเว็บ: ทุกหน้า (.html) ต้อง login ก่อน ยกเว้นหน้า login เอง ----
// ตรวจกับ backend (GET /api/auth/me) แล้วจำผลไว้ 15 วินาทีต่อ session — ข้อมูลจริงทั้งหมดยังตรวจซ้ำที่ backend ทุกครั้ง
const PUBLIC_PAGES = new Set(['login.html']);
const gateCache = new Map();
setInterval(() => { const now = Date.now(); for (const [k, v] of gateCache) if (v.until < now) gateCache.delete(k); }, 60e3).unref();
function sidOf(req) {
  const m = /(?:^|;\s*)aw_sid=([A-Za-z0-9_-]{43})(?:;|$)/.exec(String(req.headers.cookie || ''));
  return m ? m[1] : null;
}
app.use(async (req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  const file = req.path.endsWith('/') ? 'index.html' : path.basename(req.path);
  const isPage = file.endsWith('.html') || !path.extname(file);
  if (!isPage || PUBLIC_PAGES.has(file) || file === 'healthz') return next();
  const here = req.originalUrl.replace(/^.*\//, '') || 'monitor.html';
  const toLogin = (extra = '') => res.redirect(302, `login.html?next=${encodeURIComponent(here)}${extra}`); // relative → ทำงานใต้ path ย่อยของ DocHUB ได้
  const sid = sidOf(req);
  let verdict = null;
  const key = sid ? crypto.createHash('sha256').update(sid).digest('hex') : 'anon';
  const hit = gateCache.get(key);
  if (hit && hit.until > Date.now()) verdict = hit.v;
  else {
    try {
      const r = await fetch(`${BACKEND_URL}/api/auth/me`, { headers: upstreamHeaders(req), signal: AbortSignal.timeout(5000) });
      const body = await r.json().catch(() => ({}));
      verdict = r.ok ? 'ok' : body.code === 'PASSWORD_CHANGE_REQUIRED' ? 'change' : r.status === 401 ? 'login' : 'ok';
    } catch {
      verdict = 'ok'; // backend ล่ม: เปิดหน้าได้ แต่ API ทุกตัวยังปิดอยู่ (ไม่มีข้อมูลหลุด) — หน้าแสดงข้อความต่อ backend ไม่ได้ตามเดิม
    }
    if (sid) gateCache.set(key, { v: verdict, until: Date.now() + 15000 });
  }
  if (verdict === 'login') return toLogin();
  if (verdict === 'change') return toLogin('&change=1');
  res.set('cache-control', 'no-store');
  next();
});

app.use(
  express.static(path.join(__dirname, 'public'), {
    extensions: ['html'],
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html')) res.set('cache-control', 'no-store');
    },
  })
);

app.get('/healthz', (_req, res) => res.json({ ok: true, backend: BACKEND_URL }));

app.use((_req, res) => res.status(404).send('Not found'));

const server = app.listen(PORT, '0.0.0.0', () => {
  log(`Frontend on http://0.0.0.0:${PORT}  ->  proxying /api to ${BACKEND_URL}`);
});

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`${signal} received, shutting down...`);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('message', (msg) => {
  if (msg === 'shutdown') shutdown('pm2 shutdown');
});
