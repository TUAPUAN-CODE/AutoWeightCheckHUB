'use strict';

const sql = require('mssql');
const config = require('./config');
const logger = require('./logger');
const { sqlTlsOptions } = require('./sql-tls');

const TABLE = config.db.table;

// รายชื่อตารางที่อนุญาตให้ query/insert ได้ — ป้องกัน SQL Injection
// เพราะชื่อตาราง bind เป็น parameter ตรงๆ ไม่ได้ใน mssql ต้องเช็ค whitelist
// ก่อนนำไป interpolate เข้า query string ทุกครั้ง
const ALLOWED_TABLES = new Set([
  TABLE, // ตารางเดิม (เผื่อยังมีจุดอื่นเรียกแบบไม่ระบุตาราง)
  '[dbo].[Spout 1]',
  '[dbo].[Spout 2]',
  '[dbo].[Spout 3]',
  '[dbo].[CwPieces]', // checkweigher (OPC UA) — คอลัมน์ weight/time_stamp/scale_id/session_id เหมือนตาราง Spout
]);

/** เช็คชื่อตารางกับ whitelist ก่อนนำไปใช้ใน query — ถ้าไม่ผ่านจะ throw ทันที */
/**
 * ตารางที่ต้อง "อ่าน" ของเครื่องหนึ่ง = ตารางที่บันทึกอยู่ตอนนี้ + ตารางเดิม (dbo.Auto)
 * ข้อมูลก่อนแยกตาราง Spout 1/2/3 (ก่อนมี migrate_v7) ยังอยู่ใน dbo.Auto พร้อม scale_id/session_id
 * ถ้าอ่านแค่ตาราง Spout เอกสารเก่าจะไม่มีค่าน้ำหนัก (PDF / histogram / กราฟว่าง)
 */
function readTables(tableName) {
  const t = resolveTable(tableName);
  return t === TABLE ? [t] : [t, TABLE];
}

/** subquery รวมทุกตารางที่ต้องอ่าน — ใช้กับ WHERE ภายนอก (SQL Server ดัน filter ลงไปใช้ index ของแต่ละตาราง) */
function weightSource(tableName) {
  return readTables(tableName)
    .map((t) => `SELECT [id], [weight], [time_stamp], [scale_id], [session_id] FROM ${t}`)
    .join(' UNION ALL ');
}

function resolveTable(tableName) {
  const t = tableName || TABLE;
  if (!ALLOWED_TABLES.has(t)) {
    throw new Error(`Table name "${t}" ไม่อยู่ใน whitelist — ปฏิเสธ query เพื่อความปลอดภัย`);
  }
  return t;
}

let poolPromise = null;
let lastError = null;
let connectedAt = null;

function poolConfig() {
  return {
    server: config.db.server,
    port: config.db.port,
    database: config.db.database,
    user: config.db.user,
    password: config.db.password,
    connectionTimeout: 10000,
    requestTimeout: 15000,
    pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
    options: {
      ...sqlTlsOptions(config.db.tls, 'DB'), // ACR-002: เข้ารหัส + ตรวจใบรับรอง
      enableArithAbort: true,
      // useUTC:false => datetime ถูกอ่าน/เขียนด้วยเวลาท้องถิ่น ตรงกับที่ main.py เดิมเขียนไว้
      useUTC: config.db.useUtc,
    },
  };
}

/** เปิด connection pool (ครั้งเดียว) — ถ้าพังจะเคลียร์ทิ้งเพื่อให้ครั้งถัดไปลองต่อใหม่ */
async function getPool() {
  if (!config.dbEnabled) throw new Error('DB disabled (DB_ENABLED=false)');
  if (poolPromise) return poolPromise;

  const pool = new mssqlPool();
  poolPromise = pool
    .connect()
    .then((p) => {
      lastError = null;
      connectedAt = new Date();
      logger.info(`DB connected: ${config.db.server}:${config.db.port}/${config.db.database}`);
      return p;
    })
    .catch((err) => {
      poolPromise = null;
      connectedAt = null;
      lastError = err.message;
      throw err;
    });

  return poolPromise;
}

function mssqlPool() {
  const pool = new sql.ConnectionPool(poolConfig());
  pool.on('error', (err) => {
    lastError = err.message;
    logger.error(`DB pool error: ${err.message}`);
    poolPromise = null;
    connectedAt = null;
  });
  return pool;
}

/**
 * Insert 1 แถวลงตาราง Spout ที่ระบุ (Spout 1 / Spout 2 / Spout 3 / ตารางเดิม)
 * id เป็น identity ปล่อยให้ SQL Server สร้างเอง — ไม่แตะโครงสร้างตารางเดิม
 * scale_id/session_id เป็น nullable (ข้อมูลเก่าก่อน migrate ไม่มีค่านี้)
 * @param {number} weight
 * @param {Date} timestamp
 * @param {number|null} scaleId
 * @param {number|null} sessionId
 * @param {string|null} tableName - เช่น '[Spout 1]' ถ้าไม่ระบุจะ fallback ไปตารางเดิม (TABLE)
 * @returns {Promise<number|null>} id ที่เพิ่งถูกสร้าง
 */
async function insertWeight(weight, timestamp, scaleId = null, sessionId = null, tableName = null) {
  const table = resolveTable(tableName);
  const pool = await getPool();
  const result = await pool
    .request()
    .input('weight', sql.Float, weight)
    .input('ts', sql.DateTime, timestamp)
    .input('scaleId', sql.Int, scaleId)
    .input('sessionId', sql.BigInt, sessionId)
    .query(
      `INSERT INTO ${table} ([weight], [time_stamp], [scale_id], [session_id])
       VALUES (@weight, @ts, @scaleId, @sessionId);
       SELECT CAST(SCOPE_IDENTITY() AS BIGINT) AS id;`
    );

  const row = result.recordset && result.recordset[0];
  return row && row.id != null ? Number(row.id) : null;
}

/** แถวล่าสุด n แถว เรียงจากใหม่ไปเก่า (เทียบเท่า /recent เดิมของฝั่ง Python) — scaleId ไม่ใส่ = ทุกเครื่อง */
async function fetchRecent(limit, scaleId = null, tableName = null) {
  const table = resolveTable(tableName);
  const pool = await getPool();
  const req = pool.request().input('limit', sql.Int, limit);
  const where = [];
  if (scaleId != null) { req.input('scaleId', sql.Int, scaleId); where.push('[scale_id] = @scaleId'); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const result = await req.query(
    `SELECT TOP (@limit) [id], [weight], [time_stamp], [scale_id], [session_id]
     FROM ${table} ${whereSql} ORDER BY [id] DESC`
  );
  return result.recordset;
}

/** แถวล่าสุด n แถว แต่เรียงจากเก่าไปใหม่ — ใช้ตอน frontend โหลดข้อมูลย้อนหลังครั้งแรก */
async function fetchHistory(limit, scaleId = null, tableName = null) {
  const table = resolveTable(tableName);
  const pool = await getPool();
  const req = pool.request().input('limit', sql.Int, limit);
  const where = [];
  if (scaleId != null) { req.input('scaleId', sql.Int, scaleId); where.push('[scale_id] = @scaleId'); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const result = await req.query(
    `SELECT [id], [weight], [time_stamp], [scale_id], [session_id] FROM (
       SELECT TOP (@limit) [id], [weight], [time_stamp], [scale_id], [session_id]
       FROM ${table} ${whereSql} ORDER BY [id] DESC
     ) AS t ORDER BY [id] ASC`
  );
  return result.recordset;
}

/** แถวที่ id > sinceId — ใช้ตอน frontend poll ข้อมูลใหม่ */
async function fetchSince(sinceId, limit, scaleId = null, tableName = null) {
  const table = resolveTable(tableName);
  const pool = await getPool();
  const req = pool.request().input('sinceId', sql.BigInt, sinceId).input('limit', sql.Int, limit);
  const where = ['[id] > @sinceId'];
  if (scaleId != null) { req.input('scaleId', sql.Int, scaleId); where.push('[scale_id] = @scaleId'); }
  const result = await req.query(
    `SELECT TOP (@limit) [id], [weight], [time_stamp], [scale_id], [session_id]
     FROM ${table} WHERE ${where.join(' AND ')} ORDER BY [id] ASC`
  );
  return result.recordset;
}

/** แถวในช่วงเวลา (ใช้กับ custom range ของ dashboard) */
async function fetchRange(from, to, limit, scaleId = null, tableName = null) {
  const pool = await getPool();
  const req = pool.request().input('from', sql.DateTime, from).input('to', sql.DateTime, to).input('limit', sql.Int, limit);
  const where = ['[time_stamp] BETWEEN @from AND @to'];
  let source = resolveTable(tableName);
  if (scaleId != null) {
    req.input('scaleId', sql.Int, scaleId);
    where.push('[scale_id] = @scaleId');
    source = `(${weightSource(tableName)})`; // มี scale_id กรอง จึงรวมตารางเดิมได้โดยไม่ปนเครื่องอื่น
  }
  const result = await req.query(
    `SELECT [id], [weight], [time_stamp], [scale_id], [session_id] FROM (
       SELECT TOP (@limit) [id], [weight], [time_stamp], [scale_id], [session_id]
       FROM ${source} AS w WHERE ${where.join(' AND ')}
       ORDER BY [time_stamp] DESC, [id] DESC
     ) AS t ORDER BY [time_stamp] ASC, [id] ASC`
  );
  return result.recordset;
}

const BUCKET_UNITS = { minute: 'minute', hour: 'hour', day: 'day', month: 'month', year: 'year' };

/**
 * สรุปน้ำหนักเป็นช่วงเวลา (แท่งแบบกราฟหุ้น) — 1 แถว = 1 ช่วง: จำนวน, ค่าเฉลี่ย, SD, ต่ำสุด, สูงสุด, เกิน USL, ต่ำกว่า LSL
 * unit = minute|hour|day|month|year, step = จำนวน unit ต่อแท่ง (เช่น minute + 15 = แท่งละ 15 นาที)
 */
async function fetchBuckets(scaleId, from, to, unit, step, lsl, usl, tableName = null) {
  const u = BUCKET_UNITS[unit];
  if (!u) throw new Error('unit ต้องเป็น minute, hour, day, month หรือ year');
  const pool = await getPool();
  const bucketExpr = `DATEADD(${u}, (DATEDIFF(${u}, 0, [time_stamp]) / @step) * @step, 0)`;
  const result = await pool
    .request()
    .input('scaleId', sql.Int, scaleId)
    .input('from', sql.DateTime, from)
    .input('to', sql.DateTime, to)
    .input('step', sql.Int, Math.max(1, Math.floor(step) || 1))
    .input('lsl', sql.Float, lsl ?? null)
    .input('usl', sql.Float, usl ?? null)
    .query(`
      SELECT ${bucketExpr} AS [bucket],
             COUNT(*) AS [n], AVG([weight]) AS [mean], STDEV([weight]) AS [sd],
             MIN([weight]) AS [min_w], MAX([weight]) AS [max_w],
             SUM(CASE WHEN @usl IS NOT NULL AND [weight] > @usl THEN 1 ELSE 0 END) AS [over_n],
             SUM(CASE WHEN @lsl IS NOT NULL AND [weight] < @lsl THEN 1 ELSE 0 END) AS [under_n]
      FROM (${weightSource(tableName)}) AS w
      WHERE [scale_id] = @scaleId AND [time_stamp] BETWEEN @from AND @to
      GROUP BY ${bucketExpr}
      ORDER BY [bucket]
    `);
  return result.recordset;
}

/**
 * สรุปรายวันของ 1 เครื่อง แยกตามเอกสาร (session) — ใช้หน้า "สรุปผลรายไลน์"
 * แต่ละแถว = (เอกสาร, วัน): จำนวน, ค่าเฉลี่ย, SD, ต่ำสุด/สูงสุด, เกินเพดาน (Max Net Weight ถ้ามี ไม่งั้น UCL) / ต่ำกว่า LCL ตามสเปกของเอกสารนั้นเอง
 * ชิ้นที่ไม่มีเอกสาร (session_id = NULL) ไม่มีสเปก → over/under = 0 และ nw_* = NULL
 */
async function fetchDaySegments(scaleId, from, to, tableName = null) {
  await ensureSessionSpecColumns();
  const pool = await getPool();
  const dayExpr = 'DATEADD(day, DATEDIFF(day, 0, w.[time_stamp]), 0)';
  const result = await pool
    .request()
    .input('scaleId', sql.Int, scaleId)
    .input('from', sql.DateTime, from)
    .input('to', sql.DateTime, to)
    .query(`
      SELECT w.[session_id], ${dayExpr} AS [day],
             se.[product_code], se.[nw_lcl], se.[nw_target], se.[nw_ucl], se.[nw_max],
             COUNT(*) AS [n], AVG(w.[weight]) AS [mean], STDEV(w.[weight]) AS [sd],
             MIN(w.[weight]) AS [min_w], MAX(w.[weight]) AS [max_w],
             SUM(CASE WHEN se.[nw_ucl] IS NOT NULL AND w.[weight] > CASE WHEN se.[nw_max] > se.[nw_ucl] THEN se.[nw_max] ELSE se.[nw_ucl] END THEN 1 ELSE 0 END) AS [over_n],
             SUM(CASE WHEN se.[nw_lcl] IS NOT NULL AND w.[weight] < se.[nw_lcl] THEN 1 ELSE 0 END) AS [under_n]
      FROM (${weightSource(tableName)}) AS w
      LEFT JOIN [dbo].[Sessions] AS se ON se.[id] = w.[session_id]
      WHERE w.[scale_id] = @scaleId AND w.[time_stamp] >= @from AND w.[time_stamp] < @to
      GROUP BY w.[session_id], ${dayExpr}, se.[product_code], se.[nw_lcl], se.[nw_target], se.[nw_ucl], se.[nw_max]
    `);
  return result.recordset;
}

/** ค่าน้ำหนักทั้งหมดของ 1 เอกสาร (session) เรียงเก่า->ใหม่ — ใช้วาดกราฟย้อนหลังของเอกสารนั้น */
/**
 * สรุปทุกชิ้นของ "ทั้งหมด" บน Dashboard (เอกสาร = session_id หรือช่วงเวลา from–to) เป็นตาราง น้ำหนัก → จำนวนชิ้น
 * ไม่มีเพดานจำนวนชิ้น: SQL นับให้ ส่งมาเฉพาะค่าน้ำหนักที่ไม่ซ้ำ (เครื่องชั่ง 0.1 g = ไม่กี่พันค่า ไม่ว่าจะมีกี่แสน/กี่ล้านชิ้น)
 * Mean / Std Dev / Cp / Cpk / ผ่าน-ไม่ผ่าน / การกระจาย คำนวณจากตารางนี้ได้เท่ากับคำนวณจากทุกชิ้น
 */
async function fetchScopeStats({ scaleId, sessionId = null, from = null, to = null, unclaimed = false, tableName = null }) {
  const pool = await getPool();
  const req = pool.request().input('scaleId', sql.Int, scaleId);
  const where = ['[scale_id] = @scaleId', '[weight] IS NOT NULL'];
  if (sessionId != null) {
    req.input('sessionId', sql.BigInt, sessionId);
    where.push('[session_id] = @sessionId');
  } else {
    req.input('from', sql.DateTime, from);
    where.push('[time_stamp] >= @from');
    if (to) { req.input('to', sql.DateTime, to); where.push('[time_stamp] <= @to'); }
    if (unclaimed) where.push('[session_id] IS NULL');          // ชิ้นที่เก็บไว้แล้วแต่ยังไม่มีเอกสาร
  }
  const result = await req.query(
    `SELECT [weight], COUNT(*) AS c, MAX([id]) AS max_id, MIN([time_stamp]) AS min_ts, MAX([time_stamp]) AS max_ts
     FROM (${weightSource(tableName)}) AS w WHERE ${where.join(' AND ')} GROUP BY [weight]`
  );
  return result.recordset;
}

/**
 * ดึงชิ้นที่เก็บไว้แล้วแต่ "ยังไม่มีเอกสาร" (session_id ว่าง) ในช่วงเวลา from–to (to ว่าง = ถึงปัจจุบัน) เข้าเอกสารนี้
 * ใช้ตอนสร้างเอกสารย้อนหลัง / แก้เวลาเริ่มเอกสารให้เร็วขึ้น — ชิ้นที่มีเอกสารอยู่แล้วไม่ถูกแตะต้อง
 */
async function claimUnassignedPieces({ scaleId, sessionId, from, to = null, tableName = null }) {
  const table = resolveTable(tableName);
  const pool = await getPool();
  const req = pool.request().input('scaleId', sql.Int, scaleId).input('sid', sql.BigInt, sessionId).input('from', sql.DateTime, from);
  let where = '[scale_id] = @scaleId AND [session_id] IS NULL AND [time_stamp] >= @from';
  if (to) { req.input('to', sql.DateTime, to); where += ' AND [time_stamp] <= @to'; }
  const r = await req.query(`UPDATE ${table} SET [session_id] = @sid WHERE ${where}; SELECT @@ROWCOUNT AS n;`);
  return Number(r.recordset[0].n) || 0;
}

async function fetchWeightsBySession(sessionId, limit = 20000, tableName = null) {
  const pool = await getPool();
  const result = await pool
    .request()
    .input('sessionId', sql.BigInt, sessionId)
    .input('limit', sql.Int, limit)
    .query(
      `SELECT TOP (@limit) [id], [weight], [time_stamp]
       FROM (${weightSource(tableName)}) AS w WHERE [session_id] = @sessionId ORDER BY [time_stamp] ASC, [id] ASC`
    );
  return result.recordset;
}

// ============================================================== Scales (ทะเบียนเครื่องชั่ง)
const DEVICE_TYPES = new Set(['tcp', 'opcua']);
let deviceTypeColumn = null; // null = ยังไม่รู้, true/false = มี/ไม่มีคอลัมน์ Scales.device_type (migrate_v8)

/** เช็คว่ารัน migrate_v8 แล้วหรือยัง — ถ้ายัง ระบบยังทำงานแบบเดิมได้ (ทุกเครื่องเป็น tcp) */
async function hasDeviceTypeColumn(pool) {
  if (deviceTypeColumn !== null) return deviceTypeColumn;
  const r = await pool.request().query("SELECT COL_LENGTH('dbo.Scales', 'device_type') AS len");
  deviceTypeColumn = r.recordset[0].len != null;
  if (!deviceTypeColumn) logger.warn('ยังไม่ได้รัน migrate_v8_checkweigher.sql — รองรับเฉพาะเครื่องชั่ง TCP');
  return deviceTypeColumn;
}

function normDeviceType(t) {
  const v = String(t || 'tcp').toLowerCase();
  return DEVICE_TYPES.has(v) ? v : 'tcp';
}

async function listScales() {
  const pool = await getPool();
  const withType = await hasDeviceTypeColumn(pool);
  const result = await pool.request().query(
    `SELECT [id], [name], [ip], [port], [line], [serial_no], [enabled], [note], [created_at], [updated_at]
            ${withType ? ', [device_type]' : ", 'tcp' AS [device_type]"}
     FROM [dbo].[Scales] ORDER BY [id] ASC`
  );
  return result.recordset;
}

async function createScale({ name, ip, port, line, serialNo, note, deviceType, enabled }) {
  const pool = await getPool();
  const withType = await hasDeviceTypeColumn(pool);
  const type = normDeviceType(deviceType);
  if (type !== 'tcp' && !withType) throw new Error('ต้องรัน backend/sql/migrate_v8_checkweigher.sql ก่อนเพิ่มเครื่อง checkweigher');
  const finalName = name || line || ip; // ไม่เก็บ "ชื่อเครื่องชั่ง" แยกอีกต่อไป — ใช้ Line (หรือ ip ถ้าไม่มี Line) แทน
  const result = await pool
    .request()
    .input('name', sql.NVarChar(100), finalName)
    .input('ip', sql.VarChar(45), ip)
    .input('port', sql.Int, port)
    .input('line', sql.NVarChar(50), line || null)
    .input('serialNo', sql.NVarChar(100), serialNo || null)
    .input('note', sql.NVarChar(255), note || null)
    .input('deviceType', sql.VarChar(20), type)
    .input('enabled', sql.Bit, enabled === false ? 0 : 1)
    .query(
      `INSERT INTO [dbo].[Scales] ([name], [ip], [port], [line], [serial_no], [note], [enabled]${withType ? ', [device_type]' : ''})
       VALUES (@name, @ip, @port, @line, @serialNo, @note, @enabled${withType ? ', @deviceType' : ''});
       SELECT CAST(SCOPE_IDENTITY() AS INT) AS id;`
    );
  return result.recordset[0].id;
}

async function updateScale(id, { name, ip, port, line, serialNo, note, enabled, deviceType }) {
  const pool = await getPool();
  const withType = await hasDeviceTypeColumn(pool);
  // deviceType ไม่ส่งมา = ไม่เปลี่ยนชนิดเครื่อง
  const type = deviceType === undefined || deviceType === null ? null : normDeviceType(deviceType);
  if (type && type !== 'tcp' && !withType) throw new Error('ต้องรัน backend/sql/migrate_v8_checkweigher.sql ก่อนตั้งเป็นเครื่อง checkweigher');
  const setType = withType && type !== null;
  const finalName = name || line || ip;
  await pool
    .request()
    .input('id', sql.Int, id)
    .input('name', sql.NVarChar(100), finalName)
    .input('ip', sql.VarChar(45), ip)
    .input('port', sql.Int, port)
    .input('line', sql.NVarChar(50), line || null)
    .input('serialNo', sql.NVarChar(100), serialNo || null)
    .input('note', sql.NVarChar(255), note || null)
    .input('enabled', sql.Bit, enabled ? 1 : 0)
    .input('deviceType', sql.VarChar(20), type || 'tcp')
    .query(
      `UPDATE [dbo].[Scales] SET
         [name] = @name, [ip] = @ip, [port] = @port, [line] = @line,
         [serial_no] = @serialNo, [note] = @note, [enabled] = @enabled, [updated_at] = GETDATE()
         ${setType ? ', [device_type] = @deviceType' : ''}
       WHERE [id] = @id`
    );
}

async function deleteScale(id) {
  const pool = await getPool();
  await pool.request().input('id', sql.Int, id).query('DELETE FROM [dbo].[Scales] WHERE [id] = @id');
}

// ============================================================== Sessions (เอกสาร เริ่ม/หยุด)
async function findRunningSessionByScale(scaleId) {
  const pool = await getPool();
  const result = await pool
    .request()
    .input('scaleId', sql.Int, scaleId)
    .query(`SELECT TOP 1 * FROM [dbo].[Sessions] WHERE [scale_id] = @scaleId AND [status] = 'running' ORDER BY [id] DESC`);
  return result.recordset[0] || null;
}

/** เพดานน้ำหนักที่ยังผ่านของเอกสาร: Max Net Weight (ถ้ามีและมากกว่า UCL) ไม่งั้น UCL */
function effectiveUpper(row) {
  if (!row || row.nw_ucl == null) return null;
  return row.nw_max != null && Number(row.nw_max) > Number(row.nw_ucl) ? Number(row.nw_max) : Number(row.nw_ucl);
}

// คอลัมน์ใหม่ของ Sessions (migrate_v10): nw_max = Max Net Weight, spec_source = ที่มาของค่าควบคุม (database|site|machine|manual)
// สร้างให้เองถ้ายังไม่มี (ต้องมีสิทธิ์ ALTER TABLE) — ไม่งั้นรัน backend/sql/migrate_v10_nw_max.sql
let sessionSpecColsReady = false;
async function ensureSessionSpecColumns() {
  if (sessionSpecColsReady) return;
  const pool = await getPool();
  try {
    await pool.request().query(`
      IF COL_LENGTH('dbo.Sessions', 'nw_max') IS NULL ALTER TABLE [dbo].[Sessions] ADD [nw_max] FLOAT NULL;
      IF COL_LENGTH('dbo.Sessions', 'spec_source') IS NULL ALTER TABLE [dbo].[Sessions] ADD [spec_source] NVARCHAR(20) NULL;`);
    sessionSpecColsReady = true;
  } catch (err) {
    throw new Error(`เพิ่มคอลัมน์ nw_max/spec_source ใน Sessions ไม่ได้ (${err.message}) — รัน backend/sql/migrate_v10_nw_max.sql ด้วยบัญชีที่มีสิทธิ์ ALTER TABLE`);
  }
}

async function createSession({ scaleId, groupCode, productCode, spec, specSource, startTime, shift, reportDate, inspectorName, remark }) {
  await ensureSessionSpecColumns();
  const pool = await getPool();
  const s = spec || {};
  const result = await pool
    .request()
    .input('scaleId', sql.Int, scaleId)
    .input('groupCode', sql.NVarChar(50), groupCode)
    .input('productCode', sql.NVarChar(50), productCode)
    .input('fwTarget', sql.Float, s.fwTarget ?? null).input('fwUCL', sql.Float, s.fwUCL ?? null)
    .input('fwUWL', sql.Float, s.fwUWL ?? null).input('fwLWL', sql.Float, s.fwLWL ?? null).input('fwLCL', sql.Float, s.fwLCL ?? null)
    .input('nwTarget', sql.Float, s.nwTarget ?? null).input('nwUCL', sql.Float, s.nwUCL ?? null)
    .input('nwUWL', sql.Float, s.nwUWL ?? null).input('nwLWL', sql.Float, s.nwLWL ?? null).input('nwLCL', sql.Float, s.nwLCL ?? null)
    .input('nwMax', sql.Float, s.nwMax ?? null).input('specSource', sql.NVarChar(20), specSource ?? null)
    .input('package', sql.NVarChar(100), s.PackageSize ?? null)
    .input('packageName', sql.NVarChar(200), s.PackageName ?? null)
    .input('customer', sql.NVarChar(200), s.Customer ?? null)
    .input('destination', sql.NVarChar(200), s.Destination ?? null)
    .input('labelInk', sql.NVarChar(50), s.LabelInk ?? null)
    .input('inspectorName', sql.NVarChar(100), inspectorName ?? null)
    .input('remark', sql.NVarChar(500), remark ?? null)
    .input('startTime', sql.DateTime, startTime)
    .input('shift', sql.VarChar(2), shift)
    .input('reportDate', sql.Date, reportDate)
    .query(
      `INSERT INTO [dbo].[Sessions]
         ([scale_id], [group_code], [product_code],
          [fw_target],[fw_ucl],[fw_uwl],[fw_lwl],[fw_lcl],
          [nw_target],[nw_ucl],[nw_uwl],[nw_lwl],[nw_lcl],[nw_max],[spec_source],
          [package],[package_name],[customer],[destination],[label_ink],
          [inspector_name],[remark],
          [start_time], [status], [shift], [report_date])
       VALUES
         (@scaleId, @groupCode, @productCode,
          @fwTarget,@fwUCL,@fwUWL,@fwLWL,@fwLCL,
          @nwTarget,@nwUCL,@nwUWL,@nwLWL,@nwLCL,@nwMax,@specSource,
          @package,@packageName,@customer,@destination,@labelInk,
          @inspectorName,@remark,
          @startTime, 'running', @shift, @reportDate);
       SELECT CAST(SCOPE_IDENTITY() AS BIGINT) AS id;`
    );
  return result.recordset[0].id;
}

/**
 * แก้ไข start_time/end_time/inspector_name ของเอกสาร (ใช้ในหน้า Monitor/Dashboard/ประวัติ)
 * คำนวณสรุปผลใหม่จาก "ช่วงเวลา" (ไม่ใช่ session_id) เพื่อให้ตรงกับเวลาที่แก้ล่าสุดเสมอ
 *
 * อ่านจากตารางของเครื่อง (tableName) รวมกับตารางเดิม dbo.Auto — เอกสารเก่าก่อนแยกตาราง Spout จะได้ไม่ถูกคำนวณเป็น 0
 */
async function updateSessionTimes(id, { startTime, endTime, inspectorName, remark }, tableName = null) {
  const pool = await getPool();
  const current = await pool.request().input('id', sql.BigInt, id).query('SELECT * FROM [dbo].[Sessions] WHERE [id] = @id');
  const row = current.recordset[0];
  if (!row) throw new Error('ไม่พบเอกสารนี้');

  const newStart = startTime ?? row.start_time;
  const newEnd = endTime !== undefined ? endTime : row.end_time;
  const newInspector = inspectorName !== undefined ? inspectorName : row.inspector_name;
  const newRemark = remark !== undefined ? remark : row.remark;

  let agg = { cnt: 0, avgW: null, minW: null, maxW: null };
  if (newEnd) {
    const aggRes = await pool
      .request()
      .input('scaleId', sql.Int, row.scale_id)
      .input('from', sql.DateTime, newStart)
      .input('to', sql.DateTime, newEnd)
      .query(`
        SELECT COUNT(*) AS cnt, AVG([weight]) AS avgW, MIN([weight]) AS minW, MAX([weight]) AS maxW
        FROM (${weightSource(tableName)}) AS w WHERE [scale_id] = @scaleId AND [time_stamp] BETWEEN @from AND @to
      `);
    agg = aggRes.recordset[0] || agg;
  }

  let outOfSpec = null;
  if (newEnd && row.nw_lcl != null && row.nw_ucl != null) {
    const oos = await pool
      .request()
      .input('scaleId', sql.Int, row.scale_id)
      .input('from', sql.DateTime, newStart)
      .input('to', sql.DateTime, newEnd)
      .input('lcl', sql.Float, row.nw_lcl)
      .input('ucl', sql.Float, effectiveUpper(row))
      .query(`
        SELECT COUNT(*) AS n FROM (${weightSource(tableName)}) AS w
        WHERE [scale_id] = @scaleId AND [time_stamp] BETWEEN @from AND @to AND ([weight] < @lcl OR [weight] > @ucl)
      `);
    outOfSpec = oos.recordset[0].n;
  }

  await pool
    .request()
    .input('id', sql.BigInt, id)
    .input('startTime', sql.DateTime, newStart)
    .input('endTime', sql.DateTime, newEnd)
    .input('inspectorName', sql.NVarChar(100), newInspector)
    .input('remark', sql.NVarChar(500), newRemark)
    .input('cnt', sql.Int, agg.cnt || 0)
    .input('avgW', sql.Float, agg.avgW ?? null)
    .input('minW', sql.Float, agg.minW ?? null)
    .input('maxW', sql.Float, agg.maxW ?? null)
    .input('oos', sql.Int, outOfSpec)
    .query(`
      UPDATE [dbo].[Sessions] SET
        [start_time] = @startTime, [end_time] = @endTime, [inspector_name] = @inspectorName, [remark] = @remark,
        [reading_count] = @cnt, [avg_weight] = @avgW, [min_weight] = @minW, [max_weight] = @maxW,
        [out_of_spec_count] = @oos
      WHERE [id] = @id
    `);

  // session_id ของแต่ละชิ้นต้องตรงกับช่วงเวลาที่แก้: ชิ้นที่ยังไม่มีเอกสารในช่วงนี้ถูกดึงเข้ามา, ชิ้นของเอกสารนี้ที่อยู่นอกช่วงถูกปล่อย (กลับเป็นไม่มีเอกสาร)
  // (Dashboard / PDF / สรุปผลรายไลน์ อ่านชิ้นตาม session_id)
  if (newStart) {
    const table = resolveTable(tableName);
    await pool
      .request()
      .input('sid', sql.BigInt, id)
      .input('scaleId', sql.Int, row.scale_id)
      .input('from', sql.DateTime, newStart)
      .input('to', sql.DateTime, newEnd || null)
      .query(`
        UPDATE ${table} SET [session_id] = @sid
          WHERE [scale_id] = @scaleId AND [session_id] IS NULL AND [time_stamp] >= @from AND (@to IS NULL OR [time_stamp] <= @to);
        UPDATE ${table} SET [session_id] = NULL
          WHERE [session_id] = @sid AND ([time_stamp] < @from OR (@to IS NOT NULL AND [time_stamp] > @to));
      `);
  }

  return getSession(id);
}

/**
 * ปิดเอกสาร — คำนวณสรุปผลจากค่าน้ำหนักทั้งหมดที่ session_id นี้ในคราวเดียว (aggregate ฝั่ง SQL เร็วกว่าดึงมาคำนวณฝั่ง JS)
 *
 * หมายเหตุ: เช่นเดียวกับ updateSessionTimes — ต้องรู้ว่าเอกสารนี้อยู่ตาราง Spout ไหน
 * ก่อนเรียกฟังก์ชันนี้ (map จาก scale_id ของ session แล้วส่งเป็น tableName)
 */
async function closeSession(id, endTime, tableName = null) {
  const table = resolveTable(tableName);
  const pool = await getPool();

  const agg = await pool
    .request()
    .input('id', sql.BigInt, id)
    .query(`
      SELECT
        COUNT(*) AS cnt,
        AVG([weight]) AS avgW,
        MIN([weight]) AS minW,
        MAX([weight]) AS maxW
      FROM ${table} WHERE [session_id] = @id
    `);
  const a = agg.recordset[0] || {};

  // จำนวนที่หลุด spec (ต่ำกว่า LCL หรือเกินเพดาน = Max Net Weight ถ้ามี ไม่งั้น UCL ของ NW · ไม่มี spec = ข้าม)
  const sess = await pool.request().input('id', sql.BigInt, id).query('SELECT * FROM [dbo].[Sessions] WHERE [id] = @id');
  const row = sess.recordset[0];
  let outOfSpec = null;
  if (row && row.nw_lcl != null && row.nw_ucl != null) {
    const oos = await pool
      .request()
      .input('id', sql.BigInt, id)
      .input('lcl', sql.Float, row.nw_lcl)
      .input('ucl', sql.Float, effectiveUpper(row))
      .query(`SELECT COUNT(*) AS n FROM ${table} WHERE [session_id] = @id AND ([weight] < @lcl OR [weight] > @ucl)`);
    outOfSpec = oos.recordset[0].n;
  }

  await pool
    .request()
    .input('id', sql.BigInt, id)
    .input('endTime', sql.DateTime, endTime)
    .input('cnt', sql.Int, a.cnt || 0)
    .input('avgW', sql.Float, a.avgW ?? null)
    .input('minW', sql.Float, a.minW ?? null)
    .input('maxW', sql.Float, a.maxW ?? null)
    .input('oos', sql.Int, outOfSpec)
    .query(`
      UPDATE [dbo].[Sessions] SET
        [end_time] = @endTime, [status] = 'completed',
        [reading_count] = @cnt, [avg_weight] = @avgW, [min_weight] = @minW, [max_weight] = @maxW,
        [out_of_spec_count] = @oos
      WHERE [id] = @id
    `);

  const final = await pool.request().input('id', sql.BigInt, id).query('SELECT * FROM [dbo].[Sessions] WHERE [id] = @id');
  return final.recordset[0];
}

const SESSION_SORTABLE = new Set([
  'id', 'scale_id', 'group_code', 'product_code', 'start_time', 'end_time', 'status',
  'shift', 'report_date', 'reading_count', 'avg_weight', 'min_weight', 'max_weight',
  'out_of_spec_count', 'line', 'serial_no', 'scale_name',
]);

/**
 * หน้าประวัติ — list เอกสารทั้งหมด join ชื่อ/ไลน์/S-N ของเครื่องชั่ง, sort/filter/pagination ได้ทุกคอลัมน์
 */
async function listSessions({
  sortBy = 'start_time', sortDir = 'desc', page = 1, pageSize = 50,
  scaleId, line, serialNo, groupCode, productCode, shift, status, from, to,
} = {}) {
  await ensureSessionSpecColumns();
  const pool = await getPool();
  const col = SESSION_SORTABLE.has(sortBy) ? sortBy : 'start_time';
  const dir = String(sortDir).toLowerCase() === 'asc' ? 'ASC' : 'DESC';

  const req = pool.request();
  const where = [];
  if (scaleId) { req.input('scaleId', sql.Int, scaleId); where.push('sc.[id] = @scaleId'); }
  if (line) { req.input('line', sql.NVarChar(50), line); where.push('sc.[line] = @line'); }
  if (serialNo) { req.input('serialNo', sql.NVarChar(100), serialNo); where.push('sc.[serial_no] = @serialNo'); }
  if (groupCode) { req.input('groupCode', sql.NVarChar(50), groupCode); where.push('s.[group_code] = @groupCode'); }
  if (productCode) { req.input('productCode', sql.NVarChar(50), productCode); where.push('s.[product_code] = @productCode'); }
  if (shift) { req.input('shift', sql.VarChar(2), shift); where.push('s.[shift] = @shift'); }
  if (status) { req.input('status', sql.VarChar(20), status); where.push('s.[status] = @status'); }
  if (from) { req.input('from', sql.Date, from); where.push('s.[report_date] >= @from'); }
  if (to) { req.input('to', sql.Date, to); where.push('s.[report_date] <= @to'); }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const offset = Math.max(0, (page - 1) * pageSize);
  req.input('offset', sql.Int, offset).input('pageSize', sql.Int, pageSize);

  const orderCol = col === 'line' || col === 'serial_no' || col === 'scale_name'
    ? `sc.[${col === 'scale_name' ? 'name' : col}]`
    : `s.[${col}]`;

  const result = await req.query(`
    SELECT
      s.[id], s.[scale_id], sc.[name] AS scale_name, sc.[line], sc.[serial_no], sc.[ip], sc.[port],
      s.[group_code], s.[product_code],
      s.[fw_target],s.[fw_ucl],s.[fw_uwl],s.[fw_lwl],s.[fw_lcl],
      s.[nw_target],s.[nw_ucl],s.[nw_uwl],s.[nw_lwl],s.[nw_lcl],s.[nw_max],s.[spec_source],
      s.[package], s.[package_name], s.[customer], s.[destination], s.[label_ink],
      s.[inspector_name], s.[remark],
      s.[start_time], s.[end_time], s.[status], s.[shift], s.[report_date],
      s.[reading_count], s.[avg_weight], s.[min_weight], s.[max_weight], s.[out_of_spec_count],
      COUNT(*) OVER() AS total_count
    FROM [dbo].[Sessions] s
    JOIN [dbo].[Scales] sc ON sc.[id] = s.[scale_id]
    ${whereSql}
    ORDER BY ${orderCol} ${dir}
    OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY
  `);
  return result.recordset;
}

async function getSession(id) {
  const pool = await getPool();
  const result = await pool.request().input('id', sql.BigInt, id).query(`
    SELECT s.*, sc.[name] AS scale_name, sc.[line], sc.[serial_no], sc.[ip], sc.[port]
    FROM [dbo].[Sessions] s JOIN [dbo].[Scales] sc ON sc.[id] = s.[scale_id]
    WHERE s.[id] = @id
  `);
  return result.recordset[0] || null;
}

// ============================================================== Settings (key-value config)
async function getSettings() {
  const pool = await getPool();
  const result = await pool.request().query('SELECT [key], [value] FROM [dbo].[Settings]');
  const out = {};
  for (const row of result.recordset) out[row.key] = row.value;
  return out;
}

async function setSettings(map) {
  const pool = await getPool();
  for (const [key, value] of Object.entries(map)) {
    await pool
      .request()
      .input('key', sql.NVarChar(100), key)
      .input('value', sql.NVarChar(sql.MAX), value == null ? null : String(value))
      .query(`
        MERGE [dbo].[Settings] AS target
        USING (SELECT @key AS [key]) AS src ON target.[key] = src.[key]
        WHEN MATCHED THEN UPDATE SET [value] = @value, [updated_at] = GETDATE()
        WHEN NOT MATCHED THEN INSERT ([key], [value]) VALUES (@key, @value);
      `);
  }
  return getSettings();
}

// ============================================================== ProductSpecs (สำเนาค่าควบคุมในเครื่อง + ค่าที่ปรับหน้างาน)
// db_json = สำเนาจาก WGTCHR · site_json = ค่าที่ผู้ใช้ปรับที่หน้าเว็บ (เฉพาะช่องที่แก้) — ดู sql/migrate_v9_product_specs.sql
let specTableReady = false;
async function ensureProductSpecs() {
  if (specTableReady) return;
  const pool = await getPool();
  try {
    await pool.request().query(`
      IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'ProductSpecs' AND schema_id = SCHEMA_ID('dbo'))
      BEGIN
        CREATE TABLE [dbo].[ProductSpecs] (
          [product_code] NVARCHAR(100) NOT NULL, [group_code] NVARCHAR(100) NULL,
          [db_json] NVARCHAR(MAX) NULL, [db_synced_at] DATETIME NULL,
          [site_json] NVARCHAR(MAX) NULL, [site_updated_at] DATETIME NULL, [site_updated_by] NVARCHAR(100) NULL,
          CONSTRAINT PK_ProductSpecs PRIMARY KEY CLUSTERED ([product_code] ASC));
        CREATE INDEX IX_ProductSpecs_group ON [dbo].[ProductSpecs] ([group_code]);
      END`);
    specTableReady = true;
  } catch (err) {
    throw new Error(`สร้างตาราง ProductSpecs ไม่ได้ (${err.message}) — รัน backend/sql/migrate_v9_product_specs.sql ด้วยบัญชีที่มีสิทธิ์ CREATE TABLE`);
  }
}

async function getProductSpecRow(code) {
  await ensureProductSpecs();
  const pool = await getPool();
  const r = await pool.request().input('code', sql.NVarChar(100), code)
    .query('SELECT * FROM [dbo].[ProductSpecs] WHERE [product_code] = @code');
  return r.recordset[0] || null;
}

/** ใส่/อัปเดตสำเนาจาก WGTCHR (ไม่แตะค่าที่ปรับหน้างาน) — rows = [{ code, group, json }] */
async function upsertProductSpecDb(rows) {
  if (!rows.length) return 0;
  await ensureProductSpecs();
  const pool = await getPool();
  const tx = new sql.Transaction(pool);
  await tx.begin();
  try {
    const ps = new sql.PreparedStatement(tx);
    ps.input('code', sql.NVarChar(100)).input('grp', sql.NVarChar(100)).input('json', sql.NVarChar(sql.MAX));
    await ps.prepare(`
      MERGE [dbo].[ProductSpecs] AS t USING (SELECT @code AS product_code) AS s ON t.[product_code] = s.product_code
      WHEN MATCHED THEN UPDATE SET [group_code] = @grp, [db_json] = @json, [db_synced_at] = GETDATE()
      WHEN NOT MATCHED THEN INSERT ([product_code], [group_code], [db_json], [db_synced_at]) VALUES (@code, @grp, @json, GETDATE());`);
    for (const r of rows) await ps.execute({ code: r.code, grp: r.group ?? null, json: r.json });
    await ps.unprepare();
    await tx.commit();
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  }
  return rows.length;
}

async function saveProductSpecSite(code, groupCode, json, by) {
  await ensureProductSpecs();
  const pool = await getPool();
  await pool.request()
    .input('code', sql.NVarChar(100), code).input('grp', sql.NVarChar(100), groupCode ?? null)
    .input('json', sql.NVarChar(sql.MAX), json).input('by', sql.NVarChar(100), by ?? null)
    .query(`
      MERGE [dbo].[ProductSpecs] AS t USING (SELECT @code AS product_code) AS s ON t.[product_code] = s.product_code
      WHEN MATCHED THEN UPDATE SET [site_json] = @json, [site_updated_at] = GETDATE(), [site_updated_by] = @by,
                                   [group_code] = COALESCE([group_code], @grp)
      WHEN NOT MATCHED THEN INSERT ([product_code], [group_code], [site_json], [site_updated_at], [site_updated_by])
                            VALUES (@code, @grp, @json, GETDATE(), @by);`);
}

/** ล้างค่าที่ปรับหน้างาน (กลับไปใช้ค่าจาก WGTCHR) */
async function clearProductSpecSite(code) {
  await ensureProductSpecs();
  const pool = await getPool();
  await pool.request().input('code', sql.NVarChar(100), code).query(`
    UPDATE [dbo].[ProductSpecs] SET [site_json] = NULL, [site_updated_at] = NULL, [site_updated_by] = NULL WHERE [product_code] = @code;
    DELETE FROM [dbo].[ProductSpecs] WHERE [product_code] = @code AND [db_json] IS NULL AND [site_json] IS NULL;`);
}

async function listProductSpecOverrides() {
  await ensureProductSpecs();
  const pool = await getPool();
  const r = await pool.request().query(
    'SELECT [product_code],[group_code],[db_json],[site_json],[site_updated_at],[site_updated_by] FROM [dbo].[ProductSpecs] WHERE [site_json] IS NOT NULL ORDER BY [product_code]');
  return r.recordset;
}

async function searchProductSpecs(q, limit = 50) {
  await ensureProductSpecs();
  const pool = await getPool();
  const r = await pool.request().input('q', sql.NVarChar(100), `%${q}%`).input('n', sql.Int, limit)
    .query('SELECT TOP (@n) [product_code],[group_code],[db_json],[site_json] FROM [dbo].[ProductSpecs] WHERE [product_code] LIKE @q OR [group_code] LIKE @q ORDER BY [product_code]');
  return r.recordset;
}

async function listProductSpecGroups() {
  await ensureProductSpecs();
  const pool = await getPool();
  const r = await pool.request().query("SELECT DISTINCT [group_code] FROM [dbo].[ProductSpecs] WHERE [group_code] IS NOT NULL AND [group_code] <> '' AND [db_json] IS NOT NULL ORDER BY [group_code]");
  return r.recordset.map((x) => x.group_code);
}

async function listProductSpecsByGroup(group) {
  await ensureProductSpecs();
  const pool = await getPool();
  const r = await pool.request().input('g', sql.NVarChar(100), group)
    .query('SELECT [product_code],[group_code],[db_json],[site_json] FROM [dbo].[ProductSpecs] WHERE [group_code] = @g AND [db_json] IS NOT NULL ORDER BY [product_code]');
  return r.recordset;
}

async function productSpecsSummary() {
  await ensureProductSpecs();
  const pool = await getPool();
  const r = await pool.request().query(
    'SELECT COUNT(*) AS total, SUM(CASE WHEN [db_json] IS NOT NULL THEN 1 ELSE 0 END) AS copied, SUM(CASE WHEN [site_json] IS NOT NULL THEN 1 ELSE 0 END) AS adjusted, MAX([db_synced_at]) AS last_sync FROM [dbo].[ProductSpecs]');
  return r.recordset[0];
}

// ============================================================== Checkweigher (OPC UA)
async function insertCwPiece(p) {
  const pool = await getPool();
  const result = await pool
    .request()
    .input('weight', sql.Float, p.weight)
    .input('ts', sql.DateTime, p.time_stamp)
    .input('scaleId', sql.Int, p.scale_id)
    .input('sessionId', sql.BigInt, p.session_id ?? null)
    .input('rawWeight', sql.Int, p.raw_weight ?? null)
    .input('rankCode', sql.SmallInt, p.rank_code ?? null)
    .input('subRankCode', sql.SmallInt, p.sub_rank_code ?? null)
    .input('passFlag', sql.SmallInt, p.pass_flag ?? null)
    .input('band', sql.TinyInt, p.band ?? null)
    .input('target', sql.Float, p.target_weight ?? null)
    .input('programNo', sql.SmallInt, p.program_no ?? null)
    .input('totalCount', sql.Int, p.total_count ?? null)
    .input('gap', sql.Int, p.gap || 0)
    .query(
      `INSERT INTO [dbo].[CwPieces]
         ([weight],[time_stamp],[scale_id],[session_id],[raw_weight],[rank_code],[sub_rank_code],
          [pass_flag],[band],[target_weight],[program_no],[total_count],[gap])
       VALUES (@weight,@ts,@scaleId,@sessionId,@rawWeight,@rankCode,@subRankCode,
          @passFlag,@band,@target,@programNo,@totalCount,@gap);
       SELECT CAST(SCOPE_IDENTITY() AS BIGINT) AS id;`
    );
  const row = result.recordset && result.recordset[0];
  return row && row.id != null ? Number(row.id) : null;
}

async function insertCwEvent(ev) {
  const pool = await getPool();
  await pool
    .request()
    .input('scaleId', sql.Int, ev.scale_id)
    .input('ts', sql.DateTime, ev.time_stamp)
    .input('type', sql.VarChar(30), ev.event_type)
    .input('severity', sql.VarChar(10), ev.severity || 'info')
    .input('detail', sql.NVarChar(400), ev.detail ? String(ev.detail).slice(0, 400) : null)
    .query(
      `INSERT INTO [dbo].[CwEvents] ([scale_id],[time_stamp],[event_type],[severity],[detail])
       VALUES (@scaleId,@ts,@type,@severity,@detail)`
    );
}

const SNAPSHOT_COLUMNS = [
  ['connected', sql.Bit], ['operation_status', sql.Int], ['program_no', sql.Int], ['program_name', sql.NVarChar(100)],
  ['speed_setting', sql.Int], ['target_weight', sql.Float], ['hi_limit', sql.Float], ['lo_limit', sql.Float],
  ['hihi_limit', sql.Float], ['lolo_limit', sql.Float], ['total_count', sql.Int], ['accept_count', sql.Int],
  ['over_count', sql.Int], ['under_count', sql.Int], ['hihi_count', sql.Int], ['lolo_count', sql.Int],
  ['metal_count', sql.Int], ['error_count', sql.Int], ['average_weight', sql.Float], ['sd_weight', sql.Float],
  ['machine_cp', sql.Float], ['machine_cpk', sql.Float], ['infeed_speed', sql.Int], ['pass_speed', sql.Int],
  ['pieces_in_period', sql.Int], ['gaps_in_period', sql.Int],
];

async function insertCwSnapshot(s) {
  const pool = await getPool();
  const req = pool.request().input('scaleId', sql.Int, s.scale_id).input('ts', sql.DateTime, s.time_stamp);
  for (const [col, type] of SNAPSHOT_COLUMNS) {
    const v = s[col];
    req.input(col, type, col === 'connected' ? (v ? 1 : 0) : (v ?? null));
  }
  const cols = SNAPSHOT_COLUMNS.map(([c]) => `[${c}]`).join(',');
  const params = SNAPSHOT_COLUMNS.map(([c]) => `@${c}`).join(',');
  await req.query(`INSERT INTO [dbo].[CwSnapshots] ([scale_id],[time_stamp],${cols}) VALUES (@scaleId,@ts,${params})`);
}

const CW_PIECE_COLS = `[id],[weight],[time_stamp],[scale_id],[session_id],[raw_weight],[rank_code],[sub_rank_code],
  [pass_flag],[band],[target_weight],[program_no],[total_count],[gap]`;

/** ชิ้นงานในช่วงเวลา (เก่า -> ใหม่) */
async function fetchCwPieces(scaleId, { from, to, sinceId, limit = 5000 }) {
  const pool = await getPool();
  const req = pool.request().input('scaleId', sql.Int, scaleId).input('limit', sql.Int, limit);
  const where = ['[scale_id] = @scaleId'];
  if (from) { req.input('from', sql.DateTime, from); where.push('[time_stamp] >= @from'); }
  if (to) { req.input('to', sql.DateTime, to); where.push('[time_stamp] <= @to'); }
  if (sinceId) { req.input('sinceId', sql.BigInt, sinceId); where.push('[id] > @sinceId'); }
  const result = await req.query(
    `SELECT ${CW_PIECE_COLS} FROM (
       SELECT TOP (@limit) ${CW_PIECE_COLS} FROM [dbo].[CwPieces]
       WHERE ${where.join(' AND ')} ORDER BY [id] DESC
     ) AS t ORDER BY [id] ASC`
  );
  return result.recordset;
}

async function fetchCwEvents(scaleId, { from, to, limit = 200 }) {
  const pool = await getPool();
  const req = pool.request().input('scaleId', sql.Int, scaleId).input('limit', sql.Int, limit);
  const where = ['[scale_id] = @scaleId'];
  if (from) { req.input('from', sql.DateTime, from); where.push('[time_stamp] >= @from'); }
  if (to) { req.input('to', sql.DateTime, to); where.push('[time_stamp] <= @to'); }
  const result = await req.query(
    `SELECT TOP (@limit) [id],[scale_id],[time_stamp],[event_type],[severity],[detail]
     FROM [dbo].[CwEvents] WHERE ${where.join(' AND ')} ORDER BY [id] DESC`
  );
  return result.recordset;
}

/** สรุปผลช่วงเวลา: จำนวน, ค่าเฉลี่ย, SD, แยกตามผล, giveaway, นาทีที่มีการผลิต, ชิ้นหลุด */
async function cwSummary(scaleId, from, to) {
  const pool = await getPool();
  const req = pool.request().input('scaleId', sql.Int, scaleId).input('from', sql.DateTime, from).input('to', sql.DateTime, to);
  const base = 'FROM [dbo].[CwPieces] WHERE [scale_id] = @scaleId AND [time_stamp] BETWEEN @from AND @to';
  const result = await req.query(`
    SELECT COUNT(*) AS n, AVG([weight]) AS avg_w, STDEV([weight]) AS sd_w, MIN([weight]) AS min_w, MAX([weight]) AS max_w,
           SUM([gap]) AS gaps, AVG([target_weight]) AS avg_target,
           SUM(CASE WHEN [band] = 0 THEN 1 ELSE 0 END) AS band_accept,
           SUM(CASE WHEN [band] = 1 THEN 1 ELSE 0 END) AS band_over,
           SUM(CASE WHEN [band] = 2 THEN 1 ELSE 0 END) AS band_under,
           SUM(CASE WHEN [band] = 3 THEN 1 ELSE 0 END) AS band_hihi,
           SUM(CASE WHEN [band] = 4 THEN 1 ELSE 0 END) AS band_lolo,
           SUM(CASE WHEN [band] = 0 AND [target_weight] IS NOT NULL THEN [weight] - [target_weight] ELSE 0 END) AS giveaway_g,
           SUM(CASE WHEN [band] = 0 AND [target_weight] IS NOT NULL THEN 1 ELSE 0 END) AS giveaway_n,
           COUNT(DISTINCT DATEDIFF(MINUTE, '20000101', [time_stamp])) AS run_minutes,
           MIN([time_stamp]) AS first_ts, MAX([time_stamp]) AS last_ts
    ${base};
    SELECT [rank_code], COUNT(*) AS n ${base} GROUP BY [rank_code] ORDER BY [rank_code];
    SELECT [program_no], COUNT(*) AS n, AVG([weight]) AS avg_w, AVG([target_weight]) AS target ${base}
    GROUP BY [program_no] ORDER BY [program_no];
  `);
  return { totals: result.recordsets[0][0], ranks: result.recordsets[1], programs: result.recordsets[2] };
}

async function fetchCwSnapshots(scaleId, from, to, limit = 2000) {
  const pool = await getPool();
  const result = await pool
    .request()
    .input('scaleId', sql.Int, scaleId).input('from', sql.DateTime, from).input('to', sql.DateTime, to).input('limit', sql.Int, limit)
    .query(`SELECT TOP (@limit) * FROM [dbo].[CwSnapshots]
            WHERE [scale_id] = @scaleId AND [time_stamp] BETWEEN @from AND @to ORDER BY [time_stamp] ASC`);
  return result.recordset;
}

async function ping() {
  const pool = await getPool();
  await pool.request().query('SELECT 1 AS ok');
  return true;
}

function status() {
  return {
    enabled: config.dbEnabled,
    target: `${config.db.server}:${config.db.port}/${config.db.database}`,
    table: TABLE,
    allowed_tables: Array.from(ALLOWED_TABLES),
    connected: Boolean(poolPromise && connectedAt),
    connected_at: connectedAt ? connectedAt.toISOString() : null,
    last_error: lastError,
  };
}

async function close() {
  if (!poolPromise) return;
  try {
    const pool = await poolPromise;
    await pool.close();
  } catch {
    /* ปิดไม่ได้ก็ไม่เป็นไร กำลังจะดับ process อยู่แล้ว */
  }
  poolPromise = null;
  connectedAt = null;
}

module.exports = {
  insertWeight,
  fetchRecent,
  fetchHistory,
  fetchSince,
  fetchRange,
  fetchWeightsBySession,
  fetchScopeStats,
  claimUnassignedPieces,
  getProductSpecRow,
  upsertProductSpecDb,
  saveProductSpecSite,
  clearProductSpecSite,
  listProductSpecOverrides,
  searchProductSpecs,
  listProductSpecGroups,
  listProductSpecsByGroup,
  productSpecsSummary,
  fetchBuckets,
  fetchDaySegments,
  listScales,
  createScale,
  updateScale,
  deleteScale,
  findRunningSessionByScale,
  createSession,
  closeSession,
  updateSessionTimes,
  listSessions,
  getSession,
  getSettings,
  setSettings,
  insertCwPiece,
  insertCwEvent,
  insertCwSnapshot,
  fetchCwPieces,
  fetchCwEvents,
  fetchCwSnapshots,
  cwSummary,
  ping,
  status,
  close,
};