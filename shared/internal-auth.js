'use strict';

/**
 * internal-auth.js — ลายเซ็นระหว่าง frontend (ตัวเดียวที่ได้รับอนุญาต) กับ backend
 *
 * frontend ยืนยันตัวผู้ใช้กับ Microsoft Entra ID แล้วส่งต่อคำขอ /api ไปที่ backend พร้อม header:
 *   x-aw-user  = base64url(JSON ของผู้ใช้ { sub, name, upn, roles })
 *   x-aw-ts    = เวลาที่เซ็น (ms)
 *   x-aw-sig   = HMAC-SHA256(INTERNAL_AUTH_SECRET, "v1\n<METHOD>\n<path+query>\n<ts>\n<x-aw-user>")
 *
 * backend ตรวจลายเซ็น + อายุไม่เกิน MAX_SKEW_MS ทุกคำขอ — ใครเรียกพอร์ต 8000 ตรง ๆ โดยไม่ผ่าน frontend
 * จะไม่มี secret จึงปลอมตัวตน/สิทธิ์ไม่ได้ (ใช้ร่วมกับการผูก backend ไว้ที่ 127.0.0.1 + firewall)
 * ไฟล์นี้ใช้ร่วมกันทั้ง backend และ frontend — ไม่ใช้ library เพิ่ม ใช้ crypto ของ Node
 */

const crypto = require('crypto');

const HEADER_USER = 'x-aw-user';
const HEADER_TS = 'x-aw-ts';
const HEADER_SIG = 'x-aw-sig';
const MAX_SKEW_MS = 60 * 1000;
const MIN_SECRET_LENGTH = 32;

function payload(method, pathAndQuery, ts, userB64) {
  return `v1\n${String(method).toUpperCase()}\n${pathAndQuery}\n${ts}\n${userB64}`;
}

function hmac(secret, data) {
  return crypto.createHmac('sha256', secret).update(data).digest('base64url');
}

function secretProblem(secret) {
  if (!secret) return 'INTERNAL_AUTH_SECRET ยังไม่ได้ตั้งค่า';
  if (String(secret).length < MIN_SECRET_LENGTH) return `INTERNAL_AUTH_SECRET ต้องยาวอย่างน้อย ${MIN_SECRET_LENGTH} ตัวอักษร`;
  return null;
}

/**
 * header ที่ frontend แนบไปกับคำขอที่ส่งต่อให้ backend
 * @param {string} secret
 * @param {string} method
 * @param {string} pathAndQuery - pathname + search ของ URL ที่ส่งจริง เช่น "/api/sessions?page=1"
 * @param {object|null} user - { sub, name, upn, roles } (null = ไม่ระบุตัว ใช้ตอน AUTH_MODE=off)
 */
function sign(secret, method, pathAndQuery, user) {
  const ts = String(Date.now());
  const userB64 = Buffer.from(JSON.stringify(user || { anonymous: true, roles: [] }), 'utf8').toString('base64url');
  return {
    [HEADER_USER]: userB64,
    [HEADER_TS]: ts,
    [HEADER_SIG]: hmac(secret, payload(method, pathAndQuery, ts, userB64)),
  };
}

/**
 * ตรวจ header ที่ backend ได้รับ
 * @returns {{ ok: true, user: object } | { ok: false, reason: string }}
 */
function verify(secret, method, pathAndQuery, headers, now = Date.now()) {
  const userB64 = headers[HEADER_USER];
  const ts = headers[HEADER_TS];
  const sig = headers[HEADER_SIG];
  if (!userB64 || !ts || !sig) return { ok: false, reason: 'missing signature' };
  if (!/^\d{10,16}$/.test(ts)) return { ok: false, reason: 'bad timestamp' };
  if (Math.abs(now - Number(ts)) > MAX_SKEW_MS) return { ok: false, reason: 'signature expired' };

  const expected = Buffer.from(hmac(secret, payload(method, pathAndQuery, ts, userB64)));
  const given = Buffer.from(String(sig));
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
    return { ok: false, reason: 'bad signature' };
  }
  try {
    const user = JSON.parse(Buffer.from(userB64, 'base64url').toString('utf8'));
    if (!user || typeof user !== 'object') return { ok: false, reason: 'bad user' };
    if (!Array.isArray(user.roles)) user.roles = [];
    return { ok: true, user };
  } catch {
    return { ok: false, reason: 'bad user' };
  }
}

module.exports = { sign, verify, secretProblem, HEADER_USER, HEADER_TS, HEADER_SIG, MAX_SKEW_MS };
