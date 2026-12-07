'use strict';

/**
 * Frontend server — เสิร์ฟ SPC dashboard (static) + proxy /api ไปที่ backend
 *
 * proxy ทำให้ browser คุยกับ origin เดียว (พอร์ต frontend) ไม่ต้องยุ่งกับ CORS
 * และเวลาย้ายเครื่อง/เปลี่ยนพอร์ต backend ก็แก้แค่ตัวแปร BACKEND_URL
 *
 * ความปลอดภัย (ARB R4C-0321):
 *   ACR-001  AUTH_MODE=entra → ทุกหน้า/ทุก API ต้อง sign-in ด้วย Microsoft Entra ID (ดู auth.js)
 *            HTTPS_PFX_PATH หรือ HTTPS_CERT_PATH/HTTPS_KEY_PATH → เปิด HTTPS (TLS 1.2 ขึ้นไป) + HSTS
 *   ACR-004  ส่งต่อคำขอไป backend (127.0.0.1) พร้อมลายเซ็น INTERNAL_AUTH_SECRET — ผู้ใช้เรียก backend ตรงไม่ได้
 */

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const zlib = require('zlib');
const express = require('express');

require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
require('dotenv').config({ path: path.join(__dirname, '.env'), override: true });
// ไฟล์ลับนอก repo (จำกัดสิทธิ์อ่านด้วย NTFS ACL) — ดู docs/SECURITY.md
if (process.env.AW_ENV_FILE) require('dotenv').config({ path: process.env.AW_ENV_FILE, override: true });

const internalAuth = require('../shared/internal-auth');
const { createEntraAuth } = require('./auth');
const { createLocalAuth } = require('./local-auth');

const env = (name, fallback = '') => {
  const v = process.env[name];
  return v === undefined || v.trim() === '' ? fallback : v.trim();
};
const envBool = (name, fallback) => {
  const v = env(name, '');
  return v === '' ? fallback : ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
};

const PORT = Number(env('FRONTEND_PORT', '3000'));
const BIND_HOST = env('FRONTEND_HOST', '0.0.0.0');
const BACKEND_URL = env('BACKEND_URL', `http://127.0.0.1:${env('PORT', '8000')}`).replace(/\/$/, '');
const PROXY_TIMEOUT_MS = Number(env('PROXY_TIMEOUT_MS', '15000'));
const AUTH_MODE = env('AUTH_MODE', 'off').toLowerCase();
const INTERNAL_SECRET = env('INTERNAL_AUTH_SECRET', '');
const PUBLIC_BASE_URL = env('PUBLIC_BASE_URL', '').replace(/\/$/, '');

// HTTPS: PFX (Windows/ใบรับรองจาก CA องค์กร) หรือ PEM cert + key
const HTTPS_PFX_PATH = env('HTTPS_PFX_PATH');
const HTTPS_CERT_PATH = env('HTTPS_CERT_PATH');
const HTTPS_KEY_PATH = env('HTTPS_KEY_PATH');
const HTTPS_ENABLED = Boolean(HTTPS_PFX_PATH || (HTTPS_CERT_PATH && HTTPS_KEY_PATH));
const HTTPS_PORT = Number(env('HTTPS_PORT', '443'));
const TLS_MIN_VERSION = env('TLS_MIN_VERSION', 'TLSv1.2');
// อยู่หลัง reverse proxy ที่ทำ HTTPS ให้ (IIS / nginx / DocHUB) → อ่าน x-forwarded-* จาก proxy
const TRUST_PROXY = envBool('TRUST_PROXY', false);

const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const log = (msg) => process.stdout.write(`${stamp()} [INFO] ${msg}\n`);
const logWarn = (msg) => process.stdout.write(`${stamp()} [WARN] ${msg}\n`);
const logErr = (msg) => process.stderr.write(`${stamp()} [ERROR] ${msg}\n`);

// ------------------------------------------------------------------ ตรวจค่าตั้งก่อน start (ผิด = ไม่ start)
function fail(msg) {
  logErr(msg);
  process.exit(1);
}
if (!['off', 'entra', 'local'].includes(AUTH_MODE)) fail(`AUTH_MODE="${AUTH_MODE}" ไม่ถูกต้อง — ใช้ได้: off | entra | local`);
if (!['TLSv1.2', 'TLSv1.3'].includes(TLS_MIN_VERSION)) fail('TLS_MIN_VERSION ต้องเป็น TLSv1.2 หรือ TLSv1.3');
if (INTERNAL_SECRET && internalAuth.secretProblem(INTERNAL_SECRET)) fail(internalAuth.secretProblem(INTERNAL_SECRET));

let entra = null;
if (AUTH_MODE === 'entra') {
  const missing = ['ENTRA_TENANT_ID', 'ENTRA_CLIENT_ID', 'ENTRA_CLIENT_SECRET', 'SESSION_SECRET', 'PUBLIC_BASE_URL', 'INTERNAL_AUTH_SECRET']
    .filter((k) => !env(k));
  if (missing.length) fail(`AUTH_MODE=entra ต้องตั้งค่า: ${missing.join(', ')}`);
  if (env('SESSION_SECRET').length < 32) fail('SESSION_SECRET ต้องยาวอย่างน้อย 32 ตัวอักษร');
  if (!/^https:\/\//i.test(PUBLIC_BASE_URL) && !envBool('AUTH_ALLOW_HTTP', false)) {
    fail('PUBLIC_BASE_URL ต้องเป็น https:// (Entra ID + cookie แบบ Secure) — ทดสอบในเครื่องเท่านั้นจึงตั้ง AUTH_ALLOW_HTTP=true');
  }
  entra = createEntraAuth({
    tenantId: env('ENTRA_TENANT_ID'),
    clientId: env('ENTRA_CLIENT_ID'),
    clientSecret: env('ENTRA_CLIENT_SECRET'),
    publicBaseUrl: PUBLIC_BASE_URL,
    sessionSecret: env('SESSION_SECRET'),
    sessionTtlHours: Number(env('SESSION_TTL_HOURS', '12')),
    authorityHost: env('ENTRA_AUTHORITY_HOST', 'https://login.microsoftonline.com'),
    log,
    logErr,
  });
}

let local = null;
if (AUTH_MODE === 'local') {
  const missing = ['SESSION_SECRET', 'PUBLIC_BASE_URL', 'INTERNAL_AUTH_SECRET'].filter((k) => !env(k));
  if (missing.length) fail(`AUTH_MODE=local ต้องตั้งค่า: ${missing.join(', ')}`);
  if (env('SESSION_SECRET').length < 32) fail('SESSION_SECRET ต้องยาวอย่างน้อย 32 ตัวอักษร');
  const dataDir = env('LOCAL_AUTH_DIR') || path.join(__dirname, 'data'); // ไฟล์ผู้ใช้ + audit — อยู่นอก git (ดู .gitignore)
  local = createLocalAuth({
    publicBaseUrl: PUBLIC_BASE_URL,
    sessionSecret: env('SESSION_SECRET'),
    sessionTtlHours: Number(env('SESSION_TTL_HOURS', '12')),
    usersFile: path.join(dataDir, 'local-users.json'),
    auditFile: path.join(dataDir, 'local-audit.log'),
    maxFailed: Number(env('LOCAL_MAX_FAILED', '5')),
    lockMinutes: Number(env('LOCAL_LOCK_MINUTES', '15')),
    seedQc: envBool('LOCAL_SEED_QC', true),
    seedQcPassword: env('LOCAL_SEED_QC_PASSWORD', 'QC'),
    seedQcMustChange: envBool('LOCAL_SEED_QC_MUST_CHANGE', false),
    adminUser: env('LOCAL_ADMIN_USER', 'admin'),
    adminPassword: env('LOCAL_ADMIN_PASSWORD', ''),
    log,
    logErr,
    logWarn,
  });
  local.seed().catch((err) => fail(`สร้างบัญชีเริ่มต้นไม่ได้: ${err.message}`)); // ไฟล์ผู้ใช้ยังว่าง → สร้าง QC/QC (และ admin ถ้าตั้ง LOCAL_ADMIN_PASSWORD)
}

const app = express();
app.disable('x-powered-by');
if (TRUST_PROXY) app.set('trust proxy', 1);

// ------------------------------------------------------------------ security headers
const httpsInUse = HTTPS_ENABLED || /^https:\/\//i.test(PUBLIC_BASE_URL);
app.use((_req, res, next) => {
  res.set('x-content-type-options', 'nosniff');
  res.set('referrer-policy', 'same-origin');
  if (httpsInUse) res.set('strict-transport-security', 'max-age=31536000');
  next();
});

// ชื่อองค์กร (หัว PDF) + ระดับความลับของข้อมูล (NF5.03) — ตั้งใน .env: SITE_COMPANY_NAME, DATA_CLASSIFICATION (Public|Internal|Confidential|Restricted)
const SITE = { company: env('SITE_COMPANY_NAME', 'i-Tail Corporation Public Company Limited'), classification: env('DATA_CLASSIFICATION', 'Internal') };
app.use((_req, res, next) => { res.set('x-data-classification', SITE.classification); next(); });
app.get('/healthz', (_req, res) => res.json({ ok: true, auth: AUTH_MODE, https: HTTPS_ENABLED, classification: SITE.classification }));
app.get('/site-config', (_req, res) => { res.set('cache-control', 'no-store'); res.json(SITE); });

// ------------------------------------------------------------------ sign-in (Entra ID)
if (entra) {
  entra.mount(app);
  app.use(entra.gate);
} else if (local) {
  local.mount(app);
  app.use(local.gate);
} else {
  app.get('/auth/me', (_req, res) => res.json({ mode: 'off' }));
}

// คำขอแก้ข้อมูลข้ามเว็บ (CSRF) — cookie เป็น SameSite=Lax อยู่แล้ว ตรวจซ้ำจาก Sec-Fetch-Site ของ browser
function rejectCrossSite(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.get('sec-fetch-site') === 'cross-site') {
    return res.status(403).json({ error: 'ปฏิเสธคำขอจากเว็บไซต์อื่น' });
  }
  next();
}

// header ที่ส่งต่อให้ backend (นอกนั้นไม่ส่ง — browser ปลอม x-aw-* มาก็ไม่ถึง backend)
const FORWARD_HEADERS = ['content-type', 'x-edit-password'];

app.use('/api', rejectCrossSite, express.raw({ type: '*/*', limit: '1mb' }), async (req, res) => {
  const target = `${BACKEND_URL}/api${req.url}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);

  try {
    const init = { method: req.method, headers: {}, signal: controller.signal };
    for (const h of FORWARD_HEADERS) if (req.headers[h]) init.headers[h] = req.headers[h];
    if (INTERNAL_SECRET) {
      const u = new URL(target);
      Object.assign(init.headers, internalAuth.sign(INTERNAL_SECRET, req.method, u.pathname + u.search, { ...(req.user || { anonymous: true, roles: [] }), ip: String(req.ip || req.socket.remoteAddress || '').replace(/^::ffff:/, '') }));
    }
    if (!['GET', 'HEAD'].includes(req.method) && Buffer.isBuffer(req.body) && req.body.length) {
      init.body = req.body;
    }

    const upstream = await fetch(target, init);
    const body = Buffer.from(await upstream.arrayBuffer());

    res.status(upstream.status);
    const ct = upstream.headers.get('content-type');
    if (ct) res.set('content-type', ct);
    res.set('cache-control', 'no-store');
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

app.use(
  express.static(path.join(__dirname, 'public'), {
    extensions: ['html'],
    dotfiles: 'ignore',
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('.html')) res.set('cache-control', 'no-store');
    },
  })
);

app.use((_req, res) => res.status(404).send('Not found'));

// ------------------------------------------------------------------ listen (HTTP / HTTPS)
function tlsOptions() {
  const opts = { minVersion: TLS_MIN_VERSION };
  if (HTTPS_PFX_PATH) {
    opts.pfx = fs.readFileSync(HTTPS_PFX_PATH);
    if (env('HTTPS_PFX_PASSPHRASE')) opts.passphrase = env('HTTPS_PFX_PASSPHRASE');
  } else {
    opts.cert = fs.readFileSync(HTTPS_CERT_PATH);
    opts.key = fs.readFileSync(HTTPS_KEY_PATH);
    if (env('HTTPS_CA_PATH')) opts.ca = fs.readFileSync(env('HTTPS_CA_PATH'));
  }
  return opts;
}

const servers = [];
if (HTTPS_ENABLED) {
  let opts;
  try {
    opts = tlsOptions();
  } catch (err) {
    fail(`อ่านใบรับรอง HTTPS ไม่ได้: ${err.message}`);
  }
  const httpsServer = https.createServer(opts, app).listen(HTTPS_PORT, BIND_HOST, () => {
    log(`Frontend on https://${BIND_HOST}:${HTTPS_PORT} (min ${TLS_MIN_VERSION}, auth=${AUTH_MODE})  ->  proxying /api to ${BACKEND_URL}`);
  });
  servers.push(httpsServer);

  // พอร์ต HTTP เดิม: ส่งต่อไป HTTPS ทั้งหมด (ยกเว้น /healthz ให้ monitoring เดิมใช้ต่อได้)
  if (envBool('HTTP_REDIRECT_TO_HTTPS', true)) {
    const redirector = http.createServer((req, res) => {
      if (req.url === '/healthz') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true, redirect: 'https' }));
        return;
      }
      const host = String(req.headers.host || 'localhost').replace(/:\d+$/, '');
      const dest = PUBLIC_BASE_URL || `https://${host}${HTTPS_PORT === 443 ? '' : `:${HTTPS_PORT}`}`;
      res.writeHead(301, { location: `${dest}${String(req.url).startsWith('/') ? req.url : '/'}` });
      res.end();
    }).listen(PORT, BIND_HOST, () => log(`HTTP ${BIND_HOST}:${PORT} -> redirect to HTTPS`));
    servers.push(redirector);
  }
} else {
  const server = app.listen(PORT, BIND_HOST, () => {
    log(`Frontend on http://${BIND_HOST}:${PORT} (auth=${AUTH_MODE})  ->  proxying /api to ${BACKEND_URL}`);
  });
  servers.push(server);
  if (!/^https:\/\//i.test(PUBLIC_BASE_URL)) {
    logWarn('ยังไม่ได้เปิด HTTPS (HTTPS_PFX_PATH / HTTPS_CERT_PATH) และไม่มี reverse proxy ที่ทำ HTTPS — ห้ามใช้ใน production (ARB ACR-001)');
  }
}
if (AUTH_MODE === 'off') logWarn('AUTH_MODE=off — ไม่มีการ sign-in ห้ามใช้ใน production (ARB ACR-001)');

let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  log(`${signal} received, shutting down...`);
  let open = servers.length;
  for (const s of servers) s.close(() => { open -= 1; if (open === 0) process.exit(0); });
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('message', (msg) => {
  if (msg === 'shutdown') shutdown('pm2 shutdown');
});
