/* ===== app_view.js : viewer, inspector, find, fill, export, files ========= */
'use strict';

function viewOpts() {
  const g = $('#vGroup').value;
  return { format: $('#vFormat').value, group: g === 'nib' ? 'nib' : +g, endian: $('#vEndian').value, bpr: +$('#vBpr').value,
    addr: $('#vAddr').value, ascii: $('#vAscii').checked, diff: $('#vDiff').checked, upper: S.settings.upper };
}
function applyView() { hv.setOptions(viewOpts()); LS.set('view', viewOpts()); $('#vEndian').disabled = ['nib', '1'].includes($('#vGroup').value) || $('#vFormat').value === 'ascii'; }

/* ---------- inspector ---------- */
function renderInspector(off, sel) {
  const box = $('#inspector'), b = S.buf;
  if (!b.length) { box.innerHTML = ''; return; }
  const bpr = hv.o.bpr, row = Math.floor(off / bpr), col = off % bpr;
  $('#stCursor').textContent = `0x${hx(off, addrWidth(b.length))} · R${row}:C${col}` + (sel ? ` · sel ${sel.end - sel.start} B` : '');
  const v8 = b[off];
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const can = n => off + n <= b.length;
  const rows = [
    ['Offset', `0x${hx(off, 6)} / ${off}`], ['Row:Col', `${row} : ${col}`],
    ['uint8', v8], ['int8', (v8 << 24) >> 24], ['binary', v8.toString(2).padStart(8, '0')], ['octal', '0' + v8.toString(8)], ['char', isPrint(v8) ? `'${String.fromCharCode(v8)}'` : '–'],
    can(2) && ['uint16 LE', dv.getUint16(off, true)], can(2) && ['uint16 BE', dv.getUint16(off, false)], can(2) && ['int16 LE', dv.getInt16(off, true)],
    can(4) && ['uint32 LE', dv.getUint32(off, true)], can(4) && ['uint32 BE', dv.getUint32(off, false)], can(4) && ['int32 LE', dv.getInt32(off, true)],
    can(4) && ['float LE', +dv.getFloat32(off, true).toPrecision(7)], can(8) && ['uint64 LE', dv.getBigUint64(off, true).toString()], can(8) && ['double LE', +dv.getFloat64(off, true).toPrecision(10)],
    S.ref && ['device', `0x${hx(S.ref[off])}${S.ref[off] !== v8 ? ' (differs)' : ''}`],
  ].filter(Boolean);
  box.innerHTML = '';
  box.append(el('h5', null, 'Cursor'), el('table', null, rows.map(([k, v]) => el('tr', null, el('td', null, k), el('td', null, String(v))))));
  const bits = el('div', { class: 'bits', title: 'Click a bit to toggle it' });
  for (let i = 7; i >= 0; i--) bits.append(el('span', { class: (v8 >> i) & 1 ? 'on' : '', onclick: () => hv.setBytes(off, new Uint8Array([S.buf[off] ^ (1 << i)]), 'toggle bit') }, 'D' + i));
  box.append(el('h5', null, 'Bits'), bits);
  if (S.chip && isFlashBus(S.chip.bus)) {
    const sec = sectorSize(S.chip), s = off - off % sec;
    box.append(el('h5', null, 'Sector'), el('table', null, el('tr', null, el('td', null, 'index'), el('td', null, String(s / sec))), el('tr', null, el('td', null, 'range'), el('td', null, `0x${hx(s, 5)}–0x${hx(s + sec - 1, 5)}`))));
  }
  if (sel) {
    const n = sel.end - sel.start, sm = sums(b, sel.start, sel.end);
    box.append(el('h5', null, 'Selection'), el('table', null,
      [['start', '0x' + hx(sel.start, 6)], ['end', '0x' + hx(sel.end - 1, 6)], ['length', `${n} (0x${hx(n)})`], ['CRC32', hx(crc32(b, sel.start, sel.end), 8)], ['sum8', '0x' + hx(sm.sum8)], ['xor8', '0x' + hx(sm.xor8)], ['entropy', entropy(b, sel.start, sel.end).toFixed(2) + ' bit/B']]
        .map(([k, v]) => el('tr', null, el('td', null, k), el('td', null, v)))));
  }
}

/* ---------- go to: 0x1F00, 1F00, #4096 (dec), R12:C3, 12:3, +0x10 / -16 (relative) ---------- */
function gotoText(t) {
  t = t.trim(); if (!t) return;
  let off;
  const rc = t.match(/^r?(\d+)\s*[:,]\s*c?(\d+)$/i) || t.match(/^r(\d+)$/i);
  if (rc) off = (+rc[1]) * hv.o.bpr + (rc[2] ? (+rc[2]) * hv.gbytes() : 0);
  else if (/^#\d+$/.test(t)) off = +t.slice(1);
  else if (/^\d+d$/i.test(t)) off = parseInt(t, 10);
  else if (/^[+-]/.test(t)) { const v = parseNum(t.slice(1).replace(/^0x/i, '0x'), NaN); off = hv.cursor + (t[0] === '-' ? -v : v); }
  else off = parseNum(/^[0-9a-f]+$/i.test(t) ? '0x' + t : t, NaN);
  if (!Number.isFinite(off) || off < 0 || off >= S.buf.length) return toast(`"${t}" is outside the buffer (0..0x${hx(S.buf.length - 1)})`, 'warn');
  hv.goto(off); hv.root.focus();
}

/* ---------- results panel (find all, verify, runs, strings, compare) ---------- */
function showResults(title, info, items) {
  $('#results').classList.remove('hidden');
  $('#resTitle').textContent = title; $('#resInfo').textContent = info;
  const list = $('#resList'); list.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const [off, a, b, len] of items) frag.append(el('div', { onclick: () => { hv.goto(off, len || 0); hv.root.focus(); } }, el('span', null, a), el('span', null, b)));
  list.append(frag);
}

/* ---------- find ---------- */
let findPat = null;
function findOpts() {
  const sel = $('#fSel').checked ? hv.selection() : null;
  return { start: sel ? sel.start : 0, end: sel ? sel.end : S.buf.length, align: +$('#fAlign').value };
}
function compileFind() {
  const mode = $('#fMode').value;
  try { findPat = compilePattern(mode, $('#fText').value, { icase: $('#fCase').checked, width: +$('#fWidth').value, endian: $('#fEndian').value }); return true; }
  catch (e) { $('#fStatus').textContent = e.message; $('#fStatus').style.color = 'var(--bad)'; return false; }
}
function findStep(dir) {
  if (!compileFind()) return;
  const sel = hv.selection(), from = sel ? sel.start : hv.cursor;
  const r = findOne(S.buf, findPat, from, dir, findOpts());
  const st = $('#fStatus'); st.style.color = '';
  if (!r) { st.textContent = 'not found'; st.style.color = 'var(--warn)'; return; }
  hv.goto(r.off, r.len); st.textContent = `0x${hx(r.off, 6)}${r.wrapped ? ' (wrapped)' : ''}`;
  LS.set('find', { mode: $('#fMode').value, text: $('#fText').value });
}
function findAllUI() {
  if (!compileFind()) return;
  const t0 = performance.now();
  const r = findAll(S.buf, findPat, findOpts());
  const n = r.starts.length;
  $('#fStatus').style.color = ''; $('#fStatus').textContent = `${n}${r.truncated ? '+' : ''} matches · ${fmtTime(performance.now() - t0)}`;
  hv.setMatches(r.starts, r.lens, Math.max(1, ...Array.from(r.lens.slice(0, 1000))));
  const items = [];
  for (let i = 0; i < Math.min(n, 5000); i++) {
    const o = r.starts[i], len = r.lens[i], pv = S.buf.subarray(o, o + Math.min(len, 16));
    items.push([o, `0x${hx(o, 6)}`, `R${Math.floor(o / hv.o.bpr)}:C${o % hv.o.bpr}   ${Array.from(pv, x => hx(x)).join(' ')}   ${Array.from(pv, asciiOf).join('')}`, len]);
  }
  showResults(`Find "${$('#fText').value}"`, `${n}${r.truncated ? '+ (limit)' : ''} matches`, items);
  if (n) hv.goto(r.starts[0], r.lens[0]);
}
async function runsUI() {
  const min = el('input', { value: '256' }), val = el('input', { value: '', placeholder: 'any' });
  const ok = await modal('Find runs of a repeated byte', el('div', { class: 'form' }, el('label', null, 'Minimum length'), min, el('label', null, 'Only value (hex)'), val),
    [{ label: 'Cancel', value: false }, { label: 'Find', value: true, cls: 'primary' }]);
  if (!ok) return;
  const only = val.value.trim() ? parseInt(val.value, 16) : null;
  const runs = findRuns(S.buf, Math.max(2, parseNum(min.value, 256)), only);
  const total = runs.reduce((s, r) => s + r.len, 0);
  hv.setMatches(Float64Array.from(runs.map(r => r.start)), Uint32Array.from(runs.map(r => r.len)), Math.max(1, ...runs.map(r => r.len)));
  showResults('Runs', `${runs.length} runs · ${fmtSize(total)} (${(100 * total / S.buf.length).toFixed(1)}%)`,
    runs.map(r => [r.start, `0x${hx(r.start, 6)}`, `${String(r.len).padStart(8)} × 0x${hx(r.value)}   → 0x${hx(r.start + r.len - 1, 6)}`, r.len]));
}
async function stringsUI() {
  const min = el('input', { value: '6' }), u = el('input', { type: 'checkbox' });
  const ok = await modal('Extract strings', el('div', { class: 'form' }, el('label', null, 'Minimum characters'), min, el('label', null, 'Also UTF-16LE'), u),
    [{ label: 'Cancel', value: false }, { label: 'Extract', value: true, cls: 'primary' }]);
  if (!ok) return;
  const st = findStrings(S.buf, Math.max(2, parseNum(min.value, 6)), u.checked);
  hv.setMatches(Float64Array.from(st.map(s => s.start)), Uint32Array.from(st.map(s => s.len)), Math.max(1, ...st.map(s => s.len)));
  showResults('Strings', `${st.length} strings`, st.map(s => [s.start, `0x${hx(s.start, 6)}`, (s.enc === 'utf16' ? 'U ' : '  ') + s.text.slice(0, 160), s.len]));
}

/* ---------- fill ---------- */
async function fillUI() {
  const sel = hv.selection() || { start: hv.cursor, end: S.buf.length };
  const st = el('input', { value: '0x' + hx(sel.start) }), ln = el('input', { value: '0x' + hx(sel.end - sel.start) });
  const kind = el('select', null, [['value', 'Value (hex bytes, repeated)'], ['inc', 'Incrementing 00 01 02…'], ['dec', 'Decrementing FF FE…'], ['rand', 'Random'], ['text', 'Text (repeated)'], ['addr', 'Address low byte'], ['crc', 'Write CRC32 at end (LE)']].map(([v, t]) => el('option', { value: v }, t)));
  const val = el('input', { value: 'FF' });
  const ok = await modal('Fill', el('div', { class: 'form' }, el('label', null, 'Start'), st, el('label', null, 'Length'), ln, el('label', null, 'Pattern'), kind, el('label', null, 'Value / text'), val),
    [{ label: 'Cancel', value: false }, { label: 'Fill', value: true, cls: 'primary' }]);
  if (!ok) return;
  const s = parseNum(st.value, 0), n = parseNum(ln.value, 0);
  if (!(n > 0 && s + n <= S.buf.length)) return toast('range outside buffer', 'err');
  let d = new Uint8Array(n);
  if (kind.value === 'value') { const p = parseHexBytes(val.value); if (!p || !p.length) return toast('enter hex bytes like "DE AD" or "FF"', 'err'); for (let i = 0; i < n; i++) d[i] = p[i % p.length]; }
  else if (kind.value === 'inc') for (let i = 0; i < n; i++) d[i] = i & 255;
  else if (kind.value === 'dec') for (let i = 0; i < n; i++) d[i] = 255 - (i & 255);
  else if (kind.value === 'rand') for (let i = 0; i < n; i += 65536) crypto.getRandomValues(d.subarray(i, Math.min(n, i + 65536)));
  else if (kind.value === 'text') { const t = new TextEncoder().encode(val.value || ' '); for (let i = 0; i < n; i++) d[i] = t[i % t.length]; }
  else if (kind.value === 'addr') for (let i = 0; i < n; i++) d[i] = (s + i) & 255;
  else if (kind.value === 'crc') { if (n < 5) return toast('need at least 5 bytes', 'err'); d = S.buf.slice(s, s + n); new DataView(d.buffer).setUint32(n - 4, crc32(S.buf, s, s + n - 4), true); }
  hv.setBytes(s, d, 'fill'); toast(`Filled ${fmtSize(n)}`, 'ok');
}

/* ---------- bookmarks ---------- */
function renderBookmarks() {
  const s = $('#bookmarks'); s.innerHTML = '<option value="">Bookmarks</option>';
  for (const [name, off] of Object.entries(LS.get('bookmarks', {}))) s.append(el('option', { value: off }, `${name} – 0x${hx(+off, 5)}`));
  s.append(el('option', { value: 'clear' }, '✕ clear all'));
}
async function addBookmark() {
  const inp = el('input', { value: `@0x${hx(hv.cursor, 5)}` });
  const name = await modal('Bookmark', el('div', { class: 'form' }, el('label', null, 'Name'), inp), [{ label: 'Cancel', value: null }, { label: 'Save', value: () => inp.value, cls: 'primary' }]);
  if (!name) return;
  const b = LS.get('bookmarks', {}); b[name] = hv.cursor; LS.set('bookmarks', b); renderBookmarks();
}

/* ---------- sector list (map + xlsx) ---------- */
function sectorList(block) {
  const out = [], b = S.buf;
  for (let s = 0, i = 0; s < b.length; s += block, i++) {
    const e = Math.min(b.length, s + block);
    let used = 0, zero = 0, mod = false, diff = false;
    for (let k = s; k < e; k++) { const v = b[k]; if (v !== 0xFF) used++; if (v === 0) zero++; }
    for (let k = s >> 3; k < (e + 7) >> 3; k++) if (hv.dirty[k]) { mod = true; break; }
    if (S.ref) for (let k = s; k < e; k++) if (S.ref[k] !== b[k]) { diff = true; break; }
    out.push({ index: i, start: s, end: e, used, zero, modified: mod, diff, crc: crc32(b, s, e), status: used === 0 ? 'blank' : zero === e - s ? 'zero' : 'data' });
  }
  return out;
}

/* ---------- export ---------- */
async function exportUI() {
  if (!S.buf.length) return toast('Buffer is empty', 'warn');
  const vo = viewOpts(), sel = hv.selection();
  const fmt = el('select', null, [['xlsx', 'Excel workbook (.xlsx) – dump + sector map + info'], ['csv', 'CSV (.csv)'], ['txt', 'Text dump (.txt)'], ['pdf', 'PDF (.pdf)'], ['map', 'Sector map only (.csv)']].map(([v, t]) => el('option', { value: v }, t)));
  const rng = el('select', null, [['all', `Whole buffer (${fmtSize(S.buf.length)})`], sel && ['sel', `Selection (${fmtSize(sel.end - sel.start)})`], ['view', 'Visible rows'], ['custom', 'Custom range']].filter(Boolean).map(([v, t]) => el('option', { value: v }, t)));
  const cs = el('input', { value: '0x0' }), cl = el('input', { value: '0x' + hx(Math.min(S.buf.length, 4096)) });
  const f2 = el('select', null, Object.entries(FMT).map(([k, v]) => el('option', { value: k, selected: k === vo.format }, v.label)));
  const g2 = el('select', null, [['nib', '4-bit'], ['1', '1 byte'], ['2', '2 bytes'], ['4', '4 bytes'], ['8', '8 bytes']].map(([v, t]) => el('option', { value: v, selected: String(vo.group) === v }, t)));
  const e2 = el('select', null, [['le', 'Little endian'], ['be', 'Big endian']].map(([v, t]) => el('option', { value: v, selected: vo.endian === v }, t)));
  const b2 = el('select', null, [8, 16, 32, 64].map(v => el('option', { selected: vo.bpr === v }, v)));
  const sep = el('select', null, [[',', 'comma'], [';', 'semicolon (EU Excel)'], ['\t', 'tab']].map(([v, t]) => el('option', { value: v }, t)));
  const go = await modal('Export memory map', el('div', { class: 'form' },
    el('label', null, 'Format'), fmt, el('label', null, 'Range'), rng, el('label', null, 'Custom start'), cs, el('label', null, 'Custom length'), cl,
    el('label', null, 'Values as'), f2, el('label', null, 'Grouping'), g2, el('label', null, 'Byte order'), e2, el('label', null, 'Bytes per row'), b2, el('label', null, 'CSV separator'), sep),
    [{ label: 'Cancel', value: false }, { label: 'Export', value: true, cls: 'primary' }]);
  if (!go) return;
  let start = 0, end = S.buf.length;
  if (rng.value === 'sel') { start = sel.start; end = sel.end; }
  else if (rng.value === 'view') { start = hv.top * hv.o.bpr; end = Math.min(S.buf.length, start + hv.visRows() * hv.o.bpr); }
  else if (rng.value === 'custom') { start = parseNum(cs.value, 0); end = Math.min(S.buf.length, start + parseNum(cl.value, 0)); }
  if (!(end > start)) return toast('empty range', 'err');
  const o = Object.assign({}, vo, { format: f2.value, group: g2.value === 'nib' ? 'nib' : +g2.value, endian: e2.value, bpr: +b2.value, base: 0 });
  if (o.bpr % (o.group === 'nib' ? 1 : o.group)) o.bpr = Math.max(+o.group, 8);
  const n = end - start, limits = { xlsx: 4 << 20, pdf: 1 << 20, csv: 64 << 20, txt: 64 << 20, map: Infinity };
  if (n > limits[fmt.value] && !(await confirmBox('Large export', `${fmtSize(n)} as ${fmt.value.toUpperCase()} is very large (limit ${fmtSize(limits[fmt.value])} recommended) and may take a long time or run out of memory. Continue?`))) return;
  const meta = { chip: S.chip ? S.chip.name : 'buffer', bus: S.chip ? BUS_LABEL[S.chip.bus] : '', size: S.buf.length, source: S.ref ? 'device read + edits' : 'buffer' };
  const base = `${(S.chip ? S.chip.name.split(/[ /]/)[0] : 'memory')}_${hx(start, 6)}-${hx(end - 1, 6)}_${stamp()}`;
  status('Exporting…'); await sleep(20);
  const t0 = performance.now();
  try {
    let blob, ext;
    if (fmt.value === 'xlsx') { blob = exportXLSX(S.buf, start, end, o, meta, sectorList(mapBlockSize())); ext = 'xlsx'; }
    else if (fmt.value === 'csv') { blob = exportCSV(S.buf, start, end, o, meta, sep.value); ext = 'csv'; }
    else if (fmt.value === 'txt') { blob = exportText(S.buf, start, end, o, meta); ext = 'txt'; }
    else if (fmt.value === 'pdf') { blob = exportPDF(S.buf, start, end, o, meta); ext = 'pdf'; }
    else {
      const rows = sectorList(mapBlockSize()).map(s => [s.index, '0x' + hx(s.start, 6), '0x' + hx(s.end - 1, 6), s.end - s.start, s.status, s.used, (100 * s.used / (s.end - s.start)).toFixed(1), hx(s.crc, 8), s.modified ? 'yes' : ''].join(sep.value));
      blob = new Blob(['#,Start,End,Size,Status,Used,Used%,CRC32,Modified\r\n'.replace(/,/g, sep.value) + rows.join('\r\n')], { type: 'text/csv' }); ext = 'csv';
    }
    download(blob, `${base}${fmt.value === 'map' ? '_map' : ''}.${ext}`);
    log(`exported ${fmtSize(n)} as ${ext.toUpperCase()} (${fmtSize(blob.size)}) in ${fmtTime(performance.now() - t0)}`, 'ok');
    status('Export done');
  } catch (e) { toast('Export failed: ' + e.message, 'err'); log('export: ' + e.message, 'err'); }
}

/* ---------- save image / open ---------- */
async function saveImageUI() {
  if (!S.buf.length) return;
  const sel = hv.selection();
  const f = el('select', null, [['bin', 'Raw binary (.bin)'], ['hex', 'Intel HEX (.hex)'], ['srec', 'Motorola S-record (.s19/.s28/.s37)']].map(([v, t]) => el('option', { value: v }, t)));
  const r = el('select', null, [['all', 'Whole buffer'], sel && ['sel', 'Selection']].filter(Boolean).map(([v, t]) => el('option', { value: v }, t)));
  const base = el('input', { value: '0x0', title: 'Address the image is linked at (HEX/S-record)' });
  const go = await modal('Save image', el('div', { class: 'form' }, el('label', null, 'Format'), f, el('label', null, 'Range'), r, el('label', null, 'Base address'), base),
    [{ label: 'Cancel', value: false }, { label: 'Save', value: true, cls: 'primary' }]);
  if (!go) return;
  const s = r.value === 'sel' ? sel.start : 0, e = r.value === 'sel' ? sel.end : S.buf.length, b = parseNum(base.value, 0);
  const name = `${S.chip ? S.chip.name.split(/[ /]/)[0] : 'image'}_${stamp()}`;
  if (f.value === 'bin') download(S.buf.slice(s, e), name + '.bin');
  else if (f.value === 'hex') download(toIntelHex(S.buf, s, e, b), name + '.hex');
  else { const t = b + e > 0xFFFFFF ? 's37' : b + e > 0xFFFF ? 's28' : 's19'; download(toSRec(S.buf, s, e, b), name + '.' + t); }
  log(`saved ${fmtSize(e - s)} as ${f.value}`, 'ok');
}
async function openFile(file) {
  if (!file) file = await pickFile('.bin,.rom,.img,.hex,.ihex,.ihx,.s19,.s28,.s37,.srec,.mot,*/*');
  if (!file) return;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const img = parseImage(file.name, bytes);
    let at = 0;
    if (img.kind !== 'binary' && img.min) {
      const ans = await modal('Load address', el('p', { html: `${esc(file.name)} contains data from <b>0x${hx(img.min)}</b> to 0x${hx(img.max - 1)}. Load it at…` }),
        [{ label: `0x${hx(img.min)} (file address)`, value: img.min }, { label: '0 (strip offset)', value: 0, cls: 'primary' }]);
      if (ans == null) return; at = ans;
    }
    if (!S.chip || !S.buf.length) { S.buf = new Uint8Array(at + img.data.length).fill(0xFF); S.ref = null; hv.setData(S.buf); }
    let data = img.data;
    if (at + data.length > S.buf.length) {
      toast(`${file.name} (${fmtSize(at + data.length)}) is larger than ${S.chip ? S.chip.name : 'the buffer'} – truncated`, 'warn', 6000);
      data = data.subarray(0, Math.max(0, S.buf.length - at));
    }
    if (data.length < S.buf.length - at && img.kind === 'binary' && S.chip && data.length < S.chip.size) log(`${file.name} is ${fmtSize(data.length)}, chip is ${fmtSize(S.chip.size)}: rest of the buffer unchanged`, 'warn');
    hv.setBytes(at, data, 'load ' + file.name);
    hv.goto(at);
    log(`loaded ${file.name} (${img.kind}, ${fmtSize(data.length)}) at 0x${hx(at)} · CRC32 ${hx(crc32(data), 8)}`, 'ok');
    toast(`Loaded ${file.name}`, 'ok');
    updBufInfo(); mapDirty = true;
  } catch (e) { toast('Cannot load: ' + e.message, 'err'); log('open: ' + e.message, 'err'); }
}
