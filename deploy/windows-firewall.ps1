<#
  windows-firewall.ps1 — กฎ Windows Defender Firewall ของเครื่อง Auto Weight (ARB R4C-0321 ACR-002 / ACR-004)

  รันด้วย PowerShell แบบ Administrator บนเครื่อง application server:
    powershell -ExecutionPolicy Bypass -File deploy\windows-firewall.ps1 -UserSubnets "10.246.0.0/16" -ScaleIPs "10.246.145.187","10.246.145.188"
    เพิ่ม -WhatIf เพื่อดูว่าจะสร้างกฎอะไรโดยยังไม่แก้จริง

  ผลที่ได้:
    1) พอร์ต backend (8000) — บล็อกขาเข้าจากทุกเครื่อง (backend ฟังที่ 127.0.0.1 อยู่แล้ว กฎนี้กันพลาดถ้ามีคนเปลี่ยน BACKEND_HOST)
    2) พอร์ตหน้าเว็บ HTTPS (443) และ HTTP→HTTPS redirect (3000) — เปิดเฉพาะ subnet ของผู้ใช้
    3) ขาออกไปเครื่องชั่ง (TCP 1052) และ checkweigher OPC UA (TCP 4880) — อนุญาตเฉพาะ node.exe ไปที่ IP เครื่องที่ลงทะเบียน
       (ต้องคู่กับ ACL บน firewall/สวิตช์ฝั่ง OT ที่ทีม Network ตั้ง: อนุญาตเฉพาะ app server → เครื่องชั่ง)

  กฎของเครื่องนี้เป็น "ชั้นที่สอง" — ชั้นหลักคือ firewall/VLAN ของ OT network ที่ทีม Network/OT เป็นผู้ดูแล
#>
[CmdletBinding(SupportsShouldProcess = $true)]
param(
  [int]$BackendPort = 8000,
  [int]$HttpsPort = 443,
  [int]$HttpRedirectPort = 3000,
  [Parameter(Mandatory = $true)][string[]]$UserSubnets,   # subnet ของเครื่องผู้ใช้/จอบนไลน์ เช่น "10.246.0.0/16"
  [string[]]$ScaleIPs = @(),                              # IP เครื่องชั่ง TCP 1052 + checkweigher OPC UA
  [int[]]$DevicePorts = @(1052, 4880),
  [string]$NodeExe = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
)

$ErrorActionPreference = 'Stop'
$group = 'AutoWeight (ARB R4C-0321)'

function Set-Rule([hashtable]$p) {
  $existing = Get-NetFirewallRule -DisplayName $p.DisplayName -ErrorAction SilentlyContinue
  if ($existing) {
    if ($PSCmdlet.ShouldProcess($p.DisplayName, 'Replace firewall rule')) { $existing | Remove-NetFirewallRule }
  }
  if ($PSCmdlet.ShouldProcess($p.DisplayName, 'Create firewall rule')) {
    New-NetFirewallRule @p -Group $group | Out-Null
    Write-Host "OK  $($p.DisplayName)"
  }
}

# 1) backend: ห้ามเครื่องอื่นเรียกตรง (loopback ไม่ถูกกฎนี้บล็อก — frontend บนเครื่องเดียวกันใช้ได้ตามปกติ)
Set-Rule @{
  DisplayName = "AutoWeight - Block backend API $BackendPort from network"
  Direction = 'Inbound'; Action = 'Block'; Protocol = 'TCP'; LocalPort = $BackendPort
  RemoteAddress = 'Any'; Profile = 'Any'
}

# 2) หน้าเว็บ: เปิดเฉพาะ subnet ผู้ใช้
Set-Rule @{
  DisplayName = "AutoWeight - Allow HTTPS $HttpsPort from user subnets"
  Direction = 'Inbound'; Action = 'Allow'; Protocol = 'TCP'; LocalPort = $HttpsPort
  RemoteAddress = $UserSubnets; Profile = 'Domain,Private'
}
Set-Rule @{
  DisplayName = "AutoWeight - Allow HTTP->HTTPS redirect $HttpRedirectPort from user subnets"
  Direction = 'Inbound'; Action = 'Allow'; Protocol = 'TCP'; LocalPort = $HttpRedirectPort
  RemoteAddress = $UserSubnets; Profile = 'Domain,Private'
}

# 3) ขาออกไปเครื่องชั่ง/checkweigher: อนุญาตเฉพาะ node.exe ไปที่ IP ที่ระบุ
if ($ScaleIPs.Count -gt 0) {
  if (-not $NodeExe) { throw 'หา node.exe ไม่เจอ — ระบุ -NodeExe "C:\Program Files\nodejs\node.exe"' }
  Set-Rule @{
    DisplayName = 'AutoWeight - Allow node.exe to scales / checkweighers'
    Direction = 'Outbound'; Action = 'Allow'; Protocol = 'TCP'; RemotePort = $DevicePorts
    RemoteAddress = $ScaleIPs; Program = $NodeExe; Profile = 'Any'
  }
}

Write-Host ''
Write-Host "กฎทั้งหมดอยู่ในกลุ่ม '$group' — ดู: Get-NetFirewallRule -Group '$group' | Format-Table DisplayName,Direction,Action,Enabled"
Write-Host 'ตรวจจากเครื่องอื่น: Test-NetConnection <app-server> -Port 8000  → ต้อง TcpTestSucceeded = False'
