/*
  capacity-report.sql — รายงานขนาด/อัตราโตของตารางข้อมูล เพื่อเทียบกับแผนความจุใน docs/CAPACITY.md (NF8.02 / NF8.04) — อ่านอย่างเดียว

  รันบนฐาน AUTO_WEIGHT (DBA, ทุกเดือน): ผล 3 ส่วน
    1) ขนาดแต่ละตาราง (แถว, MB ข้อมูล, MB ดัชนี, ไบต์ต่อแถว)
    2) อัตราโต: แถวต่อวันใน 30 วันล่าสุด → คาดการณ์ GB/ปี
    3) เหลือที่ว่างใน identity กี่ % ก่อนเต็ม (Spout 1-3 / Auto เป็น INT สูงสุด 2,147,483,647)
*/
SET NOCOUNT ON;

-- 1) ขนาดตาราง
SELECT OBJECT_SCHEMA_NAME(ps.object_id) + N'.' + OBJECT_NAME(ps.object_id) AS tbl,
       SUM(CASE WHEN ps.index_id IN (0, 1) THEN ps.row_count END) AS row_count,
       CONVERT(DECIMAL(18, 1), SUM(CASE WHEN ps.index_id IN (0, 1) THEN ps.used_page_count END) * 8.0 / 1024) AS data_mb,
       CONVERT(DECIMAL(18, 1), SUM(CASE WHEN ps.index_id > 1 THEN ps.used_page_count END) * 8.0 / 1024) AS index_mb,
       CONVERT(DECIMAL(18, 1), SUM(ps.used_page_count) * 8192.0 / NULLIF(SUM(CASE WHEN ps.index_id IN (0, 1) THEN ps.row_count END), 0)) AS bytes_per_row_total
FROM sys.dm_db_partition_stats ps
JOIN sys.tables t ON t.object_id = ps.object_id
WHERE t.name IN (N'Auto', N'Spout 1', N'Spout 2', N'Spout 3', N'CwPieces', N'CwSnapshots', N'CwEvents', N'Sessions', N'Scales', N'AppUsers', N'AuditLog')
GROUP BY ps.object_id
ORDER BY data_mb DESC;

-- 2) อัตราโต 30 วันล่าสุด (นับจาก time_stamp)
SELECT x.tbl, x.rows_30d, CONVERT(DECIMAL(18, 1), x.rows_30d / 30.0) AS rows_per_day
FROM (
    SELECT N'Spout 1' AS tbl, COUNT_BIG(*) AS rows_30d FROM dbo.[Spout 1] WHERE time_stamp >= DATEADD(DAY, -30, GETDATE())
    UNION ALL SELECT N'Spout 2', COUNT_BIG(*) FROM dbo.[Spout 2] WHERE time_stamp >= DATEADD(DAY, -30, GETDATE())
    UNION ALL SELECT N'Spout 3', COUNT_BIG(*) FROM dbo.[Spout 3] WHERE time_stamp >= DATEADD(DAY, -30, GETDATE())
    UNION ALL SELECT N'CwPieces', COUNT_BIG(*) FROM dbo.CwPieces WHERE time_stamp >= DATEADD(DAY, -30, GETDATE())
) x;

-- 3) identity ใกล้เต็มแค่ไหน (INT)
SELECT OBJECT_NAME(ic.object_id) AS tbl, CONVERT(BIGINT, ic.last_value) AS last_id,
       CONVERT(DECIMAL(9, 4), CONVERT(BIGINT, ic.last_value) * 100.0 / 2147483647) AS pct_of_int_max
FROM sys.identity_columns ic
JOIN sys.types ty ON ty.user_type_id = ic.user_type_id
WHERE ty.name = N'int' AND OBJECT_NAME(ic.object_id) IN (N'Auto', N'Spout 1', N'Spout 2', N'Spout 3')
ORDER BY pct_of_int_max DESC;
