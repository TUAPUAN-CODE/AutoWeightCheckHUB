'use strict';

/**
 * backup-config.js — สำรอง "ไฟล์ตั้งค่าที่ไม่อยู่ใน Git" ทุกวัน (NF9.01) และกู้คืน/ตรวจสอบ (NF9.04)
 *
 *   node deploy/backup-config.js backup  --to D:\Backup\AutoWeight\config [--keep 30]
 *   node deploy/backup-config.js verify  --from D:\Backup\AutoWeight\config\2026-12-07T0200
 *   node deploy/backup-config.js restore --from D:\Backup\AutoWeight\config\2026-12-07T0200 [--force]
 *
 * สำรองอะไร: .env · ไฟล์ลับนอก repo (AW_ENV_FILE) · ใบรับรอง HTTPS (HTTPS_PFX_PATH / _CERT_PATH / _KEY_PATH / DB_CA_CERT*) ·
 *            ecosystem.config.js · ผู้ใช้โหมดบัญชีในระบบ (frontend/data/local-users.json) · openapi.json
 * ผลลัพธ์: โฟลเดอร์ <to>\<วันเวลา>\ มีไฟล์ที่คัดลอก + MANIFEST.json (SHA-256 ทุกไฟล์) — verify เทียบ hash กับไฟล์ที่เก็บไว้
 * เก็บย้อนหลัง --keep โฟลเดอร์ (ค่าเริ่มต้น 30) แล้วลบที่เก่ากว่า · ไฟล์ลับสำเนาในโฟลเดอร์ปลายทางต้องจำกัดสิทธิ์ (NTFS ACL เฉพาะผู้ดูแล)
 * restore ไม่ทับไฟล์ที่มีอยู่ถ้าไม่ใส่ --force (ไฟล์เดิมถูกเก็บเป็น .before-restore ก่อนเสมอ)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
require('dotenv').config({ path: process.env.AW_ENV_FILE || path.join(ROOT, '.env') });

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const cmd = process.argv[2];
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const exists = (f) => { try { return Boolean(f) && fs.statSync(f).isFile(); } catch { return false; } };

/** รายการไฟล์ที่ต้องสำรอง: { name (ชื่อในที่สำรอง), src (ตำแหน่งจริง) } */
function targets() {
  const e = process.env;
  const candidates = [
    ['dotenv', path.join(ROOT, '.env')],
    ['secrets-env', e.AW_ENV_FILE],
    ['ecosystem.config.js', path.join(ROOT, 'ecosystem.config.js')],
    ['https-pfx', e.HTTPS_PFX_PATH], ['https-cert', e.HTTPS_CERT_PATH], ['https-key', e.HTTPS_KEY_PATH],
    ['db-ca', e.DB_CA_CERT], ['db-wc-ca', e.DB_CA_CERT_WC],
    ['local-users.json', path.join(e.LOCAL_AUTH_DIR || path.join(ROOT, 'frontend', 'data'), 'local-users.json')],
    ['openapi.json', path.join(ROOT, 'backend', 'openapi.json')],
  ];
  return candidates.filter(([, src]) => exists(src)).map(([name, src]) => ({ name, src: path.resolve(src) }));
}

function backup() {
  const to = arg('to'); if (!to) throw new Error('ต้องระบุ --to <โฟลเดอร์ปลายทาง>');
  const d = new Date(); const p = (n) => String(n).padStart(2, '0');
  const dir = path.join(to, `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}`);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const files = targets().map((t) => { const dest = path.join(dir, t.name); fs.copyFileSync(t.src, dest); try { fs.chmodSync(dest, 0o600); } catch { /* Windows */ } return { name: t.name, source: t.src, sha256: sha(dest), bytes: fs.statSync(dest).size }; });
  if (!files.length) throw new Error('ไม่พบไฟล์ตั้งค่าที่จะสำรอง — ตรวจ path / AW_ENV_FILE');
  fs.writeFileSync(path.join(dir, 'MANIFEST.json'), JSON.stringify({ at: d.toISOString(), host: require('os').hostname(), files }, null, 1));
  const keep = Math.max(1, Number(arg('keep', 30)));
  const all = fs.readdirSync(to).filter((n) => /^\d{4}-\d{2}-\d{2}T\d{4}$/.test(n)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) fs.rmSync(path.join(to, old), { recursive: true, force: true });
  console.log(`สำรอง ${files.length} ไฟล์ → ${dir} (เก็บ ${Math.min(all.length, keep)} ชุด)`);
  for (const f of files) console.log(`  ${f.name}  ${f.bytes} B  ${f.sha256.slice(0, 12)}…`);
}

function load(from) {
  const m = JSON.parse(fs.readFileSync(path.join(from, 'MANIFEST.json'), 'utf8'));
  const bad = m.files.filter((f) => !exists(path.join(from, f.name)) || sha(path.join(from, f.name)) !== f.sha256);
  return { m, bad };
}

function verify() {
  const from = arg('from'); if (!from) throw new Error('ต้องระบุ --from <โฟลเดอร์ชุดสำรอง>');
  const { m, bad } = load(from);
  if (bad.length) { console.error(`ไม่ผ่าน: ไฟล์เสียหาย/หาย ${bad.map((b) => b.name).join(', ')}`); process.exit(1); }
  console.log(`ผ่าน: ${m.files.length} ไฟล์ตรงกับ MANIFEST (สำรองเมื่อ ${m.at})`);
}

function restore() {
  const from = arg('from'); if (!from) throw new Error('ต้องระบุ --from <โฟลเดอร์ชุดสำรอง>');
  const { m, bad } = load(from);
  if (bad.length) throw new Error(`ชุดสำรองเสียหาย (${bad.map((b) => b.name).join(', ')}) — ไม่กู้คืน`);
  for (const f of m.files) {
    const dest = f.source; const src = path.join(from, f.name);
    if (fs.existsSync(dest)) {
      if (!process.argv.includes('--force')) { console.log(`ข้าม ${dest} (มีอยู่แล้ว — ใช้ --force เพื่อทับ)`); continue; }
      fs.copyFileSync(dest, `${dest}.before-restore`);
    }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    console.log(`กู้คืน ${dest}`);
  }
}

try {
  ({ backup, verify, restore }[cmd] || (() => { console.log('ใช้: backup --to <dir> [--keep N] | verify --from <dir> | restore --from <dir> [--force]'); }))();
} catch (err) { console.error(err.message); process.exit(1); }
