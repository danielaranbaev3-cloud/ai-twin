// "My voice": clones the user's own voice from their training recordings and speaks with it,
// fully on the device (Kyutai Pocket TTS via pocket-tts-js, ONNX Runtime Web). Free, no server.
// Model weights © Kyutai, CC-BY-4.0. Library: pocket-tts-js (MIT).
import { PocketTTS, StreamingPlayer, resampleLinear } from './vendor/pocket-tts-js/index.js';

const SR = 24000;
const listeners = new Set();
export const MyVoice = {
  state: 'off',          // off | loading | cloning | ready | error
  progress: 0, error: '', tts: null, player: null, voice: null, voiceKey: '',
  queue: [], pumping: false, gen: 0, slow: false,
  onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  emit() { listeners.forEach(f => { try { f(this); } catch (e) {} }); },
  set(state, extra = {}) { Object.assign(this, { state }, extra); this.emit(); },
  get ready() { return this.state === 'ready' && !!this.voice; },

  async load() {
    if (this.tts?.ready) return;
    if (this._loading) return this._loading;
    this.set('loading', { progress: 0, error: '' });
    this._loading = (async () => {
      const tts = new PocketTTS({ language: 'english_2026-04', quantized: true, voiceCloning: true, maxThreads: 4 });
      const seen = {};
      await tts.load(p => {
        if (p.type !== 'progress' || !p.total) return;
        seen[p.label] = [p.loaded, p.total];
        const v = Object.values(seen), done = v.reduce((a, x) => a + x[0], 0), tot = Math.max(v.reduce((a, x) => a + x[1], 0), 140e6);
        this.progress = Math.min(99, Math.round(done / tot * 100)); this.emit();
      });
      this.tts = tts;
    })();
    try { await this._loading; } catch (e) { this._loading = null; this.set('error', { error: e?.message || 'Could not load the voice model' }); throw e; }
    this._loading = null;
  },

  // blobs: recorded audio clips (any format the browser can decode). key: changes when recordings change.
  async prepare(blobs, key) {
    if (this.ready && this.voiceKey === key) return;
    if (this._preparing) return this._preparing;
    this._preparing = (async () => {
      await this.load();
      this.set('cloning');
      const ref = await buildReference(blobs);
      if (!ref) throw new Error('No usable speech found in your recordings. Record the lines again a little louder.');
      this.voice = await this.tts.cloneVoice(ref, { inputSampleRate: SR, name: 'me' });
      this.voiceKey = key; this.set('ready', { progress: 100 });
    })();
    try { await this._preparing; } catch (e) { this.set('error', { error: e?.message || 'Could not clone your voice' }); throw e; } finally { this._preparing = null; }
  },

  // must be called from a tap/click at least once (browsers block audio otherwise)
  resume() {
    try { this.player ??= new StreamingPlayer({ sampleRate: SR, primeSeconds: 0.45 }); this.player.resume().catch(() => {}); } catch (e) {}
  },

  // Queue one sentence. hooks: onStart(text), onEnd()
  say(text, hooks = {}) {
    this.resume(); this.queue.push({ text, hooks, g: this.gen }); this.pump();
  },
  async pump() {
    if (this.pumping) return; this.pumping = true;
    try {
      while (this.queue.length) {
        const item = this.queue.shift(); if (item.g !== this.gen) continue;
        const g = this.gen, p = this.player; let started = false;
        const m = await this.tts.generate(item.text, { voice: this.voice, onChunk: (a, meta) => {
          if (g !== this.gen) return;
          if (!started) { started = true; item.hooks.onStart?.(item.text); }
          p.play(a, meta);
        } }).catch(() => null);
        if (g !== this.gen) continue;
        p.flush(); if (m && m.rtfx < 0.95 && m.audioDuration > 1.5) this.slow = true;
        const ctx = p.audioContext, end = p._nextStartTime || 0;
        const wait = ctx ? Math.max(0, (end - ctx.currentTime) * 1000) : 0;
        setTimeout(() => { if (g === this.gen) item.hooks.onEnd?.(); }, wait + 60);
      }
    } finally { this.pumping = false; }
  },
  stop() { this.gen++; const q = this.queue; this.queue = []; q.forEach(i => i.hooks.onEnd?.()); try { this.tts?.stop(); } catch (e) {} try { this.player?.reset(); } catch (e) {} },
  // loudness of what is playing right now, 0..1, for lip-sync
  level() {
    const an = this.player?.analyser; if (!an) return 0;
    const buf = this._buf ??= new Float32Array(an.fftSize); an.getFloatTimeDomainData(buf);
    let s = 0; for (let i = 0; i < buf.length; i++) s += buf[i] * buf[i];
    return Math.sqrt(s / buf.length);
  },
};

async function decode(blob) {
  const AC = window.AudioContext || window.webkitAudioContext; const ac = new AC();
  try { const b = await ac.decodeAudioData(await blob.arrayBuffer()); const ch = b.getChannelData(0); return b.sampleRate === SR ? ch.slice() : resampleLinear(ch, b.sampleRate, SR); }
  catch (e) { return null; } finally { ac.close?.(); }
}
// Trim silence, normalise, and join up to ~18 s of the clearest speech.
async function buildReference(blobs) {
  const parts = []; let total = 0;
  for (const b of blobs) {
    if (total > SR * 18) break;
    const a = await decode(b); if (!a || a.length < SR) continue;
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
