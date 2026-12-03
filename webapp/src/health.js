/* ===== health.js : chip quality check ======================================
   quick    : non destructive  (ID/ACK, read stability, data-line activity,
                                address-line aliasing by reading, status regs)
   standard : + backup -> pattern tests on one sector -> address-line marker
                test -> program/erase timing -> restore
   full     : whole-chip destructive tests (erase / PRNG / inverse / March C-)
              with optional backup + restore                                  */
'use strict';

const PASS = 'pass', WARN = 'warn', FAIL = 'fail', SKIP = 'skip', INFO = 'info';
const hash8 = a => { let h = Math.imul((a >>> 0) ^ 0x5BD1E995, 0x9E3779B1); h ^= h >>> 15; h = Math.imul(h, 0x85EBCA77); return (h ^ (h >>> 13)) & 0xFF; };

class HealthRunner {
  constructor(ctx) {
    this.c = ctx;                       /* {cl, chip, io:{read,write}, progress(frac,label), log, cancelled()} */
    this.tests = []; this.bad = []; this.timing = [];
    this.bits = { s0: new Array(8).fill(0), s1: new Array(8).fill(0), flip: new Array(8).fill(0) };
  }
  get chip() { return this.c.chip; }
  writable() { return this.chip.bus !== 'par_eprom' && !(this.chip.flags || []).includes('READONLY'); }
  isFlash() { return this.chip.bus === 'spi_nor' || this.chip.bus === 'par_flash'; }
  byteWritable() { return ['par_sram', 'par_eeprom', 'i2c', 'spi_eeprom', 'microwire'].includes(this.chip.bus); }
  add(name, status, detail, extra) { const t = { name, status, detail, extra }; this.tests.push(t); this.c.log(`[health] ${name}: ${status.toUpperCase()} – ${detail}`, status === FAIL ? 'err' : status === WARN ? 'warn' : 'info'); return t; }
  check() { if (this.c.cancelled()) throw new Error('cancelled'); }
  prog(f, label) { this.c.progress(f, label); }
  compare(base, exp, got, kind = 'pattern') {
    let n = 0;
    for (let i = 0; i < exp.length; i++) {
      const x = exp[i] ^ got[i]; if (!x) continue;
      n++;
      for (let b = 0; b < 8; b++) if (x & (1 << b)) { if (got[i] & (1 << b)) this.bits.s1[b]++; else this.bits.s0[b]++; }
      if (this.bad.length < 200) this.bad.push({ addr: base + i, exp: exp[i], got: got[i], kind });
    }
    return n;
  }
  timeCheck(op, measured, tt, unit) {
    if (!tt || !tt[1] || measured == null) return null;
    const [typ, max] = tt;
    this.timing.push({ op, measured, typ, max, unit });
    if (measured > max * 3) return FAIL;
    if (measured > max) return WARN;
    return PASS;
  }
  areaFor() {
    const c = this.chip, size = c.size;
    let len = this.isFlash() ? (c.bus === 'spi_nor' ? 4096 : c.sector || 4096) : Math.min(size, 4096);
    if (c.bus === 'par_sram') len = Math.min(size, 8192);
    len = Math.min(len, size);
    return { start: size - len, len };
  }
  pattern(kind, start, len) {
    const d = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      const a = start + i;
      d[i] = kind === '55' ? 0x55 : kind === 'AA' ? 0xAA : kind === '00' ? 0 : kind === 'FF' ? 0xFF
        : kind === 'walk1' ? 1 << (a & 7) : kind === 'walk0' ? (~(1 << (a & 7))) & 0xFF
        : kind === 'addr' ? ((a & 0xFF) ^ ((a >>> 8) & 0xFF) ^ ((a >>> 16) & 0xFF)) : kind === 'prng' ? hash8(a) : kind === 'prngi' ? hash8(a) ^ 0xFF : 0;
    }
    return d;
  }
  async eraseArea(start, len) {
    const c = this.chip;
    if (c.bus === 'spi_nor') return this.c.cl.eraseSector(start, 4096);
    if (c.bus === 'par_flash') return this.c.cl.eraseSector(start, c.sector || 4096);
    return null;
  }

  /* ------------------------------------------------------------------ */
  async run(mode, opt = {}) {
    const t0 = performance.now(), c = this.chip;
    const rep = { mode, chip: c.name, bus: c.bus, size: c.size, started: new Date().toISOString(), board: this.c.cl.info ? this.c.cl.info.name : '' };
    try {
      await this.quick();
      if (mode !== 'quick') {
        if (!this.writable()) this.add('Write tests', SKIP, c.bus === 'par_eprom' ? 'EPROMs cannot be erased electrically: only read tests are possible.' : 'chip is read-only');
        else if (mode === 'standard') await this.standard();
        else await this.full(opt);
      }
    } catch (e) {
      if (e.message === 'cancelled') this.add('Run', WARN, 'cancelled by user – results are partial');
      else this.add('Run', FAIL, 'stopped: ' + e.message);
    }
    rep.tests = this.tests; rep.bits = this.bits; rep.bad = this.bad; rep.timing = this.timing;
    rep.duration = performance.now() - t0;
    const f = this.tests.filter(t => t.status === FAIL).length, w = this.tests.filter(t => t.status === WARN).length;
    rep.verdict = f ? FAIL : w ? WARN : PASS;
    rep.score = Math.max(0, 100 - 30 * f - 8 * w);
    this.prog(1, 'done');
    return rep;
  }

  /* ---------------- quick : nothing is written ---------------- */
  async quick() {
    const cl = this.c.cl, c = this.chip, info = cl.info || {};
    /* 1 link + voltage */
    const mv = info.logicMv || 5000, logicV = mv / 1000;
    let vs = PASS, vd = `${info.name || 'device'}, ${logicV} V logic, ${fmtSize(cl.chunk())} frames`;
    if (c.vmax && c.vmax < logicV - 0.3) { vs = WARN; vd += ` – chip max ${c.vmax} V: use a level shifter or a 3.3 V adapter`; }
    else if (c.vmin && c.vmin > logicV + 0.3 && !c.bus.startsWith('par_')) { vs = WARN; vd += ` – chip needs ≥ ${c.vmin} V supply`; }
    this.add('Link & logic level', vs, vd);
    this.check();
    /* 2 identification */
    this.prog(0.02, 'identification');
    if (c.bus === 'spi_nor' || c.bus === 'par_flash') {
      const id = Array.from(await cl.readId(), b => hx(b)).join('');
      if (/^(FF)+$/.test(id)) this.add('Identification', FAIL, `ID ${id}: no response – check power, CS# and the data-out line`);
      else if (/^(00)+$/.test(id)) this.add('Identification', FAIL, `ID ${id}: data-out stuck low – check wiring / pull-ups / chip power`);
      else if (c.id && id === c.id) this.add('Identification', PASS, `JEDEC ID ${id} matches ${c.name}`);
      else {
        const hit = (this.c.db.chips || []).filter(x => x.id === id).map(x => x.name);
        this.add('Identification', WARN, `ID ${id}` + (hit.length ? ` belongs to ${hit.slice(0, 3).join(', ')} – a different chip is selected` : ' is not in the database'));
      }
    } else if (c.bus === 'i2c') {
      const found = await cl.i2cScan();
      await cl.config(c, this.c.db);
      const want = c.i2c || 0x50;
      if (found.includes(want)) this.add('Identification', PASS, `ACK at 0x${hx(want)}` + (found.length > 1 ? ` (bus also has ${found.filter(a => a !== want).map(a => '0x' + hx(a)).join(' ')})` : ''));
      else if (found.length) this.add('Identification', WARN, `no ACK at 0x${hx(want)}, devices at ${found.map(a => '0x' + hx(a)).join(' ')} – check A0-A2 pins`);
      else this.add('Identification', FAIL, 'no device acknowledges – check SDA/SCL wiring, pull-ups and power');
    } else this.add('Identification', SKIP, 'this chip type has no electronic ID');
    this.check();
    /* 3 read stability on spread samples */
    const sz = c.size, sampLen = Math.min(sz, sz > 65536 ? 4096 : 16384);
    const spots = sz > 65536 ? [0, sz / 4, sz / 2, (3 * sz) / 4, sz - sampLen].map(x => Math.floor(x / 256) * 256) : [0];
    const passes = c.bus === 'par_eprom' ? 6 : 4;
    const first = [];
    let unstable = 0, unstableBits = 0, k = 0;
    for (const s of spots) {
      const ref = await this.c.io.read(s, sampLen); first.push(ref);
      for (let p = 1; p < passes; p++) {
        this.check();
        this.prog(0.05 + 0.4 * (++k / (spots.length * (passes - 1))), `read stability ${p}/${passes - 1}`);
        const again = await this.c.io.read(s, sampLen);
        for (let i = 0; i < sampLen; i++) {
          const x = ref[i] ^ again[i];
          if (x) { unstable++; for (let b = 0; b < 8; b++) if (x & (1 << b)) { this.bits.flip[b]++; unstableBits++; } if (this.bad.length < 200) this.bad.push({ addr: s + i, exp: ref[i], got: again[i], kind: 'unstable read' }); }
        }
      }
    }
    const tot = spots.length * sampLen * (passes - 1);
    if (unstable) this.add('Read stability', FAIL, `${unstable} of ${tot} re-read bytes changed (${unstableBits} bits) – loose contact, missing decoupling cap, marginal timing or weak cells`);
    else this.add('Read stability', PASS, `${passes} passes over ${spots.length} area(s), ${fmtSize(spots.length * sampLen)} each pass: identical`);
    /* 4 data-line activity */
    const all = new Uint8Array(first.reduce((n, a) => n + a.length, 0)); { let o = 0; for (const a of first) { all.set(a, o); o += a.length; } }
    const uniq = new Set(all).size, ones = new Array(8).fill(0);
    for (const b of all) for (let i = 0; i < 8; i++) if (b & (1 << i)) ones[i]++;
    const n = all.length;
    if (uniq === 1 && all[0] === 0xFF) this.add('Data lines', c.bus === 'par_eprom' || this.writable() ? INFO : WARN, 'every sampled byte is 0xFF: blank chip – or no chip / chip not driving the bus (OE#/CS# wiring)');
    else if (uniq === 1 && all[0] === 0x00) this.add('Data lines', WARN, 'every sampled byte is 0x00: data bus stuck low, chip unpowered, or genuinely zero-filled');
    else {
      const stuck = []; for (let i = 0; i < 8; i++) if ((ones[i] === 0 || ones[i] === n) && uniq >= 24) stuck.push(`D${i}=${ones[i] ? 1 : 0}`);
      if (stuck.length) this.add('Data lines', WARN, `${stuck.join(', ')} never change across ${uniq} different byte values – possible stuck or open data line`);
      else this.add('Data lines', PASS, `${uniq} distinct values, every data bit toggles (D7..D0 ones: ${ones.slice().reverse().map(o => Math.round(100 * o / n) + '%').join(' ')})`);
    }
    this.check();
    /* 5 address aliasing (read only) */
    if (uniq > 4 && sz >= 512) {
      this.prog(0.5, 'address lines (read)');
      const bitsN = Math.ceil(Math.log2(sz)), probe = 16, samples = 8, suspicious = [];
      let judged = 0, tried = 0;
      const pick = i => Math.floor(((i * 0.37 + 0.11) % 1) * (sz - probe));
      for (let b = 4; b < bitsN; b++) {
        this.check();
        let same = 0, compared = 0;
        for (let i = 0; i < samples; i++) {
          let a = pick(i + b * 7); a -= a % 2;
          const a2 = a ^ (1 << b); if (a2 + probe > sz) continue;
          const x = await cl.read(a, probe), y = await cl.read(a2, probe);
          if (x.every(v => v === x[0]) && y.every(v => v === y[0]) && x[0] === y[0]) continue;   /* uniform fill tells nothing */
          compared++; if (x.every((v, j) => v === y[j])) same++;
        }
        tried++; if (compared >= 6) judged++;
        if (compared >= 6 && same === compared) suspicious.push(b);
        this.prog(0.5 + 0.2 * (b / bitsN), `address line A${b}`);
      }
      if (suspicious.length) this.add('Address lines (read)', WARN, `data at A${suspicious.join('/A')}=0 and =1 is identical everywhere sampled: open/stuck address line, a smaller chip than selected (mirror), or repetitive data. Standard mode confirms by writing.`);
      else if (judged < tried / 2) this.add('Address lines (read)', INFO, `inconclusive: most of the chip is blank or uniform – Standard mode tests the lines by writing`);
      else this.add('Address lines (read)', PASS, `A4..A${bitsN - 1} each select different data`);
    } else this.add('Address lines (read)', SKIP, 'not enough distinct data to judge (blank chip) – Standard mode tests them by writing');
    /* 6 SPI status registers */
    if (c.bus === 'spi_nor') {
      const sr1 = (await cl.spiRaw([0x05], 1))[0], sr2 = (await cl.spiRaw([0x35], 1))[0];
      const bp = (sr1 >> 2) & 7, busy = sr1 & 1;
      if (sr1 === 0xFF) this.add('Status register', FAIL, 'SR1 reads 0xFF – no valid response');
      else if (busy) this.add('Status register', WARN, `SR1 0x${hx(sr1)}: BUSY stays set`);
      else if (bp) this.add('Status register', WARN, `SR1 0x${hx(sr1)} SR2 0x${hx(sr2)}: block protection BP=${bp} – writes/erases will be ignored. Tools > Status registers > Unprotect`);
      else this.add('Status register', PASS, `SR1 0x${hx(sr1)} SR2 0x${hx(sr2)}: idle, not write-protected`);
    }
    if (c.bus === 'par_eprom') {
      const r = await cl.blank(0, c.size);
      this.add('Blank check', INFO, r ? `programmed (first non-FF 0x${hx(r.value)} at 0x${hx(r.addr, 5)})` : 'blank – ready to program');
    }
  }

  /* ---------------- standard : one sector, restored afterwards ---------------- */
  async standard() {
    const c = this.chip, io = this.c.io, { start, len } = this.areaFor();
    this.prog(0.72, 'backup test area');
    const backup = await io.read(start, len);
    this.add('Test area', INFO, `0x${hx(start, 5)}–0x${hx(start + len - 1, 5)} (${fmtSize(len)}) backed up, will be restored`);
    const kinds = this.isFlash() ? ['55', 'AA', 'walk1', 'walk0', 'addr'] : ['55', 'AA', '00', 'FF', 'walk1', 'walk0', 'addr'];
    let errs = 0, progUs = [], eraseMs = [];
    try {
      for (const [i, kd] of kinds.entries()) {
        this.check();
        this.prog(0.72 + 0.18 * i / kinds.length, `pattern ${kd}`);
        if (this.isFlash()) {
          const ms = await this.eraseArea(start, len); if (ms != null) eraseMs.push(ms);
          const r = await this.c.cl.blank(start, len);
          if (r) { this.add('Erase', FAIL, `area not blank after erase: 0x${hx(r.value)} at 0x${hx(r.addr, 5)} (write protection? worn sector?)`); errs++; break; }
        }
        const exp = this.pattern(kd, start, len);
        const w = await io.write(start, exp, { record: true });
        if (w.pages && (w.wait != null ? w.wait : w.us)) progUs.push((w.wait != null ? w.wait : w.us) / w.pages);
        if (w.wait != null) this.waitOnly = true;
        const got = await io.read(start, len);
        errs += this.compare(start, exp, got, 'pattern ' + kd);
      }
      if (errs) {
        const s0 = this.bits.s0.map((v, i) => v ? `D${i}:${v}` : '').filter(Boolean), s1 = this.bits.s1.map((v, i) => v ? `D${i}:${v}` : '').filter(Boolean);
        this.add('Pattern tests', FAIL, `${errs} byte errors. Bits that read 0 instead of 1: ${s0.join(' ') || 'none'}; read 1 instead of 0: ${s1.join(' ') || 'none'}`);
      } else this.add('Pattern tests', PASS, `${kinds.length} patterns (${kinds.join(', ')}) written and verified`);
      /* timing */
      const tt = c.t || {};
      if (progUs.length && tt.w && tt.w[1]) {
        const avg = progUs.reduce((a, b) => a + b, 0) / progUs.length, worst = Math.max(...progUs);
        const unit = this.isFlash() && c.bus === 'par_flash' ? 'µs/byte' : 'µs/page';
        const st = this.timeCheck('Program', worst, tt.w, unit) || PASS;
        this.add('Program time', st, `avg ${avg.toFixed(0)} ${unit}, worst ${worst.toFixed(0)} (datasheet typ ${tt.w[0]}, max ${tt.w[1]}; ${this.waitOnly ? 'chip busy time measured by the board' : 'includes transfer to the chip'})`);
      }
      if (eraseMs.length && tt.s && tt.s[1]) {
        const worst = Math.max(...eraseMs), st = this.timeCheck('Sector erase', worst, tt.s, 'ms') || PASS;
        this.add('Erase time', st, `sector erase ${worst} ms worst of ${eraseMs.length} (datasheet typ ${tt.s[0]} ms, max ${tt.s[1]} ms)`);
      }
      /* address-line marker test (byte writable memories) */
      if (this.byteWritable() && c.size >= 4) await this.addressMarkers();
      else if (this.isFlash()) this.add('Address lines (write)', SKIP, 'flash: covered by the read-only aliasing test and the address pattern');
    } finally {
      this.prog(0.93, 'restore test area');
      if (this.isFlash()) await this.eraseArea(start, len);
      await io.write(start, backup);
      const back = await io.read(start, len);
      const bad = back.findIndex((v, i) => v !== backup[i]);
      if (bad >= 0) this.add('Restore', FAIL, `original data could NOT be restored (first difference at 0x${hx(start + bad, 5)})`);
      else this.add('Restore', PASS, 'test area restored and verified');
    }
  }
  async addressMarkers() {
    const c = this.chip, io = this.c.io, ws = (c.bus === 'microwire' && c.org === 16) ? 2 : 1;
    const addrs = [0]; for (let b = 0; (1 << b) < c.size; b++) if ((1 << b) >= ws) addrs.push(1 << b);
    this.prog(0.9, 'address lines (write)');
    const saved = [];
    for (const a of addrs) saved.push(await io.read(a, ws));
    const mark = i => { const v = (0x3C + i * 0x47) & 0xFF; return v === 0xFF ? 0x5A : v; };
    const problems = [];
    try {
      for (const [i, a] of addrs.entries()) await io.write(a, new Uint8Array(ws).fill(mark(i)));
      for (const [i, a] of addrs.entries()) {
        const v = (await io.read(a, ws))[0];
        if (v !== mark(i)) {
          const j = addrs.findIndex((_, k) => mark(k) === v);
          const x = j >= 0 ? (a ^ addrs[j]) : 0, line = x && (x & (x - 1)) === 0 ? Math.log2(x) : -1;
          problems.push(j >= 0 ? `0x${hx(a, 5)} and 0x${hx(addrs[j], 5)} are the same cell` + (line >= 0 ? ` → address line A${line} open, stuck or shorted` : ' → two address lines shorted together')
            : `0x${hx(a, 5)} read 0x${hx(v)} instead of 0x${hx(mark(i))} (data-line fault?)`);
          if (this.bad.length < 200) this.bad.push({ addr: a, exp: mark(i), got: v, kind: 'address marker' });
        }
      }
    } finally {
      for (const [i, a] of addrs.entries()) await io.write(a, saved[i]);
    }
    const ro = this.tests.find(t => t.name === 'Address lines (read)');
    if (!problems.length && ro && ro.status === WARN) { ro.status = INFO; ro.detail += ' → not confirmed by the write test (data is repetitive, lines are fine).'; }
    if (problems.length) this.add('Address lines (write)', FAIL, problems.slice(0, 4).join('; ') + (problems.length > 4 ? ` (+${problems.length - 4} more)` : ''));
    else this.add('Address lines (write)', PASS, `unique markers at 0 and every power of two up to 0x${hx(addrs[addrs.length - 1], 5)} read back correctly (A0..A${addrs.length - 2}); originals restored`);
  }

  /* ---------------- full : whole chip ---------------- */
  async full(opt) {
    const c = this.chip, io = this.c.io, cl = this.c.cl, sz = c.size, tt = c.t || {};
    let backup = null;
    if (opt.restore !== false) {
      this.prog(0.7, 'backup whole chip');
      backup = await io.read(0, sz, f => this.prog(0.7 + 0.05 * f, 'backup whole chip'));
      this.add('Backup', INFO, `${fmtSize(sz)} read (CRC32 ${hx(crc32(backup), 8)}); will be written back at the end`);
    }
    let errs = 0;
    const step = (f, l) => this.prog(0.75 + 0.2 * f, l);
    try {
      if (this.isFlash()) {
        const ms = await cl.eraseChip();
        const st = this.timeCheck('Chip erase', ms, tt.c, 'ms') || PASS;
        this.add('Chip erase', st, `${ms} ms (datasheet typ ${tt.c ? tt.c[0] : '?'} ms, max ${tt.c ? tt.c[1] : '?'} ms)`);
        const r = await cl.blank(0, sz);
        if (r) { this.add('Blank check', FAIL, `not blank after chip erase: 0x${hx(r.value)} at 0x${hx(r.addr, 6)}`); return; }
        this.add('Blank check', PASS, 'whole chip reads 0xFF');
        const exp = this.pattern('prng', 0, sz);
        const w = await io.write(0, exp, { progress: f => step(f * 0.4, 'write address-hash pattern') });
        const got = await io.read(0, sz, f => step(0.4 + f * 0.4, 'verify'));
        errs = this.compare(0, exp, got, 'full prng');
        this.add('Full-chip pattern', errs ? FAIL : PASS, errs ? `${errs} bytes wrong` : `${fmtSize(sz)} address-hash pattern verified (detects aliasing anywhere)`);
        if (w.pages) { const per = (w.wait != null ? w.wait : w.us) / w.pages; const st2 = this.timeCheck('Program', per, tt.w, 'µs/page') || PASS; this.add('Program time (full)', st2, `${per.toFixed(0)} µs per ${c.bus === 'par_flash' ? 'byte' : 'page'} average over the chip`); }
        await cl.eraseChip();
        const r2 = await cl.blank(0, sz);
        this.add('Second erase', r2 ? FAIL : PASS, r2 ? `not blank: 0x${hx(r2.value)} at 0x${hx(r2.addr, 6)}` : 'chip erased again and blank');
      } else {
        const passes = c.bus === 'par_sram' ? ['prng', 'prngi'] : ['prng', 'prngi'];
        for (const [i, kd] of passes.entries()) {
          const exp = this.pattern(kd, 0, sz);
          await io.write(0, exp, { progress: f => step((i + f * 0.5) / (passes.length + (c.bus === 'par_sram' ? 1 : 0)), `write ${kd === 'prng' ? 'pattern' : 'inverse'}`) });
          const got = await io.read(0, sz, f => step((i + 0.5 + f * 0.5) / (passes.length + (c.bus === 'par_sram' ? 1 : 0)), 'verify'));
          errs += this.compare(0, exp, got, 'full ' + kd);
        }
        this.add('Full-chip pattern + inverse', errs ? FAIL : PASS, errs ? `${errs} byte errors – see the bit map` : `every bit written 0 and 1 across ${fmtSize(sz)} and verified`);
        if (c.bus === 'par_sram') await this.march(step);
      }
    } finally {
      if (backup) {
        this.prog(0.96, 'restore');
        if (this.isFlash()) await cl.eraseChip();
        await io.write(0, backup);
        const crc = await cl.crc32(0, sz);
        this.add('Restore', crc === crc32(backup) ? PASS : FAIL, crc === crc32(backup) ? 'original contents written back (CRC32 match)' : 'restore verification FAILED – use the backup file');
      }
    }
  }
  /* block-wise March C-: {⇕w0}{⇑r0w1}{⇑r1w0}{⇓r0w1}{⇓r1w0}{⇕r0} */
  async march(step) {
    const io = this.c.io, sz = this.chip.size, B = Math.min(this.c.cl.chunk(), sz);
    const z = new Uint8Array(B), o = new Uint8Array(B).fill(0xFF);
    let errs = 0;
    const blocks = Math.ceil(sz / B);
    const el = async (up, rv, wv, label, f0) => {
      for (let k = 0; k < blocks; k++) {
        this.check();
        const b = up ? k : blocks - 1 - k, a = b * B, n = Math.min(B, sz - a);
        if (rv != null) { const got = await this.c.cl.read(a, n); errs += this.compare(a, (rv ? o : z).subarray(0, n), got, 'march ' + label); }
        if (wv != null) await this.c.cl.write(a, (wv ? o : z).subarray(0, n));
        if (k % 8 === 0) step(0.66 + 0.34 * (f0 + k / blocks / 6), 'March C- ' + label);
      }
    };
    await el(true, null, 0, 'w0', 0); await el(true, 0, 1, 'r0w1', 1 / 6); await el(true, 1, 0, 'r1w0', 2 / 6);
    await el(false, 0, 1, 'r0w1↓', 3 / 6); await el(false, 1, 0, 'r1w0↓', 4 / 6); await el(true, 0, null, 'r0', 5 / 6);
    this.add('March C- (block-wise)', errs ? FAIL : PASS, errs ? `${errs} byte errors (stuck-at / transition / coupling faults)` : '6 march elements, ascending and descending: no faults');
  }
}
