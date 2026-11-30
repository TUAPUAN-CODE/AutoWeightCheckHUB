-- migrate_v9: สำเนาค่าควบคุม (Spec) ของแต่ละ Product Code ในเครื่อง + ค่าที่ปรับหน้างาน
--   ดึงรหัสสินค้า / ค่าควบคุมจาก ITC.SCC.IVDB.WGTCHR มาเก็บไว้ที่นี่ (db_json) และเก็บค่าที่ผู้ใช้ปรับที่หน้าเว็บแยกไว้ (site_json)
--   ตอนกดเริ่มเอกสาร: ใช้ค่าที่ปรับหน้างานก่อน ถ้าไม่ได้ปรับ ใช้ค่าจาก WGTCHR เหมือนเดิม (ดึงสดแล้วอัปเดตสำเนา; ต่อ WGTCHR ไม่ได้ใช้สำเนาล่าสุดแทน)
--   Settings 'spec.source' = 'database' (ค่าจากฐานข้อมูล, ค่าเริ่มต้น) | 'machine' (ค่าจากโปรแกรมบนเครื่อง checkweigher ตอนกดเริ่ม)
-- รันซ้ำได้ (idempotent) — ไม่รันเอง backend จะสร้างตารางให้ตอนใช้งานครั้งแรกถ้า user ของ DB มีสิทธิ์ CREATE TABLE
--   sqlcmd -S <DB_SERVER> -d AUTO_WEIGHT -U <user> -I -i backend/sql/migrate_v9_product_specs.sql
SET QUOTED_IDENTIFIER ON;
GO

IF NOT EXISTS (SELECT 1 FROM sys.tables WHERE name = 'ProductSpecs' AND schema_id = SCHEMA_ID('dbo'))
BEGIN
    CREATE TABLE [dbo].[ProductSpecs]
    (
        [product_code]    NVARCHAR(100) NOT NULL,
        [group_code]      NVARCHAR(100) NULL,
        [db_json]         NVARCHAR(MAX) NULL,      -- สำเนาจาก WGTCHR (fw*/nw* + PackageSize/PackageName/Customer/Destination/LabelInk)
        [db_synced_at]    DATETIME      NULL,
        [site_json]       NVARCHAR(MAX) NULL,      -- ค่าที่ปรับหน้างาน (เฉพาะช่องที่แก้) — NULL = ไม่ได้ปรับ
        [site_updated_at] DATETIME      NULL,
        [site_updated_by] NVARCHAR(100) NULL,
        CONSTRAINT PK_ProductSpecs PRIMARY KEY CLUSTERED ([product_code] ASC)
    );
    CREATE INDEX IX_ProductSpecs_group ON [dbo].[ProductSpecs] ([group_code]);
END
GO

IF NOT EXISTS (SELECT 1 FROM [dbo].[Settings] WHERE [key] = 'spec.source')
    INSERT INTO [dbo].[Settings] ([key],[value]) VALUES ('spec.source', 'database');
GO
