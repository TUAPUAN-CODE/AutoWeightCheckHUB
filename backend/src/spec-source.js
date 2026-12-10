'use strict';

/**
 * spec-source.js — ค่าควบคุม (Spec: Target / UCL / UWL / LWL / LCL ของ FW และ NW) ที่ใช้ตอนกด "เริ่มเอกสาร"
 *
 * ลำดับตอนกดเริ่มเอกสาร (หน้าต่างเริ่มเอกสารแสดงค่าให้ดูก่อนกดเริ่ม):
 *   1) ค่าจากฐานข้อมูลก่อน (ค่าที่ปรับหน้างาน ทับ ค่าจาก ITC.SCC.IVDB.WGTCHR)
 *   2) ถ้าฐานข้อมูลไม่มีค่า (Target / LCL / UCL ไม่ครบ) → พนักงานเลือก 1 ใน 2:
 *        'machine' — ดึงจากเครื่อง (Target / Lo / Hi / HiHi ของโปรแกรมบน checkweigher ณ ตอนกดเริ่ม)
 *        'manual'  — พนักงานหน้างานกรอกเอง (LCL, UCL, Target, Max Net Weight)
 *      ส่งมาเป็น `choice` ตอน POST /api/sessions/start
 * ค่าที่ควบคุมของน้ำหนักสุทธิ: LCL, UCL, Target, Max Net Weight
 *   ค่าเกิน UCL แต่ไม่เกิน Max Net Weight ยังถือว่าอยู่ใน Spec (เพดานผ่านจริง = Max ถ้ามี ไม่งั้น UCL → effectiveUpper)
 *
 * (ตัวสวิตช์เดิม Settings 'spec.source' = 'machine' ยังใช้ได้: บังคับใช้ค่าจากเครื่องเสมอ · ค่าเริ่มต้น 'database')
 *
 * สำเนาของรหัสสินค้า + ค่าควบคุมจาก WGTCHR เก็บในเครื่อง (ตาราง ProductSpecs.db_json) ทุกครั้งที่ดึงสด / กดซิงก์ —
 * ต่อ WGTCHR ไม่ได้ก็ยังเริ่มเอกสารได้จากสำเนาล่าสุด · ค่าที่ผู้ใช้ปรับที่หน้าเว็บเก็บแยก (site_json) ทับเฉพาะช่องที่แก้
 * ไม่มีการเขียนอะไรกลับไปที่ WGTCHR (อ่านอย่างเดียว)
 */

const config = require('./config');
const db = require('./db');
const dbWc = require('./db-wc');
const logger = require('./logger');

const NUM_FIELDS = ['fwTarget', 'fwUCL', 'fwUWL', 'fwLWL', 'fwLCL', 'nwTarget', 'nwUCL', 'nwUWL', 'nwLWL', 'nwLCL', 'nwMax'];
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

/** ค่าควบคุมน้ำหนักสุทธิครบพอเริ่มเอกสาร = มี Target, LCL, UCL (Max ไม่บังคับ) */
function hasNwSpec(sp) {
  return !!sp && isNum(sp.nwTarget) && isNum(sp.nwLCL) && isNum(sp.nwUCL);
}

/** เพดานน้ำหนักที่ยังผ่าน = Max Net Weight (ถ้ามีและไม่ต่ำกว่า UCL) ไม่งั้น UCL */
function effectiveUpper(sp) {
  if (!sp || !isNum(sp.nwUCL)) return null;
  const ucl = Number(sp.nwUCL);
  return isNum(sp.nwMax) && Number(sp.nwMax) > ucl ? Number(sp.nwMax) : ucl;
}

/** ค่าจากโปรแกรมบนเครื่อง → ช่องของ spec (Hi→UCL, Lo→LCL) · ไม่ครบ = null
 *  Max Net Weight ไม่ดึงจากเครื่อง (HiHi ของเครื่องความหมายไม่ยืนยัน) — ว่างไว้ = ใช้ UCL เป็นเพดาน */
function fromMachine(machine) {
  const ok = machine && isNum(machine.target) && isNum(machine.lo) && isNum(machine.hi);
  if (!ok) return null;
  return {
    nwTarget: Number(machine.target), nwUCL: Number(machine.hi), nwLCL: Number(machine.lo),
    nwMax: null,
    nwUWL: null, nwLWL: null,
  };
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
  const machineSpec = fromMachine(machine);
  if (m === 'machine') {
    if (machineSpec) {
      // ค่าควบคุมน้ำหนักสุทธิ = ของเครื่อง · ข้อมูลอื่นของ Product (FW, ชื่อแพ็ก, ลูกค้า …) ยังมาจากฐานข้อมูล
      spec = { ...(loaded.db || {}), ...machineSpec };
      source = 'machine';
      used = 'machine';
    } else {
      notes.push('เครื่องนี้ยังไม่มีค่าควบคุมให้อ่าน (ไม่ใช่ checkweigher หรืออ่านโปรแกรมไม่ได้) — ใช้ค่าจากฐานข้อมูลแทน');
    }
  }
  const complete = hasNwSpec(spec);
  // ค่าจากฐานข้อมูล (รวมค่าที่ปรับหน้างาน) แยกจากค่าที่จะใช้ — ให้ Dropdown ในหน้าเริ่มเอกสารแสดงค่าของแต่ละที่มาได้ครบ
  const dbSpec = effective(loaded.db, hasSite ? site : null);
  const dbComplete = hasNwSpec(dbSpec);
  const pickNw = (o) => (o ? { nwLCL: o.nwLCL ?? null, nwTarget: o.nwTarget ?? null, nwUCL: o.nwUCL ?? null, nwMax: o.nwMax ?? null } : null);
  // ที่มาเริ่มต้นของ Dropdown: ฐานข้อมูลถ้ามีค่าครบ · โหมดบังคับ 'machine' และเครื่องมีค่า → เครื่องชั่ง · ไม่งั้นว่าง (ให้พนักงานเลือกเอง)
  const defaultSource = m === 'machine' && machineSpec ? 'machine' : dbComplete ? 'database' : null;
  return {
    mode: m, used, source, spec, notes,
    // ฐานข้อมูลไม่มีค่า (และยังไม่ได้ปรับหน้างาน) → พนักงานต้องเลือกที่มา: เครื่องชั่ง / คีย์เอง
    needs_choice: !complete,
    default_source: defaultSource,
    // ทุกที่มาที่เลือกได้ในหน้าเริ่มเอกสาร (Dropdown): ระบบ(ฐานข้อมูล) · เครื่องชั่ง · คีย์เอง
    choices: [
      { id: 'database', available: dbComplete, values: dbComplete ? pickNw(dbSpec) : null, origin: hasSite ? 'site' : loaded.fromCache ? 'cache' : 'database' },
      { id: 'machine', available: !!machineSpec, values: pickNw(machineSpec) },
      { id: 'manual', available: true, values: null },
    ],
    effective_upper: effectiveUpper(spec),
    db: loaded.db, db_cached: loaded.fromCache, site: hasSite ? site : null,
    site_updated_at: loaded.row ? loaded.row.site_updated_at : null, site_updated_by: loaded.row ? loaded.row.site_updated_by : null,
    synced_at: loaded.row ? loaded.row.db_synced_at : null,
    machine: machine || null,
  };
}

/**
 * ค่าควบคุมที่พนักงานเลือกเองตอนเริ่มเอกสาร (ใช้เมื่อฐานข้อมูลไม่มีค่า)
 * @param {{source:'machine'|'manual', values?:object}} choice
 * @returns {{spec:object, source:string}} spec = ข้อมูลของ Product จากฐานข้อมูล (ถ้ามี) + ค่าควบคุมน้ำหนักสุทธิตามที่เลือก
 */
async function fromChoice({ productCode, choice, machine = null }) {
  const loaded = await loadDb(productCode);
  const base = { ...(loaded.db || {}) };
  let nw;
  if (choice.source === 'machine') {
    nw = fromMachine(machine);
    if (!nw) throw new Error('ดึงค่าจากเครื่องไม่ได้ (ไม่ใช่ checkweigher หรืออ่านโปรแกรมจากเครื่องไม่ได้) — กรุณากรอกค่าเอง');
  } else if (choice.source === 'manual') {
    const v = choice.values || {};
    for (const k of ['nwLCL', 'nwUCL', 'nwTarget']) {
      if (!isNum(v[k])) throw new Error(`กรุณากรอก ${{ nwLCL: 'LCL', nwUCL: 'UCL', nwTarget: 'Target' }[k]} ให้เป็นตัวเลข`);
    }
    nw = { nwLCL: Number(v.nwLCL), nwUCL: Number(v.nwUCL), nwTarget: Number(v.nwTarget), nwMax: isNum(v.nwMax) ? Number(v.nwMax) : null, nwUWL: null, nwLWL: null };
  } else {
    throw new Error('ที่มาของค่าควบคุมไม่ถูกต้อง (ต้องเป็น database, machine หรือ manual)');
  }
  validateFields(nw, null);
  return { spec: { ...base, ...nw }, source: choice.source };
}

/** ตรวจค่าที่ผู้ใช้กรอก: เป็นตัวเลข และ LCL ≤ (LWL) ≤ Target ≤ (UWL) ≤ UCL ≤ (Max Net Weight) เมื่อมีครบ */
function validateFields(fields, base) {
  const f = pickNumeric(fields);
  if (!Object.keys(f).length) throw new Error('ไม่มีค่าที่จะบันทึก');
  const merged = { ...pickNumeric(base || {}), ...f };
  for (const p of ['fw', 'nw']) {
    const seq = [['LCL', merged[`${p}LCL`]], ['LWL', merged[`${p}LWL`]], ['Target', merged[`${p}Target`]], ['UWL', merged[`${p}UWL`]], ['UCL', merged[`${p}UCL`]],
      ...(p === 'nw' ? [['Max Net Weight', merged.nwMax]] : [])].filter(([, v]) => v != null);
    for (let i = 1; i < seq.length; i++) {
      if (seq[i - 1][1] > seq[i][1]) throw new Error(`${p.toUpperCase()}: ค่า ${seq[i - 1][0]} (${seq[i - 1][1]}) ต้องไม่มากกว่า ${seq[i][0]} (${seq[i][1]}) — ลำดับต้องเป็น LCL ≤ LWL ≤ Target ≤ UWL ≤ UCL ≤ Max Net Weight`);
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

module.exports = { NUM_FIELDS, getMode, resolve, fromChoice, fromMachine, hasNwSpec, effectiveUpper, saveSite, clearSite, syncFromWgtchr, effective, pickNumeric, parseJson, localRecord };
