# Security Architecture — Auto Weight (AutoWeightCheckHUB)

เอกสารนี้อธิบายว่า **ระบบใช้อะไร ทำงานยังไง และป้องกันอะไรไว้แล้วบ้าง** ตั้งแต่หน้าเว็บ, API, ฐานข้อมูล ไปจนถึงเครื่องชั่ง
อัปเดตล่าสุด: ธันวาคม 2026 (เพิ่มระบบ Login / สิทธิ์ / Audit log)

---

## 1. สรุปสั้น (อ่านส่วนนี้ก่อน)

| คำถาม | คำตอบ |
|---|---|
| ต้อง login ไหม | **ต้อง** ทุกหน้าและทุก API (ยกเว้นหน้า login และ `/api/health`) |
| บัญชีเริ่มต้น | `QC` / `QC` (สิทธิ์ qc) ตามที่ขอ — **ควรเปลี่ยนรหัสทันที** ที่เมนูผู้ใช้ → เปลี่ยนรหัสผ่าน |
| รหัสผ่านเก็บยังไง | hash ด้วย **scrypt** + salt สุ่มรายบัญชี (ถอดกลับเป็นรหัสจริงไม่ได้) |
| ใส่รหัสผิดหลายครั้ง | ผิด 5 ครั้ง ล็อกบัญชี 15 นาที + จำกัด 20 ครั้ง / 5 นาที / IP |
| ดึงข้อมูลได้ไหมถ้าไม่ login | **ไม่ได้** — ทุก API ตอบ 401 |
| ลบข้อมูลได้ไหม | ค่าน้ำหนัก/เอกสาร **ไม่มี API ลบ** · ลบเครื่องชั่ง = admin เท่านั้น + ใส่รหัสผ่านยืนยันซ้ำ + บันทึก log · ถ้ามีประวัติ ระบบ "ปิดใช้งาน" แทนลบจริง |
| SQL Injection | ทุก query ใช้ parameter (`@name`) · ชื่อตาราง/คอลัมน์มาจาก whitelist เท่านั้น |
| เว็บอื่นแอบสั่งงานแทนได้ไหม (CSRF) | ไม่ได้ — cookie `SameSite=Strict` + ตรวจ `Origin` ทุกคำขอที่แก้ไขข้อมูล |
| ใครทำอะไรเมื่อไหร่ | บันทึกใน **Audit log** (หน้า "ผู้ใช้ & บันทึกการใช้งาน", admin เท่านั้น) |
| library เพิ่มไหม | **ไม่เพิ่ม** — ใช้ `crypto` ของ Node.js เอง (ลดความเสี่ยง supply chain) |

> ⚠️ **เรื่องด่วนที่ต้องทำเอง** — ดูข้อ 11 (รหัสผ่านฐานข้อมูลหลุดอยู่ใน GitHub สาธารณะ)

---

## 2. ภาพรวมระบบ (Architecture)

```
 ผู้ใช้ (PC / มือถือ / แท็บเล็ต บนไลน์ผลิต)
        │  HTTP(S)  cookie aw_sid (HttpOnly · SameSite=Strict)
        ▼
 ┌──────────────────────────┐   (ทางเลือก) DocHUB Workspace /x/autoweight/
 │ DocHUB proxy             │── ส่ง cookie ของแอปนี้ต่อ · ไม่ส่ง token ของ DocHUB · แก้ path ของ cookie ให้
 └──────────────────────────┘
        ▼
 ┌──────────────────────────────────────────────┐  frontend/server.js  (พอร์ต 3000)
 │ Express 5 — หน้าเว็บ static + proxy /api      │  • Security headers (CSP, nosniff, Permissions-Policy …)
 │                                              │  • ด่านหน้าเว็บ: ไม่ login → ส่งไป login.html
 │                                              │  • ส่งต่อ cookie / Origin / IP จริง ไป backend
 └──────────────────────────────────────────────┘
        ▼  http://127.0.0.1:8000 (ในเครื่องเดียวกัน)
 ┌──────────────────────────────────────────────┐  backend/server.js  (พอร์ต 8000)
 │ Express 5 — REST API                          │  ① rate limit ② CSRF (Origin) ③ authenticate (session)
 │   src/security/auth.js  ← ตัวตรวจสิทธิ์กลาง    │  ④ authorize (role ตาราง RULES) ⑤ route ⑥ audit log
 │   src/routes.js, cw-routes.js                 │  error 5xx → ส่งรหัสอ้างอิง ไม่ส่งรายละเอียดภายใน
 └──────────────────────────────────────────────┘
     │ mssql (parameterized)        │ TCP (อ่านอย่างเดียว)       │ OPC UA (อ่านอย่างเดียว)
     ▼                              ▼                            ▼
 SQL Server AUTO_WEIGHT        เครื่องชั่ง (GW+ …)          Checkweigher Yamato
  • Auto / Spout n / CwPieces
  • Sessions / Scales / Settings
  • AppUsers / AppSessions / AuditLog  ← ใหม่
 SQL Server WGTCHR (อ่านอย่างเดียว: รหัสสินค้า / spec)
```

---

## 3. Framework และเครื่องมือที่ใช้

| ส่วน | เทคโนโลยี | เวอร์ชัน | หมายเหตุด้านความปลอดภัย |
|---|---|---|---|
| Runtime | Node.js | ≥ 18 (ทดสอบบน 22 LTS) | มี `crypto.scrypt`, `timingSafeEqual`, `fetch` ในตัว |
| Web framework | Express | 5.2.1 | เวอร์ชันล่าสุด (5.x) — จัดการ async error ได้เอง · ปิด `x-powered-by` |
| DB driver | mssql (tedious) | 12.7 | ทุก query ผ่าน `.input()` = parameterized |
| OPC UA | node-opcua-client | 2.182 | ใช้อ่านค่า checkweigher อย่างเดียว |
| Config | dotenv | 17.4 | ความลับอยู่ใน `.env` เท่านั้น |
| CORS | cors | 2.8 | **เดิมเปิด `*`** → ตอนนี้อนุญาตเฉพาะ `TRUSTED_ORIGINS` |
| หน้าเว็บ | HTML + JavaScript (ไม่มี framework) | — | ไม่โหลดจาก CDN ทุกไฟล์อยู่ในเครื่อง (three.js อยู่ใน `assets/vendor`) |
| ฟอนต์ | IBM Plex Sans Thai ฯลฯ (self-hosted) | — | ไม่เรียก Google Fonts |
| Process manager | PM2 (fork mode) | — | backend ต้องมีตัวเดียว (TCP ไปเครื่องชั่ง) |
| ตรวจช่องโหว่ library | `npm audit` | — | อัปเดตแล้ว: **0 vulnerabilities** ทั้ง backend และ frontend (ธ.ค. 2026) |

ไม่เพิ่ม library ใหม่ในงานนี้: hash รหัสผ่าน / token / rate limit / security headers เขียนด้วยของที่มีใน Node.js เอง

---

## 4. ชั้นการป้องกัน (Defense in depth)

| ชั้น | ทำอะไร | ไฟล์ |
|---|---|---|
| หน้าเว็บ | ไม่ login เปิดหน้าไหนก็ถูกส่งไป `login.html` | `frontend/server.js` (page gate) |
| Security headers | CSP (`default-src 'self'`, ห้าม object/plugin, ห้ามส่งฟอร์มไปเว็บอื่น), `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy` (ปิดกล้อง/ไมค์/ตำแหน่ง), `frame-ancestors` (ใครฝังหน้าได้), HSTS เมื่อเป็น https | `frontend/server.js`, `backend/server.js` |
| Rate limit | API 1,200 ครั้ง/นาที/IP · Login 20 ครั้ง/5 นาที/IP → 429 | `security/auth.js` |
| CSRF | คำขอ POST/PUT/DELETE ต้องมาจาก origin เดียวกัน (หรือใน `TRUSTED_ORIGINS`) + cookie `SameSite=Strict` | `security/auth.js` (`originOk`) |
| Authentication | session cookie (token สุ่ม 256 bit) ตรวจกับตาราง `AppSessions` | `security/auth.js` |
| Authorization | role `viewer` < `qc` < `admin` ตามตาราง `RULES` | `security/auth.js` |
| ยืนยันซ้ำก่อนลบ | ใส่รหัสผ่านตัวเองอีกครั้ง (header `X-Confirm-Password`) | `requirePasswordConfirm()` |
| Input validation | id ต้องเป็นตัวเลข, จำกัดจำนวนแถว (`MAX_LIMIT`), JSON ≤ 256 KB, unit/sort จาก whitelist | `routes.js`, `server.js` |
| SQL | parameterized ทุกตัว, ชื่อตารางผ่าน `ALLOWED_TABLES` | `db.js` |
| Error | 5xx ไม่ส่งข้อความ SQL / ชื่อเครื่อง DB → ส่ง "รหัสอ้างอิง" แล้วเก็บรายละเอียดใน log | `backend/server.js` |
| Audit | ทุก login / login ผิด / ล็อก / ถูกปฏิเสธ / แก้ไข / ลบ / จัดการผู้ใช้ | `AuditLog` |
| ฐานข้อมูล | Foreign key กันลบเครื่องที่มีประวัติ · ไม่มี API ลบค่าน้ำหนัก | SQL Server |

---

## 5. Login และ Session ทำงานยังไง

```
login.html ──POST /api/auth/login {username,password}──► backend
   1. rate limit ต่อ IP (20 / 5 นาที)
   2. ไม่มีชื่อนี้ → เทียบกับ hash จำลอง (ใช้เวลาเท่ากัน — เดาไม่ได้ว่าชื่อไหนมีอยู่จริง)
   3. บัญชีถูกล็อก? → 423
   4. เทียบรหัสด้วย scrypt + timingSafeEqual
      ผิด → failed_count+1 (ครบ 5 = ล็อก 15 นาที) → ข้อความเดียวกันทุกกรณี "ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง"
   5. ถูก → ลบ session เดิม (กัน session fixation) → สุ่ม token 32 byte
          เก็บ SHA-256(token) ใน AppSessions (ถ้า DB หลุด เอาไปใช้ login แทนไม่ได้)
          Set-Cookie: aw_sid=<token>; HttpOnly; SameSite=Strict; Path=/; Max-Age=86400 [; Secure]
```

| ค่า | ค่าเริ่มต้น | ตั้งที่ |
|---|---|---|
| ไม่ใช้งานนานเกิน | 12 ชม. (1 กะ) → ต้อง login ใหม่ | `AUTH_IDLE_MIN` |
| อายุสูงสุดของ session | 24 ชม. | `AUTH_ABSOLUTE_HOURS` |
| ใส่ผิดก่อนล็อก | 5 ครั้ง | `AUTH_MAX_FAILED` |
| เวลาล็อก | 15 นาที | `AUTH_LOCK_MIN` |

- **HttpOnly** = JavaScript ในหน้าเว็บอ่าน cookie ไม่ได้ (ถ้ามี XSS ก็ขโมย session ไม่ได้)
- **SameSite=Strict** = เว็บอื่นส่งคำขอพร้อม cookie นี้ไม่ได้
- **Secure** = ใส่ให้อัตโนมัติเมื่อเปิดผ่าน https (`COOKIE_SECURE=auto`)
- เปลี่ยนรหัสผ่าน / admin เปลี่ยนสิทธิ์ / ปิดบัญชี → session อื่นของบัญชีนั้นถูกยกเลิกทันที
- ออกจากระบบ → ลบ session ใน DB + ล้าง cookie

**กติการหัสผ่านใหม่**: ≥ 8 ตัว, ไม่มีชื่อผู้ใช้อยู่ในรหัส, มีอย่างน้อย 3 ใน 4 แบบ (เล็ก/ใหญ่/ตัวเลข/สัญลักษณ์), ห้ามซ้ำรหัสเดิม
บัญชีที่ admin สร้างหรือรีเซ็ตรหัสให้ → ผู้ใช้ต้องเปลี่ยนรหัสเองตอน login ครั้งแรก (ระหว่างนั้นใช้ได้แค่หน้าเปลี่ยนรหัส)

---

## 6. สิทธิ์ (Role) — ใครทำอะไรได้

| การใช้งาน | viewer | qc | admin |
|---|:-:|:-:|:-:|
| ดูทุกหน้า / กราฟ / ประวัติ / Export PDF | ✅ | ✅ | ✅ |
| เริ่ม/หยุดเอกสาร, แก้ผู้ตรวจ/หมายเหตุของเอกสารที่กำลังเดิน | — | ✅ | ✅ |
| แก้เวลาเอกสารที่ปิดแล้ว (หน้าประวัติ) | — | ✅ + รหัส `Itc#ปี` | ✅ |
| ปรับค่า spec รายสินค้า / ตั้งค่าเกณฑ์แจ้งเตือน / ซิงก์ WGTCHR | — | ✅ | ✅ |
| เปิด/ปิดการอ่านค่าเครื่อง (`/api/start`, `/api/stop`) | — | ✅ | ✅ |
| เพิ่ม / แก้ / เปิดใช้งาน เครื่องชั่ง | — | — | ✅ |
| **ลบ** เครื่องชั่ง | — | — | ✅ + ยืนยันรหัสผ่าน |
| จัดการผู้ใช้ / ดู Audit log | — | — | ✅ |
| เปลี่ยนรหัสผ่านของตัวเอง | ✅ | ✅ | ✅ |

ปุ่มที่บัญชีไม่มีสิทธิ์จะถูกซ่อนในหน้าเว็บ แต่ **สิทธิ์จริงตรวจที่ server ทุกครั้ง** (เรียก API ตรงก็ถูกปฏิเสธ 403)
กันพลาด: admin ลดสิทธิ์/ปิดบัญชีตัวเองไม่ได้ และต้องเหลือ admin อย่างน้อย 1 บัญชี

---

## 7. API ทั้งหมด — ทำงานยังไง ใครเรียกได้

ทุก path ใช้ได้ทั้ง `/api/...` และแบบเดิมไม่มี `/api` (เข้ากันได้กับระบบ Python เดิม) — **ผ่านตัวตรวจสิทธิ์เหมือนกันทั้งสองแบบ**

| Method | Path | สิทธิ์ขั้นต่ำ | ทำอะไร |
|---|---|---|---|
| POST | `/api/auth/login` | สาธารณะ | เข้าสู่ระบบ (rate limit + lockout) |
| POST | `/api/auth/logout` | สาธารณะ | ออกจากระบบ |
| GET | `/api/auth/me` | viewer | ข้อมูลบัญชีที่ login อยู่ |
| POST | `/api/auth/change-password` | viewer | เปลี่ยนรหัสของตัวเอง (ต้องใส่รหัสเดิม) |
| GET/POST/PUT | `/api/auth/users[/:id]` | admin | รายชื่อ / เพิ่ม / แก้ / รีเซ็ตรหัส / ปลดล็อก |
| GET | `/api/auth/audit?limit=` | admin | บันทึกการใช้งานล่าสุด |
| GET | `/api/health` | สาธารณะ | ตรวจว่า backend ยังทำงาน (ไม่มีข้อมูล) |
| GET | `/api/status` | viewer | สถานะเครื่องชั่งทั้งหมด + DB |
| GET | `/api/scales` | viewer | ทะเบียนเครื่องชั่ง |
| POST / PUT | `/api/scales[/:id]` | admin | เพิ่ม / แก้ / เปิดใช้งานเครื่อง |
| DELETE | `/api/scales/:id` | admin + ยืนยันรหัส | ลบ (มีประวัติ → ปิดใช้งานแทน) |
| GET | `/api/codes/groups`, `/api/codes/products` | viewer | รหัสกลุ่ม/สินค้า (จาก WGTCHR หรือสำเนา) |
| GET | `/api/specs/*` | viewer | ค่าควบคุมสินค้า |
| PUT / DELETE | `/api/specs/product` | qc | ปรับ / ล้างค่าที่ปรับหน้างาน (ไม่ลบข้อมูล WGTCHR) |
| POST | `/api/specs/sync` | qc | ดึงสำเนาจาก WGTCHR |
| POST | `/api/sessions/start`, `/api/sessions/stop` | qc | เริ่ม/หยุดเอกสาร |
| GET | `/api/sessions`, `/api/sessions/:id`, `/:id/weights` | viewer | ประวัติเอกสาร + ค่าน้ำหนัก (สูงสุด 200,000 ค่า/เอกสาร) |
| PUT | `/api/sessions/:id` | qc (+ `X-Edit-Password` ถ้าเอกสารปิดแล้ว) | แก้เวลา/ผู้ตรวจ/หมายเหตุ |
| GET / PUT | `/api/settings` | viewer / qc | อ่าน / บันทึกค่าตั้ง |
| GET | `/api/weights*`, `/api/recent`, `/api/analytics/buckets`, `/api/summary/lines` | viewer | ข้อมูลน้ำหนักสด/ย้อนหลัง/สรุป (จำกัดจำนวนแถวทุกตัว) |
| POST | `/api/start`, `/api/stop` | qc | เปิด/ตัดการเชื่อมต่อ TCP ของเครื่อง |
| GET | `/api/cw/:id/*` | viewer | ข้อมูล checkweigher (live / pieces / summary / events / snapshots) |

รหัสตอบกลับ: `401 AUTH_REQUIRED` (ยังไม่ login) · `403 FORBIDDEN` (สิทธิ์ไม่พอ) · `403 PASSWORD_CHANGE_REQUIRED` · `403 CONFIRM_REQUIRED` · `403 EDIT_PASSWORD` · `423` (บัญชีล็อก) · `429` (ถี่เกิน) · `5xx` + `ref` (รหัสอ้างอิงไปหาใน log)

**ระบบอื่นที่ไม่ใช่คน** (เช่น ดึงข้อมูลไป DocHUB อัตโนมัติ): ตั้ง `AUTH_API_KEYS=ชื่อ:คีย์ยาว≥32ตัว:viewer` แล้วส่ง header `X-API-Key` — ระบบเก็บแค่ SHA-256 ของคีย์ เทียบแบบ timing-safe

---

## 8. การดึงข้อมูลและการลบ — ป้องกันยังไง

**ดึงข้อมูล (อ่าน)**
1. ต้อง login (อย่างน้อย viewer) — ไม่มี token = 401 ไม่มีข้อมูลออกไปเลย
2. จำกัดจำนวนแถวต่อครั้ง (`MAX_LIMIT` 50,000 / เอกสาร 200,000 / แท่งกราฟ 6,000) + rate limit 1,200 ครั้ง/นาที → ดูดข้อมูลทั้งฐานรัว ๆ ไม่ได้
3. ทุกค่าที่ผู้ใช้ส่งมา (id, วันที่, ตัวกรอง) เข้า SQL เป็น parameter — SQL Injection ไม่ได้
4. ชื่อคอลัมน์สำหรับเรียง (`sortBy`) / หน่วยเวลา (`unit`) / ชื่อตาราง มาจากรายการที่กำหนดไว้เท่านั้น
5. ฐาน WGTCHR ใช้อ่านอย่างเดียว ไม่มีคำสั่งเขียนกลับ

**ลบ / แก้ไข**
1. **ไม่มี API ลบค่าน้ำหนัก หรือลบเอกสาร** — ลบข้อมูลการผลิตผ่านหน้าเว็บไม่ได้เลย
2. ลบเครื่องชั่ง: admin เท่านั้น → ใส่รหัสผ่านตัวเองยืนยัน → ถ้ามีประวัติ SQL Server ปฏิเสธด้วย Foreign Key แล้วระบบ "ปิดใช้งาน" แทน (ข้อมูลเก่าครบ)
3. ลบค่า spec ที่ปรับหน้างาน: ลบแค่ส่วนที่ปรับ (กลับไปใช้ค่าจาก WGTCHR) ไม่แตะข้อมูลต้นทาง
4. แก้เวลาเอกสารที่ปิดแล้ว: ต้องมีรหัส `Itc#<ปี ค.ศ.>` — **เดิมตรวจแค่ในหน้าเว็บ (เรียก API ตรงก็ข้ามได้) ตอนนี้ตรวจที่ server แล้ว**
5. ทุกการแก้ไข/ลบ บันทึกใน Audit log: ใคร, เมื่อไหร่, IP, path, ผล (ไม่เก็บ body เพื่อไม่ให้รหัสผ่านลง log)

**แนะนำเพิ่มที่ฐานข้อมูล (DBA ทำ)**
```sql
-- บัญชีที่ backend ใช้: ให้แค่สิทธิ์ที่จำเป็น
DENY DELETE ON [dbo].[Auto] TO [<DB_USER>];
DENY DELETE ON [dbo].[Sessions] TO [<DB_USER>];
DENY DELETE, UPDATE ON [dbo].[AuditLog] TO [<DB_USER>];   -- ลบร่องรอยไม่ได้
```
(ตาราง Spout / CwPieces ทำแบบเดียวกัน — backend ใช้แค่ `UPDATE [session_id]` ไม่เคย DELETE ค่าน้ำหนัก)

---

## 9. ข้อมูลที่เก็บ (ตารางใหม่)

| ตาราง | เก็บอะไร | หมายเหตุ |
|---|---|---|
| `AppUsers` | ชื่อผู้ใช้, ชื่อที่แสดง, **hash** รหัสผ่าน, role, สถานะ, จำนวนครั้งที่ผิด, เวลาล็อก | ไม่มีรหัสจริง |
| `AppSessions` | **SHA-256** ของ token, ผู้ใช้, เวลาเริ่ม/ล่าสุด/หมดอายุ, IP, browser | ล้างที่หมดอายุทุก 10 นาที |
| `AuditLog` | เวลา, ผู้ใช้, การกระทำ, method/path, ผล, IP, รายละเอียดสั้น | ไม่เก็บ body / รหัสผ่าน |

สร้างเองตอน backend เริ่ม (ถ้า DB user มีสิทธิ์ CREATE TABLE) หรือรัน `backend/sql/migrate_v10_security.sql`
โหมดทดสอบ `DB_ENABLED=false`: เก็บที่ `backend/data/security.json` (ไม่ขึ้น git)

---

## 10. ติดตั้ง / อัปเดตบน server

1. `git pull`
2. `cd backend && npm ci` และ `cd ../frontend && npm ci` (อัปเดต library ที่แก้ช่องโหว่ — ใน `package-lock.json`)
3. ใส่ใน `.env` (ดู `.env.example`):
   - `AUTH_ADMIN_PASSWORD=<รหัสชั่วคราวที่แข็งแรง>` → สร้างบัญชี `admin` (ต้องเปลี่ยนรหัสตอน login ครั้งแรก) แล้วลบบรรทัดนี้ออก
   - `BACKEND_HOST=127.0.0.1` (แนะนำ ถ้าไม่มีระบบอื่นเรียกพอร์ต 8000 ตรง)
4. (ถ้า DB user ไม่มีสิทธิ์สร้างตาราง) ให้ DBA รัน `backend/sql/migrate_v10_security.sql`
5. `pm2 restart ecosystem.config.js`
6. เข้าเว็บ → login ด้วย `QC` / `QC` หรือ `admin` → **เปลี่ยนรหัสผ่าน**

จัดการผู้ใช้จาก server (เช่น admin ลืมรหัส):
```
cd backend
node scripts/user.js list
node scripts/user.js add somchai qc
node scripts/user.js reset admin
```

กรณีฉุกเฉิน (ระบบ login มีปัญหา หน้างานต้องใช้ทันที): `AUTH_MODE=off` แล้ว restart — **ทุกคนใช้ได้โดยไม่ต้อง login** ใช้ชั่วคราวเท่านั้น

---

## 11. ความเสี่ยงที่พบ และสิ่งที่ยังต้องทำ

| ระดับ | เรื่อง | สถานะ / สิ่งที่ต้องทำ |
|---|---|---|
| 🔴 วิกฤต | **ไฟล์ `.env` (รหัสผ่าน SQL Server จริง รวมบัญชี `sa` ของ WGTCHR) ถูก commit อยู่ใน GitHub repo สาธารณะ** ตั้งแต่ commit แรก และมีรหัสใน `README.md` / `main.py` ด้วย | **เปลี่ยนรหัสผ่าน DB ทั้งสองตัวทันที** · เลิกใช้ `sa` → สร้าง login อ่านอย่างเดียวสำหรับ WGTCHR · ตั้ง repo เป็น private · แล้วเลิก track `.env` (ดูขั้นตอนท้ายตาราง) · ลบออกจาก history ต้อง force-push (ทำเมื่อพร้อม) |
| 🔴 สูง (แก้แล้ว) | API ทั้งหมดไม่มีการยืนยันตัวตน ใครอยู่ในเครือข่ายก็ลบเครื่อง/แก้ค่าตั้ง/แก้เอกสารได้ | ✅ login + role + audit |
| 🔴 สูง (แก้แล้ว) | รหัสแก้เวลาเอกสาร `Itc#ปี` ตรวจแค่ในหน้าเว็บ | ✅ ตรวจที่ server |
| 🟠 สูง (แก้แล้ว) | CORS เปิดทุกเว็บ (`*`) | ✅ เฉพาะ `TRUSTED_ORIGINS` |
| 🟠 สูง (แก้แล้ว) | library มีช่องโหว่ (proxy-addr critical, body-parser / msal-node high, qs moderate) | ✅ `npm audit fix` → 0 · server ต้อง `npm ci` |
| 🟠 กลาง (แก้แล้ว) | error 500 ส่งข้อความ SQL / ชื่อเครื่อง DB ให้ผู้ใช้ | ✅ ส่งรหัสอ้างอิงแทน (`EXPOSE_ERRORS=true` เพื่อดีบัก) |
| 🟡 กลาง | รหัสบัญชีเริ่มต้น `QC` สั้นและเดาง่าย (ตั้งตามที่ขอ) และเป็นบัญชีที่หลายคนใช้ร่วมกัน | เปลี่ยนรหัส หรือ `AUTH_SEED_QC_MUST_CHANGE=true` · ดีที่สุดคือแยกบัญชีรายคน (Audit log จะบอกได้ว่าใครทำ) |
| 🟡 กลาง | ใช้ HTTP ในเครือข่ายโรงงาน (ไม่เข้ารหัส) — ใน Wi-Fi เดียวกันดักรหัส/cookie ได้ | เปิดผ่าน DocHUB ที่เป็น https หรือวาง reverse proxy (IIS / nginx) + ใบรับรองภายใน แล้วตั้ง `COOKIE_SECURE=true` |
| 🟡 กลาง | `script-src 'unsafe-inline'` ใน CSP (หน้าเดิมมีสคริปต์ในไฟล์ HTML) | ย้ายสคริปต์ออกเป็นไฟล์ `.js` ทีละหน้า แล้วถอด `'unsafe-inline'` |
| 🟡 กลาง | backend ฟัง `0.0.0.0:8000` (ค่าเดิม) | ตั้ง `BACKEND_HOST=127.0.0.1` (API ตรวจสิทธิ์แล้วทั้งสองทาง แต่ปิดพอร์ตที่ไม่จำเป็นดีกว่า) |
| 🟡 กลาง | SQL Server ต่อแบบ `DB_ENCRYPT=false` | เปิด `DB_ENCRYPT=true` เมื่อ SQL Server มีใบรับรอง |
| 🟢 ต่ำ | OPC UA checkweigher ตั้ง Security None (อ่านอย่างเดียว) และ TCP เครื่องชั่งเป็น plain text | แยก VLAN เครื่องจักรออกจากเครือข่ายสำนักงาน |
| 🟢 ต่ำ | `node_modules` ที่ราก repo ถูก commit ไว้ (ชุดเก่า) | ไม่ได้ใช้โดย backend/frontend (แต่ละตัวมี `node_modules` ของตัวเอง) — ควรลบออกจาก git ภายหลัง |
| 🟢 ต่ำ | ข้อความใหม่ของหน้า login / ผู้ใช้ ยังไม่มีคำแปล อังกฤษ/พม่า/เขมร | เพิ่มใน `assets/i18n-dict.js` |

**ขั้นตอนเลิก track `.env` อย่างปลอดภัย** (หลังเปลี่ยนรหัส DB แล้ว)
```
# บน server ก่อน git pull รอบที่มีการเลิก track: สำรอง .env ไว้ก่อน (git จะลบไฟล์ที่เลิก track)
copy .env .env.backup
git pull
copy .env.backup .env
```

---

## 12. ไฟล์ที่เกี่ยวข้อง

| ไฟล์ | หน้าที่ |
|---|---|
| `backend/src/security/password.js` | hash / ตรวจรหัสผ่าน (scrypt), กติการหัสผ่าน |
| `backend/src/security/store.js` | ตาราง AppUsers / AppSessions / AuditLog (SQL หรือไฟล์ทดสอบ) |
| `backend/src/security/auth.js` | login, session, rate limit, CSRF, RULES สิทธิ์, API key, audit, จัดการผู้ใช้ |
| `backend/server.js` | security headers, CORS, ซ่อน error 5xx, ต่อ auth เข้าทุก route |
| `backend/src/routes.js` | ยืนยันรหัสก่อนลบเครื่อง, ตรวจรหัสแก้เอกสารที่ server |
| `backend/sql/migrate_v10_security.sql` | สร้างตารางความปลอดภัย |
| `backend/scripts/user.js` | จัดการผู้ใช้จาก command line |
| `frontend/server.js` | CSP / headers, ด่านหน้าเว็บ, ส่ง cookie + IP จริงไป backend |
| `frontend/public/login.html` | หน้าเข้าสู่ระบบ / เปลี่ยนรหัสผ่าน |
| `frontend/public/users.html` | จัดการผู้ใช้ + Audit log (admin) |
| `frontend/public/assets/app-header.js` | เมนูผู้ใช้, ออกจากระบบ, พาไป login เมื่อ session หมด, กล่องยืนยันรหัส |
