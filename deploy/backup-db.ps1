<#
  backup-db.ps1 — สำรองฐานข้อมูล AUTO_WEIGHT (NF2.03 / NF9.02 / NF9.03) — รันด้วย Task Scheduler

  ตัวอย่างตั้งเวลา (Administrator):
    schtasks /Create /TN "AutoWeight DB backup" /SC DAILY /ST 02:00 /RU SYSTEM /TR "powershell -NoProfile -ExecutionPolicy Bypass -File C:\AutoWeight\app\deploy\backup-db.ps1 -Server <SQL> -Database AUTO_WEIGHT -Folder D:\Backup\AutoWeight\db -KeepDays 35"

  ทำอะไร:
    - FULL backup (COMPRESSION, CHECKSUM) ทุกครั้งที่รัน  → ไฟล์ <Database>_FULL_<yyyyMMdd_HHmm>.bak
    - ตรวจความถูกต้องด้วย RESTORE VERIFYONLY ... WITH CHECKSUM  (ล้มเหลว = รหัสออก 1 + ลบไฟล์เสีย)
    - ลบไฟล์ .bak ที่เก่ากว่า -KeepDays วัน
  ข้อกำหนด: มี sqlcmd (SQL Server command line utilities) · ใช้ Windows Authentication ของบัญชีที่รัน task (ห้ามใส่รหัสผ่านในสคริปต์)
            บัญชีนั้นต้องมีสิทธิ์ BACKUP DATABASE (db_backupoperator) และเขียนโฟลเดอร์ปลายทางได้
  หมายเหตุ: ไม่ได้ทดสอบกับ SQL Server จริงในการพัฒนา — DBA ทดสอบบนเครื่องทดสอบ + ลอง restore ตามขั้นตอนใน docs/OPERATIONS.md ก่อนใช้จริง
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Server,
  [string]$Database = 'AUTO_WEIGHT',
  [Parameter(Mandatory = $true)][string]$Folder,
  [int]$KeepDays = 35
)
$ErrorActionPreference = 'Stop'
if ($Database -notmatch '^[A-Za-z0-9_.\-]+$') { throw "ชื่อฐานข้อมูลไม่ถูกต้อง: $Database" }   # กันอักขระแปลกเข้า SQL
New-Item -ItemType Directory -Force -Path $Folder | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd_HHmm'
$file  = Join-Path $Folder "${Database}_FULL_$stamp.bak"

$backupSql = "BACKUP DATABASE [$Database] TO DISK = N'$file' WITH COMPRESSION, CHECKSUM, STATS = 10, NAME = N'$Database full $stamp';"
sqlcmd -S $Server -E -b -Q $backupSql
if ($LASTEXITCODE -ne 0) { Write-Error "BACKUP ล้มเหลว"; exit 1 }

$verifySql = "RESTORE VERIFYONLY FROM DISK = N'$file' WITH CHECKSUM;"
sqlcmd -S $Server -E -b -Q $verifySql
if ($LASTEXITCODE -ne 0) { Remove-Item -Force $file -ErrorAction SilentlyContinue; Write-Error "VERIFYONLY ไม่ผ่าน — ลบไฟล์สำรองที่เสียแล้ว"; exit 1 }

Get-ChildItem -Path $Folder -Filter "${Database}_FULL_*.bak" | Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$KeepDays) } | Remove-Item -Force
$size = [math]::Round((Get-Item $file).Length / 1MB, 1)
Write-Output "OK: $file ($size MB) — เก็บย้อนหลัง $KeepDays วัน"
