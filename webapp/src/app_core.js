/* ===== app_core.js : state, log, progress, connection, chips, device ops === */
'use strict';
const DB = window.MEMPROG_CHIPDB || { chips: [], pinouts: {}, busCodes: {}, flagBits: {} };
const S = {
  cl: null, tr: null, chip: null, buf: new Uint8Array(0), ref: null,
  busy: false, cancel: false, vdev: null, lastHealth: null, cmp: null,
  settings: Object.assign({ theme: 'dark', upper: true, sounds: true, confirm: true, verifyMode: 'readback', frames: false, maxChunk: 4096 }, LS.get('settings', {})),
  custom: LS.get('customChips', []),
};
const BUS_LABEL = { spi_nor: 'SPI NOR flash', spi_eeprom: 'SPI EEPROM / FRAM', i2c: 'I2C EEPROM / FRAM', microwire: 'Microwire EEPROM', par_sram: 'Parallel SRAM', par_eeprom: 'Parallel EEPROM', par_flash: 'Parallel flash', par_eprom: 'UV EPROM' };
const isFlashBus = b => b === 'spi_nor' || b === 'par_flash';
const allChips = () => DB.chips.concat(S.custom.map(c => Object.assign({ custom: true }, c)));
let hv = null;

/* ---------- log ---------- */
let logN = 0, errN = 0;
function log(msg, level = 'info') {
  const out = $('#logOut'); if (!out) return;
  const t = new Date().toTimeString().slice(0, 8);
  out.append(el('div', { class: level }, el('span', { class: 't' }, t), msg));
  if (++logN > 4000) { out.firstChild.remove(); logN--; }
  out.scrollTop = out.scrollHeight;
  if (level === 'err') { errN++; $('#logCount').textContent = errN ? '●' : ''; }
}

/* ---------- busy / progress ---------- */
let progT0 = 0, progBytes = 0;
function setBusy(on, label) {
  S.busy = on; S.cancel = false;
  $$('.op, #btnDetect, #btnHealthRun, #btnConnect').forEach(b => b.disabled = on);
  $('#btnCancel').classList.toggle('hidden', !on);
  $('#devBadge').classList.toggle('busy', on);
  if (on) { progT0 = performance.now(); progBytes = 0; progress(null, label); }
  else { $('#prog').classList.remove('ind'); $('#stSpeed').textContent = ''; }
}
function progress(frac, label, bytes) {
  const p = $('#prog');
  if (frac == null) { p.classList.add('ind'); }
  else { p.classList.remove('ind'); $('#progBar').style.width = (clamp(frac, 0, 1) * 100).toFixed(1) + '%'; }
  if (label) $('#stText').textContent = label;
  if (bytes != null) {
    progBytes = bytes;
    const dt = (performance.now() - progT0) / 1000;
    if (dt > 0.3 && frac > 0.01) {
      const eta = dt / frac - dt;
      $('#stSpeed').textContent = `${fmtSize(Math.round(bytes / dt))}/s · ETA ${fmtTime(eta * 1000)}`;
    }
  }
}
function status(text) { $('#stText').textContent = text; }
function checkCancel() { if (S.cancel) throw new Error('cancelled'); }
function needConn() { if (!S.cl) { toast('Connect a programmer first (or pick “Simulator”).', 'warn'); return false; } return true; }
function needChip() { if (!S.chip) { toast('Select a chip first.', 'warn'); return false; } return true; }

/* ---------- connection ---------- */
function updConnUI() {
  const t = $('#connType').value;
  $('#baud').classList.toggle('hidden', t === 'sim');
  $('#bridgeUrl').classList.toggle('hidden', t !== 'bridge');
  $('#bridgePort').classList.toggle('hidden', t !== 'bridge');
  LS.set('conn', { type: t, baud: $('#baud').value, url: $('#bridgeUrl').value });
}
async function refreshBridgePorts() {
  try {
    const tr = new BridgeTransport($('#bridgeUrl').value);
    const ports = await tr.listPorts(); await tr.close();
    const sel = $('#bridgePort'); sel.innerHTML = '';
    for (const p of ports) sel.append(el('option', { value: p.device }, `${p.device} – ${p.description || ''}`));
    if (!ports.length) sel.append(el('option', { value: '' }, 'no serial ports found'));
    log(`bridge: ${ports.length} serial port(s)`);
  } catch (e) { toast(e.message, 'err'); log(e.message, 'err'); }
}
async function connect() {
  if (S.cl) return disconnect();
  const type = $('#connType').value, baud = +$('#baud').value;
  let tr;
  try {
    $('#btnConnect').disabled = true;
    if (type === 'serial') {
      if (!SerialTransport.available()) throw new Error('This browser has no Web Serial: use Chrome / Edge / Opera on desktop, or the Python bridge.');
      tr = new SerialTransport(); await tr.open(baud);
      status('waiting for the board (Arduino resets on connect)…'); await sleep(250);
    } else if (type === 'bridge') {
      tr = new BridgeTransport($('#bridgeUrl').value);
      let port = $('#bridgePort').value;
      if (!port) { const ports = await tr.listPorts(); port = ports.length ? ports[0].device : ''; }
      if (!port) throw new Error('bridge found no serial port');
      await tr.open(port, baud);
    } else {
      S.vdev = S.vdev || new VirtualDevice();
      tr = new SimTransport(S.vdev);
    }
    tr.onLost = e => { log('connection lost: ' + e.message, 'err'); toast('Connection lost', 'err'); disconnect(true); };
    const cl = new MPClient(tr, log);
    const info = await cl.connect(type === 'serial' ? 16 : 6);
    S.cl = cl; S.tr = tr;
    log(`connected: ${info.name} · fw ${info.fw} · proto ${info.proto} · ${info.maxData} B frames · caps 0x${hx(info.caps, 4)} · ${info.logicMv / 1000} V logic`, 'ok');
    const b = $('#devBadge'); b.className = 'badge on'; b.title = `${info.boardName}\nfirmware ${info.fw}`;
    b.querySelector('span').textContent = info.name.replace(/\s*\(.*\)/, '') + ' · ' + capsText(info.caps);
    $('#btnConnect').textContent = 'Disconnect';
    $('#wBoard').value = { 1: 'uno', 2: 'f411', 3: 'mega' }[info.board] || $('#wBoard').value;
    renderChipList(); renderChipInfo(); renderWiring();
    if (S.chip) await configChip(false);
    toast('Connected to ' + info.boardName, 'ok');
  } catch (e) {
    log('connect failed: ' + e.message, 'err'); toast(e.message, 'err', 6000);
    try { if (tr) await tr.close(); } catch { }
  } finally { $('#btnConnect').disabled = false; status('Ready'); }
}
async function disconnect(lost) {
  const tr = S.tr, cl = S.cl; S.cl = null; S.tr = null;
  if (!lost && cl) { try { await cl.idle(); } catch { } }
  if (tr) try { await tr.close(); } catch { }
  const b = $('#devBadge'); b.className = 'badge off'; b.querySelector('span').textContent = 'offline';
  $('#btnConnect').textContent = 'Connect';
  renderChipList(); log('disconnected');
}
function capsText(c) { return [c & CAP.SPI && 'SPI', c & CAP.I2C && 'I2C', c & CAP.MW && 'µWire', c & CAP.PAR && 'Parallel'].filter(Boolean).join('/'); }
async function configChip(announce = true) {
  if (!S.cl || !S.chip) return;
  if (!S.cl.supports(S.chip)) { log(`${S.chip.name}: this firmware build has no ${BUS_LABEL[S.chip.bus]} driver`, 'warn'); return; }
  const chip = Object.assign({}, S.chip, { flags: (S.chip.flags || []).concat($('#optSdpWrite').checked && S.chip.bus === 'par_eeprom' ? ['SDP_WRITE'] : []) });
  await S.cl.config(chip, DB);
  if (announce) log(`configured ${S.chip.name} (${BUS_LABEL[S.chip.bus]}, ${fmtSize(S.chip.size)})`);
}

/* ---------- chips ---------- */
let catFilter = 'All';
function renderCats() {
  const cats = ['All', ...new Set(allChips().map(c => c.custom ? 'Custom' : c.cat))];
  const box = $('#catChips'); box.innerHTML = '';
  for (const c of cats) box.append(el('button', { class: c === catFilter ? 'on' : '', onclick: () => { catFilter = c; renderCats(); renderChipList(); } }, c));
}
function renderChipList() {
  const q = $('#chipSearch').value.trim().toLowerCase();
  const list = allChips().filter(c => (catFilter === 'All' || (catFilter === 'Custom' ? c.custom : c.cat === catFilter)) &&
    (!q || (c.name + ' ' + c.mfr + ' ' + c.cat + ' ' + (c.id || '') + ' ' + fmtSize(c.size)).toLowerCase().includes(q)));
  $('#chipCount').textContent = `${list.length}/${allChips().length}`;
  const box = $('#chipList'); box.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const c of list) {
    const na = S.cl && !S.cl.supports(c);
    frag.append(el('div', { class: 'ci' + (S.chip && S.chip.name === c.name ? ' sel' : '') + (na ? ' na' : ''), role: 'option', title: na ? 'Not in the connected firmware build' : c.mfr, onclick: () => selectChip(c) },
      el('span', null, c.name), el('small', null, fmtSize(c.size))));
  }
  box.append(frag);
  const s = box.querySelector('.sel'); if (s) s.scrollIntoView({ block: 'nearest' });
}
function voltNotes(c) {
  const notes = [];
  const mv = S.cl && S.cl.info ? S.cl.info.logicMv : null;
  if (mv && c.vmax && c.vmax < mv / 1000 - 0.3) notes.push(['bad', `${c.vmin}–${c.vmax} V part on a ${mv / 1000} V board: add a level shifter (e.g. TXS0108 / 74LVC245) and a ${c.vmax < 2.5 ? '1.8' : '3.3'} V supply, or it will be damaged.`]);
  if (mv === 3300 && c.vmin > 3.6 && c.bus.startsWith('par')) notes.push(['', `5 V chip on 3.3 V logic: fine for TTL-level inputs; data lines must be 5 V tolerant (they are on the Black Pill pin map).`]);
  if (mv === 3300 && c.vmin > 3.6 && !c.bus.startsWith('par')) notes.push(['bad', `This chip needs ${c.vmin} V or more: power it from 5 V and level-shift its outputs to 3.3 V.`]);
  if (c.bus === 'par_eprom' && !(c.flags || []).includes('READONLY')) notes.push(['', `Programming needs VPP ${c.vpp} V${(c.flags || []).includes('VCC_HI') ? ` and VCC ${c.vccp} V` : ''} from the VPP module (docs/HARDWARE.md). Reading works without it.`]);
  return notes;
}
function renderChipInfo() {
  const c = S.chip, box = $('#chipInfo');
  if (!c) { box.innerHTML = '<p class="muted">No chip selected.</p>'; return; }
  const rows = [['Maker', c.mfr], ['Type', BUS_LABEL[c.bus]], ['Size', `${fmtSize(c.size)} (${fmtBits(c.size)})`],
    c.page > 1 && ['Page', c.page + ' B'], c.sector && isFlashBus(c.bus) && ['Sector', fmtSize(c.sector)],
    c.id && ['ID', c.id], ['Supply', c.vmin ? `${c.vmin}–${c.vmax} V` : '–'], c.org && ['Org', 'x' + c.org],
    c.bus === 'i2c' && ['Address', '0x' + hx(c.i2c || 0x50) + (c.ab ? ` · ${c.ab}-byte word address` : '')],
    c.vpp && ['VPP', c.vpp + ' V'], c.pkg && ['Package', c.pkg.split('_')[0].toUpperCase()]].filter(Boolean);
  box.innerHTML = '';
  box.append(el('h4', null, c.name), el('table', null, rows.map(([k, v]) => el('tr', null, el('td', null, k), el('td', null, v)))));
  if (S.cl && !S.cl.supports(c)) box.append(el('div', { class: 'note bad' }, `The connected firmware (${S.cl.info.name}) has no ${BUS_LABEL[c.bus]} driver. Flash the matching sketch (e.g. MemProg_All).`));
  for (const [k, t] of voltNotes(c)) box.append(el('div', { class: 'note ' + k }, t));
  if (c.notes) box.append(el('div', { class: 'note' }, c.notes));
}
async function selectChip(c, quiet) {
  if (S.busy) return;
  const prev = S.buf;
  S.chip = c; LS.set('chip', c.name);
  if (prev.length !== c.size) {
    const nb = new Uint8Array(c.size).fill(0xFF);
    nb.set(prev.subarray(0, Math.min(prev.length, c.size)));
    S.buf = nb; S.ref = null; hv.setData(S.buf, null); hv.base = 0;
  }
  $('#optLen').value = '0x' + hx(c.size, 1);
  $('#optSdpWrite').closest('label').classList.toggle('hidden', c.bus !== 'par_eeprom');
  renderChipList(); renderChipInfo(); renderWiring(); updBufInfo(); mapDirty = true;
  if (!quiet) log(`chip: ${c.name}`);
  try { await configChip(); } catch (e) { log('config failed: ' + e.message, 'err'); }
}

/* ---------- range helper ---------- */
function getRange() {
  const size = S.chip ? S.chip.size : S.buf.length;
  if ($('#optWhole').checked) return { start: 0, len: size };
  const start = parseNum($('#optStart').value, 0), len = parseNum($('#optLen').value, size - start);
  if (!(start >= 0 && len > 0 && start + len <= size)) throw new Error(`range 0x${hx(start)}+0x${hx(len)} is outside the chip (0x${hx(size)})`);
  if (S.chip && S.chip.bus === 'microwire' && S.chip.org === 16 && ((start | len) & 1)) throw new Error('x16 Microwire: start and length must be even');
  return { start, len };
}

/* ---------- chunked device I/O ---------- */
const io = {
  async read(addr, len, prog) {
    const out = new Uint8Array(len), step = Math.min(S.cl.chunk(), S.settings.maxChunk);
    for (let o = 0; o < len;) {
      checkCancel();
      const n = Math.min(step - (step % (S.chip && S.chip.bus === 'microwire' ? 2 : 1)), len - o);
      out.set(await S.cl.read(addr + o, n), o); o += n;
      if (prog) prog(o / len, o);
    }
    return out;
  },
  /* page-aligned chunks; opts: progress, skipFF, ref (skip equal), record */
  async write(addr, data, opts = {}) {
    const c = S.chip, page = Math.max(1, c.page || 1);
    let step = Math.min(S.cl.chunk(), S.settings.maxChunk);
    if (c.bus === 'microwire') step -= step % 2;
    const align = page > 1 && page <= step ? page : 1;
    step -= step % align;
    let us = 0, wait = 0, hasWait = false, pages = 0, written = 0;
    for (let o = 0; o < data.length;) {
      checkCancel();
      const n = Math.min(step - ((addr + o) % align), data.length - o);
      const blk = data.subarray(o, o + n);
      let skip = false;
      if (opts.skipFF && blk.every(v => v === 0xFF)) skip = true;
      if (opts.ref && !skip) { const r = opts.ref.subarray(addr + o, addr + o + n); skip = r.length === n && r.every((v, i) => v === blk[i]); }
      if (!skip) {
        const t = await S.cl.write(addr + o, blk);
        if (t.us != null) { us += t.us; pages += c.bus === 'par_flash' || c.bus === 'par_eprom' ? blk.filter(v => v !== 0xFF).length || 1 : Math.ceil(n / page); }
        if (t.wait != null) { wait += t.wait; hasWait = true; }
        written += n;
      }
      o += n;
      if (opts.progress) opts.progress(o / data.length, o);
    }
    return { us, wait: hasWait ? wait : null, pages, written };
  },
};

function markRead(start, data) {
  S.buf.set(data, start);
  if (!S.ref || S.ref.length !== S.buf.length) S.ref = S.buf.slice(); else S.ref.set(data, start);
  hv.ref = S.ref;
  for (let i = start; i < start + data.length; i++) hv.dirty[i >> 3] &= ~(1 << (i & 7));
  hv.invalidate(); mapDirty = true; updBufInfo(); renderInspector(hv.cursor, hv.selection());
}

async function runOp(label, fn) {
  if (S.busy) return;
  if (!needConn() || !needChip()) return;
  if (!S.cl.supports(S.chip)) { toast('This firmware build cannot drive ' + BUS_LABEL[S.chip.bus], 'err'); return; }
  setBusy(true, label + '…');
  const t0 = performance.now();
  try {
    await configChip(false);
    const r = await fn();
    const dt = performance.now() - t0;
    if (r !== false) { status(`${label} done in ${fmtTime(dt)}`); progress(1); }
    return r;
  } catch (e) {
    const msg = e.message === 'cancelled' ? `${label} cancelled` : `${label} failed: ${e.message}`;
    log(msg, e.message === 'cancelled' ? 'warn' : 'err'); status(msg);
    toast(msg + hint(e), e.message === 'cancelled' ? 'warn' : 'err', 7000);
    if (S.settings.sounds && e.message !== 'cancelled') beep(false);
  } finally {
    setBusy(false);
    try { if (S.cl) await S.cl.idle(); } catch { }
  }
}
function hint(e) {
  const c = S.chip; if (!e || !e.status || !c) return '';
  if (e.status === ST.TIMEOUT && c.bus === 'par_eeprom') return ' – Software Data Protection is probably on: Tools › SDP › Disable, or tick “SDP-protected write”.';
  if (e.status === ST.TIMEOUT && c.bus === 'par_flash') return ' – is the sector erased? Is WE# wired?';
  if (e.status === ST.NACK) return ' – check SDA/SCL, pull-ups, A0-A2 and VCC.';
  if (e.status === ST.VERIFY && c.bus === 'par_eprom') return ' – EPROM not blank there (needs UV erase) or VPP too low.';
  return '';
}

/* ---------- operations ---------- */
async function opRead() {
  await runOp('Read', async () => {
    const { start, len } = getRange();
    log(`reading 0x${hx(start)}..0x${hx(start + len - 1)} (${fmtSize(len)})`);
    const data = await io.read(start, len, (f, b) => progress(f, `Reading ${fmtSize(b)} / ${fmtSize(len)}`, b));
    markRead(start, data);
    const crc = crc32(data);
    const blank = data.every(v => v === 0xFF);
    log(`read ${fmtSize(len)} · CRC32 ${hx(crc, 8)}${blank ? ' · blank (all 0xFF)' : ''}`, 'ok');
    toast(`Read ${fmtSize(len)} · CRC32 ${hx(crc, 8)}${blank ? ' · chip is blank' : ''}`, 'ok');
    if (S.settings.sounds) beep(true);
  });
}
async function verifyRange(start, len, label = 'Verify') {
  const exp = S.buf.subarray(start, start + len);
  if (S.settings.verifyMode === 'crc') {
    progress(null, 'device CRC32…');
    const crc = await S.cl.crc32(start, len);
    if (crc === crc32(exp)) { log(`${label}: CRC32 ${hx(crc, 8)} matches`, 'ok'); return []; }
    log(`${label}: CRC mismatch, reading back to locate errors`, 'warn');
  }
  const got = await io.read(start, len, (f, b) => progress(f, `${label}: ${fmtSize(b)} / ${fmtSize(len)}`, b));
  const bad = [];
  for (let i = 0; i < len; i++) if (got[i] !== exp[i]) { bad.push([start + i, exp[i], got[i]]); if (bad.length >= 100000) break; }
  return bad;
}
function showMismatches(bad, title) {
  if (!bad.length) return;
  hv.setMatches(Float64Array.from(bad.map(b => b[0])), new Uint32Array(bad.length).fill(1), 1);
  showResults(title, `${bad.length}${bad.length >= 100000 ? '+' : ''} bytes differ`, bad.slice(0, 5000).map(([a, e, g]) =>
    [a, `0x${hx(a, 6)}`, `buffer ${hx(e)}  chip ${hx(g)}  bits ${hx(e ^ g)}`]));
  hv.goto(bad[0][0]);
}
async function opVerify() {
  await runOp('Verify', async () => {
    const { start, len } = getRange();
    const bad = await verifyRange(start, len);
    if (!bad.length) { log(`verify OK (${fmtSize(len)})`, 'ok'); toast('Verify OK – chip matches buffer', 'ok'); if (S.settings.sounds) beep(true); }
    else { log(`verify FAILED: ${bad.length} bytes differ, first at 0x${hx(bad[0][0])}`, 'err'); showMismatches(bad, 'Verify mismatches'); toast(`Verify failed: ${bad.length} bytes differ`, 'err'); if (S.settings.sounds) beep(false); }
  });
}
function sectorSize(c) { return c.bus === 'spi_nor' ? Math.min(...(c.erase || [4096])) : (c.sector || 4096); }
async function eraseRangeFlash(start, len, keep) {
  const c = S.chip, sec = sectorSize(c);
  const s0 = start - start % sec, s1 = Math.ceil((start + len) / sec) * sec;
  const nSec = (s1 - s0) / sec;
  for (let i = 0; i < nSec; i++) {
    checkCancel();
    const a = s0 + i * sec;
    let save = null;
    if (keep && (a < start || a + sec > start + len)) save = await io.read(a, sec);   /* partial: preserve outside bytes */
    await S.cl.eraseSector(a, c.bus === 'spi_nor' ? sec : c.sector);
    if (save) {
      const merged = save.slice();
      for (let k = Math.max(a, start); k < Math.min(a + sec, start + len); k++) merged[k - a] = 0xFF;
      await io.write(a, merged, { skipFF: true });
    }
    progress((i + 1) / nSec, `Erasing sector ${i + 1}/${nSec}`);
  }
}
async function opWrite() {
  if (!needConn() || !needChip()) return;
  const c = S.chip;
  if ((c.flags || []).includes('READONLY')) return toast(`${c.name} is read-only with this programmer (${c.notes || ''})`, 'warn');
  let range; try { range = getRange(); } catch (e) { return toast(e.message, 'err'); }
  if (S.settings.confirm && !(await confirmBox('Write chip', `Write <b>${fmtSize(range.len)}</b> from the buffer to <b>${esc(c.name)}</b> at 0x${hx(range.start)}?` +
    (isFlashBus(c.bus) && $('#optEraseFirst').checked ? '<br>The affected sectors are erased first.' : ''), 'Write', true))) return;
  await runOp('Write', async () => {
    const { start, len } = range, data = S.buf.subarray(start, start + len);
    const flash = isFlashBus(c.bus), eprom = c.bus === 'par_eprom';
    if (eprom) {
      progress(null, 'checking EPROM is programmable…');
      const cur = await io.read(start, len, (f, b) => progress(f * 0.2, 'Checking that the EPROM can take the data', b));
      const bad = cur.findIndex((v, i) => (v & data[i]) !== data[i]);
      if (bad >= 0) throw new Error(`EPROM byte at 0x${hx(start + bad)} is 0x${hx(cur[bad])}, cannot become 0x${hx(data[bad])} – UV-erase the chip first`);
    }
    if (flash && $('#optEraseFirst').checked) {
      if (start === 0 && len === c.size) { progress(null, 'Erasing chip…'); const ms = await S.cl.eraseChip(); log(`chip erased (${ms} ms on chip)`); }
      else await eraseRangeFlash(start, len, true);
    }
    const skipFF = (flash || eprom) && $('#optSkipFF').checked;
    const ref = $('#optChanged').checked && S.ref && !flash && !eprom ? S.ref : null;
    const t0 = performance.now();
    const w = await io.write(start, data, { skipFF, ref, progress: (f, b) => progress(f, `Writing ${fmtSize(b)} / ${fmtSize(len)}`, b) });
    log(`wrote ${fmtSize(w.written)} of ${fmtSize(len)}${w.written < len ? ' (blank/unchanged blocks skipped)' : ''} in ${fmtTime(performance.now() - t0)}`, 'ok');
    if ($('#optVerify').checked) {
      const bad = await verifyRange(start, len, 'Verify');
      if (bad.length) { showMismatches(bad, 'Verify after write'); throw new Error(`verify failed: ${bad.length} bytes differ, first at 0x${hx(bad[0][0])}`); }
      log('verify OK', 'ok');
    }
    markRead(start, data.slice());
    toast(`Write ${$('#optVerify').checked ? '+ verify ' : ''}OK`, 'ok'); if (S.settings.sounds) beep(true);
  });
}
async function opErase() {
  if (!needConn() || !needChip()) return;
  const c = S.chip;
  if (c.bus === 'par_eprom') return toast('UV EPROMs are erased with ultraviolet light (~15–20 min in a UV eraser). Use Blank check afterwards.', 'warn', 7000);
  let range; try { range = getRange(); } catch (e) { return toast(e.message, 'err'); }
  const whole = range.start === 0 && range.len === c.size;
  const what = whole ? 'the whole chip' : `0x${hx(range.start)}..0x${hx(range.start + range.len - 1)}`;
  if (!(await confirmBox('Erase', `Erase ${what} of <b>${esc(c.name)}</b>? ${isFlashBus(c.bus) ? 'Flash erases whole sectors; bytes outside the range in partly covered sectors are preserved.' : 'Bytes are set to 0xFF.'}`, 'Erase', true))) return;
  await runOp('Erase', async () => {
    if (whole) { progress(null, 'Erasing chip…'); const ms = await S.cl.eraseChip(); log(`chip erased${ms != null ? ` (${ms} ms on chip)` : ''}`, 'ok'); }
    else if (isFlashBus(c.bus)) await eraseRangeFlash(range.start, range.len, true);
    else await io.write(range.start, new Uint8Array(range.len).fill(0xFF), { progress: f => progress(f, 'Erasing (writing 0xFF)') });
    toast('Erased', 'ok');
  });
}
async function opBlank() {
  await runOp('Blank check', async () => {
    const { start, len } = getRange();
    progress(null, 'Blank check…');
    const r = await S.cl.blank(start, len);
    if (!r) { log(`blank: 0x${hx(start)}..0x${hx(start + len - 1)} is all 0xFF`, 'ok'); toast('Blank – all 0xFF', 'ok'); }
    else { log(`NOT blank: 0x${hx(r.value)} at 0x${hx(r.addr)}`, 'warn'); toast(`Not blank: 0x${hx(r.value)} at 0x${hx(r.addr)}`, 'warn'); }
  });
}
async function opDetect() {
  if (!needConn()) return;
  const caps = S.cl.info.caps;
  const opts = [caps & CAP.SPI && ['spi', 'SPI flash – JEDEC ID (0x9F) + SFDP'], caps & CAP.I2C && ['i2c', 'I2C bus scan'],
    caps & CAP.PAR && ['par', 'Parallel flash – software ID (29F / 39SF only!)']].filter(Boolean);
  const sel = el('select', null, opts.map(([v, t]) => el('option', { value: v }, t)));
  const way = await modal('Auto-detect', el('div', null, el('p', null, 'Which interface is the chip on?'), sel,
    el('p', { class: 'muted', html: 'Parallel software-ID writes command bytes to 0x5555/0x2AAA: <b>never</b> run it on a 28C EEPROM or SRAM.' })),
    [{ label: 'Cancel', value: null }, { label: 'Detect', value: () => sel.value, cls: 'primary' }]);
  if (!way) return;
  setBusy(true, 'Detecting…');
  try {
    if (way === 'spi') {
      const probe = DB.chips.find(c => c.name === 'W25Q64');
      await S.cl.config(probe, DB);
      const id = Array.from(await S.cl.readId(), b => hx(b)).join('');
      log(`SPI JEDEC ID: ${id}`);
      if (/^(FF)+$|^(00)+$/.test(id)) throw new Error(`no SPI flash answered (ID ${id}) – check wiring/power`);
      const hits = allChips().filter(c => c.id === id);
      let sfdp = null;
      try { sfdp = parseSFDP(await readSFDP()); } catch { }
      if (hits.length) { await selectChip(hits[0]); toast(`Detected ${hits.map(h => h.name).join(' / ')} (ID ${id})`, 'ok'); }
      else if (sfdp && sfdp.size) {
        const c = { name: `SPI flash ${id}`, mfr: 'SFDP', cat: 'SPI Flash', bus: 'spi_nor', size: sfdp.size, page: sfdp.page || 256, sector: 4096, ab: sfdp.size > 16777216 ? 4 : 3, id, vmin: 2.7, vmax: 3.6, pkg: 'so8_spi', erase: sfdp.erase.length ? sfdp.erase : [4096, 65536], flags: ['SKIP_FF'], khz: 4000, t: { w: [700, 5000], s: [50, 500], c: [20000, 200000] }, notes: 'Created from SFDP data' };
        S.custom.push(c); LS.set('customChips', S.custom); renderCats(); await selectChip(Object.assign({ custom: true }, c));
        toast(`Unknown ID ${id}; SFDP says ${fmtSize(sfdp.size)} – added as a custom chip`, 'ok', 6000);
      } else toast(`ID ${id} is not in the database. Use Custom chip…`, 'warn', 6000);
    } else if (way === 'i2c') {
      const found = await S.cl.i2cScan();
      log('I2C scan: ' + (found.map(a => '0x' + hx(a)).join(' ') || 'nothing'));
      if (!found.length) throw new Error('no I2C device answered');
      catFilter = 'I2C EEPROM'; renderCats(); renderChipList();
      toast(`I2C devices at ${found.map(a => '0x' + hx(a)).join(' ')}. 24Cxx chips have no ID: pick the size from the list (printed on the chip).`, 'ok', 8000);
    } else {
      const probe = DB.chips.find(c => c.name === 'SST39SF040');
      await S.cl.config(probe, DB);
      const id = Array.from(await S.cl.readId(), b => hx(b)).join('');
      log(`parallel flash ID: ${id}`);
      const hits = allChips().filter(c => c.id === id);
      if (hits.length) { await selectChip(hits[0]); toast(`Detected ${hits[0].name} (ID ${id})`, 'ok'); }
      else toast(`ID ${id} not recognised (FFFF = no answer: wrong chip type or wiring)`, 'warn', 6000);
    }
  } catch (e) { log('detect: ' + e.message, 'err'); toast(e.message, 'err', 6000); }
  finally { setBusy(false); if (S.chip) try { await configChip(false); } catch { } }
}
async function readSFDP() { return S.cl.spiRaw([0x5A, 0, 0, 0, 0], 128); }
function parseSFDP(t) {
  if (String.fromCharCode(t[0], t[1], t[2], t[3]) !== 'SFDP') throw new Error('no SFDP signature');
  const ptr = t[12] | (t[13] << 8) | (t[14] << 16), dv = new DataView(t.buffer, t.byteOffset);
  if (ptr + 36 > t.length) throw new Error('SFDP table beyond the 128 bytes read');
  const d2 = dv.getUint32(ptr + 4, true);
  const size = d2 & 0x80000000 ? 2 ** ((d2 & 0x7FFFFFFF) - 3) : (d2 + 1) / 8;
  const erase = [];
  const d8 = dv.getUint32(ptr + 28, true), d9 = dv.getUint32(ptr + 32, true);
  for (const [n, op] of [[d8 & 255, (d8 >> 8) & 255], [(d8 >> 16) & 255, d8 >>> 24], [d9 & 255, (d9 >> 8) & 255], [(d9 >> 16) & 255, d9 >>> 24]]) if (n) erase.push({ size: 2 ** n, op });
  const d1 = dv.getUint32(ptr, true);
  return { rev: `${t[5]}.${t[4]}`, size, erase: erase.map(e => e.size).filter(s => [4096, 32768, 65536].includes(s)), eraseOps: erase, addr: ['3-byte', '3/4-byte', '4-byte', '?'][(d1 >> 17) & 3], page: null };
}
function updBufInfo() {
  const n = hv ? hv.dirtyCount() : 0;
  $('#stBuf').textContent = `${S.chip ? S.chip.name + ' · ' : ''}${fmtSize(S.buf.length)} · CRC32 ${S.buf.length <= 16777216 ? hx(crc32(S.buf), 8) : '…'}${n ? ` · ${n} edited` : ''}`;
}
