import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Modality } from '@google/genai';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT) || 3000;
const isProd = process.env.NODE_ENV === 'production';

app.use(express.json({ limit: '50mb' }));

const apiKey = process.env.GEMINI_API_KEY;
const ai = apiKey ? new GoogleGenAI({ apiKey }) : null;
const TEXT_MODEL = 'gemini-3-flash-preview';
const TTS_MODEL = 'gemini-3.1-flash-tts-preview';

function requireAI(res: express.Response) {
  if (!ai) {
    res.status(503).json({ error: 'GEMINI_API_KEY is not configured on the server.' });
    return null;
  }
  return ai;
}

function fail(res: express.Response, err: unknown) {
  console.error(err);
  res.status(500).json({ error: err instanceof Error ? err.message : 'Request failed' });
}

app.get('/api/health', (_req, res) => {
  res.json({ ok: true, gemini: Boolean(ai) });
});

app.post('/api/transcribe', async (req, res) => {
  const client = requireAI(res);
  if (!client) return;
  const { audio, mimeType = 'audio/wav' } = req.body ?? {};
  if (!audio) return res.status(400).json({ error: 'audio is required' });
  try {
    const response = await client.models.generateContent({
      model: TEXT_MODEL,
      contents: [
        { inlineData: { data: audio, mimeType } },
        {
          text: 'Transcribe this audio. If it\'s a song, provide the lyrics. Provide line-level timestamps (start and end time in seconds) for each line. Format the output as JSON: { "lines": [ { "text": "...", "startTime": 0.5, "endTime": 2.3 }, ... ] }. Just return the JSON.',
        },
      ],
    });
    res.json({ text: response.text ?? '' });
  } catch (err) {
    fail(res, err);
  }
});

app.post('/api/translate', async (req, res) => {
  const client = requireAI(res);
  if (!client) return;
  const { text, targetLanguage } = req.body ?? {};
  if (!text || !targetLanguage) return res.status(400).json({ error: 'text and targetLanguage are required' });
  try {
    const response = await client.models.generateContent({
      model: TEXT_MODEL,
      contents: `Translate the following lyrics to ${targetLanguage}:\n\n${text}`,
    });
    res.json({ text: response.text ?? '' });
  } catch (err) {
    fail(res, err);
  }
});

app.post('/api/speech', async (req, res) => {
  const client = requireAI(res);
  if (!client) return;
  const { text, voiceName = 'Kore' } = req.body ?? {};
  if (!text) return res.status(400).json({ error: 'text is required' });
  try {
    const response = await client.models.generateContent({
      model: TTS_MODEL,
      contents: [{ parts: [{ text }] }],
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
      },
    });
    const audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!audio) return res.status(502).json({ error: 'No audio generated' });
    res.json({ audio });
  } catch (err) {
    fail(res, err);
  }
});

app.post('/api/suggest-style', async (req, res) => {
  const client = requireAI(res);
  if (!client) return;
  const { mood } = req.body ?? {};
  if (!mood) return res.status(400).json({ error: 'mood is required' });
  try {
    const response = await client.models.generateContent({
      model: TEXT_MODEL,
      contents: `Based on the mood or genre "${mood}", which of these background track types fits best: "Lofi Chill", "Subway Techno", "Deep Space", or "Midnight Jazz"? Just return the name of the track type.`,
    });
    res.json({ text: (response.text ?? '').trim() });
  } catch (err) {
    fail(res, err);
  }
});

async function start() {
  if (isProd) {
    const dist = path.join(__dirname, 'dist');
    app.use(express.static(dist));
    app.get('*', (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  } else {
    const { createServer } = await import('vite');
    const vite = await createServer({ server: { middlewareMode: true }, appType: 'spa' });
    app.use(vite.middlewares);
  }
  app.listen(PORT, '0.0.0.0', () => console.log(`Vocalist running on port ${PORT} (${isProd ? 'production' : 'development'})`));
}

start();
