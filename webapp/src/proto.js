/* ===== proto.js : MemProg wire protocol client (see docs/PROTOCOL.md) ===== */
'use strict';
const CMD = { INFO: 1, CONFIG: 2, READ: 3, WRITE: 4, ERASE_CHIP: 5, ERASE_SECT: 6, READ_ID: 7, SPI_RAW: 8, SDP: 9,
  CRC32: 0x0A, BLANK: 0x0B, I2C_SCAN: 0x0C, BUS_PROBE: 0x0D, VPP_TEST: 0x0E, IDLE: 0x0F };
const ST = { OK: 0, BUSY: 1, CRC: 0x10, CMD: 0x11, PARAM: 0x12, NOCFG: 0x13, TIMEOUT: 0x14, VERIFY: 0x15, NACK: 0x16,
  UNSUP: 0x17, LENGTH: 0x18, RANGE: 0x19, READONLY: 0x1A };
const ST_TEXT = {
  0x10: 'CRC error on the link', 0x11: 'unknown command (old firmware?)', 0x12: 'bad parameter',
  0x13: 'no chip configured', 0x14: 'timeout – chip never reported ready', 0x15: 'verify failed',
  0x16: 'no ACK from I2C device', 0x17: 'not supported by this chip / firmware build', 0x18: 'bad length',
  0x19: 'address out of range', 0x1A: 'chip is read-only'
};
const CAP = { SPI: 1, I2C: 2, MW: 4, PAR: 8, VPP: 16, VCC_HI: 32, CRC32: 64, PROBE: 128 };
const BOARD = { 1: 'Arduino Uno/Nano + 74HC595', 2: 'STM32F411 Black Pill', 3: 'Custom / generic Arduino', 0x7E: 'Built-in simulator', 0x7F: 'Host simulator' };
const BUS_CAP = { spi_nor: CAP.SPI, spi_eeprom: CAP.SPI, i2c: CAP.I2C, microwire: CAP.MW, par_sram: CAP.PAR, par_eeprom: CAP.PAR, par_flash: CAP.PAR, par_eprom: CAP.PAR };

class MPError extends Error {
  constructor(status, payload, msg) {
    let t = msg || ST_TEXT[status] || ('status 0x' + hx(status));
    const dv = payload && payload.length ? new DataView(payload.buffer, payload.byteOffset, payload.byteLength) : null;
    let addr = null;
    if (dv && (status === ST.TIMEOUT || status === ST.NACK || status === ST.VERIFY) && payload.length >= 4) {
      addr = dv.getUint32(0, true); t += ' at 0x' + hx(addr, 4);
      if (status === ST.VERIFY && payload.length >= 6) t += ` (wanted 0x${hx(payload[4])}, read 0x${hx(payload[5])})`;
    }
    super(t);
    this.status = status; this.payload = payload; this.addr = addr;
  }
}

function crc16(bytes) { return crc16ccitt(bytes); }

/* 44-byte CONFIG descriptor built from a chip-database entry */
function descriptor(c, db) {
  const b = new Uint8Array(44), v = new DataView(b.buffer);
  let flags = 0;
  for (const f of c.flags || []) flags |= db.flagBits[f] || 0;
  const t = c.t || {};
  const tw = Math.max(1000, Math.round(((t.w || [0, 10000])[1] || 10000) * 2));
  const ts = (t.s && t.s[1]) ? Math.max(100, Math.round(t.s[1] * 2)) : 2000;
  const tc = (t.c && t.c[1]) ? Math.max(1000, Math.round(t.c[1] * 2)) : 60000;
  v.setUint8(0, db.busCodes[c.bus]);
  v.setUint16(1, flags, true);
  v.setUint32(3, c.size, true);
  v.setUint16(7, Math.max(1, c.page || 1), true);
  v.setUint32(9, c.sector || 0, true);
  v.setUint8(13, c.ab || 0);
  v.setUint8(14, c.i2c || 0x50);
  v.setUint8(15, c.shift || 0);
  v.setUint8(16, c.org || 8);
  v.setUint32(17, c.cmd1 || 0x5555, true);
  v.setUint32(21, c.cmd2 || 0x2AAA, true);
  v.setUint32(25, tw, true);
  v.setUint32(29, ts, true);
  v.setUint32(33, tc, true);
  v.setUint16(37, c.khz || 1000, true);
  v.setUint16(39, c.pulse || 100, true);
  v.setUint8(41, c.maxp || 25);
  v.setUint16(42, c.acc || 250, true);
  return b;
}

class MPClient {
  constructor(transport, log) {
    this.t = transport; this.log = log || (() => { });
    this.seq = 0; this.rx = new Uint8Array(0); this.waiter = null; this.queue = Promise.resolve();
    this.info = null; this.chip = null; this.onBusy = null;
    transport.onData = d => this._feed(d);
  }
  _feed(d) {
    const n = new Uint8Array(this.rx.length + d.length); n.set(this.rx); n.set(d, this.rx.length); this.rx = n;
    for (; ;) {
      let i = this.rx.indexOf(0x5A);
      if (i < 0) { this.rx = new Uint8Array(0); return; }
      if (i) this.rx = this.rx.subarray(i);
      if (this.rx.length < 7) return;
      const len = this.rx[3] | (this.rx[4] << 8);
      if (len > 70000) { this.rx = this.rx.subarray(1); continue; }
      if (this.rx.length < 7 + len) return;
      const fr = this.rx.slice(0, 7 + len);
      const crc = fr[5 + len] | (fr[6 + len] << 8);
      if (crc16(fr.subarray(1, 5 + len)) !== crc) { this.rx = this.rx.subarray(1); continue; }
      this.rx = this.rx.slice(7 + len);
      this._frame(fr[1], fr[2], fr.slice(5, 5 + len));
    }
  }
  _frame(st, seq, pl) {
    const w = this.waiter;
    if (!w || seq !== w.seq) return;
    if (st === ST.BUSY) { w.kick(); if (this.onBusy) this.onBusy(); return; }
    this.waiter = null; w.done(st, pl);
  }
  /* serialised request/response; BUSY frames restart the timeout */
  request(cmd, payload = new Uint8Array(0), timeout = 3000) {
    const run = () => new Promise((resolve, reject) => {
      this.seq = (this.seq + 1) & 0xFF;
      const seq = this.seq, n = payload.length;
      const fr = new Uint8Array(7 + n);
      fr[0] = 0xA5; fr[1] = cmd; fr[2] = seq; fr[3] = n & 0xFF; fr[4] = n >> 8; fr.set(payload, 5);
      const c = crc16(fr.subarray(1, 5 + n)); fr[5 + n] = c & 0xFF; fr[6 + n] = c >> 8;
      let timer;
      const kick = () => { clearTimeout(timer); timer = setTimeout(() => { this.waiter = null; reject(new MPError(-1, null, `no reply to command 0x${hx(cmd)} – wrong port or baud rate, board reset, or firmware not running`)); }, timeout); };
      this.waiter = { seq, kick, done: (st, pl) => { clearTimeout(timer); st === ST.OK ? resolve(pl) : reject(new MPError(st, pl)); } };
      kick();
      Promise.resolve(this.t.write(fr)).catch(e => { clearTimeout(timer); this.waiter = null; reject(e); });
    });
    const p = this.queue.then(run, run);
    this.queue = p.catch(() => { });
    return p;
  }
  async connect(tries = 10) {
    let pl, err;
    for (let i = 0; i < tries; i++) {
      try { pl = await this.request(CMD.INFO, undefined, 400); break; } catch (e) { err = e; await sleep(150); }
    }
    if (!pl) throw err;
    if (String.fromCharCode(...pl.slice(0, 4)) !== 'MPRG') throw new MPError(-1, null, 'device answered but is not MemProg');
    const dv = new DataView(pl.buffer, pl.byteOffset);
    this.info = {
      proto: pl[4], fw: pl[5] + '.' + pl[6], board: pl[7], boardName: BOARD[pl[7]] || 'board ' + pl[7],
      maxData: dv.getUint16(8, true), caps: dv.getUint16(10, true), addrLines: pl[12], logicMv: dv.getUint16(13, true),
      name: new TextDecoder().decode(pl.slice(15))
    };
    return this.info;
  }
  supports(chip) { return !this.info || !!(this.info.caps & BUS_CAP[chip.bus]); }
  async config(chip, db) { this.chip = chip; await this.request(CMD.CONFIG, descriptor(chip, db)); }
  chunk() {
    let n = Math.min(this.info ? this.info.maxData : 256, 4096);
    if (this.chip && this.chip.bus === 'microwire') n -= n % 2;
    return n;
  }
  async read(addr, len) {
    const p = new Uint8Array(6), v = new DataView(p.buffer);
    v.setUint32(0, addr, true); v.setUint16(4, len, true);
    return this.request(CMD.READ, p, 8000);
  }
  async write(addr, data) {
    const p = new Uint8Array(4 + data.length); new DataView(p.buffer).setUint32(0, addr, true); p.set(data, 4);
    const r = await this.request(CMD.WRITE, p, 15000), dv = new DataView(r.buffer, r.byteOffset, r.byteLength);
    return { us: r.length >= 4 ? dv.getUint32(0, true) : null, wait: r.length >= 8 ? dv.getUint32(4, true) : null };   /* device µs */
  }
  async eraseChip() {
    const r = await this.request(CMD.ERASE_CHIP, undefined, 15000);
    return r.length >= 4 ? new DataView(r.buffer, r.byteOffset).getUint32(0, true) : null;   /* device ms */
  }
  async eraseSector(addr, size) {
    const p = new Uint8Array(8), v = new DataView(p.buffer); v.setUint32(0, addr, true); v.setUint32(4, size, true);
    const r = await this.request(CMD.ERASE_SECT, p, 15000);
    return r.length >= 4 ? new DataView(r.buffer, r.byteOffset).getUint32(0, true) : null;
  }
  readId() { return this.request(CMD.READ_ID); }
  spiRaw(tx, rxn) {
    const p = new Uint8Array(4 + tx.length), v = new DataView(p.buffer);
    v.setUint16(0, tx.length, true); v.setUint16(2, rxn, true); p.set(tx, 4);
    return this.request(CMD.SPI_RAW, p);
  }
  sdp(enable) { return this.request(CMD.SDP, new Uint8Array([enable ? 1 : 0]), 5000); }
  async crc32(addr, len) {
    const p = new Uint8Array(8), v = new DataView(p.buffer); v.setUint32(0, addr, true); v.setUint32(4, len, true);
    const r = await this.request(CMD.CRC32, p, 10000);
    return new DataView(r.buffer, r.byteOffset).getUint32(0, true);
  }
  async blank(addr, len) {
    const p = new Uint8Array(8), v = new DataView(p.buffer); v.setUint32(0, addr, true); v.setUint32(4, len, true);
    const r = await this.request(CMD.BLANK, p, 10000);
    const first = new DataView(r.buffer, r.byteOffset).getUint32(0, true);
    return first === 0xFFFFFFFF ? null : { addr: first, value: r[4] };
  }
  async i2cScan() { return Array.from(await this.request(CMD.I2C_SCAN, undefined, 5000)); }
  async probe(addr, data, ctl) {
    const p = new Uint8Array(6), v = new DataView(p.buffer); v.setUint32(0, addr, true); p[4] = data; p[5] = ctl;
    return (await this.request(CMD.BUS_PROBE, p))[0];
  }
  vppTest(vpp, vcchi, ms) {
    const p = new Uint8Array(4); p[0] = vpp ? 1 : 0; p[1] = vcchi ? 1 : 0; new DataView(p.buffer).setUint16(2, ms, true);
    return this.request(CMD.VPP_TEST, p, ms + 3000);
  }
  idle() { return this.request(CMD.IDLE); }
}
