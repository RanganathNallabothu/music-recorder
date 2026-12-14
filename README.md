# Pulse Studio

A real-time collaborative audio studio that runs in the browser. Join a room, record with a live waveform and spectrum, get live captions, shape the sound with effects, and share takes with everyone in the room instantly.

**Live demo:** https://vocalist-music-recorder.onrender.com (free hosting: the first load may take about a minute to wake up)

## Features

- **Live visualizer**: waveform and frequency spectrum drawn from the microphone with the Web Audio `AnalyserNode`.
- **Live captions**: in-browser speech recognition, streamed to everyone in the room as you talk (Chrome / Edge).
- **Rooms**: share a short code or invite link. A WebSocket layer gives presence, "recording" indicators, live mic level meters and chat.
- **Effects**: speed/pitch, reverb (generated impulse response), drive (waveshaper), tone (low-pass) and volume, applied to playback in real time.
- **Export**: effects are rendered offline with `OfflineAudioContext` and encoded to a 16-bit WAV file.
- **Share takes**: upload a take to the room; everyone can play or download it.
- **Private by default**: takes are stored locally in IndexedDB. Only takes you choose to share leave your device, and shared takes live in server memory for the session.

## Stack

Node.js, Express, `ws` (WebSockets), vanilla JavaScript, Web Audio API, MediaRecorder, IndexedDB. No build step, no API keys.

## Run locally

```bash
npm install
npm start        # http://localhost:3000
```

Microphone access needs `localhost` or HTTPS.

## How it works

| Piece | Where |
| --- | --- |
| WebSocket rooms, chat, presence, captions, levels | `server/index.js` (`/ws`) |
| Take upload / download | `server/index.js` (`/api/takes/...`) |
| Studio UI, audio graph, recording, effects, WAV encoder | `public/app.js` |
| Health check for the host | `GET /api/health` |

## Project structure

```
server/index.js     Express + WebSocket server (rooms, chat, takes, health)
public/             Static front end (index.html, style.css, app.js)
docs/ARCHITECTURE.md  Design decisions and limits
render.yaml         Render deployment blueprint
.github/workflows/  CI: syntax checks on every push
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the design decisions.

## Deploy

`render.yaml` describes a free Render web service (build `npm install`, start `npm start`, health check `/api/health`). Create a Blueprint from this repository and deploy.

## Limits

Rooms and shared takes are in memory (up to 12 takes per room, 8 MB each) and are cleared when the server restarts. Live captions depend on the browser's speech recognition support.


## License

MIT. See [LICENSE](LICENSE).
