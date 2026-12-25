/*
  Vala e zërit përreth vendit ku jemi.
  Only a short piece around the current position is decoded, so even a recording
  of several hours needs little memory.
*/
(function () {
  'use strict';
  const SEG = 20;          // seconds per piece
  const PER_SEC = 50;      // bars per second
  const RATE = 8000;

  function decoder() {
    const C = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    return new C(1, 1, RATE);
  }
  function peaks(buffer, from, seconds) {
    const n = Math.round(seconds * PER_SEC), out = new Float32Array(n);
    const step = buffer.sampleRate / PER_SEC, data = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) data.push(buffer.getChannelData(c));
    for (let i = 0; i < n; i++) {
      const a = Math.floor(from * buffer.sampleRate + i * step);
      const b = Math.min(a + Math.ceil(step), buffer.length);
      let m = 0;
      for (const d of data) for (let j = a; j < b; j++) { const v = Math.abs(d[j]); if (v > m) m = v; }
      out[i] = m;
    }
    return out;
  }

  async function wavInfo(file) {
    const d = new DataView(await file.slice(0, 65536).arrayBuffer());
    if (d.byteLength < 44 || d.getUint32(0) !== 0x52494646 || d.getUint32(8) !== 0x57415645) return null;
    let o = 12, fmt = null;
    while (o + 8 <= d.byteLength) {
      const id = d.getUint32(o), size = d.getUint32(o + 4, true);
      if (id === 0x666d7420) fmt = { at: o, size, bytesPerSec: d.getUint32(o + 16, true), align: d.getUint16(o + 20, true) };
      if (id === 0x64617461) return fmt && fmt.bytesPerSec ? { fmt, data: o + 8 } : null;
      o += 8 + size + (size & 1);
    }
    return null;
  }

  class Wave {
    // ix: the MP3 frame index, when there is one.
    constructor(file, ix, duration, onReady) {
      this.file = file; this.ix = ix; this.duration = duration; this.onReady = onReady;
      this.parts = new Map(); this.busy = false; this.want = null; this.closed = false; this.rev = 0;
      this.ready = ix ? Promise.resolve() : this.prepare();
    }
    async prepare() {
      this.wav = await wavInfo(this.file).catch(() => null);
      this.small = !this.wav && this.duration < 1200 && this.file.size < 60e6;
    }
    get(second) {
      const k = Math.floor(second / SEG), p = this.parts.get(k);
      if (p === undefined) this.request(k);
      return p ? p[Math.floor((second - k * SEG) * PER_SEC)] || 0 : null;
    }
    async request(k) {
      if (k < 0 || k * SEG >= this.duration || this.parts.has(k)) return;
      if (this.busy) { this.want = k; return; }
      this.busy = true;
      try {
        await this.ready;
        const p = await this.load(k);
        if (this.parts.size > 60) this.parts.delete(this.parts.keys().next().value);
        this.parts.set(k, p);
      } catch (e) { this.parts.set(k, null); }
      this.busy = false;
      if (this.closed) return;
      this.rev++; this.onReady();
      const w = this.want; this.want = null;
      if (w !== null) this.request(w);
    }
    async load(k) {
      const from = k * SEG;
      if (this.ix) {
        const { offsets, sizes, n, samples, rate } = this.ix, per = samples / rate;
        const first = Math.floor(from / per), a = Math.max(0, first - 10);
        const b = Math.min(n - 1, Math.ceil((from + SEG) / per) + 1);
        const raw = await this.file.slice(offsets[a], offsets[b] + sizes[b]).arrayBuffer();
        const buf = await decoder().decodeAudioData(raw);
        return peaks(buf, from - a * per, SEG);
      }
      if (this.wav) {
        const { fmt, data } = this.wav;
        const at = data + Math.floor((from * fmt.bytesPerSec) / fmt.align) * fmt.align;
        const len = Math.min(Math.floor((SEG * fmt.bytesPerSec) / fmt.align) * fmt.align, this.file.size - at);
        const fmtBytes = new Uint8Array(await this.file.slice(fmt.at, fmt.at + 8 + fmt.size).arrayBuffer());
        const head = new Uint8Array(12 + fmtBytes.length + 8), d = new DataView(head.buffer);
        d.setUint32(0, 0x52494646); d.setUint32(4, head.length - 8 + len, true); d.setUint32(8, 0x57415645);
        head.set(fmtBytes, 12);
        d.setUint32(12 + fmtBytes.length, 0x64617461); d.setUint32(16 + fmtBytes.length, len, true);
        const raw = await new Blob([head, this.file.slice(at, at + len)]).arrayBuffer();
        return peaks(await decoder().decodeAudioData(raw), 0, SEG);
      }
      if (this.small) {
        if (!this.whole) this.whole = await decoder().decodeAudioData(await this.file.arrayBuffer());
        return peaks(this.whole, from, SEG);
      }
      return null;
    }
    close() { this.closed = true; this.whole = null; this.parts.clear(); }
  }
  window.Wave = Wave;
})();
