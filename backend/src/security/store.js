'use strict';

/**
 * ที่เก็บข้อมูลระบบความปลอดภัย: ผู้ใช้ (AppUsers), session ที่ login อยู่ (AppSessions), บันทึกการกระทำ (AuditLog)
 *
 * - DB_ENABLED=true (ใช้งานจริง)  → เก็บใน SQL Server ฐานเดียวกับระบบ (ตารางสร้างเองครั้งแรก หรือรัน sql/migrate_v10_security.sql)
 * - DB_ENABLED=false (ทดสอบ)      → เก็บผู้ใช้/บันทึกในไฟล์ backend/data/security.json, session อยู่ใน memory
 *
 * ทุก query ใช้ parameter (@name) — ไม่มีการต่อข้อความจากผู้ใช้เข้า SQL
 * session เก็บแค่ SHA-256 ของ token: ถ้าฐานข้อมูลหลุด เอา token ไปใช้ login แทนไม่ได้
 */

const fs = require('fs');
const path = require('path');
const config = require('../config');
const db = require('../db');
const logger = require('../logger');

const useDb = () => config.dbEnabled;

// ====================================================================== SQL
const DDL = `
IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'AppUsers' AND schema_id = SCHEMA_ID('dbo'))
BEGIN
  CREATE TABLE [dbo].[AppUsers] (
    [id] INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AppUsers PRIMARY KEY,
    [username] NVARCHAR(50) NOT NULL,
    [display_name] NVARCHAR(100) NULL,
    [password_hash] NVARCHAR(255) NOT NULL,
    [role] NVARCHAR(20) NOT NULL CONSTRAINT DF_AppUsers_role DEFAULT ('qc'),
    [active] BIT NOT NULL CONSTRAINT DF_AppUsers_active DEFAULT (1),
    [must_change] BIT NOT NULL CONSTRAINT DF_AppUsers_must DEFAULT (0),
    [failed_count] INT NOT NULL CONSTRAINT DF_AppUsers_failed DEFAULT (0),
    [locked_until] DATETIME2 NULL,
    [last_login_at] DATETIME2 NULL,
    [password_changed_at] DATETIME2 NULL,
    [created_at] DATETIME2 NOT NULL CONSTRAINT DF_AppUsers_created DEFAULT (SYSDATETIME()),
    [updated_at] DATETIME2 NOT NULL CONSTRAINT DF_AppUsers_updated DEFAULT (SYSDATETIME()),
    CONSTRAINT CK_AppUsers_role CHECK ([role] IN ('viewer','qc','admin'))
  );
  CREATE UNIQUE INDEX UX_AppUsers_username ON [dbo].[AppUsers] ([username]);
END;
IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'AppSessions' AND schema_id = SCHEMA_ID('dbo'))
BEGIN
  CREATE TABLE [dbo].[AppSessions] (
    [token_hash] CHAR(64) NOT NULL CONSTRAINT PK_AppSessions PRIMARY KEY,
    [user_id] INT NOT NULL CONSTRAINT FK_AppSessions_user REFERENCES [dbo].[AppUsers]([id]),
    [created_at] DATETIME2 NOT NULL,
    [last_seen_at] DATETIME2 NOT NULL,
    [expires_at] DATETIME2 NOT NULL,
    [ip] NVARCHAR(64) NULL,
    [user_agent] NVARCHAR(300) NULL
  );
  CREATE INDEX IX_AppSessions_user ON [dbo].[AppSessions] ([user_id]);
  CREATE INDEX IX_AppSessions_expires ON [dbo].[AppSessions] ([expires_at]);
END;
IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'AuditLog' AND schema_id = SCHEMA_ID('dbo'))
BEGIN
  CREATE TABLE [dbo].[AuditLog] (
    [id] BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_AuditLog PRIMARY KEY,
    [at] DATETIME2 NOT NULL CONSTRAINT DF_AuditLog_at DEFAULT (SYSDATETIME()),
    [user_id] INT NULL,
    [username] NVARCHAR(50) NULL,
    [action] NVARCHAR(50) NOT NULL,
    [method] NVARCHAR(10) NULL,
    [path] NVARCHAR(300) NULL,
    [status] INT NULL,
    [ip] NVARCHAR(64) NULL,
    [detail] NVARCHAR(1000) NULL
  );
  CREATE INDEX IX_AuditLog_at ON [dbo].[AuditLog] ([at] DESC);
END;`;

const USER_COLS = '[id],[username],[display_name],[password_hash],[role],[active],[must_change],[failed_count],[locked_until],[last_login_at],[password_changed_at],[created_at]';

function mapUser(r) {
  if (!r) return null;
  return {
    id: Number(r.id), username: r.username, display_name: r.display_name || null, password_hash: r.password_hash,
    role: r.role, active: Boolean(r.active), must_change: Boolean(r.must_change), failed_count: Number(r.failed_count || 0),
    locked_until: r.locked_until ? new Date(r.locked_until) : null, last_login_at: r.last_login_at ? new Date(r.last_login_at) : null,
    password_changed_at: r.password_changed_at ? new Date(r.password_changed_at) : null, created_at: r.created_at ? new Date(r.created_at) : null,
  };
}

const sqlStore = {
  async init() {
    const pool = await db.getPool();
    await pool.request().query(DDL);
  },
  async countUsers() {
    const pool = await db.getPool();
    const r = await pool.request().query('SELECT COUNT(*) AS n FROM [dbo].[AppUsers]');
    return Number(r.recordset[0].n);
  },
  async findUserByName(username) {
    const pool = await db.getPool();
    const r = await pool.request().input('u', db.sql.NVarChar(50), username)
      .query(`SELECT ${USER_COLS} FROM [dbo].[AppUsers] WHERE [username] = @u`);
    return mapUser(r.recordset[0]);
  },
  async findUserById(id) {
    const pool = await db.getPool();
    const r = await pool.request().input('id', db.sql.Int, id).query(`SELECT ${USER_COLS} FROM [dbo].[AppUsers] WHERE [id] = @id`);
    return mapUser(r.recordset[0]);
  },
  async listUsers() {
    const pool = await db.getPool();
    const r = await pool.request().query(`SELECT ${USER_COLS} FROM [dbo].[AppUsers] ORDER BY [username]`);
    return r.recordset.map(mapUser);
  },
  async createUser(u) {
    const pool = await db.getPool();
    const r = await pool.request()
      .input('u', db.sql.NVarChar(50), u.username).input('d', db.sql.NVarChar(100), u.display_name || null)
      .input('h', db.sql.NVarChar(255), u.password_hash).input('r', db.sql.NVarChar(20), u.role)
      .input('m', db.sql.Bit, u.must_change ? 1 : 0)
      .query(`INSERT INTO [dbo].[AppUsers] ([username],[display_name],[password_hash],[role],[must_change],[password_changed_at])
              OUTPUT INSERTED.[id] VALUES (@u,@d,@h,@r,@m,SYSDATETIME())`);
    return this.findUserById(r.recordset[0].id);
  },
  async updateUser(id, f) {
    const sets = []; const req = (await db.getPool()).request().input('id', db.sql.Int, id);
    const T = {
      display_name: db.sql.NVarChar(100), password_hash: db.sql.NVarChar(255), role: db.sql.NVarChar(20), active: db.sql.Bit,
      must_change: db.sql.Bit, failed_count: db.sql.Int, locked_until: db.sql.DateTime2, last_login_at: db.sql.DateTime2, password_changed_at: db.sql.DateTime2,
    };
    for (const [k, type] of Object.entries(T)) {
      if (f[k] === undefined) continue;
      sets.push(`[${k}] = @${k}`); // ชื่อคอลัมน์มาจากรายการตายตัวข้างบนเท่านั้น
      req.input(k, type, f[k]);
    }
    if (!sets.length) return this.findUserById(id);
    await req.query(`UPDATE [dbo].[AppUsers] SET ${sets.join(', ')}, [updated_at] = SYSDATETIME() WHERE [id] = @id`);
    return this.findUserById(id);
  },
  async createSession(s) {
    const pool = await db.getPool();
    await pool.request().input('t', db.sql.Char(64), s.token_hash).input('u', db.sql.Int, s.user_id)
      .input('c', db.sql.DateTime2, s.created_at).input('l', db.sql.DateTime2, s.last_seen_at).input('e', db.sql.DateTime2, s.expires_at)
      .input('ip', db.sql.NVarChar(64), s.ip).input('ua', db.sql.NVarChar(300), s.user_agent)
      .query('INSERT INTO [dbo].[AppSessions] ([token_hash],[user_id],[created_at],[last_seen_at],[expires_at],[ip],[user_agent]) VALUES (@t,@u,@c,@l,@e,@ip,@ua)');
  },
  async getSession(tokenHash) {
    const pool = await db.getPool();
    const r = await pool.request().input('t', db.sql.Char(64), tokenHash)
      .query('SELECT [token_hash],[user_id],[created_at],[last_seen_at],[expires_at] FROM [dbo].[AppSessions] WHERE [token_hash] = @t');
    const s = r.recordset[0];
    return s ? { ...s, user_id: Number(s.user_id), created_at: new Date(s.created_at), last_seen_at: new Date(s.last_seen_at), expires_at: new Date(s.expires_at) } : null;
  },
  async touchSession(tokenHash, lastSeen) {
    const pool = await db.getPool();
    await pool.request().input('t', db.sql.Char(64), tokenHash).input('l', db.sql.DateTime2, lastSeen)
      .query('UPDATE [dbo].[AppSessions] SET [last_seen_at] = @l WHERE [token_hash] = @t');
  },
  async deleteSession(tokenHash) {
    const pool = await db.getPool();
    await pool.request().input('t', db.sql.Char(64), tokenHash).query('DELETE FROM [dbo].[AppSessions] WHERE [token_hash] = @t');
  },
  async deleteSessionsForUser(userId, exceptHash = null) {
    const pool = await db.getPool();
    await pool.request().input('u', db.sql.Int, userId).input('x', db.sql.Char(64), exceptHash)
      .query('DELETE FROM [dbo].[AppSessions] WHERE [user_id] = @u AND (@x IS NULL OR [token_hash] <> @x)');
  },
  async purgeExpired(now, idleBefore) {
    const pool = await db.getPool();
    const r = await pool.request().input('n', db.sql.DateTime2, now).input('i', db.sql.DateTime2, idleBefore)
      .query('DELETE FROM [dbo].[AppSessions] WHERE [expires_at] < @n OR [last_seen_at] < @i');
    return r.rowsAffected[0] || 0;
  },
  async audit(e) {
    const pool = await db.getPool();
    await pool.request().input('uid', db.sql.Int, e.user_id ?? null).input('u', db.sql.NVarChar(50), e.username ?? null)
      .input('a', db.sql.NVarChar(50), e.action).input('m', db.sql.NVarChar(10), e.method ?? null)
      .input('p', db.sql.NVarChar(300), (e.path || '').slice(0, 300)).input('s', db.sql.Int, e.status ?? null)
      .input('ip', db.sql.NVarChar(64), e.ip ?? null).input('d', db.sql.NVarChar(1000), e.detail ? String(e.detail).slice(0, 1000) : null)
      .query('INSERT INTO [dbo].[AuditLog] ([user_id],[username],[action],[method],[path],[status],[ip],[detail]) VALUES (@uid,@u,@a,@m,@p,@s,@ip,@d)');
  },
  async listAudit(limit) {
    const pool = await db.getPool();
    const r = await pool.request().input('n', db.sql.Int, limit)
      .query('SELECT TOP (@n) [id],[at],[username],[action],[method],[path],[status],[ip],[detail] FROM [dbo].[AuditLog] ORDER BY [id] DESC');
    return r.recordset.map((x) => ({ ...x, id: Number(x.id) }));
  },
};

// ================================================================= ไฟล์ (โหมดทดสอบ)
const FILE = path.join(__dirname, '..', '..', 'data', 'security.json');
let mem = null;
const sessions = new Map();

function load() {
  if (mem) return mem;
  try { mem = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { mem = { users: [], audit: [], nextUser: 1, nextAudit: 1 }; }
  return mem;
}
function save() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(mem, null, 1), { mode: 0o600 });
  fs.renameSync(tmp, FILE); // เขียนไฟล์ชั่วคราวก่อนแล้วสลับ — ไฟล์ไม่พังถ้าไฟดับกลางคัน
}
const reviveUser = (u) => mapUser(u && { ...u });

const fileStore = {
  async init() { load(); },
  async countUsers() { return load().users.length; },
  async findUserByName(username) { return reviveUser(load().users.find((u) => u.username.toLowerCase() === String(username).toLowerCase())); },
  async findUserById(id) { return reviveUser(load().users.find((u) => u.id === Number(id))); },
  async listUsers() { return load().users.map(reviveUser).sort((a, b) => a.username.localeCompare(b.username)); },
  async createUser(u) {
    const m = load();
    if (m.users.some((x) => x.username.toLowerCase() === u.username.toLowerCase())) throw Object.assign(new Error('duplicate'), { number: 2601 });
    const now = new Date();
    const row = { id: m.nextUser++, username: u.username, display_name: u.display_name || null, password_hash: u.password_hash, role: u.role,
      active: true, must_change: Boolean(u.must_change), failed_count: 0, locked_until: null, last_login_at: null, password_changed_at: now, created_at: now };
    m.users.push(row); save();
    return reviveUser(row);
  },
  async updateUser(id, f) {
    const m = load(); const row = m.users.find((u) => u.id === Number(id));
    if (!row) return null;
    for (const k of ['display_name', 'password_hash', 'role', 'active', 'must_change', 'failed_count', 'locked_until', 'last_login_at', 'password_changed_at']) {
      if (f[k] !== undefined) row[k] = f[k];
    }
    save();
    return reviveUser(row);
  },
  async createSession(s) { sessions.set(s.token_hash, { ...s }); },
  async getSession(h) { const s = sessions.get(h); return s ? { ...s } : null; },
  async touchSession(h, l) { const s = sessions.get(h); if (s) s.last_seen_at = l; },
  async deleteSession(h) { sessions.delete(h); },
  async deleteSessionsForUser(uid, except = null) { for (const [h, s] of sessions) if (s.user_id === uid && h !== except) sessions.delete(h); },
  async purgeExpired(now, idleBefore) {
    let n = 0;
    for (const [h, s] of sessions) if (s.expires_at < now || s.last_seen_at < idleBefore) { sessions.delete(h); n++; }
    return n;
  },
  async audit(e) {
    const m = load();
    m.audit.push({ id: m.nextAudit++, at: new Date().toISOString(), ...e });
    if (m.audit.length > 5000) m.audit.splice(0, m.audit.length - 5000);
    save();
  },
  async listAudit(limit) { return load().audit.slice(-limit).reverse(); },
};

const store = new Proxy({}, { get: (_t, k) => (useDb() ? sqlStore : fileStore)[k] });

module.exports = store;
module.exports.logger = logger;
