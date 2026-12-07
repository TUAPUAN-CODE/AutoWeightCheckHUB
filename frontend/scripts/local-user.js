'use strict';

/**
 * จัดการบัญชีของโหมด AUTH_MODE=local จากเครื่อง server (ใช้ตอนยังไม่มี admin หรือ admin ลืมรหัส)
 *
 *   node scripts/local-user.js list
 *   node scripts/local-user.js add <username> <viewer|qc|supervisor|admin>    (ถามรหัสผ่านแบบไม่แสดงบนจอ)
 *   node scripts/local-user.js reset <username>                               (ตั้งรหัสใหม่ + ปลดล็อก)
 *   node scripts/local-user.js disable <username> | enable <username>
 *
 * อ่านที่อยู่ไฟล์จาก LOCAL_AUTH_DIR ใน .env (เหมือนที่ frontend ใช้) — รหัสผ่านไม่อยู่ใน argument (จะติด history ของ shell)
 */

const path = require('path');
const readline = require('readline');
const fs = require('fs');

require('dotenv').config({ path: process.env.AW_ENV_FILE || path.join(__dirname, '..', '..', '.env') });
const dataDir = process.env.LOCAL_AUTH_DIR || path.join(__dirname, '..', 'data');
const file = path.join(dataDir, 'local-users.json');
const { hashPassword, passwordPolicyError, ROLE_NAMES } = require('../local-auth');

const load = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { users: [], next: 1 }; } };
const save = (m) => {
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = `${file}.cli.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(m, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, file);
};

function askHidden(q) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(s); };
    rl.question(q, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
  });
}
async function newPassword(username) {
  const a = await askHidden('รหัสผ่านใหม่: ');
  const bad = passwordPolicyError(a, username);
  if (bad) throw new Error(bad);
  if (a !== (await askHidden('ยืนยันรหัสผ่าน: '))) throw new Error('รหัสผ่านสองครั้งไม่ตรงกัน');
  return hashPassword(a);
}

(async () => {
  const [cmd, username, role] = process.argv.slice(2);
  const m = load();
  const u = username ? m.users.find((x) => x.username.toLowerCase() === username.toLowerCase()) : null;
  switch (cmd) {
    case 'list':
      for (const x of m.users) console.log(`${x.username}\t${x.role}\t${x.active ? 'active' : 'disabled'}\t${x.locked_until > Date.now() ? 'LOCKED' : ''}`);
      break;
    case 'add':
      if (!username || !ROLE_NAMES[role]) throw new Error('ใช้: add <username> <viewer|qc|supervisor|admin>');
      if (!/^[A-Za-z0-9._-]{2,50}$/.test(username)) throw new Error('ชื่อผู้ใช้ใช้ได้เฉพาะ A-Z a-z 0-9 . _ -');
      if (u) throw new Error('มีชื่อผู้ใช้นี้แล้ว');
      m.users.push({ id: m.next++, username, display_name: username, password_hash: await newPassword(username), role, active: true, must_change: false, ver: 1, failed: 0, locked_until: 0, last_login: 0, created: Date.now() });
      save(m); console.log(`สร้าง ${username} (${role}) แล้ว`);
      break;
    case 'reset':
      if (!u) throw new Error('ไม่พบผู้ใช้');
      u.password_hash = await newPassword(u.username); u.failed = 0; u.locked_until = 0; u.ver += 1; u.must_change = false;
      save(m); console.log('ตั้งรหัสใหม่และปลดล็อกแล้ว (session เก่าใช้ไม่ได้)');
      break;
    case 'disable': case 'enable':
      if (!u) throw new Error('ไม่พบผู้ใช้');
      u.active = cmd === 'enable'; u.ver += 1;
      save(m); console.log(`${cmd} ${u.username} แล้ว`);
      break;
    default:
      console.log('ใช้: list | add <username> <role> | reset <username> | disable <username> | enable <username>');
  }
})().catch((e) => { console.error(e.message); process.exit(1); });
