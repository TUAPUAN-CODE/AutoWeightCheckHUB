'use strict';

/**
 * spec-source.js — ค่าควบคุม (Spec: Target / UCL / UWL / LWL / LCL ของ FW และ NW) ที่ใช้ตอนกด "เริ่มเอกสาร"
 *
 * ตั้งที่หน้า ตั้งค่า (Settings 'spec.source'):
 *   'machine'  — ใช้ค่าที่กำหนดจากเครื่อง: Target / ช่วงผ่าน (Lo–Hi) ของโปรแกรมบน checkweigher ณ ตอนกดเริ่ม
 *   'database' — ใช้ค่าจากฐานข้อมูล (ค่าเริ่มต้น): ค่าที่ปรับหน้างานก่อน ถ้าไม่ได้ปรับ ใช้ค่าจาก ITC.SCC.IVDB.WGTCHR เหมือนเดิม
 *
 * สำเนาของรหัสสินค้า + ค่าควบคุมจาก WGTCHR เก็บในเครื่อง (ตาราง ProductSpecs.db_json) ทุกครั้งที่ดึงสด / กดซิงก์ —
 * ต่อ WGTCHR ไม่ได้ก็ยังเริ่มเอกสารได้จากสำเนาล่าสุด · ค่าที่ผู้ใช้ปรับที่หน้าเว็บเก็บแยก (site_json) ทับเฉพาะช่องที่แก้
 * ไม่มีการเขียนอะไรกลับไปที่ WGTCHR (อ่านอย่างเดียว)
 */

const config = require('./config');
const db = require('./db');
const dbWc = require('./db-wc');
const logger = require('./logger');

const NUM_FIELDS = ['fwTarget', 'fwUCL', 'fwUWL', 'fwLWL', 'fwLCL', 'nwTarget', 'nwUCL', 'nwUWL', 'nwLWL', 'nwLCL'];
const MODES = ['database', 'machine'];

const parseJson = (s) => { try { const v = JSON.parse(s); return v && typeof v === 'object' ? v : null; } catch (_e) { return null; } };
const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

/** เฉพาะช่องตัวเลขที่มีค่า */
function pickNumeric(obj) {
  const out = {};
  for (const k of NUM_FIELDS) if (obj && isNum(obj[k])) out[k] = Number(obj[k]);
  return out;
}

/** ค่าที่ใช้จริง = ค่าจาก WGTCHR (หรือสำเนา) แล้วทับด้วยช่องที่ปรับหน้างาน */
function effective(dbRec, site) {
  return { ...(dbRec || {}), ...(site || {}) };
}

async function getMode() {
  try {
    const s = await db.getSettings();
    return MODES.includes(s['spec.source']) ? s['spec.source'] : 'database';
  } catch (_e) {
    return 'database';
  }
}

/** ค่าจาก WGTCHR สด (แล้วอัปเดตสำเนาในเครื่อง) — ต่อไม่ได้ใช้สำเนาล่าสุด */
async function loadDb(code) {
  let row = null;
  try { row = await db.getProductSpecRow(code); } catch (err) { logger.warn(`อ่านสำเนาค่าควบคุมในเครื่องไม่ได้: ${err.message}`); }
  let live = null;
  let error = null;
  if (config.dbWc.enabled) {
    try {
      live = await dbWc.getProduct(code);
      if (live) {
        db.upsertProductSpecDb([{ code: live.ProductCode, group: live.GroupCode, json: JSON.stringify(live) }])
          .catch((err) => logger.warn(`บันทึกสำเนาค่าควบคุม ${code} ไม่ได้: ${err.message}`));
      }
    } catch (err) {
      error = err.message;
    }
  } else {
    error = 'ยังไม่ได้ตั้งค่า DB ตัวที่สอง (WGTCHR)';
  }
  const cached = row && row.db_json ? parseJson(row.db_json) : null;
  return { db: live || cached, fromCache: !live && !!cached, error: live ? null : error, row };
}

/**
 * ค่าควบคุมที่จะใช้กับ Product นี้ตอนกดเริ่มเอกสาร
 * @param {{ scaleId?: number, productCode: string, machine?: {target:number, lo:number, hi:number}|null, mode?: string }} o
 *   machine = ค่าจากโปรแกรมบนเครื่อง ณ ตอนนี้ (cw.limits ของเครื่อง) — null ถ้าไม่ใช่ checkweigher / ยังอ่านไม่ได้
 */
async function resolve({ productCode, machine = null, mode }) {
  const m = mode || await getMode();
  const loaded = await loadDb(productCode);
  const site = loaded.row && loaded.row.site_json ? pickNumeric(parseJson(loaded.row.site_json)) : null;
  const hasSite = !!site && Object.keys(site).length > 0;
  const notes = [];
  if (!loaded.db && loaded.error) notes.push(`ดึงค่าจากฐานข้อมูล WGTCHR ไม่ได้ (${loaded.error}) และยังไม่มีสำเนาในเครื่อง`);
  else if (loaded.fromCache) notes.push('ติดต่อฐานข้อมูล WGTCHR ไม่ได้ — ใช้สำเนาล่าสุดที่เก็บในเครื่อง');

  let spec = effective(loaded.db, hasSite ? site : null);
  let source = hasSite ? 'site' : loaded.fromCache ? 'cache' : loaded.db ? 'database' : 'none';
  let used = 'database';
  if (m === 'machine') {
    const ok = machine && isNum(machine.target) && isNum(machine.lo) && isNum(machine.hi);
    if (ok) {
      // ค่าควบคุมน้ำหนักสุทธิ = ของเครื่อง · ข้อมูลอื่นของ Product (FW, ชื่อแพ็ก, ลูกค้า …) ยังมาจากฐานข้อมูล
      spec = { ...(loaded.db || {}), nwTarget: Number(machine.target), nwUCL: Number(machine.hi), nwLCL: Number(machine.lo), nwUWL: null, nwLWL: null };
      source = 'machine';
      used = 'machine';
    } else {
      notes.push('เครื่องนี้ยังไม่มีค่าควบคุมให้อ่าน (ไม่ใช่ checkweigher หรืออ่านโปรแกรมไม่ได้) — ใช้ค่าจากฐานข้อมูลแทน');
    }
  }
  return {
    mode: m, used, source, spec, notes,
    db: loaded.db, db_cached: loaded.fromCache, site: hasSite ? site : null,
    site_updated_at: loaded.row ? loaded.row.site_updated_at : null, site_updated_by: loaded.row ? loaded.row.site_updated_by : null,
    synced_at: loaded.row ? loaded.row.db_synced_at : null,
    machine: machine || null,
  };
}

/** ตรวจค่าที่ผู้ใช้กรอก: เป็นตัวเลข และ LCL ≤ (LWL) ≤ Target ≤ (UWL) ≤ UCL เมื่อมีครบ */
function validateFields(fields, base) {
  const f = pickNumeric(fields);
  if (!Object.keys(f).length) throw new Error('ไม่มีค่าที่จะบันทึก');
  const merged = { ...pickNumeric(base || {}), ...f };
  for (const p of ['fw', 'nw']) {
    const seq = [['LCL', merged[`${p}LCL`]], ['LWL', merged[`${p}LWL`]], ['Target', merged[`${p}Target`]], ['UWL', merged[`${p}UWL`]], ['UCL', merged[`${p}UCL`]]].filter(([, v]) => v != null);
    for (let i = 1; i < seq.length; i++) {
      if (seq[i - 1][1] > seq[i][1]) throw new Error(`${p.toUpperCase()}: ค่า ${seq[i - 1][0]} (${seq[i - 1][1]}) ต้องไม่มากกว่า ${seq[i][0]} (${seq[i][1]}) — ลำดับต้องเป็น LCL ≤ LWL ≤ Target ≤ UWL ≤ UCL`);
    }
  }
  return f;
}

/** บันทึกค่าที่ปรับหน้างานของ Product (เฉพาะช่องที่ส่งมา; ช่องว่าง = ไม่ปรับ) */
async function saveSite(code, fields, by) {
  const loaded = await loadDb(code);
  const f = validateFields(fields, loaded.db);
  const prev = loaded.row && loaded.row.site_json ? pickNumeric(parseJson(loaded.row.site_json)) : {};
  const next = { ...prev, ...f };
  await db.saveProductSpecSite(code, loaded.db ? loaded.db.GroupCode : null, JSON.stringify(next), by || null);
  return next;
}

async function clearSite(code) {
  await db.clearProductSpecSite(code);
}

/** ดึงรหัสสินค้า + ค่าควบคุมทั้งหมดจาก WGTCHR มาเก็บสำเนาในเครื่อง (ค่าที่ปรับหน้างานไม่ถูกแตะ) */
async function syncFromWgtchr({ group = null } = {}) {
  if (!config.dbWc.enabled) throw new Error('ยังไม่ได้ตั้งค่า DB ตัวที่สอง (DB_SERVER_WC / DB_DATABASE_WC)');
  const t0 = Date.now();
  const all = group ? await dbWc.getProductsByGroup(group) : await dbWc.getAllProducts();
  const rows = all.filter((r) => r.ProductCode).map((r) => ({ code: String(r.ProductCode).trim(), group: r.GroupCode ?? null, json: JSON.stringify(r) }));
  let done = 0;
  for (let i = 0; i < rows.length; i += 500) done += await db.upsertProductSpecDb(rows.slice(i, i + 500));
  return { count: done, took_ms: Date.now() - t0 };
}

/** รายการจากสำเนาในเครื่อง (ใช้แทนเมื่อต่อ WGTCHR ไม่ได้) — มีค่าที่ปรับหน้างานทับแล้ว */
function localRecord(row) {
  const dbRec = parseJson(row.db_json) || { ProductCode: row.product_code, GroupCode: row.group_code };
  const site = row.site_json ? pickNumeric(parseJson(row.site_json)) : null;
  return effective(dbRec, site);
}

module.exports = { NUM_FIELDS, getMode, resolve, saveSite, clearSite, syncFromWgtchr, effective, pickNumeric, parseJson, localRecord };
