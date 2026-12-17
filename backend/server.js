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

const express = require('express');

const config = require('./src/config');
const logger = require('./src/logger');
const auth = require('./src/auth');
const { warnIfInsecure } = require('./src/sql-tls');
const routes = require('./src/routes');
const manager = require('./src/scale-manager');
const db = require('./src/db');

auth.checkConfig(); // AUTH_MODE=entra ต้องมี INTERNAL_AUTH_SECRET — ไม่งั้นหยุดตั้งแต่ตอน start
warnIfInsecure(config.db.tls, 'DB');
if (config.dbWc.enabled) warnIfInsecure(config.dbWc.tls, 'DB(WC)');

const app = express();
app.disable('x-powered-by');

// ไม่เปิด CORS: browser เรียก API ผ่าน frontend (origin เดียวกัน) เท่านั้น — ACR-004
app.use(express.json());

// ทุกคำขอ (ยกเว้น /api/health) ต้องมาจาก frontend ที่เซ็นด้วย INTERNAL_AUTH_SECRET แล้วตรวจสิทธิ์ตาม role — ACR-001/004
app.use(auth.authenticate, auth.authorize);

// audit trail: ทุกคำขอที่แก้ข้อมูล บันทึกว่าใคร ทำอะไร ผลเป็นอย่างไร
app.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  res.on('finish', () => logger.info(`audit: ${auth.actor(req) || 'anonymous'} ${req.method} ${req.originalUrl} -> ${res.statusCode}`));
  next();
});

app.use('/api', routes);
// alias ให้เข้ากันได้กับ endpoint เดิมของฝั่ง Python (/status, /recent, /start, /stop)
app.use('/', routes);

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
app.use((err, _req, res, _next) => {
  logger.error(`Unhandled: ${err.stack || err.message}`);
  res.status(500).json({ error: err.message });
});

// ผูกไว้ที่ 127.0.0.1 เป็นค่าเริ่มต้น: เครื่องอื่นในเครือข่ายเรียกพอร์ตนี้ตรง ๆ ไม่ได้ ต้องผ่าน frontend — ACR-004
const server = app.listen(config.port, config.host, async () => {
  logger.info(`HTTP listening on http://${config.host}:${config.port} (AUTH_MODE=${config.auth.mode}, signed requests=${config.auth.internalSecret ? 'required' : 'off'})`);
  if (!['127.0.0.1', 'localhost', '::1'].includes(config.host)) {
    logger.warn(`BACKEND_HOST=${config.host} — backend รับการเชื่อมต่อจากเครื่องอื่นได้ ต้องจำกัดด้วย firewall ให้เหลือเฉพาะ frontend/reverse proxy (ARB ACR-004)`);
  }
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
// กันพลาด: error จาก node-opcua (สายเครื่อง checkweigher หลุด) ต้องไม่ทำให้ backend ทั้งตัวดับ
// — เครื่องที่มีปัญหาจะต่อใหม่เอง ส่วนเครื่องอื่นทำงานต่อ / error อื่นยังปิดโปรเซสให้ pm2 เปิดใหม่ตามเดิม
process.on('uncaughtException', (err) => {
  const stack = err && err.stack ? err.stack : String(err);
  if (/node-opcua/i.test(stack)) {
    logger.error(`OPC UA error ที่ไม่มีตัวรับ (backend ทำงานต่อ): ${stack}`);
    return;
  }
  logger.error(`Uncaught exception: ${stack}`);
  process.exit(1);
});
process.on('unhandledRejection', (err) => {
  logger.error(`Unhandled rejection: ${err && err.stack ? err.stack : err}`);
});
