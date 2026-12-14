'use strict';
/* Pulse Studio – real-time audio rooms. Everything audio runs in the browser (Web Audio API);
   the server only relays room events (WebSocket) and holds shared takes in memory. */

const $ = (id) => document.getElementById(id);
const S = { ws: null, me: null, room: '', name: '', peers: [], retry: 0, closing: false };
const R = { ctx: null, stream: null, analyser: null, recorder: null, chunks: [], startedAt: 0, raf: 0, timerId: 0, levelId: 0, recog: null, transcript: '', mode: 'idle' };
const playing = { src: null, ctx: null, id: null };

/* ---------- helpers ---------- */
function toast(msg, ms = 2600) {
  const t = $('toast'); t.textContent = msg; t.classList.remove('hidden');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), ms);
}
const fmt = (s) => { const m = Math.floor(s / 60), r = s - m * 60; return String(m).padStart(2, '0') + ':' + r.toFixed(1).padStart(4, '0'); };
const initials = (n) => (n || '?').trim().slice(0, 1).toUpperCase();
function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
  }
  kids.flat().forEach((c) => c != null && e.append(c));
  return e;
}
const cleanRoom = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
const randomRoom = () => Array.from({ length: 5 }, () => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 32)]).join('');
const pickMime = () => ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'].find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';

/* ---------- IndexedDB (takes stay on this device) ---------- */
const DB = {
  db: null,
  open() {
    return new Promise((res, rej) => {
      if (this.db) return res(this.db);
      const rq = indexedDB.open('pulse-studio', 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore('takes', { keyPath: 'id' });
      rq.onsuccess = () => { this.db = rq.result; res(this.db); };
      rq.onerror = () => rej(rq.error);
    });
  },
  async tx(mode, fn) {
    const db = await this.open();
    return new Promise((res, rej) => { const t = db.transaction('takes', mode); const out = fn(t.objectStore('takes')); t.oncomplete = () => res(out.result); t.onerror = () => rej(t.error); });
  },
  put(v) { return this.tx('readwrite', (s) => s.put(v)); },
  del(id) { return this.tx('readwrite', (s) => s.delete(id)); },
  all() { return this.tx('readonly', (s) => s.getAll()); },
};

/* ---------- audio effects (shared by live playback and WAV export) ---------- */
function impulse(ctx, seconds = 2.2, decay = 2.6) {
  const len = Math.floor(ctx.sampleRate * seconds), buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) { const d = buf.getChannelData(c); for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, decay); }
  return buf;
}
function driveCurve(k) {
  const n = 2048, c = new Float32Array(n);
  for (let i = 0; i < n; i++) { const x = (i * 2) / n - 1; c[i] = k === 0 ? x : ((3 + k) * x * 20 * (Math.PI / 180)) / (Math.PI + k * Math.abs(x)); }
  return c;
}
function buildChain(ctx, src, fx) {
  const shaper = ctx.createWaveShaper(); shaper.curve = driveCurve(fx.drive); shaper.oversample = '4x';
  const tone = ctx.createBiquadFilter(); tone.type = 'lowpass'; tone.frequency.value = fx.tone;
  const dry = ctx.createGain(); dry.gain.value = 1 - fx.reverb * 0.45;
  const wet = ctx.createGain(); wet.gain.value = fx.reverb;
  const conv = ctx.createConvolver(); conv.buffer = impulse(ctx);
  const master = ctx.createGain(); master.gain.value = fx.volume;
  src.connect(shaper); shaper.connect(tone); tone.connect(dry); tone.connect(conv); conv.connect(wet);
  dry.connect(master); wet.connect(master);
  return master;
}
function encodeWav(buffer) {
  const ch = buffer.numberOfChannels, rate = buffer.sampleRate, len = buffer.length * ch * 2;
  const out = new DataView(new ArrayBuffer(44 + len));
  const str = (o, s) => { for (let i = 0; i < s.length; i++) out.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); out.setUint32(4, 36 + len, true); str(8, 'WAVE'); str(12, 'fmt '); out.setUint32(16, 16, true);
  out.setUint16(20, 1, true); out.setUint16(22, ch, true); out.setUint32(24, rate, true); out.setUint32(28, rate * ch * 2, true);
  out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true); str(36, 'data'); out.setUint32(40, len, true);
  const chans = Array.from({ length: ch }, (_, i) => buffer.getChannelData(i)); let o = 44;
  for (let i = 0; i < buffer.length; i++) for (let c = 0; c < ch; c++) { const s = Math.max(-1, Math.min(1, chans[c][i])); out.setInt16(o, s < 0 ? s * 0x8000 : s * 0x7fff, true); o += 2; }
  return new Blob([out], { type: 'audio/wav' });
}
const download = (blob, name) => { const a = el('a', { href: URL.createObjectURL(blob), download: name }); document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 3000); };
function audioCtx() { if (!R.ctx || R.ctx.state === 'closed') R.ctx = new (window.AudioContext || window.webkitAudioContext)(); if (R.ctx.state === 'suspended') R.ctx.resume(); return R.ctx; }

/* ---------- visualizer ---------- */
const canvas = $('viz'), g = canvas.getContext('2d');
function idle(W, H) {
  const t = performance.now() / 1000; g.lineWidth = 2; g.strokeStyle = '#5ee6a855'; g.beginPath();
  for (let x = 0; x <= W; x += 6) { const y = H / 2 + Math.sin(x / 70 + t * 1.6) * 10 * Math.sin(t * 0.7) + Math.sin(x / 23 - t * 2.4) * 5; x ? g.lineTo(x, y) : g.moveTo(x, y); }
  g.stroke();
}
function draw() {
  R.raf = requestAnimationFrame(draw);
  const W = canvas.width, H = canvas.height; g.clearRect(0, 0, W, H);
  const an = R.analyser; if (!an) { idle(W, H); return; }
  const bins = new Uint8Array(an.frequencyBinCount), wave = new Uint8Array(an.fftSize);
  an.getByteFrequencyData(bins); an.getByteTimeDomainData(wave);
  const bars = 64, bw = W / bars;
  for (let i = 0; i < bars; i++) {
    const v = bins[Math.floor((i / bars) * bins.length * 0.6)] / 255, h = v * H * 0.9;
    const grad = g.createLinearGradient(0, H, 0, H - h); grad.addColorStop(0, '#5ee6a833'); grad.addColorStop(1, '#5cc8ffcc');
    g.fillStyle = grad; g.fillRect(i * bw + 2, H - h, bw - 4, h);
  }
  g.lineWidth = 2.5; g.strokeStyle = '#5ee6a8'; g.shadowColor = '#5ee6a8'; g.shadowBlur = 10; g.beginPath();
  let peak = 0;
  for (let i = 0; i < wave.length; i++) { const v = (wave[i] - 128) / 128; peak = Math.max(peak, Math.abs(v)); const x = (i / (wave.length - 1)) * W, y = H / 2 + v * H * 0.42; i ? g.lineTo(x, y) : g.moveTo(x, y); }
  g.stroke(); g.shadowBlur = 0;
  R.level = peak; $('meterFill').style.width = Math.min(100, peak * 110) + '%';
}

/* ---------- recording ---------- */
async function startRecording() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('This browser cannot record audio. Try Chrome, Edge or Safari.');
  try { R.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); }
  catch (e) { return toast(e.name === 'NotAllowedError' ? 'Microphone permission was blocked.' : 'No microphone found.'); }
  const ctx = audioCtx(), src = ctx.createMediaStreamSource(R.stream);
  R.analyser = ctx.createAnalyser(); R.analyser.fftSize = 1024; R.analyser.smoothingTimeConstant = 0.8; src.connect(R.analyser);
  const mime = pickMime(); R.mime = mime; R.chunks = []; R.transcript = '';
  R.recorder = new MediaRecorder(R.stream, mime ? { mimeType: mime } : undefined);
  R.recorder.ondataavailable = (e) => e.data.size && R.chunks.push(e.data);
  R.recorder.onstop = finishRecording;
  R.recorder.start(250); R.startedAt = performance.now(); R.mode = 'rec';
  $('recBtn').classList.add('live'); $('recLabel').textContent = 'Stop'; $('vizHint').classList.add('gone');
  R.timerId = setInterval(() => { $('timer').textContent = fmt((performance.now() - R.startedAt) / 1000); }, 100);
  R.levelId = setInterval(() => send({ type: 'level', level: R.level || 0 }), 150);
  send({ type: 'status', recording: true });
  if ($('capToggle').checked) startCaptions();
}
function stopRecording() { if (R.recorder && R.recorder.state !== 'inactive') R.recorder.stop(); stopCaptions(); }
async function finishRecording() {
  clearInterval(R.timerId); clearInterval(R.levelId);
  const duration = (performance.now() - R.startedAt) / 1000;
  R.stream.getTracks().forEach((t) => t.stop()); R.analyser = null; R.mode = 'idle'; $('meterFill').style.width = '0';
  $('recBtn').classList.remove('live'); $('recLabel').textContent = 'Record'; $('vizHint').classList.remove('gone');
  send({ type: 'status', recording: false });
  const blob = new Blob(R.chunks, { type: R.mime || R.chunks[0]?.type || 'audio/webm' });
  if (blob.size < 500) return toast('Nothing was recorded.');
  const take = { id: Date.now().toString(36), name: 'Take ' + new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), duration, blob, transcript: R.transcript.trim(), createdAt: Date.now(), fx: { ...DEFAULT_FX } };
  await DB.put(take); await renderTakes(); toast('Take saved on this device.');
}

/* ---------- live captions (browser speech recognition, no API key) ---------- */
function startCaptions() {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { toast('Live captions need Chrome or Edge.'); return; }
  const rec = new SR(); rec.continuous = true; rec.interimResults = true; rec.lang = navigator.language || 'en-US';
  let lastSent = 0;
  rec.onresult = (ev) => {
    let interim = '', final = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) { const r = ev.results[i]; (r.isFinal ? (final += r[0].transcript) : (interim += r[0].transcript)); }
    if (final) { R.transcript += final + ' '; showCaption(S.me, S.name, myColor(), final.trim(), true); send({ type: 'caption', text: final.trim(), final: true }); }
    else if (interim) { showCaption(S.me, S.name, myColor(), interim.trim(), false); const now = Date.now(); if (now - lastSent > 250) { lastSent = now; send({ type: 'caption', text: interim.trim(), final: false }); } }
  };
  rec.onend = () => { if (R.mode === 'rec' && $('capToggle').checked) { try { rec.start(); } catch {} } };
  rec.onerror = () => {};
  try { rec.start(); R.recog = rec; } catch {}
}
function stopCaptions() { if (R.recog) { R.recog.onend = null; try { R.recog.stop(); } catch {} R.recog = null; } }
const capLines = new Map();
function showCaption(id, name, color, text, final) {
  $('capEmpty')?.remove();
  const box = $('captions'); let line = capLines.get(id);
  if (!line || line.dataset.final === '1') { line = el('div', { class: 'cap interim' }, el('b', { text: name, style: 'color:' + color }), el('span')); box.append(line); capLines.set(id, line); }
  line.querySelector('span').textContent = text; line.dataset.final = final ? '1' : '0'; line.classList.toggle('interim', !final);
  while (box.children.length > 60) box.firstChild.remove();
  box.scrollTop = box.scrollHeight;
}
const myColor = () => (S.peers.find((p) => p.id === S.me) || {}).color || '#5ee6a8';

/* ---------- takes UI ---------- */
const DEFAULT_FX = { speed: 1, reverb: 0.2, drive: 0, tone: 12000, volume: 1 };
const FX_DEFS = [['speed', 'Speed / pitch', 0.5, 1.6, 0.01, (v) => v.toFixed(2) + '×'], ['reverb', 'Reverb', 0, 1, 0.01, (v) => Math.round(v * 100) + '%'], ['drive', 'Drive', 0, 80, 1, (v) => v], ['tone', 'Tone (lowpass)', 600, 12000, 100, (v) => Math.round(v / 1000 * 10) / 10 + ' kHz'], ['volume', 'Volume', 0, 1.6, 0.01, (v) => Math.round(v * 100) + '%']];
async function renderTakes() {
  const takes = (await DB.all()).sort((a, b) => b.createdAt - a.createdAt), box = $('takes'); box.replaceChildren();
  $('takeCount').textContent = takes.length ? '(' + takes.length + ')' : '';
  if (!takes.length) box.append(el('div', { class: 'empty', text: 'No takes yet. Hit Record, say something, then stop.' }));
  takes.forEach((t) => box.append(takeCard(t)));
}
function takeCard(t) {
  const name = el('input', { value: t.name, maxlength: 60, 'aria-label': 'Take name' });
  name.addEventListener('change', async () => { t.name = name.value.trim() || t.name; await DB.put(t); });
  const playBtn = el('button', { class: 'small primary', text: '▶ Play' });
  playBtn.onclick = () => (playing.id === t.id ? stopPlayback() : playTake(t, playBtn));
  const fxBox = el('div', { class: 'fx' });
  FX_DEFS.forEach(([key, label, min, max, step, show]) => {
    const out = el('span', { text: show(t.fx[key]) });
    const input = el('input', { type: 'range', min, max, step, value: t.fx[key] });
    input.oninput = () => { t.fx[key] = Number(input.value); out.textContent = show(t.fx[key]); };
    input.onchange = () => DB.put(t);
    fxBox.append(el('label', {}, el('span', {}, label + ' · ', out), input));
  });
  const exportBtn = el('button', { class: 'small', text: '⬇ Export WAV (with effects)' });
  exportBtn.onclick = async () => { exportBtn.disabled = true; try { download(await renderWav(t), t.name.replace(/[^\w-]+/g, '_') + '.wav'); } catch { toast('Export failed.'); } exportBtn.disabled = false; };
  const shareBtn = el('button', { class: 'small', text: '⇪ Share to room' });
  shareBtn.onclick = async () => { shareBtn.disabled = true; await shareTake(t); shareBtn.disabled = false; };
  const delBtn = el('button', { class: 'small ghost', text: 'Delete' });
  delBtn.onclick = async () => { if (playing.id === t.id) stopPlayback(); await DB.del(t.id); renderTakes(); };
  return el('div', { class: 'take' },
    el('div', { class: 'take-head' }, name, el('span', { class: 'muted', text: fmt(t.duration) })),
    el('div', { class: 'take-actions' }, playBtn, exportBtn, shareBtn, delBtn),
    fxBox,
    t.transcript ? el('div', { class: 'transcript', text: '“' + t.transcript + '”' }) : null);
}
async function decode(t) { const buf = await t.blob.arrayBuffer(); return audioCtx().decodeAudioData(buf); }
async function playTake(t, btn) {
  stopPlayback();
  let audio; try { audio = await decode(t); } catch { return toast('Could not decode this take.'); }
  const ctx = audioCtx(), src = ctx.createBufferSource(); src.buffer = audio; src.playbackRate.value = t.fx.speed;
  const out = buildChain(ctx, src, t.fx); R.analyser = ctx.createAnalyser(); R.analyser.fftSize = 1024; out.connect(R.analyser); R.analyser.connect(ctx.destination);
  src.onended = () => { if (playing.src === src) stopPlayback(); }; src.start();
  playing.src = src; playing.id = t.id; btn.textContent = '■ Stop'; $('vizHint').classList.add('gone');
}
function stopPlayback() {
  if (playing.src) { playing.src.onended = null; try { playing.src.stop(); } catch {} }
  playing.src = null; playing.id = null; if (R.mode !== 'rec') { R.analyser = null; $('meterFill').style.width = '0'; $('vizHint').classList.remove('gone'); }
  document.querySelectorAll('.take .primary').forEach((b) => (b.textContent = '▶ Play'));
}
async function renderWav(t) {
  const audio = await decode(t), tail = t.fx.reverb > 0 ? 2.5 : 0.1, rate = audio.sampleRate;
  const off = new OfflineAudioContext(2, Math.ceil((audio.duration / t.fx.speed + tail) * rate), rate);
  const src = off.createBufferSource(); src.buffer = audio; src.playbackRate.value = t.fx.speed;
  buildChain(off, src, t.fx).connect(off.destination); src.start(); return encodeWav(await off.startRendering());
}
async function shareTake(t) {
  try {
    const blob = t.blob, res = await fetch('/api/takes/' + S.room, { method: 'POST', headers: { 'Content-Type': blob.type || 'audio/webm', 'X-Client-Id': S.me, 'X-Take-Name': encodeURIComponent(t.name), 'X-Duration': String(t.duration) }, body: blob });
    if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || res.status);
    toast('Shared with the room.');
  } catch (e) { toast('Share failed: ' + e.message); }
}

/* ---------- room UI ---------- */
function renderRoster() {
  const ul = $('roster'); ul.replaceChildren(); $('peerCount').textContent = '(' + S.peers.length + ')';
  S.peers.forEach((p) => {
    const bar = el('i'); bar.dataset.bar = p.id;
    ul.append(el('li', { class: 'peer' }, el('div', { class: 'avatar', text: initials(p.name), style: 'background:' + p.color }), el('div', {}, el('div', { text: p.name + (p.id === S.me ? ' (you)' : '') }), el('div', { class: 'bar' }, bar)), el('span', { class: 'badge', text: p.recording ? '● REC' : '' })));
  });
}
function addChat(e) {
  const log = $('chatLog'); log.append(el('div', { class: 'msg' }, el('b', { text: e.from, style: 'color:' + e.color }), el('span', { text: e.text }))); log.scrollTop = log.scrollHeight;
}
function sys(text) { const log = $('chatLog'); log.append(el('div', { class: 'msg sys', text })); log.scrollTop = log.scrollHeight; }
function addShared(t) {
  const box = $('shared'); box.querySelector('.empty')?.remove();
  const url = '/api/takes/' + S.room + '/' + t.id;
  box.prepend(el('div', { class: 'item' }, el('div', { class: 'take-head' }, el('b', { text: t.name }), el('span', { class: 'muted', text: fmt(t.duration) })), el('div', { class: 'muted', text: 'by ' + t.author }), el('audio', { controls: true, preload: 'none', src: url }), el('a', { href: url, download: t.name, class: 'muted', text: 'Download' })));
}

/* ---------- websocket ---------- */
function send(m) { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(m)); }
function connect() {
  const ws = new WebSocket((location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/ws'); S.ws = ws;
  ws.onopen = () => { S.retry = 0; $('conn').className = 'conn on'; $('conn').title = 'Connected'; ws.send(JSON.stringify({ type: 'join', room: S.room, name: S.name })); };
  ws.onmessage = (ev) => {
    let m; try { m = JSON.parse(ev.data); } catch { return; }
    switch (m.type) {
      case 'welcome': S.me = m.id; S.peers = m.roster; renderRoster(); $('chatLog').replaceChildren(); m.chat.forEach(addChat); sys('You joined room ' + m.room); $('shared').replaceChildren(el('div', { class: 'empty', text: 'Nothing shared yet. Use “Share” on one of your takes.' })); m.takes.forEach(addShared); break;
      case 'roster': S.peers = m.roster; renderRoster(); if (m.joined) sys(m.joined + ' joined'); if (m.left) sys(m.left + ' left'); break;
      case 'chat': addChat(m.entry); break;
      case 'caption': showCaption(m.id, m.from, m.color, m.text, m.final); break;
      case 'level': { const b = document.querySelector('[data-bar="' + m.id + '"]'); if (b) b.style.width = Math.round(m.level * 100) + '%'; break; }
      case 'take': addShared(m.take); toast(m.take.author + ' shared “' + m.take.name + '”'); break;
    }
  };
  ws.onclose = () => { $('conn').className = 'conn off'; $('conn').title = 'Reconnecting…'; if (!S.closing) setTimeout(connect, Math.min(8000, 800 * ++S.retry)); };
}
function enterRoom(name, room) {
  S.name = name; S.room = room; S.closing = false; localStorage.setItem('pulse-name', name);
  history.replaceState(null, '', '?room=' + room);
  $('join').classList.add('hidden'); $('studio').classList.remove('hidden'); $('roomCode').textContent = room;
  $('tip').classList.toggle('hidden', !!localStorage.getItem('pulse-tip'));
  capLines.clear(); $('captions').replaceChildren(el('div', { class: 'cap-empty', id: 'capEmpty', text: 'Live captions from you and everyone in the room appear here.' }));
  connect(); renderTakes(); if (!R.raf) draw();
}

/* ---------- wiring ---------- */
$('genRoom').onclick = () => { $('roomInput').value = randomRoom(); };
$('roomInput').addEventListener('input', (e) => { e.target.value = cleanRoom(e.target.value); });
$('joinForm').addEventListener('submit', (e) => { e.preventDefault(); const name = $('nameInput').value.trim(), room = cleanRoom($('roomInput').value); if (name && room) enterRoom(name, room); });
$('recBtn').onclick = () => (R.mode === 'rec' ? stopRecording() : (stopPlayback(), startRecording()));
$('chatForm').addEventListener('submit', (e) => { e.preventDefault(); const text = $('chatInput').value.trim(); if (text) { send({ type: 'chat', text }); $('chatInput').value = ''; } });
$('copyLink').onclick = async () => { const url = location.origin + '/?room=' + S.room; try { await navigator.clipboard.writeText(url); toast('Invite link copied.'); } catch { toast(url, 5000); } };
$('leave').onclick = () => { S.closing = true; if (R.mode === 'rec') stopRecording(); stopPlayback(); S.ws?.close(); history.replaceState(null, '', '/'); $('studio').classList.add('hidden'); $('join').classList.remove('hidden'); };
$('capToggle').addEventListener('change', (e) => { if (R.mode === 'rec') (e.target.checked ? startCaptions() : stopCaptions()); });

$('tipClose').onclick = () => { localStorage.setItem('pulse-tip', '1'); $('tip').classList.add('hidden'); };
document.addEventListener('keydown', (e) => { if (e.code === 'Space' && !$('studio').classList.contains('hidden') && !/INPUT|TEXTAREA|BUTTON|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); $('recBtn').click(); } });
async function pulseStats() {
  try { const h = await (await fetch('/api/health')).json(); $('stats').textContent = h.users ? h.users + (h.users === 1 ? ' person' : ' people') + ' in ' + h.rooms + (h.rooms === 1 ? ' live room' : ' live rooms') + ' right now' : 'Server online · be the first one in a room'; } catch { $('stats').textContent = 'Server is waking up…'; }
}
pulseStats(); setInterval(() => { if (!$('join').classList.contains('hidden')) pulseStats(); }, 8000);

$('nameInput').value = localStorage.getItem('pulse-name') || '';
$('roomInput').value = cleanRoom(new URLSearchParams(location.search).get('room')) || randomRoom();
