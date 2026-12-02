-- migrate_v10: ระบบความปลอดภัย — บัญชีผู้ใช้ (AppUsers), session ที่ login อยู่ (AppSessions), บันทึกการกระทำ (AuditLog)
-- รันซ้ำได้ (idempotent) — ถ้าไม่รัน backend จะสร้างให้เองตอนเริ่มทำงาน ถ้า user ของ DB มีสิทธิ์ CREATE TABLE
--   sqlcmd -S <DB_SERVER> -d AUTO_WEIGHT -U <user> -I -i backend/sql/migrate_v10_security.sql
-- รหัสผ่านเก็บเป็น hash scrypt (ไม่มีใครถอดกลับเป็นรหัสจริงได้) · session เก็บเฉพาะ SHA-256 ของ token
SET QUOTED_IDENTIFIER ON;
GO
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
END;
GO

-- (แนะนำ) ให้บัญชีที่ backend ใช้ "ลบ" บันทึกการกระทำไม่ได้ — ใครเข้าถึง backend ได้ก็ลบร่องรอยไม่ได้
-- DENY DELETE, UPDATE ON [dbo].[AuditLog] TO [<DB_USER ของ backend>];
