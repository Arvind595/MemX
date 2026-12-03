/* ===== hexview.js : virtualised multi-format memory viewer / editor ========
   format : hex | bin | oct | udec | sdec | ascii
   group  : 'nib' (4-bit) | 1 | 2 | 4 | 8 bytes, endian 'le' | 'be'
   addr   : hex | dec | row   (row = row:column addressing)                   */
'use strict';

const FMT = {
  hex: { label: 'Hex', base: 16 }, bin: { label: 'Binary', base: 2 }, oct: { label: 'Octal', base: 8 },
  udec: { label: 'Decimal', base: 10 }, sdec: { label: 'Signed dec', base: 10 }, ascii: { label: 'ASCII', base: 0 },
};

/* width in characters of one cell */
function cellWidth(format, group) {
  if (format === 'ascii') return 1;
  if (group === 'nib') return { hex: 1, bin: 4, oct: 2, udec: 2, sdec: 2 }[format];
  const bits = group * 8;
  switch (format) {
    case 'hex': return group * 2;
    case 'bin': return bits;
    case 'oct': return Math.ceil(bits / 3);
    case 'udec': return (2n ** BigInt(bits) - 1n).toString().length;
    case 'sdec': return (-(2n ** BigInt(bits - 1))).toString().length;
  }
  return 2;
}

/* value of `g` bytes at o (Number for g<=4, BigInt for 8) */
function groupValue(buf, o, g, endian) {
  if (g === 8) {
    let v = 0n;
    for (let i = 0; i < 8; i++) { const b = BigInt(buf[o + (endian === 'be' ? i : 7 - i)] || 0); v = (v << 8n) | b; }
    return v;
  }
  let v = 0;
  for (let i = 0; i < g; i++) v = v * 256 + (buf[o + (endian === 'be' ? i : g - 1 - i)] || 0);
  return v;
}

function fmtValue(v, format, bits, upper = true) {
  const w = cellWidth(format, bits === 4 ? 'nib' : bits / 8);
  let s;
  if (format === 'sdec') {
    if (typeof v === 'bigint') { if (v >= 2n ** 63n) v -= 2n ** 64n; }
    else if (v >= 2 ** (bits - 1)) v -= 2 ** bits;
    return String(v).padStart(w, ' ');
  }
  const base = FMT[format].base;
  s = v.toString(base);
  if (upper && base === 16) s = s.toUpperCase();
  return format === 'udec' ? s.padStart(w, ' ') : s.padStart(w, '0');
}

function parseValue(text, format, bits) {
  text = text.trim().replace(/[\s_]/g, '');
  let v;
  try {
    if (format === 'hex') v = BigInt('0x' + text.replace(/^0x/i, ''));
    else if (format === 'bin') v = BigInt('0b' + text.replace(/^0b/i, ''));
    else if (format === 'oct') v = BigInt('0o' + text.replace(/^0o/i, ''));
    else v = BigInt(text);
  } catch { return null; }
  const mod = 2n ** BigInt(bits);
  if (v < 0n) v += mod;
  if (v < 0n || v >= mod) return null;
  return v;
}

function valueBytes(v, g, endian) {
  const out = new Uint8Array(g);
  for (let i = 0; i < g; i++) { const b = Number((v >> BigInt(8 * i)) & 0xFFn); out[endian === 'be' ? g - 1 - i : i] = b; }
  return out;
}

const isPrint = b => b >= 0x20 && b < 0x7F;
const asciiOf = b => isPrint(b) ? String.fromCharCode(b) : '.';

class HexView {
  constructor(root, cb = {}) {
    this.root = root; this.cb = cb;
    this.buf = new Uint8Array(0); this.ref = null; this.dirty = new Uint8Array(0);
    this.base = 0; this.top = 0; this.cursor = 0; this.nib = 0; this.anchor = null; this.pane = 'hex';
    this.o = { format: 'hex', group: 1, endian: 'le', bpr: 16, addr: 'hex', upper: true, ascii: true, diff: true };
    this.undoStack = []; this.redoStack = [];
    this.mStart = new Float64Array(0); this.mLen = new Uint32Array(0); this.mMax = 0; this.mCur = -1;
    this.bookmarks = new Map();
    root.classList.add('hv'); root.tabIndex = 0;
    root.innerHTML = '<div class="hv-head"></div><div class="hv-body"></div><div class="hv-bar"><div class="hv-thumb"></div></div><input class="hv-edit" hidden>';
    this.head = root.querySelector('.hv-head'); this.body = root.querySelector('.hv-body');
    this.bar = root.querySelector('.hv-bar'); this.thumb = root.querySelector('.hv-thumb'); this.editor = root.querySelector('.hv-edit');
    this.rowH = 20; this.raf = 0;
    this._events();
    new ResizeObserver(() => this.invalidate()).observe(root);
  }
  /* ---------- data ---------- */
  setData(buf, ref = null) {
    this.buf = buf; this.ref = ref; this.dirty = new Uint8Array(Math.ceil(buf.length / 8));
    this.undoStack = []; this.redoStack = [];
    this.cursor = clamp(this.cursor, 0, Math.max(0, buf.length - 1)); this.anchor = null;
    this.clearMatches(); this.invalidate(); this._cursorChanged();
  }
  setRef(ref) { this.ref = ref; this.dirty.fill(0); this.invalidate(); }
  isDirty(o) { return (this.dirty[o >> 3] >> (o & 7)) & 1; }
  markDirty(o, n) { for (let i = o; i < o + n; i++) this.dirty[i >> 3] |= 1 << (i & 7); }
  dirtyCount() { let n = 0; for (const b of this.dirty) { let x = b; while (x) { n += x & 1; x >>= 1; } } return n; }
  setBytes(off, bytes, label = 'edit', record = true) {
    off = clamp(off, 0, this.buf.length); bytes = bytes.subarray(0, this.buf.length - off);
    if (!bytes.length) return;
    if (record) { this.undoStack.push({ off, before: this.buf.slice(off, off + bytes.length), after: bytes.slice(), label }); if (this.undoStack.length > 500) this.undoStack.shift(); this.redoStack = []; }
    this.buf.set(bytes, off); this.markDirty(off, bytes.length);
    this.invalidate(); if (this.cb.onChange) this.cb.onChange(off, bytes.length);
  }
  undo() { const u = this.undoStack.pop(); if (!u) return false; this.buf.set(u.before, u.off); this.redoStack.push(u); this.goto(u.off); this.invalidate(); this.cb.onChange && this.cb.onChange(u.off, u.before.length); return u.label; }
  redo() { const u = this.redoStack.pop(); if (!u) return false; this.buf.set(u.after, u.off); this.markDirty(u.off, u.after.length); this.undoStack.push(u); this.goto(u.off); this.invalidate(); this.cb.onChange && this.cb.onChange(u.off, u.after.length); return u.label; }
  /* ---------- options / geometry ---------- */
  setOptions(o) {
    Object.assign(this.o, o);
    const g = this.gbytes();
    if (this.o.bpr % g) this.o.bpr = Math.max(g, this.o.bpr - this.o.bpr % g);
    this.cursor -= this.cursor % g; this.invalidate(); this._cursorChanged();
  }
  gbytes() { return (this.o.group === 'nib' || this.o.format === 'ascii') ? 1 : this.o.group; }
  rows() { return Math.ceil(this.buf.length / this.o.bpr); }
  visRows() { return Math.max(1, Math.floor(this.body.clientHeight / this.rowH)); }
  maxTop() { return Math.max(0, this.rows() - this.visRows()); }
  scrollTo(row) { this.top = clamp(Math.round(row), 0, this.maxTop()); this.invalidate(); }
  goto(off, sel = 0, center = true) {
    if (!this.buf.length) return;
    off = clamp(off, 0, this.buf.length - 1);
    this.cursor = off; this.nib = 0; this.anchor = sel ? off + sel - 1 : null;
    if (sel) { this.anchor = off; this.cursor = Math.min(this.buf.length - 1, off + sel - 1); }
    const r = Math.floor(off / this.o.bpr), v = this.visRows();
    if (r < this.top || r >= this.top + v) this.scrollTo(center ? r - (v >> 1) : r);
    this.invalidate(); this._cursorChanged();
  }
  selection() {
    if (this.anchor == null) return null;
    const a = Math.min(this.anchor, this.cursor), b = Math.max(this.anchor, this.cursor);
    const g = this.gbytes();
    return { start: a - a % g, end: Math.min(this.buf.length, b - b % g + g) };
  }
  selectRange(start, end) { this.anchor = start; this.cursor = Math.max(start, end - 1); this.goto(start, end - start); }
  addrText(off) {
    const w = addrWidth(this.base + this.buf.length);
    if (this.o.addr === 'dec') return String(this.base + off).padStart(String(this.base + this.buf.length).length, '0');
    if (this.o.addr === 'row') return 'R' + String(Math.floor(off / this.o.bpr)).padStart(String(this.rows()).length, '0');
    return hx(this.base + off, w);
  }
  /* ---------- matches ---------- */
  setMatches(starts, lens, maxLen) { this.mStart = starts; this.mLen = lens; this.mMax = maxLen || 1; this.mCur = -1; this.invalidate(); }
  clearMatches() { this.mStart = new Float64Array(0); this.mLen = new Uint32Array(0); this.mMax = 0; this.mCur = -1; this.invalidate(); }
  _firstMatch(off) { let lo = 0, hi = this.mStart.length; while (lo < hi) { const m = (lo + hi) >> 1; if (this.mStart[m] < off) lo = m + 1; else hi = m; } return lo; }
  /* ---------- render ---------- */
  invalidate() { if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.render(); }); }
  render() {
    const o = this.o, buf = this.buf, bpr = o.bpr, g = this.gbytes(), nib = o.group === 'nib' && o.format !== 'ascii';
    const rowsVis = this.visRows() + 1; this.top = clamp(this.top, 0, this.maxTop());
    const startOff = this.top * bpr, endOff = Math.min(buf.length, startOff + rowsVis * bpr);
    const sel = this.selection();
    /* matches overlapping the visible window */
    const mark = new Uint8Array(Math.max(0, endOff - startOff));
    if (this.mStart.length) {
      for (let i = this._firstMatch(startOff - this.mMax); i < this.mStart.length && this.mStart[i] < endOff; i++) {
        const s = this.mStart[i], e = s + this.mLen[i];
        for (let k = Math.max(s, startOff); k < Math.min(e, endOff); k++) mark[k - startOff] = i === this.mCur ? 2 : 1;
      }
    }
    const bits = nib ? 4 : g * 8;
    /* header */
    let h = `<span class="a">${o.addr === 'row' ? 'Row\\Col' : 'Offset'}</span><span class="h">`;
    for (let c = 0; c < bpr; c += g) {
      const lab = o.addr === 'row' ? String(c / g) : hx(c, 2);
      const w = cellWidth(o.format, nib ? 'nib' : g) * (nib ? 2 : 1) + (nib ? 1 : 0);
      h += `<i class="${c && c % 8 === 0 ? 'g8' : ''}" style="width:${w}ch">${lab.padStart(Math.min(w, lab.length), ' ')}</i>`;
    }
    h += '</span>' + (o.ascii ? '<span class="t">ASCII</span>' : '');
    this.head.innerHTML = h;
    /* rows */
    const parts = [];
    for (let r = 0; r < rowsVis; r++) {
      const ro = (this.top + r) * bpr;
      if (ro >= buf.length) break;
      parts.push(`<div class="r"><span class="a">${this.addrText(ro)}</span><span class="h">`);
      for (let c = 0; c < bpr && ro + c < buf.length; c += g) {
        const off = ro + c;
        let cls = c && c % 8 === 0 ? 'g8' : '';
        let dirty = 0, diff = 0, inSel = 0, mt = 0;
        for (let k = 0; k < g; k++) {
          const q = off + k; if (q >= buf.length) break;
          if (this.isDirty(q)) dirty = 1;
          if (o.diff && this.ref && this.ref[q] !== buf[q]) diff = 1;
          if (sel && q >= sel.start && q < sel.end) inSel = 1;
          mt = Math.max(mt, mark[q - startOff] || 0);
        }
        if (dirty) cls += ' m'; if (diff) cls += ' d'; if (inSel) cls += ' s'; if (mt) cls += mt === 2 ? ' fc' : ' f';
        const cur = this.cursor >= off && this.cursor < off + g && this.pane === 'hex';
        if (o.format === 'ascii') {
          const b = buf[off]; cls += isPrint(b) ? ' p' : (b === 0xFF ? ' x' : b === 0 ? ' z' : '');
          parts.push(`<i class="${cls}${cur ? ' c' : ''}" data-o="${off}">${esc(asciiOf(b))}</i>`);
        } else if (nib) {
          const b = buf[off]; if (b === 0xFF) cls += ' x'; else if (b === 0) cls += ' z';
          const hi = fmtValue(b >> 4, o.format, 4, o.upper), lo = fmtValue(b & 15, o.format, 4, o.upper);
          parts.push(`<i class="${cls} nb" data-o="${off}"><b class="${cur && this.nib === 0 ? 'c' : ''}" data-n="0">${hi}</b><b class="${cur && this.nib === 1 ? 'c' : ''}" data-n="1">${lo}</b></i>`);
        } else {
          let all = true, zero = true;
          for (let k = 0; k < g; k++) { const b = buf[off + k]; if (b !== 0xFF) all = false; if (b !== 0) zero = false; }
          if (all) cls += ' x'; else if (zero) cls += ' z';
          const txt = off + g <= buf.length ? fmtValue(groupValue(buf, off, g, o.endian), o.format, bits, o.upper) : ''.padStart(cellWidth(o.format, g), ' ');
          if (cur && o.format === 'hex' && g === 1) {
            parts.push(`<i class="${cls} c" data-o="${off}"><b class="${this.nib === 0 ? 'cn' : ''}">${txt[0]}</b><b class="${this.nib === 1 ? 'cn' : ''}">${txt[1]}</b></i>`);
          } else parts.push(`<i class="${cls}${cur ? ' c' : ''}" data-o="${off}">${txt}</i>`);
        }
      }
      parts.push('</span>');
      if (o.ascii) {
        parts.push('<span class="t">');
        for (let c = 0; c < bpr && ro + c < buf.length; c++) {
          const off = ro + c, b = buf[off];
          let cls = isPrint(b) ? 'p' : '';
          if (sel && off >= sel.start && off < sel.end) cls += ' s';
          if (mark[off - startOff]) cls += ' f';
          if (this.cursor === off) cls += this.pane === 'ascii' ? ' c' : ' ca';
          if (this.isDirty(off)) cls += ' m';
          parts.push(`<i class="${cls}" data-o="${off}" data-a="1">${esc(asciiOf(b))}</i>`);
        }
        parts.push('</span>');
      }
      parts.push('</div>');
    }
    this.body.innerHTML = parts.join('');
    const first = this.body.firstElementChild; if (first && first.offsetHeight) this.rowH = first.offsetHeight;
    /* scrollbar */
    const tot = this.rows(), vis = this.visRows(), bh = this.bar.clientHeight;
    const th = Math.max(24, tot ? bh * Math.min(1, vis / tot) : bh);
    this.thumb.style.height = th + 'px';
    this.thumb.style.top = (this.maxTop() ? (bh - th) * this.top / this.maxTop() : 0) + 'px';
    this.bar.style.display = tot > vis ? '' : 'none';
  }
  /* ---------- interaction ---------- */
  _cursorChanged() { if (this.cb.onCursor) this.cb.onCursor(this.cursor, this.selection()); }
  _offFromEvent(e) { const t = e.target.closest('[data-o]'); if (!t) return null; const n = e.target.closest('[data-n]'); return { off: +t.dataset.o, ascii: !!t.dataset.a, nib: n ? +n.dataset.n : 0 }; }
  _events() {
    const r = this.root;
    let drag = false;
    this.body.addEventListener('mousedown', e => {
      const p = this._offFromEvent(e); if (!p) return;
      r.focus(); this._closeEditor();
      this.pane = p.ascii ? 'ascii' : 'hex';
      if (e.shiftKey) { if (this.anchor == null) this.anchor = this.cursor; }
      else this.anchor = p.off;
      this.cursor = p.off; this.nib = p.nib; drag = true; this.invalidate(); this._cursorChanged(); e.preventDefault();
    });
    window.addEventListener('mousemove', e => {
      if (!drag) return; const p = this._offFromEvent(e); if (!p) return;
      if (p.off !== this.cursor) { this.cursor = p.off; this.invalidate(); this._cursorChanged(); }
    });
    window.addEventListener('mouseup', () => { if (drag && this.anchor === this.cursor) this.anchor = null; drag = false; this.invalidate(); this._cursorChanged(); });
    this.body.addEventListener('dblclick', e => { const p = this._offFromEvent(e); if (p && !p.ascii) this._openEditor(p.off); });
    r.addEventListener('wheel', e => {
      if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;          /* horizontal: native scroll */
      e.preventDefault(); const d = e.deltaMode === 1 ? e.deltaY : e.deltaY / this.rowH; this.scrollTo(this.top + (Math.abs(d) < 1 ? Math.sign(d) : d));
    }, { passive: false });
    this.body.addEventListener('scroll', () => { this.head.scrollLeft = this.body.scrollLeft; });
    /* touch: vertical drags scroll rows, horizontal drags pan natively */
    let ty = null, tx = 0, tTop = 0, axis = null;
    r.addEventListener('touchstart', e => { ty = e.touches[0].clientY; tx = e.touches[0].clientX; tTop = this.top; axis = null; }, { passive: true });
    r.addEventListener('touchmove', e => {
      if (ty == null) return;
      const dy = ty - e.touches[0].clientY, dx = tx - e.touches[0].clientX;
      if (!axis && Math.abs(dx) + Math.abs(dy) > 6) axis = Math.abs(dy) >= Math.abs(dx) ? 'y' : 'x';
      if (axis === 'y') { this.scrollTo(tTop + dy / this.rowH); e.preventDefault(); }
    }, { passive: false });
    r.addEventListener('touchend', () => { ty = null; });
    /* scrollbar drag */
    this.thumb.addEventListener('mousedown', e => {
      const y0 = e.clientY, t0 = this.top, span = this.bar.clientHeight - this.thumb.offsetHeight;
      const mv = ev => this.scrollTo(t0 + (ev.clientY - y0) / Math.max(1, span) * this.maxTop());
      const up = () => { window.removeEventListener('mousemove', mv); window.removeEventListener('mouseup', up); };
      window.addEventListener('mousemove', mv); window.addEventListener('mouseup', up); e.preventDefault(); e.stopPropagation();
    });
    this.bar.addEventListener('mousedown', e => { if (e.target !== this.bar) return; const f = (e.clientY - this.bar.getBoundingClientRect().top) / this.bar.clientHeight; this.scrollTo(f * this.maxTop()); });
    r.addEventListener('keydown', e => this._key(e));
    r.addEventListener('paste', e => {
      const t = e.clipboardData.getData('text'); e.preventDefault();
      const bytes = this.pane === 'ascii' ? new TextEncoder().encode(t) : parseHexBytes(t);
      if (bytes && bytes.length) { this.setBytes(this.cursor, bytes, 'paste'); toast(`Pasted ${bytes.length} bytes at 0x${hx(this.cursor, 4)}`); }
    });
    r.addEventListener('copy', e => {
      const s = this.selection() || { start: this.cursor, end: this.cursor + this.gbytes() };
      const part = this.buf.subarray(s.start, s.end);
      e.clipboardData.setData('text/plain', this.pane === 'ascii' ? Array.from(part, asciiOf).join('') : Array.from(part, b => hx(b)).join(' '));
      e.preventDefault(); toast(`Copied ${part.length} bytes`);
    });
    this.editor.addEventListener('keydown', e => {
      if (e.key === 'Enter') { this._commitEditor(); e.preventDefault(); e.stopPropagation(); }
      if (e.key === 'Escape') { this._closeEditor(); r.focus(); e.stopPropagation(); }
    });
    this.editor.addEventListener('blur', () => this._closeEditor());
  }
  _move(off, extend) {
    if (!this.buf.length) return;
    off = clamp(off, 0, this.buf.length - 1);
    if (extend) { if (this.anchor == null) this.anchor = this.cursor; } else this.anchor = null;
    this.cursor = off; this.nib = 0;
    const row = Math.floor(off / this.o.bpr);
    if (row < this.top) this.scrollTo(row); else if (row >= this.top + this.visRows()) this.scrollTo(row - this.visRows() + 1);
    this.invalidate(); this._cursorChanged();
  }
  _key(e) {
    if (this.editor && !this.editor.hidden) return;
    const g = this.gbytes(), bpr = this.o.bpr, ctrl = e.ctrlKey || e.metaKey, sh = e.shiftKey;
    const k = e.key;
    const nav = { ArrowLeft: -g, ArrowRight: g, ArrowUp: -bpr, ArrowDown: bpr, PageUp: -bpr * this.visRows(), PageDown: bpr * this.visRows() };
    if (k in nav) {
      if (!sh && this.o.group === 'nib' && this.o.format !== 'ascii' && (k === 'ArrowLeft' || k === 'ArrowRight') && this.pane === 'hex') {
        if (k === 'ArrowRight' && this.nib === 0) { this.nib = 1; this.invalidate(); e.preventDefault(); return; }
        if (k === 'ArrowLeft' && this.nib === 1) { this.nib = 0; this.invalidate(); e.preventDefault(); return; }
        this._move(this.cursor + nav[k], false); if (k === 'ArrowLeft') this.nib = 1; this.invalidate(); e.preventDefault(); return;
      }
      this._move(this.cursor + nav[k], sh); e.preventDefault(); return;
    }
    if (k === 'Home') { this._move(ctrl ? 0 : this.cursor - this.cursor % bpr, sh); e.preventDefault(); return; }
    if (k === 'End') { this._move(ctrl ? this.buf.length - 1 : this.cursor - this.cursor % bpr + bpr - 1, sh); e.preventDefault(); return; }
    if (k === 'Tab' && this.o.ascii) { this.pane = this.pane === 'hex' ? 'ascii' : 'hex'; this.invalidate(); e.preventDefault(); return; }
    if (k === 'Escape') { this.anchor = null; this.invalidate(); this._cursorChanged(); return; }
    if (ctrl && (k === 'a' || k === 'A')) { this.anchor = 0; this.cursor = this.buf.length - 1; this.invalidate(); this._cursorChanged(); e.preventDefault(); return; }
    if (ctrl) return;
    if (k === 'Enter' && this.pane === 'hex') { this._openEditor(this.cursor - this.cursor % g); e.preventDefault(); return; }
    if (k === 'Delete' || k === 'Backspace') {
      const s = this.selection() || { start: this.cursor, end: this.cursor + g };
      this.setBytes(s.start, new Uint8Array(s.end - s.start).fill(0xFF), 'clear to FF'); e.preventDefault(); return;
    }
    if (k.length !== 1) return;
    if (this.pane === 'ascii') {
      const c = k.charCodeAt(0); if (c > 0xFF) return;
      this.setBytes(this.cursor, new Uint8Array([c]), 'type'); this._move(this.cursor + 1, false); e.preventDefault(); return;
    }
    /* direct nibble typing in hex (byte or nibble grouping) */
    if (this.o.format === 'hex' && (g === 1) && /^[0-9a-f]$/i.test(k)) {
      const v = parseInt(k, 16), b = this.buf[this.cursor];
      const nb = this.nib === 0 ? (v << 4) | (b & 0x0F) : (b & 0xF0) | v;
      const wasNib = this.nib;
      this.setBytes(this.cursor, new Uint8Array([nb]), 'type');
      if (wasNib === 0) { this.nib = 1; this.invalidate(); } else this._move(this.cursor + 1, false);
      e.preventDefault(); return;
    }
    if (/^[0-9a-f\-]$/i.test(k)) { this._openEditor(this.cursor - this.cursor % g, k); e.preventDefault(); }
  }
  _openEditor(off, initial) {
    if (this.o.format === 'ascii') return;
    const cell = this.body.querySelector(`[data-o="${off}"]:not([data-a])`); if (!cell) return;
    const g = this.gbytes(), nib = this.o.group === 'nib';
    const rr = cell.getBoundingClientRect(), pr = this.root.getBoundingClientRect();
    const ed = this.editor;
    ed.hidden = false; ed.dataset.off = off;
    Object.assign(ed.style, { left: (rr.left - pr.left - 3) + 'px', top: (rr.top - pr.top - 2) + 'px', width: Math.max(rr.width + 10, 60) + 'px' });
    ed.value = initial != null ? initial : (nib ? fmtValue(this.buf[off], this.o.format === 'sdec' ? 'udec' : this.o.format, 8, this.o.upper).trim()
      : fmtValue(groupValue(this.buf, off, g, this.o.endian), this.o.format, g * 8, this.o.upper).trim());
    ed.title = `Enter a ${FMT[this.o.format].label.toLowerCase()} value for ${nib ? 1 : g} byte(s), Enter to write`;
    ed.focus(); if (initial == null) ed.select();
  }
  _commitEditor() {
    const ed = this.editor, off = +ed.dataset.off, nib = this.o.group === 'nib', g = nib ? 1 : this.gbytes();
    const v = parseValue(ed.value, this.o.format === 'ascii' ? 'hex' : this.o.format, g * 8);
    if (v == null) { ed.classList.add('bad'); setTimeout(() => ed.classList.remove('bad'), 400); return; }
    this.setBytes(off, valueBytes(v, g, this.o.endian), 'edit value');
    this._closeEditor(); this._move(off + g, false); this.root.focus();
  }
  _closeEditor() { if (!this.editor.hidden) { this.editor.hidden = true; } }
}

/* "DE AD be ef", "0xDE,0xAD", "deadbeef" -> bytes (null when invalid) */
function parseHexBytes(t) {
  const s = t.replace(/0x/gi, '').replace(/[^0-9a-f]/gi, ' ').trim();
  if (!s) return null;
  const parts = s.split(/\s+/);
  const out = [];
  for (const p of parts) {
    if (p.length <= 2) out.push(parseInt(p, 16));
    else { if (p.length % 2) return null; for (let i = 0; i < p.length; i += 2) out.push(parseInt(p.substr(i, 2), 16)); }
  }
  return new Uint8Array(out);
}
