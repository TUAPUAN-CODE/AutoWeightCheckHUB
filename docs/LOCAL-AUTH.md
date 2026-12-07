# เข้าสู่ระบบด้วยบัญชีของระบบเอง (`AUTH_MODE=local`)

ใช้เมื่อยังไม่มี Microsoft Entra ID หรือใบรับรอง HTTPS (ระยะที่ 3 ใน `docs/SECURITY.md`) แต่ต้องการให้ทุกหน้า/ทุก API ต้อง login ก่อน
ใช้โครงเดียวกับโหมด `entra` ทุกอย่าง: **frontend ยืนยันตัวตน → เซ็นลายเซ็น HMAC → backend (127.0.0.1) บังคับสิทธิ์ 4 ระดับ** — ต่างกันแค่แหล่งผู้ใช้
เปลี่ยนกลับเป็น `entra` ภายหลังได้โดยไม่ต้องแก้โค้ด (ตั้ง `AUTH_MODE=entra` + ค่า Entra ID)

## เปิดใช้

ใน `.env` (ไฟล์เดียวกับที่ backend/frontend ใช้):
```
AUTH_MODE=local
INTERNAL_AUTH_SECRET=<สุ่ม ≥ 32 ตัวอักษร>
SESSION_SECRET=<สุ่ม ≥ 32 ตัวอักษร คนละค่ากับข้างบน>
PUBLIC_BASE_URL=http://<IP-หรือชื่อ-server>:3000      # URL ที่ผู้ใช้เปิด (http ได้ในโหมดนี้)
LOCAL_ADMIN_PASSWORD=<รหัสชั่วคราวที่แข็งแรง>          # สร้างบัญชี admin ครั้งแรก — สร้างแล้วลบบรรทัดนี้ออก
```
แล้ว `pm2 reload ecosystem.config.js` (ทั้ง backend และ frontend) — ครั้งแรกระบบสร้างบัญชีให้เอง:

| บัญชี | รหัสผ่านเริ่มต้น | สิทธิ์ | หมายเหตุ |
|---|---|---|---|
| `QC` | `QC` | QC (operator) | ตามที่ขอ — **ควรเปลี่ยนรหัสทันที** (ปุ่ม "รหัสผ่าน" มุมขวาบน) หรือตั้ง `LOCAL_SEED_QC_MUST_CHANGE=true` บังคับเปลี่ยนตอน login ครั้งแรก · ไม่ต้องการบัญชีนี้ตั้ง `LOCAL_SEED_QC=false` |
| `admin` | ค่าของ `LOCAL_ADMIN_PASSWORD` | ผู้ดูแลระบบ | ต้องเปลี่ยนรหัสตอน login ครั้งแรก |

## สิทธิ์ (backend บังคับทุกคำขอ — `backend/src/auth.js`)

| role ของบัญชี | ระดับ | ทำอะไรได้ |
|---|---|---|
| `viewer` | viewer | ดูทุกหน้า |
| `qc` | operator | + เริ่ม/หยุดเอกสาร, แก้เวลา/ผู้ตรวจ/หมายเหตุของเอกสารที่ยังเปิดอยู่, เปิด/ปิดการอ่านค่าเครื่อง |
| `supervisor` | supervisor | + แก้เอกสารที่ปิดแล้ว (หน้าประวัติ), ปรับค่าควบคุมรายสินค้า |
| `admin` | admin | + จัดการเครื่องชั่ง, ตั้งค่าระบบ, ซิงก์ข้อมูลสินค้า, จัดการผู้ใช้ + ดู audit |

> ⚠️ บัญชี `QC` เริ่มต้นเป็น **operator** — แก้เอกสารที่ **ปิดแล้ว** ไม่ได้ (ต้อง supervisor ขึ้นไป เหมือนโหมด entra) ถ้าต้องการให้ QC แก้ได้
> ให้ admin ไปที่ **ผู้ใช้ → แก้ไข** แล้วเปลี่ยนสิทธิ์เป็น `supervisor`

## จัดการผู้ใช้

- หน้าเว็บ: admin กด **ผู้ใช้** (มุมขวาบน) → `users.html` เพิ่ม/แก้สิทธิ์/ปิดบัญชี/รีเซ็ตรหัส/ปลดล็อก + แท็บบันทึกการเข้าใช้
- รหัสที่ admin ตั้งให้ ผู้ใช้ต้องเปลี่ยนเองตอน login ครั้งแรก
- จากเครื่อง server (เมื่อ admin ลืมรหัส หรือยังไม่มี admin): ในโฟลเดอร์ `frontend`
  ```
  node scripts/local-user.js list
  node scripts/local-user.js add somchai qc
  node scripts/local-user.js reset admin
  ```

## ความปลอดภัยของโหมดนี้

- รหัสผ่านเก็บเป็น **scrypt + salt** ในไฟล์ `frontend/data/local-users.json` (สิทธิ์ไฟล์ 600, **ไม่ขึ้น git** — ย้ายที่ได้ด้วย `LOCAL_AUTH_DIR`)
- ใส่ผิด **5 ครั้ง ล็อกบัญชี 15 นาที** · จำกัด 20 ครั้ง / 5 นาที / IP · ข้อความผิดพลาดเหมือนกันทุกกรณี (เดาไม่ได้ว่ามีชื่อนี้ไหม)
- session = cookie เซ็น HMAC (`HttpOnly`, `SameSite=Lax`, `Secure` เมื่อเป็น https) อายุ `SESSION_TTL_HOURS` (12 ชม.)
  ผูกกับ "เวอร์ชัน" ของบัญชี — **เปลี่ยนรหัส / เปลี่ยนสิทธิ์ / ปิดบัญชี แล้ว session เก่าใช้ไม่ได้ทันที**
- กฎรหัสใหม่: ≥ 8 ตัว, 3 ใน 4 แบบ (เล็ก/ใหญ่/ตัวเลข/สัญลักษณ์), ไม่มีชื่อผู้ใช้อยู่ในรหัส, ไม่ซ้ำรหัสเดิม (บัญชี `QC/QC` เริ่มต้นเป็นข้อยกเว้นเดียว)
- ทุก login / ผิด / ล็อก / เปลี่ยนรหัส / จัดการผู้ใช้ บันทึกที่ `frontend/data/local-audit.log` + pm2 log · ทุกคำขอที่ผ่านไป backend มี `audit: <ชื่อผู้ใช้> <method> <path>` (ของเดิม)
- CSRF: ตรวจ `Sec-Fetch-Site` ของ browser + cookie `SameSite=Lax` (ของเดิมใน `frontend/server.js`)
- **ข้อจำกัด:** ใช้ HTTP ในเครือข่ายโรงงาน = รหัสผ่านวิ่งแบบไม่เข้ารหัส (ดักได้ใน Wi-Fi เดียวกัน) → เปิดผ่าน HTTPS (หัวข้อ 1.3 ใน `docs/SECURITY.md`) หรือผ่าน DocHUB (`https://…/x/autoweight/`) เมื่อพร้อม
- ผู้ใช้เก็บเป็นไฟล์ ไม่ใช่ฐานข้อมูล: เหมาะกับบัญชีหลักสิบ ไม่ใช่หลายพัน · ถ้าเปิดหลาย instance ของ frontend ต้องใช้ไฟล์ร่วมกัน (ตอนนี้รัน instance เดียวตาม `ecosystem.config.js`)

## ไฟล์ที่เกี่ยวข้อง

`frontend/local-auth.js` (login / session / ผู้ใช้ / audit) · `frontend/views/local-login.html` · `frontend/public/users.html` ·
`frontend/scripts/local-user.js` · `frontend/server.js` (ต่อเข้าโหมด local) · `backend/src/auth.js` (บังคับสิทธิ์ — ใช้ร่วมกับ entra)
