'use strict';

/**
 * จัดการบัญชีผู้ใช้จากเครื่อง server (ใช้ตอนยังไม่มี admin หรือ admin ลืมรหัส)
 *
 *   node scripts/user.js list
 *   node scripts/user.js add <username> <viewer|qc|admin>     (ถามรหัสผ่านแบบไม่แสดงบนจอ)
 *   node scripts/user.js reset <username>                     (ตั้งรหัสใหม่ + ปลดล็อก)
 *   node scripts/user.js disable <username> | enable <username>
 *
 * รหัสผ่านไม่อยู่ใน argument (จะติดใน history ของ shell) — พิมพ์ตอนถาม
 */

const readline = require('readline');
const store = require('../src/security/store');
const pw = require('../src/security/password');
const db = require('../src/db');

function askHidden(q) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
    rl._writeToOutput = (s) => { if (s.includes(q)) rl.output.write(s); else rl.output.write(''); };
    rl.question(q, (a) => { rl.close(); process.stdout.write('\n'); resolve(a); });
  });
}

async function newPassword(username) {
  const a = await askHidden('รหัสผ่านใหม่: ');
  const bad = pw.passwordPolicyError(a, username);
  if (bad) throw new Error(bad);
  if (a !== (await askHidden('ยืนยันรหัสผ่าน: '))) throw new Error('รหัสผ่านสองครั้งไม่ตรงกัน');
  return pw.hashPassword(a);
}

(async () => {
  const [cmd, username, role] = process.argv.slice(2);
  await store.init();
  const u = username ? await store.findUserByName(username) : null;
  switch (cmd) {
    case 'list':
      for (const x of await store.listUsers()) console.log(`${x.id}\t${x.username}\t${x.role}\t${x.active ? 'active' : 'disabled'}\t${x.locked_until && x.locked_until > new Date() ? 'LOCKED' : ''}`);
      break;
    case 'add':
      if (!username || !['viewer', 'qc', 'admin'].includes(role)) throw new Error('ใช้: add <username> <viewer|qc|admin>');
      if (u) throw new Error('มีชื่อผู้ใช้นี้แล้ว');
      await store.createUser({ username, display_name: username, password_hash: await newPassword(username), role, must_change: false });
      console.log(`สร้าง ${username} (${role}) แล้ว`);
      break;
    case 'reset':
      if (!u) throw new Error('ไม่พบผู้ใช้');
      await store.updateUser(u.id, { password_hash: await newPassword(u.username), failed_count: 0, locked_until: null, password_changed_at: new Date() });
      await store.deleteSessionsForUser(u.id);
      console.log('ตั้งรหัสใหม่และปลดล็อกแล้ว');
      break;
    case 'disable': case 'enable':
      if (!u) throw new Error('ไม่พบผู้ใช้');
      await store.updateUser(u.id, { active: cmd === 'enable' });
      if (cmd === 'disable') await store.deleteSessionsForUser(u.id);
      console.log(`${cmd} ${u.username} แล้ว`);
      break;
    default:
      console.log('ใช้: list | add <username> <role> | reset <username> | disable <username> | enable <username>');
  }
  await store.audit({ username: 'cli', action: `cli_${cmd || 'help'}`, detail: username || null }).catch(() => {});
})().then(() => db.close().catch(() => {}).then(() => process.exit(0)), (err) => { console.error(err.message); process.exit(1); });
