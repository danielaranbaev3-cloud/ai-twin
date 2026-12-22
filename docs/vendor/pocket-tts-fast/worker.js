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
    const engine2 = new _PocketTTSEngine(host, options);
    await engine2.init();
    return engine2;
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
  const { ort: ort2, manifest, onProgress } = options;
  const doFetch = options.fetch ?? ((input, init2) => fetch(input, init2));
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
    tensor: (type, data, dims) => new ort2.Tensor(type, data, dims),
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
      return ort2.InferenceSession.create(bytes, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
        ...options.sessionOptions
      });
    }
  };
}

// src/protocol.ts
var BUILD_ID = true ? "0.2.0-alpha.0+9440e8a2d44e" : "dev";

// src/worker.ts
var scope = self;
var ort = null;
var engine = null;
var config = null;
var threads = 1;
function post(msg, transfer = []) {
  scope.postMessage(msg, transfer);
}
async function loadOrt(cfg) {
  if (ort) return ort;
  post({ type: "status", status: "loading-runtime" });
  const base = cfg.ortBaseUrl.endsWith("/") ? cfg.ortBaseUrl : `${cfg.ortBaseUrl}/`;
  const mod = await import(
    /* webpackIgnore: true */
    /* @vite-ignore */
    `${base}ort.wasm.min.mjs`
  );
  const loaded = mod.default ?? mod;
  loaded.env.wasm.wasmPaths = base;
  loaded.env.wasm.simd = true;
  const hw = globalThis.navigator?.hardwareConcurrency || 4;
  threads = scope.crossOriginIsolated ? Math.max(1, Math.min(hw, cfg.maxThreads)) : 1;
  loaded.env.wasm.numThreads = threads;
  ort = loaded;
  return loaded;
}
async function init(cfg) {
  const manifest = MANIFESTS[cfg.language];
  if (!manifest) throw new Error(`Unsupported language: ${cfg.language}. Supported: ${Object.keys(MANIFESTS).join(", ")}`);
  if (!(cfg.precision in PRECISION_STEMS)) throw new Error(`Unknown precision: ${cfg.precision}`);
  const ortModule = await loadOrt(cfg);
  if (cfg.cache) pruneOldCaches(manifest).catch(() => {
  });
  const host = createWebHost({
    ort: ortModule,
    manifest,
    modelBaseUrl: cfg.modelBaseUrl ?? void 0,
    voiceBaseUrl: cfg.voiceBaseUrl ?? void 0,
    cache: cfg.cache,
    onProgress: (p) => post({ type: "progress", ...p })
  });
  engine = await PocketTTSEngine.load(host, {
    quantizedStems: PRECISION_STEMS[cfg.precision],
    dynamicCache: cfg.dynamicCache ? "patch" : false,
    temperature: cfg.temperature,
    seed: cfg.seed,
    onStatus: (s) => post({ type: "status", ...s })
  });
  config = cfg;
  return {
    build: BUILD_ID,
    language: manifest.language,
    modelId: manifest.id,
    precision: cfg.precision,
    sampleRate: engine.sampleRate,
    loadedFiles: engine.info.loadedModelFiles,
    dynamicCache: cfg.dynamicCache,
    requestedThreads: cfg.maxThreads,
    actualThreads: threads,
    crossOriginIsolated: Boolean(scope.crossOriginIsolated),
    executionProvider: "wasm",
    ortVersion: ortModule.env.versions?.web ?? null
  };
}
function requireEngine() {
  if (!engine) throw new Error("Engine is not loaded.");
  return engine;
}
async function useVoice(id) {
  const e = requireEngine();
  const voice = MANIFESTS[config.language].voices.find((v) => v.id === id);
  if (!voice) throw new Error(`Unknown stock voice: ${id}`);
  return e.loadEmbeddingAsset(voice.file, `stock:${id}`);
}
scope.onmessage = async (e) => {
  const req = e.data;
  const { id } = req;
  try {
    let result;
    const transfer = [];
    switch (req.type) {
      case "init":
        result = await init(req.payload);
        break;
      case "useVoice":
        result = { ref: await useVoice(req.payload.id) };
        break;
      case "encodeVoice": {
        const embedding = await requireEngine().encodeVoice(req.payload.audio);
        transfer.push(embedding.data.buffer);
        result = embedding;
        break;
      }
      case "loadVoiceEmbedding": {
        const { data, shape, ref } = req.payload;
        result = { ref: await requireEngine().loadVoiceEmbedding({ data, shape }, ref) };
        break;
      }
      case "generate": {
        const { text, voiceRef, deliveryFrames, firstChunkFrames, maxFrames } = req.payload;
        result = {
          metrics: await requireEngine().generate(text, voiceRef, {
            deliveryFrames,
            firstChunkFrames,
            maxFrames: maxFrames ?? void 0,
            onChunk: (audio, meta) => post({ type: "chunk", audio, meta }, [audio.buffer])
          })
        };
        break;
      }
      case "stop":
        engine?.stop();
        result = { ok: true };
        break;
    }
    post({ id, type: "result", result }, transfer);
  } catch (err) {
    post({ id, type: "error", error: err instanceof Error ? err.message : String(err) });
  }
};
