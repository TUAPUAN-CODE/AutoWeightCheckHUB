-- migrate_v11: รหัสฟอร์มใบ WEIGHT CHECK RECORD เปลี่ยนจาก F3QCPFB8-1-01/9/2025 เป็น F3QCPFB10-0-26/12/2026
--   (ฟอร์มใหม่ไม่มีแถว CHECK LIST และ REMARK รายชั่วโมง — ดู frontend/public/report.js)
-- รันซ้ำได้ (idempotent) และเปลี่ยนเฉพาะค่าที่ยังเป็นรหัสเก่า — ไม่รันก็ได้ หน้าประวัติจะใช้รหัสใหม่แทนรหัสเก่าให้เอง
--   sqlcmd -S <DB_SERVER> -d AUTO_WEIGHT -U <user> -I -i backend/sql/migrate_v11_form_f3qcpfb10.sql
SET QUOTED_IDENTIFIER ON;
GO

IF OBJECT_ID('dbo.Settings', 'U') IS NOT NULL
BEGIN
    UPDATE [dbo].[Settings] SET [value] = N'F3QCPFB10-0-26/12/2026'
    WHERE [key] = 'report.formCode' AND [value] IN (N'F3QCPFB8-1-01/9/2025', N'F3QCPFB10-0-19/12/2026');

    IF NOT EXISTS (SELECT 1 FROM [dbo].[Settings] WHERE [key] = 'report.formCode')
        INSERT INTO [dbo].[Settings] ([key],[value]) VALUES ('report.formCode', N'F3QCPFB10-0-26/12/2026');
END
GO

PRINT 'Done. report.formCode = F3QCPFB10-0-26/12/2026';
