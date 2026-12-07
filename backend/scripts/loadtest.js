'use strict';

/**
 * loadtest.js — ทดสอบโหลดแบบ "ผู้ใช้จำลอง" โดยไม่ต้องติดตั้งเครื่องมือเพิ่ม (NF3.02 / NF3.04 / NF8.01)
 *
 *   node backend/scripts/loadtest.js --url http://127.0.0.1:3000 --users 20,200,1000 --seconds 30 [--cookie "aw_session=…"] [--json out.json] [--skip-db]
 *
 * ผู้ใช้จำลอง 1 คน = เปิดหน้าจอค้างไว้เหมือนหน้างานจริง:  ครึ่งหนึ่งเป็น Dashboard (poll /api/weights ทุก 1 วินาที)
 * อีกครึ่งเป็น Monitor (poll /api/status ทุก 4 วินาที) แถมสลับเปิดหน้าประวัติ (/api/sessions) ทุก 10 วินาทีเป็นบางคน
 * ใช้ keep-alive เหมือน browser · วัด latency (p50/p95/p99), throughput, error — แล้วเทียบเกณฑ์ "หน้าจอรีเฟรชไม่เกิน 3 วินาที"
 *
 * ระวัง: ถ้า AUTH_MODE เปิดอยู่ต้องใส่ --cookie ของบัญชีที่ login แล้ว (ได้จาก DevTools → Application → Cookies → aw_session)
 * ทดสอบกับเครื่องจริงนอกเวลาผลิต — ผู้ใช้ 1,000 คนจะสร้างคำขอราว 700 ครั้ง/วินาที
 */

const http = require('http');
const https = require('https');
const fs = require('fs');

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d; };
const BASE = new URL(arg('url', 'http://127.0.0.1:3000'));
const LEVELS = String(arg('users', '20,200,1000')).split(',').map(Number).filter(Boolean);
const SECONDS = Number(arg('seconds', 30));
const COOKIE = arg('cookie', '');
const LIMIT_MS = Number(arg('limit-ms', 3000));
const SKIP_DB = process.argv.includes('--skip-db'); // ทดสอบแบบจำลอง (ไม่มี SQL Server) → ไม่ยิงหน้าประวัติที่ต้องใช้ DB

const lib = BASE.protocol === 'https:' ? https : http;
const pct = (a, p) => (a.length ? a[Math.min(a.length - 1, Math.floor((p / 100) * a.length))] : 0);

function runLevel(users) {
  const agent = new lib.Agent({ keepAlive: true, maxSockets: users, maxFreeSockets: users });
  const lat = []; let ok = 0; let fail = 0; const codes = {}; let stop = false;
  const hit = (p) => new Promise((resolve) => {
    const t0 = process.hrtime.bigint();
    const req = lib.request({ agent, hostname: BASE.hostname, port: BASE.port, path: p, method: 'GET', headers: COOKIE ? { cookie: COOKIE } : {}, timeout: 15000 }, (res) => {
      res.resume(); res.on('end', () => {
        lat.push(Number(process.hrtime.bigint() - t0) / 1e6);
        codes[res.statusCode] = (codes[res.statusCode] || 0) + 1;
        if (res.statusCode < 500 && res.statusCode !== 401 && res.statusCode !== 403) ok += 1; else fail += 1;
        resolve();
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', () => { lat.push(15000); fail += 1; codes.err = (codes.err || 0) + 1; resolve(); });
    req.end();
  });
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function user(i) {
    await sleep(Math.random() * 1000); // กระจายเวลาเริ่ม ไม่ยิงพร้อมกันเป๊ะ
    const kind = i % 2 === 0 ? 'dash' : 'mon'; let n = 0;
    while (!stop) {
      if (kind === 'dash') { await hit('/api/weights?limit=100'); await sleep(1000); }
      else { await hit('/api/status'); await sleep(4000); }
      if (!SKIP_DB && ++n % (kind === 'dash' ? 10 : 3) === 0 && i % 5 === 0) await hit('/api/sessions?page=1&pageSize=50');
    }
  }
  return new Promise((resolve) => {
    const started = Date.now();
    const tasks = Array.from({ length: users }, (_, i) => user(i));
    setTimeout(async () => { stop = true; await Promise.all(tasks); agent.destroy();
      const s = lat.slice().sort((a, b) => a - b); const secs = (Date.now() - started) / 1000;
      const r = { users, seconds: Math.round(secs), requests: lat.length, rps: Math.round(lat.length / secs), ok, fail, codes,
        p50: +pct(s, 50).toFixed(1), p95: +pct(s, 95).toFixed(1), p99: +pct(s, 99).toFixed(1), max: +(s[s.length - 1] || 0).toFixed(1), pass: pct(s, 95) <= LIMIT_MS && fail === 0 };
      resolve(r); }, SECONDS * 1000);
  });
}

(async () => {
  console.log(`โหลดเทสต์ ${BASE.origin} · ผู้ใช้จำลอง ${LEVELS.join(' / ')} คน · ระดับละ ${SECONDS} วินาที · เกณฑ์ p95 ≤ ${LIMIT_MS} ms และ error = 0`);
  const results = [];
  for (const u of LEVELS) {
    const r = await runLevel(u); results.push(r);
    console.log(`  ${String(u).padStart(5)} คน | ${String(r.requests).padStart(6)} คำขอ | ${String(r.rps).padStart(4)} req/s | p50 ${r.p50} ms | p95 ${r.p95} ms | p99 ${r.p99} ms | max ${r.max} ms | error ${r.fail} ${JSON.stringify(r.codes)} | ${r.pass ? 'ผ่าน' : 'ไม่ผ่าน'}`);
    await new Promise((res) => setTimeout(res, 2000));
  }
  const out = arg('json', '');
  if (out) fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), url: BASE.origin, seconds: SECONDS, results }, null, 1));
  process.exit(results.every((r) => r.pass) ? 0 : 1);
})();
