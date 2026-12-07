'use strict';

/**
 * gen-openapi.js — สร้าง backend/openapi.json (OpenAPI 3.0) จากเส้นทางจริงของ Express + กฎสิทธิ์ใน src/auth.js (NF5.06)
 *
 *   node backend/scripts/gen-openapi.js            เขียน backend/openapi.json
 *   node backend/scripts/gen-openapi.js --check    ตรวจว่าไฟล์ตรงกับโค้ดปัจจุบัน (ใช้ใน CI / ก่อน deploy) — ไม่ตรง = รหัสออก 1
 *
 * path + method + สิทธิ์ขั้นต่ำมาจากโค้ดจริงเสมอ (เพิ่ม route ใหม่แล้วลืมใส่คำอธิบาย → ขึ้น "(ยังไม่มีคำอธิบาย)" และ --check เตือน)
 * คำอธิบาย / พารามิเตอร์ query เขียนในตาราง DOC ด้านล่าง
 * ให้ดูแบบออนไลน์: GET /api/openapi.json (ต้องเข้าสู่ระบบ)
 */

const fs = require('fs');
const path = require('path');
process.env.DB_ENABLED = process.env.DB_ENABLED || 'false';
const routes = require('../src/routes');
const auth = require('../src/auth');

const FILE = path.join(__dirname, '..', 'openapi.json');
const LEVEL = (m, p) => {
  for (const [rm, re, lvl] of auth.RULES) if (rm === m && re.test(p)) return lvl;
  return m === 'GET' || m === 'HEAD' ? 'viewer' : 'admin';
};

const q = (name, desc, type = 'string') => ({ name, in: 'query', required: false, description: desc, schema: { type } });
const DOC = {
  'GET /health': ['ตรวจว่า backend ทำงาน (ไม่ต้องเข้าสู่ระบบ ไม่มีข้อมูล)', []],
  'GET /openapi.json': ['คำอธิบาย API ฉบับนี้ (OpenAPI 3)', []],
  'GET /status': ['สถานะเครื่องชั่งทั้งหมด + ฐานข้อมูล', []],
  'GET /scales': ['ทะเบียนเครื่องชั่ง', []],
  'POST /scales': ['เพิ่มเครื่องชั่ง (ip, port, line, serialNo, note, deviceType, enabled)', []],
  'PUT /scales/{id}': ['แก้ไข / เปิด-ปิดใช้งานเครื่องชั่ง', []],
  'DELETE /scales/{id}': ['ลบเครื่องชั่ง (มีประวัติแล้ว → ปิดใช้งานแทน ข้อมูลไม่หาย)', []],
  'GET /codes/groups': ['รายการ Group Code', []],
  'GET /codes/products': ['รายการ Product Code ของกลุ่ม', [q('group', 'Group Code')]],
  'GET /specs/status': ['สถานะที่มาของค่าควบคุม (เครื่อง | ฐานข้อมูล) และสำเนา WGTCHR', []],
  'GET /specs/resolve': ['ค่าควบคุมที่จะใช้ตอนเริ่มเอกสาร', [q('code', 'Product Code')]],
  'GET /specs/product': ['ค่าควบคุมของสินค้า (ค่าจาก WGTCHR + ค่าที่ปรับหน้างาน)', [q('code', 'Product Code')]],
  'PUT /specs/product': ['ปรับค่าควบคุมสินค้าหน้างาน', []],
  'DELETE /specs/product': ['ล้างค่าที่ปรับหน้างาน (กลับไปใช้ค่า WGTCHR)', [q('code', 'Product Code')]],
  'GET /specs/overrides': ['รายการสินค้าที่ปรับค่าหน้างานไว้', []],
  'GET /specs/search': ['ค้นหาสินค้า', [q('q', 'คำค้น')]],
  'POST /specs/sync': ['ซิงก์สำเนาข้อมูลสินค้าจาก WGTCHR', []],
  'POST /sessions/start': ['เริ่มเอกสาร (scaleId, groupCode, productCode, inspectorName, remark, startTime, endTime)', []],
  'POST /sessions/stop': ['หยุดเอกสารที่กำลังทำ (scaleId)', []],
  'GET /sessions': ['ประวัติเอกสาร — เรียง/กรอง/แบ่งหน้า', [q('sortBy', 'คอลัมน์ที่เรียง'), q('sortDir', 'asc|desc'), q('page', 'หน้า', 'integer'), q('pageSize', 'จำนวนต่อหน้า (สูงสุด 1000)', 'integer'), q('scaleId', 'เครื่อง', 'integer'), q('line', 'Line'), q('serialNo', 'S/N'), q('groupCode', 'Group Code'), q('productCode', 'Product Code'), q('shift', 'DS|NS'), q('status', 'running|completed|aborted'), q('from', 'ตั้งแต่ (ISO)'), q('to', 'ถึง (ISO)')]],
  'GET /sessions/{id}': ['รายละเอียดเอกสาร', []],
  'PUT /sessions/{id}': ['แก้เวลา/ผู้ตรวจ/หมายเหตุ (เอกสารที่ปิดแล้วต้องสิทธิ์ supervisor)', []],
  'GET /sessions/{id}/weights': ['ค่าน้ำหนักทั้งหมดของเอกสาร', [q('limit', 'จำนวนสูงสุด (≤ 200000)', 'integer')]],
  'GET /settings': ['การตั้งค่าระบบ', []],
  'PUT /settings': ['บันทึกการตั้งค่าระบบ', []],
  'GET /weights/history': ['ค่าน้ำหนักล่าสุด (เรียงเก่า→ใหม่)', [q('limit', 'จำนวน', 'integer'), q('scaleId', 'เครื่อง', 'integer')]],
  'GET /weights/range': ['ค่าน้ำหนักตามช่วงเวลา', [q('from', 'ISO'), q('to', 'ISO'), q('scaleId', 'เครื่อง', 'integer')]],
  'GET /weights/scope-stats': ['สถิติรวมทั้งช่วง/ทั้งเอกสาร (ไม่จำกัดจำนวนชิ้น)', [q('scaleId', 'เครื่อง', 'integer'), q('from', 'ISO'), q('to', 'ISO'), q('sessionId', 'เอกสาร', 'integer')]],
  'GET /analytics/buckets': ['สรุปเป็นแท่งตามช่วงเวลา (จำนวน/เฉลี่ย/SD/min/max/เกินเกณฑ์)', [q('scaleId', 'เครื่อง', 'integer'), q('from', 'ISO'), q('to', 'ISO'), q('unit', 'minute|hour|day|month|year'), q('step', 'จำนวน unit ต่อแท่ง', 'integer')]],
  'GET /summary/lines': ['สรุปผลรายไลน์รายวัน', [q('date', 'วันที่ (YYYY-MM-DD)')]],
  'GET /weights': ['ค่าน้ำหนักใหม่หลัง id ที่ระบุ (polling)', [q('sinceId', 'id ล่าสุดที่มีแล้ว', 'integer'), q('limit', 'จำนวน', 'integer'), q('scaleId', 'เครื่อง', 'integer')]],
  'GET /recent': ['แถวล่าสุด', [q('limit', 'จำนวน', 'integer'), q('scaleId', 'เครื่อง', 'integer')]],
  'POST /start': ['เปิดการอ่านค่าของเครื่อง (scaleId)', []],
  'POST /stop': ['ตัดการอ่านค่าของเครื่อง (scaleId)', []],
  'GET /cw/{id}/live': ['สถานะสด checkweigher', []],
  'GET /cw/{id}/pieces': ['ชิ้นงานล่าสุด', [q('sinceId', 'id', 'integer'), q('limit', 'จำนวน', 'integer')]],
  'GET /cw/{id}/range': ['ชิ้นงานตามช่วงเวลา', [q('from', 'ISO'), q('to', 'ISO')]],
  'GET /cw/{id}/summary': ['สรุปผลช่วงเวลา', [q('from', 'ISO'), q('to', 'ISO')]],
  'GET /cw/{id}/events': ['เหตุการณ์ของเครื่อง', [q('from', 'ISO'), q('to', 'ISO'), q('limit', 'จำนวน', 'integer')]],
  'GET /cw/{id}/snapshots': ['สถิติที่บันทึกรายนาที', [q('from', 'ISO'), q('to', 'ISO')]],
};

function collect() {
  const out = [];
  const walk = (stack, prefix) => {
    for (const l of stack) {
      if (l.route) for (const m of Object.keys(l.route.methods)) out.push([m.toUpperCase(), prefix + l.route.path]);
      else if (l.handle && l.handle.stack) walk(l.handle.stack, prefix + '/cw'); // routes.js เดียวที่ซ้อน router (cw-routes)
    }
  };
  walk(routes.stack, '');
  return out;
}

function build() {
  const paths = {};
  const missing = [];
  for (const [method, p] of collect()) {
    const oa = p.replace(/:(\w+)/g, '{$1}');
    const key = `${method} ${oa}`;
    if (!DOC[key]) missing.push(key);
    const [summary, params] = DOC[key] || ['(ยังไม่มีคำอธิบาย)', []];
    const level = p === '/health' ? 'public' : LEVEL(method, p);
    const idParams = [...oa.matchAll(/\{(\w+)\}/g)].map((m) => ({ name: m[1], in: 'path', required: true, schema: { type: 'integer' } }));
    (paths[oa] = paths[oa] || {})[method.toLowerCase()] = {
      summary,
      'x-required-level': level,
      parameters: [...idParams, ...params],
      ...(['POST', 'PUT', 'DELETE'].includes(method) ? { requestBody: { required: false, content: { 'application/json': { schema: { type: 'object' } } } } } : {}),
      responses: {
        200: { description: 'สำเร็จ (JSON)' },
        ...(level === 'public' ? {} : { 401: { description: 'ยังไม่ได้เข้าสู่ระบบ / ไม่มีลายเซ็นจาก frontend' }, 403: { description: `สิทธิ์ไม่พอ (ต้องระดับ ${level} ขึ้นไป)` } }),
        400: { description: 'ข้อมูลที่ส่งมาไม่ถูกต้อง' },
        500: { description: 'ข้อผิดพลาดของระบบ / ฐานข้อมูล' },
      },
    };
  }
  const spec = {
    openapi: '3.0.3',
    info: {
      title: 'Auto Weight API',
      version: '1.0.0',
      description: 'REST/JSON ภายในของระบบ Auto Weight (ดึงข้อมูลน้ำหนัก / เอกสาร / สรุปผล). เรียกผ่านหน้าเว็บ (frontend ต่อ backend ด้วยลายเซ็น HMAC — ดู docs/SECURITY.md) ' +
        'ระบบอื่นที่ต้องดึงข้อมูลให้ขอบัญชี Viewer ผ่านผู้ดูแลระบบ. ระดับสิทธิ์: viewer < operator < supervisor < admin (x-required-level).',
    },
    servers: [{ url: '/api' }],
    security: [{ session: [] }],
    components: { securitySchemes: { session: { type: 'apiKey', in: 'cookie', name: 'aw_session', description: 'session cookie หลังเข้าสู่ระบบที่หน้าเว็บ (Entra ID หรือบัญชีในระบบ)' } } },
    paths,
  };
  return { spec, missing };
}

if (require.main === module) {
  const { spec, missing } = build();
  const text = `${JSON.stringify(spec, null, 2)}\n`;
  if (process.argv.includes('--check')) {
    let cur = '';
    try { cur = fs.readFileSync(FILE, 'utf8'); } catch { /* ไม่มีไฟล์ */ }
    if (cur !== text || missing.length) { console.error(missing.length ? `route ที่ยังไม่มีคำอธิบายใน DOC: ${missing.join(', ')}` : 'openapi.json ไม่ตรงกับโค้ด — รัน node backend/scripts/gen-openapi.js'); process.exit(1); }
    console.log('openapi.json ตรงกับโค้ดปัจจุบัน'); process.exit(0);
  }
  fs.writeFileSync(FILE, text);
  console.log(`เขียน ${FILE} — ${Object.values(spec.paths).reduce((n, p) => n + Object.keys(p).length, 0)} operations${missing.length ? ` · ยังไม่มีคำอธิบาย: ${missing.join(', ')}` : ''}`);
}
module.exports = { build };
