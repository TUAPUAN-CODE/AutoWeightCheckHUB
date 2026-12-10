/* start-spec.js — ค่าควบคุม (Spec) ที่แสดงในหน้าต่าง "เริ่มเอกสาร" ก่อนพนักงานกดเริ่ม (ใช้ร่วมกันทั้ง Monitor และ Dashboard)
 *
 * Dropdown "ที่มาของค่าควบคุม" เลือกได้ 3 แบบ — เลือกแล้วพื้นที่ด้านล่างแสดง LCL / Target / UCL / Max Net Weight ที่จะได้ทันที
 *   - ระบบ (ฐานข้อมูล)  : ค่าจากฐานข้อมูล WGTCHR (ค่าที่ปรับหน้างานทับได้) — เป็นค่าเริ่มต้นเมื่อฐานข้อมูลมีค่าครบ
 *   - เครื่องชั่ง        : ค่าโปรแกรมบน checkweigher (เครื่องที่ไม่มีค่าให้อ่านจะเลือกไม่ได้)
 *   - คีย์เอง           : พนักงานหน้างานกรอก LCL, UCL, Target, Max Net Weight (Max ไม่บังคับ)
 *   ฐานข้อมูลไม่มีค่า → Dropdown ว่างไว้ ต้องเลือกก่อนเริ่มเอกสาร
 *   ค่าที่เกิน UCL แต่ไม่เกิน Max Net Weight ยังนับว่าอยู่ใน Spec
 *
 * ใช้งาน:
 *   const ss = StartSpec.create({ box, api, getScaleId: () => id, getUpdatedBy: () => name });
 *   await ss.refresh(productCode);           // เรียกเมื่อ Product Code เปลี่ยน
 *   const r = ss.validate();                 // { ok, error, specChoice }  specChoice = {source, values?} ส่งไปกับ POST /api/sessions/start
 *   ss.reset();                              // ล้างตอนเปิดหน้าต่างใหม่
 */
(function (global) {
  'use strict';

  const SRC_TH = { site: 'ค่าที่ปรับหน้างาน', database: 'ฐานข้อมูล WGTCHR', cache: 'สำเนาในเครื่อง (ต่อ WGTCHR ไม่ได้)', machine: 'ค่าจากเครื่อง', none: '—' };
  const NW_FIELDS = [['LCL', 'nwLCL'], ['Target', 'nwTarget'], ['UCL', 'nwUCL'], ['Max Net Weight', 'nwMax']];
  const EDIT_FIELDS = [['Target', 'nwTarget'], ['LCL', 'nwLCL'], ['LWL', 'nwLWL'], ['UWL', 'nwUWL'], ['UCL', 'nwUCL'], ['Max NW', 'nwMax']];

  const esc = (t) => String(t == null ? '' : t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
  const fmt = (v) => (isNum(v) ? String(Number(v)) : '–');

  function injectCss() {
    if (document.getElementById('ss-css')) return;
    const st = document.createElement('style');
    st.id = 'ss-css';
    st.textContent = `
.ss-box{margin-top:14px;padding:10px 12px;border:1px solid var(--hairline,#d8dde3);border-radius:12px;background:var(--surface-2,#f6f8fa);font-size:13px;line-height:1.55}
.ss-head{display:flex;align-items:flex-start;gap:10px;justify-content:space-between}
.ss-title{font-weight:700}
.ss-sub{color:var(--ink-3,#6b7580);font-size:12px}
.ss-grid{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:8px}
.ss-cell{background:var(--surface,#fff);border:1px solid var(--hairline,#d8dde3);border-radius:10px;padding:6px 8px;text-align:center}
.ss-cell .k{display:block;font-size:11px;color:var(--ink-3,#6b7580)}
.ss-cell .v{display:block;font-size:17px;font-weight:700;font-variant-numeric:tabular-nums}
.ss-cell.max{border-color:var(--ok,#2e9e5b)}
.ss-note{margin-top:6px;font-size:12px;color:var(--ink-3,#6b7580)}
.ss-warn{color:var(--caution,#b7791f)}
.ss-src{display:flex;align-items:center;gap:8px;margin-top:2px}
.ss-src select{flex:1;min-width:0;padding:6px 8px;font-size:14px;font-weight:600}
.ss-area{margin-top:8px;padding:8px 10px;border:1px dashed var(--hairline,#d8dde3);border-radius:10px;background:var(--surface,#fff)}
.ss-area .ss-lab{font-size:12px;color:var(--ink-3,#6b7580)}
.ss-opt{display:block;margin-top:8px;padding:8px 10px;border:1px solid var(--hairline,#d8dde3);border-radius:10px;background:var(--surface,#fff);cursor:pointer}
.ss-opt.disabled{opacity:.55;cursor:not-allowed}
.ss-opt.sel{border-color:var(--blue-500,#2f6fed);box-shadow:0 0 0 1px var(--blue-500,#2f6fed) inset}
.ss-opt input[type=radio]{margin-right:6px}
.ss-form{display:grid;grid-template-columns:repeat(4,1fr);gap:8px;margin-top:8px}
.ss-form label,.ss-edit label{display:block;font-size:11px;color:var(--ink-3,#6b7580);margin:0}
.ss-form input,.ss-edit input{width:100%;box-sizing:border-box}
.ss-edit{margin-top:10px}
.ss-edit .g{display:grid;grid-template-columns:repeat(6,1fr);gap:8px}
.ss-row{display:flex;gap:8px;margin-top:8px;flex-wrap:wrap}
.ss-err{color:var(--bad,#d23a31);margin-top:6px;font-size:12px}
@media (max-width:520px){.ss-grid,.ss-form{grid-template-columns:repeat(2,1fr)}.ss-edit .g{grid-template-columns:repeat(3,1fr)}}
`;
    document.head.appendChild(st);
  }

  function create({ box, api, getScaleId, getUpdatedBy }) {
    injectCss();
    let info = null;        // ผลจาก /api/specs/resolve
    let code = '';
    let pick = null;        // 'machine' | 'manual' (เมื่อฐานข้อมูลไม่มีค่า)
    let manual = {};        // ค่าที่พนักงานกรอกเอง (คงไว้ตอนวาดใหม่)
    let editOpen = false;
    let seq = 0;
    let localErr = '';
    let loadErr = '';

    function cells(sp) {
      return `<div class="ss-grid">${NW_FIELDS.map(([lab, k]) =>
        `<div class="ss-cell${k === 'nwMax' ? ' max' : ''}"><span class="k">${lab}</span><span class="v">${fmt(sp && sp[k])}</span></div>`).join('')}</div>`;
    }

    function noteFor(sp) {
      const hasMax = isNum(sp && sp.nwMax) && Number(sp.nwMax) > Number(sp.nwUCL);
      const extra = (isNum(sp && sp.nwLWL) || isNum(sp && sp.nwUWL)) ? ` · LWL ${fmt(sp.nwLWL)} / UWL ${fmt(sp.nwUWL)}` : '';
      return `<div class="ss-note">${hasMax
        ? `น้ำหนักที่เกิน UCL แต่ไม่เกิน ${fmt(sp.nwMax)} g ยังนับว่าอยู่ใน Spec`
        : 'ไม่มี Max Net Weight — ใช้ UCL เป็นเพดาน'}${extra}</div>`;
    }

    function choice(id) { return ((info && info.choices) || []).find((c) => c.id === id) || { id, available: false, values: null }; }

    function optLabel(id) {
      const c = choice(id);
      const base = { database: 'ระบบ (ฐานข้อมูล)', machine: 'เครื่องชั่ง', manual: 'คีย์เอง' }[id];
      return base + (c.available ? '' : ' — ไม่มีค่า');
    }

    function manualValues() {
      const o = {};
      for (const k of ['nwLCL', 'nwTarget', 'nwUCL', 'nwMax']) o[k] = isNum(manual[k]) ? Number(manual[k]) : null;
      return o;
    }

    function areaHtml() {
      if (!pick) {
        return `<div class="ss-area" data-ss="area"><div class="ss-lab">ยังไม่ได้เลือกที่มา</div>
          <div class="ss-note ss-warn">${info.choices && !choice('database').available ? 'ฐานข้อมูลไม่มีค่าควบคุมของรหัสนี้ — ' : ''}เลือกที่มาของค่าควบคุมจาก Dropdown ด้านบนก่อนกดเริ่มเอกสาร</div></div>`;
      }
      if (pick === 'database') {
        const c = choice('database'), sp = c.values || {};
        const full = info.spec && info.used === 'database' ? info.spec : null;
        return `<div class="ss-area" data-ss="area">
          <div class="ss-head"><div class="ss-lab">ค่าควบคุมที่จะได้ · ${esc(SRC_TH[c.origin || 'database'] || 'ฐานข้อมูล')}</div>
            <button type="button" class="btn small" data-ss="editBtn" style="white-space:nowrap;">แก้ไขค่านี้</button></div>
          ${cells(sp)}${noteFor(full || sp)}
          <div class="ss-edit" data-ss="edit" style="display:${editOpen ? '' : 'none'}">
            <div class="g">${EDIT_FIELDS.map(([lab, k]) => {
              const sv = info.site ? info.site[k] : null, dv = info.db ? info.db[k] : null;
              return `<div><label>${lab}</label><input type="number" step="any" data-sk="${k}" value="${esc(sv != null ? sv : (dv != null ? dv : ''))}"></div>`;
            }).join('')}</div>
            <div class="ss-note">ค่าที่แก้เก็บในเครื่อง (ไม่เขียนกลับ WGTCHR) ใช้กับรหัสนี้ต่อไปจนกว่าจะล้าง · ช่องที่ไม่แก้ใช้ค่าจากฐานข้อมูล</div>
            <div class="ss-row">
              <button type="button" class="btn small primary" data-ss="save">บันทึกค่าที่แก้</button>
              ${info.site ? '<button type="button" class="btn small" data-ss="clear">ล้างค่าที่แก้ (ใช้ค่าจากฐานข้อมูล)</button>' : ''}
            </div>
          </div></div>`;
      }
      if (pick === 'machine') {
        const c = choice('machine');
        return `<div class="ss-area" data-ss="area"><div class="ss-lab">ค่าควบคุมที่จะได้ · ค่าโปรแกรมบนเครื่องชั่งขณะนี้</div>
          ${cells(c.values)}
          ${isNum(c.values && c.values.nwMax) ? '' : '<div class="ss-note">เครื่องไม่มีค่า Max Net Weight — ใช้ UCL เป็นเพดาน</div>'}</div>`;
      }
      // manual
      return `<div class="ss-area" data-ss="area"><div class="ss-lab">กรอกค่าควบคุมเอง (ช่องที่มี * ต้องกรอก)</div>
        <div class="ss-form">
          ${[['LCL', 'nwLCL', true], ['UCL', 'nwUCL', true], ['Target', 'nwTarget', true], ['Max Net Weight', 'nwMax', false]].map(([lab, k, req]) =>
            `<div><label>${lab}${req ? ' *' : ' (ถ้ามี)'}</label><input type="number" step="any" inputmode="decimal" data-mk="${k}" value="${esc(manual[k] == null ? '' : manual[k])}"></div>`).join('')}
        </div>
        <div class="ss-lab" style="margin-top:8px;">ค่าควบคุมที่จะได้</div>
        <div data-ss="mcells">${cells(manualValues())}</div></div>`;
    }

    function render() {
      box.style.display = '';
      box.className = 'ss-box';
      if (!info) {
        // ยังไม่มีรหัสสินค้า / กำลังโหลด / โหลดไม่ได้ → แสดงกล่องไว้ตลอด (Dropdown ยังกดไม่ได้) ให้พนักงานเห็นว่ามีขั้นตอนนี้
        const msg = loadErr ? `โหลดค่าควบคุมของรหัสนี้ไม่ได้ — ${esc(loadErr)}` : (code ? 'กำลังโหลดค่าควบคุม…' : 'เลือก Product Code ก่อน — จะแสดงค่าควบคุม (LCL · Target · UCL · Max Net Weight) ของแต่ละที่มาให้เลือก');
        box.innerHTML = `
          <div class="ss-head"><div><span class="ss-title">ที่มาของค่าควบคุม</span>
            <span class="ss-sub">LCL · Target · UCL · Max Net Weight</span></div></div>
          <div class="ss-src"><select data-ss="src" disabled aria-label="ที่มาของค่าควบคุม"><option>— ระบบ / เครื่องชั่ง / คีย์เอง —</option></select></div>
          <div class="ss-area" data-ss="area"><div class="ss-note${loadErr ? ' ss-warn' : ''}">${msg}</div></div>`;
        return;
      }
      const notes = (info.notes || []).map((n) => `<div class="ss-note ss-warn">${esc(n)}</div>`).join('');
      const ids = ['database', 'machine', 'manual'];
      box.innerHTML = `
        <div class="ss-head"><div><span class="ss-title">ที่มาของค่าควบคุม</span>
          <span class="ss-sub">LCL · Target · UCL · Max Net Weight</span></div></div>
        <div class="ss-src"><select data-ss="src" aria-label="ที่มาของค่าควบคุม">
          ${pick ? '' : '<option value="" selected>— เลือกที่มา —</option>'}
          ${ids.map((id) => `<option value="${id}"${choice(id).available ? '' : ' disabled'}${pick === id ? ' selected' : ''}>${esc(optLabel(id))}</option>`).join('')}
        </select></div>
        ${areaHtml()}${notes}
        <div class="ss-err" data-ss="err">${esc(localErr)}</div>`;
    }

    function refreshManualCells() {
      const m = box.querySelector('[data-ss="mcells"]');
      if (m) m.innerHTML = cells(manualValues());
    }

    box.addEventListener('click', async (ev) => {
      const t = ev.target.closest('[data-ss]');
      if (!t) return;
      const act = t.dataset.ss;
      if (act === 'editBtn') { editOpen = !editOpen; render(); return; }
      if (act === 'save') await saveSite();
      if (act === 'clear') await clearSite();
    });
    box.addEventListener('change', (ev) => {
      if (ev.target.dataset && ev.target.dataset.ss === 'src') { pick = ev.target.value || null; localErr = ''; editOpen = false; collectManual(); render(); }
    });
    box.addEventListener('input', (ev) => {
      if (ev.target.dataset && ev.target.dataset.mk) { manual[ev.target.dataset.mk] = ev.target.value; refreshManualCells(); }
    });

    function collectManual() {
      box.querySelectorAll('input[data-mk]').forEach((el) => { manual[el.dataset.mk] = el.value; });
    }

    async function saveSite() {
      const fields = {};
      box.querySelectorAll('.ss-edit input[data-sk]').forEach((el) => {
        if (el.value === '') return;
        const k = el.dataset.sk, dbv = (info.db || {})[k], hadSite = info.site && info.site[k] != null;
        if (hadSite || dbv == null || Number(el.value) !== Number(dbv)) fields[k] = Number(el.value);
      });
      if (!Object.keys(fields).length) { localErr = 'ยังไม่ได้แก้ค่าไหน'; render(); return; }
      try {
        await api('/api/specs/product', { method: 'PUT', body: JSON.stringify({ code, fields, updatedBy: getUpdatedBy ? getUpdatedBy() : '' }) });
        editOpen = false; localErr = '';
        await refresh(code);
      } catch (e) { localErr = e.message; render(); }
    }

    async function clearSite() {
      try {
        await api(`/api/specs/product?code=${encodeURIComponent(code)}`, { method: 'DELETE' });
        editOpen = false; localErr = '';
        await refresh(code);
      } catch (e) { localErr = e.message; render(); }
    }

    async function refresh(productCode) {
      const c = String(productCode || '').trim();
      const sameCode = c === code;
      code = c;
      const scaleId = getScaleId();
      loadErr = '';
      if (!c || scaleId == null) { info = null; render(); return; }
      if (!sameCode) { pick = null; manual = {}; editOpen = false; localErr = ''; }
      const my = ++seq;
      try {
        const r = await api(`/api/specs/resolve?scaleId=${scaleId}&productCode=${encodeURIComponent(c)}`);
        if (my !== seq) return;
        info = r;
        // ค่าเริ่มต้นของ Dropdown (ครั้งแรกของรหัสนี้) · เลือกไว้แล้วแต่ที่มานั้นใช้ไม่ได้อีก → ล้างให้เลือกใหม่
        if (!pick || !choice(pick).available) pick = pick === 'manual' ? 'manual' : (r.default_source || null);
      } catch (e) {
        if (my !== seq) return;
        info = null; loadErr = e && e.message ? e.message : 'ติดต่อเซิร์ฟเวอร์ไม่ได้';
      }
      render();
    }

    /** ตรวจก่อนกดเริ่ม: ต้องเลือกที่มาใน Dropdown และมีค่าครบ */
    function validate() {
      if (!info) return { ok: false, error: 'ยังโหลดค่าควบคุมของรหัสนี้ไม่ได้ — ตรวจ Product Code แล้วลองใหม่' };
      if (!pick) return { ok: false, error: 'กรุณาเลือกที่มาของค่าควบคุม (ระบบ / เครื่องชั่ง / คีย์เอง) ก่อนเริ่มเอกสาร' };
      if (pick === 'database') return choice('database').available ? { ok: true, specChoice: { source: 'database' } } : fail('ระบบ (ฐานข้อมูล) ยังไม่มีค่าควบคุมของรหัสนี้');
      if (pick === 'machine') return choice('machine').available ? { ok: true, specChoice: { source: 'machine' } } : fail('เครื่องนี้ไม่มีค่าควบคุมให้อ่าน');
      collectManual();
      const v = {};
      for (const [lab, k, req] of [['LCL', 'nwLCL', true], ['UCL', 'nwUCL', true], ['Target', 'nwTarget', true], ['Max Net Weight', 'nwMax', false]]) {
        if (!isNum(manual[k])) { if (req) return fail(`กรุณากรอก ${lab}`); continue; }
        v[k] = Number(manual[k]);
      }
      if (!(v.nwLCL <= v.nwTarget && v.nwTarget <= v.nwUCL)) return fail('ต้องเป็น LCL ≤ Target ≤ UCL');
      if (v.nwMax != null && v.nwMax < v.nwUCL) return fail('Max Net Weight ต้องไม่น้อยกว่า UCL');
      return { ok: true, specChoice: { source: 'manual', values: v } };
    }
    function fail(msg) { return { ok: false, error: msg }; }   // caller แสดงข้อความ (ไม่ซ้ำในกล่อง)

    function reset() { info = null; loadErr = ''; code = ''; pick = null; manual = {}; editOpen = false; localErr = ''; seq++; render(); }

    return { refresh, validate, reset, get info() { return info; } };
  }

  global.StartSpec = { create };
})(window);
