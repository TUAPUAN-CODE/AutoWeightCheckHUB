# การเฝ้าระวัง การแจ้งเตือน และการส่งล็อกเข้า SIEM (NF4.01 · NF4.02 · NF4.03)

## 1. Health check สำหรับ monitoring (NF4.02)

| ตัวตรวจ | ใช้ทำอะไร | หมายเหตุ |
|---|---|---|
| `GET /api/health` | "ยังมีชีวิตอยู่ไหม" — ตอบ `{"ok":true}` ไม่ต้อง login | ใช้กับ load balancer / uptime monitor |
| `GET /healthz` (frontend พอร์ต 3000/443) | frontend ทำงาน + โหมด auth + HTTPS | ไม่ต้อง login |
| `GET /api/status` | สถานะเครื่องชั่งทุกเครื่อง + ฐานข้อมูล | ต้อง login (Viewer ขึ้นไป) |
| `node backend/scripts/healthcheck.js` | **ตัวตรวจรวม** — ประเมินเกณฑ์ด้านล่างแล้วคืนรหัสออกแบบ Nagios | รันบนเครื่อง server (ใช้ `INTERNAL_AUTH_SECRET` จาก .env เซ็นตัวตน read-only) |

รหัสออกของ `healthcheck.js`: `0` OK · `1` WARNING · `2` CRITICAL · `3` UNKNOWN (ติดต่อ backend ไม่ได้) · บรรทัดแรกเป็นข้อความสั้นพร้อมส่งเป็นเนื้อหาแจ้งเตือน · `--json` = รายละเอียด

**ต่อกับระบบของ Thai Union:** (ก) Zabbix/Nagios/PRTG เรียกคำสั่งข้างบนเป็น external check ทุก 1–5 นาที ตามรหัสออก
(ข) ไม่มี agent: ตั้ง Task Scheduler รันทุก 5 นาที แล้วให้ monitoring อ่านผลลัพธ์/รหัสออก หรือส่งอีเมลเมื่อรหัส ≠ 0
*(ข้อกำหนดของระบบ Event/Alert ของ Thai Union — รูปแบบ webhook/SNMP/ชื่อ metric — ยังไม่ได้รับ จึงยังไม่ได้ทำตัวเชื่อมเฉพาะ ดู "ยังไม่ครบ" ท้ายเอกสาร)*

## 2. เกณฑ์แจ้งเตือนและการตอบสนอง (NF4.03) — **ข้อเสนอ ให้ Service Owner อนุมัติ**

| เหตุการณ์ | ระดับ | เกณฑ์ (ปรับได้ใน .env) | ผู้รับ / การตอบสนอง |
|---|---|---|---|
| backend ไม่ตอบ | CRITICAL | `/api/health` ไม่ตอบ ≥ 1 รอบตรวจ | ผู้ดูแลระบบ: `pm2 status` → `pm2 logs auto-weight-backend --lines 100` → `pm2 restart auto-weight-backend` (ไม่หาย → `docs/OPERATIONS.md` ข้อ 6) |
| ฐานข้อมูลต่อไม่ได้ | CRITICAL | `status.db.connected = false` | DBA/Infra: ตรวจ SQL Server, เครือข่าย, รหัสผ่านหมดอายุ · ระหว่างนี้ผู้ปฏิบัติงานชั่งด้วยมือ (manual fallback) |
| เครื่องชั่งที่กำลังทำเอกสารไม่มีข้อมูลเข้า | WARNING > 5 นาที · CRITICAL > 30 นาที | `HC_SCALE_WARN_MIN` / `HC_SCALE_CRIT_MIN` | หัวหน้าไลน์: ตรวจเครื่อง/สาย/IP ตามคู่มือ · แจ้ง Maintenance |
| บันทึกลง DB ไม่สำเร็จเพิ่มขึ้น | WARNING | `total_insert_failed` เพิ่มจากรอบก่อน | DBA: ตรวจ log `sql_error`, พื้นที่ดิสก์, lock |
| ดิสก์ข้อมูล/log เหลือ < 20% | WARNING · < 10% CRITICAL | ตั้งที่ monitoring ของ Infra (ไม่ได้อยู่ในแอป) | Infra/DBA: ขยายพื้นที่ / archive (`docs/DATA-GOVERNANCE.md`) |
| login ผิด/ถูกล็อกผิดปกติ | WARNING | ดูใน audit (`account_locked`, 401/403 พุ่ง) | Security: ตรวจที่มาของ IP |

หลังแจ้งเตือน: บันทึกเหตุการณ์ตามแม่แบบใน `docs/OPERATIONS.md` ข้อ 6

## 3. ส่งล็อกเข้า SIEM (NF4.01)
แอปเขียนเหตุการณ์ความปลอดภัยและการใช้งานเป็น **JSON 1 บรรทัดต่อเหตุการณ์** (parse ง่าย ไม่ต้องใช้ regex กับข้อความ):

| ไฟล์ | เนื้อหา | ตัวอย่างฟิลด์ |
|---|---|---|
| `logs\audit\audit-YYYY-MM-DD.jsonl` (`AUDIT_LOG_DIR`) | ทุกคำขอที่แก้ข้อมูล + คำขออ่านที่เป็นการใช้งานของคน (ไม่รวม polling) | `ts` `user` `level` `method` `fn` `path` `status` `ms` `ip` |
| `frontend\data\local-audit.log` (โหมด `AUTH_MODE=local`) | login สำเร็จ/ผิด/ล็อก, เปลี่ยนรหัส, จัดการผู้ใช้ | `at` `user` `action` `ip` `detail` |
| pm2 logs (`auth: …`, `audit: …`) | เหตุการณ์ sign-in ของ Entra ID, สิทธิ์ถูกปฏิเสธ | ข้อความ (เพื่อดูด้วยตา) |

- ไฟล์หมุนรายวัน เก็บ `AUDIT_RETENTION_DAYS` (ค่าเริ่มต้น **400 วัน** ≥ 6 เดือนตาม NF12.02) แล้วลบเอง · ไม่เก็บ body, query string, รหัสผ่าน, token
- ส่งเข้า SIEM ด้วย agent อ่านไฟล์ (Splunk Universal Forwarder / Winlogbeat–Filebeat / NXLog / Azure Monitor Agent) ชี้ path ข้างบน รูปแบบ `json` — ไม่ต้องแก้แอป
- ฟิลด์ `ip` คือ IP จริงของผู้ใช้ (frontend ใส่ในข้อมูลที่เซ็นส่ง backend)

## 4. ยังไม่ครบ (ต้องมีข้อมูล/การดำเนินการจากภายนอก)
- ข้อกำหนดการส่งเหตุการณ์ของ **SIEM และระบบ Event/Alert ของ Thai Union** (ชนิด agent, รูปแบบ, ปลายทาง) — ยังไม่ได้รับ ตัว forwarder จึงยังไม่ได้ติดตั้งจริง
- เกณฑ์ในข้อ 2 เป็นข้อเสนอ — ต้องให้ **Service Owner อนุมัติ** (NF4.03: "Service Owner accepts event response criteria")
- ยังไม่ได้ทดสอบการแจ้งเตือนผ่านเครื่องมือ monitoring จริงของ Thai Union
