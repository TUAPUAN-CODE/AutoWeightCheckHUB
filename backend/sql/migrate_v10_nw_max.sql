-- migrate_v10: Max Net Weight + ที่มาของค่าควบคุมในเอกสาร (Sessions)
--   nw_max      = Max Net Weight ของเอกสาร (snapshot ตอนกดเริ่ม) — น้ำหนักที่เกิน UCL แต่ไม่เกินค่านี้ยังถือว่าอยู่ใน Spec
--   spec_source = ที่มาของค่าควบคุม: database | site (ปรับหน้างาน) | cache | machine (ดึงจากเครื่อง) | manual (พนักงานกรอกเอง)
-- รันซ้ำได้ (idempotent) — ไม่รันเอง backend จะเพิ่มคอลัมน์ให้ตอนใช้งานครั้งแรกถ้า user ของ DB มีสิทธิ์ ALTER TABLE
--   sqlcmd -S <DB_SERVER> -d AUTO_WEIGHT -U <user> -I -i backend/sql/migrate_v10_nw_max.sql
SET QUOTED_IDENTIFIER ON;
GO

IF COL_LENGTH('dbo.Sessions', 'nw_max') IS NULL
    ALTER TABLE [dbo].[Sessions] ADD [nw_max] FLOAT NULL;
GO

IF COL_LENGTH('dbo.Sessions', 'spec_source') IS NULL
    ALTER TABLE [dbo].[Sessions] ADD [spec_source] NVARCHAR(20) NULL;
GO
