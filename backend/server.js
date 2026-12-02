'use strict';

/**
 * Auto Weight Backend (Node.js)
 * =============================
 * พอร์ตมาจาก main.py (FastAPI) — พฤติกรรมเหมือนเดิมทุกอย่าง:
 * อ่านน้ำหนักจากเครื่องชั่งผ่าน TCP แล้ว insert ลงตาราง Auto(id, weight, time_stamp)
 * ที่มีอยู่แล้วใน SQL Server โดยไม่แก้โครงสร้างตารางเดิม
 *
 * ของใหม่: เปิด REST API ให้ frontend (SPC dashboard) ดึงข้อมูลจริงไปแสดงได้
 *
 * รันด้วย:  npm start   หรือ   pm2 start ecosystem.config.js
 */

const crypto = require('crypto');
const express = require('express');
const cors = require('cors');

const config = require('./src/config');
const logger = require('./src/logger');
const routes = require('./src/routes');
const manager = require('./src/scale-manager');
const db = require('./src/db');
const auth = require('./src/security/auth');

const app = express();
app.disable('x-powered-by'); // ไม่บอกว่าใช้ Express (ลดข้อมูลให้ผู้โจมตี)
app.set('etag', false);

// ---- security headers ของ API (JSON) ----
app.use((req, res, next) => {
  req.id = crypto.randomBytes(6).toString('hex');
  res.set({
    'X-Request-Id': req.id,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Cache-Control': 'no-store',
  });
  next();
});

// CORS: เดิมเปิดให้ทุกเว็บ (*) — ตอนนี้อนุญาตเฉพาะ origin ที่ตั้งใน TRUSTED_ORIGINS (หน้าเว็บปกติเรียกผ่าน proxy origin เดียวกัน ไม่ต้องใช้ CORS)
app.use(cors({ origin: (o, cb) => cb(null, Boolean(o) && auth.CFG.trustedOrigins.includes(o.replace(/\/$/, ''))), credentials: true }));
app.use(express.json({ limit: '256kb' }));

// error 5xx: ไม่ส่งรายละเอียดภายใน (ชื่อเครื่อง DB, SQL error) ให้ผู้ใช้ — ส่งรหัสอ้างอิงแทน แล้วเก็บข้อความจริงใน log
app.use((req, res, next) => {
  const json = res.json.bind(res);
  res.json = (body) => {
    if (res.statusCode >= 500 && body && typeof body === 'object' && body.error && process.env.EXPOSE_ERRORS !== 'true') {
      logger.error(`[${req.id}] ${req.method} ${req.originalUrl.split('?')[0]} -> ${res.statusCode}: ${body.error}`);
      return json({ error: `เกิดข้อผิดพลาดในระบบ (รหัสอ้างอิง ${req.id})`, ref: req.id });
    }
    return json(body);
  };
  next();
});

// ทุก endpoint ผ่านตัวตรวจสิทธิ์ก่อน (login / role / rate limit / CSRF / audit)
const guard = auth.guard();
app.use('/api', guard, express.Router().use('/auth', auth.router), routes);
// alias ให้เข้ากันได้กับ endpoint เดิมของฝั่ง Python (/status, /recent, /start, /stop) — ผ่านตัวตรวจสิทธิ์เหมือนกัน
app.use('/', guard, express.Router().use('/auth', auth.router), routes);

app.get('/', (_req, res) => {
  res.json({
    message: 'Auto Weight Backend (Node.js) is running',
    endpoints: [
      'GET    /api/status',
      'GET    /api/scales',
      'POST   /api/scales',
      'PUT    /api/scales/:id',
      'DELETE /api/scales/:id',
      'GET    /api/codes/groups',
      'GET    /api/codes/products?group=XXX',
      'POST   /api/sessions/start   { scaleId, groupCode, productCode }',
      'POST   /api/sessions/stop    { scaleId }',
      'GET    /api/sessions?sortBy=&sortDir=&page=&pageSize=&scaleId=&line=&serialNo=&groupCode=&productCode=&shift=&status=&from=&to=',
      'GET    /api/sessions/:id',
      'GET    /api/sessions/:id/weights',
      'GET    /api/weights/history?limit=4000&scaleId=1',
      'GET    /api/weights?sinceId=123&limit=500&scaleId=1',
      'GET    /api/weights/range?from=ISO&to=ISO&scaleId=1',
      'GET    /api/recent?limit=20&scaleId=1',
      'POST   /api/start { scaleId }',
      'POST   /api/stop  { scaleId }',
      'GET    /api/cw/:id/live',
      'GET    /api/cw/:id/pieces?sinceId=&limit=',
      'GET    /api/cw/:id/range?from=ISO&to=ISO',
      'GET    /api/cw/:id/summary?from=ISO&to=ISO',
      'GET    /api/cw/:id/events?from=&to=&limit=',
      'GET    /api/cw/:id/snapshots?from=&to=',
    ],
  });
});

app.use((req, res) => res.status(404).json({ error: `ไม่พบ endpoint ${req.method} ${req.path}` }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, _next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'รูปแบบข้อมูล (JSON) ไม่ถูกต้อง' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'ข้อมูลที่ส่งมาใหญ่เกินไป' });
  logger.error(`[${req.id}] Unhandled: ${err.stack || err.message}`);
  res.status(500).json({ error: err.message });
});

// BACKEND_HOST=127.0.0.1 = รับเฉพาะจาก frontend proxy ในเครื่องเดียวกัน (แนะนำ) · ค่าเดิม 0.0.0.0 = ทุกเครื่องในเครือข่าย
const HOST = process.env.BACKEND_HOST || '0.0.0.0';
const server = app.listen(config.port, HOST, async () => {
  logger.info(`HTTP listening on http://${HOST}:${config.port}`);
  await auth.init();
  logger.info(`DB      ${config.db.server}:${config.db.port}/${config.db.database} (enabled=${config.dbEnabled})`);
  logger.info(`DB(WC)  ${config.dbWc.enabled ? `${config.dbWc.server}:${config.dbWc.port}/${config.dbWc.database}` : 'disabled'}`);
  await manager.init(); // โหลดเครื่องชั่งทั้งหมดจาก dbo.Scales แล้วเปิดการเชื่อมต่อ
});

let shuttingDown = false;
async function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`${signal} received, shutting down...`);

  manager.stopAll();
  server.close();
  await db.close();

  // เผื่อมี handle ค้าง ไม่ให้ pm2 ต้องรอจน timeout
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('message', (msg) => {
  if (msg === 'shutdown') shutdown('pm2 shutdown'); // pm2 บน Windows ส่ง message นี้แทน signal
});
process.on('unhandledRejection', (err) => {
  logger.error(`Unhandled rejection: ${err && err.stack ? err.stack : err}`);
});
