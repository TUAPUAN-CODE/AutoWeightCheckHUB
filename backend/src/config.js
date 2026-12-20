'use strict';

const path = require('path');

// โหลด .env จาก root ของโปรเจกต์ก่อน แล้วค่อยทับด้วย backend/.env ถ้ามี
// แล้วทับอีกชั้นด้วยไฟล์ลับนอก repo (AW_ENV_FILE เช่น C:\AutoWeight\secrets\autoweight.env — จำกัดสิทธิ์อ่านด้วย NTFS ACL)
// .env ทุกไฟล์อยู่ใน .gitignore — ห้าม commit รหัสผ่านลง git (ดู .env.example และ docs/SECURITY.md)
require('dotenv').config({ path: path.join(__dirname, '..', '..', '.env') });
require('dotenv').config({ path: path.join(__dirname, '..', '.env'), override: true });
if (process.env.AW_ENV_FILE) require('dotenv').config({ path: process.env.AW_ENV_FILE, override: true });

function num(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const v = Number(raw);
  return Number.isFinite(v) ? v : fallback;
}

function bool(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(raw.trim().toLowerCase());
}

function str(name, fallback) {
  const raw = process.env[name];
  return raw === undefined || raw.trim() === '' ? fallback : raw.trim();
}

/** DB_ENCRYPT: true (ค่าเริ่มต้น) | false | strict (TDS 8.0 — SQL Server 2022 ขึ้นไป) */
function encryptMode(name) {
  const raw = str(name, 'true').toLowerCase();
  if (raw === 'strict') return 'strict';
  return ['1', 'true', 'yes', 'on'].includes(raw);
}

/** ค่า TLS ของการเชื่อมต่อ SQL Server — ค่าเริ่มต้น: เข้ารหัส + ตรวจใบรับรองของ server */
function sqlTls(suffix) {
  return {
    encrypt: encryptMode(`DB_ENCRYPT${suffix}`),
    trustServerCertificate: bool(`DB_TRUST_CERT${suffix}`, false),
    // ชื่อที่ตรงกับ CN/SAN ในใบรับรองของ SQL Server (ใช้เมื่อ DB_SERVER เป็น IP)
    serverName: str(`DB_TLS_SERVER_NAME${suffix}`, ''),
    // ไฟล์ PEM ของ CA ภายในองค์กรที่ออกใบรับรองให้ SQL Server (ถ้าเครื่องยังไม่ trust CA นี้)
    caFile: str(`DB_CA_CERT${suffix}`, ''),
  };
}

const AUTH_MODES = ['off', 'entra', 'local'];
const authMode = str('AUTH_MODE', 'off').toLowerCase();
if (!AUTH_MODES.includes(authMode)) {
  throw new Error(`AUTH_MODE="${authMode}" ไม่ถูกต้อง — ใช้ได้: ${AUTH_MODES.join(' | ')}`);
}

module.exports = {
  port: num('PORT', 8000),
  // ผูก backend ไว้ที่ loopback — เข้าได้เฉพาะ frontend/reverse proxy บนเครื่องเดียวกัน (ACR-004)
  // เปลี่ยนเป็น 0.0.0.0 เฉพาะกรณี frontend อยู่คนละเครื่อง และต้องมี firewall + INTERNAL_AUTH_SECRET
  host: str('BACKEND_HOST', '127.0.0.1'),

  auth: {
    // off   = ไม่ยืนยันตัวตน (ใช้ได้เฉพาะช่วงทดสอบ — ห้ามใช้ใน production)
    // entra = frontend ยืนยันตัวกับ Microsoft Entra ID แล้ว backend บังคับสิทธิ์ตาม role (ACR-001)
    // local = frontend ยืนยันตัวด้วยบัญชีของระบบเอง (ชื่อผู้ใช้ + รหัสผ่าน ดู frontend/local-auth.js) — backend บังคับสิทธิ์ตาม role แบบเดียวกับ entra
    mode: authMode,
    // secret ร่วมระหว่าง frontend กับ backend (≥ 32 ตัวอักษร) — ตั้งแล้ว backend รับเฉพาะคำขอที่ frontend เซ็นเท่านั้น
    internalSecret: str('INTERNAL_AUTH_SECRET', ''),
    // แก้ไขเอกสารที่ปิดแล้ว (หน้า ประวัติ) ตอน AUTH_MODE=off — ตรวจที่ server ไม่ฝังในหน้าเว็บอีกต่อไป
    historyEditPassword: str('HISTORY_EDIT_PASSWORD', ''),
    // ชื่อ App role ใน Entra ID → ระดับสิทธิ์ในระบบ (แก้ได้ด้วย AUTH_ROLE_MAP='{"AutoWeight.Admin":"admin",...}')
    roleMap: (() => {
      const fallback = {
        'AutoWeight.Viewer': 'viewer',
        'AutoWeight.Operator': 'operator',
        'AutoWeight.Supervisor': 'supervisor',
        'AutoWeight.Admin': 'admin',
      };
      try { return Object.assign({}, fallback, JSON.parse(process.env.AUTH_ROLE_MAP || '{}')); } catch { return fallback; }
    })(),
  },

  device: {
    ip: process.env.DEVICE_IP || '192.168.1.111',
    port: num('DEVICE_PORT', 1052),
    // TCP keepalive: เงียบนานเท่านี้ (ms) แล้ว OS เริ่มส่ง probe ถามปลายทาง — ไม่ตอบ = สายตายจริง จึงต่อใหม่
    // (ไม่ตัดการเชื่อมต่อเพียงเพราะเครื่องชั่งไม่ส่งข้อมูล; SOCKET_TIMEOUT_SEC เดิมไม่ใช้แล้ว)
    keepAliveMs: num('KEEPALIVE_SEC', 10) * 1000,
    reconnectDelayMs: num('RECONNECT_DELAY_SEC', 5) * 1000,
    // กันไม่ให้ insert ถี่เกินไป (วินาที) — 0 = เก็บทุกค่าที่อ่านได้
    minInsertIntervalMs: num('MIN_INSERT_INTERVAL_SEC', 0) * 1000,
    // รูปแบบข้อความจากเครื่องชั่ง เช่น "GW+ 0052.5 g,cx11," หรือ "07GW+ 0045.5 g,cx11,"
    weightPattern: process.env.WEIGHT_REGEX || 'GW\\+\\s*(-?\\d+(?:\\.\\d+)?)\\s*g',
  },

  db: {
    server: process.env.DB_SERVER || 'localhost',
    port: num('DB_PORT', 1433),
    database: process.env.DB_NAME || 'AUTO_WEIGHT',
    user: process.env.DB_USER || 'PFCMv2',
    password: process.env.DB_PASSWORD || '',
    table: process.env.DB_TABLE || '[dbo].[Auto]',
    // ACR-002: เข้ารหัสการเชื่อมต่อ + ตรวจใบรับรองเป็นค่าเริ่มต้น
    tls: sqlTls(''),
    // คอลัมน์ time_stamp เดิมเก็บเป็น "เวลาหน้าปัด" ท้องถิ่นแบบไม่มี timezone
    // (ของเดิมฝั่ง Python ใช้ datetime.now()) — false = อ่าน/เขียนเป็นเวลาท้องถิ่นให้ตรงกับของเดิม
    // ตั้ง DB_USE_UTC=true เฉพาะกรณีที่ระบบคุณตกลงกันว่าเก็บเป็น UTC จริง ๆ
    useUtc: bool('DB_USE_UTC', false),
  },

  // ---------- SQL Server ตัวที่สอง (Weight Checker / TunaCodes) ----------
  // ใช้แค่ "อ่าน" GroupCode/ProductCode + spec FW/NW สำหรับหน้า Monitor — ไม่เขียนอะไรกลับไปที่ DB นี้
  dbWc: {
    server: process.env.DB_SERVER_WC || '',
    port: num('PORT_WC', 1433),
    database: process.env.DB_DATABASE_WC || '',
    user: process.env.DB_USER_WC || '',
    password: process.env.DB_PASSWORD_WC || '',
    tls: sqlTls('_WC'),
    enabled: Boolean(process.env.DB_SERVER_WC && process.env.DB_DATABASE_WC),
    // ชื่อคอลัมน์ Max Net Weight ใน dbo.TunaCodes — เว้นว่าง = ให้ระบบหาเองจากชื่อที่ใกล้เคียง (ดู db-wc.js) · ใส่ - = ไม่ใช้
    maxNwColumn: (process.env.DB_MAXNW_COLUMN_WC || '').trim(),
  },

  // จำนวนแถวที่เก็บไว้ใน memory (ใช้เป็น fallback ตอน DB ล่ม)
  memoryBufferSize: num('MEMORY_BUFFER_SIZE', 5000),

  // SIM_MODE=1 => สร้างค่าน้ำหนักจำลองแทนการต่อเครื่องชั่งจริง (ไว้เทสต์ frontend)
  simMode: bool('SIM_MODE', false),
  simIntervalMs: num('SIM_INTERVAL_MS', 900),

  // ปิดการ insert ลง DB (ใช้ตอนยังต่อ SQL Server ไม่ได้ แต่อยากดู dashboard)
  dbEnabled: bool('DB_ENABLED', true),

  // ---------- Checkweigher (Yamato CE3000 / I-series) ผ่าน OPC UA ----------
  // อ่านอย่างเดียว: ค่าเริ่มต้น Security None + Anonymous (ตั้ง OPTIONS ข้อ 81 = ON (SECURE OFF) บนเครื่อง)
  // ถ้าเครื่องเปิดโหมด secure ได้ ตั้ง CW_SECURITY_MODE=SignAndEncrypt + CW_SECURITY_POLICY=Basic256Sha256 (ACR-002)
  cw: {
    securityMode: str('CW_SECURITY_MODE', 'None'),
    securityPolicy: str('CW_SECURITY_POLICY', 'None'),
    publishingIntervalMs: num('CW_PUBLISH_MS', 100), // รอบที่ server ส่งค่าที่เปลี่ยนมาให้
    samplingIntervalMs: num('CW_SAMPLING_MS', 50), // รอบที่ server อ่านค่าภายในเครื่อง
    pollIntervalMs: num('CW_POLL_SEC', 5) * 1000, // อ่านชื่อโปรแกรม/limit/สถิติ
    snapshotIntervalMs: num('CW_SNAPSHOT_SEC', 60) * 1000, // บันทึกสถิติลง dbo.CwSnapshots
    // ค่าน้ำหนักจากเครื่องไม่มีจุดทศนิยม เช่น 880 = 88.0 g -> หาร 10^weightDecimals
    weightDecimals: num('CW_WEIGHT_DECIMALS', 1),
    sdDecimals: num('CW_SD_DECIMALS', 2), // ProductSD 2228 = 22.28 g (ตามคู่มือ)
    cpDecimals: num('CW_CP_DECIMALS', 2), // CP/CPK ของเครื่อง — ต้องเทียบกับหน้าจอเครื่องอีกครั้ง
    // HiHilimit/Hilimit/Lolimit/LoLolimit ในโปรแกรมเป็น "ระยะห่างจาก Target" (หน้าจอแสดง HI LMT + x.x g)
    limitsRelative: bool('CW_LIMITS_RELATIVE', true),
    // วิธีจับว่า "มีชิ้นใหม่": count = TotalCount เพิ่มขึ้น (แนะนำ), weight = ค่า Weight เปลี่ยน
    pieceTrigger: (process.env.CW_PIECE_TRIGGER || 'count').toLowerCase(),
    // รอค่า Weight/ResultRankCode ของชิ้นเดียวกันตามมาหลัง TotalCount เพิ่ม (ms)
    pieceSettleMs: num('CW_PIECE_SETTLE_MS', 150),
    memoryPieces: num('CW_MEMORY_PIECES', 5000), // จำนวนชิ้นล่าสุดที่เก็บใน memory ต่อเครื่อง (fallback ตอน DB ล่ม)
    // ความหมายของ ResultRankCode (ถ้ารู้จาก Tag list ของ Yamato) เช่น {"0":"Accept","1":"Over"}
    rankLabels: (() => {
      try { return JSON.parse(process.env.CW_RANK_LABELS || '{}'); } catch { return {}; }
    })(),
    // ไม่มีชิ้นใหม่นานเกินนี้ (วินาที) = แสดงสถานะ "ว่าง"
    idleAfterSec: num('CW_IDLE_AFTER_SEC', 15),
  },
};
