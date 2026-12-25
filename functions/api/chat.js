// Free AI for the AI Twin site, using Cloudflare Workers AI (no API key; free daily allowance).
// The browser expects Anthropic-style SSE: content_block_delta events with text_delta.
const MODEL = '@cf/meta/llama-4-scout-17b-16e-instruct';
const FALLBACK = '@cf/meta/llama-3.1-8b-instruct-fast';

export const onRequestGet = ({ env }) =>
  Response.json({ ok: !!env.AI, provider: 'cloudflare' }, { headers: { 'cache-control': 'no-store' } });

function toMessages(system, messages) {
  const out = [{ role: 'system', content: String(system || '') }];
  for (const m of (messages || []).slice(-40)) {
    const role = m.role === 'assistant' ? 'assistant' : 'user';
    if (typeof m.content === 'string') { out.push({ role, content: m.content }); continue; }
    const parts = [];
    for (const p of m.content || []) {
      if (p.type === 'image' && p.source?.data) parts.push({ type: 'image_url', image_url: { url: `data:${p.source.media_type || 'image/jpeg'};base64,${p.source.data}` } });
      else if (p.text) parts.push({ type: 'text', text: String(p.text) });
    }
    out.push({ role, content: parts.some(p => p.type === 'image_url') ? parts : parts.map(p => p.text).join('\n') });
  }
  return out;
}
const textOnly = msgs => msgs.map(m => Array.isArray(m.content) ? { role: m.role, content: m.content.filter(p => p.type === 'text').map(p => p.text).join('\n') + '\n(A photo was attached but could not be read.)' } : m);

function fail(status, error, message) {
  return Response.json({ error, message }, { status });
}

export async function onRequestPost({ request, env }) {
  if (!env.AI) return fail(501, 'no_server', 'The AI is not connected to this site yet.');
  let body; try { body = await request.json(); } catch { return fail(400, 'server', 'Bad request.'); }
  const msgs = toMessages(body.system, body.messages);
  const max_tokens = Math.min(Math.max(+body.max_tokens || 1024, 256), 2048);
  let stream, lastErr;
  for (const [model, m] of [[MODEL, msgs], [MODEL, textOnly(msgs)], [FALLBACK, textOnly(msgs)]]) {
    try { stream = await env.AI.run(model, { messages: m, stream: true, max_tokens, temperature: 0.7 }); break; }
    catch (e) { lastErr = e; if (/neuron|limit|quota|4006|capacity/i.test(String(e?.message))) break; }
  }
  if (!stream) {
    const msg = String(lastErr?.message || '');
    if (/neuron|limit|quota|4006/i.test(msg)) return fail(429, 'rate_limited', "Your twin's free AI quota is used up for today. It resets at 7 PM New York time.");
    return fail(502, 'server', msg || 'The AI did not answer.');
  }
  const enc = new TextEncoder(), dec = new TextDecoder();
  let buf = '';
  const send = (c, o) => c.enqueue(enc.encode('data: ' + JSON.stringify(o) + '\n\n'));
  const out = stream.pipeThrough(new TransformStream({
    start(c) { send(c, { type: 'message_start' }); },
    transform(chunk, c) {
      buf += dec.decode(chunk, { stream: true });
      let i; while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue; const d = line.slice(5).trim(); if (d === '[DONE]') continue;
        let ev; try { ev = JSON.parse(d); } catch { continue; }
        const t = ev.response ?? ev.choices?.[0]?.delta?.content;
        if (t) send(c, { type: 'content_block_delta', delta: { type: 'text_delta', text: t } });
      }
    },
    flush(c) { send(c, { type: 'message_stop' }); },
  }));
  return new Response(out, { headers: { 'content-type': 'text/event-stream', 'cache-control': 'no-store' } });
}
