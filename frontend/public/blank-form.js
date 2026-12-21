/**
 * blank-form.js — ใบ "WEIGHT CHECK RECORD" แบบเปล่า (Blank Form) เป็นไฟล์ Excel (.xlsx)
 *
 * โครงเหมือนใบที่ report.js วาด (27 คอลัมน์ = 3 คอลัมน์ป้าย + 8 ช่วงเวลา × N / AVG. / R,
 * ส่วน NET WEIGHT มีสเกล >10 … <-5 ทีละ 0.5 g) แต่ไม่มีข้อมูล — พิมพ์หรือเขียนมือได้
 * ใบเปล่าแบบ PDF ใช้ openBlankWeightCheckReport() ใน report.js (หน้าตาตรงกับในเว็บเพราะใช้ตัววาดเดียวกัน)
 *
 * ไม่ใช้ไลบรารี: เขียน .xlsx เอง (zip แบบไม่บีบอัด) — window.downloadBlankWeightCheckXlsx(formCode)
 */
(function () {
  var CODE_BASE = 'F3QCPFC0';
  var GROUPS = 8, NCOL = 3 + GROUPS * 3;          // 27 คอลัมน์ (A..AA)
  var TOP = 10, BOTTOM = -5, STEP = 0.5;
  var NAVY = 'FF191970', SHADE = 'FFF0F8FF', LIGHT = 'FF9AA3CC';

  function colName(c) { var s = ''; c += 1; while (c > 0) { var m = (c - 1) % 26; s = String.fromCharCode(65 + m) + s; c = Math.floor((c - 1) / 26); } return s; }
  function ref(r, c) { return colName(c) + (r + 1); }
  function esc(v) { return String(v).replace(/[&<>"]/g, function (ch) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]; }); }

  // ---------- สไตล์ ----------
  var fonts = [], fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'], borders = [], xfs = [], xfKey = {};
  function idx(list, xml) { var i = list.indexOf(xml); if (i < 0) { list.push(xml); i = list.length - 1; } return i; }
  function side(tag, color) { return color ? '<' + tag + ' style="thin"><color rgb="' + color + '"/></' + tag + '>' : '<' + tag + '/>'; }
  /** o: {b: bold, sz, fill: bool, bd: 'all'|'none'|'lr'|'scale'|'l'|'r', h: 'left'|'center'|'right', v, wrap, red, mut, thai} */
  function style(o) {
    o = o || {};
    var key = JSON.stringify(o);
    if (xfKey[key] != null) return xfKey[key];
    var color = o.red ? 'FFC0392B' : NAVY;
    var font = '<font>' + (o.b ? '<b/>' : '') + '<sz val="' + (o.sz || 10) + '"/><color rgb="' + color + '"/><name val="' + (o.thai ? 'Tahoma' : 'Courier New') + '"/></font>';
    var bd = o.bd || 'all', L = null, R = null, T = null, B = null;
    var bot = o.bot;
    if (bd === 'all') L = R = T = B = NAVY;
    else if (bd === 'lr') { L = NAVY; R = NAVY; }
    else if (bd === 'l') L = NAVY;
    else if (bd === 'r') R = NAVY;
    else if (bd === 'scale') { T = LIGHT; B = LIGHT; }
    if (bot) B = NAVY;
    var border = '<border>' + side('left', L) + side('right', R) + side('top', T) + side('bottom', B) + '<diagonal/></border>';
    var fill = o.fill ? '<fill><patternFill patternType="solid"><fgColor rgb="' + SHADE + '"/><bgColor indexed="64"/></patternFill></fill>' : null;
    var xf = '<xf numFmtId="0" fontId="' + idx(fonts, font) + '" fillId="' + (fill ? idx(fills, fill) : 0) + '" borderId="' + idx(borders, border) + '" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1">' +
      '<alignment horizontal="' + (o.h || 'left') + '" vertical="' + (o.v || 'center') + '"' + (o.wrap ? ' wrapText="1"' : '') + '/></xf>';
    xfs.push(xf);
    xfKey[key] = xfs.length - 1;
    return xfs.length - 1;
  }

  // ---------- ตาราง ----------
  function build(formCode) {
    fonts = ['<font><sz val="10"/><name val="Courier New"/></font>']; borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>'];
    xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>']; xfKey = {};
    var cells = {}, merges = [], heights = {};
    function put(r, c, text, st) { cells[r + ',' + c] = { t: text == null ? '' : String(text), s: st }; }
    function merge(r1, c1, r2, c2, text, st) {
      for (var r = r1; r <= r2; r++) for (var c = c1; c <= c2; c++) put(r, c, r === r1 && c === c1 ? text : '', st);
      if (r2 > r1 || c2 > c1) merges.push(ref(r1, c1) + ':' + ref(r2, c2));
    }
    var N = style({ h: 'center' }), HEAD = style({ b: true, h: 'center', sz: 9 });

    var r = 0;
    // หัวใบ
    merge(r, 0, r, 10, 'i-Tail Corporation Public Company Limited', style({ b: true, sz: 14, wrap: true }));
    merge(r, 11, r, 19, 'WEIGHT CHECK RECORD', style({ b: true, sz: 14, h: 'center' }));
    merge(r, 20, r, 26, formCode || '', style({ b: true, sz: 10, h: 'center' }));
    heights[r] = 34; r++;
    merge(r, 0, r, 26, '\u2611 ITC: 333 Moo 2, Karnjanavanich Road,  Pavong Sub-district, Mueang Songkhla District, Songkhla 90100, Thailand', style({ b: true, sz: 10 }));
    heights[r] = 22; r++;
    merge(r, 0, r, 7, 'DATE CHECK :', style({ b: true, sz: 10 }));
    merge(r, 8, r, 14, 'PACKING LINE :', style({ b: true, sz: 10 }));
    merge(r, 15, r, 21, '', style({}));
    merge(r, 22, r, 26, 'QC INSPECTOR :', style({ b: true, sz: 10 }));
    heights[r] = 30; r++;
    // GENERAL INFO
    put(r, 0, 'GENERAL INFO.', style({ b: true, fill: true, sz: 9 }));
    merge(r, 1, r + 2, 1, 'PRODUCT\nCODE', style({ b: true, fill: true, h: 'center', wrap: true, sz: 9 }));
    merge(r, 2, r + 2, 26, '', style({ b: true, h: 'center', sz: 12 }));
    put(r + 1, 0, 'SIZE:', style({ b: true, sz: 9 }));
    put(r + 2, 0, 'CUSTOMER:', style({ b: true, sz: 9 }));
    r += 3;
    // TIME CHECK
    put(r, 0, 'CODE:', style({ b: true, sz: 9 })); put(r, 1, 'TIME CHECK', style({ b: true, h: 'center', sz: 9 })); put(r, 2, '', N);
    for (var g = 0; g < GROUPS; g++) merge(r, 3 + g * 3, r, 5 + g * 3, '', style({ b: true, h: 'center' }));
    heights[r] = 20; r++;
    // DIGITAL BALANCE + N/AVG/R + ค่าว่าง
    merge(r, 0, r + 1, 0, 'DIGITAL BALANCE\nEQ. NO.', style({ b: true, fill: true, wrap: true, sz: 9 }));
    merge(r, 1, r + 1, 1, '', style({ fill: true })); merge(r, 2, r + 1, 2, '', style({ fill: true }));
    for (g = 0; g < GROUPS; g++) { put(r, 3 + g * 3, 'N', HEAD); put(r, 4 + g * 3, 'AVG.', HEAD); put(r, 5 + g * 3, 'R', HEAD); for (var k = 0; k < 3; k++) put(r + 1, 3 + g * 3 + k, '', N); }
    r += 2;
    // TOPPING / SOLUTION / CALCULATE MAX F/W
    ['TOPPING', 'SOLUTION'].forEach(function (lbl) {
      put(r, 0, 'TARGET   LCL   UCL', style({ b: true, sz: 9 })); put(r, 1, lbl, style({ b: true, h: 'center', sz: 9 })); put(r, 2, '', N);
      for (var c = 3; c < NCOL; c++) put(r, c, '', N);
      heights[r] = 20; r++;
    });
    merge(r, 0, r, 2, 'CALCULATE MAX F/W:', style({ b: true, sz: 9 }));
    for (var c2 = 3; c2 < NCOL; c2++) put(r, c2, '', N);
    heights[r] = 20; r++;
    // NET WEIGHT หัวตาราง + TARGET
    put(r, 0, 'NET WEIGHT (g)', style({ b: true, fill: true, sz: 9 })); put(r, 1, '', style({ fill: true })); put(r, 2, '', style({ fill: true }));
    for (g = 0; g < GROUPS; g++) { put(r, 3 + g * 3, 'N', HEAD); put(r, 4 + g * 3, 'AVG.', HEAD); put(r, 5 + g * 3, 'R', HEAD); }
    r++;
    put(r, 0, 'TARGET:', style({ b: true, sz: 9 })); put(r, 1, '', N); put(r, 2, '', N);
    for (c2 = 3; c2 < NCOL; c2++) put(r, c2, '', N);
    heights[r] = 20; r++;

    // ส่วนการกระจายน้ำหนัก: >10, 10, 9.5 … -5, <-5 (ส่วนต่างจาก Target)
    var labels = ['>' + TOP];
    for (var v = TOP; v >= BOTTOM - 1e-9; v -= STEP) labels.push((Math.round(v * 10) / 10).toString());
    labels.push('<' + BOTTOM);
    var side = ['UCL:', 'UWL:', 'LWL:', 'LCL:', 'Max NW:', ' T1<', ' T2<', 'REMARK'];
    var h0 = r;
    merge(h0, 1, h0 + labels.length - 1, 1, 'NET\nWEIGHT\n(g)', style({ b: true, fill: true, h: 'center', wrap: true, sz: 9, bot: true }));
    var sideSt = style({ b: true, sz: 9 });
    side.forEach(function (t, i) { put(h0 + i, 0, t, i === side.length - 1 ? style({ b: true, sz: 9, v: 'top' }) : sideSt); });
    merge(h0 + side.length, 0, h0 + labels.length - 1, 0, '', style({ thai: true, sz: 9, v: 'top', wrap: true, bot: true }));
    labels.forEach(function (lb, i) {
      var zero = lb === '0', bot = i === labels.length - 1;
      put(h0 + i, 2, lb, style({ b: true, h: 'right', bd: 'scale', sz: 9, fill: zero, bot: bot }));
      for (var gi = 0; gi < GROUPS; gi++) {
        var c = 3 + gi * 3;
        put(h0 + i, c, '', style({ bd: 'l', h: 'right', b: true, bot: bot }));
        var mut = gi % 2 === 1;
        merge(h0 + i, c + 1, h0 + i, c + 2, mut ? lb : '', style({ bd: 'r', h: mut ? 'right' : 'left', sz: 9, b: true, bot: bot }));
      }
      heights[h0 + i] = 14;
    });
    var lastRow = h0 + labels.length - 1;

    // ---------- XML ----------
    var widths = [23, 12, 6]; for (g = 0; g < GROUPS; g++) widths.push(6, 9, 12);
    var cols = widths.map(function (w, i) { return '<col min="' + (i + 1) + '" max="' + (i + 1) + '" width="' + w + '" customWidth="1"/>'; }).join('');
    var rowsXml = '';
    for (var rr = 0; rr <= lastRow; rr++) {
      var cs = '';
      for (var cc = 0; cc < NCOL; cc++) {
        var cell = cells[rr + ',' + cc];
        if (!cell) continue;
        cs += cell.t === '' ? '<c r="' + ref(rr, cc) + '" s="' + cell.s + '"/>' : '<c r="' + ref(rr, cc) + '" s="' + cell.s + '" t="inlineStr"><is><t xml:space="preserve">' + esc(cell.t) + '</t></is></c>';
      }
      rowsXml += '<row r="' + (rr + 1) + '"' + (heights[rr] ? ' ht="' + heights[rr] + '" customHeight="1"' : '') + '>' + cs + '</row>';
    }
    var sheet = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
      '<sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>' + cols + '</cols><sheetData>' + rowsXml + '</sheetData>' +
      '<mergeCells count="' + merges.length + '">' + merges.map(function (m) { return '<mergeCell ref="' + m + '"/>'; }).join('') + '</mergeCells>' +
      '<printOptions horizontalCentered="1"/><pageMargins left="0.25" right="0.25" top="0.25" bottom="0.25" header="0.2" footer="0.2"/>' +
      '<pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="1"/></worksheet>';
    // ---------- แผ่นที่ 2: ตารางควบคุมเอกสาร (สำหรับขึ้นทะเบียนเอกสาร) ----------
    var ST = style({ thai: true, sz: 14, b: true, wrap: true });
    var rows2 = [
      [['ผู้จัดทำ: (พีรพัฒ ป่วนปั่น)', 1], ['หมายเลขเอกสาร: ' + CODE_BASE, 2]],
      [['ผู้อนุมัติ   (ปิยวัจน์  รักช่วย)', 1], ['แก้ไขครั้งที่: 0', 1], ['หน้าที่ 1/1', 1]],
      [['วันที่อนุมัติ       18/12/26', 1], ['วันที่เริ่มใช้    26/12/26', 2]],
    ];
    var rows2Xml = '', merges2 = [];
    rows2.forEach(function (row, ri) {
      var cs2 = '', col = 0;
      row.forEach(function (cellDef) {
        var span = cellDef[1];
        for (var k2 = 0; k2 < span; k2++) {
          var txt = k2 === 0 ? cellDef[0] : '';
          cs2 += txt === '' ? '<c r="' + ref(ri, col + k2) + '" s="' + ST + '"/>' : '<c r="' + ref(ri, col + k2) + '" s="' + ST + '" t="inlineStr"><is><t xml:space="preserve">' + esc(txt) + '</t></is></c>';
        }
        if (span > 1) merges2.push(ref(ri, col) + ':' + ref(ri, col + span - 1));
        col += span;
      });
      rows2Xml += '<row r="' + (ri + 1) + '" ht="40" customHeight="1">' + cs2 + '</row>';
    });
    var sheet2 = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' +
      '<sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/>' +
      '<cols><col min="1" max="1" width="40" customWidth="1"/><col min="2" max="2" width="26" customWidth="1"/><col min="3" max="3" width="18" customWidth="1"/></cols>' +
      '<sheetData>' + rows2Xml + '</sheetData><mergeCells count="' + merges2.length + '">' + merges2.map(function (m) { return '<mergeCell ref="' + m + '"/>'; }).join('') + '</mergeCells>' +
      '<pageMargins left="0.5" right="0.5" top="0.5" bottom="0.5" header="0.3" footer="0.3"/><pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/></worksheet>';
    var styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
      '<fonts count="' + fonts.length + '">' + fonts.join('') + '</fonts><fills count="' + fills.length + '">' + fills.join('') + '</fills><borders count="' + borders.length + '">' + borders.join('') + '</borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="' + xfs.length + '">' + xfs.join('') + '</cellXfs>' +
      '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
    return zip({
      '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
      '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
      'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Page 1" sheetId="1" r:id="rId1"/><sheet name="Page 2" sheetId="2" r:id="rId3"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/></Relationships>',
      'xl/styles.xml': styles,
      'xl/worksheets/sheet1.xml': sheet,
      'xl/worksheets/sheet2.xml': sheet2,
    });
  }

  // ---------- zip แบบ stored ----------
  var CRC = (function () { var t = [], n, k, c; for (n = 0; n < 256; n++) { c = n; for (k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(b) { var c = 0xFFFFFFFF; for (var i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function utf8(s) { return new TextEncoder().encode(s); }
  function zip(files) {
    var parts = [], central = [], offset = 0;
    function u16(n) { return [n & 255, (n >>> 8) & 255]; }
    function u32(n) { return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255]; }
    Object.keys(files).forEach(function (name) {
      var nb = utf8(name), data = utf8(files[name]), crc = crc32(data);
      var local = [].concat([0x50, 0x4b, 3, 4], u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(crc), u32(data.length), u32(data.length), u16(nb.length), u16(0));
      parts.push(new Uint8Array(local), nb, data);
      central.push({ nb: nb, crc: crc, size: data.length, off: offset });
      offset += local.length + nb.length + data.length;
    });
    var cdStart = offset;
    central.forEach(function (e) {
      var h = [].concat([0x50, 0x4b, 1, 2], u16(20), u16(20), u16(0x0800), u16(0), u16(0), u16(0x21), u32(e.crc), u32(e.size), u32(e.size), u16(e.nb.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(e.off));
      parts.push(new Uint8Array(h), e.nb); offset += h.length + e.nb.length;
    });
    var end = [].concat([0x50, 0x4b, 5, 6], u16(0), u16(0), u16(central.length), u16(central.length), u32(offset - cdStart), u32(cdStart), u16(0));
    parts.push(new Uint8Array(end));
    var total = parts.reduce(function (a, p) { return a + p.length; }, 0), out = new Uint8Array(total), pos = 0;
    parts.forEach(function (p) { out.set(p, pos); pos += p.length; });
    return out;
  }

  function downloadBlankWeightCheckXlsx(formCode) {
    var bytes = build(formCode);
    var blob = new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'WEIGHT_CHECK_RECORD_BLANK_' + String(formCode || 'form').replace(/[\\/:*?"<>|\s]+/g, '-') + '.xlsx';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  }

  window.buildBlankWeightCheckXlsx = build;
  window.downloadBlankWeightCheckXlsx = downloadBlankWeightCheckXlsx;
})();
