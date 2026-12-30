// CPU inference using the project's row-quantized transformer matrices.
// Only weights and public reference data are shared between requests.
function bytes(b64) {
  const s = atob(b64),
    out = new Uint8Array(s.length);
  for (let i = 0; i < out.length; i++) out[i] = s.charCodeAt(i);
  return out;
}
// Checkpoints share the ordering of the first N tokens, not the transformer
// weights. Never change a global "active" version while serving requests.
function checkpoint(version, source, weights, parameters) {
  const { config, casing } = source;
  const size = config.base_vocab || config.vocab;
  const copy = D_base.words.slice(0, size).includes('<copy7>');
  return {
    id: 'iskra-' + version,
    version,
    weights,
    parameters,
    casing,
    size,
    vocab: config.vocab,
    copy,
    code: version === D_base.version || version === '1.3.1',
    lessons: version === D_base.version,
    spelling: version === D_base.version,
    token(word) {
      const id = D_base.ids.get(word);
      return id < size ? id : 1;
    },
  };
}
const primary = checkpoint(D_base.version, D_base, D_params.model, 2120512);
const checkpoints = new Map([[primary.id, primary]]);
for (const [version, source] of Object.entries(D_archives)) {
  const model = checkpoint(version, source, source.weights, source.parameters);
  checkpoints.set(model.id, model);
}
const cacheWeights = new Map();
function params(weights) {
  if (cacheWeights.has(weights)) return cacheWeights.get(weights);
  const out = {};
  for (const [k, v] of Object.entries(weights)) {
    if (typeof v[1] !== 'string') {
      out[k] = Float32Array.from(v);
      continue;
    }
    const [cols, b64] = v,
      bin = bytes(b64),
      rows = bin.length / (cols + 4);
    const scales = new Float32Array(bin.buffer, 0, rows),
      q = new Int8Array(bin.buffer, rows * 4);
    const w = (out[k] = new Float32Array(rows * cols));
    for (let i = 0, k = 0; i < rows; i++) for (let j = 0; j < cols; j++, k++) w[k] = q[k] * scales[i];
  }
  cacheWeights.set(weights, out);
  return out;
}
function dot(a, b, i, n) {
  let s = 0;
  for (let j = 0; j < n; j += 4, i += 4)
    s += a[j] * b[i] + a[j + 1] * b[i + 1] + a[j + 2] * b[i + 2] + a[j + 3] * b[i + 3];
  return s;
}
function linear(x, m, key, count = 0) {
  const w = m[key + '.weight'],
    b = m[key + '.bias'];
  const y = new Float32Array(count || w.length / x.length);
  for (let i = 0; i < y.length; i++) y[i] = dot(x, w, i * x.length, x.length) + (b ? b[i] : 0);
  return y;
}
function add(a, b) {
  for (let i = 0; i < a.length; i++) a[i] += b[i];
  return a;
}
function norm(x, m, key) {
  const w = m[key + '.weight'],
    b = m[key + '.bias'],
    y = new Float32Array(x.length);
  let a = 0,
    v = 0;
  for (const z of x) a += z;
  a /= x.length;
  for (const z of x) v += (z - a) ** 2;
  v = 1 / Math.sqrt(v / x.length + 1e-5);
  for (let i = 0; i < x.length; i++) y[i] = (x[i] - a) * v * w[i] + b[i];
  return y;
}
function gelu(a) {
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    a[i] = x * 0.5 * (1 + Math.tanh(0.7978845608 * (x + 0.044715 * x * x * x)));
  }
  return a;
}
function attention(qkv, kv, t) {
  const y = new Float32Array(160),
    scores = new Float32Array(t + 1);
  kv.k.set(qkv.subarray(160, 320), t * 160);
  kv.v.set(qkv.subarray(320), t * 160);
  for (let h = 0; h < 160; h += 32) {
    let hi = -Infinity,
      total = 0;
    const q = qkv.subarray(h, h + 32);
    for (let i = 0; i <= t; i++) {
      const s = dot(q, kv.k, i * 160 + h, 32) * 0.1767766953;
      scores[i] = s;
      hi = Math.max(hi, s);
    }
    for (let i = 0; i <= t; i++) total += scores[i] = Math.exp(scores[i] - hi);
    for (let i = 0; i <= t; i++) {
      const p = scores[i] / total,
        offset = i * 160;
      for (let j = h; j < h + 32; j++) y[j] += p * kv.v[offset + j];
    }
  }
  return y;
}
function transformer(model, kind, window) {
  const base = params(model.weights),
    m = kind === 'model' ? base : params(D_params[kind]);
  const pos = m['position.weight'] || base['position.weight'];
  const kv = Array.from({ length: 4 }, () => ({
    k: new Float32Array(window * 160),
    v: new Float32Array(window * 160),
  }));
  return function step(id, t, delta, emit, adapter = false) {
    const x = m['token.weight'].slice(id * 160, id * 160 + 160);
    const r = window === 256 ? (t * 159) / 255 : t;
    const j = Math.floor(r),
      f = r - j;
    for (let i = 0; i < 160; i++) x[i] += pos[j * 160 + i] * (1 - f) + (f ? pos[(j + 1) * 160 + i] * f : 0);
    if (delta) add(x, delta);
    for (let l = 0; l < 4; l++) {
      const key = 'blocks.' + l + '.';
      const qkv = linear(norm(x, base, key + 'norm1'), base, key + 'qkv');
      add(x, linear(attention(qkv, kv[l], t), base, key + 'out'));
      add(x, linear(gelu(linear(norm(x, base, key + 'norm2'), base, key + 'ff.0')), base, key + 'ff.2'));
      if (adapter) {
        const a = 'adapters.' + l + '.';
        add(x, linear(gelu(linear(norm(x, m, a + '0'), m, a + '1')), m, a + '3'));
      }
    }
    if (emit) return linear(norm(x, base, 'norm'), m, 'token', kind === 'model' && !adapter ? model.size : 0);
  };
}
function randomStream(seed) {
  if (seed === undefined || seed === null) seed = crypto.getRandomValues(new Uint32Array(1))[0];
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
function choice(s, temp, rng) {
  let hi = -Infinity,
    best = 0;
  for (let i = 0; i < s.length; i++)
    if (s[i] > hi) {
      hi = s[i];
      best = i;
    }
  if (!temp || hi === -Infinity) return best;
  let sum = 0;
  for (let i = 0; i < s.length; i++) sum += s[i] = Math.exp((s[i] - hi) / temp);
  let draw = rng() * sum;
  for (let i = 0; i < s.length; i++) if ((draw -= s[i]) < 0) return i;
  return best;
}
function estimate(scores, words, ctx) {
  const idx = Array.from(scores.keys())
    .sort((i, j) => scores[j] - scores[i])
    .slice(0, 3);
  const hi = scores[idx[0]];
  let sum = 0;
  for (const s of scores) sum += Math.exp(s - hi);
  ctx.first_tokens = idx
    .filter((i) => i > 8 && words[i].length <= 25 && !words[i].startsWith('<'))
    .map((i) => ({ token: words[i], probability: +(Math.exp(scores[i] - hi) / sum).toFixed(5) }));
}
const vocabs = { model: D_base, practice: D_practice, extended: D_extended };
for (const v of Object.values(vocabs)) v.ids = new Map(v.words.map((s, i) => [s, i]));
const copyIds = Array.from({ length: 8 }, (_, i) => D_base.ids.get('<copy' + i + '>'));
const nameSet = new Set(D_base.names.map((w) => w.toLowerCase().replaceAll('ё', 'е')));
const nameIds = [...nameSet].map((n) => D_base.ids.get(n)).filter((n) => n != null);
function generate(ctx, kind, prompt, opt = {}) {
  const raw = ctx.mode === 'raw',
    adapter = kind !== 'model' || !!opt.adapter;
  const { words } = vocabs[kind];
  let window = kind === 'extended' ? 384 : raw && prompt.length > 160 ? 256 : 160;
  let step = transformer(ctx.model, kind, window),
    scores,
    pos = 0;
  const seq = [...prompt],
    output = [];
  const temp = opt.temp ?? ctx.temp;
  for (let n = 0; n < Math.min(ctx.limit, opt.limit ?? 1024); n++) {
    if (pos === window) {
      if (raw && window === 160) {
        window = 256;
        step = transformer(ctx.model, kind, window);
      }
      pos = 0;
    }
    if (pos === 0) {
      const offset = seq.length > window ? seq.length - Math.floor(window * 0.75) : 0;
      for (let j = offset; j < seq.length; j++)
        scores = step(seq[j], pos++, opt.delta?.get(j), j === seq.length - 1, adapter);
    } else scores = step(seq.at(-1), pos++, null, true, adapter);
    for (let i = 0; i < 9; i++) if (i !== 2) scores[i] = -Infinity;
    if (kind === 'model') {
      if (ctx.model.copy) for (const i of copyIds) if (!prompt.includes(i)) scores[i] = -Infinity;
      if (!raw) for (const i of nameIds) if (i < scores.length && !prompt.includes(i)) scores[i] = -Infinity;
      if (adapter) for (let i = 3088; i < 3094; i++) scores[i] = -Infinity;
    }
    if (n === 0 && !opt.hide && kind !== 'practice') estimate(scores, words, ctx);
    if (!raw && temp) {
      if (kind === 'model' && ctx.mode === 'chat' && n > 1 && /^\p{L}/u.test(words[output.at(-1)])) {
        for (let i = 0; i < n - 1; i++) if (output[i] === output.at(-1)) scores[output[i + 1]] -= 3.5;
      }
      const top = Array.from(scores.keys())
        .sort((i, j) => scores[j] - scores[i])
        .slice(0, kind === 'model' ? 12 : 6);
      const floor = adapter ? scores[top[0]] - 1.8 : -Infinity;
      const mass = top.map((i) => (scores[i] < floor ? 0 : Math.exp((scores[i] - scores[top[0]]) / temp))),
        all = mass.reduce((a, b) => a + b);
      let accum = 0;
      const keep = new Set();
      for (let i = 0; i < top.length && accum < 0.92 * all; i++) {
        keep.add(top[i]);
        accum += mass[i];
      }
      for (let i = 0; i < scores.length; i++) if (!keep.has(i)) scores[i] = -Infinity;
    }
    const idx = choice(scores, temp, ctx.rng);
    if (idx === 2) return { ids: output, stop: true };
    output.push(idx);
    seq.push(idx);
  }
  return { ids: output, stop: false };
}
