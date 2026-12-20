// Private connection to the AI. Your API key stays on Netlify, never in the browser.
// FREE setup (no credit card): set GEMINI_API_KEY from https://aistudio.google.com/apikey
// Optional: ACCESS_CODE  a code only you know, so strangers can't use up your free quota
//           GEMINI_MODEL default "gemini-flash-latest" (always points at Google's current free Flash model)
//           ANTHROPIC_API_KEY  if you ever want to switch to Claude (paid); used only when GEMINI_API_KEY is not set
const env = k => (globalThis.Netlify?.env?.get?.(k)) ?? (globalThis.Deno?.env?.get?.(k));
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });
const enc = new TextEncoder();
const delta = t => enc.encode('data: ' + JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: t } }) + '\n\n');
const errEv = (m, type = 'api_error') => enc.encode('data: ' + JSON.stringify({ type: 'error', error: { type, message: m } }) + '\n\n');

function toGemini(messages) {
  return messages.map(m => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content).map(p =>
      p.type === 'image' ? { inlineData: { mimeType: p.source.media_type, data: p.source.data } } : { text: String(p.text ?? '') }),
  }));
}

async function gemini(key, system, messages, maxTokens) {
  // Netlify's free AI Gateway provides GEMINI_API_KEY together with GOOGLE_GEMINI_BASE_URL; a key from Google AI Studio uses Google directly.
  let base = (env('GOOGLE_GEMINI_BASE_URL') || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
  if (!/\/v1(beta)?$/.test(base)) base += '/v1beta';
  const body = JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents: toGemini(messages), generationConfig: { maxOutputTokens: maxTokens, temperature: 0.8 } });
  const models = [env('GEMINI_MODEL'), 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemini-flash-latest'].filter(Boolean);
  let r;
  for (const model of models) {
    r = await fetch(`${base}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, { method: 'POST', headers: { 'x-goog-api-key': key, 'content-type': 'application/json' }, body });
    if (r.status !== 404 && r.status !== 400) break;
    if (r.status === 400) { const t = await r.clone().text(); if (!/model|not found|not supported/i.test(t)) break; }
  }
  if (!r.ok) {
    let msg = 'Gemini error ' + r.status; try { msg = (await r.json()).error?.message || msg; } catch {}
    return json({ error: r.status === 429 ? 'rate_limited' : 'upstream', message: r.status === 429 ? 'The free AI quota is used up for now. It resets soon (daily limits reset at midnight Pacific time).' : msg }, r.status === 429 ? 429 : 502);
  }
  const rd = r.body.getReader(), dec = new TextDecoder();
  const out = new ReadableStream({
    async pull(c) {
      let buf = '';
      for (;;) {
        const { value, done } = await rd.read();
        if (done) { c.close(); return; }
        buf += dec.decode(value, { stream: true });
        let i; while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
          if (!line.startsWith('data:')) continue;
          let ev; try { ev = JSON.parse(line.slice(5)); } catch { continue; }
          if (ev.error) { c.enqueue(errEv(ev.error.message || 'AI error')); continue; }
          const parts = ev.candidates?.[0]?.content?.parts || [];
          for (const p of parts) if (p.text && !p.thought) c.enqueue(delta(p.text));
          const fr = ev.candidates?.[0]?.finishReason;
          if (fr === 'SAFETY' || fr === 'PROHIBITED_CONTENT') c.enqueue(delta(" Let's talk about something else."));
        }
      }
    },
    cancel() { rd.cancel(); },
  });
  return new Response(out, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } });
}

async function claude(key, system, messages, maxTokens, tier) {
  const model = tier === 'smart' ? (env('MODEL_SMART') || 'claude-sonnet-5-5') : (env('MODEL_FAST') || 'claude-haiku-5-5');
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: maxTokens, system, messages, stream: true }),
  });
  if (!r.ok) return new Response(await r.text(), { status: r.status, headers: { 'content-type': 'application/json' } });
  return new Response(r.body, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' } });
}

export default async (req) => {
  const gkey = env('GEMINI_API_KEY'), akey = env('ANTHROPIC_API_KEY'), code = env('ACCESS_CODE');
  if (req.method === 'GET') return json({ ok: true, hasKey: !!(gkey || akey), provider: gkey ? 'gemini' : akey ? 'claude' : null, needsCode: !!code });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (!gkey && !akey) return json({ error: 'no_key', message: 'GEMINI_API_KEY is not set on Netlify.' }, 500);
  if (code && req.headers.get('x-access-code') !== code) return json({ error: 'bad_code', message: 'Wrong access code.' }, 401);
  let body; try { body = await req.json(); } catch { return json({ error: 'bad_json' }, 400); }
  const { system, messages, max_tokens, tier } = body || {};
  if (!Array.isArray(messages) || !messages.length || messages.length > 60) return json({ error: 'bad_messages' }, 400);
  const sys = String(system || '').slice(0, 20000), mt = Math.min(Number(max_tokens) || 1024, 4096);
  return gkey ? gemini(gkey, sys, messages, mt) : claude(akey, sys, messages, mt, tier);
};
export const config = { path: '/api/chat' };
