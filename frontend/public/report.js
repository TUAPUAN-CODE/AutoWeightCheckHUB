/**
 * report.js — ใบ "WEIGHT CHECK RECORD" (F3QCPFB8-1) พิมพ์ / Export PDF ผ่าน window.print()
 *
 * เรียกใช้: window.openWeightCheckReport(opts) — เปิดหน้าต่างใหม่ แล้วคำนวณ/วาดใบในหน้าต่างนั้นเอง
 * (ฝังข้อมูลน้ำหนักทั้งเอกสารไว้ในหน้า จะได้กด "ตัด Ghost weight" / แก้ช่วงตัด แล้วตัวเลขทั้งใบเปลี่ยนทันที)
 *
 * รูปแบบใบ:
 *  - ช่องเวลา 8 ช่องต่อแผ่น = ชั่วโมงละช่อง นับจากเวลาเริ่มเอกสาร (09:41–10:41, 10:41–11:41, …) เกิน 8 ชม. ขึ้นแผ่นใหม่
 *  - แต่ละช่อง: N = จำนวนชิ้น, AVG. = น้ำหนักเฉลี่ย, R = ต่ำสุด–สูงสุด ในชั่วโมงนั้น
 *  - ส่วนล่าง NET WEIGHT (g): การกระจายของ (น้ำหนัก − Target) ทีละ 0.5 g ตั้งแต่ >10 ถึง <-5 + เส้นแดงที่ UCL / LCL
 *    ช่องละ: จำนวนชิ้น + แท่ง, F/L = เวลาชิ้นแรก/ชิ้นสุดท้ายของชั่วโมงนั้น
 *  - CHECK LIST / REMARK รายชั่วโมง: คลิกพิมพ์ในใบได้ก่อนพิมพ์ (ปุ่ม "PASS ทุกช่องที่มีข้อมูล")
 */
(function () {
  function escAttr(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /** เวลา (string จาก backend แบบไม่มีโซน / Date / ms) → ms ตามเวลาเครื่อง */
  function toMs(v) {
    if (v == null) return NaN;
    if (typeof v === 'number') return v;
    const t = new Date(v).getTime();
    return t;
  }

  /**
   * opts:
   *   productCode, groupCode, packageSize, packageName, customerLabel, lineLabel, inspectorName,
   *   nwTarget, nwUcl, nwUwl, nwLwl, nwLcl, nwMax (Max NW ถ้ามี),
   *   rows: [{weight, time_stamp}]  (น้ำหนักทั้งเอกสาร พร้อมเวลา) — หรือ values: number[] แบบเดิม (ไม่มีเวลา → ช่องเดียว)
   *   startTime, endTime (เวลาเริ่ม/หยุดเอกสาร), dateStr, rangeLabel, docLabel, remark, formCode
   */
  function buildWeightCheckReportHtml(opts) {
    const rows = Array.isArray(opts.rows) && opts.rows.length
      ? opts.rows.map((r) => [toMs(r.time_stamp), Number(r.weight)]).filter((r) => Number.isFinite(r[0]) && Number.isFinite(r[1]))
      : (opts.values || []).filter(Number.isFinite).map((w) => [NaN, Number(w)]);
    const data = {
      productCode: opts.productCode || '-', groupCode: opts.groupCode || '-',
      sizeLabel: [opts.packageSize, opts.packageName].filter(Boolean).join(' — ') || '-',
      customerLabel: opts.customerLabel || '-', lineLabel: opts.lineLabel || '-', inspectorName: opts.inspectorName || '',
      nwTarget: opts.nwTarget == null ? null : Number(opts.nwTarget), nwUcl: opts.nwUcl == null ? null : Number(opts.nwUcl),
      nwUwl: opts.nwUwl == null ? null : Number(opts.nwUwl), nwLwl: opts.nwLwl == null ? null : Number(opts.nwLwl),
      nwLcl: opts.nwLcl == null ? null : Number(opts.nwLcl), nwMax: opts.nwMax == null ? null : Number(opts.nwMax),
      startTime: toMs(opts.startTime), endTime: toMs(opts.endTime),
      dateStr: opts.dateStr || '-', rangeLabel: opts.rangeLabel || '-', remark: (opts.remark || '').trim(), formCode: opts.formCode || '',
      docKey: String(opts.docLabel || opts.rangeLabel || ''),
      rows,
    };
    const json = JSON.stringify(data).replace(/</g, '\\u003c');

    return `<!doctype html><html lang="th"><head><meta charset="utf-8">
<title>WEIGHT CHECK RECORD - i-Tail Corporation ${escAttr(data.formCode)}</title>
<style>
  :root{ --navy:#191970; --shade:#F0F8FF; --red:#e0525c; --page-bg:#e9ebf2; --muted:#6b7394; }
  *{box-sizing:border-box;}
  body{ margin:0; padding:20px; background:var(--page-bg); font-family:"Courier New","Consolas",ui-monospace,monospace; color:var(--navy); }
  .toolbar{ max-width:1900px; margin:0 auto 12px auto; display:flex; flex-wrap:wrap; align-items:center; justify-content:flex-end; gap:10px 14px;
    background:#fff; border:1.5px solid var(--navy); border-radius:6px; padding:10px 14px; }
  .toolbar .grow{ flex:1; }
  .toolbar button{ font-family:inherit; font-size:13px; padding:7px 14px; border:1.5px solid var(--navy); background:#fff; color:var(--navy); border-radius:4px; cursor:pointer; font-weight:bold; }
  .toolbar button:hover, .toolbar button.primary{ background:var(--navy); color:#fff; }
  .toolbar label{ display:flex; align-items:center; gap:6px; font-size:13px; font-weight:bold; }
  .toolbar input[type=text], .toolbar input[type=number]{ font-family:inherit; font-size:13px; padding:5px 8px; border:1.5px solid var(--navy); border-radius:4px; color:var(--navy); }
  .toolbar input#inspInput{ width:200px; }
  .toolbar input[type=number]{ width:84px; }
  .ghost{ display:flex; flex-wrap:wrap; align-items:center; gap:6px 10px; padding:4px 10px; border:1.5px dashed #c0392b; border-radius:6px; }
  .ghost .hint{ font-size:12px; font-weight:normal; color:#7a1f1f; }
  .ghost.on{ background:#fff3f3; }
  .sheet-wrap{ width:max-content; max-width:100%; margin:0 auto 18px auto; overflow-x:auto; background:#fff; box-shadow:0 2px 14px rgba(25,25,112,0.18); padding:14px; }
  table.form{ border-collapse:collapse; width:1812px; table-layout:fixed; }
  table.form col.c-major{ width:164px; } table.form col.c-box{ width:84px; } table.form col.c-scale{ width:44px; }
  table.form col.c-n{ width:44px; } table.form col.c-avg{ width:62px; } table.form col.c-r{ width:84px; }
  td.cell{ border:1px solid var(--navy); padding:2px 5px; font-size:12.5px; line-height:1.2; vertical-align:middle; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .bold{ font-weight:700; } .shaded{ background:var(--shade); }
  tr.titlebar td.titlecell{ border:2px solid var(--navy); font-size:21px; font-weight:700; letter-spacing:0.5px; padding:10px 14px; white-space:normal; }
  tr.titlebar td.titlecenter{ text-align:center; }
  tr.addrrow td.addrcell{ border:1px solid var(--navy); border-top:none; font-size:13px; font-weight:700; padding:5px 10px; white-space:normal; }
  .chkbox{ display:inline-block; width:15px; height:15px; border:2px solid var(--navy); text-align:center; line-height:13px; font-size:12px; margin-right:4px; color:var(--navy); font-weight:900; }
  tr.dprow td.dpcell{ border:1px solid var(--navy); padding:6px 10px; font-size:13px; white-space:normal; }
  .fieldlabel{ font-weight:400; }
  .typed{ font-family:"Trebuchet MS","Segoe UI",sans-serif; font-weight:600; font-size:15px; border-bottom:1.5px solid var(--navy); padding:0 4px 1px 4px; }
  .qcinspector{ text-align:right; }
  .signature{ font-family:"Segoe Script","Brush Script MT",cursive; font-size:20px; font-weight:700; border-bottom:1.5px solid var(--navy); padding:0 10px 0 6px; color:var(--navy); display:inline-block; min-width:120px; }
  td.labelmajor{ font-size:12.5px; white-space:normal; font-weight:400; }
  td.box{ text-align:center; font-size:12px; } td.scale{ text-align:right; font-weight:700; padding-right:6px; }
  td.prodval{ text-align:center; font-size:14px; white-space:normal; }
  td.timecell{ text-align:center; font-size:13px; font-weight:700; }
  td.stathead{ text-align:center; font-weight:700; background:#fff; font-size:12px; }
  td.stat{ text-align:center; } td.statval{ font-weight:700; }
  td.thaicell{ font-family:"Noto Sans Thai","Tahoma","Leelawadee UI",sans-serif; font-size:13px; white-space:normal; }
  td.netlabel{ text-align:center; font-weight:700; background:var(--shade); white-space:normal; font-size:12.5px; }
  /* ส่วนการกระจายน้ำหนัก */
  tr.hist td{ height:16px; padding-top:0; padding-bottom:0; font-size:11.5px; }
  tr.hist td.hscale{ text-align:right; font-weight:700; padding-right:4px; padding-left:0; overflow:visible; text-overflow:clip; letter-spacing:-.2px; border-top-color:#dfe3f0; border-bottom-color:#dfe3f0; border-right:none; }
  tr.hist td.hn{ text-align:right; padding-right:5px; border-left:1px solid var(--navy); border-right:none; border-top:none; border-bottom:none; font-weight:700; }
  tr.hist td.hbar{ position:relative; border-left:none; border-right:1px solid var(--navy); border-top:none; border-bottom:none; padding:0 4px 0 2px; }
  /* แท่งทึบยาวตามจำนวน (จำนวนเป็นหลักพัน–หมื่น ขีดละ 1 ค่าแสดงไม่ได้) — ยาวสุด = ช่องที่มากที่สุดในแผ่น */
  tr.hist td.hbar .bar{ position:absolute; left:2px; top:3px; bottom:3px; background:var(--navy); border-radius:0 2px 2px 0; }
  tr.hist td.hbar .rt{ position:absolute; right:5px; top:0; bottom:0; display:flex; align-items:center; font-size:11px; color:var(--navy); }
  tr.hist td.hbar .rt.mut{ color:var(--muted); font-weight:700; }
  tr.hist td.hside{ border-top:none; border-bottom:none; white-space:normal; vertical-align:top; }
  tr.hist td.hside.lbl{ border-top:1px solid var(--navy); border-bottom:1px solid var(--navy); vertical-align:middle; font-size:12px; }
  /* เส้นแดง "อยู่ที่" ค่า UCL / LCL ของสเปก: วาดในแถวที่ครอบค่านั้น ตำแหน่งตามค่าจริง (--uy / --ly) ไม่ใช่เส้นขอบแถว */
  tr.hist.ucl td.hn, tr.hist.ucl td.hbar{ background-image:linear-gradient(var(--red),var(--red)); background-repeat:no-repeat; background-size:100% 1.5px; background-position:0 var(--uy); }
  tr.hist.lcl td.hn, tr.hist.lcl td.hbar{ background-image:linear-gradient(var(--red),var(--red)); background-repeat:no-repeat; background-size:100% 1.5px; background-position:0 var(--ly); }
  tr.hist.ucl.lcl td.hn, tr.hist.ucl.lcl td.hbar{ background-image:linear-gradient(var(--red),var(--red)),linear-gradient(var(--red),var(--red)); background-size:100% 1.5px,100% 1.5px; background-position:0 var(--uy),0 var(--ly); }
  tr.hist.ucl td.hscale, tr.hist.lcl td.hscale{ color:var(--red); }
  tr.hist.ucl td.hbar .rt, tr.hist.lcl td.hbar .rt{ background:#fff; padding:0 2px; }   /* ป้ายตัวเลขที่ตกบนเส้น: ให้เส้นขาดใต้ตัวอักษร */
  tr.hist.zero td.hscale{ background:var(--shade); }
  td.edit{ font-family:"Noto Sans Thai","Tahoma","Leelawadee UI",sans-serif; font-size:12.5px; text-align:left; }
  td.edit[contenteditable]:hover{ outline:1px dashed var(--navy); outline-offset:-2px; cursor:text; }
  td.remarkbig{ vertical-align:top; white-space:normal; font-family:"Noto Sans Thai","Tahoma",sans-serif; font-size:12px; padding:4px 6px; }
  tr.checkrow td{ height:22px; } tr.remarkrow td{ height:24px; } tr.spacer td{ height:70px; }
  .sheetno{ text-align:right; font-size:11px; color:var(--muted); margin-top:4px; }
  @page{ size:A4 landscape; margin:6mm; }
  @media print{
    body{ background:#fff; padding:0; -webkit-print-color-adjust:exact; print-color-adjust:exact; }
    .toolbar{ display:none; }
    .sheet-wrap{ box-shadow:none; padding:0; margin:0; overflow:visible; zoom:0.59; break-after:page; max-width:none; }   /* 1812 px → กว้าง A4 แนวนอน */
    .sheet-wrap:last-child{ break-after:auto; }
    td.edit[contenteditable]:hover{ outline:none; }
  }
</style>
</head>
<body>
  <div class="toolbar">
    <div class="ghost" id="ghostBox">
      <label><input type="checkbox" id="ghostOn"> ตัด Ghost weight (น้ำหนักผิดปกติ)</label>
      <label>ต่ำกว่า <input type="number" id="ghostLo" step="0.1"> g</label>
      <label>หรือสูงกว่า <input type="number" id="ghostHi" step="0.1"> g</label>
      <span class="hint" id="ghostHint"></span>
    </div>
    <span class="grow"></span>
    <label for="inspInput">QC INSPECTOR :</label>
    <input type="text" id="inspInput" placeholder="พิมพ์ชื่อผู้ตรวจสอบ" autocomplete="off">
    <button type="button" id="btnPassAll">PASS ทุกช่องที่มีข้อมูล</button>
    <button type="button" class="primary" onclick="window.print()">Print / Export PDF</button>
  </div>
  <div id="sheets"></div>
<script>
  var DATA = ${json};
  (${renderReport.toString()})(DATA);
</script>
</body></html>`;
  }

  /**
   * ทำงานในหน้าต่างรายงาน (ถูกฝังด้วย toString) — ห้ามใช้ตัวแปรนอกฟังก์ชันนี้
   */
  function renderReport(D) {
    var $ = function (id) { return document.getElementById(id); };
    var esc = function (v) { return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); };
    var pad = function (n) { return String(n).padStart(2, '0'); };
    var f1 = function (v) { return v == null || !isFinite(v) ? '-' : Number(v).toFixed(1); };
    var fR = function (v) { return v == null || !isFinite(v) ? '-' : (Math.round(v * 10) / 10).toString(); };
    var hm = function (ms) { if (!isFinite(ms)) return '-'; var d = new Date(ms); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
    var GROUPS_PER_SHEET = 8, HOUR = 3600e3, STEP = 0.5, TOP = 10, BOTTOM = -5;
    var T = D.nwTarget;

    // ---- ค่าตั้งต้นของช่วงตัด Ghost weight: มัธยฐาน ± max(15%, 8·σ ที่ประมาณจาก MAD) — ไม่อิง Target (กันกรณีเลือกสเปกผิด) ----
    var ws = D.rows.map(function (r) { return r[1]; }).sort(function (a, b) { return a - b; });
    var med = ws.length ? ws[ws.length >> 1] : (T || 0);
    var dev = ws.map(function (w) { return Math.abs(w - med); }).sort(function (a, b) { return a - b; });
    var mad = dev.length ? dev[dev.length >> 1] : 0;
    var spread = Math.max(0.15 * med, 8 * 1.4826 * mad, 1);
    var state = { ghost: false, lo: Math.round((med - spread) * 10) / 10, hi: Math.round((med + spread) * 10) / 10 };
    var EDIT_KEY = 'wcr-edits-' + D.docKey;                 // ช่องที่พิมพ์ในใบ (CHECK LIST/REMARK) จำแยกต่อเอกสาร
    try { var saved = JSON.parse(sessionStorage.getItem(EDIT_KEY) || 'null'); } catch (e) { saved = null; }

    // TNE (OIML R 87 / กฎหมายชั่งตวงวัด) จากปริมาณสุทธิที่ระบุ — ใช้ LCL เป็นปริมาณที่ระบุบนฉลาก
    function tne(q) {
      if (!(q > 0)) return null;
      if (q <= 50) return q * 0.09; if (q <= 100) return 4.5; if (q <= 200) return q * 0.045; if (q <= 300) return 9;
      if (q <= 500) return q * 0.03; if (q <= 1000) return 15; if (q <= 10000) return q * 0.015; return 150;
    }
    var qn = D.nwLcl, e1 = tne(qn);

    // แถวการกระจาย: >10, 10, 9.5, … , -5, <-5
    // ป้ายสเกล = น้ำหนักจริง: แถวกลาง (0) คือ Target แล้ว ±0.5 ขึ้น/ลง (ไม่มี Target = ป้ายส่วนต่างเหมือนเดิม)
    function wLabel(d) {
      if (T == null) return (Math.round(d * 10) / 10).toString();
      var x = Math.round((T + d) * 100) / 100;
      return Math.abs(x * 10 - Math.round(x * 10)) < 1e-9 ? x.toFixed(1) : x.toFixed(2);
    }
    var BINS = [{ key: 'gt', label: '>' + wLabel(TOP) }];
    for (var v = TOP; v >= BOTTOM - 1e-9; v -= STEP) BINS.push({ key: Math.round(v * 10) / 10, label: wLabel(Math.round(v * 10) / 10) });
    BINS.push({ key: 'lt', label: '<' + wLabel(BOTTOM) });
    function binIndex(d) {
      if (d >= TOP + STEP / 2) return 0;
      if (d < BOTTOM - STEP / 2) return BINS.length - 1;
      var k = Math.round(d / STEP) * STEP;            // ช่อง k ครอบ [k-0.25, k+0.25)
      return 1 + Math.round((TOP - k) / STEP);
    }
    var uclD = D.nwUcl != null && T != null ? D.nwUcl - T : null, lclD = D.nwLcl != null && T != null ? D.nwLcl - T : null;
    // เส้นแดงอยู่ที่ค่า UCL / LCL ของสเปกจริง: แถว k ครอบ [k-0.25, k+0.25) — เส้นอยู่ที่ตำแหน่งของค่านั้นในแถว (UCL 90.0 = กลางแถว 90.0)
    function linePos(dv) {
      if (dv == null || dv > TOP + STEP / 2 || dv < BOTTOM - STEP / 2) return null;       // อยู่นอกช่วงที่แสดง
      var k = Math.round(dv / STEP) * STEP;
      return { key: Math.round(k * 10) / 10, frac: Math.max(0, Math.min(1, (k + STEP / 2 - dv) / STEP)) };
    }
    var uPos = linePos(uclD), lPos = linePos(lclD);
    function lineClass(b) {
      if (typeof b.key !== 'number') return '';
      return (uPos && Math.abs(b.key - uPos.key) < 1e-9 ? ' ucl' : '') + (lPos && Math.abs(b.key - lPos.key) < 1e-9 ? ' lcl' : '');
    }
    function lineStyle(b) {
      if (typeof b.key !== 'number') return '';
      var st = '';
      if (uPos && Math.abs(b.key - uPos.key) < 1e-9) st += '--uy:' + (uPos.frac * 100).toFixed(1) + '%;';
      if (lPos && Math.abs(b.key - lPos.key) < 1e-9) st += '--ly:' + (lPos.frac * 100).toFixed(1) + '%;';
      return st ? ' style="' + st + '"' : '';
    }

    function compute() {
      var rows = state.ghost ? D.rows.filter(function (r) { return r[1] >= state.lo && r[1] <= state.hi; }) : D.rows;
      var hasTime = rows.length && isFinite(rows[0][0]);
      var start = isFinite(D.startTime) ? D.startTime : (hasTime ? rows[0][0] : NaN);
      var end = isFinite(D.endTime) ? D.endTime : (hasTime ? rows[rows.length - 1][0] : NaN);
      var nG = hasTime && isFinite(start) && isFinite(end) && end > start ? Math.max(1, Math.ceil((end - start) / HOUR - 1e-9)) : 1;
      var groups = [];
      for (var g = 0; g < nG; g++) groups.push({ from: start + g * HOUR, to: Math.min(start + (g + 1) * HOUR, end), vals: [], first: NaN, last: NaN, hist: BINS.map(function () { return 0; }) });
      rows.forEach(function (r) {
        var g = hasTime && isFinite(start) ? Math.min(nG - 1, Math.max(0, Math.floor((r[0] - start) / HOUR))) : 0;
        var G = groups[g]; G.vals.push(r[1]);
        if (!(G.first <= r[0])) G.first = r[0];
        if (!(G.last >= r[0])) G.last = r[0];
        if (T != null) G.hist[binIndex(r[1] - T)]++;
      });
      groups.forEach(function (G) {
        var n = G.vals.length;
        G.n = n; G.avg = n ? G.vals.reduce(function (a, x) { return a + x; }, 0) / n : null;
        G.min = n ? Math.min.apply(null, G.vals) : null; G.max = n ? Math.max.apply(null, G.vals) : null;
        G.label = nG === 1 && !hasTime ? '-' : hm(G.from) + '–' + hm(G.to);
      });
      return { groups: groups, removed: D.rows.length - rows.length, total: D.rows.length };
    }

    function sheetHtml(groups, sheetNo, sheetCount, removed) {
      var cols = '<col class="c-major"><col class="c-box"><col class="c-scale">' + '<col class="c-n"><col class="c-avg"><col class="c-r">'.repeat(GROUPS_PER_SHEET);
      var G = groups.concat([]); while (G.length < GROUPS_PER_SHEET) G.push(null);
      var statHead = G.map(function () { return '<td class="cell stathead">N</td><td class="cell stathead">AVG.</td><td class="cell stathead">R</td>'; }).join('');
      var statVals = G.map(function (g) {
        if (!g || !g.n) return '<td class="cell stat"></td><td class="cell stat"></td><td class="cell stat"></td>';
        return '<td class="cell stat statval">' + g.n + '</td><td class="cell stat statval">' + f1(g.avg) + '</td><td class="cell stat statval">' + fR(g.min) + '-' + fR(g.max) + '</td>';
      }).join('');
      var blank24 = '<td class="cell"></td>'.repeat(GROUPS_PER_SHEET * 3);
      var times = G.map(function (g) { return '<td class="cell timecell" colspan="3">' + (g ? esc(g.label) : '&nbsp;') + '</td>'; }).join('');
      var maxCount = 1; groups.forEach(function (g) { g.hist.forEach(function (c) { if (c > maxCount) maxCount = c; }); });

      var remarkText = D.remark || ('Auto-generated from SPC Panel · Range: ' + D.rangeLabel);
      if (removed > 0) remarkText += ' · ตัด Ghost weight ' + removed.toLocaleString('en-US') + ' ชิ้น (< ' + state.lo + ' g หรือ > ' + state.hi + ' g)';
      if (T == null) remarkText += ' · ไม่มี Target ในเอกสาร — ไม่แสดงการกระจาย';

      // ป้ายด้านซ้ายของส่วนการกระจาย (เรียงจากบนลงล่าง) — ที่เหลือรวมเป็นช่องหมายเหตุสูง
      var side = [
        'UCL: ' + f1(D.nwUcl), 'UWL: ' + (D.nwUwl != null ? f1(D.nwUwl) : '-'), 'LWL: ' + (D.nwLwl != null ? f1(D.nwLwl) : '-'),
        'LCL: ' + f1(D.nwLcl), 'Max NW: ' + (D.nwMax != null ? f1(D.nwMax) : '-'),
        '&nbsp;T1&lt;' + (e1 != null ? fR(qn - e1) : '-'), '&nbsp;T2&lt;' + (e1 != null ? fR(qn - 2 * e1) : '-'), '<b>REMARK</b>',
      ];
      var hist = BINS.map(function (b, i) {
        var cls = 'hist' + lineClass(b) + (b.key === 0 ? ' zero' : '');
        var left = '';
        if (i < side.length) left = '<td class="cell hside lbl">' + side[i] + '</td>';
        else if (i === side.length) left = '<td class="cell hside remarkbig" rowspan="' + (BINS.length - side.length - 1) + '">' + esc(remarkText) + '</td>';
        else if (i === BINS.length - 1) left = '<td class="cell hside lbl bold">CHECK LIST:</td>';
        var mid = i === 0 ? '<td class="cell netlabel" rowspan="' + BINS.length + '">NET<br>WEIGHT<br>(g)</td>' : '';
        var cells = G.map(function (g, gi) {
          var c = g ? g.hist[i] : 0;
          var w = c ? c / maxCount : 0;                       // สัดส่วนกับช่องที่มากที่สุดในแผ่น
          var rt = '';
          if (g && g.n && i === 1) rt = '<span class="rt">F:' + hm(g.first) + '</span>';
          else if (g && g.n && i === 2) rt = '<span class="rt">L:' + hm(g.last) + '</span>';
          else if (gi % 2 === 1) rt = '<span class="rt mut">' + b.label + '</span>';      // ตัวเลขสเกลซ้ำทุก 2 ช่วง (อ่านง่ายเวลาพิมพ์)
          return '<td class="cell hn">' + (c || '') + '</td><td class="cell hbar" colspan="2">' + (w ? '<span class="bar" style="width:max(2px, calc((100% - 44px) * ' + w.toFixed(4) + '))"></span>' : '') + rt + '</td>';
        }).join('');
        return '<tr class="' + cls + '"' + lineStyle(b) + '>' + left + mid + '<td class="cell hscale">' + b.label + '</td>' + cells + '</tr>';
      }).join('');

      var CHECKS = ['Tare ตาชั่ง', 'ลูกน้ำตาชั่งตรงกลาง', 'กลิ่นวัตถุดิบหลังผสม', 'เปิดใบพัดถังพักสารละลาย'];
      var checkRows = CHECKS.map(function (t, ci) {
        return '<tr class="checkrow"><td class="cell thaicell" colspan="3">&nbsp;' + t + '</td>' + G.map(function (g, gi) {
          var key = 's' + sheetNo + '-c' + ci + '-g' + gi;
          return '<td class="cell edit" colspan="3" contenteditable="true" data-k="' + key + '" data-has="' + (g && g.n ? 1 : 0) + '">' + esc((saved && saved[key]) || '') + '</td>';
        }).join('') + '</tr>';
      }).join('');
      var remarkRow = '<tr class="remarkrow"><td class="cell labelmajor bold shaded" colspan="3">REMARK:</td>' + G.map(function (g, gi) {
        var key = 's' + sheetNo + '-r-g' + gi;
        return '<td class="cell edit" colspan="3" contenteditable="true" data-k="' + key + '">' + esc((saved && saved[key]) || '') + '</td>';
      }).join('') + '</tr>';

      return '<div class="sheet-wrap"><table class="form"><colgroup>' + cols + '</colgroup><tbody>' +
        '<tr class="titlebar"><td class="cell titlecell" colspan="11">' + esc((window.AW_SITE && window.AW_SITE.company) || 'i-Tail Corporation Public Company Limited') + '</td><td class="cell titlecell titlecenter" colspan="9">WEIGHT CHECK RECORD</td><td class="cell titlecell" colspan="7" style="font-size:12px; text-align:center;">' + esc(D.formCode) + '</td></tr>' +
        '<tr class="addrrow"><td class="cell addrcell" colspan="27"><span class="chkbox">&#10003;</span> ITC: 333 Moo 2, Karnjanavanich Road,&nbsp;&nbsp;Pavong Sub-district, Mueang Songkhla District, Songkhla 90100, Thailand</td></tr>' +
        '<tr class="dprow"><td class="cell dpcell" colspan="8"><span class="fieldlabel">DATE CHECK :</span> <span class="typed">' + esc(D.dateStr) + '</span></td><td class="cell dpcell" colspan="7"><span class="fieldlabel">PACKING LINE :</span> <span class="typed">' + esc(D.lineLabel) + '</span></td><td class="cell dpcell" colspan="7"></td><td class="cell dpcell qcinspector" colspan="5"><span class="fieldlabel">QC INSPECTOR :</span> <span class="signature insp" contenteditable="true" spellcheck="false">' + esc(D.inspectorName || '-') + '</span></td></tr>' +
        '<tr><td class="cell labelmajor bold shaded">GENERAL INFO.</td><td class="cell box bold shaded" rowspan="3">PRODUCT<br>CODE</td><td class="cell prodval bold" colspan="25" rowspan="3">' + esc(D.productCode) + '</td></tr>' +
        '<tr><td class="cell labelmajor">SIZE: ' + esc(D.sizeLabel) + '</td></tr>' +
        '<tr><td class="cell labelmajor">CUSTOMER: ' + esc(D.customerLabel) + '</td></tr>' +
        '<tr><td class="cell labelmajor">CODE: ' + esc(D.groupCode) + '</td><td class="cell box bold">TIME CHECK</td><td class="cell scale"></td>' + times + '</tr>' +
        '<tr><td class="cell labelmajor bold shaded" rowspan="2">DIGITAL BALANCE<br>EQ. NO.</td><td class="cell box shaded" rowspan="2"></td><td class="cell scale shaded" rowspan="2"></td>' + statHead + '</tr>' +
        '<tr>' + statVals + '</tr>' +
        '<tr><td class="cell labelmajor">TARGET LCL UCL</td><td class="cell box bold">TOPPING</td><td class="cell scale"></td>' + blank24 + '</tr>' +
        '<tr><td class="cell labelmajor">TARGET LCL UCL</td><td class="cell box bold">SOLUTION</td><td class="cell scale"></td>' + blank24 + '</tr>' +
        '<tr><td class="cell labelmajor bold" colspan="3">CALCULATE MAX F/W:</td>' + blank24 + '</tr>' +
        '<tr><td class="cell labelmajor bold shaded">NET WEIGHT (g)</td><td class="cell box shaded"></td><td class="cell scale shaded"></td>' + statHead + '</tr>' +
        '<tr><td class="cell labelmajor bold">TARGET: ' + f1(T) + '</td><td class="cell box"></td><td class="cell scale"></td>' + statVals + '</tr>' +
        hist + checkRows + remarkRow +
        '</tbody></table>' + (sheetCount > 1 ? '<div class="sheetno">แผ่นที่ ' + sheetNo + ' / ' + sheetCount + '</div>' : '') + '</div>';
    }

    function saveEdits() {
      var o = {};
      document.querySelectorAll('td.edit[data-k]').forEach(function (td) { if (td.textContent.trim()) o[td.getAttribute('data-k')] = td.textContent.trim(); });
      try { sessionStorage.setItem(EDIT_KEY, JSON.stringify(o)); } catch (e) { /* จำไม่ได้ก็ไม่เป็นไร */ }
      saved = o;
    }
    function render() {
      var r = compute();
      var sheets = [];
      for (var i = 0; i < r.groups.length; i += GROUPS_PER_SHEET) sheets.push(r.groups.slice(i, i + GROUPS_PER_SHEET));
      $('sheets').innerHTML = sheets.map(function (gs, i) { return sheetHtml(gs, i + 1, sheets.length, r.removed); }).join('');
      var out = D.rows.filter(function (x) { return x[1] < state.lo || x[1] > state.hi; }).length;
      $('ghostHint').textContent = state.ghost
        ? 'ตัดออก ' + r.removed.toLocaleString('en-US') + ' จาก ' + r.total.toLocaleString('en-US') + ' ชิ้น'
        : 'พบน้ำหนักนอกช่วงนี้ ' + out.toLocaleString('en-US') + ' ชิ้น (ยังไม่ตัด)';
      $('ghostBox').classList.toggle('on', state.ghost);
      var insp = $('inspInput').value.trim();
      document.querySelectorAll('.insp').forEach(function (el) { el.textContent = insp || '-'; el.addEventListener('input', function () { $('inspInput').value = el.textContent.trim(); }); });
      document.querySelectorAll('td.edit').forEach(function (td) { td.addEventListener('input', saveEdits); });
    }

    $('ghostLo').value = state.lo; $('ghostHi').value = state.hi;
    $('inspInput').value = D.inspectorName && D.inspectorName !== '-' ? D.inspectorName : '';
    $('ghostOn').addEventListener('change', function (e) { state.ghost = e.target.checked; render(); });
    $('ghostLo').addEventListener('change', function (e) { var v = parseFloat(e.target.value); if (isFinite(v)) state.lo = v; render(); });
    $('ghostHi').addEventListener('change', function (e) { var v = parseFloat(e.target.value); if (isFinite(v)) state.hi = v; render(); });
    $('inspInput').addEventListener('input', function () { document.querySelectorAll('.insp').forEach(function (el) { el.textContent = $('inspInput').value.trim() || '-'; }); });
    $('btnPassAll').addEventListener('click', function () {
      document.querySelectorAll('tr.checkrow td.edit[data-has="1"]').forEach(function (td) { if (!td.textContent.trim()) td.textContent = 'PASS'; });
      saveEdits();
    });
    render();
  }

  function openWeightCheckReport(opts) {
    const html = buildWeightCheckReportHtml(opts);
    const w = window.open('', '_blank');
    if (!w) { alert('เบราว์เซอร์บล็อกป๊อปอัป — กรุณาอนุญาตป๊อปอัปสำหรับหน้านี้แล้วลองใหม่'); return; }
    w.document.write(html);
    w.document.close();
  }

  window.buildWeightCheckReportHtml = buildWeightCheckReportHtml;
  window.openWeightCheckReport = openWeightCheckReport;
})();
