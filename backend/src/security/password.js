'use strict';

/**
 * เก็บรหัสผ่านแบบ hash ด้วย scrypt (มีใน Node.js เอง ไม่ต้องติดตั้ง library เพิ่ม — memory-hard ตามคำแนะนำของ OWASP)
 *
 *   รูปแบบที่เก็บ:  scrypt$<N>$<r>$<p>$<salt base64url>$<hash base64url>
 *
 * - salt สุ่มใหม่ทุกครั้ง (16 byte) → รหัสเดียวกันได้ hash ต่างกัน, ตาราง rainbow ใช้ไม่ได้
 * - เทียบด้วย timingSafeEqual → วัดเวลาตอบแล้วเดารหัสทีละตัวไม่ได้
 * - เก็บค่า N/r/p ไว้กับ hash → วันหลังเพิ่มความแข็งได้โดยรหัสเดิมยังใช้ได้ (needsRehash)
 */

const crypto = require('crypto');

const PARAMS = { N: 32768, r: 8, p: 1 }; // ~32 MB ต่อครั้ง, ราว 50–100 ms บนเครื่อง server ทั่วไป
const KEYLEN = 64;
const MAXMEM = 128 * 1024 * 1024;

function scrypt(password, salt, { N, r, p }) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(String(password).normalize('NFKC'), salt, KEYLEN, { N, r, p, maxmem: MAXMEM }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, PARAMS);
  return ['scrypt', PARAMS.N, PARAMS.r, PARAMS.p, salt.toString('base64url'), key.toString('base64url')].join('$');
}

async function verifyPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, N, r, p, saltB64, keyB64] = parts;
  const expected = Buffer.from(keyB64, 'base64url');
  try {
    const actual = await scrypt(password, Buffer.from(saltB64, 'base64url'), { N: Number(N), r: Number(r), p: Number(p) });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

function needsRehash(stored) {
  const parts = String(stored || '').split('$');
  return parts[0] !== 'scrypt' || Number(parts[1]) < PARAMS.N || Number(parts[2]) !== PARAMS.r || Number(parts[3]) !== PARAMS.p;
}

// hash จำลอง — ใช้เทียบตอน "ไม่มีชื่อผู้ใช้นี้" ให้ใช้เวลาเท่ากับกรณีมีผู้ใช้ (เดาไม่ได้ว่าชื่อไหนมีอยู่จริง)
let dummyHash = null;
async function dummyVerify(password) {
  if (!dummyHash) dummyHash = await hashPassword(crypto.randomBytes(12).toString('hex'));
  await verifyPassword(password, dummyHash);
  return false;
}

/** กติการหัสผ่านใหม่ (ตอนตั้ง/เปลี่ยนรหัส) — บัญชีเริ่มต้นที่ระบบสร้างให้ไม่ผ่านด่านนี้ */
function passwordPolicyError(password, username) {
  const p = String(password || '');
  if (p.length < 8) return 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัวอักษร';
  if (p.length > 128) return 'รหัสผ่านยาวเกิน 128 ตัวอักษร';
  if (username && p.toLowerCase().includes(String(username).toLowerCase())) return 'รหัสผ่านต้องไม่มีชื่อผู้ใช้อยู่ในนั้น';
  const kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter((re) => re.test(p)).length;
  if (kinds < 3) return 'รหัสผ่านต้องมีอย่างน้อย 3 ใน 4 แบบ: ตัวพิมพ์เล็ก, ตัวพิมพ์ใหญ่, ตัวเลข, สัญลักษณ์';
  return null;
}

module.exports = { hashPassword, verifyPassword, needsRehash, dummyVerify, passwordPolicyError };
