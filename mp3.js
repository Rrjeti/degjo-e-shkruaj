/*
  Kërcimi i saktë në skedarët MP3.

  Browsers guess where to jump in an MP3, and in long or variable-bitrate files
  the guess can be off by several seconds. This reads the file once on this
  computer, notes where every MP3 frame starts, and wraps the untouched audio in
  an MP4 "table of contents". The browser then jumps to the exact frame.
  Nothing is re-encoded and nothing leaves the computer.
*/
(function () {
  'use strict';

  const RATES = { 3: [44100, 48000, 32000], 2: [22050, 24000, 16000], 0: [11025, 12000, 8000] };
  const KBPS1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
  const KBPS2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
  const CHUNK = 4 * 1024 * 1024;

  // Reads a frame header. Returns null when the 4 bytes are not a Layer III frame.
  function header(b, i) {
    if (b[i] !== 0xff || (b[i + 1] & 0xe0) !== 0xe0) return null;
    const version = (b[i + 1] >> 3) & 3;
    const layer = (b[i + 1] >> 1) & 3;
    if (version === 1 || layer !== 1) return null;
    const br = b[i + 2] >> 4;
    const sr = (b[i + 2] >> 2) & 3;
    if (br === 0 || br === 15 || sr === 3) return null;
    const rate = RATES[version][sr];
    const kbps = (version === 3 ? KBPS1 : KBPS2)[br];
    const pad = (b[i + 2] >> 1) & 1;
    return {
      version, rate,
      mono: (b[i + 3] >> 6) === 3,
      samples: version === 3 ? 1152 : 576,
      size: Math.floor(((version === 3 ? 144 : 72) * kbps * 1000) / rate) + pad,
    };
  }

  // Walks through the whole file and returns the position and size of every frame.
  async function index(file, onProgress) {
    let start = 0;
    const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
    if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) {
      start = 10 + ((head[6] & 127) << 21 | (head[7] & 127) << 14 | (head[8] & 127) << 7 | (head[9] & 127));
      if (head[5] & 0x10) start += 10;
    }
    let cap = 1 << 16, n = 0, offsets = new Uint32Array(cap), sizes = new Uint16Array(cap);
    let first = null, pos = start, base = 0, buf = new Uint8Array(0), inSync = false, skipped = 0;

    while (pos + 4 <= file.size) {
      // Keep at least two whole frames in view.
      if (pos + 4096 > base + buf.length && base + buf.length < file.size || pos < base) {
        base = pos;
        buf = new Uint8Array(await file.slice(base, Math.min(file.size, base + CHUNK)).arrayBuffer());
        if (onProgress) onProgress(pos / file.size);
      }
      const i = pos - base;
      const h = header(buf, i);
      let ok = h && (!first || (h.rate === first.rate && h.version === first.version));
      if (ok && !inSync) {
        // After a gap, trust a header only if another one follows it.
        const next = i + h.size;
        if (next + 4 <= buf.length) {
          const h2 = header(buf, next);
          ok = !!h2 && h2.rate === h.rate && h2.version === h.version;
        } else ok = pos + h.size === file.size;
      }
      if (!ok) { inSync = false; pos++; if (n) skipped++; continue; }
      if (pos + h.size > file.size) break;
      inSync = true;
      if (!first) {
        first = h;
        // The first frame is often an information frame (Xing, Info, VBRI) with no sound.
        const side = h.version === 3 ? (h.mono ? 17 : 32) : (h.mono ? 9 : 17);
        const tag = (o) => String.fromCharCode(buf[o], buf[o + 1], buf[o + 2], buf[o + 3]);
        const t = tag(i + 4 + side);
        if (t === 'Xing' || t === 'Info' || tag(i + 36) === 'VBRI') { pos += h.size; continue; }
      }
      if (n === cap) {
        cap *= 2;
        const o2 = new Uint32Array(cap), s2 = new Uint16Array(cap);
        o2.set(offsets); s2.set(sizes); offsets = o2; sizes = s2;
      }
      offsets[n] = pos; sizes[n] = h.size; n++;
      pos += h.size;
    }
    if (!first || n < 10) return null;
    return {
      n, offsets: offsets.subarray(0, n), sizes: sizes.subarray(0, n), skipped,
      rate: first.rate, samples: first.samples, version: first.version,
      channels: first.mono ? 1 : 2, duration: (n * first.samples) / first.rate,
    };
  }

  // --- Writing the MP4 table of contents ---
  function box(type, ...parts) {
    let len = 8;
    for (const p of parts) len += p.length;
    const out = new Uint8Array(len);
    new DataView(out.buffer).setUint32(0, len);
    for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
    let o = 8;
    for (const p of parts) { out.set(p, o); o += p.length; }
    return out;
  }
  function u32(...v) {
    const out = new Uint8Array(v.length * 4), d = new DataView(out.buffer);
    v.forEach((x, i) => d.setUint32(i * 4, x));
    return out;
  }
  function u16(...v) {
    const out = new Uint8Array(v.length * 2), d = new DataView(out.buffer);
    v.forEach((x, i) => d.setUint16(i * 2, x));
    return out;
  }
  const bytes = (...v) => new Uint8Array(v);
  const text = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
  const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);

  function wrap(file, ix) {
    // Neighbouring frames are grouped 32 at a time. A gap in the file ends a group.
    const starts = [], counts = [];
    for (let i = 0; i < ix.n; i++) {
      const joined = i && ix.offsets[i] === ix.offsets[i - 1] + ix.sizes[i - 1];
      if (!joined || counts[counts.length - 1] === 32) { starts.push(ix.offsets[i]); counts.push(1); }
      else counts[counts.length - 1]++;
    }
    const runs = [];
    counts.forEach((c, i) => { if (!i || c !== counts[i - 1]) runs.push(i + 1, c, 1); });

    const total = ix.n * ix.samples;
    const oti = ix.version === 3 ? 0x6b : 0x69;
    const esds = box('esds', u32(0), bytes(
      3, 21, 0, 1, 0,
      4, 13, oti, 0x15, 0, 0, 0, ...u32(320000), ...u32(0),
      6, 1, 2));
    const mp4a = box('mp4a', new Uint8Array(6), u16(1), u32(0, 0), u16(ix.channels, 16), u32(0),
      u16(ix.rate, 0), esds);
    const stsz = new Uint8Array(12 + ix.n * 4), sd = new DataView(stsz.buffer);
    sd.setUint32(8, ix.n);
    for (let i = 0; i < ix.n; i++) sd.setUint32(12 + i * 4, ix.sizes[i]);
    const stco = new Uint8Array(8 + starts.length * 4), cd = new DataView(stco.buffer);
    cd.setUint32(4, starts.length);

    const build = () => box('moov',
      box('mvhd', u32(0, 0, 0, ix.rate, total, 0x10000), u16(0x100), new Uint8Array(10), MATRIX, new Uint8Array(24), u32(2)),
      box('trak',
        box('tkhd', u32(7, 0, 0, 1, 0, total, 0, 0), u16(0, 0, 0x100, 0), MATRIX, u32(0, 0)),
        box('mdia',
          box('mdhd', u32(0, 0, 0, ix.rate, total), u16(0x55c4, 0)),
          box('hdlr', u32(0, 0), text('soun'), new Uint8Array(12), bytes(0)),
          box('minf',
            box('smhd', u32(0, 0)),
            box('dinf', box('dref', u32(0, 1), box('url ', u32(1)))),
            box('stbl',
              box('stsd', u32(0, 1), mp4a),
              box('stts', u32(0, 1, ix.n, ix.samples)),
              box('stsc', u32(0, runs.length / 3, ...runs)),
              box('stsz', stsz),
              box('stco', stco))))));

    const ftyp = box('ftyp', text('isom'), u32(0x200), text('isomiso2mp41'));
    const shift = ftyp.length + build().length + 8;
    starts.forEach((s, i) => cd.setUint32(8 + i * 4, s + shift));
    return new Blob([ftyp, build(), u32(file.size + 8), text('mdat'), file], { type: 'audio/mp4' });
  }

  window.Mp3 = { index, wrap };
})();
