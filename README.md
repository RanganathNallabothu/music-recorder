# Vocalist - AI Audio Studio

Record audio with effects and background tracks, transcribe songs into timestamped lyrics, translate them and generate speech with Gemini. Recordings are saved to a personal library with Google sign-in (Firebase).

Built with React, TypeScript, Vite, Tailwind, Express, Firebase and the Gemini API. The first version was generated in Google AI Studio and then reworked for deployment.

## How it works

- **Frontend:** React app in `src/` (recorder, lyrics editor, library).
- **Backend:** `server.ts` is an Express server that serves the built app and exposes `/api/*` routes for Gemini. The API key stays on the server and is never shipped to the browser.
- **Data:** Firebase Auth (Google sign-in) and Firestore, with rules in `firestore.rules`.

## Run locally

1. `npm install`
2. Copy `.env.example` to `.env` and set `GEMINI_API_KEY`.
3. `npm run dev` and open http://localhost:3000

## Deploy to Render

1. Push this repo to GitHub.
2. In Render, create a **Blueprint** (or a Web Service) from the repo. `render.yaml` sets the build and start commands.
3. Add the environment variable `GEMINI_API_KEY` in the Render dashboard.
4. In the Firebase console, add the Render domain (for example `your-app.onrender.com`) under Authentication, Settings, Authorized domains so Google sign-in works.

Health check: `GET /api/health`.
