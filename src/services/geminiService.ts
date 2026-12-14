// All Gemini calls go through the server (/api/*) so the API key never reaches the browser.

async function post<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
  }
  return data as T;
}

export async function transcribeAudio(base64Audio: string, mimeType: string = 'audio/wav') {
  const { text } = await post<{ text: string }>('/api/transcribe', { audio: base64Audio, mimeType });

  // Gemini sometimes wraps JSON in markdown fences; extract the object.
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (jsonMatch) {
    try {
      const data = JSON.parse(jsonMatch[0]);
      if (data.lines) {
        return {
          lyrics: data.lines.map((l: any) => l.text).join('\n'),
          timestamps: data.lines.map((l: any) => ({
            startTime: l.startTime,
            endTime: l.endTime,
          })),
        };
      }
    } catch (e) {
      console.error('Failed to parse transcription JSON', e);
    }
  }
  return { lyrics: text, timestamps: [] };
}

export async function translateText(text: string, targetLanguage: string) {
  const res = await post<{ text: string }>('/api/translate', { text, targetLanguage });
  return res.text;
}

export async function generateSpeech(text: string, voiceName: string = 'Kore') {
  const res = await post<{ audio: string }>('/api/speech', { text, voiceName });
  return res.audio;
}

export async function suggestMusicStyle(mood: string) {
  const res = await post<{ text: string }>('/api/suggest-style', { mood });
  return res.text;
}
