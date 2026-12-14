import express from 'express';
import http from 'http';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { WebSocketServer } from 'ws';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3000;
const MAX_TAKES = 12;
const MAX_CHAT = 100;
const COLORS = ['#ff5d8f', '#ffb347', '#5ee6a8', '#5cc8ff', '#b388ff', '#ffd95c', '#ff7a59', '#7be0ff'];

const app = express();
const server = http.createServer(app);

/** rooms: code -> { clients:Set<ws>, chat:[], takes:[], timer } */
const rooms = new Map();

function cleanRoom(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8) || 'LOBBY';
}
function getRoom(code) {
  let room = rooms.get(code);
  if (!room) {
    room = { code, clients: new Set(), chat: [], takes: [], timer: null };
    rooms.set(code, room);
  }
  clearTimeout(room.timer);
  return room;
}
function send(ws, msg) {
  if (ws.readyState === 1) ws.send(JSON.stringify(msg));
}
function broadcast(room, msg, except) {
  for (const c of room.clients) if (c !== except) send(c, msg);
}
function roster(room) {
  return [...room.clients].map((c) => ({ id: c.id, name: c.name, color: c.color, recording: c.recording }));
}
function takeMeta(t) {
  return { id: t.id, name: t.name, author: t.author, duration: t.duration, mime: t.mime, size: t.data.length, at: t.at };
}

app.disable('x-powered-by');
app.get('/api/health', (_req, res) => {
  let users = 0;
  for (const r of rooms.values()) users += r.clients.size;
  res.json({ ok: true, rooms: rooms.size, users, uptime: Math.round(process.uptime()) });
});

app.post('/api/takes/:room', express.raw({ type: () => true, limit: '8mb' }), (req, res) => {
  const room = rooms.get(cleanRoom(req.params.room));
  const clientId = String(req.get('x-client-id') || '');
  const author = room && [...room.clients].find((c) => c.id === clientId);
  const mime = String(req.get('content-type') || '').toLowerCase();
  if (!room || !author) return res.status(403).json({ error: 'Join the room first.' });
  if (!mime.startsWith('audio/')) return res.status(415).json({ error: 'Audio only.' });
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'Empty upload.' });
  const take = {
    id: crypto.randomBytes(6).toString('hex'),
    name: decodeURIComponent(String(req.get('x-take-name') || 'Untitled take')).slice(0, 60),
    author: author.name,
    duration: Math.max(0, Number(req.get('x-duration')) || 0),
    mime,
    data: req.body,
    at: Date.now(),
  };
  room.takes.push(take);
  while (room.takes.length > MAX_TAKES) room.takes.shift();
  broadcast(room, { type: 'take', take: takeMeta(take) });
  res.json({ ok: true, take: takeMeta(take) });
});

app.get('/api/takes/:room/:id', (req, res) => {
  const room = rooms.get(cleanRoom(req.params.room));
  const take = room && room.takes.find((t) => t.id === req.params.id);
  if (!take) return res.status(404).end();
  res.set({ 'Content-Type': take.mime, 'Content-Length': take.data.length, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'private, max-age=600' });
  res.end(take.data);
});

app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'] }));

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 64 * 1024 });

wss.on('connection', (ws) => {
  ws.id = crypto.randomBytes(4).toString('hex');
  ws.alive = true;
  ws.room = null;
  ws.recording = false;
  ws.lastMsg = 0;
  ws.on('pong', () => { ws.alive = true; });

  ws.on('message', (raw) => {
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.type !== 'string') return;

    if (m.type === 'join') {
      if (ws.room) return;
      const room = getRoom(cleanRoom(m.room));
      ws.room = room;
      ws.name = String(m.name || 'Guest').trim().slice(0, 24) || 'Guest';
      ws.color = COLORS[room.clients.size % COLORS.length];
      room.clients.add(ws);
      send(ws, { type: 'welcome', id: ws.id, room: room.code, color: ws.color, roster: roster(room), chat: room.chat, takes: room.takes.map(takeMeta) });
      broadcast(room, { type: 'roster', roster: roster(room), joined: ws.name }, ws);
      return;
    }
    const room = ws.room;
    if (!room) return;

    switch (m.type) {
      case 'chat': {
        const text = String(m.text || '').trim().slice(0, 400);
        if (!text) return;
        const now = Date.now();
        if (now - ws.lastMsg < 250) return; // basic flood control
        ws.lastMsg = now;
        const entry = { id: crypto.randomBytes(4).toString('hex'), from: ws.name, color: ws.color, text, at: now };
        room.chat.push(entry);
        if (room.chat.length > MAX_CHAT) room.chat.shift();
        broadcast(room, { type: 'chat', entry });
        break;
      }
      case 'caption':
        broadcast(room, { type: 'caption', id: ws.id, from: ws.name, color: ws.color, text: String(m.text || '').slice(0, 300), final: !!m.final }, ws);
        break;
      case 'status':
        ws.recording = !!m.recording;
        broadcast(room, { type: 'roster', roster: roster(room) });
        break;
      case 'level':
        broadcast(room, { type: 'level', id: ws.id, level: Math.max(0, Math.min(1, Number(m.level) || 0)) }, ws);
        break;
    }
  });

  ws.on('close', () => {
    const room = ws.room;
    if (!room) return;
    room.clients.delete(ws);
    broadcast(room, { type: 'roster', roster: roster(room), left: ws.name });
    if (!room.clients.size) {
      room.timer = setTimeout(() => rooms.delete(room.code), 30 * 60 * 1000);
    }
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.alive) { ws.terminate(); continue; }
    ws.alive = false;
    ws.ping();
  }
}, 25000);

server.listen(PORT, '0.0.0.0', () => console.log(`Pulse Studio listening on ${PORT}`));
