/* ===== util.js : small helpers shared by every module ===================== */
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

function el(tag, attrs, ...kids) {
  const e = document.createElement(tag);
  if (attrs) for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'style' && typeof v === 'object') Object.assign(e.style, v);
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
}

const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hx = (n, w = 2) => (n >>> 0).toString(16).toUpperCase().padStart(w, '0');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const sleep = ms => new Promise(r => setTimeout(r, ms));

function addrWidth(size) { return Math.max(4, Math.ceil(Math.log2(Math.max(size, 2)) / 4)); }

function fmtSize(n) {
  if (n >= 1048576 && n % 1048576 === 0) return (n / 1048576) + ' MB';
  if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB';
  if (n >= 1024 && n % 1024 === 0) return (n / 1024) + ' KB';
  if (n >= 1024) return (n / 1024).toFixed(1) + ' KB';
  return n + ' B';
}
function fmtBits(n) { return n >= 1048576 ? (n * 8 / 1048576) + ' Mbit' : (n * 8 / 1024) + ' Kbit'; }
function fmtTime(ms) {
  if (ms == null || !isFinite(ms)) return '–';
  if (ms < 1) return (ms * 1000).toFixed(0) + ' µs';
  if (ms < 1000) return ms.toFixed(ms < 10 ? 2 : 0) + ' ms';
  if (ms < 60000) return (ms / 1000).toFixed(1) + ' s';
  return Math.floor(ms / 60000) + ' min ' + Math.round((ms % 60000) / 1000) + ' s';
}

/* "0x1F", "1f h", "4K", "2M", "65536", "$FF" */
function parseNum(s, dflt = NaN) {
  if (s == null) return dflt;
  s = String(s).trim().toLowerCase().replace(/_/g, '');
  if (!s) return dflt;
  let mul = 1;
  if (/[0-9a-f]\s*k$/.test(s) && !/^0x/.test(s)) { mul = 1024; s = s.slice(0, -1); }
  else if (/m$/.test(s)) { mul = 1048576; s = s.slice(0, -1); }
  let v;
  if (/^0x[0-9a-f]+$/.test(s)) v = parseInt(s.slice(2), 16);
  else if (/^\$[0-9a-f]+$/.test(s)) v = parseInt(s.slice(1), 16);
  else if (/^[0-9a-f]+h$/.test(s)) v = parseInt(s.slice(0, -1), 16);
  else if (/^0b[01]+$/.test(s)) v = parseInt(s.slice(2), 2);
  else if (/^\d+$/.test(s)) v = parseInt(s, 10);
  else if (/^[0-9a-f]+$/.test(s)) v = parseInt(s, 16);
  else return dflt;
  return v * mul;
}

/* ---- checksums ---------------------------------------------------------- */
const CRC32_TAB = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) { let c = i; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[i] = c >>> 0; }
  return t;
})();
function crc32(buf, start = 0, end = buf.length, crc = 0) {
  crc = ~crc >>> 0;
  for (let i = start; i < end; i++) crc = CRC32_TAB[(crc ^ buf[i]) & 0xFF] ^ (crc >>> 8);
  return (~crc) >>> 0;
}
function crc16ccitt(buf, crc = 0xFFFF) {
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i] << 8;
    for (let k = 0; k < 8; k++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
  }
  return crc;
}
function sums(buf, s = 0, e = buf.length) {
  let s8 = 0, s16 = 0, x = 0;
  for (let i = s; i < e; i++) { s8 = (s8 + buf[i]) & 0xFF; x ^= buf[i]; }
  for (let i = s; i + 1 < e; i += 2) s16 = (s16 + (buf[i] | (buf[i + 1] << 8))) & 0xFFFF;
  return { sum8: s8, sum16: s16, xor8: x, twos: (0x100 - s8) & 0xFF };
}
async function sha256Hex(bytes) {
  if (!(window.crypto && crypto.subtle)) return null;
  const d = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(d), b => hx(b)).join('');
}
function entropy(buf, s = 0, e = buf.length) {
  const n = e - s; if (n <= 0) return 0;
  const h = new Uint32Array(256);
  for (let i = s; i < e; i++) h[buf[i]]++;
  let H = 0;
  for (let i = 0; i < 256; i++) if (h[i]) { const p = h[i] / n; H -= p * Math.log2(p); }
  return H;
}

/* ---- storage / download -------------------------------------------------- */
const LS = {
  get(k, d) { try { const v = localStorage.getItem('memprog.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('memprog.' + k, JSON.stringify(v)); } catch { } },
};
function download(data, name, type = 'application/octet-stream') {
  const blob = data instanceof Blob ? data : new Blob(Array.isArray(data) ? data : [data], { type });
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}
function pickFile(accept) {
  return new Promise(res => {
    const i = el('input', { type: 'file', accept });
    i.onchange = () => res(i.files[0] || null);
    i.click();
  });
}
function stamp() { const d = new Date(); return d.toISOString().slice(0, 19).replace(/[:T]/g, '-'); }

/* ---- UI feedback -------------------------------------------------------- */
function toast(msg, kind = 'info', ms = 3500) {
  const t = el('div', { class: 'toast ' + kind }, msg);
  $('#toasts').append(t);
  setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 300); }, ms);
}
function beep(ok = true) {
  try {
    const ac = beep.ac || (beep.ac = new (window.AudioContext || window.webkitAudioContext)());
    const o = ac.createOscillator(), g = ac.createGain();
    o.frequency.value = ok ? 1320 : 220; o.type = ok ? 'sine' : 'square';
    g.gain.value = 0.06; o.connect(g); g.connect(ac.destination);
    o.start(); o.stop(ac.currentTime + (ok ? 0.12 : 0.35));
  } catch { }
}

/* ---- modal dialogs ------------------------------------------------------ */
function modal(title, body, buttons = [{ label: 'Close', value: null }], opts = {}) {
  return new Promise(resolve => {
    const close = v => { bg.remove(); resolve(v); };
    const foot = el('div', { class: 'modal-foot' }, buttons.map(b =>
      el('button', { class: b.cls || '', onclick: async () => { if (b.check && !(await b.check())) return; close(typeof b.value === 'function' ? b.value() : b.value); } }, b.label)));
    const box = el('div', { class: 'modal' + (opts.wide ? ' wide' : '') },
      el('div', { class: 'modal-head' }, el('h3', null, title), el('button', { class: 'icon', 'aria-label': 'Close', onclick: () => close(null) }, '✕')),
      el('div', { class: 'modal-body' }, body), foot);
    const bg = el('div', { class: 'modal-bg', onmousedown: e => { if (e.target === bg) close(null); } }, box);
    document.body.append(bg);
    const f = box.querySelector('input,select,textarea'); if (f) setTimeout(() => f.focus(), 30);
    box.addEventListener('keydown', e => { if (e.key === 'Escape') close(null); });
  });
}
async function confirmBox(title, text, okLabel = 'Continue', danger = false) {
  return modal(title, el('p', { html: text }), [{ label: 'Cancel', value: false }, { label: okLabel, value: true, cls: danger ? 'danger' : 'primary' }]);
}
