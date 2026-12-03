/* ===== vdev.js : in-browser virtual programmer for demos and UI testing =====
   Speaks the exact firmware protocol (frames, CRC, BUSY keepalives) and keeps a
   memory image per bus type. "Fault" modes let you see what the Health Check
   reports for a broken chip or bad wiring. */
'use strict';

function mulberry32(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }

class VirtualDevice {
  constructor() {
    this.out = null; this.rx = new Uint8Array(0); this.busy = Promise.resolve();
    this.mem = {}; this.cfg = null; this.fault = 'none';
    this.sr = [0x00, 0x02, 0x60]; this.wel = false; this.sdpOn = false;
    this.rand = mulberry32(42);
  }
  /* ---- framing ---- */
  input(d) {
    const n = new Uint8Array(this.rx.length + d.length); n.set(this.rx); n.set(d, this.rx.length); this.rx = n;
    for (; ;) {
      const i = this.rx.indexOf(0xA5);
      if (i < 0) { this.rx = new Uint8Array(0); return; }
      if (i) this.rx = this.rx.subarray(i);
      if (this.rx.length < 7) return;
      const len = this.rx[3] | (this.rx[4] << 8);
      if (this.rx.length < 7 + len) return;
      const fr = this.rx.slice(0, 7 + len); this.rx = this.rx.slice(7 + len);
      const ok = crc16ccitt(fr.subarray(1, 5 + len)) === (fr[5 + len] | (fr[6 + len] << 8));
      const cmd = fr[1], seq = fr[2], pl = fr.slice(5, 5 + len);
      this.busy = this.busy.then(() => ok ? this.exec(cmd, seq, pl) : this.send(ST.CRC, seq));
    }
  }
  send(st, seq, pl = new Uint8Array(0)) {
    const f = new Uint8Array(7 + pl.length);
    f[0] = 0x5A; f[1] = st; f[2] = seq; f[3] = pl.length & 0xFF; f[4] = pl.length >> 8; f.set(pl, 5);
    const c = crc16ccitt(f.subarray(1, 5 + pl.length)); f[5 + pl.length] = c & 0xFF; f[6 + pl.length] = c >> 8;
    setTimeout(() => this.out && this.out(f), 0);
  }
  async wait(ms, seq) {        /* long operation: emit BUSY frames like the firmware */
    const end = performance.now() + ms;
    while (performance.now() < end) { await sleep(Math.min(250, end - performance.now())); if (performance.now() < end) this.send(ST.BUSY, seq); }
  }
  u32(x) { const p = new Uint8Array(4); new DataView(p.buffer).setUint32(0, x >>> 0, true); return p; }
  err(st, seq, addr, exp, got) {
    const p = new Uint8Array(exp == null ? 4 : 6); new DataView(p.buffer).setUint32(0, addr >>> 0, true);
    if (exp != null) { p[4] = exp; p[5] = got; }
    this.send(st, seq, p);
  }
  /* ---- memory model ---- */
  image() {
    const b = this.cfg.bus, size = this.cfg.size;
    let m = this.mem[b];
    if (!m || m.length < size) {
      const n = new Uint8Array(size);
      if (m) n.set(m); else this.seed(n, b);
      if (m) n.fill(b === 5 ? 0 : 0xFF, m.length);
      this.mem[b] = m = n;
    }
    return m;
  }
  seed(m, bus) {
    const r = mulberry32(bus * 7919), put = (a, s) => { for (let i = 0; i < s.length && a + i < m.length; i++) m[a + i] = s.charCodeAt(i); };
    const code = (a, n) => { for (let i = 0; i < n && a + i < m.length; i++) m[a + i] = r() < 0.18 ? 0 : (r() * 256) | 0; };
    if (bus === 5) { for (let i = 0; i < m.length; i++) m[i] = (r() * 256) | 0; return; }       /* SRAM power-up noise */
    m.fill(0xFF);
    if (bus === 1) {                     /* SPI flash: bootloader + firmware + config */
      put(0, 'MPRG'); m[4] = 2; m[5] = 4; put(16, 'MemProg-Boot v2.4 (c) 2026'); code(64, 0x3000);
      put(0x4000, 'APP!'); code(0x4010, Math.min(0x30000, m.length - 0x4010));
      put(Math.min(0x3F000, m.length - 256), 'wifi_ssid=Workshop\nwifi_channel=6\nserial=MP-2026-0042\n');
    } else if (bus === 3 || bus === 2) { /* serial EEPROM: board identity */
      put(0, 'SN:MP-2026-0042'); m.set([0x02, 0x00, 0x5E, 0x10, 0x42, 0x17], 32); m[48] = 0x5A; m[49] = 0x03;
      put(64, 'Calibrated 2026-11-30'); for (let i = 0; i < 32; i++) m[128 + i] = (r() * 256) | 0;
    } else if (bus === 4) {              /* 93C46 style NIC EEPROM */
      m.set([0x00, 0x1B, 0x21, 0x3A, 0xC5, 0x10, 0x8C, 0x10, 0x0B, 0x02], 0);
    } else if (bus === 6) {              /* 28C256: Ben Eater style 6502 program, NOP filled */
      m.fill(0xEA);
      m.set([0xA9, 0xFF, 0x8D, 0x02, 0x60, 0xA9, 0x55, 0x8D, 0x00, 0x60, 0xA9, 0xAA, 0x8D, 0x00, 0x60, 0x4C, 0x05, 0x80], 0);
      if (m.length >= 0x8000) { m[0x7FFC] = 0x00; m[0x7FFD] = 0x80; }
    } else if (bus === 7) {              /* parallel flash: retro BIOS */
      code(0, Math.min(0x8000, m.length)); put(0x100, 'COPYRIGHT (C) 1994 MEMPROG BIOS V1.07');
      if (m.length > 0x10) { m[m.length - 16] = 0xEA; m[m.length - 15] = 0x5B; m[m.length - 14] = 0xE0; m[m.length - 13] = 0x00; m[m.length - 12] = 0xF0; }
    } else if (bus === 8) {              /* EPROM: game ROM */
      code(0, Math.min(0x6000, m.length)); put(0x40, 'PRESS START  1 PLAYER  2 PLAYERS'); put(0x80, 'HI-SCORE 0012500');
    }
  }
  map(a) { return (this.fault === 'alias' && this.cfg.size > 1024) ? (a & ~(1 << 9)) : a; }
  rd(a) {
    if (this.fault === 'dead') return 0xFF;
    let v = this.image()[this.map(a)];
    if (this.fault === 'stuck') v |= 0x08;
    if (this.fault === 'flaky' && this.rand() < 1 / 3000) v ^= 1 << ((this.rand() * 8) | 0);
    return v;
  }
  /* ---- commands ---- */
  async exec(cmd, seq, p) {
    const dv = new DataView(p.buffer, p.byteOffset, p.byteLength);
    const c = this.cfg, xfer = n => sleep(Math.min(250, 1 + n / 300));    /* ~300 KB/s link */
    switch (cmd) {
      case CMD.INFO: {
        const name = new TextEncoder().encode('Built-in simulator (no hardware)');
        const pl = new Uint8Array(15 + name.length), v = new DataView(pl.buffer);
        pl.set([77, 80, 82, 71, 1, 1, 0, 0x7E]); v.setUint16(8, 4096, true); v.setUint16(10, 0xFF, true); pl[12] = 20; v.setUint16(13, 3300, true); pl.set(name, 15);
        return this.send(ST.OK, seq, pl);
      }
      case CMD.CONFIG:
        this.cfg = { bus: p[0], flags: dv.getUint16(1, true), size: dv.getUint32(3, true), page: dv.getUint16(7, true), sector: dv.getUint32(9, true), org: p[16] };
        this.image(); return this.send(ST.OK, seq);
      case CMD.IDLE: return this.send(ST.OK, seq);
      case CMD.I2C_SCAN: await sleep(40); return this.send(ST.OK, seq, new Uint8Array(this.fault === 'dead' ? [] : [0x50]));
      case CMD.VPP_TEST: await this.wait(dv.getUint16(2, true), seq); return this.send(ST.OK, seq);
      case CMD.BUS_PROBE: { const a = dv.getUint32(0, true), ctl = p[5]; const v = (ctl & 1) ? p[4] : ((ctl & 6) === 6 && c ? this.rd(a % c.size) : 0xFF); return this.send(ST.OK, seq, new Uint8Array([v])); }
    }
    if (!c) return this.send(ST.NOCFG, seq);
    const m = this.image(), F = c.flags;
    switch (cmd) {
      case CMD.READ: {
        const a = dv.getUint32(0, true), n = dv.getUint16(4, true);
        if (a + n > c.size) return this.send(ST.RANGE, seq);
        if (c.bus === 4 && c.org === 16 && (a | n) & 1) return this.send(ST.PARAM, seq);
        if (this.fault === 'dead' && c.bus === 3) return this.err(ST.NACK, seq, a);
        const out = new Uint8Array(n); for (let i = 0; i < n; i++) out[i] = this.rd(a + i);
        await xfer(n); return this.send(ST.OK, seq, out);
      }
      case CMD.WRITE: {
        const a = dv.getUint32(0, true), d = p.subarray(4), n = d.length;
        if (a + n > c.size) return this.send(ST.RANGE, seq);
        if (F & 0x800) return this.send(ST.READONLY, seq);
        if (this.fault === 'dead') return c.bus === 3 ? this.err(ST.NACK, seq, a) : (c.bus === 1 || c.bus === 5 ? this.send(ST.OK, seq, this.u32(50)) : this.err(ST.TIMEOUT, seq, a));
        if (c.bus === 6 && this.sdpOn && !(F & 0x20)) return this.err(ST.TIMEOUT, seq, a);
        let us = 0;
        for (let i = 0; i < n; i++) {
          const ad = this.map(a + i), old = m[ad], v = d[i];
          if (c.bus === 1 || c.bus === 7 || c.bus === 8) {
            if ((old & v) !== v && c.bus !== 1) { await xfer(i); return this.err(c.bus === 8 ? ST.VERIFY : ST.TIMEOUT, seq, a + i, v, old & v); }
            m[ad] = old & v;
          } else m[ad] = v;
        }
        const pages = Math.ceil(n / Math.max(1, c.page));
        us = { 1: pages * 700, 2: (F & 1) ? n : pages * 3500, 3: (F & 1) ? n * 10 : pages * 3500, 4: n / 2 * 3000, 5: n * 2, 6: pages * 3000, 7: n * 15, 8: n * 130 }[c.bus] || n;
        await xfer(n); await sleep(Math.min(300, us / 1000 / 4));
        const r8 = new Uint8Array(8); r8.set(this.u32(us + n * 4)); r8.set(this.u32(us), 4);
        return this.send(ST.OK, seq, r8);
      }
      case CMD.ERASE_CHIP: {
        if (c.bus === 8) return this.send(ST.UNSUP, seq);
        const ms = { 1: 1600, 2: 400, 3: 600, 4: 15, 5: 30, 6: 900, 7: 80 }[c.bus] || 100;
        await this.wait(ms, seq); m.fill(0xFF);
        return this.send(ST.OK, seq, this.u32(ms));
      }
      case CMD.ERASE_SECT: {
        if (c.bus === 8) return this.send(ST.UNSUP, seq);
        let a = dv.getUint32(0, true), n = dv.getUint32(4, true) || c.sector || 4096;
        if (c.bus === 7) n = c.sector || 4096;
        a -= a % n; m.fill(0xFF, a, Math.min(c.size, a + n));
        const ms = c.bus === 1 ? 45 : 20; await sleep(ms);
        return this.send(ST.OK, seq, this.u32(ms));
      }
      case CMD.READ_ID:
        if (c.bus === 1 || c.bus === 2) return this.send(ST.OK, seq, new Uint8Array(this.fault === 'dead' ? [0xFF, 0xFF, 0xFF] : (c.bus === 1 ? [0xEF, 0x40, Math.round(Math.log2(c.size))] : [0xFF, 0xFF, 0xFF])));
        if (c.bus === 7) return this.send(ST.OK, seq, new Uint8Array(this.fault === 'dead' ? [0xFF, 0xFF] : [0xBF, c.size <= 131072 ? 0xB5 : c.size <= 262144 ? 0xB6 : 0xB7]));
        return this.send(ST.UNSUP, seq);
      case CMD.SPI_RAW: {
        const txn = dv.getUint16(0, true), rxn = dv.getUint16(2, true), tx = p.subarray(4, 4 + txn), rx = new Uint8Array(rxn).fill(0xFF);
        if (this.fault !== 'dead') this.spiCmd(tx, rx);
        return this.send(ST.OK, seq, rx);
      }
      case CMD.SDP: this.sdpOn = !!p[0]; await sleep(10); return this.send(ST.OK, seq);
      case CMD.CRC32: case CMD.BLANK: {
        const a = dv.getUint32(0, true), n = dv.getUint32(4, true);
        if (a + n > c.size) return this.send(ST.RANGE, seq);
        const tmp = new Uint8Array(n); for (let i = 0; i < n; i++) tmp[i] = this.rd(a + i);
        await sleep(Math.min(400, n / 2000));
        if (cmd === CMD.CRC32) return this.send(ST.OK, seq, this.u32(crc32(tmp)));
        const i = tmp.findIndex(v => v !== 0xFF), r = new Uint8Array(5); r.set(this.u32(i < 0 ? 0xFFFFFFFF : a + i)); r[4] = i < 0 ? 0xFF : tmp[i];
        return this.send(ST.OK, seq, r);
      }
    }
    return this.send(ST.CMD, seq);
  }
  spiCmd(tx, rx) {
    const op = tx[0];
    if (op === 0x9F) rx.set([0xEF, 0x40, this.cfg ? Math.round(Math.log2(this.cfg.size)) : 0x17].slice(0, rx.length));
    else if (op === 0x05) rx[0] = this.sr[0] | (this.wel ? 2 : 0);
    else if (op === 0x35) rx[0] = this.sr[1];
    else if (op === 0x15) rx[0] = this.sr[2];
    else if (op === 0x06) this.wel = true;
    else if (op === 0x04) this.wel = false;
    else if (op === 0x01 && this.wel) { this.sr[0] = tx[1] & 0xFC; if (tx.length > 2) this.sr[1] = tx[2]; this.wel = false; }
    else if (op === 0x31 && this.wel) { this.sr[1] = tx[1]; this.wel = false; }
    else if (op === 0x11 && this.wel) { this.sr[2] = tx[1]; this.wel = false; }
    else if (op === 0x4B) rx.set([0xD2, 0x66, 0x38, 0x48, 0x13, 0x57, 0x22, 0x2B].slice(0, rx.length));
    else if (op === 0x5A) {
      const a = (tx[1] << 16) | (tx[2] << 8) | tx[3], t = new Uint8Array(0x80).fill(0xFF);
      t.set([0x53, 0x46, 0x44, 0x50, 0x06, 0x01, 0x00, 0xFF, 0x00, 0x06, 0x01, 0x10, 0x30, 0x00, 0x00, 0xFF], 0);
      const bf = new DataView(t.buffer, 0x30);
      bf.setUint32(0, 0xFFF120E5, true); bf.setUint32(4, (this.cfg ? this.cfg.size * 8 : 0x4000000) - 1, true);
      bf.setUint32(28, 0x520F200C, true); bf.setUint32(32, 0x0000D810, true);
      for (let i = 0; i < rx.length; i++) rx[i] = t[(a + i) & 0x7F];
    }
  }
}
