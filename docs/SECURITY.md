# ความปลอดภัย และค่าตั้ง production — Auto Weight (ARB R4C-0321)

เอกสารนี้คือวิธีตั้งค่าและ deploy ตามที่ตอบข้อกังวลของ ARB (Architecture Concerns ACR-001 ถึง ACR-004)
แผนภาพ Target State (C4): [architecture/c4-target-state.png](architecture/c4-target-state.png) (ต้นฉบับ `.mmd` / `.svg` อยู่ในโฟลเดอร์เดียวกัน)

| ข้อกังวล | สิ่งที่ระบบทำแล้ว (โค้ด) | สิ่งที่ต้องทำบน server / ทีมอื่น |
|---|---|---|
| **ACR-001** Entra ID, role, HTTPS, C4 | `frontend/auth.js` sign-in Entra ID (OIDC + PKCE), `backend/src/auth.js` ตรวจสิทธิ์ตาม role ทุกคำขอ + audit log, `frontend/server.js` HTTPS (TLS 1.2+), HSTS, HTTP→HTTPS | ลงทะเบียนแอปใน Entra ID + กำหนด role (ทีม IAM), ใบรับรอง HTTPS จาก CA องค์กร, ตั้ง `AUTH_MODE=entra` |
| **ACR-002** SQL encryption, เครื่องชั่ง | ค่าเริ่มต้น `DB_ENCRYPT=true` + `DB_TRUST_CERT=false` (TLS 1.2+), รองรับ CA ภายใน / ชื่อในใบรับรอง; OPC UA เปิด SignAndEncrypt ได้ด้วยค่าตั้ง | DBA ติดตั้งใบรับรองบน SQL Server ทั้ง 2 ตัว; ทีม Network/OT ตั้ง ACL; ยื่นขอ exception สำหรับ TCP 1052 |
| **ACR-003** รหัสผ่านใน GitHub | เอา `.env`, รหัสใน `main.py`/`README`/`init.sql`/`migrate_v4`/หน้าเว็บ และ log ออกจาก repo; `.gitignore` กันซ้ำ; อ่านค่าลับจากไฟล์นอก repo (`AW_ENV_FILE`) | **เปลี่ยนรหัส SQL login ทั้ง 2 ตัว**, ตั้ง repo เป็น private, ขอ GitHub Support ล้าง commit เดิม (ล้างประวัติ git แล้ว 2026-12-04) |
| **ACR-004** พอร์ต 8000 | backend ฟังที่ `127.0.0.1` เท่านั้น, ไม่มี CORS, ทุกคำขอต้องมีลายเซ็น HMAC จาก frontend | รัน `deploy/windows-firewall.ps1` |

---

## 1. Microsoft Entra ID และสิทธิ์ (ACR-001)

### 1.1 ลงทะเบียนแอป (ทีม IAM / ผู้ดูแล Entra ID)

1. **App registrations → New registration** — ชื่อ `AutoWeight`, *Accounts in this organizational directory only* (single tenant)
2. **Authentication → Add a platform → Web** — Redirect URIs (ต้องเป็น `https`):
   - `<PUBLIC_BASE_URL>/auth/callback`
   - `<PUBLIC_BASE_URL>/auth/signed-out` (หน้าหลัง sign-out)
3. **Certificates & secrets → New client secret** — เก็บค่าใน secret store ที่บริษัทอนุมัติ → `ENTRA_CLIENT_SECRET` (ตั้งวันหมดอายุ แล้วลงปฏิทินเปลี่ยนก่อนหมด)
4. **App roles → Create app role** (Allowed member types: Users/Groups) 4 ตัว — *Value* ต้องตรงตามนี้ (หรือแมปใหม่ด้วย `AUTH_ROLE_MAP`):

   | Value | ระดับ | ทำอะไรได้ |
   |---|---|---|
   | `AutoWeight.Viewer` | viewer | ดูทุกหน้า (Monitor, Dashboard, 3D, สรุปผล, ประวัติ, PDF) |
   | `AutoWeight.Operator` | operator | + เริ่ม/หยุดเอกสาร, แก้เวลา/ผู้ตรวจ/หมายเหตุของเอกสารที่ **ยังเปิดอยู่**, เปิด/ปิดการอ่านค่าเครื่อง |
   | `AutoWeight.Supervisor` | supervisor | + แก้เอกสารที่ **ปิดแล้ว** (หน้าประวัติ), ปรับค่าควบคุมรายสินค้า |
   | `AutoWeight.Admin` | admin | + เพิ่ม/แก้/ลบเครื่องชั่ง, หน้าตั้งค่า, ซิงก์ข้อมูลสินค้า |

   ระดับสูงทำได้ทุกอย่างของระดับต่ำกว่า · คำสั่งแก้ข้อมูลที่ไม่อยู่ในตาราง = admin เท่านั้น (deny by default) · ตารางอยู่ที่ `RULES` ใน `backend/src/auth.js`
   ⚠ ตารางนี้ต้องให้เจ้าของระบบ (business owner) ยืนยันก่อน go-live
5. **Enterprise applications → AutoWeight → Properties → Assignment required = Yes** แล้ว **Users and groups** ใส่กลุ่ม AD ตาม role
   (ผู้ใช้ที่ sign-in ได้แต่ไม่มี role จะเห็น "บัญชีนี้ยังไม่ได้รับสิทธิ์ใช้งานระบบ")
6. MFA / Conditional Access ตามนโยบายบริษัท (บังคับที่ Entra ID ไม่ต้องแก้โค้ด)

> **ยังไม่มี Entra ID?** ใช้ `AUTH_MODE=local` (บัญชี QC/QC ฯลฯ ในระบบเอง) ไปก่อนได้ — ดู [`docs/LOCAL-AUTH.md`](LOCAL-AUTH.md) โครงสิทธิ์เดียวกัน เปลี่ยนมา `entra` ภายหลังได้

### 1.2 ค่าตั้ง (ในไฟล์ลับ ดูหัวข้อ 5)

```
AUTH_MODE=entra
PUBLIC_BASE_URL=https://<ชื่อ DNS ที่ผู้ใช้เปิด>
ENTRA_TENANT_ID=<tenant GUID>
ENTRA_CLIENT_ID=<Application (client) ID>
ENTRA_CLIENT_SECRET=<client secret>
SESSION_SECRET=<สุ่ม ≥ 32 ตัวอักษร>
INTERNAL_AUTH_SECRET=<สุ่ม ≥ 32 ตัวอักษร>
SESSION_TTL_HOURS=12
```

สร้างค่าสุ่ม: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"` (สร้างแยกกันทีละค่า)

- frontend ไม่ยอม start ถ้าค่าที่จำเป็นไม่ครบ หรือ `PUBLIC_BASE_URL` ไม่ใช่ https
- ถ้าเปิดผ่าน DocHUB (`https://dochub…/x/autoweight/`) ให้ใช้ URL นั้นเป็น `PUBLIC_BASE_URL` (ระบบใช้ path ย่อยนี้กับ cookie และ redirect)
- `AUTH_MODE=off` = ไม่มี sign-in (ใช้ทดสอบ/ช่วงเปลี่ยนผ่านเท่านั้น — log เตือนทุกครั้งที่ start); ระหว่างนี้การแก้เอกสารที่ปิดแล้วใช้รหัส `HISTORY_EDIT_PASSWORD` ที่ตรวจที่ server

### 1.3 HTTPS (TLS 1.2 ขึ้นไป)

ขอใบรับรองจาก CA ภายในองค์กร (ชื่อตรงกับ DNS ที่ผู้ใช้เปิด) แล้วตั้ง:

```
HTTPS_PFX_PATH=C:\AutoWeight\secrets\autoweight.pfx
HTTPS_PFX_PASSPHRASE=<รหัส PFX>
HTTPS_PORT=443
TLS_MIN_VERSION=TLSv1.2
HTTP_REDIRECT_TO_HTTPS=true      # พอร์ต 3000 เดิม → 301 ไป https (ลิงก์เก่าบนจอไลน์ยังใช้ได้)
```

(หรือ `HTTPS_CERT_PATH` + `HTTPS_KEY_PATH` แบบ PEM) — ทางเลือก: ให้ IIS/nginx ทำ HTTPS แล้วตั้ง `TRUST_PROXY=true`, `FRONTEND_HOST=127.0.0.1`

---

## 2. SQL Server เข้ารหัส + ตรวจใบรับรอง (ACR-002)

ค่าเริ่มต้นในโค้ดคือ `DB_ENCRYPT=true` และ `DB_TRUST_CERT=false` — ถ้า SQL Server ยังไม่มีใบรับรองที่เครื่องนี้เชื่อถือ **จะเชื่อมต่อไม่ได้**
(ไฟล์ `.env` เดิมบน server ตั้ง `DB_ENCRYPT=false` ไว้ ระบบจึงทำงานได้เหมือนเดิมจนกว่าจะเปลี่ยน — แต่จะมี WARN ใน log)

**DBA (ทำทั้ง AUTO_WEIGHT และ WGTCHR, นอกกะผลิต — ต้อง restart SQL service):**
1. ขอใบรับรอง Server Authentication จาก CA องค์กร ชื่อ (CN/SAN) = FQDN ของ SQL Server แล้ว import ลง *Local Computer → Personal*
2. ให้ service account ของ SQL Server อ่าน private key ได้
3. SQL Server Configuration Manager → Network Configuration → Protocols → **Certificate**: เลือกใบรับรอง, **Flags → Force Encryption = Yes** → restart service

**บน application server:**
```
DB_SERVER=<FQDN ตามใบรับรอง>        # หรือคง IP แล้วตั้ง DB_TLS_SERVER_NAME=<FQDN>
DB_ENCRYPT=true
DB_TRUST_CERT=false
DB_CA_CERT=C:\AutoWeight\secrets\corp-root-ca.pem   # Node.js ไม่ได้อ่าน Windows certificate store — ต้องชี้ไฟล์ root CA (PEM)
(ตัว _WC ตั้งแบบเดียวกัน)
```
ตรวจผล (DBA): `SELECT client_net_address, encrypt_option FROM sys.dm_exec_connections WHERE client_net_address = '<IP app server>'` → `TRUE`

## 3. เครื่องชั่ง TCP 1052 / Checkweigher OPC UA 4880 (ACR-002)

เครื่องชั่งส่งข้อความ ASCII ผ่าน TCP ไม่มีตัวเลือก TLS (ให้ผู้ขายยืนยันเป็นลายลักษณ์อักษร) → ใช้ **compensating controls** และยื่นขอ security exception:

| Control | รายละเอียด | ผู้รับผิดชอบ |
|---|---|---|
| แยกเครือข่าย | เครื่องชั่ง/checkweigher อยู่ใน VLAN ของ OT เท่านั้น ไม่ต่อกับเครือข่ายผู้ใช้/อินเทอร์เน็ต | Network/OT |
| Allow-list | firewall/ACL ฝั่ง OT: อนุญาตเฉพาะ IP ของ app server → IP เครื่อง พอร์ต 1052 / 4880 ทางเดียว | Network/OT |
| Host firewall | `deploy/windows-firewall.ps1 -ScaleIPs ...` (กฎขาออกมีผลจริงเมื่อนโยบายขาออกของเครื่องเป็น Block) | ผู้ดูแล server |
| อ่านอย่างเดียว | ระบบไม่ส่งคำสั่งใดไปที่เครื่อง, ตรวจรูปแบบข้อความด้วย regex เข้ม, เตือนเมื่อการเชื่อมต่อหลุด | ระบบ (มีแล้ว) |
| ชนิดข้อมูล | ค่าน้ำหนักการผลิต ไม่ใช่ข้อมูลส่วนบุคคล/ความลับ | — |
| ทบทวน | exception มีวันหมดอายุ ทบทวนทุกปีหรือเมื่อเปลี่ยนเครื่อง | เจ้าของระบบ |

Checkweigher Yamato: ถ้าเครื่องเปิดโหมด secure ได้ (OPTIONS ข้อ 81) ตั้ง `CW_SECURITY_MODE=SignAndEncrypt` และ `CW_SECURITY_POLICY=Basic256Sha256`
(node-opcua สร้างใบรับรองฝั่ง client เองในครั้งแรก — ต้อง trust ใบรับรองนั้นบนเครื่อง) **ทดสอบกับเครื่องจริงทีละเครื่องก่อน**

## 4. จำกัดการเข้าถึง backend พอร์ต 8000 (ACR-004)

- `BACKEND_HOST=127.0.0.1` (ค่าเริ่มต้น) — เครื่องอื่นเชื่อมต่อพอร์ต 8000 ไม่ได้
- `INTERNAL_AUTH_SECRET` (ตั้งค่าเดียวกันทั้ง frontend และ backend) — backend รับเฉพาะคำขอที่ frontend เซ็น (HMAC-SHA256, อายุ 60 วินาที, ผูกกับ method + path) ไม่มีลายเซ็น = 401
- ไม่มี CORS แล้ว; header `x-aw-*` ที่ browser ส่งมาจะไม่ถูกส่งต่อ
- สคริปต์ `backend/scripts/register-checkweighers.js` เซ็นคำขอเองจาก `INTERNAL_AUTH_SECRET` ในไฟล์ค่าตั้ง
- Windows Firewall (PowerShell แบบ Administrator):
  ```
  powershell -ExecutionPolicy Bypass -File deploy\windows-firewall.ps1 -UserSubnets "<subnet ผู้ใช้>" -ScaleIPs "<IP เครื่องชั่ง>","<IP checkweigher>" -WhatIf
  ```
  (ดูผลก่อนด้วย `-WhatIf` แล้วรันจริงโดยตัด `-WhatIf` ออก)
- ตรวจจากเครื่องอื่น: `Test-NetConnection <app-server> -Port 8000` → `TcpTestSucceeded : False`

## 5. ค่าลับ (ACR-003)

- **ห้าม commit** `.env`, `*.pfx`, `*.key`, `*.pem`, log — อยู่ใน `.gitignore` แล้ว · แม่แบบคือ `.env.example` (มีแต่ placeholder)
- ต้นฉบับของค่าลับเก็บใน secret store ที่บริษัทอนุมัติ (เช่น Azure Key Vault) แล้ววางบน server เป็นไฟล์ที่จำกัดสิทธิ์:
  ```
  mkdir C:\AutoWeight\secrets
  icacls C:\AutoWeight\secrets /inheritance:r /grant:r "Administrators:(OI)(CI)F" "<บัญชีที่รัน pm2>:(OI)(CI)R"
  ```
  - แบบง่าย: ใช้ `.env` ที่ root ของโปรเจกต์ต่อ (git ไม่ track แล้ว) และจำกัดสิทธิ์ไฟล์ด้วย `icacls` แบบเดียวกัน
  - แบบแยกนอก repo: ตั้ง `AW_ENV_FILE=C:\AutoWeight\secrets\autoweight.env` ใน cmd แล้ว `pm2 reload ecosystem.config.js --update-env` และ `pm2 save`
- **เปลี่ยนรหัสที่หลุด (ทำทันที — ถือว่ารั่วแล้ว เพราะ repo เป็น public):**
  1. DBA เปลี่ยนรหัส SQL login ของ AUTO_WEIGHT และ WGTCHR (`ALTER LOGIN [...] WITH PASSWORD = N'...'`) — login WGTCHR อาจใช้ร่วมกับระบบอื่น ต้องแจ้งเจ้าของระบบนั้นก่อน
  2. ใส่รหัสใหม่ใน secret store และไฟล์ลับบน server เท่านั้น แล้ว `pm2 reload`
  3. (ไม่บังคับ) DBA ลบแถว `security.historyEditPassword` ในตาราง `dbo.Settings` (ไม่ได้ใช้แล้ว และระบบไม่ส่งค่ากลุ่ม `security.*` ออกไปที่หน้าเว็บแล้ว)
- **ล้างออกจากประวัติ git — ทำแล้ว 2026-12-04** (ทุก branch: `main`, `claude/sleepy-gauss-wx6bak`, `claude/determined-noether-4aicqh`):
  - `git filter-repo --invert-paths --path .env --replace-text <ไฟล์รหัสเดิม> --replace-message <ไฟล์เดียวกัน>` บน mirror clone แล้ว force push
    (ไฟล์รหัสเดิมเก็บนอก repo ไม่ commit · รหัสผ่าน 4 ค่าที่เคยอยู่ใน `.env`, `main.py`, `README.md`, `init.sql`, `migrate_v4`, `history.html`, `config.html` ถูกแทนด้วย `***REMOVED***`)
  - ตรวจแล้ว: ทุก object ใน repo ใหม่ไม่มีรหัสเดิมเหลือ (0 ครั้ง), ไม่มี `.env` ในทุก commit, จำนวน commit เท่าเดิม (28), เนื้อหาไฟล์ของ `main` เหมือนเดิมทุกไฟล์ (tree hash เดิม) — เปลี่ยนแค่เลข commit
  - branch `claude/determined-noether-4aicqh` (ยังไม่ merge) ตอนนี้ `init.sql` / `migrate_v4` มีค่า `***REMOVED***` แทนรหัส — ห้ามรันสคริปต์ของ branch นั้นตามที่เป็นอยู่
  - log ใน `logs/` ของ commit เก่าไม่มีรหัสผ่าน จึงคงไว้ (เลิก track แล้วตั้งแต่ commit ARB)
- **ที่ยังต้องทำ (ผู้ดูแล repo):**
  1. ตั้ง repo เป็น private: GitHub → Settings → General → Danger Zone → Change repository visibility → Make private (หรือย้ายเข้า GitHub organization ของบริษัท)
     — ก่อนทำข้อนี้ commit เก่ายังเปิดดูได้ด้วยเลข commit (GitHub เก็บ cache ไว้)
  2. ขอ GitHub Support ล้าง cached views / commit เดิมที่ไม่มี branch อ้างถึงแล้ว: https://support.github.com/contact → แจ้ง repo `TUAPUAN-CODE/AutoWeightCheckHUB` ว่าเขียนประวัติใหม่เพื่อลบข้อมูลลับแล้ว
  3. ทุกเครื่องที่ clone ไว้ (รวม server) **ห้าม `git pull` / ห้าม push จาก clone เก่า** (จะเอาประวัติเก่าที่มีรหัสกลับขึ้นไป) — ใช้ขั้นตอนหัวข้อ 6 หรือ clone ใหม่
  4. เปิด secret scanning + push protection ของ GitHub (Settings → Code security) หรือ gitleaks ใน pre-commit กันซ้ำ

---

## 6. ขั้นตอน deploy บน server (Windows + pm2) — ทำช่วงเปลี่ยนกะ

> **ประวัติ git ถูกเขียนใหม่แล้ว (2026-12-04) — ห้ามใช้ `git pull`** เพราะประวัติใน server กับ GitHub แยกกันแล้ว
> (git จะหยุดด้วย `Need to specify how to reconcile divergent branches` หรือถ้าตั้ง `pull.rebase=false` ไว้จะ merge ประวัติเก่าที่มีรหัสกลับเข้ามา)
> ใช้ `git fetch` + `git reset --hard origin/main` แทน และต้องย้าย `.env` / `logs` ออกก่อน เพราะ commit เก่าใน server ยัง track ไฟล์ทั้งสองอยู่ ถ้าไม่ย้าย reset จะลบทิ้ง
> ต้องหยุด pm2 ชั่วคราว ~1–2 นาที (Windows ล็อกไฟล์ log ที่เปิดอยู่) · ไม่ต้อง `npm install` (ไม่มี library ใหม่) · ไม่ต้องแก้ฐานข้อมูล
> ถ้าตั้ง repo เป็น private แล้ว `git fetch` จะถามบัญชี GitHub (Git Credential Manager เปิดหน้าต่าง sign-in) — ใช้บัญชีที่มีสิทธิ์อ่าน repo หรือ fine-grained token แบบอ่านอย่างเดียว

```
cd <โฟลเดอร์โปรเจกต์>
mkdir C:\AutoWeight\secrets
pm2 stop auto-weight-backend auto-weight-frontend
move .env C:\AutoWeight\secrets\autoweight.env
move logs C:\AutoWeight\logs-old
git status
```
(`git status` ต้องแสดงแค่ `deleted: .env` และ `deleted: logs/...` — ถ้ามีไฟล์อื่น `modified` แปลว่ามีคนแก้โค้ดบน server: สำรองไฟล์นั้นก่อน เพราะขั้นต่อไปจะทับ)
```
git remote set-url origin https://github.com/TUAPUAN-CODE/AutoWeightCheckHUB.git
git fetch origin
git reset --hard origin/main
copy C:\AutoWeight\secrets\autoweight.env .env
move C:\AutoWeight\logs-old logs
git status
```
(`git status` ต้องขึ้น `nothing to commit, working tree clean` — `.env` และ `logs` ถูก ignore แล้ว · ทดสอบขั้นตอนนี้กับ clone จำลองที่อยู่บนประวัติเก่าแล้ว `.env` และ log ในเครื่องอยู่ครบ)

แก้ `.env` (ระยะที่ 1 — ยังไม่ต้องมี Entra ID/ใบรับรอง):
```
INTERNAL_AUTH_SECRET=<สุ่ม ≥ 32 ตัวอักษร>
HISTORY_EDIT_PASSWORD=<รหัสใหม่สำหรับแก้เอกสารเก่าในหน้าประวัติ — แจ้ง Supervisor>
AUTH_MODE=off
```
```
pm2 start ecosystem.config.js
pm2 logs --lines 50
pm2 save
```
แล้วรัน firewall (หัวข้อ 4) · ตรวจว่าหน้าเว็บใช้งานได้และ log ไม่มี ERROR ใหม่

- **ระยะที่ 2** (DBA ติดตั้งใบรับรอง SQL แล้ว): `DB_ENCRYPT=true`, `DB_TRUST_CERT=false`, `DB_CA_CERT=...` (+ `_WC`) → `pm2 reload ecosystem.config.js`
- **ระยะที่ 3** (ได้ app registration + ใบรับรอง HTTPS แล้ว): ตั้งค่าหัวข้อ 1.2 และ 1.3 → `pm2 reload ecosystem.config.js` → ทดสอบ sign-in กับผู้ใช้แต่ละ role
- ย้อนกลับ: `git checkout 93b3890` (commit ก่อนการแก้ ARB ในประวัติใหม่ — เดิมคือ `7a64a76`) + คืน `.env` เดิม + `pm2 reload`

## 7. ตรวจหลัง deploy

- [ ] เครื่องอื่น: `Test-NetConnection <server> -Port 8000` → False
- [ ] `http://<server>:3000` → redirect ไป `https://…` (ระยะที่ 3)
- [ ] เปิดหน้าเว็บ → ไปหน้า sign-in ของ Microsoft → กลับมาหน้าเดิม มุมขวาบนมีชื่อผู้ใช้ + ปุ่มออกจากระบบ
- [ ] ผู้ใช้ Viewer กด "เริ่ม" ไม่ได้ (ไม่มีสิทธิ์), Operator เริ่ม/หยุดได้, Supervisor แก้เอกสารเก่าได้
- [ ] log backend มีบรรทัด `audit: <UPN> POST /api/... -> 200`
- [ ] `openssl s_client -connect <server>:443 -tls1_1` → handshake ไม่ผ่าน
- [ ] SQL: `encrypt_option = TRUE` (หัวข้อ 2) และ log ไม่มี WARN เรื่อง DB_ENCRYPT
- [ ] `git ls-files | findstr /i ".env logs"` → มีแค่ `.env.example`
