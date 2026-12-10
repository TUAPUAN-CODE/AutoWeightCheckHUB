'use strict';

/**
 * db-wc.js — เชื่อมต่อ SQL Server ตัวที่สอง (ITC.SCC.IVDB.WGTCHR) แบบอ่านอย่างเดียว
 * ใช้สำหรับดึง GroupCode -> ProductCode และ spec FW/NW มาให้หน้า Monitor เลือกตอนกด "เริ่ม"
 * ไม่มีการ insert/update/delete ใด ๆ กับ DB นี้
 */

const sql = require('mssql');
const config = require('./config');
const logger = require('./logger');
const { sqlTlsOptions } = require('./sql-tls');

let poolPromise = null;

/**
 * ชื่อคอลัมน์ Max Net Weight ใน TunaCodes ยังไม่ยืนยัน → หาจาก INFORMATION_SCHEMA ตามชื่อที่ใกล้เคียง
 * (ตั้ง DB_MAXNW_COLUMN_WC เพื่อระบุเอง หรือใส่ - เพื่อไม่ใช้) ถ้าไม่เจอ nwMax = NULL แล้วให้ปรับหน้างานแทน
 */
const MAXNW_PATTERNS = [
  /^max_?(nw|net_?w(ei)?g?h?t?)$/i,         // MaxNW, Max_NW, MaxNetWeight, MaxNetWgt
  /^(nw|net_?w(ei)?g?h?t?)_?max$/i,         // NWMax, NetWeightMax
  /^max(imum)?_?(nw|net)/i,                 // MaximumNW, MaxNet…
  /^(nw|net)\w*max/i,                       // NWMaximum, NetWgtMax…
  /^max\w*(nw|net)/i,                       // MaxAllowedNW …
];
const SAFE_COL = /^[A-Za-z0-9_]+$/;
let maxNwCol; // undefined = ยังไม่ตรวจ · null = ไม่มี

async function detectMaxNwColumn(pool) {
  const forced = config.dbWc.maxNwColumn;
  if (forced === '-') return { column: null, candidates: [], all: [] };
  const r = await pool.request().query(
    "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = 'dbo' AND TABLE_NAME = 'TunaCodes' ORDER BY ORDINAL_POSITION");
  const all = r.recordset.map((x) => x.COLUMN_NAME);
  if (forced) {
    const hit = all.find((c) => c.toLowerCase() === forced.toLowerCase());
    if (hit && SAFE_COL.test(hit)) return { column: hit, candidates: [hit], all };
    logger.warn(`DB_MAXNW_COLUMN_WC=${forced} ไม่พบใน dbo.TunaCodes — จะลองหาจากชื่อที่ใกล้เคียงแทน`);
  }
  const candidates = [];
  for (const re of MAXNW_PATTERNS) for (const c of all) if (re.test(c) && !candidates.includes(c) && SAFE_COL.test(c)) candidates.push(c);
  return { column: candidates[0] || null, candidates, all };
}

async function getMaxNwColumn() {
  if (maxNwCol !== undefined) return maxNwCol;
  try {
    const pool = await getPool();
    const d = await detectMaxNwColumn(pool);
    maxNwCol = d.column;
    if (d.column) logger.info(`DB(WC) Max Net Weight column: TunaCodes.${d.column}`);
    else logger.warn('DB(WC) ไม่พบคอลัมน์ Max Net Weight ใน TunaCodes — nwMax จะว่าง (ปรับหน้างานได้) · ดูรายชื่อคอลัมน์ที่ GET /api/specs/wc-columns');
  } catch (err) {
    logger.warn(`ตรวจคอลัมน์ Max Net Weight ไม่ได้: ${err.message}`);
    return null; // ไม่เก็บผล ลองใหม่รอบหน้า
  }
  return maxNwCol;
}

/** รายชื่อคอลัมน์ของ TunaCodes + คอลัมน์ที่เลือกเป็น Max Net Weight (ไว้ตรวจว่าชื่อตรงไหม) */
async function describeColumns() {
  const pool = await getPool();
  const d = await detectMaxNwColumn(pool);
  return { maxNwColumn: d.column, candidates: d.candidates, columns: d.all };
}

async function baseQuery() {
  const col = await getMaxNwColumn();
  const maxExpr = col ? `c.[${col}]` : 'CAST(NULL AS FLOAT)';
  return `
  SELECT
      c.ProductCode
    , c.GroupCode
    , c.LabelInk
    , p.Package      AS PackageSize
    , p.PackageName
    , cu.Customer
    , cu.Destination
    , c.TargetFW AS fwTarget
    , c.uclFW    AS fwUCL
    , c.uwlFW    AS fwUWL
    , c.lwlFW    AS fwLWL
    , c.lclFW    AS fwLCL
    , c.TargetNW AS nwTarget
    , c.uclNW    AS nwUCL
    , c.uwlNW    AS nwUWL
    , c.lwlNW    AS nwLWL
    , c.lclNW    AS nwLCL
    , ${maxExpr} AS nwMax
  FROM dbo.TunaCodes c
  LEFT OUTER JOIN dbo.TunaCustomers cu ON c.CustomerId = cu.Id
  LEFT OUTER JOIN dbo.TunaPackages  p  ON c.PackageId  = p.Id
`;
}

function assertEnabled() {
  if (!config.dbWc.enabled) {
    throw new Error('DB_SERVER_WC/DB_DATABASE_WC ยังไม่ได้ตั้งค่า — ปิดการใช้งาน DB ตัวที่สองอยู่');
  }
}

async function getPool() {
  assertEnabled();
  if (poolPromise) return poolPromise;

  const pool = new sql.ConnectionPool({
    server: config.dbWc.server,
    port: config.dbWc.port,
    database: config.dbWc.database,
    user: config.dbWc.user,
    password: config.dbWc.password,
    connectionTimeout: 10000,
    requestTimeout: 15000,
    pool: { max: 5, min: 0, idleTimeoutMillis: 30000 },
    options: {
      ...sqlTlsOptions(config.dbWc.tls, 'DB(WC)'), // ACR-002: เข้ารหัส + ตรวจใบรับรอง
      enableArithAbort: true,
    },
  });

  pool.on('error', (err) => {
    logger.error(`DB(WC) pool error: ${err.message}`);
    poolPromise = null;
  });

  poolPromise = pool
    .connect()
    .then((p) => {
      logger.info(`DB(WC) connected: ${config.dbWc.server}:${config.dbWc.port}/${config.dbWc.database}`);
      return p;
    })
    .catch((err) => {
      poolPromise = null;
      throw err;
    });

  return poolPromise;
}

/** รายชื่อ GroupCode ทั้งหมด (distinct) เรียงตามตัวอักษร */
async function getGroups() {
  const pool = await getPool();
  const result = await pool.request().query(`
    SELECT DISTINCT c.GroupCode
    FROM dbo.TunaCodes c
    WHERE c.GroupCode IS NOT NULL AND c.GroupCode <> ''
    ORDER BY c.GroupCode
  `);
  return result.recordset.map((r) => r.GroupCode);
}

/** ProductCode ทั้งหมด (+spec) ภายใต้ GroupCode ที่ระบุ */
async function getProductsByGroup(groupCode) {
  const pool = await getPool();
  const result = await pool
    .request()
    .input('group', sql.NVarChar(100), groupCode)
    .query(`${await baseQuery()} WHERE c.GroupCode = @group ORDER BY c.ProductCode`);
  return result.recordset;
}

/** ทุก ProductCode (+spec) — ใช้ดึงสำเนามาเก็บในเครื่อง (ตั้งค่า → ซิงก์) */
async function getAllProducts() {
  const pool = await getPool();
  const result = await pool.request().query(`${await baseQuery()} WHERE c.ProductCode IS NOT NULL AND c.ProductCode <> '' ORDER BY c.ProductCode`);
  return result.recordset;
}

/** spec ของ ProductCode เดี่ยว ๆ — ใช้ตอนกด "เริ่ม" เพื่อ snapshot ค่า spec ลง session */
async function getProduct(productCode) {
  const pool = await getPool();
  const result = await pool
    .request()
    .input('code', sql.NVarChar(100), productCode)
    .query(`${await baseQuery()} WHERE c.ProductCode = @code`);
  return result.recordset[0] || null;
}

async function ping() {
  const pool = await getPool();
  await pool.request().query('SELECT 1 AS ok');
  return true;
}

module.exports = { getGroups, getProductsByGroup, getProduct, getAllProducts, ping, describeColumns };
