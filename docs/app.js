import { Head3D } from './head3d.js';
import { MyVoice } from './myvoice.js';

const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Math.random().toString(36).slice(2, 9) + Date.now().toString(36).slice(-5);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmtDate = t => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' · ' + new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const dayKey = t => { const d = new Date(t); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); };
const words = t => (t || '').toLowerCase().replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);
const fmt = t => esc(t).replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\n/g, '<br>');
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const ACCENTS = { violet: ['#8b5cf6', '#3b82f6'], blue: ['#3b82f6', '#06b6d4'], cyan: ['#22d3ee', '#8b5cf6'], pink: ['#ec4899', '#8b5cf6'] };
const PERS = { tutor: 'a patient tutor who explains clearly, uses examples, and checks understanding', friend: 'a friendly, casual and upbeat buddy', coach: 'an energetic hype coach who motivates and celebrates progress', direct: 'a straight shooter who keeps answers short and clear', mentor: 'a calm, thoughtful mentor who encourages' };

function toast(m, ms = 4200) { const t = $('#toast'); t.textContent = m; t.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => t.hidden = true, ms); }
function ask(title, msg, ok = 'Delete') { return new Promise(res => { const m = $('#modal'); m.innerHTML = `<div class="glass"><h3>${esc(title)}</h3><p class="mute">${esc(msg)}</p><div class="row" style="justify-content:flex-end"><button class="btn" data-a="0">Cancel</button><button class="btn pri" data-a="1">${esc(ok)}</button></div></div>`; m.hidden = false; m.onclick = e => { const b = e.target.closest('[data-a]'); if (!b && e.target !== m) return; m.hidden = true; res(b?.dataset.a === '1'); }; }); }
const lsGet = k => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch (e) {} };

/* ---------- storage: IndexedDB on this device ---------- */
const DB = { db: null, mem: new Map(),
  async open() { try { this.db = await new Promise((res, rej) => { const r = indexedDB.open('ai-twin', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); } catch (e) { this.db = null; } },
  run(mode, fn) { return new Promise((res, rej) => { const t = this.db.transaction('kv', mode); const r = fn(t.objectStore('kv')); t.oncomplete = () => res(r?.result); t.onerror = () => rej(t.error); }); },
  async get(k) { if (this.db) try { return await this.run('readonly', s => s.get(k)); } catch (e) {} return this.mem.get(k); },
  async set(k, v) { if (this.db) try { return await this.run('readwrite', s => s.put(v, k)); } catch (e) {} this.mem.set(k, v); },
  async del(k) { if (this.db) try { return await this.run('readwrite', s => s.delete(k)); } catch (e) {} this.mem.delete(k); },
  async keys() { if (this.db) try { return await this.run('readonly', s => s.getAllKeys()); } catch (e) {} return [...this.mem.keys()]; },
};
let P = null, saveT = 0;
const saveP = () => { clearTimeout(saveT); saveT = setTimeout(() => P && DB.set('p:' + P.id, P), 300); };
const defSettings = () => ({ twinName: '', personality: 'tutor', level: 'standard', voiceMode: 'device', voice: '', rate: 1, pitch: 1, accent: 'violet', holo: true, memory: true, autoSpeak: true, captions: true });
function fixP(p) { p.settings = { ...defSettings(), ...(p.settings || {}) }; p.convos ??= []; p.study ??= {}; p.study.materials ??= []; p.study.decks ??= []; p.study.results ??= []; return p; }

/* ---------- 3D head ---------- */
let head = null;
try { head = new Head3D(); head.onError = e => toast('Your twin hit an error and froze: ' + (e?.message || e) + '. Send me a screenshot of this message.', 15000); } catch (e) { console.error(e); }
function mountHead(sel) { if (!head) return; const h = sel && $(sel); if (h) head.mount(h); else head.stop(); }
function applyLook() { const s = P?.settings || defSettings(), [a, b] = ACCENTS[s.accent] || ACCENTS.violet; document.documentElement.style.setProperty('--acc', a); document.documentElement.style.setProperty('--acc2', b); head?.setAccent(a); head?.setHolo(s.holo); }

/* ---------- AI (through the private /api/chat proxy) ---------- */
const server = { ok: null, hasKey: false, needsCode: false };
let previewAI = null;
async function checkServer() {
  // GitHub Pages is a static site: the AI is called straight from this device with the user's own free Gemini key.
  // On Cloudflare the site has its own free AI at /api/chat, so nobody needs a key.
  try { const r = await fetch('/api/chat', { cache: 'no-store' }); const j = r.ok ? await r.json() : null; if (j?.ok) { Object.assign(server, { ok: true, hasKey: true, needsCode: false, provider: 'cloudflare' }); if (cur === 'settings') renderSettings(); if (cur === 'home') renderHome(); if (cur === 'twin') renderChat(); return; } } catch (e) {}
  const key = lsGet('gemini-key');
  Object.assign(server, { ok: !!key, hasKey: !!key, needsCode: false, provider: key ? 'gemini-direct' : null });
  if (!key && window.claude?.use) { try { previewAI = await window.claude.use('sample'); } catch (e) { previewAI = null; } if (previewAI) Object.assign(server, { ok: true, hasKey: true, needsCode: false, provider: 'preview' }); }
  if (cur === 'settings') renderSettings(); if (cur === 'home') renderHome(); if (cur === 'twin') renderChat();
}
const GEMINI_MODELS = ['gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash', 'gemini-flash-latest'];
async function geminiDirect({ system, messages, maxTokens, onText, signal }) {
  const key = lsGet('gemini-key'); if (!key) { const e = new Error('no key'); e.code = 'no_key'; throw e; }
  const contents = messages.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: (typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : m.content).map(p => p.type === 'image' ? { inlineData: { mimeType: p.source.media_type, data: p.source.data } } : { text: String(p.text ?? '') }) }));
  const body = JSON.stringify({ systemInstruction: { parts: [{ text: system }] }, contents, generationConfig: { maxOutputTokens: Math.max(maxTokens, 1024), temperature: 0.8 } });
  const order = [lsGet('gemini-model'), ...GEMINI_MODELS].filter((m, i, a) => m && a.indexOf(m) === i);
  let r;
  for (const model of order) {
    r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse`, { method: 'POST', signal, headers: { 'x-goog-api-key': key, 'content-type': 'application/json' }, body });
    if (r.ok) { lsSet('gemini-model', model); break; }
    if (r.status === 404 || r.status === 400) { const t = await r.clone().text(); if (/model|not found|not supported/i.test(t) && !/API key/i.test(t)) continue; }
    break;
  }
  if (!r.ok) {
    let msg = ''; try { msg = (await r.json()).error?.message || ''; } catch (e) {}
    const e = new Error(msg || 'Gemini error ' + r.status);
    e.code = r.status === 429 ? 'rate_limited' : /API key|PERMISSION|referer|referrer/i.test(msg) || r.status === 403 || r.status === 401 ? 'bad_key' : 'server';
    if (r.status === 429) e.message = 'The free AI limit is used up for now. It resets soon (the daily limit resets at midnight Pacific time).';
    throw e;
  }
  const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '', text = '';
  for (;;) {
    const { value, done } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true });
    let i; while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line.startsWith('data:')) continue;
      let ev; try { ev = JSON.parse(line.slice(5)); } catch (e) { continue; }
      for (const p of ev.candidates?.[0]?.content?.parts || []) if (p.text && !p.thought) { text += p.text; onText?.(text); }
    }
  }
  return text;
}
async function callAI({ system, messages, tier = 'fast', maxTokens = 1024, onText, signal }) {
  if (server.provider === 'preview' && previewAI) {
    const images = [], input = messages.map(m => ({ role: m.role, content: typeof m.content === 'string' ? m.content : m.content.map(p => { if (p.type === 'image') { const b = atob(p.source.data), a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); images.push(new Blob([a], { type: p.source.media_type })); return ''; } return p.text; }).join('') }));
    input[0].content = system + '\n\n---\n\n' + input[0].content;
    try { const r = await previewAI(input, { modelTier: tier === 'smart' ? 'complex' : 'default', cache: false, signal, ...(images.length ? { images } : {}), onText: ({ text }) => { if (text && text !== 'Thinking...') onText?.(text); } }); return r.text; }
    catch (e) { const err = new Error(e?.message || 'AI error'); err.code = e?.code === 'rate_limited' ? 'rate_limited' : 'server'; if (e?.name === 'AbortError') err.name = 'AbortError'; throw err; }
  }
  if (server.provider === 'gemini-direct' || !server.provider) return geminiDirect({ system, messages, maxTokens, onText, signal });
  const r = await fetch('/api/chat', { method: 'POST', signal, headers: { 'content-type': 'application/json', 'x-access-code': lsGet('twin-code') || '' }, body: JSON.stringify({ system, messages, tier, max_tokens: maxTokens }) });
  if (!r.ok) { let j = {}; try { j = await r.json(); } catch (e) {} const err = new Error(j.message || j.error?.message || 'Server error ' + r.status); err.code = j.error === 'rate_limited' ? 'rate_limited' : j.error === 'bad_code' ? 'bad_code' : j.error === 'no_key' ? 'no_key' : r.status === 429 ? 'rate_limited' : (r.status === 404 || r.status === 405 || r.status === 501) ? 'no_server' : 'server'; throw err; }
  const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '', text = '';
  for (;;) {
    const { value, done } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true });
    let i; while ((i = buf.indexOf('\n\n')) >= 0) {
      const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
      for (const line of chunk.split('\n')) {
        if (!line.startsWith('data:')) continue; let ev; try { ev = JSON.parse(line.slice(5)); } catch (e) { continue; }
        if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') { text += ev.delta.text; onText?.(text); }
        else if (ev.type === 'error') { const err = new Error(ev.error?.message || 'AI error'); err.code = ev.error?.type === 'overloaded_error' ? 'rate_limited' : 'server'; throw err; }
      }
    }
  }
  return text;
}
async function callJSON(prompt, images = []) {
  const content = [...images.map(d => ({ type: 'image', source: { type: 'base64', media_type: d.split(';')[0].slice(5), data: d.split(',')[1] } })), { type: 'text', text: prompt }];
  const t = await callAI({ system: 'You return only valid JSON, with no other text and no code fences.', messages: [{ role: 'user', content }], tier: 'smart', maxTokens: 4000 });
  const a = t.indexOf('{'), b = t.lastIndexOf('}'); return JSON.parse(t.slice(a, b + 1));
}
function aiError(e) { return e?.name === 'AbortError' ? '(Stopped.)' : e?.code === 'bad_key' ? 'Your Gemini key was refused: ' + (e.message || '') + ' Check it in Settings → AI connection.' : e?.code === 'bad_code' ? 'Wrong or missing access code. Add it in Settings → AI connection.' : e?.code === 'no_server' ? 'The AI server is not running here. Deploy this site on Netlify so the /api/chat function can connect to Claude.' : e?.code === 'no_key' ? 'I need your free Gemini key first. Go to Settings → AI connection and paste it there (get one free at aistudio.google.com/apikey).' : e?.code === 'rate_limited' ? (e.message && /quota/i.test(e.message) ? e.message : 'I need a short breather. The free AI has a per-minute limit, so try again in a moment.') : 'I could not reach the AI: ' + (e?.message || 'network error'); }

/* ---------- speaking, with lip-sync ---------- */
const speakable = t => (t || '').replace(/```[\s\S]*?```/g, ' ').replace(/\^2\b/g, ' squared').replace(/\^3\b/g, ' cubed').replace(/\^(\w+)/g, ' to the power of $1').replace(/\s=\s/g, ' equals ').replace(/√/g, ' square root of ').replace(/[*_#`>|~]/g, '').replace(/\s+/g, ' ').trim();
const synth = 'speechSynthesis' in window ? speechSynthesis : null;
function voiceList() { if (!synth) return []; const lang = (navigator.language || 'en').slice(0, 2); const score = v => (/natural|neural/i.test(v.name) ? 6 : 0) + (/premium|enhanced|siri/i.test(v.name) ? 5 : 0) + (/google/i.test(v.name) ? 3 : 0) + (/samantha|daniel|alex|aaron|ava|evan|nathan|zoe|allison|tom/i.test(v.name) ? 2 : 0) + (v.default ? 1 : 0); return synth.getVoices().filter(v => v.lang?.toLowerCase().startsWith(lang)).sort((a, b) => score(b) - score(a)); }
function pickVoice() { const vs = synth?.getVoices() || []; return vs.find(v => v.name === P?.settings.voice) || voiceList()[0] || null; }
const Speech = { active: 0, spoken: 0, cps: {}, idle: [], gen: 0,
  unlock() { if (P?.settings.voiceMode === 'mine') MyVoice.resume(); if (!synth || this.unlocked) return; try { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; synth.speak(u); this.unlocked = true; } catch (e) {} },
  stop() { this.gen++; this.waiting = []; MyVoice.stop(); if (head) head.levelFn = null; try { synth?.cancel(); } catch (e) {} this.active = 0; head && (head.state.speaking = false, head.endSpeech()); setCap(''); if (status === 'speaking') setStatus('idle'); },
  say(text, force = true) { this.unlock(); this.stop(); this.spoken = 0; this.push(text, true, force); },
  begin() { this.spoken = 0; },
  push(full, final, force) {
    if (!force && !P?.settings.autoSpeak) return; let rest = full.slice(this.spoken); const out = [];
    for (;;) { const m = rest.match(/^[\s\S]*?(?:[.!?…]+["'”’)\]]*(?=\s)|\n)/); if (!m) break; this.spoken += m[0].length; rest = rest.slice(m[0].length); if (m[0].trim()) out.push(m[0]); }
    if (final && rest.trim()) { out.push(rest); this.spoken += rest.length; }
    const minLen = P?.settings.voiceMode === 'mine' ? 1 : 30; let acc = ''; for (const s of out) { acc += s; if (acc.trim().length > minLen || final) { this.enq(acc); acc = ''; } } if (acc.trim()) this.spoken -= acc.length;
  },
  enqDevice(text) { const m = P.settings.voiceMode; P.settings.voiceMode = 'device'; try { this.enq(text, true); } finally { P.settings.voiceMode = m; } },
  enq(raw, isText) {
    const text = isText ? raw : speakable(raw); if (!text) return;
    const s = P?.settings || defSettings(), v = pickVoice(), key = v?.name || 'default', g = this.gen;
    if (s.voiceMode === 'mine' && MyVoice.ready) { this.mine(text); return; }
    if (s.voiceMode === 'mine' && P?.voice?.samples?.length && MyVoice.state !== 'error') {
      // never fall back to a robot voice: hold the words until your own voice is ready
      prepareMyVoice(); this.waiting.push(text); this.active++; setStatus('thinking'); setCap('Getting your voice ready…'); return;
    }
    if (!synth || !synth.getVoices().length) { this.fake(text); return; }
    const u = new SpeechSynthesisUtterance(text); u.rate = s.rate; u.pitch = s.pitch; if (v) { u.voice = v; u.lang = v.lang; }
    this.active++; let t0 = 0, safety = 0;
    const end = () => { clearTimeout(safety); if (g !== this.gen) return; if (t0) { const m = text.length / ((performance.now() - t0) / 1000); if (m > 4 && m < 40) this.cps[key] = (this.cps[key] || m) * 0.6 + m * 0.4; } this.active = Math.max(0, this.active - 1); if (!this.active) this.done(); };
    u.onstart = () => { if (g !== this.gen) return; t0 = performance.now(); head?.startSpeech(text, this.cps[key] || 14 * s.rate); if (head) head.state.speaking = true; setCap(text); setStatus('speaking'); safety = setTimeout(end, text.length / 5 * 1000 + 4000); };
    u.onboundary = e => { if (g === this.gen && e.name !== 'sentence') head?.syncChar(e.charIndex); };
    u.onend = end; u.onerror = end;
    synth.speak(u);
  },
  mine(text) {
    const g = this.gen; this.active++;
    if (status !== 'speaking') setStatus('thinking');
    MyVoice.say(text, {
      onStart: t => { if (g !== this.gen) return; if (head) { head.levelFn = () => MyVoice.level(); head.startSpeech(t, 14); head.state.speaking = true; } setCap(t); setStatus('speaking'); },
      onEnd: () => { if (g !== this.gen) return; this.active = Math.max(0, this.active - 1); if (!this.active) { if (head) head.levelFn = null; this.done(); const sl = MyVoice.slowness; if (sl > 1.4 && !this.warnedSlow) { this.warnedSlow = true; toast(`Heads up: your own voice runs on this device, and here it takes about ${sl.toFixed(1)} seconds to prepare each second of speech. It speeds up on a stronger computer, and short questions get the fastest answers.`, 9000); } } },
    });
  },
  waiting: [],
  flushWaiting() { const w = this.waiting.splice(0); if (!w.length) return; this.active = Math.max(0, this.active - w.length); const g = this.gen; for (const t of w) { if (g !== this.gen) return; if (MyVoice.ready) this.mine(t); else { P.settings.voiceMode === 'mine' && (P.settings._fallback = true); this.enqDevice(t); } } },
  fake(text) { this.active++; this.faking = (this.faking || 0) + 1; head?.startSpeech(text, 14); if (head) head.state.speaking = true; setCap(text); setStatus('speaking'); const g = this.gen; setTimeout(() => { this.faking--; if (g !== this.gen) return; this.active--; if (!this.active) this.done(); }, text.length / 14 * 1000); },
  done() { head && (head.state.speaking = false, head.endSpeech()); setCap(''); if (status === 'speaking') setStatus('idle'); this.idle.forEach(f => f()); },
};
setInterval(() => { if (!synth || !Speech.active || Speech.faking || (P?.settings.voiceMode === 'mine' && MyVoice.ready)) return; if (synth.speaking || synth.pending) { Speech.quiet = 0; return; } if (++Speech.quiet >= 3) { Speech.quiet = 0; Speech.active = 0; Speech.done(); } }, 1000);
synth && (synth.onvoiceschanged = () => { if (cur === 'customize') renderCustomize(); });

/* ---------- my cloned voice ---------- */
async function voiceBlobs() { const out = []; for (const k of P?.voice?.samples || []) { const b = await DB.get(k); if (b) out.push(b); } return out; }
async function prepareMyVoice() {
  if (!P?.voice?.samples?.length || MyVoice.ready || MyVoice._preparing) return;
  try {
    const key = P.id + ':' + (P.voice.created || 0), saved = P.voice.embedding || null;
    const emb = await MyVoice.prepare({ blobs: saved ? [] : await voiceBlobs(), embedding: saved, key });
    if (!saved && emb) { P.voice.embedding = emb; saveP(); }
  } catch (e) { console.warn(e); }
}
MyVoice.onChange(v => {
  if (v.state === 'ready' || v.state === 'error') Speech.flushWaiting();
  const h = $('#voiceStatus'); if (!h) return;
  h.textContent = v.state === 'loading' ? `Loading your voice… ${v.progress}% (one-time download, about 165 MB)` : v.state === 'cloning' ? 'Cloning your voice…' : v.state === 'error' ? 'Your voice could not load: ' + v.error + ' Using a standard voice for now.' : '';
  h.hidden = !h.textContent;
});

/* ---------- face-to-face conversation: always listening between turns ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const Convo = { on: false, rec: null, fin: '', mid: '', timer: 0, committed: false,
  start() {
    if (!SR) { toast('Talking out loud needs Chrome, Edge or Safari. You can type instead.'); return; }
    Speech.unlock(); this.on = true; this.ui(); Speech.stop(); this.listen();
  },
  stop() { this.on = false; clearTimeout(this.timer); try { this.rec?.abort(); } catch (e) {} this.rec = null; setYou(''); this.ui(); if (status === 'listening') setStatus('idle'); },
  ui() { if (server.provider === 'preview') { $('#talkBtn').hidden = true; $('#talkHint').textContent = 'Preview inside Claude: type to chat. Talking out loud works on your real site.'; return; } const b = $('#talkBtn'); b.classList.toggle('on', this.on); b.querySelector('span').textContent = this.on ? 'Listening — tap to stop' : 'Start talking'; $('#talkHint').textContent = this.on ? 'Just talk. Your twin answers when you pause. Tap your twin to interrupt it.' : SR ? 'Tap once and talk face to face — no typing needed.' : 'Voice needs Chrome, Edge or Safari. You can type instead.'; },
  listen() {
    if (!this.on || busy || Speech.active || this.rec) return;
    const r = new SR(); r.lang = navigator.language || 'en-US'; r.continuous = !isIOS; r.interimResults = true; this.rec = r; this.fin = ''; this.mid = ''; this.committed = false;
    r.onstart = () => setStatus('listening');
    r.onresult = e => {
      let mid = ''; for (let i = e.resultIndex; i < e.results.length; i++) { const x = e.results[i]; if (x.isFinal) this.fin += ' ' + x[0].transcript; else mid += x[0].transcript; }
      this.mid = mid; const t = (this.fin + ' ' + mid).trim(); setYou(t); if (head) head.nod = Math.min(1, head.nod + 0.15);
      clearTimeout(this.timer); this.timer = setTimeout(() => this.commit(), mid ? 1600 : 900);
    };
    r.onerror = e => { if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { this.stop(); toast('Microphone access is blocked. Allow the microphone for this site in your browser settings.'); } };
    r.onend = () => { this.rec = null; if (!this.committed && (this.fin + this.mid).trim() && this.on) { this.commit(); return; } if (this.on && !busy && !Speech.active) setTimeout(() => this.listen(), 250); else if (status === 'listening') setStatus('idle'); };
    try { r.start(); } catch (e) { this.rec = null; }
  },
  commit() { clearTimeout(this.timer); const t = (this.fin + ' ' + this.mid).trim(); this.fin = this.mid = ''; if (!t || this.committed) return; this.committed = true; try { this.rec?.stop(); } catch (e) {} setYou(''); send(t); },
  resume() { if (this.on && !busy && !Speech.active) setTimeout(() => this.listen(), 300); },
};
Speech.idle.push(() => Convo.resume());

/* ---------- status / captions ---------- */
let status = 'idle';
function setStatus(s) { status = s; if (head) { head.state.thinking = s === 'thinking'; head.state.listening = s === 'listening'; } const p = $('#pill'); if (p) { p.dataset.s = s; p.querySelector('span').textContent = { idle: 'Ready', listening: 'Listening…', thinking: 'Thinking…', speaking: 'Speaking' }[s]; } }
function setCap(t) { const e = $('#cap'); if (e) e.textContent = P?.settings.captions !== false ? t : ''; }
function setYou(t) { const e = $('#you'); if (e) e.textContent = t; }

/* ---------- routing ---------- */
const VIEWS = ['home', 'twin', 'study', 'history', 'customize', 'settings', 'create']; let cur = '';
function route() { const h = location.hash.slice(1); if (!P) { show('auth'); return; } show(VIEWS.includes(h) ? h : 'home'); }
function show(v) {
  if (cur === 'create' && v !== 'create') Wiz.leave();
  if (cur === 'twin' && v !== 'twin') Convo.stop();
  cur = v; $$('.view').forEach(e => e.hidden = e.id !== 'v-' + v); $('#top').hidden = v === 'auth'; $$('#nav a').forEach(a => a.classList.toggle('on', a.dataset.v === v));
  if (!['twin', 'create', 'home', 'study'].includes(v)) Speech.stop();
  ({ auth: renderAuth, home: renderHome, twin: renderChat, study: renderStudy, history: renderHistory, customize: renderCustomize, settings: renderSettings, create: () => Wiz.open() })[v]?.();
  mountHead({ auth: '#stage-auth', home: '#stage-home', twin: '#stage-twin' }[v]); window.scrollTo(0, 0);
}
addEventListener('hashchange', route);

/* ---------- auth ---------- */
async function renderAuth() { const list = await DB.get('profiles') || []; $('#plist').innerHTML = list.map(p => `<button type="button" data-id="${esc(p.id)}"><span class="av">${esc((p.name[0] || '?').toUpperCase())}</span><span><b>${esc(p.name)}</b><br><span class="mute small">Joined ${esc(new Date(p.created).toLocaleDateString())}</span></span></button>`).join(''); $('#plist-empty').hidden = list.length > 0; if (!list.length) authTab(true); }
function authTab(up) { $('#tab-up').classList.toggle('on', up); $('#tab-in').classList.toggle('on', !up); $('#f-up').hidden = !up; $('#f-in').hidden = up; }
$('#tab-up').onclick = () => authTab(true); $('#tab-in').onclick = () => authTab(false);
$('#f-up').onsubmit = async e => { e.preventDefault(); const name = $('#up-name').value.trim(); if (!name) return; const p = fixP({ id: uid(), name, created: Date.now(), twin: null, voice: null }); p.settings.twinName = $('#up-twin').value.trim() || name + ' AI'; const list = await DB.get('profiles') || []; list.push({ id: p.id, name, created: p.created }); await DB.set('profiles', list); await DB.set('p:' + p.id, p); $('#f-up').reset(); await login(p.id); location.hash = '#home'; route(); };
$('#plist').onclick = async e => { const b = e.target.closest('[data-id]'); if (!b) return; await login(b.dataset.id); location.hash = '#home'; route(); };
async function login(id) { const p = await DB.get('p:' + id); if (!p) return; P = fixP(p); lsSet('active', id); applyLook(); await head?.setScan(P.twin); $('#who').textContent = P.name; conv = null; }
$('#who').onclick = $('#s-out').onclick = () => { Speech.stop(); Convo.stop(); P = null; lsSet('active', null); head?.setScan(null); applyLook(); location.hash = ''; show('auth'); };

/* ---------- home ---------- */
function renderHome() {
  const s = P.settings, has = !!P.twin;
  $('#home-hi').textContent = 'Welcome back, ' + P.name;
  $('#home-h').textContent = has ? `${s.twinName || 'Your twin'} is ready.` : 'Create the AI version of you.';
  $('#home-p').textContent = has ? 'Talk face to face, have it teach you step by step, or get quizzed before a test.' : 'A 30-second live face scan turns your real face into a 3D twin that blinks, smiles and talks with your own expressions.';
  $('#home-create').textContent = has ? 'Rescan My AI' : 'Create My AI'; $('#home-create').className = has ? 'btn' : 'btn pri'; $('#home-talk').className = has ? 'btn pri' : 'btn';
  const it = [[has, 'Face scanned in 3D'], [!!P.voice, 'Voice trained'], [server.ok && server.hasKey, server.ok === null ? 'Connecting to the AI…' : 'AI brain connected'], [s.memory, 'Memory on']];
  $('#home-checks').innerHTML = it.map(([y, t]) => `<li><span class="dot ${y ? 'y' : ''}">${y ? '✓' : ''}</span>${esc(t)}</li>`).join('');
  const r = P.study.results; $('#st-chats').textContent = P.convos.length; $('#st-tests').textContent = r.length; $('#st-avg').textContent = r.length ? Math.round(r.reduce((a, x) => a + x.score / x.total, 0) / r.length * 100) + '%' : '–'; $('#st-cards').textContent = P.study.decks.reduce((a, d) => a + d.cards.filter(c => c.known).length, 0);
}

/* ---------- conversation ---------- */
let conv = null, busy = false, aborter = null, pending = null;
function renderChat() {
  if (!P) return; Convo.ui(); if (P.settings.voiceMode === 'mine') prepareMyVoice();
  $('#speakToggle').innerHTML = P.settings.autoSpeak ? '<svg class="i" viewBox="0 0 24 24"><path d="M11 5L6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13"/></svg>' : '<svg class="i" viewBox="0 0 24 24"><path d="M11 5L6 9H3v6h3l5 4zM22 9l-6 6M16 9l6 6"/></svg>';
  $('#chat-title').textContent = conv?.title || 'New conversation'; const box = $('#msgs');
  if (!conv || !conv.msgs.length) { const n = esc(P.settings.twinName || 'your twin'); box.innerHTML = `<div class="empty"><h3>Talk to ${n}</h3><p class="mute">${P.twin ? 'Press Start talking and just speak, like a video call.' : 'Create your twin first for your own 3D face. You can still talk now.'}</p><div class="sugs">${['Explain black holes simply', 'Teach me long division step by step', 'Quiz me on the water cycle', 'Help me plan a study schedule'].map(q => `<button type="button">${q}</button>`).join('')}</div>${P.twin ? '' : '<a class="btn pri" href="#create" style="margin-top:14px">Create My AI</a>'}</div>`; return; }
  box.innerHTML = conv.msgs.map((m, i) => msgHTML(m, i)).join(''); box.scrollTop = box.scrollHeight;
}
function msgHTML(m, i) { return `<div class="m ${m.role}${m.err ? ' err' : ''}" data-i="${i}">${m.img ? `<img src="${esc(m.img)}" alt="Attached photo">` : ''}${m.text ? fmt(m.text) : '<span class="typing"><i></i><i></i><i></i></span>'}${m.role === 'assistant' && m.text && !m.err ? `<br><button class="play" type="button" data-play="${i}"><svg class="i" viewBox="0 0 24 24" style="width:16px;height:16px"><path d="M11 5L6 9H3v6h3l5 4zM15.5 8.5a5 5 0 0 1 0 7"/></svg>Replay</button>` : ''}</div>`; }
function updMsg(i) { const el = $(`#msgs [data-i="${i}"]`); if (!el) { renderChat(); return; } el.outerHTML = msgHTML(conv.msgs[i], i); const b = $('#msgs'); b.scrollTop = b.scrollHeight; }
$('#msgs').onclick = e => { const s = e.target.closest('.sugs button'); if (s) { send(s.textContent); return; } const p = e.target.closest('[data-play]'); if (p) Speech.say(conv.msgs[+p.dataset.play].text); };
function sysPrompt() {
  const s = P.settings, tn = s.twinName || P.name + ' AI'; let mem = '';
  if (s.memory) { const past = P.convos.filter(c => c !== conv && c.msgs.length).slice(0, 8).map(c => `- ${new Date(c.updated).toDateString()}: "${c.title}" (${c.msgs.filter(m => m.role === 'user').slice(0, 3).map(m => m.text.slice(0, 110)).join(' / ')})`).join('\n'); const res = P.study.results.slice(-6).map(r => `- ${r.topic}: ${r.score}/${r.total}`).join('\n'); if (past) mem += `\nEarlier conversations with ${P.name}:\n${past}\n`; if (res) mem += `\nRecent practice test scores:\n${res}\n`; }
  return `You are ${tn}, the AI digital twin of ${P.name}. You appear on ${P.name}'s screen as a 3D version of their own face and you are talking with them face to face, out loud, in real time. Talk to ${P.name} directly and warmly, like a smarter version of themselves, but never claim to be a real human or invent memories you weren't given.
Personality: ${PERS[s.personality] || PERS.tutor}. Explanation level: ${s.level}.
This is a spoken conversation: reply the way a person talks, usually 1 to 4 short sentences${s.voiceMode === 'mine' ? ' (with your own cloned voice: always start with a very short first sentence of 2 to 5 words, like "Good question." or "Sure, here is how.", then at most 2 more short sentences, so you can start talking right away)' : ''}, and end with a question when it keeps things flowing. When teaching math or a process, go one small step at a time, write math simply (3x + 5 = 20, x^2), and check understanding before moving on. For homework, guide with hints before giving final answers unless asked directly. When quizzing, ask one question at a time and wait. No lists, tables, headings or emoji. If a photo is attached, read it carefully and refer to what you see.
Today is ${new Date().toDateString()}.${mem}`;
}
function buildMessages() {
  const ms = conv.msgs.filter(m => m.text && !m.err).slice(-30), out = [], last = ms[ms.length - 1];
  for (const m of ms) {
    let content = m.text;
    if (m === last && m.imgFull) content = [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: m.imgFull.split(',')[1] } }, { type: 'text', text: m.text }];
    else if (m.img) content += ' [photo shared earlier]';
    if (out.length && out[out.length - 1].role === m.role && typeof content === 'string' && typeof out[out.length - 1].content === 'string') out[out.length - 1].content += '\n\n' + content; else out.push({ role: m.role, content });
  }
  while (out.length && out[0].role !== 'user') out.shift(); return out;
}
async function send(text) {
  if (busy) return; text = (text ?? $('#msg').value).trim(); if (!text && !pending) return;
  if (cur !== 'twin') location.hash = '#twin';
  $('#msg').value = ''; autoGrow(); Speech.stop(); Speech.unlock();
  if (!conv) conv = { id: uid(), title: 'New conversation', created: Date.now(), updated: Date.now(), msgs: [] }; if (!P.convos.includes(conv)) P.convos.unshift(conv);
  const um = { role: 'user', text: text || 'Please look at this photo and help me with it.', t: Date.now() };
  if (pending) { um.img = pending.thumb; um.imgFull = pending.full; pending = null; $('#att').hidden = true; }
  conv.msgs.push(um); if (conv.title === 'New conversation') conv.title = um.text.slice(0, 60);
  const am = { role: 'assistant', text: '', t: Date.now() }; conv.msgs.push(am); const ai = conv.msgs.length - 1; renderChat();
  busy = true; setStatus('thinking'); Speech.begin(); const sg = Speech.gen; aborter = new AbortController();
  try {
    const r = await callAI({ system: sysPrompt(), messages: buildMessages(), tier: um.imgFull ? 'smart' : 'fast', maxTokens: 900, signal: aborter.signal, onText: t => { am.text = t; updMsg(ai); if (status === 'thinking') setStatus('idle'); if (Speech.gen === sg) Speech.push(t, false); } });
    am.text = r || am.text; updMsg(ai); if (Speech.gen === sg) Speech.push(am.text, true);
  } catch (e) { am.err = true; am.text = am.text || aiError(e); updMsg(ai); if (e?.name !== 'AbortError') Speech.say(am.text); }
  delete um.imgFull; busy = false; if (status === 'thinking') setStatus('idle'); conv.updated = Date.now(); saveP();
  if (!Speech.active) Convo.resume();
}
$('#composer').onsubmit = e => { e.preventDefault(); send(); };
const autoGrow = () => { const t = $('#msg'); t.style.height = 'auto'; t.style.height = Math.min(140, t.scrollHeight) + 'px'; };
$('#msg').addEventListener('input', autoGrow);
$('#msg').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
$('#talkBtn').onclick = () => Convo.on ? Convo.stop() : Convo.start();
$('#stopBtn').onclick = () => { Speech.stop(); aborter?.abort(); Convo.stop(); };
$('#stage-twin').onclick = () => { if (Speech.active || busy) { Speech.stop(); Convo.resume(); } };
$('#speakToggle').onclick = () => { P.settings.autoSpeak = !P.settings.autoSpeak; if (!P.settings.autoSpeak) Speech.stop(); saveP(); renderChat(); };
$('#newChat').onclick = () => { Speech.stop(); conv = null; renderChat(); };
$('#attachBtn').onclick = () => $('#attachFile').click();
$('#attachFile').onchange = async e => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; pending = { full: await fileToData(f, 1600), thumb: await fileToData(f, 360) }; $('#att-img').src = pending.thumb; $('#att').hidden = false; };
$('#att-x').onclick = () => { pending = null; $('#att').hidden = true; };

/* ---------- media helpers ---------- */
async function fileToData(file, max, q = 0.86) { const url = URL.createObjectURL(file); try { const im = new Image(); im.src = url; await im.decode(); const sc = Math.min(1, max / Math.max(im.naturalWidth, im.naturalHeight)), c = document.createElement('canvas'); c.width = Math.round(im.naturalWidth * sc); c.height = Math.round(im.naturalHeight * sc); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', q); } finally { URL.revokeObjectURL(url); } }
async function analyzeAudio(blob) {
  const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null; const ac = new AC();
  try {
    const buf = await ac.decodeAudioData(await blob.arrayBuffer()); const sr0 = buf.sampleRate, raw = buf.getChannelData(0), dec = Math.max(1, Math.round(sr0 / 11025)), sr = sr0 / dec, n = Math.min(Math.floor(raw.length / dec), Math.floor(sr * 120)), a = new Float32Array(n); for (let i = 0; i < n; i++) a[i] = raw[i * dec];
    const F = 512, fr = []; let mx = 0; for (let i = 0; i + F < n; i += F) { let e = 0; for (let j = 0; j < F; j++) e += a[i + j] * a[i + j]; e = Math.sqrt(e / F); fr.push([i, e]); if (e > mx) mx = e; }
    const thr = Math.max(0.008, mx * 0.16), lo = Math.floor(sr / 400), hi = Math.ceil(sr / 70), ps = []; let voiced = 0;
    for (const [i, e] of fr) { if (e < thr) continue; voiced++; if (ps.length > 500) continue; let best = 0, bl = 0; for (let l = lo; l <= hi; l++) { let s = 0, n1 = 0, n2 = 0; for (let j = 0; j < F - l; j++) { s += a[i + j] * a[i + j + l]; n1 += a[i + j] * a[i + j]; n2 += a[i + j + l] * a[i + j + l]; } const r = s / Math.sqrt(n1 * n2 + 1e-9); if (r > best) { best = r; bl = l; } } if (best > 0.55 && bl) ps.push(sr / bl); }
    ps.sort((x, y) => x - y); return { pitch: ps.length ? Math.round(ps[ps.length >> 1]) : 0, dur: buf.duration, voiced: voiced * F / sr };
  } catch (e) { return null; } finally { ac.close?.(); }
}

/* ---------- create: live 3D scan + voice training ---------- */
const PROMPTS = [['s1', 'Sentence', 'The quick brown fox jumps over the lazy dog near the quiet riverbank.'], ['s2', 'Sentence', 'I love learning new things, especially when someone explains them clearly.'], ['num', 'Numbers', 'Seven, twenty-three, one hundred and five, four thousand, and nine point five.'], ['q', 'Question', 'What time does the library open on Saturday morning?'], ['st', 'Statement', 'Tomorrow I am going to finish my project and celebrate with my friends.'], ['free', 'Speak naturally', 'Talk for a minute or two about anything: your day, your hobbies, or what you want to learn.']];
const WSTEPS = [['consent', 'Consent'], ['scan', 'Live face scan'], ['preview', 'Meet your twin'], ['voice', 'Voice training'], ['pick', 'Choose voice']];
let scanMod = null; const loadScanMod = () => scanMod ??= import('./scan.js');
const Wiz = { st: null, scanner: null, rec: null,
  open() { if (!this.st || this.st.doneAt) this.st = { step: 'consent', scan: null, vres: {}, audio: {}, consentF: false, consentV: false }; this.render(); loadScanMod(); },
  leave() { this.scanner?.stop(); this.scanner = null; this.stopRec(); },
  go(step) { this.leave(); this.st.step = step; this.render(); window.scrollTo(0, 0); },
  render() { const i = WSTEPS.findIndex(s => s[0] === this.st.step); $('#wsteps').innerHTML = WSTEPS.map((s, k) => `<span class="${k === i ? 'on' : k < i ? 'done' : ''}">${k + 1}. ${s[1]}</span>`).join(''); this['r_' + this.st.step](); },
  r_consent() {
    $('#wbody').innerHTML = `<h2>Before we scan your face</h2><p class="mute">Your twin is built from a live scan of your face and a few voice recordings. Here's what happens with them:</p><ul class="checks"><li><span class="dot y">✓</span>The scan and recordings are stored only in this browser, on this device.</li><li><span class="dot y">✓</span>They are never uploaded or sent to the AI.</li><li><span class="dot y">✓</span>You can delete them any time in Settings.</li></ul><label class="tog" style="margin-top:18px"><span><b>I am the person being scanned</b>, and I agree to my face being scanned to create my own digital twin.</span><input type="checkbox" id="w-cf"></label><div class="row" style="margin-top:18px"><button class="btn pri" id="w-next" disabled>Start face scan</button><a class="btn" href="#home">Not now</a></div>`;
    $('#w-cf').onchange = e => { $('#w-next').disabled = !e.target.checked; }; $('#w-next').onclick = () => { this.st.consentF = true; this.go('scan'); };
  },
  async r_scan() {
    const m = await loadScanMod();
    $('#wbody').innerHTML = `<div class="wizgrid"><div class="cam"><video id="vid" playsinline muted></video><canvas id="ov"></canvas><div class="oval"></div><div class="camstat" id="camstat">Press Start scan</div></div>
    <div><h2>Live face scan</h2><p class="mute">Hold your phone at eye level in good, even light. Your twin talks you through each pose out loud. Relax between poses, then make the face until the bar fills up and hold it. If a pose won't register, make the face and tap <b>Capture now</b>. These poses become your twin's real expressions, and the \"ahh\" pose gives it your real teeth.</p>
    <ul class="plist2" id="plist2">${m.STEPS.map((s, i) => `<li data-i="${i}"><span class="dot"></span>${esc(s.t)}</li>`).join('')}</ul>
    <div class="row"><button class="btn pri" id="sc-go" type="button">Start scan</button><button class="btn" id="sc-skip" type="button" hidden>Capture now</button><button class="btn" id="sc-re" type="button" hidden>Restart</button></div>
    <p class="small mute" style="margin-top:16px">No camera? <label style="text-decoration:underline;cursor:pointer">Use a front-facing photo instead<input type="file" id="sc-photo" accept="image/*" hidden></label> (expressions will be estimated).</p></div></div>`;
    const stat = t => $('#camstat').textContent = t;
    const mark = i => $$('#plist2 li').forEach(li => { const k = +li.dataset.i; li.className = k < i ? 'done' : k === i ? 'cur' : ''; li.querySelector('.dot').className = 'dot' + (k < i ? ' y' : ''); li.querySelector('.dot').textContent = k < i ? '✓' : ''; });
    const build = async (fn) => { stat('Building your 3D twin…'); try { this.st.scan = await fn(); this.go('preview'); } catch (e) { stat(e.message || 'Could not build your twin. Try again.'); } };
    $('#sc-go').onclick = async () => {
      Speech.unlock(); $('#sc-go').hidden = true; $('#sc-skip').hidden = false; $('#sc-re').hidden = false;
      const sc = this.scanner = new m.Scanner({ video: $('#vid'), overlay: $('#ov'), accent: getComputedStyle(document.documentElement).getPropertyValue('--acc').trim(), onStatus: stat, onStep: i => { mark(i); $('#sc-skip').textContent = 'Capture now'; }, speak: t => { try { synth?.cancel(); const u = new SpeechSynthesisUtterance(t); const v = pickVoice(); if (v) u.voice = v; synth?.speak(u); } catch (e) {} } });
      sc.done = () => { const s = this.scanner; this.scanner = null; s.stream?.getTracks().forEach(t => t.stop()); build(() => s.build()); };
      try { await sc.start(); } catch (e) { stat(e.name === 'NotAllowedError' ? 'Camera access was blocked. Allow the camera for this site in your browser settings, then press Restart.' : 'Could not start the camera: ' + (e.message || e.name)); }
    };
    $('#sc-skip').onclick = () => this.scanner?.skip();
    $('#sc-re').onclick = () => this.go('scan');
    $('#sc-photo').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) { this.leave(); build(() => m.scanFromPhoto(f)); } };
  },
  async r_preview() {
    $('#wbody').innerHTML = `<div class="wizgrid"><div class="stage" id="stage-create"><div class="caption" id="cap"></div></div><div><h2>Say hi to yourself</h2><p class="mute">This is your 3D twin. It blinks, smiles and moves its lips using the expressions you just made, and turns its head in 3D. Press "Say hello" to hear it talk.</p><div class="row" style="margin:18px 0"><button class="btn pri" id="p-hi" type="button">Say hello</button><button class="btn" id="p-re" type="button">Rescan</button></div>
    <div class="row"><button class="btn pri" id="p-next" type="button">Next: train my voice</button>${P.voice ? '<button class="btn" id="p-save" type="button">Save and keep my current voice</button>' : ''}</div></div></div>`;
    await head?.setScan(this.st.scan); mountHead('#stage-create');
    $('#p-hi').onclick = () => Speech.say(`Hey ${P.name}! It's me, well, the 3D AI version of you. Pretty wild, right? Let's finish setting me up.`);
    $('#p-re').onclick = () => this.go('scan'); $('#p-next').onclick = () => this.go('voice'); $('#p-save') && ($('#p-save').onclick = () => this.finish(false));
  },
  r_voice() {
    const st = this.st, can = !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);
    $('#wbody').innerHTML = `<h2>Train your twin's voice</h2><p class="mute">Read each line out loud at your normal pace, in a quiet room. Your twin uses these recordings to <b>clone your own voice</b>, so it talks like you. The \"Speak naturally\" one helps the most.</p>
    <label class="tog"><span><b>I agree</b> to my voice recordings being stored on this device and used to clone my own voice for my twin. They never leave this device.</span><input type="checkbox" id="v-c" ${st.consentV ? 'checked' : ''}></label>
    ${can ? '' : '<p class="mute">Recording is not supported in this browser, so you can skip this step.</p>'}
    <div id="vlist" style="margin-top:16px" ${st.consentV && can ? '' : 'hidden'}>${PROMPTS.map(([k, t, s]) => `<div class="vp" data-k="${k}"><span class="tag">${t}</span><div class="script">${esc(s)}</div><div class="row"><button class="btn pri" type="button" data-rec="${k}">Record</button></div><div class="lvl" hidden><i></i></div><p class="small mute" data-res="${k}" style="margin:8px 0 0">${this.resText(k)}</p></div>`).join('')}</div>
    <div class="row" style="margin-top:12px"><button class="btn" id="v-back" type="button">Back</button><button class="btn pri" id="v-next" type="button">Choose my voice</button><button class="btn" id="v-skip" type="button">Skip for now</button></div>`;
    $('#v-c').onchange = e => { st.consentV = e.target.checked; $('#vlist').hidden = !st.consentV || !can; };
    $('#vlist').onclick = e => { const b = e.target.closest('[data-rec]'); if (b) this.toggleRec(b.dataset.rec, b); };
    $('#v-back').onclick = () => this.go('preview'); $('#v-next').onclick = () => { if (!Object.keys(st.vres).length) { toast('Record at least one line first, or skip for now.'); return; } this.go('pick'); }; $('#v-skip').onclick = () => { st.vres = {}; st.audio = {}; this.go('pick'); };
  },
  stopRec() { const r = this.rec; if (!r) return; this.rec = null; cancelAnimationFrame(r.raf); try { r.mr.state !== 'inactive' && r.mr.stop(); } catch (e) {} },
  async toggleRec(k, b) {
    if (this.rec) { const same = this.rec.k === k; this.rec.mr.stop(); if (same) return; }
    const box = b.closest('.vp'), lvl = box.querySelector('.lvl'), out = box.querySelector('[data-res]');
    let stream; try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } }); } catch (e) { toast('Microphone access was blocked. Allow it in your browser settings.'); return; }
    const mr = new MediaRecorder(stream), chunks = [], AC = window.AudioContext || window.webkitAudioContext, ac = new AC(), an = ac.createAnalyser(); an.fftSize = 512; ac.createMediaStreamSource(stream).connect(an); const data = new Uint8Array(an.fftSize);
    const r = this.rec = { k, mr, raf: 0 }; const t0 = performance.now();
    const meter = () => { an.getByteTimeDomainData(data); let m = 0; for (const v of data) m = Math.max(m, Math.abs(v - 128)); lvl.firstChild.style.width = Math.min(100, m / 1.2) + '%'; out.textContent = 'Recording… ' + Math.round((performance.now() - t0) / 1000) + 's'; r.raf = requestAnimationFrame(meter); }; meter();
    mr.ondataavailable = e => e.data.size && chunks.push(e.data);
    mr.onstop = async () => { cancelAnimationFrame(r.raf); stream.getTracks().forEach(t => t.stop()); ac.close?.(); if (this.rec === r) this.rec = null; b.textContent = 'Record again'; b.classList.remove('on'); lvl.hidden = true;
      const blob = new Blob(chunks, { type: mr.mimeType || 'audio/webm' }); out.textContent = 'Analyzing…'; const a = await analyzeAudio(blob); this.st.audio[k] = blob;
      const script = PROMPTS.find(p => p[0] === k)[2], res = { secs: Math.round((performance.now() - t0) / 1000) };
      if (a) { res.pitch = a.pitch; if (k !== 'free' && a.voiced > 0.6) res.wpm = Math.round(words(script).length / (a.voiced * 1.12) * 60); }
      this.st.vres[k] = res; out.innerHTML = this.resText(k) || 'Saved.'; };
    mr.start(); b.textContent = 'Stop'; b.classList.add('on'); lvl.hidden = false;
  },
  resText(k) { const r = this.st.vres[k]; if (!r) return ''; const bits = []; if (r.wpm) bits.push(`<b>${r.wpm}</b> words per minute`); if (r.pitch) bits.push(`pitch about <b>${r.pitch} Hz</b>`); if (r.secs) bits.push(`${r.secs}s`); return '✓ ' + bits.join(' · '); },
  summary() { const v = Object.values(this.st.vres), wp = v.filter(x => x.wpm).map(x => x.wpm), pi = v.filter(x => x.pitch).map(x => x.pitch); const wpm = wp.length ? Math.round(wp.reduce((a, b) => a + b) / wp.length) : 0, pitch = pi.length ? Math.round(pi.reduce((a, b) => a + b) / pi.length) : 0; return { wpm, pitch, rate: wpm ? +clamp(wpm / 160, 0.75, 1.4).toFixed(2) : 1, vpitch: pitch ? +clamp(1 + (pitch - 165) / 320, 0.75, 1.3).toFixed(2) : 1 }; },
  r_pick() {
    const st = this.st, sm = this.summary(), vs = voiceList(), hasRec = Object.keys(st.audio).length > 0;
    st.voice ??= hasRec ? '__mine__' : (P.settings.voice || vs[0]?.name || '');
    const mineOn = st.voice === '__mine__', mv = MyVoice;
    const mineStatus = mv.state === 'loading' ? `Downloading the voice engine… ${mv.progress}%` : mv.state === 'cloning' ? 'Cloning your voice from your recordings…' : mv.state === 'error' ? 'Could not build it: ' + esc(mv.error) : mv.ready && st.cloned ? (mv.slowness ? `Ready. On this device it takes about ${mv.slowness.toFixed(1)} s to prepare each second of speech, so replies start slower.` : 'Ready. This is your own voice.') : 'Building your voice from your recordings… Free, runs on your device. One-time download of about 165 MB (use Wi-Fi).';
    $('#wbody').innerHTML = `<h2>Choose your twin's voice</h2>${sm.wpm || sm.pitch ? `<p>Your voice profile: ${sm.wpm ? `you speak about <b>${sm.wpm} words per minute</b>` : ''}${sm.pitch ? `${sm.wpm ? ', and ' : ''}your pitch is about <b>${sm.pitch} Hz</b>` : ''}.</p>` : ''}
    ${hasRec ? `<div class="hitem" style="border-color:${mineOn ? 'var(--acc)' : 'var(--line)'};margin-bottom:14px"><div class="body"><b>My own voice (cloned) · recommended</b><span class="mute small" id="mine-st">${mineStatus}</span></div><button class="btn" type="button" data-mine="play">${mv.ready && st.cloned ? 'Play' : 'Build and play'}</button><button class="btn ${mineOn ? 'pri' : ''}" type="button" data-mine="pick">${mineOn ? 'Chosen' : 'Choose'}</button></div>` : '<p class="mute">Record at least one line in voice training to clone your own voice.</p>'}
    <p class="mute small">${hasRec ? 'Or use' : 'Pick'} a standard voice set to your pace:</p>
    ${vs.length ? `<div class="list">${vs.slice(0, 10).map(v => `<div class="hitem"><div class="body"><b>${esc(v.name)}</b><span class="mute small">${esc(v.lang)}</span></div><button class="btn" type="button" data-play="${esc(v.name)}">Play</button><button class="btn ${st.voice === v.name ? 'pri' : ''}" type="button" data-pick="${esc(v.name)}">${st.voice === v.name ? 'Chosen' : 'Choose'}</button></div>`).join('')}</div>` : '<p class="mute">This browser has no built-in voices.</p>'}
    <div class="row" style="margin-top:20px"><button class="btn" id="pk-back" type="button">Back</button><button class="btn pri" id="pk-save" type="button">Save my twin</button></div>`;
    const sample = `Hi ${P.name}, this is how I'll sound. Ask me anything, and I'll explain it step by step.`;
    const withSettings = (o, fn) => { const old = { ...P.settings }; Object.assign(P.settings, o); try { fn(); } finally { Object.assign(P.settings, { voiceMode: old.voiceMode, voice: old.voice, rate: old.rate, pitch: old.pitch }); } };
    const buildMine = async () => {
      if (this.building) return; this.building = true; MyVoice.resume();
      const off = MyVoice.onChange(() => { const e = $('#mine-st'); if (e) e.textContent = MyVoice.state === 'loading' ? `Downloading the voice engine… ${MyVoice.progress}%` : MyVoice.state === 'cloning' ? 'Cloning your voice from your recordings…' : MyVoice.state === 'error' ? 'Could not build it: ' + MyVoice.error : 'Ready. This is your own voice.'; });
      try { const order = ['free', 's1', 's2', 'st', 'q', 'num']; const blobs = order.filter(k => st.audio[k]).map(k => st.audio[k]); st.embedding = await MyVoice.prepare({ blobs, key: 'wiz:' + Date.now() }); st.cloned = true; } catch (e) { toast(MyVoice.error || 'Could not clone your voice on this device.'); } finally { off(); this.building = false; }
      if (st.step === 'pick') this.r_pick(); return st.cloned;
    };
    $('#wbody').onclick = async e => {
      const m = e.target.closest('[data-mine]'), p = e.target.closest('[data-play]'), c = e.target.closest('[data-pick]');
      if (m) { if (m.dataset.mine === 'pick') { st.voice = '__mine__'; this.r_pick(); } if (!(MyVoice.ready && st.cloned) && !(await buildMine())) return; withSettings({ voiceMode: 'mine' }, () => Speech.say(sample)); return; }
      if (p || c) { const name = (p || c).dataset.play || c.dataset.pick; withSettings({ voiceMode: 'device', voice: name, rate: sm.rate, pitch: sm.vpitch }, () => Speech.say(sample)); }
      if (c) { st.voice = c.dataset.pick; this.r_pick(); }
    };
    if (hasRec && !st.cloned && !this.building && MyVoice.state !== 'error') buildMine();
    $('#pk-back').onclick = () => this.go('voice'); $('#pk-save').onclick = () => this.finish(true);
  },
  async finish(withVoice) {
    const st = this.st; $('#wbody').onclick = null; if (st.scan) P.twin = st.scan;
    if (withVoice) { const sm = this.summary();
      if (Object.keys(st.audio).length) { for (const k of P.voice?.samples || []) await DB.del(k); const keys = []; for (const [k, b] of Object.entries(st.audio)) { const key = 'a:' + P.id + ':' + k; await DB.set(key, b); keys.push(key); } P.voice = { wpm: sm.wpm, pitch: sm.pitch, results: st.vres, samples: keys, created: Date.now() }; }
      const mine = st.voice === '__mine__' && P.voice?.samples?.length;
      Object.assign(P.settings, { voiceMode: mine ? 'mine' : 'device', voice: mine ? P.settings.voice : (st.voice || P.settings.voice), rate: sm.rate, pitch: sm.vpitch });
      if (mine && st.embedding) P.voice.embedding = st.embedding;
      if (mine && MyVoice.ready && st.cloned) MyVoice.voiceKey = P.id + ':' + (P.voice.created || 0); }
    await DB.set('p:' + P.id, P); st.doneAt = Date.now(); await head?.setScan(P.twin); location.hash = '#twin';
    setTimeout(() => Speech.say(`Hey ${P.name}! It's me, the AI version of you. Tap start talking, and let's chat.`), 400);
  },
};

/* ---------- study ---------- */
let stab = 'mat', test = null, deck = null, ci = 0;
$('#study-tabs').onclick = e => { const b = e.target.closest('[data-t]'); if (b) { stab = b.dataset.t; renderStudy(); } };
function renderStudy() { $$('#study-tabs button').forEach(b => b.classList.toggle('on', b.dataset.t === stab)); ['mat', 'test', 'cards', 'prog'].forEach(t => $('#st-' + t).hidden = t !== stab); ({ mat: renderMats, test: renderTest, cards: renderCards, prog: renderProg })[stab](); }
function renderMats() { const L = P.study.materials; $('#matList').innerHTML = L.length ? L.map(m => `<div class="mat" data-id="${esc(m.id)}"><div class="th" style="${m.img ? `background-image:url('${m.img}')` : ''}">${m.img ? '' : m.kind === 'topic' ? 'TOPIC' : m.kind === 'pdf' ? 'PDF' : 'TEXT'}</div><div class="body"><b>${esc(m.name)}</b><div class="mute small">${m.kind === 'image' ? 'Photo' : m.kind === 'topic' ? 'Topic' : (m.text || '').length.toLocaleString() + ' characters'} · ${esc(new Date(m.created).toLocaleDateString())}</div><div class="acts"><button class="btn pri" data-a="explain" type="button">Teach me with my twin</button><button class="btn" data-a="test" type="button">Practice test</button><button class="btn" data-a="cards" type="button">Flashcards</button><button class="btn" data-a="quiz" type="button">Quiz me out loud</button><button class="btn danger" data-a="del" type="button">Delete</button></div></div></div>`).join('') : '<p class="mute">Nothing here yet. Upload a worksheet, paste notes or add a topic.</p>'; }
async function addFiles(files) { for (const f of files) { const name = f.name.replace(/\.[^.]+$/, '') || 'Untitled'; try { if (f.type.startsWith('image/')) P.study.materials.unshift({ id: uid(), name, kind: 'image', img: await fileToData(f, 1600, 0.85), created: Date.now() }); else if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) { $('#genStatus').textContent = 'Reading ' + f.name + '…'; const text = await pdfText(f); if (!text.trim()) { toast('That PDF has no readable text. Try a photo of the page instead.'); continue; } P.study.materials.unshift({ id: uid(), name, kind: 'pdf', text: text.slice(0, 20000), created: Date.now() }); } else P.study.materials.unshift({ id: uid(), name, kind: 'text', text: (await f.text()).slice(0, 20000), created: Date.now() }); } catch (e) { toast('Could not read ' + f.name); } } $('#genStatus').textContent = ''; saveP(); renderMats(); }
const loadScript = src => new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
async function pdfText(f) { const B = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/'; if (!window.pdfjsLib) await loadScript(B + 'pdf.min.js'); const lib = window.pdfjsLib; lib.GlobalWorkerOptions.workerSrc = B + 'pdf.worker.min.js'; const doc = await lib.getDocument({ data: new Uint8Array(await f.arrayBuffer()), isEvalSupported: false }).promise; let out = ''; for (let i = 1; i <= Math.min(doc.numPages, 30); i++) { const c = await (await doc.getPage(i)).getTextContent(); out += c.items.map(t => t.str).join(' ') + '\n\n'; } return out; }
$('#upFiles').onchange = e => { addFiles([...e.target.files]); e.target.value = ''; };
const drop = $('#drop'); drop.ondragover = e => { e.preventDefault(); drop.classList.add('over'); }; drop.ondragleave = () => drop.classList.remove('over'); drop.ondrop = e => { e.preventDefault(); drop.classList.remove('over'); addFiles([...e.dataTransfer.files]); };
$('#addPaste').onclick = () => { const t = $('#pasteText').value.trim(); if (!t) return; P.study.materials.unshift({ id: uid(), name: $('#pasteName').value.trim() || t.slice(0, 40), kind: 'text', text: t.slice(0, 20000), created: Date.now() }); $('#pasteText').value = ''; $('#pasteName').value = ''; saveP(); renderMats(); };
$('#addTopic').onclick = () => { const t = $('#topicIn').value.trim(); if (!t) return; P.study.materials.unshift({ id: uid(), name: t, kind: 'topic', text: 'Topic: ' + t, created: Date.now() }); $('#topicIn').value = ''; saveP(); renderMats(); };
function toTwin(prompt, img) { conv = null; if (img) { pending = { full: img, thumb: img }; $('#att-img').src = img; $('#att').hidden = false; } location.hash = '#twin'; setTimeout(() => send(prompt), 80); }
$('#matList').onclick = async e => {
  const b = e.target.closest('[data-a]'); if (!b) return; const m = P.study.materials.find(x => x.id === b.closest('[data-id]').dataset.id); if (!m) return; const a = b.dataset.a;
  if (a === 'del') { if (await ask('Delete material?', `"${m.name}" will be removed.`)) { P.study.materials = P.study.materials.filter(x => x !== m); saveP(); renderMats(); } return; }
  const body = m.kind === 'image' ? ' It is in the attached photo.' : '\n\n' + m.text.slice(0, 8000);
  if (a === 'explain') return toTwin('Teach me this step by step. Start with the big idea, then go one small step at a time and check I understand before moving on.' + body, m.img);
  if (a === 'quiz') return toTwin("Quiz me out loud on this. Ask one question at a time, wait for my answer, tell me if I'm right and why, then ask the next. Keep score and tell me my total after 5 questions." + body, m.img);
  gen(m, a);
};
async function gen(m, kind) {
  const n = +$('#optN').value, d = $('#optD').value, st = $('#genStatus'); st.textContent = (kind === 'test' ? 'Writing your practice test' : 'Making your flashcards') + ' from "' + m.name + '"…'; $$('#matList .btn').forEach(b => b.disabled = true);
  const src = m.kind === 'image' ? 'The study material is in the attached image.' : 'STUDY MATERIAL:\n' + m.text.slice(0, 15000);
  const prompt = kind === 'test' ? `You are an expert teacher writing a practice test.\n${src}\n\nWrite ${n} multiple-choice questions at ${d} difficulty that check real understanding, not trivia. Each has exactly 4 choices with one correct answer. Give a short explanation that teaches why the answer is right.\nReturn JSON: {"title":string,"topic":string,"questions":[{"q":string,"choices":[string,string,string,string],"answer":number 0-3,"explain":string}]}` : `You are an expert teacher making flashcards.\n${src}\n\nMake ${Math.max(n, 8)} flashcards at ${d} difficulty covering the most important ideas, terms and facts. Fronts are short questions or terms; backs are clear, short answers.\nReturn JSON: {"title":string,"topic":string,"cards":[{"front":string,"back":string}]}`;
  try {
    const v = await callJSON(prompt, m.img ? [m.img] : []);
    if (kind === 'test') { const qs = (v?.questions || []).filter(q => q && q.q && Array.isArray(q.choices) && q.choices.length >= 2 && Number.isInteger(+q.answer) && +q.answer < q.choices.length); if (!qs.length) throw new Error('empty'); test = { title: String(v.title || m.name), topic: String(v.topic || m.name), qs: qs.map(q => ({ q: String(q.q), choices: q.choices.map(String), answer: +q.answer, explain: String(q.explain || '') })), i: 0, picks: [] }; stab = 'test'; }
    else { const cs = (v?.cards || []).filter(c => c && c.front && c.back); if (!cs.length) throw new Error('empty'); const dk = { id: uid(), title: String(v.title || m.name), topic: String(v.topic || m.name), cards: cs.map(c => ({ f: String(c.front), b: String(c.back), known: false })), created: Date.now() }; P.study.decks.unshift(dk); deck = dk; ci = 0; saveP(); stab = 'cards'; }
    st.textContent = ''; renderStudy();
  } catch (e) { st.textContent = e?.code ? aiError(e) : 'Could not generate that. Try again or use a clearer photo.'; }
  $$('#matList .btn').forEach(b => b.disabled = false);
}
function renderTest() {
  const el = $('#st-test'); if (!test) { el.innerHTML = '<div class="glass qcard"><h3>No practice test yet</h3><p class="mute">Go to Materials and press "Practice test" on any worksheet, PDF, photo or topic.</p></div>'; return; }
  const t = test;
  if (t.i >= t.qs.length) {
    const sc = t.picks.filter((p, i) => p === t.qs[i].answer).length, pc = Math.round(sc / t.qs.length * 100), missed = t.qs.filter((q, i) => t.picks[i] !== q.answer);
    el.innerHTML = `<div class="glass qcard" style="text-align:center"><p class="mute">${esc(t.title)}</p><h1>${sc} / ${t.qs.length}</h1><div class="bar" style="max-width:360px;margin:10px auto 16px"><i style="width:${pc}%"></i></div><p>${pc >= 90 ? 'Outstanding — you really know this.' : pc >= 70 ? "Solid work. A little review and you've got it." : pc >= 50 ? "Getting there. Let's go over what you missed." : 'Good start. Your twin can walk you through it.'}</p><div class="row" style="justify-content:center">${missed.length ? '<button class="btn pri" id="t-review" type="button">Review mistakes with my twin</button>' : ''}<button class="btn" id="t-again" type="button">Retake</button><button class="btn" id="t-new" type="button">Back to materials</button></div></div>`;
    $('#t-review') && ($('#t-review').onclick = () => toTwin(`I just took a practice test on ${t.topic} and missed these. Walk me through them one at a time so I understand:\n\n` + missed.map(q => `- ${q.q} (correct: ${q.choices[q.answer]})`).join('\n')));
    $('#t-again').onclick = () => { t.i = 0; t.picks = []; t.saved = false; renderTest(); }; $('#t-new').onclick = () => { stab = 'mat'; renderStudy(); };
    if (!t.saved) { t.saved = true; P.study.results.push({ topic: t.topic, title: t.title, score: sc, total: t.qs.length, date: Date.now() }); saveP(); } return;
  }
  const q = t.qs[t.i], pk = t.picks[t.i];
  el.innerHTML = `<div class="glass qcard"><div class="row" style="justify-content:space-between;align-items:center"><span class="tag">${esc(t.topic)}</span><span class="mute small">Question ${t.i + 1} of ${t.qs.length}</span></div><div class="bar" style="margin:12px 0 18px"><i style="width:${t.i / t.qs.length * 100}%"></i></div><h3 style="font-size:21px">${esc(q.q)}</h3>${q.choices.map((c, i) => `<button class="choice ${pk != null ? (i === q.answer ? 'right' : i === pk ? 'wrong' : '') : ''}" data-c="${i}" type="button" ${pk != null ? 'disabled' : ''}>${esc(c)}</button>`).join('')}
  ${pk != null ? `<p style="margin-top:14px"><b>${pk === q.answer ? 'Correct!' : 'Not quite.'}</b> ${esc(q.explain)}</p>` : ''}
  <div class="row" style="margin-top:14px"><button class="btn" id="t-read" type="button">Read aloud</button>${pk != null ? `<button class="btn" id="t-ask" type="button">Ask my twin why</button><button class="btn pri" id="t-next" type="button">${t.i + 1 < t.qs.length ? 'Next question' : 'See my score'}</button>` : ''}</div></div>`;
  el.onclick = e => { const c = e.target.closest('[data-c]'); if (c && t.picks[t.i] == null) { t.picks[t.i] = +c.dataset.c; renderTest(); if (P.settings.autoSpeak) Speech.say((t.picks[t.i] === q.answer ? 'Correct! ' : 'Not quite. The answer is ' + q.choices[q.answer] + '. ') + q.explain); } };
  $('#t-read').onclick = () => Speech.say(q.q + ' ' + q.choices.map((c, i) => 'ABCD'[i] + ': ' + c + '.').join(' '));
  $('#t-next') && ($('#t-next').onclick = () => { Speech.stop(); t.i++; renderTest(); });
  $('#t-ask') && ($('#t-ask').onclick = () => toTwin(`Help me understand this question: "${q.q}" The choices were ${q.choices.map((c, i) => 'ABCD'[i] + ') ' + c).join('; ')}. The correct answer is "${q.choices[q.answer]}". ${pk !== q.answer ? `I picked "${q.choices[pk]}". Why was that wrong?` : 'Explain why in more depth.'}`));
}
function renderCards() {
  const el = $('#st-cards'), D = P.study.decks; if (!D.length) { el.innerHTML = '<div class="glass qcard"><h3>No flashcards yet</h3><p class="mute">Go to Materials and press "Flashcards" on any material.</p></div>'; return; }
  if (!deck || !D.includes(deck)) { deck = D[0]; ci = 0; } const c = deck.cards[ci], kn = deck.cards.filter(x => x.known).length;
  el.innerHTML = `<div class="row" style="margin-bottom:16px"><select class="inp" id="dk" style="max-width:420px;margin:0">${D.map(d => `<option value="${esc(d.id)}" ${d === deck ? 'selected' : ''}>${esc(d.title)} (${d.cards.length})</option>`).join('')}</select><button class="btn danger" id="dk-del" type="button">Delete deck</button></div>
  <p class="mute small" style="text-align:center">Card ${ci + 1} of ${deck.cards.length} · ${kn} mastered · tap the card to flip</p><div class="bar" style="max-width:640px;margin:0 auto 16px"><i style="width:${kn / deck.cards.length * 100}%"></i></div>
  <div class="flip" id="fl"><div class="in"><div class="glass fc">${esc(c.f)}</div><div class="glass fc bk">${esc(c.b)}</div></div></div>
  <div class="row" style="justify-content:center"><button class="btn" id="f-prev" type="button">Previous</button><button class="btn" id="f-say" type="button">Read aloud</button><button class="btn" id="f-again" type="button">Still learning</button><button class="btn pri" id="f-know" type="button">${c.known ? 'Mastered ✓' : 'Got it'}</button><button class="btn" id="f-next" type="button">Next</button><button class="btn" id="f-shuf" type="button">Shuffle</button></div>`;
  const fl = $('#fl'); fl.onclick = () => fl.classList.toggle('on'); const mv = k => { ci = (ci + k + deck.cards.length) % deck.cards.length; renderCards(); };
  $('#dk').onchange = e => { deck = D.find(d => d.id === e.target.value); ci = 0; renderCards(); }; $('#f-prev').onclick = () => mv(-1); $('#f-next').onclick = () => mv(1);
  $('#f-say').onclick = () => Speech.say(fl.classList.contains('on') ? c.b : c.f); $('#f-know').onclick = () => { c.known = true; saveP(); mv(1); }; $('#f-again').onclick = () => { c.known = false; saveP(); mv(1); };
  $('#f-shuf').onclick = () => { deck.cards.sort(() => Math.random() - 0.5); ci = 0; saveP(); renderCards(); };
  $('#dk-del').onclick = async () => { if (await ask('Delete deck?', `"${deck.title}" and its ${deck.cards.length} cards will be removed.`)) { P.study.decks = D.filter(d => d !== deck); deck = null; saveP(); renderCards(); } };
}
addEventListener('keydown', e => { if (cur !== 'study' || stab !== 'cards' || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return; if (e.key === 'ArrowRight') $('#f-next')?.click(); if (e.key === 'ArrowLeft') $('#f-prev')?.click(); if (e.key === ' ') { e.preventDefault(); $('#fl')?.click(); } });
function renderProg() {
  const R = P.study.results, D = P.study.decks, el = $('#st-prog'); const days = new Set([...R.map(r => dayKey(r.date)), ...P.convos.map(c => dayKey(c.updated))]); let streak = 0, t = Date.now(); while (days.has(dayKey(t))) { streak++; t -= 864e5; }
  const by = {}; R.forEach(r => { (by[r.topic] ??= []).push(r.score / r.total); }); const topics = Object.entries(by).map(([k, v]) => [k, Math.round(v.reduce((a, b) => a + b) / v.length * 100), v.length]).sort((a, b) => b[2] - a[2]);
  const avgp = R.length ? Math.round(R.reduce((a, r) => a + r.score / r.total, 0) / R.length * 100) : 0, cards = D.reduce((a, d) => a + d.cards.length, 0), kn = D.reduce((a, d) => a + d.cards.filter(c => c.known).length, 0);
  el.innerHTML = `<div class="cards" style="margin-bottom:18px"><div class="glass card"><div class="k">${R.length}</div><div class="mute">tests taken</div></div><div class="glass card"><div class="k">${R.length ? avgp + '%' : '–'}</div><div class="mute">average score</div></div><div class="glass card"><div class="k">${kn}/${cards}</div><div class="mute">flashcards mastered</div></div><div class="glass card"><div class="k">${streak} day${streak === 1 ? '' : 's'}</div><div class="mute">study streak</div></div></div>
  <div class="grid2"><div class="glass card"><h3>Score by topic</h3>${topics.length ? topics.map(([k, p, n]) => `<div class="prog-row"><span>${esc(k)} <span class="mute small">(${n})</span></span><div class="bar"><i style="width:${p}%"></i></div><b>${p}%</b></div>`).join('') : '<p class="mute">Take a practice test to see your scores here.</p>'}</div>
  <div class="glass card"><h3>Recent tests</h3>${R.length ? R.slice(-8).reverse().map(r => `<div class="prog-row"><span>${esc(r.title)}<br><span class="mute small">${esc(new Date(r.date).toLocaleDateString())}</span></span><div class="bar"><i style="width:${r.score / r.total * 100}%"></i></div><b>${r.score}/${r.total}</b></div>`).join('') : '<p class="mute">No tests yet.</p>'}</div></div>`;
}

/* ---------- history ---------- */
function renderHistory() { const q = $('#hSearch').value.trim().toLowerCase(); const L = P.convos.filter(c => !q || c.title.toLowerCase().includes(q) || c.msgs.some(m => m.text.toLowerCase().includes(q))); $('#hList').innerHTML = L.length ? L.map(c => `<div class="hitem" data-id="${esc(c.id)}"><div class="body"><b>${esc(c.title)}</b><span class="mute small">${esc(fmtDate(c.updated))} · ${c.msgs.length} messages</span></div><button class="btn" data-a="open" type="button">Open</button><button class="btn danger" data-a="del" type="button">Delete</button></div>`).join('') : `<p class="mute">${q ? 'No conversations match.' : 'No conversations yet. Talk to your twin and they will appear here.'}</p>`; }
$('#hSearch').oninput = renderHistory;
$('#hList').onclick = async e => { const b = e.target.closest('[data-a]'); if (!b) return; const c = P.convos.find(x => x.id === b.closest('[data-id]').dataset.id); if (!c) return; if (b.dataset.a === 'open') { conv = c; location.hash = '#twin'; } else if (await ask('Delete conversation?', `"${c.title}" will be gone for good.`)) { P.convos = P.convos.filter(x => x !== c); if (conv === c) conv = null; saveP(); renderHistory(); } };
$('#hClear').onclick = async () => { if (await ask('Delete all conversations?', 'Every conversation with your twin will be erased from this device.')) { P.convos = []; conv = null; saveP(); renderHistory(); } };

/* ---------- customize ---------- */
function renderCustomize() {
  const s = P.settings; $('#c-name').value = s.twinName; $('#c-pers').value = s.personality; $('#c-level').value = s.level; $('#c-holo').checked = s.holo;
  $('#c-acc').innerHTML = Object.entries(ACCENTS).map(([k, [a, b]]) => `<button type="button" data-k="${k}" aria-label="${k}" class="${s.accent === k ? 'on' : ''}" style="background:linear-gradient(135deg,${a},${b});color:${a}"></button>`).join('');
  $('#c-vinfo').textContent = P.voice ? `Matched to your recordings: ${P.voice.wpm ? P.voice.wpm + ' words per minute' : 'pace not measured'}${P.voice.pitch ? ', pitch about ' + P.voice.pitch + ' Hz' : ''}.` : 'Not trained yet. Retrain to match your speaking pace and pitch.';
  const vs = voiceList(), cv = pickVoice(), mine = s.voiceMode === 'mine'; $('#c-dev').innerHTML = (P.voice?.samples?.length ? `<option value="__mine__" ${mine ? 'selected' : ''}>My own voice (cloned, replies start slower)</option>` : '') + vs.map(v => `<option value="${esc(v.name)}" ${!mine && cv?.name === v.name ? 'selected' : ''}>${esc(v.name)}</option>`).join('');
  $('#c-rate').value = s.rate; $('#c-rate-v').textContent = (+s.rate).toFixed(2) + '×'; $('#c-pitch').value = s.pitch; $('#c-pitch-v').textContent = (+s.pitch).toFixed(2);
}
const setS = (k, v) => { P.settings[k] = v; saveP(); };
$('#c-name').oninput = e => setS('twinName', e.target.value.trim()); $('#c-pers').onchange = e => setS('personality', e.target.value); $('#c-level').onchange = e => setS('level', e.target.value);
$('#c-holo').onchange = e => { setS('holo', e.target.checked); applyLook(); };
$('#c-acc').onclick = e => { const b = e.target.closest('[data-k]'); if (!b) return; setS('accent', b.dataset.k); applyLook(); renderCustomize(); };
$('#c-dev').onchange = e => { if (e.target.value === '__mine__') { setS('voiceMode', 'mine'); MyVoice.resume(); prepareMyVoice(); } else { setS('voiceMode', 'device'); setS('voice', e.target.value); } };
$('#c-rate').oninput = e => { setS('rate', +e.target.value); $('#c-rate-v').textContent = (+e.target.value).toFixed(2) + '×'; };
$('#c-pitch').oninput = e => { setS('pitch', +e.target.value); $('#c-pitch-v').textContent = (+e.target.value).toFixed(2); };
$('#c-test').onclick = () => Speech.say(`Hey ${P.name}, it's ${P.settings.twinName || 'me'}. This is how I sound right now.`);
$('#c-retrain').onclick = () => { Wiz.st = { step: 'voice', scan: null, vres: {}, audio: {}, consentF: true, consentV: false }; location.hash = '#create'; if (cur === 'create') Wiz.render(); };

/* ---------- settings ---------- */
const TOGS = { 's-memory': 'memory', 's-speak': 'autoSpeak', 's-captions': 'captions' };
Object.entries(TOGS).forEach(([id, k]) => $('#' + id).onchange = e => { setS(k, e.target.checked); if (k === 'captions' && !e.target.checked) setCap(''); });
$('#s-code').oninput = e => { const v = e.target.value.trim(); lsSet('gemini-key', v || null); lsSet('gemini-model', null); clearTimeout(window.__kt); window.__kt = setTimeout(checkServer, 400); };
$('#s-test').onclick = async () => { const b = $('#s-test'); b.disabled = true; b.textContent = 'Testing…'; try { const t = await geminiDirect({ system: 'Reply in five words or fewer.', messages: [{ role: 'user', content: 'Say hello.' }], maxTokens: 50 }); toast('It works! Gemini said: ' + t.trim()); } catch (e) { toast(aiError(e), 9000); } b.disabled = false; b.textContent = 'Test my key'; };
function renderSettings() {
  const s = P.settings; Object.entries(TOGS).forEach(([id, k]) => $('#' + id).checked = !!s[k]); $('#s-code').value = lsGet('gemini-key') || '';
  $('#s-server').textContent = server.provider === 'preview' ? 'Preview mode inside Claude.' : server.provider === 'cloudflare' ? 'Your twin uses the site\'s own free AI. No key needed, for you or anyone who visits.' : server.hasKey ? 'Your free Gemini key is saved on this device only. Each phone or computer needs it pasted once.' : 'Paste your free Gemini key below. Get one at aistudio.google.com/apikey. It is saved on this device only and never shared with anyone who visits your site.';
  $('#s-code-w').hidden = server.provider === 'preview' || server.provider === 'cloudflare';
  const cs = [['AI brain', server.ok && server.hasKey], ['3D rendering (WebGL)', !!head], ['Camera for the face scan', !!navigator.mediaDevices?.getUserMedia], ['Hands-free listening', !!SR], ['Twin speaks out loud', !!synth && voiceList().length > 0]];
  $('#s-caps').innerHTML = cs.map(([n, ok]) => `<div class="row" style="align-items:center"><span class="dot ${ok ? 'y' : ''}">${ok ? '✓' : ''}</span><span>${n}<span class="mute small"> — ${ok ? 'working' : 'not available here'}</span></span></div>`).join('');
  $('#s-data').innerHTML = [['Face scan', P.twin ? '3D scan with ' + Object.keys(P.twin.morphs || {}).length + ' expressions' : 'none'], ['Voice recordings', P.voice ? (P.voice.samples?.length || 0) + ' recordings' : 'none'], ['Conversations', String(P.convos.length)], ['Study data', P.study.materials.length + ' materials, ' + P.study.decks.length + ' decks, ' + P.study.results.length + ' tests']].map(([a, b]) => `<div class="row" style="justify-content:space-between"><span>${a}</span><span class="mute">${esc(b)}</span></div>`).join('');
}
const delVoice = async () => { for (const k of P.voice?.samples || []) await DB.del(k); P.voice = null; P.settings.voiceMode = 'device'; MyVoice.stop(); MyVoice.voice = null; MyVoice.voiceKey = ''; MyVoice.set('off'); };
$('#d-face').onclick = async () => { if (!await ask('Delete face scan?', 'Your 3D face scan and captured expressions will be erased from this device.')) return; P.twin = null; await DB.set('p:' + P.id, P); await head?.setScan(null); renderSettings(); toast('Face scan deleted.'); };
$('#d-voice').onclick = async () => { if (!await ask('Delete voice recordings?', 'Your recordings and voice measurements will be erased.')) return; await delVoice(); await DB.set('p:' + P.id, P); renderSettings(); toast('Voice recordings deleted.'); };
$('#d-chats').onclick = async () => { if (!await ask('Delete all conversations?', 'Every conversation will be erased from this device.')) return; P.convos = []; conv = null; saveP(); renderSettings(); };
$('#d-study').onclick = async () => { if (!await ask('Delete study data?', 'Materials, flashcard decks and test results will be erased.')) return; P.study = { materials: [], decks: [], results: [] }; test = null; deck = null; saveP(); renderSettings(); };
$('#d-all').onclick = async () => { if (!await ask('Delete your account?', 'Your account, face scan, voice recordings, conversations and study data will be permanently erased from this device.', 'Delete everything')) return; await delVoice(); await DB.del('p:' + P.id); await DB.set('profiles', (await DB.get('profiles') || []).filter(p => p.id !== P.id)); for (const k of await DB.keys()) if (String(k).startsWith('a:' + P.id)) await DB.del(k); P = null; lsSet('active', null); await head?.setScan(null); applyLook(); location.hash = ''; show('auth'); toast('Your account and all its data were deleted.'); };

/* ---------- boot ---------- */
(async () => {
  synth?.getVoices(); await DB.open(); const a = lsGet('active');
  if (a) { const p = await DB.get('p:' + a); if (p) { P = fixP(p); $('#who').textContent = P.name; try { await head?.setScan(P.twin); } catch (e) { console.error(e); } } }
  applyLook(); route(); $('#boot').remove(); await checkServer(); if (cur === 'twin') renderChat();
  if (!head) toast('3D graphics are not available in this browser, so your twin cannot be shown.', 8000);
})();
window.__twin = { get head() { return head; }, Speech, Wiz };
