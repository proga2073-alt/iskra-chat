const enc = new TextEncoder(),
  dec = new TextDecoder();
const clean = (s) => s.toLowerCase().replaceAll('ё', 'е').replaceAll('’', "'").replaceAll('–', '—');
const split = (s) => clean(s).match(/[a-zа-я_]+|[0-9]|[^\s\p{L}\p{N}_]|\p{L}+/gu) || [];
const plain = (s) => s.match(/[\p{L}\p{M}\p{N}_]+(?:[-’'][\p{L}\p{M}\p{N}_]+)*|[^\s\p{L}\p{N}_]/gu) || [];
let ranks, rawBytes, projections;
function initBPE() {
  if (ranks) return;
  ranks = new Map();
  rawBytes = [];
  for (const [key, id] of Object.entries(D_bpe.special)) rawBytes[id] = [...enc.encode(key)];
  D_bpe.byte.forEach((v, i) => (rawBytes[v] = [i]));
  const pairs = new Uint32Array(bytes(D_bpe.pairs).buffer);
  for (let i = 0; i < pairs.length; i += 2) {
    const l = pairs[i],
      r = pairs[i + 1],
      id = i / 2 + 259;
    ranks.set(l * 131072 + r, id);
    rawBytes[id] = [...rawBytes[l], ...rawBytes[r]];
  }
}
const regex = D_bpe.splits.map((s) => new RegExp('(' + s + ')', 'gu'));
function tokenize(text) {
  initBPE();
  let pieces = [text];
  for (const re of regex) pieces = pieces.flatMap((p) => p.split(re).filter(Boolean));
  let index = 0,
    ids = [],
    offsets = [];
  for (const piece of pieces) {
    const tokens = [];
    for (const c of piece) {
      for (const b of enc.encode(c)) tokens.push([D_bpe.byte[b], index, index + 1]);
      index++;
    }
    for (;;) {
      let at = -1,
        win = Infinity;
      for (let i = 1; i < tokens.length; i++) {
        const rank = ranks.get(tokens[i - 1][0] * 131072 + tokens[i][0]);
        if (rank < win) {
          at = i;
          win = rank;
        }
      }
      if (at < 0) break;
      tokens.splice(at - 1, 2, [win, tokens[at - 1][1], tokens[at][2]]);
    }
    for (const [id, a, b] of tokens) {
      ids.push(id);
      offsets.push([a, b]);
    }
  }
  return { ids, offsets, count: ids.length, tokenizer: 'unsloth/DeepSeek-V4.1-Flash-1017-GGUF' };
}
const sigmoid = (x) => 1 / (1 + Math.exp(-x));
function spelling(word, id) {
  if (!projections) {
    const m = (projections = params(D_params.subwords));
    m.index = new Map(Array.from(m.indices, (id, i) => [id, i + 1]));
    for (const k of ['ih', 'hh'])
      for (const v of ['weight', 'bias']) m[k + '.' + v] = m['gru.' + v + '_' + k + '_l0'];
  }
  const m = projections,
    units = tokenize(word).ids.flatMap((i) =>
      m.index.has(i) ? [m.index.get(i)] : rawBytes[i].map((b) => m.index.get(D_bpe.byte[b])),
    );
  const h = new Float32Array(160);
  for (const i of units) {
    const a = linear(m['embedding.weight'].subarray(i * 96, i * 96 + 96), m, 'ih'),
      b = linear(h, m, 'hh');
    for (let j = 0; j < 160; j++) {
      const reset = sigmoid(a[j] + b[j]),
        update = sigmoid(a[j + 160] + b[j + 160]);
      h[j] = (1 - update) * Math.tanh(a[j + 320] + reset * b[j + 320]) + update * h[j];
    }
  }
  const y = linear(h, m, 'out'),
    token = params(primary.weights)['token.weight'].subarray(id * 160, id * 160 + 160);
  const factor = (0.2 * Math.hypot(...token)) / Math.max(Math.hypot(...y), 1e-8);
  return y.map((v) => v * factor);
}
function encodeChat(model, turns, raw) {
  const ids = [4],
    slots = new Map(),
    literals = new Map(),
    extras = new Map();
  for (let j = 0; j < turns.length; j++) {
    ids.push(j % 2 ? 8 : 7);
    if (!model.copy) {
      ids.push(...split(turns[j]).map((w) => model.token(w)));
      continue;
    }
    for (const s of plain(turns[j])) {
      const w = clean(s),
        i = model.token(w);
      if (/^\d+(-\d+)*$/.test(w)) {
        for (const ch of w) ids.push(D_base.ids.get(ch));
        continue;
      }
      if (i !== 1 && !nameSet.has(w)) {
        ids.push(i);
        continue;
      }
      if (!slots.has(w) && slots.size < 8 && s.length <= 256) {
        const id = copyIds[slots.size];
        slots.set(w, id);
        literals.set(id, s);
      }
      if (model.spelling) extras.set(ids.length, s);
      ids.push(slots.get(w) ?? 1);
    }
  }
  ids.push(6);
  const max = raw ? 256 : 160,
    skip = Math.max(0, ids.length - max);
  if (skip) ids.splice(2, skip);
  const delta = new Map(),
    vectors = new Map();
  for (const [pos, w] of extras) {
    if (pos < 2 + skip) continue;
    const id = ids[pos - skip];
    if (!vectors.has(w)) vectors.set(w, spelling(w, id));
    delta.set(pos - skip, vectors.get(w));
  }
  return { ids, literals, delta, skip };
}
function display(model, ids, literals = new Map(), cap = true) {
  let sentence = cap;
  const words = ids.map((i) => {
    let w = D_base.words[i];
    w = Object.hasOwn(model.casing, w) ? model.casing[w] : w;
    if (sentence && w !== 'print') w = w.charAt(0).toUpperCase() + w.slice(1);
    sentence = ['.', '?', '!'].includes(w);
    return w;
  });
  return words
    .join(' ')
    .replace(/([а-яё]) - (?=[а-яё])/gi, '$1-')
    .replace(/ +([.,!?:)»])/g, '$1')
    .replace(/([«(]) /g, '$1')
    .replace(/(\d) (?=\d)/g, '$1')
    .replace(/(\w+) \(/g, '$1(')
    .replace(/<copy([0-7])>/g, (_, n) => literals.get(copyIds[+n]) || '');
}
function talk(ctx) {
  const raw = ctx.mode === 'raw',
    story = ctx.mode === 'story',
    window = raw ? 256 : 160;
  let input;
  if (story) {
    input = { ids: [5, ...split(ctx.q).map((w) => ctx.model.token(w))] };
    if (input.ids.length > 160) throw Error('Сократите начало истории до 159 токенов.');
  } else {
    const turns = [ctx.q];
    let n = plain(ctx.q).reduce((a, s) => a + (/^\d+$/.test(s) ? s.length : 1), 3);
    for (let j = ctx.hist.length - 1; j >= 0; j--) {
      const { user, assistant } = ctx.hist[j];
      n += plain(user).length + plain(assistant).length + 2;
      if (n > window || (!raw && turns.length > 1)) break;
      turns.unshift(user, assistant);
      ctx.context_turn = j + 1;
    }
    input = encodeChat(ctx.model, turns, raw);
    if (input.skip) {
      ctx.skipped_prompt_tokens = input.skip;
      ctx.mark('Пропущено токенов в начале запроса · ' + input.skip);
    }
  }
  ctx.prompt = input.ids.length;
  ctx.mark('Генерация по одному токену · на входе ' + ctx.prompt + ' из ' + window);
  const { ids, stop } = generate(ctx, 'model', input.ids, { delta: input.delta });
  return response(
    ctx,
    raw ? 'raw' : 'model',
    display(ctx.model, ids, input.literals, !story || !ctx.q),
    ids.length + Number(stop),
    stop,
  );
}
