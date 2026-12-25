// "My voice": clones the user's own voice from their training recordings and speaks with it,
// fully on the device (Kyutai Pocket TTS via pocket-tts-fast, ONNX Runtime Web). Free, no server.
// Model weights © Kyutai, CC-BY-4.0. ONNX export: KevinAHM, CC-BY-4.0. Library: pocket-tts-fast (MIT).
import { PocketTTS, decodeAudioFile } from './vendor/pocket-tts-fast/index.js';

const SR = 24000;
const listeners = new Set();
export const MyVoice = {
  state: 'off',          // off | loading | cloning | ready | error
  progress: 0, error: '', tts: null, voice: null, voiceKey: '', embedding: null,
  queue: [], pumping: false, gen: 0, speed: 0, ctx: null, analyser: null, next: 0,
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  emit() { listeners.forEach(f => { try { f(this); } catch (e) {} }); },
  set(state, extra = {}) { Object.assign(this, { state }, extra); this.emit(); },
  get ready() { return this.state === 'ready' && !!this.voice; },
  // how many seconds of waiting per second of speech on this device (0 = unknown)
  get slowness() { return this.speed ? Math.max(0, 1 / this.speed) : 0; },

  async load() {
    if (this.tts) return;
    if (this._loading) return this._loading;
    this.set('loading', { progress: 0, error: '' });
    this._loading = (async () => {
      const tts = new PocketTTS({ language: 'english', precision: 'int8-wide', maxThreads: Math.max(1, Math.min(4, navigator.hardwareConcurrency || 2)) });
      const seen = {};
      await tts.load(e => {
        if (e.type !== 'progress' || !e.total) return;
        seen[e.label || e.filename || 'f'] = [e.loaded || 0, e.total];
        const v = Object.values(seen), done = v.reduce((a, x) => a + x[0], 0), tot = Math.max(v.reduce((a, x) => a + x[1], 0), 125e6);
        this.progress = Math.min(99, Math.round(done / tot * 100)); this.emit();
      });
      this.tts = tts;
    })();
    try { await this._loading; } catch (e) { this.set('error', { error: e?.message || 'Could not load the voice engine' }); throw e; } finally { this._loading = null; }
  },

  // blobs: recorded audio clips. savedEmbedding: from an earlier visit (skips the slow encoding step).
  async prepare({ blobs = [], embedding = null, key = '' } = {}) {
    if (this.ready && this.voiceKey === key) return this.embedding;
    if (this._preparing) return this._preparing;
    this._preparing = (async () => {
      await this.load();
      let emb = embedding;
      if (!emb) {
        this.set('cloning');
        const ref = await buildReference(blobs);
        if (!ref) throw new Error('No clear speech found in your recordings. Record the lines again a little louder.');
        emb = await this.tts.encodeVoice(ref, { inputSampleRate: SR });
      }
      this.voice = await this.tts.loadVoiceEmbedding(emb, 'me');
      this.embedding = emb; this.voiceKey = key; this.set('ready', { progress: 100 });
      // warm up the engine once in the background (the very first generation is the slowest)
      setTimeout(() => { if (!this.pumping && !this.queue.length) this.tts.generate('Okay.', { voice: this.voice, onChunk: () => {} }).catch(() => {}); }, 50);
      return emb;
    })();
    try { return await this._preparing; } catch (e) { this.set('error', { error: e?.message || 'Could not clone your voice' }); throw e; } finally { this._preparing = null; }
  },

  // must run inside a tap/click at least once (browsers block audio otherwise)
  resume() {
    try {
      if (!this.ctx) { const AC = window.AudioContext || window.webkitAudioContext; this.ctx = new AC({ sampleRate: SR }); this.analyser = this.ctx.createAnalyser(); this.analyser.fftSize = 1024; this.analyser.connect(this.ctx.destination); }
      if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    } catch (e) {}
  },

  // Queue one sentence. hooks: onStart(text), onEnd()
  say(text, hooks = {}) { this.resume(); this.queue.push({ text, hooks, g: this.gen }); this.pump(); },
  async pump() {
    if (this.pumping) return; this.pumping = true;
    try {
      while (this.queue.length) {
        const item = this.queue.shift(); if (item.g !== this.gen) { item.hooks.onEnd?.(); continue; }
        const g = this.gen, parts = [], t0 = performance.now();
        // Start talking as early as possible without running out of audio mid-sentence:
        // hold back only as much as this device needs, based on how fast it has been so far.
        const words = item.text.trim().split(/\s+/).length, est = words * 0.38 + 0.4;
        const sp = this.speed || 0.35, need = sp >= 1.3 ? 0.25 : Math.max(0.6, est * (1 - sp) + 0.4);
        let started = false, have = 0, n = 0;
        const flush = () => { for (const p of parts) { if (!started) { started = true; this.schedule(item, p); } else this.play(p); } parts.length = 0; };
        await this.tts.generate(item.text, { voice: this.voice, onChunk: a => {
          if (g !== this.gen) return; n += a.length;
          if (started) { this.play(a); return; }
          parts.push(a); have += a.length / SR; if (have >= need) flush();
        } }).catch(() => null);
        if (g !== this.gen) { item.hooks.onEnd?.(); continue; }
        if (parts.length) flush();
        const secs = n / SR;
        const took = (performance.now() - t0) / 1000; if (secs > 0.8) this.speed = this.speed ? this.speed * 0.5 + (secs / took) * 0.5 : secs / took;
        const end = this.next, wait = Math.max(0, (end - this.ctx.currentTime) * 1000);
        setTimeout(() => { if (g === this.gen) item.hooks.onEnd?.(); }, wait + 60);
      }
    } finally { this.pumping = false; }
  },
  schedule(item, buf) {
    const ctx = this.ctx, startAt = Math.max(ctx.currentTime + 0.03, this.next);
    if (buf) this.play(buf, startAt);
    const g = this.gen; setTimeout(() => { if (g === this.gen) item.hooks.onStart?.(item.text); }, Math.max(0, (startAt - ctx.currentTime) * 1000));
  },
  play(a, at) {
    const ctx = this.ctx, b = ctx.createBuffer(1, a.length, SR); b.copyToChannel(a, 0);
    const s = ctx.createBufferSource(); s.buffer = b; s.connect(this.analyser);
    const t = Math.max(at ?? this.next, ctx.currentTime + 0.02); s.start(t); this.next = t + b.duration;
    (this.sources ??= new Set()).add(s); s.onended = () => this.sources.delete(s);
  },
  stop() {
    this.gen++; const q = this.queue; this.queue = []; q.forEach(i => i.hooks.onEnd?.());
    try { this.tts?.stop(); } catch (e) {}
    this.sources?.forEach(s => { try { s.stop(); } catch (e) {} }); this.sources?.clear(); if (this.ctx) this.next = this.ctx.currentTime;
  },
  // loudness of what is playing right now, for lip-sync
  level() {
    const an = this.analyser; if (!an) return 0;
    const buf = this._buf ??= new Float32Array(an.fftSize); an.getFloatTimeDomainData(buf);
    let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
    return Math.sqrt(s / buf.length);
  },
};

function toMono24k(audio, rate) {
  if (rate === SR) return audio;
  const n = Math.round(audio.length * SR / rate), out = new Float32Array(n), r = rate / SR;
  for (let i = 0; i < n; i++) { const x = i * r, j = Math.floor(x), f = x - j; out[i] = (audio[j] || 0) * (1 - f) + (audio[j + 1] || 0) * f; }
  return out;
}
// Trim silence, normalise, and join up to ~18 s of the clearest speech.
async function buildReference(blobs) {
  const parts = []; let total = 0;
  for (const b of blobs) {
    if (total > SR * 18) break;
    let a; try { const d = await decodeAudioFile(b); a = toMono24k(d.audio, d.sampleRate); } catch (e) { continue; }
    if (!a || a.length < SR) continue;
    const F = 480, en = []; let mx = 0;
    for (let i = 0; i + F <= a.length; i += F) { let e = 0; for (let j = 0; j < F; j++) e += a[i + j] * a[i + j]; e = Math.sqrt(e / F); en.push(e); if (e > mx) mx = e; }
    if (mx < 0.01) continue;
    const thr = mx * 0.1; let s = en.findIndex(e => e > thr), t = en.length - 1 - [...en].reverse().findIndex(e => e > thr);
    s = Math.max(0, s - 10) * F; t = Math.min(a.length, (t + 12) * F);
    const seg = a.slice(s, t), g = Math.min(4, 0.6 / mx); for (let i = 0; i < seg.length; i++) seg[i] *= g;
    parts.push(seg, new Float32Array(Math.round(SR * 0.3))); total += seg.length;
  }
  if (total < SR * 3) return null;
  const n = Math.min(parts.reduce((x, p) => x + p.length, 0), SR * 20), out = new Float32Array(n); let o = 0;
  for (const p of parts) { if (o >= n) break; out.set(p.subarray(0, n - o), o); o += p.length; }
  return out;
}
