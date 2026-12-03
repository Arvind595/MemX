/* ===== finder.js : byte / pattern search engine ==========================
   Modes: hex (wildcards ?? and nibble ?), text (ASCII, opt. case-insensitive),
   utf16 (LE), dec (decimal byte list), int (8/16/32/64-bit value, LE/BE),
   bin (bit pattern with x wildcards), regex (on Latin-1 text of the buffer). */
'use strict';

function compilePattern(mode, text, o = {}) {
  text = text.trim();
  if (!text) throw new Error('empty pattern');
  const bytes = [], mask = [], ci = [];
  const push = (b, m = 0xFF, c = false) => { bytes.push(b & 0xFF); mask.push(m); ci.push(c); };
  switch (mode) {
    case 'hex': {
      const toks = text.replace(/0x/gi, '').replace(/[,;]/g, ' ').trim().split(/\s+/).flatMap(t => {
        if (t.length > 2) { if (t.length % 2) throw new Error(`odd-length hex group "${t}"`); return t.match(/../g); }
        return [t.padStart(2, '0')];
      });
      for (const t of toks) {
        if (!/^[0-9a-f?*]{2}$/i.test(t)) throw new Error(`bad hex byte "${t}" (use ?? or * for any byte, 4? for a nibble)`);
        if (t === '??' || t === '**' || t === '*') { push(0, 0); continue; }
        const hi = t[0], lo = t[1];
        const m = (hi === '?' ? 0 : 0xF0) | (lo === '?' ? 0 : 0x0F);
        push(((hi === '?' ? 0 : parseInt(hi, 16)) << 4) | (lo === '?' ? 0 : parseInt(lo, 16)), m);
      }
      break;
    }
    case 'text':
      for (const ch of text) { const c = ch.charCodeAt(0); if (c > 0xFF) throw new Error('only Latin-1 characters'); push(c, 0xFF, !!o.icase && /[a-z]/i.test(ch)); }
      break;
    case 'utf16':
      for (const ch of text) { const c = ch.charCodeAt(0); push(c & 0xFF, 0xFF, !!o.icase && /[a-z]/i.test(ch)); push(c >> 8); }
      break;
    case 'dec':
      for (const t of text.split(/[\s,;]+/)) {
        if (t === '?' || t === '*') { push(0, 0); continue; }
        const v = Number(t); if (!Number.isInteger(v) || v < -128 || v > 255) throw new Error(`"${t}" is not a byte value (-128..255)`);
        push(v & 0xFF);
      }
      break;
    case 'bin':
      for (const t of text.replace(/[^01xX?\s]/g, '').split(/\s+/)) {
        if (!t) continue;
        if (t.length !== 8) throw new Error(`"${t}" must be 8 bits (use x for don't care)`);
        let b = 0, m = 0;
        for (let i = 0; i < 8; i++) { const ch = t[i]; b <<= 1; m <<= 1; if (ch === '1') { b |= 1; m |= 1; } else if (ch === '0') m |= 1; }
        push(b, m);
      }
      break;
    case 'int': {
      const width = o.width || 2, endian = o.endian || 'le';
      let v; try { v = BigInt(text.replace(/_/g, '')); } catch { throw new Error('not an integer'); }
      const bits = BigInt(width * 8);
      if (v < 0n) v += 1n << bits;
      if (v < 0n || v >= (1n << bits)) throw new Error(`value does not fit in ${width * 8} bits`);
      const bs = valueBytes(v, width, endian); bs.forEach(b => push(b));
      break;
    }
    case 'regex': {
      let re; try { re = new RegExp(text, 'g' + (o.icase ? 'i' : '')); } catch (e) { throw new Error(e.message); }
      return { kind: 'regex', re, len: 1 };
    }
    default: throw new Error('unknown mode');
  }
  if (!bytes.length) throw new Error('empty pattern');
  return { kind: 'bytes', bytes: Uint8Array.from(bytes), mask: Uint8Array.from(mask), ci, len: bytes.length };
}

function _matchAt(buf, i, p) {
  const { bytes, mask, ci } = p;
  for (let k = 0; k < bytes.length; k++) {
    let b = buf[i + k];
    if (ci[k]) { if ((b | 0x20) !== (bytes[k] | 0x20)) return false; }
    else if ((b & mask[k]) !== (bytes[k] & mask[k])) return false;
  }
  return true;
}

function latin1(buf, s, e) {
  let out = '';
  for (let i = s; i < e; i += 8192) out += String.fromCharCode.apply(null, buf.subarray(i, Math.min(e, i + 8192)));
  return out;
}

/* all matches in [start,end), aligned to `align`, at most `max` */
function findAll(buf, p, { start = 0, end = buf.length, align = 1, max = 100000 } = {}) {
  const starts = [], lens = [];
  if (p.kind === 'regex') {
    const s = latin1(buf, start, end); p.re.lastIndex = 0; let m;
    while ((m = p.re.exec(s)) && starts.length < max) {
      if (!m[0].length) { p.re.lastIndex++; continue; }
      const off = start + m.index;
      if (off % align === 0) { starts.push(off); lens.push(m[0].length); }
    }
    return { starts: Float64Array.from(starts), lens: Uint32Array.from(lens), truncated: starts.length >= max };
  }
  const n = p.len, last = end - n;
  const fast = p.mask[0] === 0xFF && !p.ci[0];
  for (let i = start; i <= last;) {
    if (fast) { i = buf.indexOf(p.bytes[0], i); if (i < 0 || i > last) break; }
    if (i % align === 0 && _matchAt(buf, i, p)) {
      starts.push(i); lens.push(n);
      if (starts.length >= max) return { starts: Float64Array.from(starts), lens: Uint32Array.from(lens), truncated: true };
    }
    i++;
  }
  return { starts: Float64Array.from(starts), lens: Uint32Array.from(lens), truncated: false };
}

/* next match after `from` (dir +1) or before it (dir -1), wrapping */
function findOne(buf, p, from, dir, { start = 0, end = buf.length, align = 1 } = {}) {
  if (p.kind === 'regex') {
    const r = findAll(buf, p, { start, end, align, max: 1e6 });
    if (!r.starts.length) return null;
    let idx = -1;
    if (dir > 0) { idx = r.starts.findIndex(s => s > from); if (idx < 0) idx = 0; }
    else { for (let i = r.starts.length - 1; i >= 0; i--) if (r.starts[i] < from) { idx = i; break; } if (idx < 0) idx = r.starts.length - 1; }
    return { off: r.starts[idx], len: r.lens[idx], wrapped: dir > 0 ? r.starts[idx] <= from : r.starts[idx] >= from };
  }
  const n = p.len, last = end - n, total = Math.max(0, last - start + 1);
  for (let k = 1; k <= total; k++) {
    let i = from + dir * k;
    i = start + ((((i - start) % total) + total) % total);
    if (i % align === 0 && _matchAt(buf, i, p)) return { off: i, len: n, wrapped: dir > 0 ? i <= from : i >= from };
  }
  return null;
}

/* runs of one repeated byte, e.g. 0xFF fill areas */
function findRuns(buf, minLen = 64, only = null, max = 5000) {
  const out = [];
  let i = 0;
  while (i < buf.length && out.length < max) {
    const v = buf[i]; let j = i + 1;
    while (j < buf.length && buf[j] === v) j++;
    if (j - i >= minLen && (only == null || only === v)) out.push({ start: i, len: j - i, value: v });
    i = j;
  }
  return out;
}

/* printable ASCII (and optional UTF-16LE) strings */
function findStrings(buf, minLen = 6, utf16 = false, max = 5000) {
  const out = [];
  let s = -1;
  for (let i = 0; i <= buf.length && out.length < max; i++) {
    const ok = i < buf.length && isPrint(buf[i]);
    if (ok && s < 0) s = i;
    if (!ok && s >= 0) { if (i - s >= minLen) out.push({ start: s, len: i - s, text: latin1(buf, s, i), enc: 'ascii' }); s = -1; }
  }
  if (utf16) {
    s = -1;
    for (let i = 0; i + 1 <= buf.length && out.length < max; i += 2) {
      const ok = i + 1 < buf.length && isPrint(buf[i]) && buf[i + 1] === 0;
      if (ok && s < 0) s = i;
      if (!ok && s >= 0) {
        if ((i - s) / 2 >= minLen) { let t = ''; for (let k = s; k < i; k += 2) t += String.fromCharCode(buf[k]); out.push({ start: s, len: i - s, text: t, enc: 'utf16' }); }
        s = -1;
      }
    }
    out.sort((a, b) => a.start - b.start);
  }
  return out;
}
