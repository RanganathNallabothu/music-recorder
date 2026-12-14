# Architecture

Pulse Studio has no build step. One Node process serves the static front end and runs the real-time layer.

```
Browser                                   Server (server/index.js)
-------                                   ------------------------
public/app.js
  Web Audio graph (analyser, drive,       Express
  tone filter, reverb) ........ local       - static files from /public
  MediaRecorder + IndexedDB ... local       - POST/GET /api/takes/:room
  SpeechRecognition (captions)              - GET /api/health
        |
        |  WebSocket /ws  ------------->  ws
        |  join, chat, caption,             - rooms, roster, presence
        |  status (REC), level              - chat history, flood control
        |
        |  HTTP  ---------------------->  shared takes (in memory)
```

## Design decisions

- **Audio stays local until shared.** Takes are recorded and stored in the browser (IndexedDB). Only an explicit "Share to room" uploads audio.
- **Effects are non-destructive.** Sliders change a live Web Audio graph for playback; export renders the same graph with an `OfflineAudioContext` and encodes a 16-bit WAV.
- **No API keys.** Live captions use the browser's built-in speech recognition (Chrome and Edge), so the app has no paid dependency.
- **Small, safe server.** Rooms are in memory and removed 30 minutes after they empty. Uploads are limited to audio MIME types, 8 MB each, 12 per room. A 25 s heartbeat drops dead sockets.

## Known limits

- Data is in memory, so restarting the server clears rooms and shared takes.
- Captions need a browser with SpeechRecognition.
- Rooms are public to anyone who knows the code. There are no accounts.
