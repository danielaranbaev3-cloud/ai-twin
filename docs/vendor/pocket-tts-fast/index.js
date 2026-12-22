// src/core/audio.ts
function resampleLinear(data, sourceRate, targetRate) {
  if (sourceRate === targetRate) return data;
  const ratio = sourceRate / targetRate;
  const outLength = Math.floor(data.length / ratio);
  const out = new Float32Array(outLength);
  for (let i = 0; i < outLength; i++) {
    const srcIndex = i * ratio;
    const floor = Math.floor(srcIndex);
    const ceil = Math.min(floor + 1, data.length - 1);
    const t = srcIndex - floor;
    out[i] = data[floor] * (1 - t) + data[ceil] * t;
  }
  return out;
}
function prepareReferenceAudio(audio, { inputSampleRate, targetRate = 24e3, maxSeconds = 10 } = {}) {
  let pcm = inputSampleRate && inputSampleRate !== targetRate ? resampleLinear(audio, inputSampleRate, targetRate) : audio;
  const maxSamples = Math.floor(targetRate * maxSeconds);
  if (pcm.length > maxSamples) pcm = pcm.slice(0, maxSamples);
  return pcm === audio ? audio.slice() : pcm;
}
function wavFromChunks(chunks, rate) {
  const sampleCount = chunks.reduce((n, a) => n + a.length, 0);
  if (!sampleCount || !Number.isFinite(rate) || rate <= 0) throw new Error("No valid audio samples");
  const buffer = new ArrayBuffer(44 + sampleCount * 2);
  const v = new DataView(buffer);
  const text = (offset2, s) => {
    for (let i = 0; i < s.length; i++) v.setUint8(offset2 + i, s.charCodeAt(i));
  };
  text(0, "RIFF");
  v.setUint32(4, 36 + sampleCount * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  text(36, "data");
  v.setUint32(40, sampleCount * 2, true);
  let offset = 44;
  let peak = 0;
  for (const chunk of chunks) {
    for (const sample of chunk) {
      if (!Number.isFinite(sample)) throw new Error("Non-finite generated audio");
      peak = Math.max(peak, Math.abs(sample));
      v.setInt16(offset, Math.round(Math.max(-1, Math.min(1, sample)) * 32767), true);
      offset += 2;
    }
  }
  if (!peak) throw new Error("Silent generated audio");
  return { buffer, sampleCount, peak };
}
function decodeWav(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (o) => String.fromCharCode(bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]);
  if (tag(0) !== "RIFF" || tag(8) !== "WAVE") throw new Error("Not a RIFF/WAVE file");
  let format = 0;
  let channels = 0;
  let sampleRate = 0;
  let bits = 0;
  let offset = 12;
  while (offset + 8 <= bytes.length) {
    const id = tag(offset);
    const size = v.getUint32(offset + 4, true);
    const body = offset + 8;
    if (id === "fmt ") {
      format = v.getUint16(body, true);
      channels = v.getUint16(body + 2, true);
      sampleRate = v.getUint32(body + 4, true);
      bits = v.getUint16(body + 14, true);
      if (format === 65534 && size >= 26) format = v.getUint16(body + 24, true);
    } else if (id === "data") {
      if (!channels) throw new Error("WAV data before fmt chunk");
      const bytesPer = bits / 8;
      const end = Math.min(body + size, bytes.length);
      const frames = Math.floor((end - body) / (bytesPer * channels));
      const audio = new Float32Array(frames);
      for (let f = 0; f < frames; f++) {
        let sum = 0;
        for (let c = 0; c < channels; c++) {
          const p = body + (f * channels + c) * bytesPer;
          if (format === 3 && bits === 32) sum += v.getFloat32(p, true);
          else if (format === 1 && bits === 16) sum += v.getInt16(p, true) / 32768;
          else if (format === 1 && bits === 24) sum += ((bytes[p] | bytes[p + 1] << 8 | bytes[p + 2] << 16) << 8 >> 8) / 8388608;
          else if (format === 1 && bits === 32) sum += v.getInt32(p, true) / 2147483648;
          else throw new Error(`Unsupported WAV format ${format}/${bits}-bit`);
        }
        audio[f] = sum / channels;
      }
      return { audio, sampleRate };
    }
    offset = body + size + (size & 1);
  }
  throw new Error("WAV file has no data chunk");
}
function adaptiveStartSeconds({
  rate,
  receivedSeconds,
  estimatedSeconds,
  margin = 1.2,
  floorSeconds = 0.24
}) {
  if (!(rate > 0)) return Infinity;
  const effective = rate / margin;
  const remaining = Math.max(0, estimatedSeconds - receivedSeconds);
  return floorSeconds + (effective >= 1 ? 0 : (1 / effective - 1) * remaining);
}
function estimateSpeechSeconds(text, secondsPerChar = 0.06) {
  return 0.6 + secondsPerChar * text.trim().length;
}

// src/core/utf8.ts
function utf8Encode(text) {
  const out = [];
  for (const ch of text) {
    let cp = ch.codePointAt(0);
    if (cp < 128) out.push(cp);
    else if (cp < 2048) out.push(192 | cp >> 6, 128 | cp & 63);
    else if (cp < 65536) {
      if (cp >= 55296 && cp <= 57343) cp = 65533;
      out.push(224 | cp >> 12, 128 | cp >> 6 & 63, 128 | cp & 63);
    } else out.push(240 | cp >> 18, 128 | cp >> 12 & 63, 128 | cp >> 6 & 63, 128 | cp & 63);
  }
  return Uint8Array.from(out);
}
function utf8Decode(bytes) {
  let out = "";
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    let cp = 65533;
    let need = 0;
    if (b < 128) cp = b;
    else if (b >= 194 && b < 224) {
      cp = b & 31;
      need = 1;
    } else if (b >= 224 && b < 240) {
      cp = b & 15;
      need = 2;
    } else if (b >= 240 && b < 245) {
      cp = b & 7;
      need = 3;
    }
    i++;
    let ok = true;
    for (let k = 0; k < need; k++) {
      const c = bytes[i];
      if (c === void 0 || (c & 192) !== 128) {
        ok = false;
        break;
      }
      cp = cp << 6 | c & 63;
      i++;
    }
    if (!ok || need === 2 && (cp < 2048 || cp >= 55296 && cp <= 57343) || need === 3 && (cp < 65536 || cp > 1114111)) {
      cp = 65533;
    }
    out += String.fromCodePoint(cp);
  }
  return out;
}
function asciiDecode(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
  return out;
}

// src/core/binary.ts
function bytesOf(input) {
  return input instanceof Uint8Array ? input : new Uint8Array(input);
}
function copy(bytes, start, end) {
  return bytes.slice(start, end).buffer;
}
function parseNpyFloat32(input) {
  const bytes = bytesOf(input);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const expected = [147, 78, 85, 77, 80, 89];
  for (let i = 0; i < expected.length; i++) {
    if (bytes[i] !== expected[i]) throw new Error("Invalid NPY file");
  }
  const major = view.getUint8(6);
  const headerLen = major === 1 ? view.getUint16(8, true) : view.getUint32(8, true);
  const headerOffset = major === 1 ? 10 : 12;
  const header = asciiDecode(bytes.subarray(headerOffset, headerOffset + headerLen));
  if (!/'descr':\s*'<f4'/.test(header)) throw new Error("NPY file is not little-endian float32");
  if (/'fortran_order':\s*True/.test(header)) throw new Error("Fortran-ordered NPY is not supported");
  const shapeMatch = header.match(/\(\s*([0-9,\s]+)\)/);
  if (!shapeMatch) throw new Error("Could not parse NPY shape");
  const shape = shapeMatch[1].split(",").map((p) => p.trim()).filter(Boolean).map((p) => Number.parseInt(p, 10));
  const dataOffset = headerOffset + headerLen;
  return { data: new Float32Array(copy(bytes, dataOffset, bytes.length)), shape };
}
function encodeNpyFloat32(data, shape) {
  const dims = shape.length === 1 ? `${shape[0]},` : shape.join(", ");
  let header = `{'descr': '<f4', 'fortran_order': False, 'shape': (${dims}), }`;
  const unpadded = 10 + header.length + 1;
  header += " ".repeat((64 - unpadded % 64) % 64) + "\n";
  const out = new Uint8Array(10 + header.length + data.byteLength);
  out.set([147, 78, 85, 77, 80, 89, 1, 0], 0);
  new DataView(out.buffer).setUint16(8, header.length, true);
  for (let i = 0; i < header.length; i++) out[10 + i] = header.charCodeAt(i);
  out.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), 10 + header.length);
  return out;
}

// src/core/cache.ts
function cacheCapacityFor(needed, headroom = 32, maxSlots = 1e3) {
  return Math.min(maxSlots, Math.ceil((needed + headroom) / 64) * 64);
}
function resizeCacheData(data, shape, axis, used, capacity, fill = NaN) {
  const outer = shape.slice(0, axis).reduce((a, b) => a * b, 1);
  const inner = shape.slice(axis + 1).reduce((a, b) => a * b, 1);
  const keep = Math.min(used, shape[axis], capacity) * inner;
  const out = new Float32Array(outer * capacity * inner);
  if (fill !== 0) out.fill(fill);
  for (let o = 0; o < outer; o++) {
    const from = o * shape[axis] * inner;
    out.set(data.subarray(from, from + keep), o * capacity * inner);
  }
  return out;
}
function withAxis(shape, axis, size) {
  const out = shape.slice();
  out[axis] = size;
  return out;
}

// src/core/onnx-patch.ts
function readVarint(bytes, pos) {
  let result = 0;
  let mul = 1;
  let i = pos;
  for (; ; ) {
    if (i >= bytes.length) throw new Error("Truncated protobuf varint");
    const b = bytes[i++];
    result += (b & 127) * mul;
    if ((b & 128) === 0) break;
    mul *= 128;
  }
  return [result, i];
}
function encodeVarint(value) {
  const out = [];
  let v = value;
  while (v >= 128) {
    out.push(v % 128 | 128);
    v = Math.floor(v / 128);
  }
  out.push(v);
  return Uint8Array.from(out);
}
function fields(bytes, start, end) {
  const out = [];
  let i = start;
  while (i < end) {
    const fieldStart = i;
    let tag;
    [tag, i] = readVarint(bytes, i);
    const field = Math.floor(tag / 8);
    const wire = tag & 7;
    let valueStart = i;
    if (wire === 0) [, i] = readVarint(bytes, i);
    else if (wire === 1) i += 8;
    else if (wire === 5) i += 4;
    else if (wire === 2) {
      let len;
      [len, valueStart] = readVarint(bytes, i);
      i = valueStart + len;
    } else throw new Error(`Unsupported protobuf wire type ${wire}`);
    if (i > end) throw new Error("Truncated protobuf message");
    out.push({ field, wire, start: fieldStart, valueStart, end: i });
  }
  return out;
}
function stringField(bytes, f) {
  return utf8Decode(bytes.subarray(f.valueStart, f.end));
}
function lengthDelimited(field, parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  return [encodeVarint(field * 8 + 2), encodeVarint(len), ...parts];
}
function concat(parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}
function valueInfoDims(bytes, start, end) {
  const dims = [];
  for (const t of fields(bytes, start, end)) {
    if (t.field !== 2 || t.wire !== 2) continue;
    for (const tt of fields(bytes, t.valueStart, t.end)) {
      if (tt.field !== 1 || tt.wire !== 2) continue;
      for (const s of fields(bytes, tt.valueStart, tt.end)) {
        if (s.field !== 2 || s.wire !== 2) continue;
        for (const d of fields(bytes, s.valueStart, s.end)) {
          if (d.field !== 1 || d.wire !== 2) continue;
          let dim = null;
          for (const x of fields(bytes, d.valueStart, d.end)) {
            if (x.field === 1 && x.wire === 0) dim = readVarint(bytes, x.valueStart)[0];
            else if (x.field === 2 && x.wire === 2) dim = stringField(bytes, x);
          }
          dims.push(dim);
        }
      }
    }
  }
  return dims;
}
function rewriteValueInfo(bytes, vi, axis, dimParam, expected) {
  const rebuild = (start, end, onField) => {
    const parts2 = [];
    for (const f of fields(bytes, start, end)) {
      const replaced = onField(f);
      parts2.push(...replaced ?? [bytes.subarray(f.start, f.end)]);
    }
    return parts2;
  };
  let seen = false;
  const dimension = (d) => {
    let value = null;
    const keep = [];
    for (const x of fields(bytes, d.valueStart, d.end)) {
      if (x.field === 1 && x.wire === 0) value = readVarint(bytes, x.valueStart)[0];
      else if (x.field !== 2) keep.push(bytes.subarray(x.start, x.end));
    }
    if (value !== expected) throw new Error(`Expected dimension ${expected} at axis ${axis}, found ${value}`);
    seen = true;
    const name = utf8Encode(dimParam);
    return lengthDelimited(1, [encodeVarint(2 * 8 + 2), encodeVarint(name.length), name, ...keep]);
  };
  const shape = (s) => {
    let index = 0;
    return lengthDelimited(
      2,
      rebuild(s.valueStart, s.end, (d) => d.field === 1 && d.wire === 2 && index++ === axis ? dimension(d) : null)
    );
  };
  const tensor = (tt) => lengthDelimited(1, rebuild(tt.valueStart, tt.end, (s) => s.field === 2 && s.wire === 2 ? shape(s) : null));
  const type = (t) => lengthDelimited(2, rebuild(t.valueStart, t.end, (tt) => tt.field === 1 && tt.wire === 2 ? tensor(tt) : null));
  const parts = lengthDelimited(vi.field, rebuild(vi.valueStart, vi.end, (t) => t.field === 2 && t.wire === 2 ? type(t) : null));
  if (!seen) throw new Error(`Axis ${axis} not found`);
  return parts;
}
function makeCacheDynamic(model, rules, expectedDim = 1e3) {
  const top = fields(model, 0, model.length);
  const graphField = top.find((f) => f.field === 7 && f.wire === 2);
  if (!graphField) throw new Error("ONNX model has no graph");
  const graph = fields(model, graphField.valueStart, graphField.end);
  const nameOf = (vi) => {
    for (const f of fields(model, vi.valueStart, vi.end)) if (f.field === 1 && f.wire === 2) return stringField(model, f);
    return "";
  };
  let consumers = null;
  if (rules.some((r) => r.identityOnly)) {
    consumers = /* @__PURE__ */ new Map();
    for (const node of graph) {
      if (node.field !== 1 || node.wire !== 2) continue;
      const inputs = [];
      let op = "";
      for (const f of fields(model, node.valueStart, node.end)) {
        if (f.field === 1 && f.wire === 2) inputs.push(stringField(model, f));
        else if (f.field === 4 && f.wire === 2) op = stringField(model, f);
      }
      for (const name of inputs) {
        const list = consumers.get(name) ?? [];
        list.push(op);
        consumers.set(name, list);
      }
    }
  }
  const byInput = /* @__PURE__ */ new Map();
  for (const rule of rules) {
    if (rule.identityOnly) {
      const ops = consumers.get(rule.inputName) ?? [];
      if (!(ops.length === 1 && ops[0] === "Identity")) continue;
    }
    byInput.set(rule.inputName, rule);
  }
  const byOutput = new Map([...byInput.values()].map((r) => [r.outputName, r]));
  const changed = [];
  const patchedOutputs = /* @__PURE__ */ new Set();
  const graphParts = [];
  for (const f of graph) {
    if (f.field === 13) continue;
    if ((f.field === 11 || f.field === 12) && f.wire === 2) {
      const name = nameOf(f);
      const rule = f.field === 11 ? byInput.get(name) : byOutput.get(name);
      if (rule) {
        graphParts.push(...rewriteValueInfo(model, f, rule.axis, rule.dimParam, expectedDim));
        if (f.field === 11) changed.push(name);
        else patchedOutputs.add(name);
        continue;
      }
    }
    graphParts.push(model.subarray(f.start, f.end));
  }
  for (const rule of byInput.values()) {
    if (!changed.includes(rule.inputName)) throw new Error(`Graph input ${rule.inputName} not found`);
    if (!patchedOutputs.has(rule.outputName)) throw new Error(`Graph output ${rule.outputName} not found`);
  }
  const parts = [];
  for (const f of top) {
    if (f === graphField) parts.push(...lengthDelimited(7, graphParts));
    else parts.push(model.subarray(f.start, f.end));
  }
  return { bytes: concat(parts), changed };
}
function dynamicCacheRules(stem, bundle) {
  if (stem === "flow_lm_main") {
    return bundle.flow_lm_state_manifest.filter((e) => e.key === "cache").map((e) => ({ inputName: e.input_name, outputName: e.output_name, axis: 2, dimParam: "cache_len" }));
  }
  return bundle.mimi_state_manifest.filter((e) => e.key === "cache").map((e) => ({ inputName: e.input_name, outputName: e.output_name, axis: 3, dimParam: "unused_len", identityOnly: true }));
}

// src/core/options.ts
var MODEL_STEMS = Object.freeze([
  "mimi_encoder",
  "text_conditioner",
  "flow_lm_main",
  "flow_lm_flow",
  "mimi_decoder"
]);
var PRECISION_STEMS = Object.freeze({
  fp32: Object.freeze([]),
  "int8-core": Object.freeze(["flow_lm_main"]),
  "int8-wide": Object.freeze(["flow_lm_main", "flow_lm_flow", "mimi_decoder"])
});
var DYNAMIC_CACHE_STEMS = Object.freeze(["flow_lm_main", "mimi_decoder"]);
function modelFilename(name, quantizedStems = [], prebuiltDynamic = false) {
  const int8 = quantizedStems.includes(name) ? "_int8" : "";
  const dyn = prebuiltDynamic && DYNAMIC_CACHE_STEMS.includes(name) ? "_dyncache" : "";
  return `${name}${int8}${dyn}.onnx`;
}
function requiredModelStems(voiceCloning = true) {
  return [...voiceCloning ? ["mimi_encoder"] : [], "text_conditioner", "flow_lm_main", "flow_lm_flow", "mimi_decoder"];
}
function requireBos(metadata, bos) {
  if (metadata.insert_bos_before_voice && !bos) {
    throw new Error(`${metadata.language ?? "This"} bundle requires bos_before_voice.npy, but the BOS asset is missing or could not be loaded.`);
  }
  return Boolean(metadata.insert_bos_before_voice && bos);
}
var requireGermanBos = requireBos;
function createSeededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state += 1831565813;
    let value = state;
    value = Math.imul(value ^ value >>> 15, value | 1);
    value ^= value + Math.imul(value ^ value >>> 7, value | 61);
    return ((value ^ value >>> 14) >>> 0) / 4294967296;
  };
}

// src/core/session.ts
function createYielder() {
  const g = globalThis;
  if (typeof g.setImmediate === "function") {
    const setImmediate = g.setImmediate;
    return () => new Promise((resolve) => void setImmediate(resolve));
  }
  const MC = g.MessageChannel;
  if (typeof MC !== "function") return () => new Promise((resolve) => setTimeout(resolve, 0));
  let channel = null;
  const waiting = [];
  return () => new Promise((resolve) => {
    if (!channel) {
      channel = new MC();
      channel.port1.onmessage = () => waiting.shift()?.();
    }
    waiting.push(resolve);
    channel.port2.postMessage(0);
  });
}

// src/core/text.ts
function normalizePunctuation(text) {
  return text.replace(/(\p{L})‘(?=\p{L})/gu, "$1'").replace(/[„“”«»‹›‚‘"]/g, "").replace(/[’ʼ′]/g, "'").replace(/\s*[–—]\s*/g, " - ").replace(/…/g, "...");
}
function prepareTextPrompt(text, options = {}) {
  let prompt = normalizePunctuation(text).trim();
  if (!prompt) return { text: "", framesAfterEos: 1 };
  prompt = prompt.replace(/\r/g, " ").replace(/\n/g, " ").replace(/\s+/g, " ");
  if (options.remove_semicolons) prompt = prompt.replace(/;/g, ",");
  const wordCount = countWords(prompt);
  const framesAfterEos = framesAfterEosForWordCount(wordCount, options);
  if (prompt && !/[A-ZÀ-Þ]/.test(prompt[0])) prompt = prompt[0].toUpperCase() + prompt.slice(1);
  if (prompt && /[0-9A-Za-zÀ-ÿ]/.test(prompt[prompt.length - 1])) prompt += ".";
  if (options.pad_with_spaces_for_short_inputs && wordCount < 5) prompt = "        " + prompt;
  return { text: prompt, framesAfterEos };
}
function countWords(text) {
  return text.split(/\s+/).filter(Boolean).length;
}
function framesAfterEosForWordCount(wordCount, options = {}) {
  if (options.model_recommended_frames_after_eos != null) return Number(options.model_recommended_frames_after_eos);
  if (options.language?.startsWith("english")) return wordCount <= 4 ? 5 : 3;
  return wordCount <= 4 ? 3 : 1;
}
var GERMAN_RULES = {
  abbreviations: /* @__PURE__ */ new Set(["dr", "prof", "bzw", "ca", "usw", "nr", "z.b", "u.a", "d.h"]),
  dotted: /(?:z\.\s*b|u\.\s*a|d\.\s*h)$/iu,
  ordinalMonths: /* @__PURE__ */ new Set(["januar", "februar", "m\xE4rz", "april", "mai", "juni", "juli", "august", "september", "oktober", "november", "dezember"])
};
var ENGLISH_RULES = {
  abbreviations: /* @__PURE__ */ new Set(["mr", "mrs", "ms", "dr", "prof", "jr", "sr", "vs", "e.g", "i.e"]),
  dotted: /(?:e\.g|i\.e)$/iu,
  ordinalMonths: /* @__PURE__ */ new Set()
};
function sentenceRules(language = "german") {
  return language.startsWith("english") ? ENGLISH_RULES : GERMAN_RULES;
}
function splitTextIntoSentences(text, language) {
  const rules = sentenceRules(language);
  const sentences = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (!/[.!?]/.test(text[i])) continue;
    if (text[i] === ".") {
      if (/\d/.test(text[i - 1] || "") && /\d/.test(text[i + 1] || "")) continue;
      const nextWord = text.slice(i + 1).match(/^\s+(\p{L}+)/u)?.[1].toLowerCase();
      if (/\d/.test(text[i - 1] || "") && nextWord && rules.ordinalMonths.has(nextWord)) continue;
      const before = text.slice(start, i).trimEnd();
      const lastWord = before.match(/\p{L}+$/u)?.[0].toLowerCase();
      const abbreviation = before.match(rules.dotted)?.[0].replace(/\s+/g, "").toLowerCase();
      if (lastWord && rules.abbreviations.has(lastWord) || abbreviation && rules.abbreviations.has(abbreviation)) continue;
      if (lastWord?.length === 1 && /^\s+\p{Lu}[.\s]/u.test(text.slice(i + 1))) continue;
    }
    let end = i + 1;
    while (/[.!?]/.test(text[end] || "")) end++;
    while (/[“”’"'»）)\]}]/.test(text[end] || "")) end++;
    if (end < text.length && !/\s/.test(text[end])) continue;
    const sentence = text.slice(start, end).trim();
    if (sentence) sentences.push(sentence);
    start = end;
    i = end - 1;
  }
  const rest = text.slice(start).trim();
  if (rest) sentences.push(rest);
  return sentences;
}
function splitTokenIdsIntoChunks(tokenizer, tokenIds, maxTokens) {
  const chunks = [];
  for (let i = 0; i < tokenIds.length; i += maxTokens) {
    const chunkText = tokenizer.decodeIds(tokenIds.slice(i, i + maxTokens)).trim();
    if (chunkText) chunks.push(chunkText);
  }
  return chunks;
}
function splitIntoChunks(text, tokenizer, options = {}) {
  const maxTokens = Number(options.max_token_per_chunk || 50);
  const prepared = prepareTextPrompt(text, options);
  if (!prepared.text) return { chunks: [], framesAfterEos: prepared.framesAfterEos };
  const sentences = splitTextIntoSentences(prepared.text, options.language);
  if (!sentences.length) return { chunks: [prepared.text], framesAfterEos: prepared.framesAfterEos };
  const chunks = [];
  for (const sentence of sentences) {
    const ids = tokenizer.encodeIds(sentence);
    if (ids.length > maxTokens) {
      for (const piece of splitTokenIdsIntoChunks(tokenizer, ids, maxTokens)) chunks.push(piece.trim());
    } else {
      chunks.push(sentence);
    }
  }
  return { chunks, framesAfterEos: prepared.framesAfterEos };
}

// src/core/tokenizer.ts
var SPACE = "\u2581";
var UNK_PENALTY = 10;
var BYTE_RE = /^<0x([0-9A-Fa-f]{2})>$/;
function readVarint2(bytes, pos) {
  let shift = 0;
  let result = 0;
  let i = pos;
  for (; ; ) {
    const b = bytes[i++];
    result += (b & 127) * Math.pow(2, shift);
    if ((b & 128) === 0) break;
    shift += 7;
  }
  return [result, i];
}
function parseModelProto(bytes) {
  const pieces = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let i = 0;
  while (i < bytes.length) {
    let tag;
    [tag, i] = readVarint2(bytes, i);
    const field = tag >>> 3;
    const wire = tag & 7;
    if (wire === 2) {
      let len;
      [len, i] = readVarint2(bytes, i);
      const end = i + len;
      if (field === 1) {
        let j = i;
        let piece = null;
        let score = 0;
        while (j < end) {
          let ptag;
          [ptag, j] = readVarint2(bytes, j);
          const pf = ptag >>> 3;
          const pw = ptag & 7;
          if (pw === 2) {
            let plen;
            [plen, j] = readVarint2(bytes, j);
            if (pf === 1) piece = bytes.subarray(j, j + plen);
            j += plen;
          } else if (pw === 5) {
            if (pf === 2) score = view.getFloat32(j, true);
            j += 4;
          } else if (pw === 1) {
            j += 8;
          } else if (pw === 0) {
            [, j] = readVarint2(bytes, j);
          }
        }
        pieces.push({ piece, score });
      }
      i = end;
    } else if (wire === 0) {
      [, i] = readVarint2(bytes, i);
    } else if (wire === 5) {
      i += 4;
    } else if (wire === 1) {
      i += 8;
    }
  }
  return pieces;
}
var SentencePieceTokenizer = class _SentencePieceTokenizer {
  pieceToId = /* @__PURE__ */ new Map();
  idToPiece = [];
  scores = [];
  byteTokenId = new Int32Array(256).fill(-1);
  minScore = 0;
  maxPieceChars = 1;
  static fromBytes(bytes) {
    const tok = new _SentencePieceTokenizer();
    tok.load(bytes);
    return tok;
  }
  get vocabSize() {
    return this.idToPiece.length;
  }
  load(modelBytes) {
    const pieces = parseModelProto(modelBytes);
    for (let id = 0; id < pieces.length; id++) {
      const { piece, score } = pieces[id];
      const text = piece ? utf8Decode(piece) : "";
      this.idToPiece.push(text);
      this.scores.push(score);
      this.pieceToId.set(text, id);
      if (score < this.minScore) this.minScore = score;
      const m = BYTE_RE.exec(text);
      if (m) this.byteTokenId[parseInt(m[1], 16)] = id;
      const codepoints = Array.from(text).length;
      if (codepoints > this.maxPieceChars) this.maxPieceChars = codepoints;
    }
  }
  encodeIds(text) {
    if (!text) return [];
    const chars = Array.from(SPACE + text.replace(/ /g, SPACE));
    const n = chars.length;
    const unkScore = this.minScore - UNK_PENALTY;
    const best = new Float64Array(n + 1).fill(-Infinity);
    const backId = new Int32Array(n + 1).fill(-1);
    const backStart = new Int32Array(n + 1).fill(-1);
    best[0] = 0;
    for (let i = 0; i < n; i++) {
      if (best[i] === -Infinity) continue;
      const maxLen = Math.min(this.maxPieceChars, n - i);
      let acc = "";
      for (let len = 1; len <= maxLen; len++) {
        acc += chars[i + len - 1];
        const id = this.pieceToId.get(acc);
        if (id === void 0) continue;
        const score = best[i] + this.scores[id];
        if (score > best[i + len]) {
          best[i + len] = score;
          backId[i + len] = id;
          backStart[i + len] = i;
        }
      }
      const uScore = best[i] + unkScore;
      if (uScore > best[i + 1]) {
        best[i + 1] = uScore;
        backId[i + 1] = -1;
        backStart[i + 1] = i;
      }
    }
    const segments = [];
    let pos = n;
    while (pos > 0) {
      const start = backStart[pos];
      segments.push({ id: backId[pos], start, end: pos });
      pos = start;
    }
    segments.reverse();
    const ids = [];
    for (const seg of segments) {
      if (seg.id >= 0) {
        ids.push(seg.id);
      } else {
        for (const b of utf8Encode(chars.slice(seg.start, seg.end).join(""))) {
          const bid = this.byteTokenId[b];
          if (bid >= 0) ids.push(bid);
        }
      }
    }
    return ids;
  }
  decodeIds(ids) {
    const out = [];
    for (const id of ids) {
      const piece = this.idToPiece[id];
      if (piece === void 0) continue;
      const m = BYTE_RE.exec(piece);
      if (m) out.push(parseInt(m[1], 16));
      else for (const x of utf8Encode(piece)) out.push(x);
    }
    let text = utf8Decode(Uint8Array.from(out)).split(SPACE).join(" ");
    if (text.startsWith(" ")) text = text.slice(1);
    return text;
  }
};

// src/core/engine.ts
var CHUNK_GAP_SEC = 0.25;
var MAX_FRAMES = 500;
var LSD_STEPS = 1;
var EOS_THRESHOLD = -4;
var FLOW_CACHE_AXIS = 2;
var MIMI_CACHE_AXIS = 3;
function makeFilledArray(shape, dtype, fill) {
  const size = shape.reduce((a, b) => a * b, 1);
  if (dtype === "int64") return new BigInt64Array(size);
  if (dtype === "bool") return new Uint8Array(size);
  const data = new Float32Array(size);
  if (fill === "nan") data.fill(NaN);
  else if (fill === "ones") data.fill(1);
  return data;
}
function validateEmbedding(embedding, dim) {
  const { data, shape } = embedding;
  if (!(data instanceof Float32Array)) throw new Error("Voice embedding data must be a Float32Array.");
  if (shape.length !== 3 || shape[0] !== 1 || shape[2] !== dim || !(shape[1] > 0)) {
    throw new Error(`Voice embedding shape [${shape}] does not match this model (expected [1, frames, ${dim}]).`);
  }
  if (data.length !== shape[1] * dim) throw new Error("Voice embedding data length does not match its shape.");
  for (let i = 0; i < data.length; i++) if (!Number.isFinite(data[i])) throw new Error("Voice embedding contains non-finite values.");
}
var PocketTTSEngine = class _PocketTTSEngine {
  host;
  options;
  dynamicCache;
  quantizedStems;
  bundle;
  tokenizer;
  bos = null;
  sessions = {};
  encoderLoading = null;
  voiceStates = /* @__PURE__ */ new Map();
  flowCacheNames = [];
  flowStepName = "";
  generating = false;
  stopRequested = false;
  yieldToEventLoop;
  now;
  loadedModelFiles = [];
  constructor(host, options) {
    this.host = host;
    this.options = { temperature: 0.3, seed: 42, cacheHeadroom: 32, ...options };
    this.dynamicCache = options.dynamicCache === void 0 ? "patch" : options.dynamicCache;
    this.quantizedStems = options.quantizedStems ?? PRECISION_STEMS["int8-wide"];
    this.yieldToEventLoop = options.yieldToEventLoop ?? createYielder();
    const perf = globalThis.performance;
    this.now = options.now ?? (perf ? () => perf.now() : () => Date.now());
  }
  /** Download the bundle metadata, tokenizer and graphs, and create the sessions. */
  static async load(host, options = {}) {
    const engine = new _PocketTTSEngine(host, options);
    await engine.init();
    return engine;
  }
  get sampleRate() {
    return Number(this.bundle.sample_rate);
  }
  get info() {
    return {
      language: this.bundle.language,
      sampleRate: this.sampleRate,
      samplesPerFrame: Number(this.bundle.samples_per_frame),
      predefinedVoices: this.bundle.predefined_voices ?? [],
      loadedModelFiles: [...this.loadedModelFiles],
      dynamicCache: this.dynamicCache
    };
  }
  get isGenerating() {
    return this.generating;
  }
  status(s) {
    this.options.onStatus?.(s);
  }
  tensor(type, data, dims) {
    return this.host.tensor(type, data, dims);
  }
  filename(stem) {
    return modelFilename(stem, this.quantizedStems, this.dynamicCache === "prebuilt");
  }
  loadModel(stem) {
    const filename = this.filename(stem);
    this.status({ status: "loading-model", stem, filename });
    this.loadedModelFiles.push(filename);
    const patch = this.dynamicCache === "patch" && DYNAMIC_CACHE_STEMS.includes(stem);
    return this.host.loadModel({
      stem,
      filename,
      transform: patch ? (bytes) => makeCacheDynamic(bytes, dynamicCacheRules(stem, this.bundle)).bytes : void 0
    });
  }
  async init() {
    this.status({ status: "loading-bundle" });
    this.bundle = JSON.parse(utf8Decode(await this.host.readAsset("bundle.json", "bundle")));
    this.tokenizer = SentencePieceTokenizer.fromBytes(await this.host.readAsset(this.bundle.tokenizer_file, "tokenizer"));
    const stems = requiredModelStems(Boolean(this.options.voiceCloning));
    for (let i = 0; i < stems.length; i++) {
      if (i + 1 < stems.length) this.host.prefetch?.(this.filename(stems[i + 1]), stems[i + 1]);
      this.sessions[stems[i]] = await this.loadModel(stems[i]);
    }
    this.bos = null;
    if (this.bundle.bos_before_voice_file) {
      try {
        this.bos = parseNpyFloat32(await this.host.readAsset(this.bundle.bos_before_voice_file, "bos"));
      } catch {
      }
    }
    requireBos(this.bundle, this.bos);
    this.flowCacheNames = this.bundle.flow_lm_state_manifest.filter((e) => e.key === "cache").map((e) => e.input_name);
    const step = this.bundle.flow_lm_state_manifest.find((e) => e.key === "step");
    if (!step) throw new Error("bundle.json flow_lm_state_manifest has no step entry");
    this.flowStepName = step.input_name;
    this.status({ status: "ready" });
  }
  // ----- state helpers -----
  initState(manifest, shapeFor = (e) => e.shape) {
    const state = {};
    for (const entry of manifest) {
      const shape = shapeFor(entry);
      state[entry.input_name] = this.tensor(entry.dtype, makeFilledArray(shape, entry.dtype, entry.fill), shape);
    }
    return state;
  }
  flowShape(slots) {
    return (entry) => this.dynamicCache && entry.key === "cache" ? withAxis(entry.shape, FLOW_CACHE_AXIS, slots) : entry.shape;
  }
  // The decoder graph passes the encoder transformer's caches straight through
  // (Identity), so with dynamic caches they are empty instead of 8 MB per call.
  mimiShape = (entry) => this.dynamicCache && entry.key === "cache" && entry.module.startsWith("encoder_transformer.") ? withAxis(entry.shape, MIMI_CACHE_AXIS, 0) : entry.shape;
  flowStep(state) {
    return Number(state[this.flowStepName].data[0]);
  }
  /** Copy of `state` whose caches hold `slots` positions (filled prefix preserved). */
  withFlowCapacity(state, slots) {
    const used = this.flowStep(state);
    const next = { ...state };
    for (const name of this.flowCacheNames) {
      const cache = state[name];
      next[name] = this.tensor(
        "float32",
        resizeCacheData(cache.data, cache.dims, FLOW_CACHE_AXIS, used, slots),
        withAxis(cache.dims, FLOW_CACHE_AXIS, slots)
      );
    }
    return next;
  }
  /** Grow the caches (rarely, with headroom) before a run that appends `incoming` positions. */
  ensureFlowCapacity(state, incoming) {
    if (!this.dynamicCache) return state;
    const needed = this.flowStep(state) + incoming;
    if (needed <= state[this.flowCacheNames[0]].dims[FLOW_CACHE_AXIS]) return state;
    return this.withFlowCapacity(state, cacheCapacityFor(needed, this.options.cacheHeadroom));
  }
  static updateState(state, result, manifest) {
    for (const entry of manifest) state[entry.input_name] = result[entry.output_name];
  }
  async conditionOnVoice(voice) {
    let data = voice.data;
    let dims = voice.shape.slice();
    if (this.bundle.insert_bos_before_voice && this.bos) {
      const combined = new Float32Array(this.bos.data.length + data.length);
      combined.set(this.bos.data, 0);
      combined.set(data, this.bos.data.length);
      data = combined;
      dims = [1, dims[1] + this.bos.shape[1], dims[2]];
    }
    const latentDim = Number(this.bundle.latent_dim);
    const state = this.initState(this.bundle.flow_lm_state_manifest, this.flowShape(dims[1]));
    const result = await this.sessions.flow_lm_main.run({
      sequence: this.tensor("float32", new Float32Array(0), [1, 0, latentDim]),
      text_embeddings: this.tensor("float32", data, dims),
      ...state
    });
    _PocketTTSEngine.updateState(state, result, this.bundle.flow_lm_state_manifest);
    return state;
  }
  // ----- voices -----
  async encoder() {
    if (this.sessions.mimi_encoder) return this.sessions.mimi_encoder;
    this.encoderLoading ??= this.loadModel("mimi_encoder").catch((err) => {
      this.encoderLoading = null;
      throw err;
    });
    this.sessions.mimi_encoder = await this.encoderLoading;
    return this.sessions.mimi_encoder;
  }
  /**
   * Encode mono PCM at the model sample rate into a voice embedding. The
   * encoder graph is FP32 and shared by every quantization variant, so the
   * result can be stored and reused with loadVoiceEmbedding().
   */
  async encodeVoice(audio) {
    const encoder = await this.encoder();
    const outputs = await encoder.run({ audio: this.tensor("float32", audio, [1, 1, audio.length]) });
    const embeddings = outputs[encoder.outputNames[0]];
    let dims = embeddings.dims.slice();
    const data = new Float32Array(embeddings.data);
    while (dims.length > 3 && dims[0] === 1) dims = dims.slice(1);
    if (dims.length < 3) dims = [1, dims[0], dims[1]];
    return { data, shape: dims };
  }
  /** Prepare a voice from an embedding; only the cheap FlowLM conditioning runs. */
  async loadVoiceEmbedding(embedding, ref) {
    validateEmbedding(embedding, Number(this.bundle.conditioning_dim));
    this.voiceStates.set(ref, await this.conditionOnVoice(embedding));
    return ref;
  }
  async cloneVoice(audio, ref) {
    return this.loadVoiceEmbedding(await this.encodeVoice(audio), ref);
  }
  /**
   * Prepare a stock voice from a `.npy` embedding asset (float32 [1, frames, dim]).
   * Embeddings come from the FP32 encoder, so one file serves every precision.
   */
  async loadEmbeddingAsset(file, ref) {
    if (this.voiceStates.has(ref)) return ref;
    const { data, shape } = parseNpyFloat32(await this.host.readAsset(file, "voice"));
    return this.loadVoiceEmbedding({ data, shape }, ref);
  }
  /** Forget a prepared voice. */
  unloadVoice(ref) {
    return this.voiceStates.delete(ref);
  }
  hasVoice(ref) {
    return this.voiceStates.has(ref);
  }
  // ----- generation -----
  /** Ask a running generate() to stop after the current frame. */
  stop() {
    this.stopRequested = true;
  }
  async generate(text, voiceRef, opts = {}) {
    const deliveryFrames = opts.deliveryFrames ?? 12;
    const firstChunkFrames = opts.firstChunkFrames ?? 3;
    const maxFrames = opts.maxFrames ?? Infinity;
    for (const [name, value] of [["deliveryFrames", deliveryFrames], ["firstChunkFrames", firstChunkFrames]]) {
      if (!Number.isInteger(value) || value < 1 || value > 64) throw new Error(`Unsupported ${name}: ${value} (expected an integer 1-64).`);
    }
    if (this.generating) throw new Error("A generation is already in progress.");
    const baseFlowState = this.voiceStates.get(voiceRef);
    if (!baseFlowState) throw new Error(`Voice '${voiceRef}' is not prepared.`);
    const { chunks } = splitIntoChunks(text, this.tokenizer, this.bundle);
    if (!chunks.length) throw new Error("No text to generate.");
    this.generating = true;
    this.stopRequested = false;
    try {
      return await this.run(chunks, baseFlowState, deliveryFrames, firstChunkFrames, maxFrames, opts.onChunk);
    } finally {
      this.generating = false;
    }
  }
  async run(chunks, baseFlowState, deliveryFrames, firstChunkFrames, maxFrames, onChunk) {
    const bundle = this.bundle;
    const sampleRate = Number(bundle.sample_rate);
    const samplesPerFrame = Number(bundle.samples_per_frame);
    const latentDim = Number(bundle.latent_dim);
    const conditioningDim = Number(bundle.conditioning_dim);
    const textConditioner = this.sessions.text_conditioner;
    const flowLmMain = this.sessions.flow_lm_main;
    const flowLmFlow = this.sessions.flow_lm_flow;
    const mimiDecoder = this.sessions.mimi_decoder;
    const random = createSeededRandom(this.options.seed);
    const std = Math.sqrt(this.options.temperature);
    const emptySeq = this.tensor("float32", new Float32Array(0), [1, 0, latentDim]);
    const emptyTextEmb = this.tensor("float32", new Float32Array(0), [1, 0, conditioningDim]);
    const dt = 1 / LSD_STEPS;
    const st = Array.from({ length: LSD_STEPS }, (_, step) => ({
      s: this.tensor("float32", new Float32Array([step / LSD_STEPS]), [1, 1]),
      t: this.tensor("float32", new Float32Array([step / LSD_STEPS + dt]), [1, 1])
    }));
    const running = () => !this.stopRequested && totalFrames < maxFrames;
    let isFirstAudioChunk = true;
    let totalFlowLmTime = 0;
    let totalDecodeTime = 0;
    let totalFrames = 0;
    const generationStart = this.now();
    const since = (t) => (t - generationStart) / 1e3;
    const textChunks = [];
    for (let chunkIdx = 0; chunkIdx < chunks.length; chunkIdx++) {
      if (!running()) break;
      const chunkStart = this.now();
      const framesBeforeChunk = totalFrames;
      let isFirstAudioChunkOfTextChunk = true;
      const tokenIds = this.tokenizer.encodeIds(chunks[chunkIdx]);
      const framesAfterEos = framesAfterEosForWordCount(countWords(chunks[chunkIdx]), bundle);
      let flowLmState = this.dynamicCache ? this.withFlowCapacity(baseFlowState, cacheCapacityFor(this.flowStep(baseFlowState) + tokenIds.length, this.options.cacheHeadroom)) : { ...baseFlowState };
      const mimiState = this.initState(bundle.mimi_state_manifest, this.mimiShape);
      const textInput = this.tensor("int64", BigInt64Array.from(tokenIds, (t) => BigInt(t)), [1, tokenIds.length]);
      let textEmb = (await textConditioner.run({ token_ids: textInput }))[textConditioner.outputNames[0]];
      if (textEmb.dims.length === 2) {
        textEmb = this.tensor("float32", new Float32Array(textEmb.data), [1, textEmb.dims[0], textEmb.dims[1]]);
      }
      flowLmState = this.ensureFlowCapacity(flowLmState, textEmb.dims[1]);
      const condResult = await flowLmMain.run({ sequence: emptySeq, text_embeddings: textEmb, ...flowLmState });
      _PocketTTSEngine.updateState(flowLmState, condResult, bundle.flow_lm_state_manifest);
      const conditioningSeconds = since(this.now());
      let firstAudioSeconds = null;
      let capped = false;
      const chunkLatents = [];
      let chunkDecodedFrames = 0;
      let currentLatent = this.tensor("float32", new Float32Array(latentDim).fill(NaN), [1, 1, latentDim]);
      let eosStep = null;
      let chunkEnded = false;
      let chunkGenTimeMs = 0;
      for (let step = 0; step < MAX_FRAMES; step++) {
        if (!running()) break;
        if (step > 0) {
          await this.yieldToEventLoop();
          if (!running()) break;
        }
        flowLmState = this.ensureFlowCapacity(flowLmState, 1);
        const stepStart = this.now();
        const arResult = await flowLmMain.run({ sequence: currentLatent, text_embeddings: emptyTextEmb, ...flowLmState });
        const stepElapsed = this.now() - stepStart;
        chunkGenTimeMs += stepElapsed;
        totalFlowLmTime += stepElapsed;
        const conditioning = arResult.conditioning;
        const eosLogit = arResult.eos_logit.data[0];
        if (eosLogit > EOS_THRESHOLD && eosStep == null) eosStep = step;
        const shouldStop = eosStep != null && step >= eosStep + framesAfterEos;
        const latentData = new Float32Array(latentDim);
        for (let i = 0; i < latentDim; i++) {
          let u = 0;
          let v = 0;
          while (u === 0) u = random();
          while (v === 0) v = random();
          latentData[i] = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v) * std;
        }
        for (let lsd = 0; lsd < LSD_STEPS; lsd++) {
          const flowResult = await flowLmFlow.run({
            c: conditioning,
            s: st[lsd].s,
            t: st[lsd].t,
            x: this.tensor("float32", latentData, [1, latentDim])
          });
          const flowDir = flowResult.flow_dir.data;
          for (let i = 0; i < latentDim; i++) latentData[i] += flowDir[i] * dt;
        }
        chunkLatents.push(new Float32Array(latentData));
        totalFrames++;
        currentLatent = this.tensor("float32", latentData, [1, 1, latentDim]);
        _PocketTTSEngine.updateState(flowLmState, arResult, bundle.flow_lm_state_manifest);
        capped = !shouldStop && step === MAX_FRAMES - 1;
        const pending = chunkLatents.length - chunkDecodedFrames;
        let decodeSize = 0;
        if (shouldStop || capped) decodeSize = pending;
        else if (isFirstAudioChunk && pending >= firstChunkFrames) decodeSize = firstChunkFrames;
        else if (pending >= deliveryFrames) decodeSize = deliveryFrames;
        if (decodeSize > 0) {
          const decodeLatents = new Float32Array(decodeSize * latentDim);
          for (let frame = 0; frame < decodeSize; frame++) {
            decodeLatents.set(chunkLatents[chunkDecodedFrames + frame], frame * latentDim);
          }
          const decoderStart = this.now();
          const decodeResult = await mimiDecoder.run({
            latent: this.tensor("float32", decodeLatents, [1, decodeSize, latentDim]),
            ...mimiState
          });
          const decoderElapsed = this.now() - decoderStart;
          chunkGenTimeMs += decoderElapsed;
          totalDecodeTime += decoderElapsed;
          _PocketTTSEngine.updateState(mimiState, decodeResult, bundle.mimi_state_manifest);
          chunkDecodedFrames += decodeSize;
          const audio = new Float32Array(decodeResult[mimiDecoder.outputNames[0]].data);
          firstAudioSeconds ??= since(this.now());
          onChunk?.(audio, {
            chunkDuration: audio.length / sampleRate,
            genTimeSec: chunkGenTimeMs / 1e3,
            isFirst: isFirstAudioChunk,
            isLast: shouldStop && chunkIdx === chunks.length - 1,
            chunkStart: isFirstAudioChunkOfTextChunk,
            isSilence: false
          });
          isFirstAudioChunk = false;
          isFirstAudioChunkOfTextChunk = false;
          chunkGenTimeMs = 0;
        }
        if (shouldStop) {
          chunkEnded = true;
          break;
        }
      }
      textChunks.push({
        index: chunkIdx,
        text: chunks[chunkIdx],
        tokenCount: tokenIds.length,
        framesAfterEos,
        startSeconds: since(chunkStart),
        conditioningSeconds,
        firstAudioSeconds,
        completionSeconds: since(this.now()),
        generatedFrames: totalFrames - framesBeforeChunk,
        emittedFrames: chunkDecodedFrames,
        endReason: chunkEnded ? "eos" : this.stopRequested ? "cancelled" : totalFrames >= maxFrames ? "frame-budget" : capped ? "frame-cap" : "cancelled"
      });
      if (chunkEnded && !this.stopRequested && chunkIdx < chunks.length - 1) {
        const gapSamples = Math.max(1, Math.floor(CHUNK_GAP_SEC * sampleRate));
        onChunk?.(new Float32Array(gapSamples), {
          chunkDuration: gapSamples / sampleRate,
          isFirst: false,
          isLast: false,
          isSilence: true
        });
      }
    }
    const audioSeconds = totalFrames * samplesPerFrame / sampleRate;
    const genTime = (totalFlowLmTime + totalDecodeTime) / 1e3;
    return {
      rtfx: genTime > 0 ? audioSeconds / genTime : 0,
      genTime,
      audioDuration: audioSeconds,
      stopped: this.stopRequested || totalFrames >= maxFrames,
      flowLmSeconds: totalFlowLmTime / 1e3,
      decoderSeconds: totalDecodeTime / 1e3,
      frames: totalFrames,
      deliveryFrames,
      complete: textChunks.length === chunks.length && textChunks.every((c) => c.endReason === "eos"),
      textChunks
    };
  }
};

// src/core/metrics.ts
function makeRecord({
  elapsedMs,
  firstChunkMs = null,
  sampleCount,
  sampleRate
}) {
  if (![elapsedMs, sampleCount, sampleRate].every(Number.isFinite) || elapsedMs <= 0 || sampleCount <= 0 || sampleRate <= 0) {
    throw new Error("Invalid generation measurement");
  }
  const audioSeconds = sampleCount / sampleRate;
  return {
    generationSeconds: elapsedMs / 1e3,
    audioSeconds,
    rtf: elapsedMs / 1e3 / audioSeconds,
    firstChunkSeconds: firstChunkMs === null ? null : firstChunkMs / 1e3
  };
}
function median(values) {
  if (!values.length) return null;
  const a = [...values].sort((x, y) => x - y);
  const i = a.length >> 1;
  return a.length % 2 ? a[i] : (a[i - 1] + a[i]) / 2;
}
function summarize(rows) {
  const valid = rows.filter((r) => !r.warmup && !r.error && Number.isFinite(r.rtf));
  return {
    n: valid.length,
    medianRtf: median(valid.map((r) => r.rtf)),
    medianFirstChunkSeconds: median(valid.map((r) => r.firstChunkSeconds).filter((x) => Number.isFinite(x))),
    errors: rows.filter((r) => r.error).length,
    warmups: rows.filter((r) => r.warmup).length
  };
}
function startLatency({
  requestStartedMs,
  generationStartedMs,
  snapshotPerformanceMs,
  snapshotAudioSeconds,
  scheduledStartSeconds
}) {
  const all = [requestStartedMs, generationStartedMs, snapshotPerformanceMs, snapshotAudioSeconds, scheduledStartSeconds];
  if (!all.every(Number.isFinite) || generationStartedMs < requestStartedMs || snapshotPerformanceMs < generationStartedMs) {
    throw new Error("Invalid playback clock boundaries");
  }
  const scheduledStartMs = snapshotPerformanceMs + (scheduledStartSeconds - snapshotAudioSeconds) * 1e3;
  if (scheduledStartMs < generationStartedMs) throw new Error("Invalid playback clock boundaries");
  const requestToPlaybackSeconds = (scheduledStartMs - requestStartedMs) / 1e3;
  return {
    requestToPlaybackSeconds,
    playbackStartSeconds: (scheduledStartMs - generationStartedMs) / 1e3,
    underOneSecond: requestToPlaybackSeconds <= 1
  };
}
function simulateLivePlayback(chunks, toleranceSeconds = 0.02) {
  let next = null;
  let gaps = 0;
  let gapSeconds = 0;
  for (const c of chunks) {
    if (next === null) next = c.arrival;
    const gap = c.arrival - next;
    if (gap > toleranceSeconds) {
      gaps++;
      gapSeconds += gap;
    }
    next = Math.max(next, c.arrival) + c.seconds;
  }
  return { gaps, gapSeconds };
}

// src/core/player.ts
var StreamPlayer = class {
  context;
  sampleRate;
  primeSeconds;
  leadSeconds;
  waitForComplete;
  adaptive;
  /** Late chunks (> 20 ms behind schedule) and their total delay. */
  gaps = 0;
  gapSeconds = 0;
  events = [];
  receivedSeconds = 0;
  /** Buffer the adaptive rule required at the last check. */
  requiredStartSeconds = null;
  finished = false;
  cancelled = false;
  done;
  destination;
  now;
  startedMs;
  pending = [];
  queuedSeconds = 0;
  sources = /* @__PURE__ */ new Set();
  nextStart = null;
  resolveDone;
  constructor(context, options = {}) {
    const perf = globalThis.performance;
    this.context = context;
    this.sampleRate = options.sampleRate ?? 24e3;
    this.primeSeconds = options.primeSeconds ?? 0;
    this.leadSeconds = options.leadSeconds ?? 0.05;
    this.waitForComplete = options.waitForComplete ?? false;
    this.adaptive = options.adaptive ?? null;
    this.destination = options.destination ?? context.destination;
    this.now = options.now ?? (perf ? () => perf.now() : () => Date.now());
    this.startedMs = this.now();
    this.done = new Promise((resolve) => this.resolveDone = resolve);
  }
  /** Audio-clock time playback started, or null while still buffering. */
  get startedAt() {
    return this.events.length ? this.events[0].startAt : null;
  }
  play(audio, meta = {}) {
    if (this.cancelled || this.finished || !audio.length) return;
    const item = { audio, arrivalAt: this.context.currentTime, isSilence: !!meta.isSilence };
    this.receivedSeconds += audio.length / this.sampleRate;
    if (this.nextStart === null) {
      this.pending.push(item);
      this.queuedSeconds += audio.length / this.sampleRate;
      if (!this.waitForComplete && this.queuedSeconds >= this.startThreshold()) this.flush();
    } else this.schedule(item);
  }
  startThreshold() {
    if (!this.adaptive) return this.primeSeconds;
    const elapsed = (this.now() - this.startedMs) / 1e3;
    const measured = elapsed > 0 ? this.receivedSeconds / elapsed : 0;
    const rate = this.receivedSeconds < 0.7 && this.adaptive.rateHint ? this.adaptive.rateHint : measured;
    this.requiredStartSeconds = adaptiveStartSeconds({
      rate,
      receivedSeconds: this.receivedSeconds,
      estimatedSeconds: this.adaptive.estimatedSeconds,
      margin: this.adaptive.margin
    });
    return Math.max(this.primeSeconds, this.requiredStartSeconds);
  }
  flush() {
    if (this.cancelled || !this.pending.length) return;
    this.nextStart = this.context.currentTime + this.leadSeconds;
    for (const item of this.pending) this.schedule(item);
    this.pending = [];
    this.queuedSeconds = 0;
  }
  schedule({ audio, arrivalAt, isSilence }) {
    const ctx = this.context;
    const buffer = ctx.createBuffer(1, audio.length, this.sampleRate);
    buffer.copyToChannel(audio, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.destination);
    const now2 = ctx.currentTime;
    const gap = Math.max(0, now2 - this.nextStart);
    const startAt = Math.max(now2, this.nextStart);
    if (gap > 0.02) {
      this.gaps++;
      this.gapSeconds += gap;
    }
    this.events.push({ arrivalAt, startAt, frames: audio.length, isSilence, gapSeconds: gap });
    this.nextStart = startAt + buffer.duration;
    this.sources.add(source);
    source.onended = () => {
      this.sources.delete(source);
      this.checkDone();
    };
    source.start(startAt);
  }
  /** No more audio: release anything buffered; resolves when playback ends. */
  finish() {
    this.flush();
    this.finished = true;
    this.checkDone();
    return this.done;
  }
  checkDone() {
    if (this.finished && !this.sources.size) this.resolveDone();
  }
  stop() {
    this.cancelled = true;
    this.pending = [];
    this.finished = true;
    for (const s of this.sources) {
      try {
        s.stop();
      } catch {
      }
    }
    this.sources.clear();
    this.checkDone();
  }
};
function scheduledReplay(chunks, events, sampleRate) {
  if (chunks.length !== events.length || !events.length) throw new Error("Incomplete playback trace");
  const first = events[0].startAt;
  const offsets = events.map((e) => Math.round((e.startAt - first) * sampleRate));
  const count = Math.max(...events.map((e, i) => offsets[i] + e.frames));
  const pcm = new Float32Array(count);
  chunks.forEach((c, i) => {
    if (c.length !== events[i].frames) throw new Error("Trace frame mismatch");
    pcm.set(c, offsets[i]);
  });
  return pcm;
}

// src/manifest.ts
var REVISION = "58a6d00cf13d239b6748cb0769f35c580a8f606c";
var GERMAN = {
  id: `german@${REVISION.slice(0, 7)}`,
  language: "german",
  repo: "KevinAHM/pocket-tts-onnx",
  revision: REVISION,
  modelBaseUrl: `https://huggingface.co/KevinAHM/pocket-tts-onnx/resolve/${REVISION}/onnx/german`,
  sampleRate: 24e3,
  assets: [
    { file: "bundle.json", sha256: "7f032e4df0db3a02e24871dfa496e2b7ffa095dd98640bfcf12c04b8671ac60e", bytes: 24362, role: "metadata", precision: "none", optional: false },
    { file: "tokenizer.model", sha256: "389079b9c67cd17ff1c565d53bc695df390b4ca8abf2300947e659585edd9d2a", bytes: 59837, role: "tokenizer", precision: "none", optional: false },
    { file: "bos_before_voice.npy", sha256: "8c866aec4bcd5f0e6ca788f4b24eacba799b02262905e9f5d6f967409872f8df", bytes: 4224, role: "bos", precision: "none", optional: false },
    { file: "text_conditioner.onnx", sha256: "a004c74047bc1c4208f6ca150c6337fb541ab03e154493f456d43baa0fd469f1", bytes: 16388344, role: "conditioner", precision: "fp32", optional: false },
    { file: "mimi_encoder.onnx", sha256: "71a00b2c6270af5f99389609bcd3d4682bf692fccb8f0ff9b21c3d2e473a204b", bytes: 39768446, role: "encoder", precision: "fp32", optional: true },
    { file: "flow_lm_main.onnx", sha256: "368c05f4b2752a9624ae380fffa065ba46db261ee8fac6019994c6a78c307f6c", bytes: 302742149, role: "flow-main", precision: "fp32", optional: false },
    { file: "flow_lm_main_int8.onnx", sha256: "3d5e9cd303ecd26fc75b91e2766bce6de3d274d397d3ee9a392f6299366681ef", bytes: 76341079, role: "flow-main", precision: "int8", optional: false },
    { file: "flow_lm_flow.onnx", sha256: "3b6dceddb6ea594f25d871d5466112b1c7a18bad0ef43b967a7a857b518143a1", bytes: 39097095, role: "flow-head", precision: "fp32", optional: false },
    { file: "flow_lm_flow_int8.onnx", sha256: "2b0eb8381c49672ac1050c50221db02033b5dc6c346ab45c67bd05344257f06c", bytes: 9962530, role: "flow-head", precision: "int8", optional: false },
    { file: "mimi_decoder.onnx", sha256: "e068e4b2a30e721a48171f15f09bdc082ad9f531434e9e2bcee2b2cd4e3e77f6", bytes: 41471926, role: "decoder", precision: "fp32", optional: false },
    { file: "mimi_decoder_int8.onnx", sha256: "3fe868810d66fa0c26bb3ae0d5ee65cae83028c0fe83398bcf3d96478f68083b", bytes: 22684077, role: "decoder", precision: "int8", optional: false }
  ],
  precisions: {
    fp32: [],
    "int8-core": ["flow_lm_main"],
    "int8-wide": ["flow_lm_main", "flow_lm_flow", "mimi_decoder"]
  },
  voices: [
    {
      id: "alba",
      label: "Alba (casual)",
      file: "voices/alba-casual.emb.npy",
      // Output of tools/prepare-stock-voice.mjs (see docs/release-assets.json).
      sha256: "e4549924b9054a02c33907431ebce573011837f68084785499c43df9945741e0",
      bytes: 512128,
      source: {
        url: "https://huggingface.co/kyutai/tts-voices/resolve/323332d33f997de8394f24a193e1a76df720e01a/alba-mackenna/casual.wav",
        sha256: "46264e83cb99115c3d210260e029117566d9c64f20266d10daa78107759ede3e",
        license: "CC-BY-4.0",
        attribution: "Voice: Alba MacKenna, via kyutai/tts-voices (CC BY 4.0)"
      }
    }
  ]
};
var ENGLISH = {
  id: `english@${REVISION.slice(0, 7)}`,
  language: "english",
  repo: "KevinAHM/pocket-tts-onnx",
  revision: REVISION,
  modelBaseUrl: `https://huggingface.co/KevinAHM/pocket-tts-onnx/resolve/${REVISION}/onnx/english_2026-04`,
  sampleRate: 24e3,
  assets: [
    { file: "bundle.json", sha256: "bab643150f437f37df080a710520ff39ed9ebd9a339f8ebdc739f7eddfc28b3f", bytes: 24381, role: "metadata", precision: "none", optional: false },
    { file: "tokenizer.model", sha256: "d461765ae179566678c93091c5fa6f2984c31bbe990bf1aa62d92c64d91bc3f6", bytes: 59339, role: "tokenizer", precision: "none", optional: false },
    { file: "bos_before_voice.npy", sha256: "f46edf4f7007b7ba4ea58831f49d003e59e167b4641c44bb3addfe9231a780b1", bytes: 4224, role: "bos", precision: "none", optional: false },
    { file: "text_conditioner.onnx", sha256: "4ecee995fb69f85c7a7493d11f7b5ee15d9950facc7ab3f5c9c49ef1e03847bb", bytes: 16388344, role: "conditioner", precision: "fp32", optional: false },
    { file: "mimi_encoder.onnx", sha256: "853e2ca623b8782d94c3745ec6133bfdff7ce33d9b11128bd29ea03f28d76e3d", bytes: 39768446, role: "encoder", precision: "fp32", optional: true },
    { file: "flow_lm_main.onnx", sha256: "6d18315e2c33ca3e3aa4a4e3dca22f56d007fd823127e24948b37695bf54190f", bytes: 302742149, role: "flow-main", precision: "fp32", optional: false },
    { file: "flow_lm_main_int8.onnx", sha256: "f9bd8106b79a0192c1c43399ab938fb24900a95c1c599870d75a884e99000116", bytes: 76341079, role: "flow-main", precision: "int8", optional: false },
    { file: "flow_lm_flow.onnx", sha256: "085d239f68897e28fb06e95c743738ad8b8c092ee6dc55f5491313e81ff08062", bytes: 39097095, role: "flow-head", precision: "fp32", optional: false },
    { file: "flow_lm_flow_int8.onnx", sha256: "3dd781ee5abee9e195320bf0106bebd6372a852b3b36352524ee78b40554635d", bytes: 9962530, role: "flow-head", precision: "int8", optional: false },
    { file: "mimi_decoder.onnx", sha256: "86f038caa02a96a0ff9c25526a0ff43a4906c418197ed72d3e30f720ac7ce802", bytes: 41471926, role: "decoder", precision: "fp32", optional: false },
    { file: "mimi_decoder_int8.onnx", sha256: "3630450a3297a101792a6ac66619ebc70ab916b265e6220c2afaef8b1673f925", bytes: 22684077, role: "decoder", precision: "int8", optional: false }
  ],
  precisions: GERMAN.precisions,
  voices: [
    {
      ...GERMAN.voices[0],
      file: "voices/alba-casual.en.emb.npy",
      // Output of tools/prepare-stock-voice.mjs --language english.
      sha256: "5094e4009bc23a6738a024e73b41bb459711d767c8ee45f1fdd39ca5613d147b",
      bytes: 512128
    }
  ]
};
var MANIFESTS = { german: GERMAN, english: ENGLISH };
function assetFor(manifest, file) {
  return manifest.assets.find((a) => a.file === file);
}
function filesFor(manifest, precision, { cloning = false } = {}) {
  const int8 = new Set(manifest.precisions[precision]);
  const stemOf = (file) => file.replace(/(_int8)?\.onnx$/, "");
  return manifest.assets.filter((a) => {
    if (a.role === "encoder") return cloning;
    if (!a.file.endsWith(".onnx")) return true;
    return a.precision === "int8" === int8.has(stemOf(a.file));
  });
}
function downloadBytes(manifest, precision, opts = {}) {
  return filesFor(manifest, precision, opts).reduce((n, a) => n + a.bytes, 0);
}

// src/protocol.ts
var BUILD_ID = true ? "0.2.0-alpha.0+9440e8a2d44e" : "dev";

// src/client.ts
var ORT_VERSION = "1.20.0";
var DEFAULT_ORT_BASE_URL = `https://cdn.jsdelivr.net/npm/onnxruntime-web@${ORT_VERSION}/dist/`;
var PocketTTS = class {
  config;
  workerUrl;
  worker = null;
  info = null;
  nextId = 1;
  pending = /* @__PURE__ */ new Map();
  onChunk = null;
  loadListeners = /* @__PURE__ */ new Set();
  loadPromise = null;
  cloneCounter = 0;
  generating = false;
  recentRates = [];
  activePlayer = null;
  constructor(options = {}) {
    const language = options.language ?? "german";
    if (!MANIFESTS[language]) throw new Error(`Unsupported language: ${language}. Supported: ${Object.keys(MANIFESTS).join(", ")}`);
    const precision = options.precision ?? "int8-wide";
    if (!(precision in MANIFESTS[language].precisions)) throw new Error(`Unknown precision: ${precision}`);
    this.config = {
      language,
      precision,
      modelBaseUrl: options.modelBaseUrl?.replace(/\/$/, "") ?? null,
      voiceBaseUrl: options.voiceBaseUrl?.replace(/\/$/, "") ?? null,
      ortBaseUrl: options.ortBaseUrl ?? DEFAULT_ORT_BASE_URL,
      dynamicCache: options.dynamicCache !== false,
      temperature: options.temperature ?? 0.3,
      seed: options.seed ?? 42,
      maxThreads: options.maxThreads ?? 4,
      cache: options.cache !== false
    };
    this.workerUrl = options.workerUrl;
  }
  get ready() {
    return this.info !== null && this.worker !== null;
  }
  get sampleRate() {
    return this.info?.sampleRate ?? MANIFESTS[this.config.language].sampleRate;
  }
  /** Stock voices available for this language. */
  get voices() {
    return MANIFESTS[this.config.language].voices;
  }
  get isGenerating() {
    return this.generating;
  }
  ensureWorker() {
    if (this.worker) return this.worker;
    const worker = this.workerUrl ? new Worker(this.workerUrl, { type: "module" }) : new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
    this.worker = worker;
    worker.onmessage = (e) => {
      if (this.worker === worker) this.handle(e.data);
    };
    worker.onerror = (e) => {
      if (this.worker === worker) this.reset(new Error(e.message || "Worker error"));
    };
    return worker;
  }
  // Reject everything outstanding and drop the worker; load() can start fresh.
  reset(err) {
    for (const { reject } of this.pending.values()) reject(err);
    this.pending.clear();
    this.activePlayer?.stop();
    this.worker?.terminate();
    this.worker = null;
    this.info = null;
    this.loadPromise = null;
    this.onChunk = null;
    this.generating = false;
  }
  handle(msg) {
    switch (msg.type) {
      case "chunk":
        this.onChunk?.(msg.audio, msg.meta);
        return;
      case "progress":
      case "status":
        for (const listener of this.loadListeners) listener(msg);
        return;
      case "result":
      case "error": {
        const p = this.pending.get(msg.id);
        if (!p) return;
        this.pending.delete(msg.id);
        if (msg.type === "result") p.resolve(msg.result);
        else p.reject(new Error(msg.error));
        return;
      }
    }
  }
  request(type, payload, transfer = []) {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.postMessage({ id, type, payload }, transfer);
    });
  }
  assertReady(operation) {
    if (!this.ready) throw new Error(`Call load() successfully before ${operation}.`);
  }
  /**
   * Download the runtime and graphs (or read them from Cache Storage) and
   * create the sessions. Concurrent calls share one load; after success it
   * resolves immediately. Voices can then be switched without reloading.
   */
  load(onEvent) {
    if (onEvent) this.loadListeners.add(onEvent);
    if (!this.loadPromise) {
      const attempt = this.request("init", this.config).then((info) => {
        if (info.build !== BUILD_ID) {
          throw new Error(`Worker build ${info.build} does not match client build ${BUILD_ID}; a stale worker.js is cached or mixed versions are deployed.`);
        }
        this.info = info;
        return info;
      }).catch((err) => {
        if (this.loadPromise === attempt) this.reset(err);
        throw err;
      });
      this.loadPromise = attempt;
    }
    const p = this.loadPromise;
    if (onEvent) p.finally(() => this.loadListeners.delete(onEvent)).catch(() => {
    });
    return p;
  }
  /** Prepare a stock voice (downloads its small embedding once; no encoder needed). */
  async useVoice(id) {
    this.assertReady("useVoice()");
    return (await this.request("useVoice", { id })).ref;
  }
  /**
   * Encode a reference clip locally (the audio never leaves the browser). The
   * encoder (~40 MB) loads on first use. Keep the result and pass it to
   * loadVoiceEmbedding() later: it works with every precision.
   */
  async encodeVoice(audio, opts = {}) {
    this.assertReady("encodeVoice()");
    const pcm = prepareReferenceAudio(audio, { inputSampleRate: opts.inputSampleRate, targetRate: this.sampleRate });
    return this.request("encodeVoice", { audio: pcm }, [pcm.buffer]);
  }
  /** Prepare a voice from an encodeVoice() result. */
  async loadVoiceEmbedding(embedding, name) {
    this.assertReady("loadVoiceEmbedding()");
    const data = embedding.data.slice();
    const ref = name ?? `clone:${++this.cloneCounter}`;
    return (await this.request("loadVoiceEmbedding", { ref, data, shape: [...embedding.shape] }, [data.buffer])).ref;
  }
  /** encodeVoice() + loadVoiceEmbedding(). */
  async cloneVoice(audio, opts = {}) {
    return this.loadVoiceEmbedding(await this.encodeVoice(audio, opts), opts.name);
  }
  /** Synthesize speech, streaming mono Float32 chunks at `sampleRate` to onChunk. */
  async generate(text, opts) {
    this.assertReady("generate()");
    if (!opts?.voice) throw new Error("generate() requires a `voice` reference.");
    const deliveryFrames = opts.deliveryFrames ?? 12;
    if (!Number.isInteger(deliveryFrames) || deliveryFrames < 1 || deliveryFrames > 64) throw new Error("Unsupported delivery frame count.");
    if (this.generating) throw new Error("A generation is already in progress.");
    this.generating = true;
    this.onChunk = opts.onChunk ?? null;
    const started = now();
    try {
      const { metrics } = await this.request("generate", {
        text,
        voiceRef: opts.voice,
        deliveryFrames,
        firstChunkFrames: opts.firstChunkFrames,
        maxFrames: opts.maxFrames
      });
      const wall = (now() - started) / 1e3;
      if (!metrics.stopped && metrics.audioDuration > 0 && wall > 0) {
        this.recentRates = [...this.recentRates, metrics.audioDuration / wall].slice(-3);
      }
      return metrics;
    } finally {
      this.generating = false;
      this.onChunk = null;
    }
  }
  /** Slowest recent generation speed (audio s per wall s), used by the adaptive start. */
  get rateHint() {
    return this.recentRates.length ? Math.min(...this.recentRates) : void 0;
  }
  /** Generate and play through Web Audio. */
  async speak(text, req) {
    this.assertReady("speak()");
    const context = req.audioContext ?? new AudioContext();
    if ("resume" in context && typeof context.resume === "function") await context.resume();
    const mode = req.mode ?? "queued";
    const player = new StreamPlayer(context, {
      sampleRate: this.sampleRate,
      leadSeconds: 0.05,
      ...req.player,
      primeSeconds: mode === "queued" ? req.primeSeconds ?? 1 : req.primeSeconds ?? 0,
      waitForComplete: mode === "complete",
      adaptive: mode === "adaptive" ? { estimatedSeconds: estimateSpeechSeconds(text), rateHint: this.rateHint } : null
    });
    this.activePlayer?.stop();
    this.activePlayer = player;
    const chunks = [];
    let announced = false;
    const announce = () => {
      if (!announced && player.startedAt !== null) {
        announced = true;
        req.onPlaybackStart?.(player);
      }
    };
    try {
      const metrics = await this.generate(text, {
        voice: req.voice,
        deliveryFrames: req.deliveryFrames ?? 3,
        onChunk: (audio, meta) => {
          chunks.push(audio);
          req.onChunk?.(audio, meta);
          player.play(audio.slice(), meta);
          announce();
        }
      });
      const played = player.finish();
      announce();
      played.finally(() => {
        if (this.activePlayer === player) this.activePlayer = null;
      });
      return { metrics, player, chunks, played };
    } catch (err) {
      player.stop();
      if (this.activePlayer === player) this.activePlayer = null;
      throw err;
    }
  }
  /** Stop the current generation and speak() playback, including while still buffering. */
  async stop() {
    this.activePlayer?.stop();
    this.activePlayer = null;
    if (!this.worker || !this.generating) return;
    await this.request("stop", {});
  }
  /** Terminate the worker and free all resources; outstanding calls reject. */
  destroy() {
    this.reset(new Error("PocketTTS instance destroyed."));
    this.loadListeners.clear();
  }
  /** Delete every cached model revision (forces a fresh download). */
  static async clearCache() {
    if (typeof caches === "undefined") return 0;
    let n = 0;
    for (const name of await caches.keys()) if (name.startsWith("pocket-tts:") && await caches.delete(name)) n++;
    return n;
  }
  /** Storage used by this origin and its quota, if the browser reports it. */
  static async storageEstimate() {
    if (typeof navigator === "undefined" || !navigator.storage?.estimate) return null;
    const { usage = 0, quota = 0 } = await navigator.storage.estimate();
    return { usage, quota };
  }
};
function now() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}
async function decodeAudioFile(input, context) {
  const bytes = input instanceof Blob ? await input.arrayBuffer() : input.slice(0);
  const ctx = context ?? new OfflineAudioContext(1, 1, 48e3);
  const buffer = await ctx.decodeAudioData(bytes);
  const audio = new Float32Array(buffer.length);
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const ch = buffer.getChannelData(c);
    for (let i = 0; i < ch.length; i++) audio[i] += ch[i] / buffer.numberOfChannels;
  }
  return { audio, sampleRate: buffer.sampleRate };
}

// src/host.ts
var CACHE_PREFIX = "pocket-tts:";
var AssetIntegrityError = class extends Error {
};
async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  let hex = "";
  for (const b of new Uint8Array(digest)) hex += b.toString(16).padStart(2, "0");
  return hex;
}
async function readBody(response, label, fromCache, onProgress) {
  const total = Number(response.headers.get("content-length")) || 0;
  if (!response.body || !total) {
    const buf = new Uint8Array(await response.arrayBuffer());
    onProgress?.({ label, loaded: buf.byteLength, total: buf.byteLength, fromCache });
    return buf;
  }
  const reader = response.body.getReader();
  let out = new Uint8Array(total);
  let loaded = 0;
  for (; ; ) {
    const { done, value } = await reader.read();
    if (done) break;
    if (loaded + value.length > out.length) {
      const grown = new Uint8Array(Math.max(out.length * 2, loaded + value.length));
      grown.set(out.subarray(0, loaded));
      out = grown;
    }
    out.set(value, loaded);
    loaded += value.length;
    onProgress?.({ label, loaded, total, fromCache });
  }
  if (loaded !== total) throw new Error(`Incomplete download of ${label}: ${loaded} of ${total} bytes`);
  return out;
}
var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function cacheNameFor(manifest, prefix = CACHE_PREFIX) {
  return `${prefix}${manifest.id}`;
}
async function pruneOldCaches(manifest, prefix = CACHE_PREFIX) {
  if (typeof caches === "undefined") return [];
  const current = cacheNameFor(manifest, prefix);
  const sameLanguage = `${prefix}${manifest.language}@`;
  const deleted = [];
  for (const name of await caches.keys()) {
    if (name.startsWith(sameLanguage) && name !== current && await caches.delete(name)) deleted.push(name);
  }
  return deleted;
}
function createWebHost(options) {
  const { ort, manifest, onProgress } = options;
  const doFetch = options.fetch ?? ((input, init) => fetch(input, init));
  const attempts = Math.max(1, options.attempts ?? 3);
  const retryDelayMs = options.retryDelayMs ?? 500;
  const modelBase = (options.modelBaseUrl ?? manifest.modelBaseUrl).replace(/\/$/, "");
  const voiceBase = (options.voiceBaseUrl ?? modelBase).replace(/\/$/, "");
  const voiceFiles = new Map(manifest.voices.map((v) => [v.file, v]));
  const urlFor = (file) => /^[a-z][a-z0-9+.-]*:/i.test(file) || file.startsWith("/") ? file : `${voiceFiles.has(file) ? voiceBase : modelBase}/${file}`;
  const expected = (file) => {
    const a = assetFor(manifest, file) ?? voiceFiles.get(file);
    return a && a.sha256 ? { sha256: a.sha256, bytes: a.bytes } : null;
  };
  const inFlight = /* @__PURE__ */ new Map();
  let cachePromise = null;
  const openCache = () => cachePromise ??= (async () => {
    if (options.cache === false || typeof caches === "undefined") return null;
    try {
      return await caches.open(cacheNameFor(manifest, options.cachePrefix));
    } catch {
      return null;
    }
  })();
  async function verify(file, bytes) {
    const want = expected(file);
    if (!want) return;
    if (bytes.byteLength !== want.bytes) throw new AssetIntegrityError(`${file}: expected ${want.bytes} bytes, got ${bytes.byteLength}`);
    const got = await sha256Hex(bytes);
    if (got !== want.sha256) throw new AssetIntegrityError(`${file}: SHA-256 mismatch (expected ${want.sha256}, got ${got})`);
  }
  async function fromNetwork(url, file, label) {
    let lastError = null;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      let res;
      try {
        res = await doFetch(url);
      } catch (err) {
        lastError = err;
        if (attempt < attempts) await sleep(retryDelayMs * attempt);
        continue;
      }
      if (res.ok) {
        try {
          const bytes = await readBody(res, label, false, onProgress);
          await verify(file, bytes);
          return bytes;
        } catch (err) {
          if (err instanceof AssetIntegrityError) throw err;
          lastError = err;
          if (attempt < attempts) await sleep(retryDelayMs * attempt);
          continue;
        }
      }
      lastError = new Error(`Failed to fetch ${label} (${url}): HTTP ${res.status}`);
      if (!(res.status === 429 || res.status >= 500) || attempt === attempts) throw lastError;
      const retryAfter = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 30) * 1e3 : retryDelayMs * attempt);
    }
    throw lastError instanceof Error ? lastError : new Error(`Failed to fetch ${label}`);
  }
  async function download(file, label) {
    const url = urlFor(file);
    const cache = await openCache();
    if (cache) {
      try {
        const hit = await cache.match(url);
        if (hit) {
          const bytes2 = await readBody(hit, label, true, onProgress);
          const want = expected(file);
          if (!want || bytes2.byteLength === want.bytes) return bytes2;
          await cache.delete(url);
        }
      } catch {
      }
    }
    const bytes = await fromNetwork(url, file, label);
    if (cache) {
      const headers = { "content-length": String(bytes.byteLength), "content-type": "application/octet-stream" };
      cache.put(url, new Response(bytes, { headers })).catch(() => {
      });
    }
    return bytes;
  }
  const prefetched = /* @__PURE__ */ new Map();
  function fetchOnce(file, label) {
    const url = urlFor(file);
    const early = prefetched.get(url);
    if (early) {
      prefetched.delete(url);
      return early;
    }
    let p = inFlight.get(url);
    if (!p) {
      const created = download(file, label);
      inFlight.set(url, created);
      created.catch(() => {
      }).finally(() => {
        if (inFlight.get(url) === created) inFlight.delete(url);
      });
      p = created;
    }
    return p;
  }
  return {
    tensor: (type, data, dims) => new ort.Tensor(type, data, dims),
    readAsset: (filename, label) => fetchOnce(filename, label),
    prefetch(filename, label) {
      const url = urlFor(filename);
      if (prefetched.has(url)) return;
      const p = fetchOnce(filename, label);
      p.catch(() => {
      });
      prefetched.set(url, p);
    },
    async loadModel({ stem, filename, transform }) {
      let bytes = await fetchOnce(filename, stem);
      if (transform) bytes = transform(bytes);
      return ort.InferenceSession.create(bytes, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
        ...options.sessionOptions
      });
    }
  };
}

// src/index.ts
function chunksToWavBlob(chunks, sampleRate = 24e3) {
  return new Blob([wavFromChunks(chunks, sampleRate).buffer], { type: "audio/wav" });
}
export {
  AssetIntegrityError,
  BUILD_ID,
  DEFAULT_ORT_BASE_URL,
  ENGLISH,
  GERMAN,
  MANIFESTS,
  ORT_VERSION,
  PRECISION_STEMS,
  PocketTTS,
  PocketTTSEngine,
  SentencePieceTokenizer,
  StreamPlayer,
  adaptiveStartSeconds,
  cacheCapacityFor,
  cacheNameFor,
  chunksToWavBlob,
  createSeededRandom,
  createWebHost,
  decodeAudioFile,
  decodeWav,
  downloadBytes,
  dynamicCacheRules,
  encodeNpyFloat32,
  estimateSpeechSeconds,
  filesFor,
  framesAfterEosForWordCount,
  makeCacheDynamic,
  makeRecord,
  median,
  modelFilename,
  normalizePunctuation,
  parseNpyFloat32,
  prepareReferenceAudio,
  prepareTextPrompt,
  pruneOldCaches,
  requireBos,
  requireGermanBos,
  requiredModelStems,
  resampleLinear,
  resizeCacheData,
  scheduledReplay,
  sha256Hex,
  simulateLivePlayback,
  splitIntoChunks,
  splitTextIntoSentences,
  startLatency,
  summarize,
  utf8Decode,
  utf8Encode,
  validateEmbedding,
  valueInfoDims,
  wavFromChunks
};
