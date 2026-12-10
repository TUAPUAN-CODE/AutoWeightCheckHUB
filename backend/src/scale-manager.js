'use strict';

const db = require('./db');
const specSource = require('./spec-source');
const logger = require('./logger');
const shift = require('./shift');
const ScaleReader = require('./scale-reader');
const CheckweigherReader = require('./cw-reader');

/** เลือก reader ตามชนิดเครื่อง: tcp = เครื่องชั่ง Spout เดิม, opcua = checkweigher Yamato */
function createReader(row) {
  return row.device_type === 'opcua' ? new CheckweigherReader(row) : new ScaleReader(row);
}

class ScaleManager {
  constructor() {
    /** @type {Map<number, ScaleReader>} */
    this.readers = new Map();
  }

  /** โหลดเครื่องชั่งทั้งหมดจาก DB แล้วเปิดการเชื่อมต่อของเครื่องที่ enabled=1 */
  async init() {
    let rows = [];
    try {
      rows = await db.listScales();
    } catch (err) {
      logger.error(`โหลดรายการเครื่องชั่งจาก DB ไม่สำเร็จ: ${err.message}`);
      return;
    }

    for (const row of rows) {
      const reader = createReader(row);
      this.readers.set(row.id, reader);
      if (row.enabled) reader.start();
    }
    logger.info(`โหลดเครื่องชั่งทั้งหมด ${rows.length} เครื่อง (เปิดใช้งาน ${rows.filter((r) => r.enabled).length})`);

    // ถ้ามีเอกสารที่ค้างสถานะ "running" จากรอบก่อน (เช่น backend รีสตาร์ทกลางคัน) ให้ผูกกลับเข้ากับ reader
    try {
      for (const row of rows) {
        const running = await db.findRunningSessionByScale(row.id);
        if (running) {
          const reader = this.readers.get(row.id);
          if (reader) reader.attachSession(running.id, running.group_code, running.product_code, running.start_time);
        }
      }
    } catch (err) {
      logger.error(`กู้คืนเอกสารที่ค้าง running ไม่สำเร็จ: ${err.message}`);
    }
  }

  stopAll() {
    for (const reader of this.readers.values()) reader.stop();
  }

  get(scaleId) {
    return this.readers.get(Number(scaleId));
  }

  list() {
    return Array.from(this.readers.values()).map((r) => r.snapshot());
  }

  /** ตารางที่เก็บค่าน้ำหนักของเครื่องนี้ (Spout n / CwPieces / ตารางเดิม) — null = ตารางเดิม */
  tableFor(scaleId) {
    const reader = scaleId != null ? this.get(scaleId) : null;
    return reader ? reader.tableName || null : null;
  }

  // ------------------------------------------------------------ CRUD เครื่องชั่ง
  async addScale({ name, ip, port, line, serialNo, note, deviceType, enabled }) {
    const id = await db.createScale({ name, ip, port, line, serialNo, note, deviceType, enabled });
    const rows = await db.listScales();
    const row = rows.find((r) => r.id === id);
    const reader = createReader(row);
    this.readers.set(id, reader);
    if (row.enabled) reader.start();
    return reader.snapshot();
  }

  async editScale(id, patch) {
    const existing = this.readers.get(Number(id));
    if (!existing) throw new Error('ไม่พบเครื่องชั่งนี้');
    await db.updateScale(id, {
      name: patch.name ?? existing.name,
      ip: patch.ip ?? existing.ip,
      port: patch.port ?? existing.port,
      line: patch.line ?? existing.line,
      serialNo: patch.serialNo ?? existing.serialNo,
      note: patch.note !== undefined ? patch.note : existing.note,
      enabled: patch.enabled ?? true,
      deviceType: patch.deviceType ?? existing.deviceType ?? 'tcp',
    });
    const rows = await db.listScales();
    const row = rows.find((r) => r.id === Number(id));

    // ip/port เปลี่ยน หรือ enabled เปลี่ยน -> ต้องสร้าง reader ใหม่ (ปิดตัวเก่าก่อน)
    existing.stop();
    const reader = createReader(row);
    if (existing.activeSessionId) {
      reader.attachSession(existing.activeSessionId, existing.activeGroupCode, existing.activeProductCode, existing.activeSessionStart);
    }
    this.readers.set(row.id, reader);
    if (row.enabled) reader.start();
    return reader.snapshot();
  }

  async removeScale(id) {
    const existing = this.readers.get(Number(id));
    if (existing) existing.stop();

    try {
      await db.deleteScale(id);
      this.readers.delete(Number(id));
      return { deleted: true, disabled: false };
    } catch (err) {
      // มีประวัติเอกสาร/ค่าน้ำหนักผูกอยู่ (FK constraint) — ลบจริงไม่ได้ ให้ปิดใช้งานแทนเพื่อรักษาประวัติเดิม
      const isFkConflict = err.number === 547 || /REFERENCE constraint|FOREIGN KEY/i.test(err.message || '');
      if (!isFkConflict) throw err;

      const rows = await db.listScales();
      const row = rows.find((r) => r.id === Number(id)) || existing;
      if (!row) throw err;

      await db.updateScale(id, {
        name: row.name, ip: row.ip, port: row.port,
        line: row.line, serialNo: row.serial_no ?? row.serialNo, note: row.note, enabled: false,
        deviceType: row.device_type ?? row.deviceType,
      });
      this.readers.delete(Number(id));
      return { deleted: false, disabled: true };
    }
  }

  // ------------------------------------------------------------ เอกสาร (session)
  /** กด "เริ่ม" ในหน้า Monitor/Dashboard — เลือก scale + groupCode + productCode + ชื่อผู้ตรวจสอบ + หมายเหตุ แล้วเปิดเอกสารใหม่ */
  /**
   * เริ่มเอกสาร
   *  opts.startTime — เวลาเริ่มย้อนหลังได้: ชิ้นที่เก็บไว้แล้วแต่ยังไม่มีเอกสารตั้งแต่เวลานั้นถูกดึงเข้าเอกสารนี้ (นับต่อจากนั้นด้วย)
   *  opts.endTime   — ใส่แล้ว = เอกสารย้อนหลังที่จบแล้ว (ดึงเฉพาะชิ้นในช่วง startTime–endTime แล้วปิดเอกสารเลย ไม่กระทบเอกสารที่กำลังรัน)
   */
  async startSession(scaleId, groupCode, productCode, inspectorName, remark, opts = {}) {
    const reader = this.get(scaleId);
    if (!reader) throw new Error('ไม่พบเครื่องชั่งนี้');
    const now = new Date();
    const startTime = opts.startTime ? new Date(opts.startTime) : now;
    const endTime = opts.endTime ? new Date(opts.endTime) : null;
    if (Number.isNaN(startTime.getTime())) throw new Error('เวลาเริ่มไม่ถูกต้อง');
    if (startTime.getTime() > now.getTime() + 60e3) throw new Error('เวลาเริ่มต้องไม่เกินเวลาปัจจุบัน');
    if (endTime) {
      if (Number.isNaN(endTime.getTime())) throw new Error('เวลาสิ้นสุดไม่ถูกต้อง');
      if (endTime <= startTime) throw new Error('เวลาสิ้นสุดต้องหลังเวลาเริ่ม');
      if (endTime.getTime() > now.getTime() + 60e3) throw new Error('เวลาสิ้นสุดต้องไม่เกินเวลาปัจจุบัน');
    }
    if (!endTime && reader.activeSessionId) throw new Error('เครื่องนี้มีเอกสารที่กำลังทำงานอยู่แล้ว กรุณากดหยุดก่อน');

    // ค่าควบคุมของเอกสาร (snapshot ตอนกดเริ่ม): ฐานข้อมูลก่อน (ค่าที่ปรับหน้างาน แล้ว WGTCHR)
    // พนักงานเลือกที่มาใน Dropdown (opts.specChoice: ระบบ | เครื่องชั่ง | คีย์เอง) · ไม่ส่งมา → ใช้ตามค่าเริ่มต้น · สวิตช์ใน ตั้งค่า 'machine' ยังบังคับใช้ค่าจากเครื่องได้
    let spec = {};
    let specInfo = null;
    let specSourceName = null;
    const cw = typeof reader.snapshot === 'function' ? (reader.snapshot().cw || null) : null;
    const machine = cw && cw.limits ? cw.limits : null;
    try {
      specInfo = await specSource.resolve({ productCode, machine });
      spec = specInfo.spec || {};
      specSourceName = specInfo.source;
      for (const n of specInfo.notes) logger.warn(`[spec] ${productCode}: ${n}`);
    } catch (err) {
      logger.warn(`หาค่าควบคุมไม่ได้ (จะเริ่มเอกสารต่อโดยไม่มี spec snapshot): ${err.message}`);
    }
    const choice = opts.specChoice && typeof opts.specChoice === 'object' ? opts.specChoice : null;
    if (choice && choice.source === 'database') {
      // พนักงานเลือก "ระบบ" ชัดเจน → ใช้ค่าจากฐานข้อมูลเท่านั้น (ไม่ปนค่าจากเครื่องแม้ตั้งโหมดบังคับเครื่อง)
      const dbInfo = await specSource.resolve({ productCode, machine, mode: 'database' });
      if (dbInfo.needs_choice) throw new Error('ระบบ (ฐานข้อมูล) ยังไม่มีค่าควบคุมของสินค้านี้ — กรุณาเลือก เครื่องชั่ง หรือ คีย์เอง');
      for (const n of dbInfo.notes) logger.warn(`[spec] ${productCode}: ${n}`);
      spec = dbInfo.spec;
      specSourceName = dbInfo.source;
    } else if (choice && (choice.source === 'machine' || choice.source === 'manual')) {
      // throw ออกไปเลย (ไม่ลดระดับเป็นไม่มี spec) — พนักงานเลือกแล้วต้องได้ค่าตามนั้นหรือเห็น error
      const picked = await specSource.fromChoice({ productCode, choice, machine });
      spec = picked.spec;
      specSourceName = picked.source;
    } else if (choice) {
      throw new Error('ที่มาของค่าควบคุมไม่ถูกต้อง (ต้องเป็น database, machine หรือ manual)');
    }

    // ต้องมีค่าควบคุมน้ำหนักสุทธิ (LCL, Target, UCL) ก่อนเริ่มเอกสารเสมอ ไม่ว่าที่มาจะเป็น ระบบ / เครื่องชั่ง / คีย์เอง
    // (หน้าเว็บตรวจแล้ว แต่ตรวจซ้ำที่นี่ กัน tab เก่า / เรียก API ตรง / หาค่าจากฐานข้อมูลไม่ได้)
    if (!specSource.hasNwSpec(spec)) {
      logger.warn(`session start rejected: scale=${scaleId} product=${productCode} source=${specSourceName || 'none'} — ไม่มีค่าควบคุม (LCL/Target/UCL) ไม่ครบ`);
      throw new Error('ยังไม่มีค่าควบคุม (LCL, Target, UCL) ของสินค้านี้ — กรุณาเลือกที่มาของค่าควบคุม (ระบบ / เครื่องชั่ง / คีย์เอง) ให้ครบก่อนเริ่มเอกสาร');
    }

    const { shift: sh, reportDate } = shift.classify(startTime);

    const sessionId = await db.createSession({
      scaleId,
      groupCode,
      productCode,
      spec,
      specSource: specSourceName,
      startTime,
      shift: sh,
      reportDate: shift.toIsoDate(reportDate),
      inspectorName,
      remark,
    });

    const table = reader.tableName || null;
    let claimed = 0;
    if (endTime) {
      // เอกสารย้อนหลังที่จบแล้ว: ดึงชิ้นในช่วงนี้ แล้วปิด (สรุปผลจาก session_id)
      claimed = await db.claimUnassignedPieces({ scaleId, sessionId, from: startTime, to: endTime, tableName: table });
      await db.closeSession(sessionId, endTime, table);
    } else {
      // เริ่มแล้วเดินต่อ: tag ชิ้นใหม่ก่อน แล้วค่อยดึงชิ้นเก่าตั้งแต่เวลาเริ่ม (ไม่เหลือช่องว่างระหว่างสองขั้น)
      reader.attachSession(sessionId, groupCode, productCode, startTime);
      if (startTime.getTime() < now.getTime() - 1000) {
        claimed = await db.claimUnassignedPieces({ scaleId, sessionId, from: startTime, tableName: table });
        // ชิ้นที่อ่านก่อน attach แต่ยังค้างคิวบันทึก — ดึงซ้ำอีกครั้งหลังคิวเขียนเสร็จ
        setTimeout(() => {
          db.claimUnassignedPieces({ scaleId, sessionId, from: startTime, tableName: table })
            .catch((err) => logger.warn(`ดึงชิ้นเข้าเอกสาร #${sessionId} รอบสอง ไม่สำเร็จ: ${err.message}`));
        }, 4000).unref();
      }
    }
    logger.info(`session start: id=${sessionId} scale=${scaleId} product=${productCode} source=${specSourceName || 'default'} LCL=${spec.nwLCL} Target=${spec.nwTarget} UCL=${spec.nwUCL} Max=${spec.nwMax ?? '-'} inspector=${inspectorName || '-'}`);
    const session = await db.getSession(sessionId);
    return Object.assign(session, { claimed, spec_source: specSourceName, spec_notes: specInfo ? specInfo.notes : [] });
  }

  /** กด "หยุด" — ปิดเอกสาร คำนวณสรุปผล */
  async stopSession(scaleId) {
    const reader = this.get(scaleId);
    if (!reader) throw new Error('ไม่พบเครื่องชั่งนี้');
    if (!reader.activeSessionId) throw new Error('เครื่องนี้ไม่มีเอกสารที่กำลังทำงานอยู่');

    const sessionId = reader.activeSessionId;
    reader.detachSession();
    // สรุปผลจากตารางที่เครื่องนี้บันทึกจริง (Spout n / CwPieces) ไม่ใช่ตารางเดิมเสมอไป
    return db.closeSession(sessionId, new Date(), reader.tableName || null);
  }
}

module.exports = new ScaleManager();
