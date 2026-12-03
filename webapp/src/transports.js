/* ===== transports.js : Web Serial, Python bridge (WebSocket), simulator ==== */
'use strict';

class SerialTransport {
  static available() { return 'serial' in navigator; }
  constructor() { this.onData = null; this.port = null; this.reader = null; this.writer = null; this.closed = false; }
  async open(baud) {
    this.port = await navigator.serial.requestPort({});
    await this.port.open({ baudRate: baud, bufferSize: 65536 });
    try { await this.port.setSignals({ dataTerminalReady: true, requestToSend: true }); } catch { }
    this.writer = this.port.writable.getWriter();
    this._pump();
    const i = this.port.getInfo ? this.port.getInfo() : {};
    this.label = i.usbVendorId ? `USB ${hx(i.usbVendorId, 4)}:${hx(i.usbProductId, 4)}` : 'serial port';
  }
  async _pump() {
    while (this.port && this.port.readable && !this.closed) {
      this.reader = this.port.readable.getReader();
      try {
        for (; ;) { const { value, done } = await this.reader.read(); if (done) break; if (value && this.onData) this.onData(value); }
      } catch (e) { if (!this.closed && this.onLost) this.onLost(e); }
      finally { try { this.reader.releaseLock(); } catch { } }
      if (this.closed) break;
    }
  }
  write(b) { return this.writer.write(b); }
  async close() {
    this.closed = true;
    try { await this.reader.cancel(); } catch { }
    try { this.writer.releaseLock(); } catch { }
    try { await this.port.close(); } catch { }
  }
}

/* Python bridge: bridge/memprog_bridge.py relays a WebSocket <-> serial port */
class BridgeTransport {
  constructor(url) { this.url = url; this.onData = null; this.ws = null; this.pending = null; }
  _connect() {
    return new Promise((res, rej) => {
      const ws = new WebSocket(this.url);
      ws.binaryType = 'arraybuffer';
      ws.onopen = () => { this.ws = ws; res(); };
      ws.onerror = () => rej(new Error('cannot reach the bridge at ' + this.url + ' – is memprog_bridge.py running?'));
      ws.onclose = () => { if (this.ws && this.onLost) this.onLost(new Error('bridge closed')); this.ws = null; };
      ws.onmessage = ev => {
        if (typeof ev.data === 'string') {
          const m = JSON.parse(ev.data);
          if (this.pending && (m.ev === this.pending.want || m.ev === 'error')) { const p = this.pending; this.pending = null; m.ev === 'error' ? p.rej(new Error(m.msg)) : p.res(m); }
        } else if (this.onData) this.onData(new Uint8Array(ev.data));
      };
    });
  }
  _ask(obj, want) {
    return new Promise((res, rej) => { this.pending = { res, rej, want }; this.ws.send(JSON.stringify(obj)); setTimeout(() => { if (this.pending) { this.pending = null; rej(new Error('bridge did not answer')); } }, 5000); });
  }
  async listPorts() { if (!this.ws) await this._connect(); return (await this._ask({ op: 'list' }, 'ports')).ports; }
  async open(port, baud) {
    if (!this.ws) await this._connect();
    await this._ask({ op: 'open', port, baud }, 'opened');
    this.label = 'bridge: ' + port;
  }
  write(b) { this.ws.send(b); }
  async close() { const w = this.ws; this.ws = null; try { w.send(JSON.stringify({ op: 'close' })); w.close(); } catch { } }
}

/* In-browser device: VirtualDevice speaks the real frame protocol */
class SimTransport {
  constructor(dev) { this.dev = dev; this.onData = null; this.label = 'simulator'; dev.out = b => { if (this.onData) this.onData(b); }; }
  async open() { }
  write(b) { this.dev.input(b); }
  async close() { }
}
