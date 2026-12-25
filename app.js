/* Dëgjo e shkruaj: ndihmës për transkriptimin e regjistrimeve. */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const audio = $('audio');
  const SPEEDS = [0.5, 0.6, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1, 1.1, 1.25, 1.5];
  const MIN_SPEED = 0.3, MAX_SPEED = 2;

  // ---------- Small helpers ----------
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const pad = (n) => String(n).padStart(2, '0');
  // Hundredths are cut, not rounded, so the clock never runs ahead of the sound.
  function clock(t, hundredths) {
    const c = Math.floor(Math.max(0, t) * 100 + 1e-4);
    const s = Math.floor(c / 100);
    const base = Math.floor(s / 3600) + ':' + pad(Math.floor(s / 60) % 60) + ':' + pad(s % 60);
    return hundredths ? base + ',' + pad(c % 100) : base;
  }
  const comma = (n, d) => n.toFixed(d).replace('.', ',');
  const mod = (a, n) => ((a % n) + n) % n;

  // ---------- What is remembered in this browser ----------
  const store = {
    get(k, d) { try { return JSON.parse(localStorage.getItem('degjo:' + k)) || d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('degjo:' + k, JSON.stringify(v)); return true; } catch (e) { return false; } },
  };
  const prefs = Object.assign(
    { speed: 1, volume: 100, back: 1, step: 5, auto: false, autoPlay: 5, autoWait: 10, dwell: false },
    store.get('prefs', {}));
  const savePrefs = () => store.set('prefs', prefs);

  // Chrome and Edge can keep a pointer to the file, so it reopens with one click.
  const handles = {
    db: null,
    open() {
      return this.db || (this.db = new Promise((ok, no) => {
        const r = indexedDB.open('degjo', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('handles');
        r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error);
      }));
    },
    async run(mode, fn) {
      try {
        const db = await this.open();
        return await new Promise((ok, no) => {
          const q = fn(db.transaction('handles', mode).objectStore('handles'));
          q.onsuccess = () => ok(q.result); q.onerror = () => no(q.error);
        });
      } catch (e) { return null; }
    },
    get(k) { return this.run('readonly', (s) => s.get(k)); },
    set(k, h) { return this.run('readwrite', (s) => s.put(h, k)); },
    del(k) { return this.run('readwrite', (s) => s.delete(k)); },
  };

  // ---------- State ----------
  let rec = null;            // { key, name, marks }
  let wave = null;
  let duration = 0;
  let loadId = 0;
  let url = null;
  let rawFile = null;        // set while the wrapped MP3 is in use, as a way back
  let mode = 'stopped';      // stopped, playing, waiting
  let resumeBack = false;    // true when the next start should go a little back
  let loopA = null, loopB = null;
  let autoFrom = 0, autoTimer = 0, autoUntil = 0;
  let pip = null;
  let dirty = true;

  // ---------- Messages ----------
  let toastTimer = 0;
  function toast(text) {
    $('toast').textContent = text; $('toast').hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
  }
  function startMessage(text) {
    $('startMessage').textContent = text || ''; $('startMessage').hidden = !text;
  }

  // ---------- Opening a recording ----------
  const CANNOT = 'Ky regjistrim nuk hapet dot këtu. Kërkoni që t’jua japin si MP3 ose WAV, pastaj provojeni përsëri.';

  function canPlay(src, isRaw, id) {
    return new Promise((ok) => {
      const done = (r) => {
        audio.removeEventListener('loadedmetadata', good); audio.removeEventListener('error', bad); ok(r);
      };
      const good = () => done(id === loadId);
      const bad = () => done(false);
      audio.addEventListener('loadedmetadata', good); audio.addEventListener('error', bad);
      if (url) URL.revokeObjectURL(url);
      url = URL.createObjectURL(src);
      audio.src = url; audio.load();
    });
  }

  async function openFile(file, handle) {
    if (!file) return;
    const id = ++loadId;
    startMessage('');
    stop(); savePosition();
    rec = null;
    $('busyPct').textContent = ''; $('busy').hidden = false;
    let ix = null, ok = false;
    try {
      if (/\.mp3$/i.test(file.name) || /^audio\/(mpeg|mp3)$/.test(file.type)) {
        ix = await window.Mp3.index(file, (p) => {
          if (id === loadId) $('busyPct').textContent = Math.round(p * 100) + '%';
        }).catch(() => null);
        if (id !== loadId) return;
      }
      if (ix) {
        rawFile = file;
        ok = await canPlay(window.Mp3.wrap(file, ix), false, id);
      }
      if (!ok && id === loadId) { rawFile = null; ok = await canPlay(file, true, id); }
    } catch (e) { ok = false; }
    if (id !== loadId) return;
    $('busy').hidden = true;
    if (!ok) {
      show(false);
      const sound = /^(audio|video)\//.test(file.type) || /\.(mp3|wav|m4a|aac|ogg|opus|flac|wma|amr|dss|ds2|mp4|3gp|webm)$/i.test(file.name);
      startMessage(sound ? CANNOT : 'Kjo nuk duket si regjistrim zanor. Zgjidhni një regjistrim, p.sh. MP3 ose WAV.');
      return;
    }
    if (!isFinite(audio.duration)) await findDuration();
    if (id !== loadId) return;
    duration = audio.duration || 0;

    const key = file.name + '|' + file.size;
    const old = store.get('recs', {})[key] || {};
    rec = { key, name: file.name, marks: old.marks || [] };
    if (handle) handles.set(key, handle);
    if (wave) wave.close();
    wave = new window.Wave(file, ix, duration, () => { dirty = true; });

    clearLoop();
    audio.playbackRate = audio.defaultPlaybackRate = prefs.speed;
    audio.preservesPitch = true;
    applyVolume();
    $('seek').max = duration;
    $('total').textContent = clock(duration);
    $('recName').textContent = file.name;
    drawMarks();
    show(true);
    const from = old.pos > 1 && old.pos < duration - 1 ? old.pos : 0;
    seek(from);
    if (from) toast('Vazhdoni te ' + clock(from) + ', ku e keni lënë.');
    savePosition();
    mediaKeys();
  }

  // Some recordings do not say how long they are until the end has been read.
  function findDuration() {
    return new Promise((ok) => {
      const done = () => { audio.removeEventListener('durationchange', check); clearTimeout(t); ok(); };
      const check = () => { if (isFinite(audio.duration)) done(); };
      const t = setTimeout(done, 8000);
      audio.addEventListener('durationchange', check);
      audio.currentTime = 1e9;
    });
  }

  function show(working) {
    $('start').hidden = working; $('work').hidden = !working; $('deck').hidden = !working;
    $('change').hidden = !working;
    $('openPip').hidden = !working || !('documentPictureInPicture' in window);
    document.body.classList.toggle('working', working);
    if (!working) { $('recName').textContent = ''; drawRecent(); if (pip) pip.close(); }
    dirty = true;
  }

  async function choose() {
    if (window.showOpenFilePicker) {
      try {
        const [h] = await window.showOpenFilePicker({
          types: [{ description: 'Regjistrime', accept: { 'audio/*': ['.mp3', '.wav', '.m4a', '.aac', '.ogg', '.opus', '.flac', '.wma', '.amr'], 'video/*': ['.mp4', '.webm', '.mov', '.3gp'] } }],
        });
        return openFile(await h.getFile(), h);
      } catch (e) { if (e.name === 'AbortError') return; }
    }
    $('file').click();
  }

  function savePosition() {
    if (!rec) return;
    const recs = store.get('recs', {});
    recs[rec.key] = { name: rec.name, pos: audio.currentTime, dur: duration, marks: rec.marks, at: Date.now() };
    const keys = Object.keys(recs).sort((a, b) => recs[b].at - recs[a].at);
    keys.slice(20).forEach((k) => { delete recs[k]; handles.del(k); });
    store.set('recs', recs);
  }

  function drawRecent() {
    const recs = store.get('recs', {});
    const keys = Object.keys(recs).sort((a, b) => recs[b].at - recs[a].at);
    $('recent').hidden = !keys.length;
    $('recentList').replaceChildren(...keys.map((k) => {
      const li = document.createElement('li'), r = recs[k];
      const info = document.createElement('div');
      const name = document.createElement('strong'); name.textContent = r.name;
      const where = document.createElement('span');
      where.textContent = 'Keni mbetur te ' + clock(r.pos) + ' nga ' + clock(r.dur);
      info.append(name, where);
      const go = button('Vazhdo', 'primary', () => reopen(k, r));
      const del = button('Hiqe nga lista', 'plain', () => {
        const all = store.get('recs', {}); delete all[k]; store.set('recs', all); handles.del(k); drawRecent();
        toast('U hoq nga lista. Regjistrimi mbetet në kompjuterin tuaj.');
      });
      li.append(info, go, del);
      return li;
    }));
  }
  function button(text, cls, fn) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = cls; b.textContent = text; b.addEventListener('click', fn);
    return b;
  }

  async function reopen(key, r) {
    const h = await handles.get(key);
    if (h) {
      try {
        const o = { mode: 'read' };
        if (await h.queryPermission(o) === 'granted' || await h.requestPermission(o) === 'granted') {
          return openFile(await h.getFile(), h);
        }
      } catch (e) { /* the file was moved or renamed */ }
    }
    startMessage('Zgjidheni përsëri regjistrimin “' + r.name + '”. Do të hapet te ' + clock(r.pos) + ', ku e keni lënë.');
    $('file').click();
  }

  // ---------- Playing, stopping, jumping ----------
  function play() {
    if (!rec) return;
    clearTimeout(autoTimer);
    if (duration && audio.currentTime >= duration - 0.05) seek(0);
    else if (resumeBack && prefs.back) audio.currentTime = Math.max(0, loopA !== null && loopB !== null ? Math.max(loopA, audio.currentTime - prefs.back) : audio.currentTime - prefs.back);
    resumeBack = false;
    autoFrom = audio.currentTime;
    setMode('playing');
    if (ctx) ctx.resume();
    audio.play().catch((e) => { if (e.name !== 'AbortError') { setMode('stopped'); toast('Regjistrimi nuk u lëshua. Provojeni përsëri.'); } });
  }
  function stop() {
    clearTimeout(autoTimer);
    if (mode !== 'stopped') resumeBack = true;
    setMode('stopped');
    audio.pause();
    savePosition();
  }
  const toggle = () => (mode === 'stopped' ? play() : stop());

  function seek(t) {
    if (!duration) return;
    audio.currentTime = clamp(t, 0, duration);
    resumeBack = false;
    autoFrom = audio.currentTime;
    dirty = true;
  }
  const skip = (d) => seek(Math.round((audio.currentTime + d) * 1000) / 1000);

  function setMode(m) {
    mode = m; dirty = true;
    const on = m !== 'stopped';
    const text = on ? 'Ndalo' : 'Lësho';
    $('play').classList.toggle('on', on); $('playText').textContent = text;
    if (pip) { pip.playKey.classList.toggle('on', on); pip.playText.textContent = text; }
    if ('mediaSession' in navigator) navigator.mediaSession.playbackState = on ? 'playing' : 'paused';
  }

  // Runs a few times a second while the recording plays, also behind Word.
  function watch() {
    const t = audio.currentTime;
    if (mode !== 'playing') return;
    if (loopA !== null && loopB !== null && t >= loopB) { audio.currentTime = loopA; autoFrom = loopA; return; }
    if (prefs.auto && (t - autoFrom) / audio.playbackRate >= prefs.autoPlay) {
      setMode('waiting'); audio.pause(); resumeBack = true;
      autoUntil = Date.now() + prefs.autoWait * 1000;
      autoTimer = setTimeout(play, prefs.autoWait * 1000);
      savePosition();
    }
  }
  audio.addEventListener('timeupdate', watch);
  audio.addEventListener('ended', () => { if (loopA !== null && loopB !== null) { seek(loopA); play(); } else stop(); resumeBack = false; });
  // The browser or Windows can stop the sound by itself, e.g. when headphones are unplugged.
  audio.addEventListener('pause', () => { if (mode === 'playing' && audio.paused && !audio.ended) { resumeBack = true; setMode('stopped'); savePosition(); } });
  audio.addEventListener('error', async () => {
    if (!rec) return;
    const t = audio.currentTime, raw = rawFile, id = loadId;
    rawFile = null; stop();
    if (raw && await canPlay(raw, true, id)) { audio.playbackRate = prefs.speed; seek(t); return; }
    if (id !== loadId) return;
    rec = null; show(false);
    startMessage('Regjistrimi u ndërpre. Ndoshta është zhvendosur ose fshirë. Hapeni përsëri.');
  });
  setInterval(() => { if (mode === 'playing') savePosition(); }, 3000);
  window.addEventListener('pagehide', savePosition);

  // ---------- Speed ----------
  function setSpeed(v) {
    prefs.speed = clamp(Math.round(v * 100) / 100, MIN_SPEED, MAX_SPEED);
    audio.playbackRate = audio.defaultPlaybackRate = prefs.speed;
    savePrefs(); drawSpeed();
  }
  function drawSpeed() {
    const s = comma(prefs.speed, 2);
    $('speedNow').textContent = s;
    if (pip) pip.speed.textContent = s;
    for (const b of $('speeds').children) b.setAttribute('aria-pressed', Number(b.dataset.v) === prefs.speed);
    mediaPosition();
  }
  SPEEDS.forEach((v) => {
    const b = button(String(v).replace('.', ','), '', () => setSpeed(v));
    b.dataset.v = v;
    if (v === 1) { b.textContent = '1'; b.title = 'Shpejtësia normale'; }
    $('speeds').append(b);
  });
  const nextSpeed = (dir) => setSpeed(dir > 0
    ? SPEEDS.find((v) => v > prefs.speed + 0.001) || prefs.speed
    : [...SPEEDS].reverse().find((v) => v < prefs.speed - 0.001) || prefs.speed);

  // ---------- Volume, louder than the recording when needed ----------
  let ctx = null, gain = null;
  function applyVolume() {
    const v = prefs.volume / 100;
    if (v > 1 && !ctx) {
      try {
        ctx = new (window.AudioContext || window.webkitAudioContext)();
        gain = ctx.createGain();
        const limit = ctx.createDynamicsCompressor();
        limit.threshold.value = -6; limit.ratio.value = 12; limit.attack.value = 0.003;
        ctx.createMediaElementSource(audio).connect(gain).connect(limit).connect(ctx.destination);
        if (mode === 'playing') ctx.resume();
      } catch (e) { ctx = null; }
    }
    if (ctx) { audio.volume = 1; gain.gain.value = v; } else audio.volume = Math.min(1, v);
    $('volume').value = prefs.volume; $('volumeNow').textContent = prefs.volume + '%';
  }
  $('volume').addEventListener('input', () => { prefs.volume = Number($('volume').value); applyVolume(); savePrefs(); });

  // ---------- Go to an exact time ----------
  // Accepts "23", "23,5", "23.505", and a whole time such as "10:23,5" in any box.
  function parseTime(h, m, s) {
    const whole = [h, m, s].find((x) => x.includes(':'));
    const parts = whole ? whole.split(':') : [h || '0', m || '0', s || '0'];
    if (parts.length > 3) return null;
    const nums = parts.map((p) => p.trim().replace(',', '.'));
    if (nums.some((p) => !/^(\d+\.?\d*|\.\d+)$/.test(p))) return null;
    return nums.reduce((t, p) => t * 60 + Number(p), 0);
  }
  $('goto').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = [$('gH'), $('gM'), $('gS')].map((i) => i.value.trim());
    const t = v.some(Boolean) ? parseTime(...v) : null;
    const note = $('gotoNote');
    note.classList.add('warn');
    if (t === null) { note.textContent = 'Shkruani kohën me numra, p.sh. 10 te minutat dhe 23,5 te sekondat.'; return; }
    if (t > duration) { note.textContent = 'Regjistrimi mbaron te ' + clock(duration) + '. Shkruani një kohë më të vogël.'; return; }
    note.classList.remove('warn');
    seek(t);
    note.textContent = 'Jeni te ' + clock(t, true) + '.';
  });
  ['gH', 'gM', 'gS'].forEach((i) => $(i).addEventListener('focus', (e) => e.target.select()));

  // ---------- Marked places ----------
  function mark() {
    if (!rec) return;
    const t = Math.floor(audio.currentTime * 100) / 100;
    if (rec.marks.some((m) => Math.abs(m.t - t) < 0.05)) { toast('Ky vend është shënuar tashmë.'); return; }
    rec.marks.push({ t, note: '' });
    rec.marks.sort((a, b) => a.t - b.t);
    drawMarks(); savePosition();
    toast('U shënua ' + clock(t, true) + '.');
  }
  function drawMarks() {
    $('noMarks').hidden = rec.marks.length > 0;
    $('marks').replaceChildren(...rec.marks.map((m) => {
      const li = document.createElement('li');
      const go = button(clock(m.t, true), 'small time', () => seek(m.t));
      go.title = 'Shko këtu';
      const note = document.createElement('input');
      note.value = m.note; note.placeholder = 'Shënim'; note.setAttribute('aria-label', 'Shënim për ' + clock(m.t));
      note.addEventListener('input', () => { m.note = note.value; savePosition(); });
      const del = button('Hiqe', 'plain', () => { rec.marks = rec.marks.filter((x) => x !== m); drawMarks(); savePosition(); });
      li.append(go, note, del);
      return li;
    }));
    dirty = true;
  }
  $('mark').addEventListener('click', mark);
  $('copyTime').addEventListener('click', async () => {
    const t = clock(audio.currentTime);
    try { await navigator.clipboard.writeText(t); toast('U kopjua ' + t + '. Ngjiteni në Word me Ctrl dhe V.'); }
    catch (e) { toast('Koha nuk u kopjua. Jeni te ' + t + '.'); }
  });

  // ---------- Repeating a part ----------
  function clearLoop() {
    loopA = loopB = null;
    $('loopEnd').disabled = true; $('loopOff').hidden = true;
    $('loopNote').textContent = 'Shkoni te fillimi i pjesës dhe shtypni “Fillon këtu”.';
    dirty = true;
  }
  $('loopStart').addEventListener('click', () => {
    loopA = audio.currentTime; loopB = null; dirty = true;
    $('loopEnd').disabled = false; $('loopOff').hidden = false;
    $('loopNote').textContent = 'Fillon te ' + clock(loopA, true) + '. Tani shkoni te fundi dhe shtypni “Mbaron këtu”.';
  });
  $('loopEnd').addEventListener('click', () => {
    const t = audio.currentTime;
    if (t < loopA + 0.3) { $('loopNote').textContent = 'Fundi duhet të jetë pas fillimit, që është te ' + clock(loopA, true) + '.'; return; }
    loopB = t; dirty = true;
    $('loopEnd').disabled = true;
    $('loopNote').textContent = 'Përsëritet nga ' + clock(loopA, true) + ' deri te ' + clock(loopB, true) + '.';
    seek(loopA);
  });
  $('loopOff').addEventListener('click', clearLoop);

  // ---------- Choices ----------
  function bindSelect(id, key) {
    $(id).value = String(prefs[key]);
    $(id).addEventListener('change', () => { prefs[key] = Number($(id).value); savePrefs(); });
  }
  bindSelect('setBack', 'back'); bindSelect('setStep', 'step');
  bindSelect('setAutoPlay', 'autoPlay'); bindSelect('setAutoWait', 'autoWait');
  $('setAuto').checked = prefs.auto; $('autoBox').hidden = !prefs.auto;
  $('setAuto').addEventListener('change', () => {
    prefs.auto = $('setAuto').checked; $('autoBox').hidden = !prefs.auto; savePrefs();
    autoFrom = audio.currentTime;
    if (!prefs.auto && mode === 'waiting') stop();
  });

  // ---------- Buttons ----------
  // Clicking a command must not steal the keyboard, so Space keeps meaning play or stop.
  document.addEventListener('mousedown', (e) => {
    const b = e.target.closest('button');
    if (b && !b.closest('dialog')) {
      e.preventDefault();
      if (document.activeElement && document.activeElement !== document.body) document.activeElement.blur();
    }
  });
  document.querySelectorAll('[data-skip]').forEach((b) => b.addEventListener('click', () => skip(Number(b.dataset.skip))));
  $('play').addEventListener('click', toggle);
  $('slower').addEventListener('click', () => setSpeed(prefs.speed - 0.01));
  $('faster').addEventListener('click', () => setSpeed(prefs.speed + 0.01));
  $('seek').addEventListener('input', () => seek(Number($('seek').value)));
  $('choose').addEventListener('click', choose);
  $('change').addEventListener('click', () => { stop(); rec = null; loadId++; show(false); });
  $('file').addEventListener('change', () => { openFile($('file').files[0]); $('file').value = ''; });

  // ---------- Drag and drop, anywhere on the page ----------
  let dragDepth = 0;
  const hasFile = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  document.addEventListener('dragenter', (e) => { if (hasFile(e)) { e.preventDefault(); dragDepth++; $('dropCover').hidden = false; } });
  document.addEventListener('dragover', (e) => { if (hasFile(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; } });
  document.addEventListener('dragleave', (e) => { if (hasFile(e) && --dragDepth <= 0) { dragDepth = 0; $('dropCover').hidden = true; } });
  document.addEventListener('drop', async (e) => {
    if (!hasFile(e)) return;
    e.preventDefault(); dragDepth = 0; $('dropCover').hidden = true;
    const file = e.dataTransfer.files[0], item = e.dataTransfer.items && e.dataTransfer.items[0];
    let handle = null;
    if (item && item.getAsFileSystemHandle) {
      try { const h = await item.getAsFileSystemHandle(); if (h && h.kind === 'file') handle = h; } catch (x) { /* not offered */ }
    }
    openFile(file, handle);
  });

  // ---------- Keys while this page (or the small window) is the active one ----------
  function onKey(e) {
    if (!rec || $('guide').open || e.ctrlKey || e.metaKey || e.altKey) return;
    const t = e.target, tag = t.tagName;
    if (tag === 'SELECT' || (tag === 'INPUT' && t.type !== 'range' && t.type !== 'checkbox')) return;
    const k = e.key;
    if (k === ' ') { if (tag === 'BUTTON' || t.type === 'checkbox') return; if (!e.repeat) toggle(); }
    else if (k === 'ArrowLeft' && t.id !== 'volume') skip(-prefs.step);
    else if (k === 'ArrowRight' && t.id !== 'volume') skip(prefs.step);
    else if (k === '-') nextSpeed(-1);
    else if (k === '+' || k === '=') nextSpeed(1);
    else if (k === 's' || k === 'S') { if (!e.repeat) mark(); }
    else return;
    e.preventDefault();
  }
  document.addEventListener('keydown', onKey);
  // After a choice, Space goes back to meaning play or stop.
  $('work').addEventListener('change', (e) => { if (e.target.matches('select, input[type=checkbox], input[type=range]')) e.target.blur(); });

  // ---------- Music keys: these also work while Word is the active window ----------
  function mediaKeys() {
    if (!('mediaSession' in navigator)) return;
    const ms = navigator.mediaSession;
    // Windows shows this title on screen, so the name of the recording is left out.
    try { ms.metadata = new MediaMetadata({ title: 'Dëgjo e shkruaj' }); } catch (e) { /* optional */ }
    const on = (a, fn) => { try { ms.setActionHandler(a, fn); } catch (e) { /* not offered here */ } };
    on('play', () => { if (mode === 'stopped') play(); else if (mode === 'waiting') stop(); });
    on('pause', stop);
    on('stop', stop);
    on('previoustrack', () => skip(-prefs.step));
    on('nexttrack', () => skip(prefs.step));
    on('seekbackward', () => skip(-prefs.step));
    on('seekforward', () => skip(prefs.step));
    on('seekto', (d) => seek(d.seekTime));
  }
  function mediaPosition() {
    if (!duration || !('mediaSession' in navigator) || !navigator.mediaSession.setPositionState) return;
    try { navigator.mediaSession.setPositionState({ duration, playbackRate: prefs.speed, position: clamp(audio.currentTime, 0, duration) }); } catch (e) { /* optional */ }
  }
  audio.addEventListener('seeked', mediaPosition);

  // ---------- The small window that stays on top of Word ----------
  async function openPip() {
    if (pip) { pip.close(); return; }
    let w;
    try { w = await window.documentPictureInPicture.requestWindow({ width: 440, height: 270 }); }
    catch (e) { toast('Dritarja e vogël nuk u hap. Provojeni përsëri.'); return; }
    const d = w.document;
    d.documentElement.lang = 'sq'; d.title = 'Dëgjo e shkruaj'; d.body.className = 'pip';
    document.head.querySelectorAll('link[rel=stylesheet], style').forEach((el) => {
      const c = d.importNode(el, true);
      if (el.href) c.href = el.href;
      d.head.append(c);
    });

    const time = d.createElement('output'); time.className = 'now';
    const keys = d.createElement('div'); keys.className = 'keys';
    const make = (n) => {
      const b = d.createElement('button'); b.type = 'button';
      b.innerHTML = (n < 0 ? '−' : '+') + Math.abs(n) + '<small>s</small>';
      b.setAttribute('aria-label', Math.abs(n) + ' sekonda ' + (n < 0 ? 'mbrapa' : 'përpara'));
      b.act = () => skip(n);
      return b;
    };
    const playKey = d.importNode($('play'), true); playKey.removeAttribute('id'); playKey.act = toggle;
    const playText = playKey.querySelector('span'); playText.removeAttribute('id');
    keys.append(make(-5), make(-2), playKey, make(2), make(5));

    const foot = d.createElement('div'); foot.className = 'pip-foot';
    const less = d.createElement('button'); less.type = 'button'; less.textContent = '−'; less.setAttribute('aria-label', 'Më ngadalë'); less.act = () => nextSpeed(-1);
    const more = d.createElement('button'); more.type = 'button'; more.textContent = '+'; more.setAttribute('aria-label', 'Më shpejt'); more.act = () => nextSpeed(1);
    const speed = d.createElement('output');
    const speedBox = d.createElement('div'); speedBox.className = 'pip-speed'; speedBox.append('Shpejtësia', less, speed, more);
    const dwellBox = d.createElement('label'); dwellBox.className = 'check';
    const dwell = d.createElement('input'); dwell.type = 'checkbox'; dwell.checked = prefs.dwell;
    dwellBox.append(dwell, ' Pa klikim');
    dwellBox.title = 'Mbajeni miun pak çaste mbi një buton dhe ai shtypet vetë';
    foot.append(speedBox, dwellBox);
    const bar = d.createElement('canvas'); bar.className = 'strip';
    bar.title = 'Klikoni ose tërhiqni për të shkuar mbrapa a përpara';
    d.body.append(time, bar, keys, foot);

    pip = { w, time, strip: makeStrip(bar, w, 32), seen: '', playKey, playText, speed, close: () => w.close() };
    dwell.addEventListener('change', () => { dwell.blur(); prefs.dwell = dwell.checked; savePrefs(); d.body.classList.toggle('dwell', prefs.dwell); });
    d.body.classList.toggle('dwell', prefs.dwell);

    // Resting the mouse on a button presses it. No click, so Word keeps the keyboard.
    d.querySelectorAll('button').forEach((b) => {
      let timer = 0, fired = 0;
      const cancel = () => { w.clearTimeout(timer); b.classList.remove('filling'); };
      b.addEventListener('pointerenter', () => {
        if (!prefs.dwell) return;
        b.classList.add('filling');
        timer = w.setTimeout(() => { b.classList.remove('filling'); fired = Date.now(); b.act(); }, 600);
      });
      b.addEventListener('pointerleave', cancel);
      b.addEventListener('click', () => { cancel(); if (Date.now() - fired > 500) b.act(); });
      b.addEventListener('mousedown', (e) => e.preventDefault());
    });
    // The mouse wheel works over a window that is not the active one.
    let turned = 0;
    w.addEventListener('wheel', (e) => {
      e.preventDefault();
      turned += e.deltaMode ? e.deltaY * 33 : e.deltaY;
      const n = Math.trunc(turned / 100);
      if (n) { turned -= n * 100; skip(clamp(n, -3, 3)); }
    }, { passive: false });
    d.addEventListener('keydown', onKey);
    w.addEventListener('pagehide', () => { pip = null; $('openPip').textContent = 'Dritare e vogël mbi Word'; });
    $('openPip').textContent = 'Mbylle dritaren e vogël';
    setMode(mode); drawSpeed(); pipFrame();
  }
  $('openPip').addEventListener('click', openPip);

  // ---------- Guide ----------
  $('openGuide').addEventListener('click', () => { $('guide').showModal(); $('guide').scrollTop = 0; });
  $('closeGuide').addEventListener('click', () => $('guide').close());
  $('guide').addEventListener('click', (e) => {
    if (e.target === $('guide')) { $('guide').close(); return; }
    const a = e.target.closest('a[href^="#"]');
    if (a) { e.preventDefault(); $(a.getAttribute('href').slice(1)).scrollIntoView({ block: 'start' }); }
  });

  // ---------- The strip of sound around the current place ----------
  // Used on the page and in the small window. pps: how many pixels one second takes.
  function makeStrip(canvas, win, pps) {
    const g = canvas.getContext('2d');
    let W = 0, H = 0, grab = null;
    const shape = () => [canvas.clientWidth, canvas.clientHeight, win.devicePixelRatio || 1];
    let last = '';

    // Follows the size it has on screen, checked at every drawing.
    function fit() {
      const now = shape();
      if (now.join() === last) return;
      last = now.join(); W = now[0]; H = now[1];
      canvas.width = Math.round(W * now[2]); canvas.height = Math.round(H * now[2]);
      g.setTransform(now[2], 0, 0, now[2], 0, 0);
    }
    function draw(t) {
      if (!rec) return;
      fit();
      if (!W || !H) return;
      const from = t - W / 2 / pps, to = t + W / 2 / pps;
      g.clearRect(0, 0, W, H);
      if (loopA !== null) {
        const a = (loopA - from) * pps, b = ((loopB === null ? t : loopB) - from) * pps;
        g.fillStyle = 'rgba(255,196,46,.22)'; g.fillRect(a, 0, Math.max(2, b - a), H);
      }
      g.fillStyle = '#9fc3d6';
      const step = 4 / pps;
      for (let i = Math.floor(from / step); i * step <= to; i++) {
        const s = i * step;
        if (s < 0 || s > duration) continue;
        let v = 0;
        for (let x = s; x < s + step - 0.001; x += 0.02) v = Math.max(v, wave.get(x) || 0);
        const h = Math.max(2, Math.pow(Math.min(1, v), 0.6) * (H - 22));
        g.fillRect((s - from) * pps, (H - 14 - h) / 2 + 1, 2.4, h);
      }
      g.fillStyle = '#c9dbe4'; g.font = '12px Atkinson, sans-serif'; g.textAlign = 'center';
      const every = pps >= 60 ? 2 : 4;
      for (let s = Math.max(0, Math.ceil(from)); s <= Math.min(to, duration); s++) {
        const x = (s - from) * pps;
        g.fillRect(x, H - 14, 1, 3);
        if (mod(s, every) === 0) g.fillText(clock(s), x, H - 1);
      }
      for (const m of rec.marks) {
        if (m.t < from || m.t > to) continue;
        g.fillStyle = '#ffc42e'; const x = (m.t - from) * pps;
        g.beginPath(); g.moveTo(x - 6, 0); g.lineTo(x + 6, 0); g.lineTo(x, 9); g.fill();
      }
      g.fillStyle = '#ff5a45'; g.fillRect(W / 2 - 1, 0, 2, H - 12);
    }

    // A click goes to that place. Dragging pulls the sound along, like a tape.
    canvas.addEventListener('pointerdown', (e) => {
      grab = { x: e.clientX, t: audio.currentTime, moved: false };
      canvas.setPointerCapture(e.pointerId);
    });
    canvas.addEventListener('pointermove', (e) => {
      if (!grab) return;
      const dx = e.clientX - grab.x;
      if (Math.abs(dx) > 4) grab.moved = true;
      if (grab.moved) seek(grab.t - dx / pps);
    });
    canvas.addEventListener('pointerup', (e) => {
      if (grab && !grab.moved) seek(audio.currentTime + (e.clientX - canvas.getBoundingClientRect().left - W / 2) / pps);
      grab = null;
    });
    canvas.addEventListener('pointercancel', () => { grab = null; });
    return { draw, shape };
  }
  const strip = makeStrip($('strip'), window, 80);
  window.addEventListener('resize', () => { dirty = true; });

  // ---------- Drawing ----------
  function draw() {
    if (!rec) return;
    if (mode === 'stopped' && !dirty) return;
    dirty = false;
    const t = audio.currentTime;
    $('now').textContent = clock(t, true);
    $('seek').value = t; $('seek').style.setProperty('--p', (duration ? (t / duration) * 100 : 0) + '%');
    $('seek').setAttribute('aria-valuetext', clock(t));
    if (mode === 'waiting') $('playText').textContent = waitText();
    strip.draw(t);
  }
  const waitText = () => 'Vazhdon pas ' + Math.max(0, Math.ceil((autoUntil - Date.now()) / 1000)) + ' s';
  (function frame() { draw(); requestAnimationFrame(frame); })();

  // The page may not be repainted while Word covers it, so the small window is also
  // drawn by its own frames, and by a timer in case the browser gives it none.
  function drawPip() {
    if (!pip || !rec) return;
    const t = audio.currentTime;
    const seen = [t, mode, loopA, loopB, rec.marks.length, wave.rev, ...pip.strip.shape()].join();
    if (mode !== 'waiting' && seen === pip.seen) return;
    pip.seen = seen;
    pip.time.textContent = mode === 'waiting' ? waitText() : clock(t, true);
    pip.strip.draw(t);
  }
  function pipFrame() { if (pip) { drawPip(); pip.w.requestAnimationFrame(pipFrame); } }
  setInterval(drawPip, 100);

  // ---------- Start ----------
  drawSpeed(); applyVolumeLabel(); show(false);
  function applyVolumeLabel() { $('volume').value = prefs.volume; $('volumeNow').textContent = prefs.volume + '%'; }
})();
