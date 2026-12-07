/*
  maintenance-retention.sql — เก็บถาวร (archive) และลบข้อมูลน้ำหนักที่เก่าเกินนโยบาย (NF5.01 Archiving / NF5.02 Retention)

  *** DBA รันเองบนฐาน AUTO_WEIGHT เท่านั้น — ไม่มีโค้ดของแอปเรียกสคริปต์นี้ และแอปไม่มีสิทธิ์ลบข้อมูลน้ำหนัก ***
  *** ยังไม่ได้ทดสอบกับ SQL Server จริงในการพัฒนา (ตรวจ syntax ด้วย parser แล้วเท่านั้น) — ทดสอบบนสำเนาฐานข้อมูลก่อนเสมอ ***

  ระยะเวลาเก็บข้อมูล (@RetentionMonths) "ไม่มีค่าเริ่มต้น" — เป็นนโยบายที่ QC Manager / Business Owner ต้องอนุมัติ
  (ข้อกำหนดบันทึก QC / HACCP / ลูกค้า) · สคริปต์ไม่ยอมทำงานถ้าไม่ระบุ

  ขั้นตอนที่ปลอดภัย:
    1) สำรองฐานข้อมูลเต็มก่อน (deploy/backup-db.ps1) แล้วลองกู้คืนบนเครื่องทดสอบ
    2) รัน @Mode = N'REPORT'  → ดูจำนวนแถว/ขนาดที่จะถูกย้าย-ลบ ต่อตาราง (ไม่แก้อะไร)
    3) รัน @Mode = N'ARCHIVE' + @ArchiveDb = ฐานข้อมูลเก็บถาวร (สร้างไว้บน storage ราคาถูก/อีก filegroup) → ย้ายทีละ batch (DELETE ... OUTPUT INTO)
       ถ้าไม่ระบุ @ArchiveDb = ลบทิ้งถาวรโดยไม่เก็บสำเนา (ต้องตั้ง @ConfirmPermanentDelete = 1 เพิ่ม)
  ความปลอดภัยในตัวสคริปต์:
    - ไม่แตะแถวของเอกสารที่ยังเปิดอยู่ (Sessions.end_time IS NULL)
    - ลบทีละ @BatchSize แถว (ล็อกสั้น ไม่ทำ transaction log โต) · หยุดได้กลางทาง รันซ้ำต่อได้
    - ตาราง Sessions (สรุปผลของแต่ละเอกสาร) ไม่ถูกลบ — แต่ใบ PDF/กราฟของเอกสารที่ถูกย้ายออกจะไม่มีค่าน้ำหนักดิบ จนกว่าจะกู้จาก archive
*/
SET NOCOUNT ON;
SET XACT_ABORT ON;

DECLARE @Mode                   NVARCHAR(10) = N'REPORT';   -- REPORT | ARCHIVE
DECLARE @RetentionMonths        INT          = NULL;        -- *** ต้องระบุ (เช่น 36) — นโยบายที่ได้รับอนุมัติ ***
DECLARE @ArchiveDb              SYSNAME      = NULL;        -- เช่น N'AUTO_WEIGHT_ARCHIVE' (ต้องมีอยู่แล้ว) · NULL = ไม่เก็บสำเนา
DECLARE @ConfirmPermanentDelete BIT          = 0;           -- 1 = ยืนยันว่าจะลบถาวรโดยไม่เก็บ archive
DECLARE @BatchSize              INT          = 50000;

-- ---------------------------------------------------------------- ตรวจพารามิเตอร์
IF @RetentionMonths IS NULL OR @RetentionMonths < 1
    THROW 50001, N'ต้องกำหนด @RetentionMonths ตามนโยบายเก็บข้อมูลที่ Business Owner อนุมัติ', 1;
IF @Mode NOT IN (N'REPORT', N'ARCHIVE')
    THROW 50002, N'@Mode ต้องเป็น REPORT หรือ ARCHIVE', 1;
IF @Mode = N'ARCHIVE' AND @ArchiveDb IS NULL AND @ConfirmPermanentDelete <> 1
    THROW 50003, N'ไม่ได้ระบุ @ArchiveDb — ถ้าต้องการลบถาวรโดยไม่เก็บสำเนา ให้ตั้ง @ConfirmPermanentDelete = 1', 1;
IF @ArchiveDb IS NOT NULL AND DB_ID(@ArchiveDb) IS NULL
    THROW 50004, N'ไม่พบฐานข้อมูล @ArchiveDb', 1;
IF @BatchSize < 1000 OR @BatchSize > 500000
    THROW 50005, N'@BatchSize ต้องอยู่ระหว่าง 1,000 - 500,000', 1;

DECLARE @Cutoff DATETIME = DATEADD(MONTH, -@RetentionMonths, GETDATE());
PRINT CONCAT(N'โหมด ', @Mode, N' · เก็บ ', @RetentionMonths, N' เดือน · ตัดที่เวลา < ', CONVERT(NVARCHAR(19), @Cutoff, 120));

-- ---------------------------------------------------------------- ตารางเป้าหมาย (เฉพาะที่มีอยู่จริงในฐานข้อมูลนี้)
DECLARE @T TABLE (obj SYSNAME, time_col SYSNAME);
INSERT INTO @T (obj, time_col)
SELECT v.obj, v.time_col
FROM (VALUES (N'dbo.Auto', N'time_stamp'), (N'dbo.Spout 1', N'time_stamp'), (N'dbo.Spout 2', N'time_stamp'), (N'dbo.Spout 3', N'time_stamp'),
             (N'dbo.CwPieces', N'time_stamp'), (N'dbo.CwSnapshots', N'time_stamp'), (N'dbo.CwEvents', N'time_stamp')) AS v (obj, time_col)
WHERE OBJECT_ID(v.obj) IS NOT NULL;

DECLARE @obj SYSNAME, @col SYSNAME, @sql NVARCHAR(MAX), @n BIGINT, @mb DECIMAL(18, 1), @moved BIGINT, @batch INT;
DECLARE @guard NVARCHAR(400), @cols NVARCHAR(MAX), @selcols NVARCHAR(MAX), @arch NVARCHAR(400), @bare SYSNAME;

DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT obj, time_col FROM @T ORDER BY obj;
OPEN c;
FETCH NEXT FROM c INTO @obj, @col;
WHILE @@FETCH_STATUS = 0
BEGIN
    -- เงื่อนไข: เก่ากว่า cutoff และ (ถ้าตารางมี session_id) ไม่ใช่ของเอกสารที่ยังเปิดอยู่
    SET @guard = CONCAT(N'x.', QUOTENAME(@col), N' < @cutoff');
    IF COL_LENGTH(@obj, N'session_id') IS NOT NULL
        SET @guard += N' AND NOT EXISTS (SELECT 1 FROM dbo.Sessions s WHERE s.id = x.session_id AND s.end_time IS NULL)';

    SET @sql = CONCAT(N'SELECT @n = COUNT_BIG(*) FROM ', @obj, N' x WHERE ', @guard);
    EXEC sys.sp_executesql @sql, N'@cutoff DATETIME, @n BIGINT OUTPUT', @cutoff = @Cutoff, @n = @n OUTPUT;

    SELECT @mb = CONVERT(DECIMAL(18, 1), SUM(ps.used_page_count) * 8.0 / 1024)
    FROM sys.dm_db_partition_stats ps WHERE ps.object_id = OBJECT_ID(@obj) AND ps.index_id IN (0, 1);
    PRINT CONCAT(@obj, N': เข้าเกณฑ์ ', @n, N' แถว (ตารางหลักขนาดรวม ~', @mb, N' MB)');

    IF @Mode = N'ARCHIVE' AND @n > 0
    BEGIN
        SET @bare = REPLACE(REPLACE(REPLACE(@obj, N'dbo.', N''), N' ', N'_'), N'.', N'_');
        SET @arch = CASE WHEN @ArchiveDb IS NULL THEN NULL ELSE CONCAT(QUOTENAME(@ArchiveDb), N'.dbo.', QUOTENAME(CONCAT(@bare, N'_archive'))) END;

        IF @arch IS NOT NULL
        BEGIN
            -- รายการคอลัมน์: คอลัมน์ identity ในฝั่ง archive เป็น BIGINT ธรรมดา (ไม่ใช่ identity) เพื่อให้ OUTPUT INTO ใส่ค่า id เดิมได้
            SELECT @cols = STUFF((SELECT N',' + QUOTENAME(c.name) FROM sys.columns c WHERE c.object_id = OBJECT_ID(@obj) ORDER BY c.column_id FOR XML PATH(N'')), 1, 1, N''),
                   @selcols = STUFF((SELECT N',' + CASE WHEN c.is_identity = 1 THEN CONCAT(N'CAST(', QUOTENAME(c.name), N' AS BIGINT) AS ', QUOTENAME(c.name)) ELSE QUOTENAME(c.name) END
                                     FROM sys.columns c WHERE c.object_id = OBJECT_ID(@obj) ORDER BY c.column_id FOR XML PATH(N'')), 1, 1, N'');
            SET @sql = CONCAT(N'IF OBJECT_ID(N''', REPLACE(@arch, N'''', N''''''), N''') IS NULL SELECT ', @selcols, N' INTO ', @arch, N' FROM ', @obj, N' WHERE 1 = 0;');
            EXEC sys.sp_executesql @sql;
        END;

        SET @moved = 0;
        WHILE 1 = 1
        BEGIN
            IF @arch IS NOT NULL
            BEGIN
                SET @cols = STUFF((SELECT N',' + QUOTENAME(c.name) FROM sys.columns c WHERE c.object_id = OBJECT_ID(@obj) ORDER BY c.column_id FOR XML PATH(N'')), 1, 1, N'');
                SET @selcols = STUFF((SELECT N',deleted.' + QUOTENAME(c.name) FROM sys.columns c WHERE c.object_id = OBJECT_ID(@obj) ORDER BY c.column_id FOR XML PATH(N'')), 1, 1, N'');
                SET @sql = CONCAT(N'DELETE TOP (@b) x OUTPUT ', @selcols, N' INTO ', @arch, N' (', @cols, N') FROM ', @obj, N' x WHERE ', @guard);
            END
            ELSE
                SET @sql = CONCAT(N'DELETE TOP (@b) x FROM ', @obj, N' x WHERE ', @guard);

            EXEC sys.sp_executesql @sql, N'@cutoff DATETIME, @b INT', @cutoff = @Cutoff, @b = @BatchSize;
            SET @batch = @@ROWCOUNT;
            SET @moved += @batch;
            IF @batch = 0 BREAK;
            PRINT CONCAT(@obj, N': ', CASE WHEN @arch IS NULL THEN N'ลบแล้ว ' ELSE N'ย้ายไป archive แล้ว ' END, @moved, N' / ', @n);
        END;
    END;
    FETCH NEXT FROM c INTO @obj, @col;
END;
CLOSE c;
DEALLOCATE c;
PRINT N'เสร็จสิ้น';
