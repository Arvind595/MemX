/* ===== exporters.js : memory map export (TXT / CSV / XLSX / PDF) and
   binary image formats (BIN / Intel HEX / Motorola S-record) ============== */
'use strict';

/* rows exactly as the viewer shows them */
function* dumpRows(buf, start, end, o) {
  const g = (o.group === 'nib' || o.format === 'ascii') ? 1 : o.group, nib = o.group === 'nib' && o.format !== 'ascii';
  const bits = nib ? 4 : g * 8, w = addrWidth((o.base || 0) + buf.length);
  for (let ro = start - (start % o.bpr); ro < end; ro += o.bpr) {
    const cells = [];
    let ascii = '';
    for (let c = 0; c < o.bpr; c += g) {
      const off = ro + c;
      if (off < start || off + g > end) { cells.push(''); continue; }
      if (o.format === 'ascii') cells.push(asciiOf(buf[off]));
      else if (nib) cells.push(fmtValue(buf[off] >> 4, o.format, 4, o.upper).trim() + ' ' + fmtValue(buf[off] & 15, o.format, 4, o.upper).trim());
      else cells.push(fmtValue(groupValue(buf, off, g, o.endian), o.format, bits, o.upper).trim());
    }
    for (let c = 0; c < o.bpr; c++) { const off = ro + c; ascii += (off >= start && off < end) ? asciiOf(buf[off]) : ' '; }
    const row = Math.floor(ro / o.bpr);
    yield { off: ro, addr: hx((o.base || 0) + ro, w), dec: (o.base || 0) + ro, row, cells, ascii };
  }
}
function colLabels(o) {
  const g = (o.group === 'nib' || o.format === 'ascii') ? 1 : o.group, out = [];
  for (let c = 0; c < o.bpr; c += g) out.push(o.addr === 'row' ? 'C' + (c / g) : '+' + hx(c, 2));
  return out;
}
function fmtDesc(o) {
  const grp = o.group === 'nib' ? '4-bit' : (o.group * 8) + '-bit';
  return `${FMT[o.format].label}, ${grp}${o.group > 1 && o.format !== 'ascii' ? ' ' + o.endian.toUpperCase() : ''}, ${o.bpr} bytes/row`;
}

/* ---------- plain text ---------- */
function exportText(buf, start, end, o, meta) {
  const parts = [], lab = colLabels(o);
  const W = Math.max(...Array.from(dumpRows(buf, start, Math.min(end, start + o.bpr), o)).flatMap(r => r.cells.map(c => c.length)), ...lab.map(l => l.length));
  parts.push(`MemProg memory dump\nChip     : ${meta.chip}\nRange    : 0x${hx(start, 6)} - 0x${hx(end - 1, 6)} (${end - start} bytes)\nFormat   : ${fmtDesc(o)}\nCRC32    : ${hx(crc32(buf, start, end), 8)}\nCreated  : ${new Date().toLocaleString()}\n\n`);
  const aw = addrWidth((o.base || 0) + buf.length);
  parts.push((o.addr === 'row' ? 'Row'.padEnd(aw + 2) : 'Address'.padEnd(aw + 2)) + lab.map(l => l.padStart(W)).join(' ') + (o.ascii ? '  ASCII' : '') + '\n');
  let chunk = [];
  for (const r of dumpRows(buf, start, end, o)) {
    const a = o.addr === 'row' ? ('R' + r.row).padEnd(aw + 2) : o.addr === 'dec' ? String(r.dec).padEnd(aw + 2) : (r.addr + ': ').padEnd(aw + 2);
    chunk.push(a + r.cells.map(c => c.padStart(W)).join(' ') + (o.ascii ? '  |' + r.ascii + '|' : ''));
    if (chunk.length >= 4096) { parts.push(chunk.join('\n') + '\n'); chunk = []; }
  }
  if (chunk.length) parts.push(chunk.join('\n') + '\n');
  return new Blob(parts, { type: 'text/plain' });
}

/* ---------- CSV (Excel safe: ="0A" keeps leading zeros and stops 1E5 -> 100000) ---------- */
function exportCSV(buf, start, end, o, meta, sep = ',') {
  const q = s => /[",;\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  const safe = s => (o.format === 'udec' || o.format === 'sdec') && !/\s/.test(s) ? s : '="' + s.replace(/"/g, '""') + '"';
  const parts = [['Address', 'Row', ...colLabels(o), 'ASCII'].map(q).join(sep) + '\r\n'];
  let chunk = [];
  for (const r of dumpRows(buf, start, end, o)) {
    chunk.push(['="0x' + r.addr + '"', r.row, ...r.cells.map(c => c === '' ? '' : safe(c)), q(r.ascii.replace(/\s+$/, ''))].join(sep));
    if (chunk.length >= 4096) { parts.push(chunk.join('\r\n') + '\r\n'); chunk = []; }
  }
  if (chunk.length) parts.push(chunk.join('\r\n') + '\r\n');
  return new Blob(['﻿', ...parts], { type: 'text/csv' });
}

/* ---------- minimal ZIP (stored) ---------- */
function zipStore(files) {          /* files: [{name, data:Uint8Array}] */
  const enc = new TextEncoder(), parts = [], central = [];
  let off = 0;
  const u16 = v => [v & 255, v >> 8 & 255], u32 = v => [v & 255, v >> 8 & 255, v >> 16 & 255, v >>> 24 & 255];
  const d = new Date(), dt = ((d.getFullYear() - 1980) << 25) | ((d.getMonth() + 1) << 21) | (d.getDate() << 16) | (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  for (const f of files) {
    const name = enc.encode(f.name), crc = crc32(f.data), n = f.data.length;
    const lh = new Uint8Array([0x50, 0x4B, 3, 4, ...u16(20), ...u16(0), ...u16(0), ...u32(dt), ...u32(crc), ...u32(n), ...u32(n), ...u16(name.length), ...u16(0)]);
    parts.push(lh, name, f.data);
    central.push(new Uint8Array([0x50, 0x4B, 1, 2, ...u16(20), ...u16(20), ...u16(0), ...u16(0), ...u32(dt), ...u32(crc), ...u32(n), ...u32(n), ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(off)]), name);
    off += lh.length + name.length + n;
  }
  const csize = central.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array([0x50, 0x4B, 5, 6, 0, 0, 0, 0, ...u16(files.length), ...u16(files.length), ...u32(csize), ...u32(off), 0, 0]);
  return new Blob([...parts, ...central, eocd]);
}

/* ---------- XLSX: sheets "Dump", "Sector map", "Info" ---------- */
function exportXLSX(buf, start, end, o, meta, sectors) {
  const X = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
  const sst = new Map(), sstList = [];
  const S = s => { let i = sst.get(s); if (i == null) { i = sstList.length; sst.set(s, i); sstList.push(s); } return i; };
  const numeric = o.format === 'udec' || o.format === 'sdec';
  const cStr = (s, st = 0) => `<c t="s"${st ? ` s="${st}"` : ''}><v>${S(s)}</v></c>`;
  const cNum = (n, st = 0) => `<c${st ? ` s="${st}"` : ''}><v>${n}</v></c>`;
  const sheet = (rows, cols, freeze = true) =>
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    (freeze ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>' : '') +
    '<cols>' + cols.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('') + '</cols><sheetData>' + rows + '</sheetData></worksheet>';
  const labels = colLabels(o);
  const MAXROWS = 1000000;
  const dumpSheets = [];
  let rows = ['<row>' + ['Address', 'Row', ...labels, 'ASCII'].map(s => cStr(s, 1)).join('') + '</row>'], n = 0;
  const cw = Math.max(4, cellWidth(o.format, o.group === 'nib' ? 'nib' : o.group) * (o.group === 'nib' ? 2 : 1) + 2);
  const cols = [12, 8, ...labels.map(() => cw), Math.max(10, o.bpr + 2)];
  for (const r of dumpRows(buf, start, end, o)) {
    rows.push('<row>' + cStr('0x' + r.addr) + cNum(r.row) + r.cells.map(c => c === '' ? '<c/>' : (numeric && !/\s/.test(c) ? cNum(c) : cStr(c))).join('') + cStr(r.ascii.replace(/\s+$/, '')) + '</row>');
    if (++n % MAXROWS === 0) { dumpSheets.push(sheet(rows.join(''), cols)); rows = [rows[0]]; }
  }
  if (rows.length > 1 || !dumpSheets.length) dumpSheets.push(sheet(rows.join(''), cols));
  /* sector map */
  const sr = ['<row>' + ['#', 'Start', 'End', 'Size', 'Status', 'Used bytes', 'Used %', 'CRC32', 'Modified'].map(s => cStr(s, 1)).join('') + '</row>'];
  for (const s of sectors) sr.push('<row>' + cNum(s.index) + cStr('0x' + hx(s.start, 6)) + cStr('0x' + hx(s.end - 1, 6)) + cNum(s.end - s.start) + cStr(s.status) + cNum(s.used) + cNum((100 * s.used / (s.end - s.start)).toFixed(1)) + cStr(hx(s.crc, 8)) + cStr(s.modified ? 'yes' : '') + '</row>');
  const mapSheet = sheet(sr.join(''), [6, 12, 12, 10, 12, 12, 9, 12, 10]);
  const info = [['Chip', meta.chip], ['Bus', meta.bus], ['Chip size', meta.size + ' bytes'], ['Range', `0x${hx(start, 6)} - 0x${hx(end - 1, 6)}`], ['Bytes', end - start],
    ['Format', fmtDesc(o)], ['CRC32 (range)', hx(crc32(buf, start, end), 8)], ['Source', meta.source || ''], ['Created', new Date().toLocaleString()], ['Tool', 'MemProg Studio']];
  const infoSheet = sheet(info.map(([k, v]) => '<row>' + cStr(k, 1) + (typeof v === 'number' ? cNum(v) : cStr(String(v))) + '</row>').join(''), [18, 48], false);
  const sheets = [...dumpSheets.map((x, i) => ({ name: dumpSheets.length > 1 ? `Dump ${i + 1}` : 'Dump', xml: x })), { name: 'Sector map', xml: mapSheet }, { name: 'Info', xml: infoSheet }];
  const enc = new TextEncoder();
  const ss = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' + sstList.length + '" uniqueCount="' + sstList.length + '">' + sstList.map(s => `<si><t xml:space="preserve">${X(s)}</t></si>`).join('') + '</sst>';
  const styles = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="10"/><name val="Consolas"/></font><font><b/><sz val="10"/><name val="Consolas"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8EEF5"/></patternFill></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>';
  const files = [
    { name: '[Content_Types].xml', xml: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' + sheets.map((s, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('') + '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>' },
    { name: '_rels/.rels', xml: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>' },
    { name: 'xl/workbook.xml', xml: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' + sheets.map((s, i) => `<sheet name="${X(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') + '</sheets></workbook>' },
    { name: 'xl/_rels/workbook.xml.rels', xml: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + sheets.map((s, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join('') + `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId${sheets.length + 2}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>` },
    ...sheets.map((s, i) => ({ name: `xl/worksheets/sheet${i + 1}.xml`, xml: s.xml })),
    { name: 'xl/sharedStrings.xml', xml: ss },
    { name: 'xl/styles.xml', xml: styles },
  ];
  return zipStore(files.map(f => ({ name: f.name, data: enc.encode(f.xml) })));
}

/* ---------- PDF (Courier, no external library) ---------- */
function exportPDF(buf, start, end, o, meta) {
  const lab = colLabels(o);
  const sample = Array.from(dumpRows(buf, start, Math.min(end, start + o.bpr), o))[0];
  const W = Math.max(...(sample ? sample.cells.map(c => c.length) : [2]), ...lab.map(l => l.length));
  const aw = addrWidth((o.base || 0) + buf.length) + 2;
  const lineOf = r => (o.addr === 'row' ? ('R' + r.row) : o.addr === 'dec' ? String(r.dec) : r.addr).padEnd(aw) + r.cells.map(c => c.padStart(W)).join(' ') + (o.ascii ? '  |' + r.ascii + '|' : '');
  const head = (o.addr === 'row' ? 'Row' : 'Address').padEnd(aw) + lab.map(l => l.padStart(W)).join(' ') + (o.ascii ? '  ASCII' : '');
  const chars = Math.max(head.length, sample ? lineOf(sample).length : 80);
  const PW = 842, PH = 595, M = 32;
  const fs = Math.min(9, Math.max(4, (PW - 2 * M) / (chars * 0.6)));
  const lead = fs * 1.25, perPage = Math.floor((PH - 2 * M - 38) / lead);
  const lines = Array.from(dumpRows(buf, start, end, o), lineOf);
  const pages = Math.max(1, Math.ceil(lines.length / perPage));
  const pe = s => s.replace(/[\\()]/g, m => '\\' + m).replace(/[^\x20-\x7E]/g, '.');
  const objs = [];  /* index = obj number - 1 */
  objs[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>';
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Courier-Bold >>';
  const kids = [];
  const crc = hx(crc32(buf, start, end), 8);
  for (let p = 0; p < pages; p++) {
    const pageNo = 6 + p * 2, contNo = pageNo + 1;
    kids.push(pageNo + ' 0 R');
    let s = `BT /F2 11 Tf ${M} ${PH - M - 4} Td (${pe('MemProg memory dump - ' + meta.chip)}) Tj ET\n`;
    s += `BT /F1 8 Tf ${M} ${PH - M - 16} Td (${pe(`Range 0x${hx(start, 6)}-0x${hx(end - 1, 6)}  ${end - start} bytes  ${fmtDesc(o)}  CRC32 ${crc}`)}) Tj ET\n`;
    s += `BT /F1 8 Tf ${PW - M - 70} ${PH - M - 4} Td (${pe(`Page ${p + 1} / ${pages}`)}) Tj ET\n`;
    s += `0.6 w ${M} ${PH - M - 22} m ${PW - M} ${PH - M - 22} l S\n`;
    s += `BT /F2 ${fs.toFixed(2)} Tf ${lead.toFixed(2)} TL ${M} ${PH - M - 22 - lead} Td (${pe(head)}) Tj ET\n`;
    s += `BT /F1 ${fs.toFixed(2)} Tf ${lead.toFixed(2)} TL ${M} ${PH - M - 22 - 2 * lead - 2} Td\n`;
    for (const l of lines.slice(p * perPage, (p + 1) * perPage)) s += `(${pe(l)}) Tj T*\n`;
    s += 'ET\n';
    s += `BT /F1 7 Tf ${M} ${M - 14} Td (${pe('Generated by MemProg Studio ' + new Date().toLocaleString())}) Tj ET\n`;
    objs[pageNo - 1] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contNo} 0 R >>`;
    objs[contNo - 1] = `<< /Length ${s.length} >>\nstream\n${s}endstream`;
  }
  objs[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages} >>`;
  objs[4] = '<< /Producer (MemProg Studio) >>';
  let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offs = [];
  const bin = [];
  let pos = 0;
  const push = s => { const b = Uint8Array.from(s, ch => ch.charCodeAt(0) & 0xFF); bin.push(b); pos += b.length; };
  push(out);
  for (let i = 0; i < objs.length; i++) { offs[i] = pos; push(`${i + 1} 0 obj\n${objs[i]}\nendobj\n`); }
  const xref = pos;
  let x = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (const f of offs) x += String(f).padStart(10, '0') + ' 00000 n \n';
  x += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  push(x);
  return new Blob(bin, { type: 'application/pdf' });
}

/* ---------- binary images ---------- */
function toIntelHex(buf, start, end, base = 0, recLen = 32) {
  const lines = [];
  const rec = (type, addr, data) => {
    const b = [data.length, (addr >> 8) & 255, addr & 255, type, ...data];
    const sum = (0x100 - (b.reduce((a, v) => a + v, 0) & 255)) & 255;
    lines.push(':' + b.map(v => hx(v)).join('') + hx(sum));
  };
  let upper = -1;
  for (let a = start; a < end; a += recLen) {
    const abs = base + a, up = abs >>> 16;
    if (up !== upper) { rec(4, 0, [(up >> 8) & 255, up & 255]); upper = up; }
    const n = Math.min(recLen, end - a, 0x10000 - (abs & 0xFFFF));
    const d = buf.subarray(a, a + n);
    if (d.every(v => v === 0xFF)) { a += n - recLen; continue; }   /* skip erased lines */
    rec(0, abs & 0xFFFF, Array.from(d));
    a += n - recLen;
  }
  rec(1, 0, []);
  return new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/plain' });
}
function toSRec(buf, start, end, base = 0, recLen = 32) {
  const top = base + end, t = top > 0xFFFFFF ? 3 : top > 0xFFFF ? 2 : 1, ab = t + 1;
  const lines = [];
  const rec = (type, addr, data, abytes) => {
    const a = []; for (let i = abytes - 1; i >= 0; i--) a.push((addr >>> (8 * i)) & 255);
    const b = [a.length + data.length + 1, ...a, ...data];
    lines.push('S' + type + b.map(v => hx(v)).join('') + hx((~b.reduce((s, v) => s + v, 0)) & 255));
  };
  rec(0, 0, Array.from(new TextEncoder().encode('MemProg')), 2);
  let count = 0;
  for (let a = start; a < end; a += recLen) {
    const d = buf.subarray(a, Math.min(end, a + recLen));
    if (d.every(v => v === 0xFF)) continue;
    rec(t, base + a, Array.from(d), ab); count++;
  }
  if (count <= 0xFFFF) rec(5, count, [], 2);
  rec(10 - t, 0, [], ab);
  return new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/plain' });
}

/* parse .bin / .hex / .s19/.s28/.s37/.srec -> {data, min, max} with absolute addresses */
function parseImage(name, bytes) {
  const text = () => new TextDecoder('latin1').decode(bytes);
  const lower = name.toLowerCase();
  const looksHex = /\.(hex|ihex|ihx|a43|mcs)$/.test(lower) || (bytes[0] === 0x3A && /^:[0-9A-F]{10}/i.test(text().slice(0, 12)));
  const looksSrec = /\.(s19|s28|s37|srec|mot|s)$/.test(lower) || (bytes[0] === 0x53 && /^S[0-9][0-9A-F]{6}/i.test(text().slice(0, 8)));
  if (!looksHex && !looksSrec) return { data: bytes, min: 0, max: bytes.length, kind: 'binary' };
  const chunks = []; let min = Infinity, max = 0;
  const put = (a, d) => { chunks.push([a, d]); min = Math.min(min, a); max = Math.max(max, a + d.length); };
  const lines = text().split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (looksHex) {
    let upper = 0;
    for (const [i, l] of lines.entries()) {
      if (l[0] !== ':') continue;
      const b = parseHexBytes(l.slice(1)); if (!b || b.length < 5) throw new Error(`bad Intel HEX line ${i + 1}`);
      if ((b.reduce((s, v) => s + v, 0) & 255) !== 0) throw new Error(`checksum error in Intel HEX line ${i + 1}`);
      const n = b[0], addr = (b[1] << 8) | b[2], type = b[3], d = b.subarray(4, 4 + n);
      if (type === 0) put(upper + addr, d.slice());
      else if (type === 1) break;
      else if (type === 2) upper = ((d[0] << 8) | d[1]) * 16;
      else if (type === 4) upper = ((d[0] << 8) | d[1]) * 65536;
    }
  } else {
    for (const [i, l] of lines.entries()) {
      if (l[0] !== 'S') continue;
      const t = +l[1], b = parseHexBytes(l.slice(2));
      if (!b) throw new Error(`bad S-record line ${i + 1}`);
      if ((b.reduce((s, v) => s + v, 0) & 255) !== 0xFF) throw new Error(`checksum error in S-record line ${i + 1}`);
      const ab = { 1: 2, 2: 3, 3: 4 }[t]; if (!ab) continue;
      let a = 0; for (let k = 0; k < ab; k++) a = a * 256 + b[1 + k];
      put(a, b.slice(1 + ab, b.length - 1));
    }
  }
  if (!chunks.length) throw new Error('no data records in ' + name);
  const data = new Uint8Array(max - min).fill(0xFF);
  for (const [a, d] of chunks) data.set(d, a - min);
  return { data, min, max, kind: looksHex ? 'Intel HEX' : 'S-record' };
}
