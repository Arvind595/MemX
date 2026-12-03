/* ===== app_tabs.js : map, health, wiring, compare, tools, settings, init == */
'use strict';

/* ---------- memory map ---------- */
let mapDirty = true, mapCache = null;
function mapBlockSize() {
  const v = $('#mapBlock').value, n = S.buf.length || 1;
  if (v && v !== 'auto') return +v;
  let b = S.chip && isFlashBus(S.chip.bus) ? sectorSize(S.chip) : 256;
  while (n / b > 4096) b *= 2;
  while (n / b < 64 && b > 16) b /= 2;
  return b;
}
function fillMapBlocks() {
  const s = $('#mapBlock'), cur = s.value || 'auto'; s.innerHTML = '';
  s.append(el('option', { value: 'auto' }, 'auto'));
  for (const b of [16, 64, 256, 1024, 4096, 16384, 65536, 262144]) if (b < (S.buf.length || 1) && (S.buf.length / b) <= 65536) s.append(el('option', { value: b }, fmtSize(b)));
  s.value = [...s.options].some(o => o.value === cur) ? cur : 'auto';
}
function renderMap() {
  if (!$('#pane-map').classList.contains('active')) return;
  const cv = $('#mapCanvas'), wrap = cv.parentElement, B = mapBlockSize();
  const secs = sectorList(B); mapCache = { secs, B };
  const cell = secs.length > 2048 ? 10 : 14, gap = 2, cols = Math.max(8, Math.floor((wrap.clientWidth - 24) / (cell + gap)));
  const rows = Math.ceil(secs.length / cols), dpr = window.devicePixelRatio || 1;
  cv.style.width = cols * (cell + gap) + 'px'; cv.style.height = rows * (cell + gap) + 'px';
  cv.width = cols * (cell + gap) * dpr; cv.height = rows * (cell + gap) * dpr;
  const g = cv.getContext('2d'); g.scale(dpr, dpr);
  const light = document.documentElement.dataset.theme === 'light';
  let used = 0, blank = 0, mod = 0, diff = 0;
  for (const s of secs) {
    const x = (s.index % cols) * (cell + gap), y = Math.floor(s.index / cols) * (cell + gap);
    let col;
    if (s.status === 'blank') { col = light ? '#dfe5eb' : '#2a323b'; blank++; }
    else if (s.status === 'zero') col = light ? '#9fb3d1' : '#3c4a63';
    else { const f = s.used / (s.end - s.start); col = `hsl(${212 - f * 20},${55 + f * 25}%,${light ? 62 - f * 22 : 34 + f * 22}%)`; used++; }
    g.fillStyle = col; g.fillRect(x, y, cell, cell);
    if (s.modified) { g.fillStyle = '#ffb347'; g.fillRect(x, y + cell - 4, cell, 4); mod++; }
    if (s.diff) { g.strokeStyle = '#ff6b6b'; g.lineWidth = 2; g.strokeRect(x + 1, y + 1, cell - 2, cell - 2); diff++; }
  }
  $('#mapStats').textContent = `${secs.length} blocks of ${fmtSize(B)} · ${used} with data · ${blank} blank · ${mod} edited · ${diff} ≠ device`;
  mapCache.cols = cols; mapCache.cell = cell; mapCache.gap = gap;
  renderHeat(); mapDirty = false;
}
function renderHeat() {
  const cv = $('#heatCanvas'), W = Math.max(100, cv.clientWidth), b = S.buf;
  cv.width = W; const g = cv.getContext('2d'); const H = cv.height;
  for (let x = 0; x < W; x++) {
    const s = Math.floor(x * b.length / W), e = Math.max(s + 1, Math.floor((x + 1) * b.length / W));
    const step = Math.max(1, Math.floor((e - s) / 64));
    let sum = 0, n = 0, ff = 0;
    for (let i = s; i < e; i += step) { sum += b[i]; n++; if (b[i] === 0xFF) ff++; }
    const m = n ? sum / n : 255, blankish = ff === n;
    g.fillStyle = blankish ? '#20262d' : `hsl(${240 - m / 255 * 220},70%,${35 + (1 - ff / n) * 20}%)`;
    g.fillRect(x, 0, 1, H);
  }
}
function mapEvents() {
  const cv = $('#mapCanvas'), tip = $('#mapTip');
  const at = e => {
    if (!mapCache) return null;
    const r = cv.getBoundingClientRect(), { cols, cell, gap, secs } = mapCache;
    const i = Math.floor((e.clientY - r.top) / (cell + gap)) * cols + Math.floor((e.clientX - r.left) / (cell + gap));
    return secs[i];
  };
  cv.addEventListener('mousemove', e => {
    const s = at(e); if (!s) { tip.classList.add('hidden'); return; }
    tip.classList.remove('hidden'); tip.style.left = e.clientX + 14 + 'px'; tip.style.top = e.clientY + 12 + 'px';
    tip.textContent = `#${s.index}  0x${hx(s.start, 6)}–0x${hx(s.end - 1, 6)}\n${s.status}, ${s.used} non-FF bytes (${(100 * s.used / (s.end - s.start)).toFixed(0)}%)\nCRC32 ${hx(s.crc, 8)}${s.modified ? '\nedited in buffer' : ''}${s.diff ? '\ndiffers from device' : ''}`;
  });
  cv.addEventListener('mouseleave', () => tip.classList.add('hidden'));
  cv.addEventListener('click', e => { const s = at(e); if (s) { switchTab('hex'); hv.goto(s.start, s.end - s.start); } });
  $('#heatCanvas').addEventListener('click', e => { const r = e.target.getBoundingClientRect(); switchTab('hex'); hv.goto(Math.floor((e.clientX - r.left) / r.width * S.buf.length)); });
  $('#mapBlock').addEventListener('change', renderMap);
}

/* ---------- health ---------- */
async function runHealth() {
  if (!needConn() || !needChip()) return;
  const mode = $('input[name=hmode]:checked').value;
  if (mode === 'full' && !(await confirmBox('Full health check', `The full test overwrites <b>every byte</b> of ${esc(S.chip.name)} several times${$('#hRestore').checked ? ' and writes the original contents back at the end' : ' and does <b>not</b> restore the data'}. EEPROMs have limited write endurance (~100k–1M cycles); this uses a few.`, 'Run full test', true))) return;
  if (mode === 'standard' && S.settings.confirm && !(await confirmBox('Standard health check', `One ${isFlashBus(S.chip.bus) ? 'sector' : 'small area'} at the end of the chip is backed up, overwritten with test patterns and restored.`, 'Run'))) return;
  switchTab('health');
  $('#healthOut').innerHTML = '<div class="empty">Running…</div>';
  await runOp('Health check', async () => {
    const hr = new HealthRunner({ cl: S.cl, chip: S.chip, db: DB, io: { read: (a, n, p) => io.read(a, n, p ? f => p(f) : null), write: (a, d, o = {}) => io.write(a, d, { progress: o.progress }) },
      progress: (f, l) => progress(f, 'Health: ' + l), log, cancelled: () => S.cancel });
    const rep = await hr.run(mode, { restore: $('#hRestore').checked });
    S.lastHealth = rep; renderHealth(rep);
    $('#btnHealthExport').disabled = false;
    log(`health check ${mode}: ${rep.verdict.toUpperCase()} (score ${rep.score}) in ${fmtTime(rep.duration)}`, rep.verdict === 'fail' ? 'err' : rep.verdict === 'warn' ? 'warn' : 'ok');
    if (S.settings.sounds) beep(rep.verdict !== 'fail');
  });
}
function renderHealth(r) {
  const out = $('#healthOut'); out.innerHTML = '';
  const word = { pass: 'PASS', warn: 'CHECK', fail: 'FAIL' }[r.verdict];
  const msg = { pass: 'The chip and the wiring behave correctly in every test that ran.', warn: 'Usable, but something needs attention – see the yellow rows.', fail: 'Faulty chip or wiring – see the red rows and the bit map.' }[r.verdict];
  out.append(el('div', { class: 'verdict ' + r.verdict }, el('div', { class: 'big' }, word), el('div', { class: 'score' }, r.score), el('div', null, el('b', null, `${r.chip} · ${r.mode} check`), el('div', { class: 'muted' }, msg), el('div', { class: 'muted' }, `${r.tests.length} tests · ${fmtTime(r.duration)} · ${r.board}`))));
  out.append(el('table', { class: 'grid' }, el('tr', null, el('th', null, 'Result'), el('th', null, 'Test'), el('th', null, 'Details')),
    r.tests.map(t => el('tr', null, el('td', null, el('span', { class: 'st ' + t.status }, t.status.toUpperCase())), el('td', null, t.name), el('td', null, t.detail)))));
  const cols = el('div', { class: 'hcols' });
  /* bit map */
  const bm = el('div', { class: 'bitmap' }, el('div', { class: 'hd' }, ''), [7, 6, 5, 4, 3, 2, 1, 0].map(b => el('div', { class: 'hd' }, 'D' + b)));
  const row = (lab, arr, color) => { bm.append(el('div', { class: 'hd' }, lab)); for (const b of [7, 6, 5, 4, 3, 2, 1, 0]) bm.append(el('div', { style: arr[b] ? { background: color, color: '#111' } : null }, arr[b] || '·')); };
  row('read 0', r.bits.s0, '#5aa9ff'); row('read 1', r.bits.s1, '#ff8f6b'); row('unstable', r.bits.flip, '#f2b632');
  cols.append(el('div', { class: 'tool' }, el('h4', null, 'Data-bit error map'), el('p', null, 'Counts per data line: bits that read 0 instead of 1, 1 instead of 0, or changed between reads. A full column points to one stuck or open data line.'), bm));
  /* timing */
  const tb = el('div', { class: 'tbar' });
  for (const t of r.timing) {
    const scale = Math.max(t.measured, t.max) * 1.15;
    tb.append(el('span', null, `${t.op}`), el('div', { class: 'tr', title: `measured ${t.measured.toFixed ? t.measured.toFixed(0) : t.measured} ${t.unit}, typ ${t.typ}, max ${t.max}` },
      el('b', { style: { width: (100 * t.measured / scale) + '%', background: t.measured > t.max ? 'var(--bad)' : 'var(--ok)' } }),
      el('i', { style: { left: (100 * t.typ / scale) + '%' } }), el('i', { class: 'max', style: { left: (100 * t.max / scale) + '%' } })));
  }
  cols.append(el('div', { class: 'tool' }, el('h4', null, 'Timing vs datasheet'), r.timing.length ? el('p', null, 'Bar = measured on the board, grey tick = typical, red tick = maximum.') : el('p', null, 'No timing measured (run Standard or Full on a writable chip).'), tb));
  /* bad addresses */
  const bl = el('div', { class: 'out' }, r.bad.length ? r.bad.slice(0, 200).map(b => el('div', { style: { cursor: 'pointer' }, onclick: () => { switchTab('hex'); hv.goto(b.addr); } },
    `0x${hx(b.addr, 6)}  exp ${hx(b.exp)}  got ${hx(b.got)}  xor ${hx(b.exp ^ b.got)}  ${b.kind}`)) : 'none');
  cols.append(el('div', { class: 'tool' }, el('h4', null, `Bad addresses (${r.bad.length}${r.bad.length >= 200 ? '+' : ''})`), bl));
  out.append(cols);
}
function exportHealth() {
  const r = S.lastHealth; if (!r) return;
  const html = `<!DOCTYPE html><meta charset="utf-8"><title>MemProg health report – ${esc(r.chip)}</title><style>body{font:14px system-ui;margin:24px;color:#222}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #ddd;padding:5px 8px;text-align:left;vertical-align:top}.pass{color:#0a7}.warn{color:#b80}.fail{color:#c22}.v{font-size:28px;font-weight:700}</style>
<h1>Memory health report</h1><p class="v ${r.verdict}">${r.verdict.toUpperCase()} – score ${r.score}/100</p>
<p>Chip <b>${esc(r.chip)}</b> (${esc(BUS_LABEL[r.bus] || r.bus)}, ${fmtSize(r.size)}) · mode <b>${r.mode}</b> · ${esc(r.board)} · ${new Date(r.started).toLocaleString()} · duration ${fmtTime(r.duration)}</p>
<table><tr><th>Result</th><th>Test</th><th>Details</th></tr>${r.tests.map(t => `<tr><td class="${t.status}"><b>${t.status.toUpperCase()}</b></td><td>${esc(t.name)}</td><td>${esc(t.detail)}</td></tr>`).join('')}</table>
<h3>Data-bit errors</h3><table><tr><th></th>${[7, 6, 5, 4, 3, 2, 1, 0].map(b => `<th>D${b}</th>`).join('')}</tr>${[['read 0', r.bits.s0], ['read 1', r.bits.s1], ['unstable', r.bits.flip]].map(([l, a]) => `<tr><td>${l}</td>${[7, 6, 5, 4, 3, 2, 1, 0].map(b => `<td>${a[b]}</td>`).join('')}</tr>`).join('')}</table>
<h3>Timing</h3><table><tr><th>Operation</th><th>Measured</th><th>Typical</th><th>Max</th></tr>${r.timing.map(t => `<tr><td>${t.op}</td><td>${(+t.measured).toFixed(0)} ${t.unit}</td><td>${t.typ}</td><td>${t.max}</td></tr>`).join('') || '<tr><td colspan=4>–</td></tr>'}</table>
<h3>Bad addresses (first ${Math.min(200, r.bad.length)})</h3><pre>${r.bad.slice(0, 200).map(b => `0x${hx(b.addr, 6)}  expected ${hx(b.exp)}  got ${hx(b.got)}  ${b.kind}`).join('\n') || 'none'}</pre><p style="color:#888">MemProg Studio</p>`;
  const name = `health_${r.chip.split(/[ /]/)[0]}_${stamp()}`;
  download(new Blob([html], { type: 'text/html' }), name + '.html');
  download(new Blob([JSON.stringify(r, null, 1)], { type: 'application/json' }), name + '.json');
}

/* ---------- wiring ---------- */
const BOARDS = {
  uno: { name: 'Arduino Uno / Nano', v: 5, data: ['D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'D9'], addr: i => i < 20 ? `595#${(i >> 3) + 1} Q${String.fromCharCode(65 + (i & 7))} (pin ${[15, 1, 2, 3, 4, 5, 6, 7][i & 7]})` : '–',
    CE: '595#3 QE (pin 4)', OE: 'A1', WE: 'A2', VPP: 'VPP module (EN = A3)', VCCHI: '595#3 QF → VCC switch', CS: 'A0', SO: 'D12 (MISO)', SI: 'D11 (MOSI)', SCK: 'D13 (SCK)', SDA: 'A4 + 4.7k pull-up', SCL: 'A5 + 4.7k pull-up',
    chain: [['D11', '595#1 SER (14)'], ['D13', 'SRCLK (11) of all 595s'], ['D10', 'RCLK (12) of all 595s'], ['595#1 QH\' (9)', '595#2 SER (14)'], ['595#2 QH\' (9)', '595#3 SER (14)'], ['GND', '/OE (13) of all'], ['5 V', '/SRCLR (10) and VCC (16) of all']] },
  f411: { name: 'STM32F411 Black Pill', v: 3.3, data: ['PB0', 'PB1', 'PB2', 'PB3', 'PB4', 'PB6', 'PB7', 'PB10'], addr: i => i < 8 ? 'PA' + i : i < 20 ? `595#${((i - 8) >> 3) + 1} Q${String.fromCharCode(65 + ((i - 8) & 7))} (pin ${[15, 1, 2, 3, 4, 5, 6, 7][(i - 8) & 7]})` : '–',
    CE: 'PA8', OE: 'PA9', WE: 'PA10', VPP: 'VPP module (EN = PB5)', VCCHI: '595#2 QG → VCC switch', CS: 'PA15', SO: 'PB14', SI: 'PB15', SCK: 'PB13', SDA: 'PB8 + 4.7k pull-up', SCL: 'PB9 + 4.7k pull-up',
    chain: [['PB15', '595#1 SER (14)'], ['PB13', 'SRCLK (11) of both 595s'], ['PB12', 'RCLK (12) of both 595s'], ['595#1 QH\' (9)', '595#2 SER (14)'], ['GND', '/OE (13)'], ['3.3 V', '/SRCLR (10) and VCC (16)']] },
  mega: { name: 'Arduino Mega 2560 (MemProg_Generic)', v: 5, data: ['22', '23', '24', '25', '26', '27', '28', '29'].map(p => 'D' + p), addr: i => i < 20 ? 'D' + (30 + i) : '–',
    CE: 'D2', OE: 'D3', WE: 'D4', VPP: 'VPP module (EN = D5)', VCCHI: 'D6 → VCC switch', CS: 'D53', SO: 'D50 (MISO)', SI: 'D51 (MOSI)', SCK: 'D52 (SCK)', SDA: 'D20 + 4.7k pull-up', SCL: 'D21 + 4.7k pull-up', chain: [] },
};
function pinRole(fn, chip, B) {
  const addrBits = Math.ceil(Math.log2(Math.max(2, chip.size)));
  let m;
  if ((m = fn.match(/^A(\d+)$/))) return +m[1] < addrBits ? ['addr', B.addr(+m[1])] : ['nc', `not used by ${fmtSize(chip.size)} – leave open or GND`];
  if ((m = fn.match(/^D(\d)$/))) return ['data', B.data[+m[1]]];
  const vccNote = (chip.flags || []).includes('VCC_HI') ? `VCC (5 V, ${chip.vccp} V while programming)` : `${chip.vmax < 4 ? '3.3 V' : chip.vmin > 3.6 ? '5 V' : '3.3–5 V'} + 100 nF to GND`;
  const map = {
    'CE#': ['ctl', chip.bus === 'par_eprom' && !(chip.flags || []).includes('PGM_ON_WE') ? B.CE + ' (also PGM pulse)' : B.CE], 'OE#': ['ctl', B.OE], 'WE#': ['ctl', B.WE], 'PGM#': ['ctl', B.WE + ' (WE# signal = PGM#)'],
    'OE#/VPP': ['pwr', `${B.OE} via 4.7k + VPP module via diode (OE/VPP adapter)`], VPP: ['pwr', (chip.flags || []).includes('READONLY') ? 'VCC (read only)' : B.VPP + ` – ${chip.vpp} V, VCC level when idle`],
    VCC: ['pwr', vccNote], GND: ['gnd', 'GND'], NC: ['nc', '—'], CE2: ['pwr', 'VCC (tie high)'],
    'CS#': ['ser', B.CS], SO: ['ser', B.SO], SI: ['ser', B.SI], SCK: ['ser', B.SCK], 'WP#': ['pwr', 'VCC (disable write protect)'], 'HOLD#': ['pwr', 'VCC'],
    SDA: ['ser', B.SDA], SCL: ['ser', B.SCL], I2C_A0: ['gnd', 'GND (address bit)'], I2C_A1: ['gnd', 'GND (address bit)'], I2C_A2: ['gnd', chip.shift === 2 ? 'VCC (24LC1025 needs A2 high)' : 'GND (address bit)'], WP: ['gnd', 'GND (writes enabled)'],
    MW_CS: ['ser', B.CS + ' (active high)'], MW_CLK: ['ser', B.SCK], MW_DI: ['ser', B.SI], MW_DO: ['ser', B.SO], ORG: ['pwr', chip.org === 16 ? 'VCC (x16)' : 'GND (x8)'],
  };
  return map[fn] || ['nc', '?'];
}
function renderWiring() {
  const out = $('#wiringOut'); if (!out) return;
  const chip = S.chip; out.innerHTML = '';
  if (!chip) { out.innerHTML = '<div class="empty">Select a chip to see its wiring.</div>'; return; }
  const B = BOARDS[$('#wBoard').value], pins = DB.pinouts[chip.pkg] || [];
  const n = pins.length, half = n / 2, pitch = n > 8 ? 26 : 38, top = 52, H = top + half * pitch + 24, W = 620, bx = 232, bw = 156;
  const cls = { addr: 'sig-addr', data: 'sig-data', ctl: 'sig-ctl', pwr: 'sig-pwr', gnd: 'sig-gnd', ser: 'sig-ser', nc: 'muted' };
  const colr = { addr: '#7fb2ff', data: '#2ec4a5', ctl: '#f2a516', pwr: '#f0564f', gnd: '#8593a1', ser: '#c58bff', nc: '#5b6774' };
  let svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" font-family="ui-monospace,Consolas,monospace" font-size="13">`;
  svg += `<text x="${W / 2}" y="20" text-anchor="middle" fill="currentColor" font-size="14" font-weight="700">${esc(chip.name)} → ${esc(B.name)}</text>`;
  svg += `<rect x="${bx}" y="${top - 12}" width="${bw}" height="${half * pitch + 6}" rx="6" fill="#1b2128" stroke="#5b6774"/><path d="M${bx + bw / 2 - 12} ${top - 12} a12 12 0 0 0 24 0" fill="none" stroke="#5b6774"/>`;
  const rows = [];
  for (let i = 0; i < n; i++) {
    const left = i < half, k = left ? i : n - 1 - i, y = top + k * pitch + pitch / 2 - 4, fn = pins[i];
    const [role, mcu] = pinRole(fn, chip, B);
    rows.push({ pin: i + 1, fn, role, mcu });
    const px = left ? bx - 16 : bx + bw, tx = left ? bx + 8 : bx + bw - 8, mx = left ? bx - 22 : bx + bw + 22;
    svg += `<rect x="${px}" y="${y - 7}" width="16" height="14" fill="${colr[role]}" opacity=".85"/><text x="${left ? px + 8 : px + 8}" y="${y + 4}" text-anchor="middle" font-size="10" fill="#111">${i + 1}</text>`;
    svg += `<text x="${tx}" y="${y + 4}" text-anchor="${left ? 'start' : 'end'}" fill="${colr[role]}">${esc(fn)}</text>`;
    svg += `<text x="${mx}" y="${y + 4}" text-anchor="${left ? 'end' : 'start'}" fill="currentColor" font-size="12">${esc(mcu.length > 24 ? mcu.slice(0, 23) + '…' : mcu)}</text>`;
  }
  svg += '</svg>';
  const tbl = el('table', { class: 'grid' }, el('tr', null, el('th', null, 'Pin'), el('th', null, 'Chip signal'), el('th', null, 'Connect to')),
    rows.map(r => el('tr', null, el('td', null, r.pin), el('td', { class: cls[r.role] }, r.fn), el('td', null, r.mcu))));
  const notes = el('div', { class: 'wnotes' });
  for (const [k, t] of voltNotes(chip)) notes.append(el('div', { class: k === 'bad' ? 'bad' : 'warn' }, t));
  if (chip.bus.startsWith('par') && B.chain.length) {
    notes.append(el('div', null, '74HC595 chain: ' + B.chain.map(([a, b]) => `${a} → ${b}`).join(' · ')));
  }
  if (chip.bus === 'i2c') notes.append(el('div', null, 'I2C needs 4.7 kΩ pull-ups from SDA and SCL to the chip VCC (internal pull-ups are too weak above 100 kHz).'));
  if (chip.bus === 'par_eprom' && (chip.flags || []).includes('OE_VPP')) notes.append(el('div', { class: 'warn' }, 'OE#/VPP adapter: OE# signal → 4.7 kΩ → chip pin; VPP module output → Schottky diode → chip pin; BAT85 from the MCU side of the resistor to +5 V. See docs/HARDWARE.md.'));
  notes.append(el('div', null, 'Put a 100 nF capacitor across the chip VCC/GND pins. Insert or remove chips only with the programmer idle (badge not blinking).'));
  if ($('#wBoard').value === 'mega') notes.append(el('div', { class: 'warn' }, 'Mega pin map is the MemProg_Generic sketch preset (port_arduino_generic.cpp); change the PIN TABLE there to rewire.'));
  const left = el('div', { html: svg }), right = el('div', null, tbl);
  out.append(el('div', { class: 'wgrid' }, left, right), notes);
  $('#wNote').textContent = `${pins.length}-pin ${chip.pkg.split('_')[0].toUpperCase()} · ${B.v} V logic`;
}

/* ---------- compare ---------- */
function diffRanges(a, b, gap = 4) {
  const n = Math.min(a.length, b.length), out = [];
  let count = 0, s = -1, last = -1;
  for (let i = 0; i < n; i++) {
    if (a[i] === b[i]) continue;
    count++;
    if (s < 0) s = i; else if (i - last > gap) { out.push([s, last + 1]); s = i; }
    last = i;
  }
  if (s >= 0) out.push([s, last + 1]);
  return { ranges: out, count, lenDiff: a.length - b.length };
}
function renderCompare(other, label) {
  const r = diffRanges(S.buf, other), out = $('#cmpOut'); out.innerHTML = '';
  S.cmp = { r, other, label };
  $('#cmpExport').disabled = !r.ranges.length;
  out.append(el('div', { class: 'sum' },
    el('div', null, el('b', null, r.count), 'bytes differ'), el('div', null, el('b', null, r.ranges.length), 'ranges'),
    el('div', null, el('b', null, hx(crc32(S.buf), 8)), 'CRC32 buffer'), el('div', null, el('b', null, hx(crc32(other), 8)), 'CRC32 ' + label),
    r.lenDiff ? el('div', null, el('b', null, r.lenDiff > 0 ? '+' + r.lenDiff : r.lenDiff), 'size difference') : null));
  if (!r.ranges.length) { out.append(el('div', { class: 'empty' }, `Identical (${fmtSize(Math.min(S.buf.length, other.length))} compared).`)); return; }
  out.append(el('table', { class: 'grid' }, el('tr', null, el('th', null, 'Start'), el('th', null, 'End'), el('th', null, 'Length'), el('th', null, 'Buffer'), el('th', null, label)),
    r.ranges.slice(0, 2000).map(([s, e]) => el('tr', { style: { cursor: 'pointer' }, onclick: () => { switchTab('hex'); hv.goto(s, e - s); } },
      el('td', { class: 'mono' }, '0x' + hx(s, 6)), el('td', { class: 'mono' }, '0x' + hx(e - 1, 6)), el('td', null, e - s),
      el('td', { class: 'mono' }, Array.from(S.buf.subarray(s, Math.min(e, s + 12)), x => hx(x)).join(' ')), el('td', { class: 'mono' }, Array.from(other.subarray(s, Math.min(e, s + 12)), x => hx(x)).join(' '))))));
  hv.setMatches(Float64Array.from(r.ranges.map(x => x[0])), Uint32Array.from(r.ranges.map(x => x[1] - x[0])), Math.max(...r.ranges.map(x => x[1] - x[0])));
}

/* ---------- tools ---------- */
function tool(title, desc, ...body) { return el('div', { class: 'tool' }, el('h4', null, title), desc ? el('p', { html: desc }) : null, ...body); }
function buildTools() {
  const g = $('#toolsGrid'); g.innerHTML = '';
  /* checksums */
  const ckOut = el('div', { class: 'out' }, '–');
  g.append(tool('Checksums', 'Of the selection, or the whole buffer when nothing is selected.', el('div', { class: 'row' },
    el('button', { onclick: async () => {
      const s = hv.selection() || { start: 0, end: S.buf.length }, sub = S.buf.subarray(s.start, s.end), sm = sums(S.buf, s.start, s.end);
      ckOut.textContent = `range   0x${hx(s.start)}..0x${hx(s.end - 1)} (${fmtSize(s.end - s.start)})\nCRC32   ${hx(crc32(sub), 8)}\nCRC16   ${hx(crc16ccitt(sub), 4)} (CCITT-FALSE)\nsum8    0x${hx(sm.sum8)}   2's comp 0x${hx(sm.twos)}\nsum16   0x${hx(sm.sum16, 4)} (LE words)\nxor8    0x${hx(sm.xor8)}\nSHA-256 ${(await sha256Hex(sub.slice())) || 'n/a (needs https / localhost)'}`;
    } }, 'Compute'),
    el('button', { onclick: async () => { if (!needConn() || !needChip()) return; await runOp('Device CRC', async () => { const s = hv.selection() || { start: 0, end: S.buf.length }; const d = await S.cl.crc32(s.start, s.end - s.start); const b = crc32(S.buf, s.start, s.end); ckOut.textContent = `device CRC32 ${hx(d, 8)}\nbuffer CRC32 ${hx(b, 8)}\n${d === b ? 'MATCH' : 'DIFFERENT'}`; }); } }, 'Compare with chip (device CRC)')), ckOut));
  /* SPI status registers */
  const srOut = el('div', { class: 'out' }, 'Read the status registers of a 25-series flash.');
  const srBits = { 1: ['BUSY', 'WEL', 'BP0', 'BP1', 'BP2', 'TB', 'SEC', 'SRP0'], 2: ['SRP1', 'QE', 'R', 'LB1', 'LB2', 'LB3', 'CMP', 'SUS'], 3: ['R', 'R', 'WPS', 'R', 'R', 'DRV0', 'DRV1', 'R'] };
  const srBox = el('div');
  const srVals = [0, 0, 0];
  const srRead = async () => {
    if (!needConn() || !needChip()) return;
    if (S.chip.bus !== 'spi_nor' && S.chip.bus !== 'spi_eeprom') return toast('Select an SPI chip', 'warn');
    await runOp('Status registers', async () => {
      srVals[0] = (await S.cl.spiRaw([0x05], 1))[0];
      if (S.chip.bus === 'spi_nor') { srVals[1] = (await S.cl.spiRaw([0x35], 1))[0]; srVals[2] = (await S.cl.spiRaw([0x15], 1))[0]; }
      srBox.innerHTML = '';
      for (const r of S.chip.bus === 'spi_nor' ? [1, 2, 3] : [1]) {
        const line = el('div', { class: 'bits' });
        for (let b = 7; b >= 0; b--) line.append(el('span', { class: (srVals[r - 1] >> b) & 1 ? 'on' : '', title: srBits[r][b], onclick: e => { srVals[r - 1] ^= 1 << b; e.target.classList.toggle('on'); } }, srBits[r][b]));
        srBox.append(el('small', { class: 'muted' }, `SR${r} = 0x${hx(srVals[r - 1])}`), line);
      }
      const bp = (srVals[0] >> 2) & 7;
      srOut.textContent = `SR1 0x${hx(srVals[0])}  SR2 0x${hx(srVals[1])}  SR3 0x${hx(srVals[2])}\n${srVals[0] & 1 ? 'BUSY ' : ''}${bp ? `block protection BP=${bp} – part of the chip is write protected` : 'not write protected'}${srVals[1] & 2 ? '\nQE (quad enable) set' : ''}`;
    });
  };
  const srWrite = async (vals) => {
    if (!needConn() || !needChip()) return;
    await runOp('Write status', async () => {
      const ewsr = (S.chip.flags || []).includes('SPI_EWSR');
      await S.cl.spiRaw([ewsr ? 0x50 : 0x06], 0);
      await S.cl.spiRaw([0x01, vals[0]], 0);
      for (let i = 0; i < 50 && ((await S.cl.spiRaw([0x05], 1))[0] & 1); i++) await sleep(10);
      if (S.chip.bus === 'spi_nor' && !ewsr) { await S.cl.spiRaw([0x06], 0); await S.cl.spiRaw([0x31, vals[1]], 0); await sleep(20); }
      log(`status registers written: SR1=0x${hx(vals[0])}${S.chip.bus === 'spi_nor' ? ' SR2=0x' + hx(vals[1]) : ''}`, 'ok');
    });
    await srRead();
  };
  g.append(tool('SPI status registers', 'Decode / edit SR1-SR3 (Winbond names). <b>Unprotect</b> clears the BP bits (and runs ULBPR on SST26).', el('div', { class: 'row' },
    el('button', { onclick: srRead }, 'Read'), el('button', { onclick: () => srWrite(srVals) }, 'Write edited bits'),
    el('button', { onclick: async () => { if (!needConn() || !needChip()) return; if ((S.chip.flags || []).includes('SST26_ULBPR')) { await runOp('ULBPR', async () => { await S.cl.spiRaw([0x06], 0); await S.cl.spiRaw([0x98], 0); }); } await srWrite([0x00, srVals[1] & 0x02, srVals[2]]); } }, 'Unprotect')), srBox, srOut));
  /* SPI console */
  const tx = el('input', { value: '9F', spellcheck: 'false', style: { flex: 1, fontFamily: 'var(--mono)' } }), rxn = el('input', { value: '3', size: 3 }), cOut = el('div', { class: 'out' });
  const presets = [['JEDEC ID', '9F', 3], ['Read SR1', '05', 1], ['Read SR2', '35', 1], ['Unique ID', '4B 00 00 00 00', 8], ['SFDP header', '5A 00 00 00 00', 16], ['Write enable', '06', 0], ['Release DPD', 'AB', 0], ['Reset', '66', 0], ['Read 16 @0', '03 00 00 00', 16]];
  g.append(tool('SPI command console', 'Send raw bytes with CS# asserted, then clock in N bytes.', el('div', { class: 'row' }, tx, el('label', null, 'rx', rxn),
    el('button', { class: 'primary', onclick: async () => {
      if (!needConn() || !needChip()) return; const b = parseHexBytes(tx.value); if (!b) return toast('hex bytes please', 'err');
      await runOp('SPI raw', async () => { const r = await S.cl.spiRaw(Array.from(b), parseNum(rxn.value, 0)); cOut.textContent = `> ${Array.from(b, x => hx(x)).join(' ')}\n< ${Array.from(r, x => hx(x)).join(' ') || '(nothing)'}\n` + cOut.textContent; });
    } }, 'Send')), el('div', { class: 'row' }, presets.map(([n, t, r]) => el('button', { class: 'small', onclick: () => { tx.value = t; rxn.value = r; } }, n))), cOut));
  /* SFDP */
  const sfOut = el('div', { class: 'out' });
  g.append(tool('SFDP reader', 'Serial Flash Discoverable Parameters: size and erase commands straight from the chip – useful for unknown flash.', el('button', { onclick: async () => {
    if (!needConn() || !needChip()) return;
    await runOp('SFDP', async () => { const t = await readSFDP(); try { const p = parseSFDP(t); sfOut.textContent = `SFDP rev ${p.rev}\ndensity  ${fmtSize(p.size)} (${fmtBits(p.size)})\naddress  ${p.addr}\nerase    ${p.eraseOps.map(e => fmtSize(e.size) + ' = 0x' + hx(e.op)).join(', ')}`; } catch (e) { sfOut.textContent = e.message + '\n' + Array.from(t.slice(0, 32), x => hx(x)).join(' '); } });
  } }, 'Read SFDP'), sfOut));
  /* SDP */
  g.append(tool('28C / 29C software data protection', 'AT28C64B/256/010 ship or end up with SDP on: writes then silently fail (timeout). Disable it once, or tick “SDP-protected write”.', el('div', { class: 'row' },
    el('button', { onclick: () => sdpCmd(false) }, 'Disable SDP'), el('button', { onclick: () => sdpCmd(true) }, 'Enable SDP'))));
  /* I2C scan */
  const scOut = el('div', { class: 'out' });
  g.append(tool('I2C scanner', 'Lists every 7-bit address that acknowledges. 24C04/08/16 answer on 2/4/8 consecutive addresses (block bits).', el('button', { onclick: async () => {
    if (!needConn()) return; if (!(S.cl.info.caps & CAP.I2C)) return toast('firmware has no I2C driver', 'warn');
    setBusy(true, 'I2C scan…'); try { const f = await S.cl.i2cScan(); scOut.textContent = f.length ? f.map(a => `0x${hx(a)}  (${a})${a >= 0x50 && a <= 0x57 ? '  EEPROM range' : a === 0x68 ? '  RTC?' : ''}`).join('\n') : 'no devices'; } catch (e) { scOut.textContent = e.message; } finally { setBusy(false); }
  } }, 'Scan bus'), scOut));
  /* bus probe */
  const pa = el('input', { value: '0x0000', size: 9 }), pd = el('input', { value: '0x00', size: 5 }), pdrv = el('input', { type: 'checkbox' });
  const pce = el('input', { type: 'checkbox', checked: true }), poe = el('input', { type: 'checkbox', checked: true }), pwe = el('input', { type: 'checkbox' });
  const leds = el('div', { class: 'ledrow' }, [7, 6, 5, 4, 3, 2, 1, 0].map(i => el('span', null, 'D' + i)));
  const probe = async (a, d, ctl) => {
    const v = await S.cl.probe(a, d, ctl);
    [...leds.children].forEach((s, k) => s.classList.toggle('on', !!((v >> (7 - k)) & 1)));
    return v;
  };
  const walkOut = el('div', { class: 'out' });
  const walk = async kind => {
    if (!needConn()) return; if (!(S.cl.info.caps & CAP.PROBE)) return toast('firmware has no parallel bus', 'warn');
    setBusy(true, 'Walking ' + kind);
    try {
      for (let i = 0; i < (kind === 'address' ? 20 : 8) && !S.cancel; i++) {
        walkOut.textContent = `${kind === 'address' ? 'A' : 'D'}${i} HIGH – check it with a meter / LED probe (1.5 s each)`;
        progress(i / (kind === 'address' ? 20 : 8), walkOut.textContent);
        if (kind === 'address') await probe(1 << i, 0, 0); else await probe(0, 1 << i, 1);
        await sleep(1500);
      }
      walkOut.textContent = 'done';
    } finally { setBusy(false); try { await S.cl.idle(); } catch { } }
  };
  g.append(tool('Parallel bus probe', 'Holds the bus in a static state so you can check wiring with a meter or LED. Pins stay set until the next command.',
    el('div', { class: 'row' }, el('label', null, 'addr', pa), el('label', null, 'data', pd), el('label', { class: 'chk' }, pdrv, 'drive data')),
    el('div', { class: 'row' }, el('label', { class: 'chk' }, pce, 'CE#'), el('label', { class: 'chk' }, poe, 'OE#'), el('label', { class: 'chk' }, pwe, 'WE#'),
      el('button', { class: 'primary', onclick: async () => { if (!needConn()) return; try { await probe(parseNum(pa.value, 0), parseNum(pd.value, 0), (pdrv.checked ? 1 : 0) | (pce.checked ? 2 : 0) | (poe.checked ? 4 : 0) | (pwe.checked ? 8 : 0)); } catch (e) { toast(e.message, 'err'); } } }, 'Apply'),
      el('button', { onclick: async () => { if (S.cl) await S.cl.idle(); } }, 'Release')),
    leds, el('div', { class: 'row' }, el('button', { onclick: () => walk('address') }, 'Walk address lines'), el('button', { onclick: () => walk('data') }, 'Walk data lines')), walkOut));
  /* VPP */
  const vs = el('input', { value: '5', size: 3 }), vv = el('input', { type: 'checkbox', checked: true }), vc = el('input', { type: 'checkbox' });
  g.append(tool('VPP / VCC module test', 'Switches the EPROM programming voltages on for a few seconds (auto-off) so you can measure them <b>with no chip in the socket</b>.', el('div', { class: 'row' },
    el('label', { class: 'chk' }, vv, 'VPP'), el('label', { class: 'chk' }, vc, 'VCC high'), el('label', null, 'seconds', vs),
    el('button', { class: 'danger', onclick: async () => { if (!needConn()) return; setBusy(true, 'VPP on…'); try { await S.cl.vppTest(vv.checked, vc.checked, Math.min(10, parseNum(vs.value, 5)) * 1000); toast('VPP test finished (off)', 'ok'); } catch (e) { toast(e.message, 'err'); } finally { setBusy(false); } } }, 'Switch on'))));
  /* production */
  const pc = { ok: 0, bad: 0 }, pcOut = el('div', { class: 'counter' }, '0 ✓  0 ✗'), plog = el('div', { class: 'out' });
  const pe = el('input', { type: 'checkbox', checked: true }), pb = el('input', { type: 'checkbox', checked: true }), pw = el('input', { type: 'checkbox', checked: true }), pv = el('input', { type: 'checkbox', checked: true });
  const prodRun = async () => {
    if (!needConn() || !needChip()) return;
    const c = S.chip, t0 = performance.now();
    let ok = false;
    await runOp('Production', async () => {
      if (pe.checked && c.bus !== 'par_eprom') { progress(null, 'erase'); if (isFlashBus(c.bus)) await S.cl.eraseChip(); }
      if (pb.checked && (isFlashBus(c.bus) || c.bus === 'par_eprom')) { const r = await S.cl.blank(0, c.size); if (r) throw new Error(`not blank at 0x${hx(r.addr)}`); }
      if (pw.checked) await io.write(0, S.buf, { skipFF: isFlashBus(c.bus) || c.bus === 'par_eprom', progress: f => progress(f, 'program') });
      if (pv.checked) { const crc = await S.cl.crc32(0, c.size); if (crc !== crc32(S.buf)) throw new Error(`verify CRC ${hx(crc, 8)} ≠ ${hx(crc32(S.buf), 8)}`); }
      ok = true;
    });
    ok ? pc.ok++ : pc.bad++;
    pcOut.textContent = `${pc.ok} ✓  ${pc.bad} ✗`;
    plog.prepend(el('div', { style: { color: ok ? 'var(--ok)' : 'var(--bad)' } }, `#${pc.ok + pc.bad} ${ok ? 'PASS' : 'FAIL'} ${fmtTime(performance.now() - t0)} ${new Date().toLocaleTimeString()}`));
    beep(ok);
  };
  window.prodRun = prodRun;
  g.append(tool('Production mode', 'Program many chips with the buffer image: swap chip, press <b>Program next</b> (or Space while this tab is open). Pass/fail sound and counter.',
    el('div', { class: 'row' }, el('label', { class: 'chk' }, pe, 'erase'), el('label', { class: 'chk' }, pb, 'blank check'), el('label', { class: 'chk' }, pw, 'program'), el('label', { class: 'chk' }, pv, 'verify (CRC)')),
    el('div', { class: 'row' }, el('button', { class: 'primary big', id: 'btnProd', onclick: prodRun }, 'Program next'), pcOut, el('button', { class: 'small', onclick: () => { pc.ok = pc.bad = 0; pcOut.textContent = '0 ✓  0 ✗'; plog.innerHTML = ''; } }, 'Reset')), plog));
  /* image transforms */
  g.append(tool('Image transforms', 'For 16-bit systems with two 8-bit ROMs, odd/even splits and byte swaps.', el('div', { class: 'row' },
    el('button', { onclick: () => { const b = S.buf, e = new Uint8Array(b.length >> 1), o = new Uint8Array(b.length >> 1); for (let i = 0; i < e.length; i++) { e[i] = b[2 * i]; o[i] = b[2 * i + 1]; } download(e, 'even.bin'); download(o, 'odd.bin'); } }, 'Split even/odd'),
    el('button', { onclick: async () => { const f1 = await pickFile(), f2 = f1 && await pickFile(); if (!f2) return; const a = new Uint8Array(await f1.arrayBuffer()), b = new Uint8Array(await f2.arrayBuffer()); const m = new Uint8Array(Math.min(S.buf.length, 2 * Math.min(a.length, b.length))); for (let i = 0; i < m.length / 2; i++) { m[2 * i] = a[i]; m[2 * i + 1] = b[i]; } hv.setBytes(0, m, 'interleave'); toast(`Interleaved ${f1.name} + ${f2.name}`, 'ok'); } }, 'Interleave 2 files…'),
    el('button', { onclick: () => { const s = hv.selection() || { start: 0, end: S.buf.length }, d = S.buf.slice(s.start, s.end); for (let i = 0; i + 1 < d.length; i += 2) [d[i], d[i + 1]] = [d[i + 1], d[i]]; hv.setBytes(s.start, d, 'swap16'); } }, 'Swap bytes (16)'),
    el('button', { onclick: () => { const s = hv.selection() || { start: 0, end: S.buf.length }, d = S.buf.slice(s.start, s.end); for (let i = 0; i + 3 < d.length; i += 4) d.subarray(i, i + 4).reverse(); hv.setBytes(s.start, d, 'swap32'); } }, 'Swap (32)'),
    el('button', { onclick: () => { const s = hv.selection() || { start: 0, end: S.buf.length }, d = S.buf.slice(s.start, s.end).map(v => v ^ 0xFF); hv.setBytes(s.start, d, 'invert'); } }, 'Invert'))));
  /* simulator */
  const fsel = el('select', null, [['none', 'No fault (healthy chip)'], ['stuck', 'Data line D3 stuck high'], ['alias', 'Address line A9 open (aliasing)'], ['flaky', 'Flaky contact (random bit flips)'], ['dead', 'Empty socket / no power']].map(([v, t]) => el('option', { value: v }, t)));
  fsel.onchange = () => { S.vdev = S.vdev || new VirtualDevice(); S.vdev.fault = fsel.value; log('simulator fault: ' + fsel.value); };
  g.append(tool('Simulator', 'The built-in simulator (connection “Simulator”) needs no hardware. Inject a fault, then run a Health check to see how it is reported.', el('div', { class: 'row' }, fsel,
    el('button', { onclick: () => { S.vdev = S.vdev || new VirtualDevice(); S.vdev.mem = {}; toast('Simulator memory reset to demo images', 'ok'); } }, 'Reset memory'))));
}
async function sdpCmd(en) {
  if (!needConn() || !needChip()) return;
  if (S.chip.bus !== 'par_eeprom') return toast('SDP is for 28C/29C parallel EEPROMs', 'warn');
  await runOp(en ? 'Enable SDP' : 'Disable SDP', async () => { await S.cl.sdp(en); log(`SDP ${en ? 'enabled' : 'disabled'} on ${S.chip.name}`, 'ok'); toast(`SDP ${en ? 'enabled' : 'disabled'}`, 'ok'); });
}

/* ---------- settings & custom chips ---------- */
function applySettings() {
  document.documentElement.dataset.theme = S.settings.theme;
  if (hv) { hv.o.upper = S.settings.upper; hv.invalidate(); }
  LS.set('settings', S.settings);
}
async function settingsUI() {
  const st = S.settings;
  const th = el('select', null, [['dark', 'Dark'], ['light', 'Light']].map(([v, t]) => el('option', { value: v, selected: st.theme === v }, t)));
  const up = el('input', { type: 'checkbox', checked: st.upper }), so = el('input', { type: 'checkbox', checked: st.sounds }), cf = el('input', { type: 'checkbox', checked: st.confirm });
  const vm = el('select', null, [['readback', 'Read back and compare (exact addresses)'], ['crc', 'Device CRC32 first (faster on USB boards)']].map(([v, t]) => el('option', { value: v, selected: st.verifyMode === v }, t)));
  const mc = el('select', null, [256, 512, 1024, 2048, 4096].map(v => el('option', { selected: st.maxChunk === v }, v)));
  const ok = await modal('Settings', el('div', { class: 'form' }, el('label', null, 'Theme'), th, el('label', null, 'Upper-case hex'), up, el('label', null, 'Sounds'), so,
    el('label', null, 'Confirm writes'), cf, el('label', null, 'Verify method'), vm, el('label', null, 'Max frame (bytes)'), mc),
    [{ label: 'Cancel', value: false }, { label: 'Save', value: true, cls: 'primary' }]);
  if (!ok) return;
  Object.assign(st, { theme: th.value, upper: up.checked, sounds: so.checked, confirm: cf.checked, verifyMode: vm.value, maxChunk: +mc.value });
  applySettings(); mapDirty = true; renderMap();
}
async function customChipUI(base) {
  const c = Object.assign({ name: 'My chip', mfr: 'Custom', cat: 'Custom', bus: 'spi_nor', size: 1048576, page: 256, sector: 4096, ab: 3, i2c: 0x50, shift: 0, org: 8, cmd1: 0x5555, cmd2: 0x2AAA, khz: 4000, vmin: 2.7, vmax: 3.6, pkg: 'so8_spi', flags: [], t: { w: [700, 5000], s: [50, 500], c: [5000, 60000] } }, base || {});
  const f = {};
  const field = (k, label, inp) => { f[k] = inp; return [el('label', null, label), inp]; };
  const pk = el('select', null, Object.keys(DB.pinouts).map(p => el('option', { selected: p === c.pkg }, p)));
  const bus = el('select', null, Object.entries(BUS_LABEL).map(([k, v]) => el('option', { value: k, selected: k === c.bus }, v)));
  const form = el('div', { class: 'form' },
    field('name', 'Name', el('input', { value: c.name + (base ? ' (copy)' : '') })), field('bus', 'Type', bus), field('size', 'Size (bytes)', el('input', { value: '0x' + hx(c.size) })),
    field('page', 'Page size', el('input', { value: c.page })), field('sector', 'Sector / erase size', el('input', { value: c.sector })),
    field('ab', 'Address bytes (SPI/I2C) or bits (µWire)', el('input', { value: c.ab || 0 })), field('i2c', 'I2C address (hex)', el('input', { value: hx(c.i2c || 0x50) })),
    field('shift', 'I2C block-bit shift', el('input', { value: c.shift || 0 })), field('org', 'Microwire org (8/16)', el('input', { value: c.org || 8 })),
    field('cmd1', 'Command addr 1 (hex)', el('input', { value: hx(c.cmd1 || 0x5555) })), field('cmd2', 'Command addr 2 (hex)', el('input', { value: hx(c.cmd2 || 0x2AAA) })),
    field('khz', 'Clock (kHz)', el('input', { value: c.khz || 1000 })), field('id', 'ID (hex, optional)', el('input', { value: c.id || '' })),
    field('vmin', 'VCC min', el('input', { value: c.vmin })), field('vmax', 'VCC max', el('input', { value: c.vmax })), field('pkg', 'Pinout', pk),
    field('flags', 'Flags', el('input', { value: (c.flags || []).join(' '), title: Object.keys(DB.flagBits).join(' ') })),
    field('tw', 'Program time max (µs)', el('input', { value: (c.t && c.t.w ? c.t.w[1] : 5000) })));
  const ok = await modal(base ? 'Custom chip (copy of ' + base.name + ')' : 'Custom chip', form, [{ label: 'Cancel', value: false }, { label: 'Save', value: true, cls: 'primary' }], { wide: true });
  if (!ok) return;
  const n = {
    name: f.name.value.trim(), mfr: 'Custom', cat: 'Custom', bus: f.bus.value, size: parseNum(f.size.value, 0), page: parseNum(f.page.value, 1), sector: parseNum(f.sector.value, 0),
    ab: parseNum(f.ab.value, 0), i2c: parseInt(f.i2c.value, 16) || 0x50, shift: parseNum(f.shift.value, 0), org: parseNum(f.org.value, 8), cmd1: parseInt(f.cmd1.value, 16), cmd2: parseInt(f.cmd2.value, 16),
    khz: parseNum(f.khz.value, 1000), id: f.id.value.trim().toUpperCase() || undefined, vmin: +f.vmin.value, vmax: +f.vmax.value, pkg: f.pkg.value,
    flags: f.flags.value.split(/[\s,]+/).filter(x => x in DB.flagBits), t: { w: [0, parseNum(f.tw.value, 5000)], s: c.t.s, c: c.t.c }, erase: c.erase || [4096, 65536],
  };
  if (!n.name || !(n.size > 0)) return toast('name and size are required', 'err');
  S.custom = S.custom.filter(x => x.name !== n.name).concat([n]); LS.set('customChips', S.custom);
  renderCats(); await selectChip(Object.assign({ custom: true }, n)); toast('Custom chip saved', 'ok');
}

/* ---------- tabs / init ---------- */
function switchTab(name) {
  $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
  $$('.pane').forEach(p => p.classList.toggle('active', p.id === 'pane-' + name));
  if (name === 'map') { fillMapBlocks(); renderMap(); }
  if (name === 'wiring') renderWiring();
  if (name === 'hex') hv.invalidate();
  if (name === 'log') { errN = 0; $('#logCount').textContent = ''; }
}
function init() {
  applySettings();
  hv = new HexView($('#hexView'), {
    onCursor: (o, s) => renderInspector(o, s),
    onChange: () => { mapDirty = true; clearTimeout(init.t); init.t = setTimeout(() => { updBufInfo(); renderInspector(hv.cursor, hv.selection()); }, 300); },
  });
  const v = LS.get('view', null);
  if (!v && window.innerWidth < 700) $('#vBpr').value = '8';
  if (v) { $('#vFormat').value = v.format; $('#vGroup').value = String(v.group); $('#vEndian').value = v.endian; $('#vBpr').value = v.bpr; $('#vAddr').value = v.addr; $('#vAscii').checked = v.ascii; $('#vDiff').checked = v.diff; }
  applyView();
  ['#vFormat', '#vGroup', '#vEndian', '#vBpr', '#vAddr', '#vAscii', '#vDiff'].forEach(s => $(s).addEventListener('change', applyView));
  renderCats(); renderChipList(); buildTools(); renderBookmarks(); mapEvents();
  /* connection */
  const cs = LS.get('conn', null);
  if (cs) { $('#connType').value = cs.type; $('#baud').value = cs.baud; $('#bridgeUrl').value = cs.url; }
  else if (location.protocol.startsWith('http') && location.port === '8080') { $('#bridgeUrl').value = `ws://${location.hostname}:8765`; if (!SerialTransport.available()) $('#connType').value = 'bridge'; }
  if (!SerialTransport.available() && $('#connType').value === 'serial') $('#connType').value = location.port === '8080' ? 'bridge' : 'sim';
  const framed = (() => { try { return window.self !== window.top; } catch { return true; } })();
  if (framed && !cs) $('#connType').value = 'sim';
  updConnUI();
  if (framed) setTimeout(() => toast('Preview mode: use “Simulator”. Talking to hardware (Web Serial / bridge) and saving files need the local copy – open webapp/index.html from the project.', 'info', 9000), 600);
  $('#connType').onchange = updConnUI; $('#baud').onchange = updConnUI; $('#bridgeUrl').onchange = updConnUI;
  $('#bridgePort').addEventListener('focus', () => { if ($('#bridgePort').options.length <= 1) refreshBridgePorts(); });
  $('#btnConnect').onclick = connect;
  /* chips */
  $('#chipSearch').oninput = renderChipList;
  $('#btnDetect').onclick = opDetect;
  $('#btnCustom').onclick = () => customChipUI(S.chip);
  $('#optSdpWrite').onchange = () => configChip();
  $('#optWhole').onchange = () => { $('#optStart').disabled = $('#optLen').disabled = $('#optWhole').checked; };
  $('#optWhole').onchange();
  /* ops */
  $('#opRead').onclick = opRead; $('#opWrite').onclick = opWrite; $('#opVerify').onclick = opVerify; $('#opErase').onclick = opErase; $('#opBlank').onclick = opBlank;
  $('#opHealth').onclick = () => switchTab('health');
  $('#btnHealthRun').onclick = runHealth; $('#btnHealthExport').onclick = exportHealth;
  $('#btnCancel').onclick = () => { S.cancel = true; status('cancelling…'); };
  /* files */
  $('#btnOpen').onclick = () => openFile(); $('#btnSaveImg').onclick = saveImageUI; $('#btnExport').onclick = exportUI; $('#btnSettings').onclick = settingsUI;
  document.addEventListener('dragover', e => e.preventDefault());
  document.addEventListener('drop', e => { e.preventDefault(); const f = e.dataTransfer.files[0]; if (f) openFile(f); });
  /* viewer toolbar */
  $('#gotoBox').addEventListener('keydown', e => { if (e.key === 'Enter') gotoText(e.target.value); });
  $('#btnFindToggle').onclick = () => { $('#findbar').classList.toggle('hidden'); if (!$('#findbar').classList.contains('hidden')) $('#fText').focus(); };
  $('#fClose').onclick = () => { $('#findbar').classList.add('hidden'); hv.clearMatches(); };
  $('#fMode').onchange = () => { const m = $('#fMode').value; $('#fWidth').classList.toggle('hidden', m !== 'int'); $('#fEndian').classList.toggle('hidden', m !== 'int'); $('#fText').placeholder = { hex: 'DE AD ?? EF   |   4?   |   *', text: 'text to find', utf16: 'text (UTF-16LE)', dec: '10 255 0 ? 7', int: '123456 or -1', bin: '1010xxxx 00000001', regex: 'U-Boot \\d+\\.\\d+' }[m]; };
  $('#fText').addEventListener('keydown', e => { if (e.key === 'Enter') { e.shiftKey ? findStep(-1) : findStep(1); } });
  $('#fNext').onclick = () => findStep(1); $('#fPrev').onclick = () => findStep(-1); $('#fAll').onclick = findAllUI; $('#fRuns').onclick = runsUI; $('#fStrings').onclick = stringsUI;
  const lf = LS.get('find', null); if (lf) { $('#fMode').value = lf.mode; $('#fText').value = lf.text; } $('#fMode').onchange();
  $('#resClose').onclick = () => { $('#results').classList.add('hidden'); hv.clearMatches(); };
  $('#btnUndo').onclick = () => { const l = hv.undo(); if (l) status('undo: ' + l); };
  $('#btnRedo').onclick = () => { const l = hv.redo(); if (l) status('redo: ' + l); };
  $('#btnFill').onclick = fillUI; $('#btnBookmark').onclick = addBookmark;
  $('#bookmarks').onchange = e => { const v = e.target.value; if (v === 'clear') { LS.set('bookmarks', {}); renderBookmarks(); } else if (v !== '') hv.goto(+v); e.target.value = ''; };
  /* tabs */
  $$('.tab').forEach(t => t.onclick = () => switchTab(t.dataset.tab));
  $('#wBoard').onchange = renderWiring; $('#btnWirePrint').onclick = () => window.print();
  $('#cmpDevice').onclick = () => S.ref ? renderCompare(S.ref, 'device') : toast('Nothing read from the chip yet', 'warn');
  $('#cmpFile').onclick = async () => { const f = await pickFile(); if (!f) return; try { const img = parseImage(f.name, new Uint8Array(await f.arrayBuffer())); renderCompare(img.data, f.name); } catch (e) { toast(e.message, 'err'); } };
  $('#cmpChip').onclick = () => runOp('Compare', async () => { const d = await io.read(0, S.chip.size, (fr, b) => progress(fr, 'reading for compare', b)); switchTab('compare'); renderCompare(d, 'chip'); });
  $('#cmpExport').onclick = () => { const c = S.cmp; if (!c) return; download(new Blob(['start,end,length,buffer,' + c.label + '\r\n' + c.r.ranges.map(([s, e]) => `0x${hx(s, 6)},0x${hx(e - 1, 6)},${e - s},${Array.from(S.buf.subarray(s, Math.min(e, s + 16)), x => hx(x)).join(' ')},${Array.from(c.other.subarray(s, Math.min(e, s + 16)), x => hx(x)).join(' ')}`).join('\r\n')], { type: 'text/csv' }), `diff_${stamp()}.csv`); };
  $('#btnLogClear').onclick = () => { $('#logOut').innerHTML = ''; logN = 0; };
  $('#btnLogSave').onclick = () => download(new Blob([$('#logOut').innerText], { type: 'text/plain' }), `memprog_log_${stamp()}.txt`);
  $('#btnDrawer').onclick = () => $('#side').classList.toggle('open');
  $('#side').addEventListener('click', e => { if (e.target.closest('.ci')) $('#side').classList.remove('open'); });
  window.addEventListener('resize', () => { if ($('#pane-map').classList.contains('active')) renderMap(); });
  /* keyboard */
  document.addEventListener('keydown', e => {
    const ctrl = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    if (k === 'f3' || (ctrl && k === 'g' && !$('#findbar').classList.contains('hidden'))) { e.preventDefault(); findStep(e.shiftKey ? -1 : 1); return; }
    if (ctrl && k === 'f') { e.preventDefault(); switchTab('hex'); $('#findbar').classList.remove('hidden'); $('#fText').focus(); $('#fText').select(); return; }
    if (ctrl && k === 'l') { e.preventDefault(); switchTab('hex'); $('#gotoBox').focus(); $('#gotoBox').select(); return; }
    if (ctrl && k === 'o') { e.preventDefault(); openFile(); return; }
    if (ctrl && k === 's') { e.preventDefault(); saveImageUI(); return; }
    if (ctrl && k === 'e') { e.preventDefault(); exportUI(); return; }
    if (ctrl && k === 'b') { e.preventDefault(); addBookmark(); return; }
    if (ctrl && (k === 'z' || k === 'y') && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); (k === 'z' && !e.shiftKey) ? $('#btnUndo').click() : $('#btnRedo').click(); return; }
    if (e.altKey && !ctrl) { const m = { r: opRead, w: opWrite, v: opVerify, e: opErase, b: opBlank, h: runHealth }[k]; if (m) { e.preventDefault(); m(); return; } }
    if (k === ' ' && $('#pane-tools').classList.contains('active') && !/INPUT|TEXTAREA|SELECT|BUTTON/.test(document.activeElement.tagName)) { e.preventDefault(); window.prodRun && window.prodRun(); }
    if (k === 'escape' && S.busy) S.cancel = true;
  });
  /* initial chip */
  const last = LS.get('chip', 'W25Q64'), c = allChips().find(x => x.name === last) || DB.chips.find(x => x.name === 'W25Q64') || DB.chips[0];
  if (c) selectChip(c, true);
  log(`MemProg Studio ready · ${DB.chips.length} chips in database · ${SerialTransport.available() ? 'Web Serial available' : 'no Web Serial in this browser – use the Python bridge or the simulator'}`);
  if (!SerialTransport.available()) toast('This browser has no Web Serial. Use Chrome/Edge on a computer, the Python bridge, or try the Simulator.', 'warn', 7000);
}
document.addEventListener('DOMContentLoaded', init);
