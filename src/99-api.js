const aliases = { iskra: 'chat', 'iskra-raw': 'raw', 'iskra-story': 'story', 'iskra-command': 'command' };
const catalog = [...checkpoints.values()].map(({ id, version, parameters, vocab, code, lessons }) => ({
  id,
  model_version: version,
  parameters,
  vocab_size: vocab,
  code,
  lessons,
}));
const apiVersion = '1.11.0-web';
function postSchema(input) {
  const operation = { responses: { 200: { description: 'Результат' } } };
  if (input) {
    const properties = {
      model: { type: 'string', default: primary.id, enum: [...checkpoints.keys(), ...Object.keys(aliases)] },
      mode: { type: 'string', enum: Object.values(aliases) },
      [input]: input === 'messages' ? { type: 'array', items: { type: 'object' } } : { type: 'string' },
    };
    const schema = { type: 'object', required: [input], properties };
    operation.requestBody = { required: true, content: { 'application/json': { schema } } };
  }
  return { post: operation };
}
const apiSchema = {
  openapi: '3.1.0',
  info: { title: 'Искра', version: apiVersion },
  paths: {
    '/v1/models': { get: { responses: { 200: { description: 'Версии Искры и совместимые псевдонимы' } } } },
    '/v1/generate': postSchema('prompt'),
    '/v1/generate/events': postSchema('prompt'),
    '/v1/chat/completions': postSchema('messages'),
    '/v1/tokenize': postSchema(),
    '/v1/detokenize': postSchema(),
  },
};
const health = {
  model: 'iskra',
  status: 'ok',
  default_model: primary.id,
  models: catalog,
  model_version: primary.version,
  api_version: apiVersion,
  parameters: primary.parameters,
  precision: 'int8',
  dictionaries: { ru: { entries: 286201, forms: 2374213 }, en: { entries: 146288, forms: 13986 } },
  internet_sources: ['Wikipedia', 'Open-Meteo', 'MET Norway'],
  context: 160,
  raw_context: 256,
  extended: { context: 384 },
  max_tokens: 1024,
  max_prompt_chars: 4096,
  history_pairs: 12,
  requires_key: false,
  tokenizer: { vocab_size: 129280 },
  vocab_size: primary.vocab,
};
function response(ctx, method, result, n, stop = true, sources = []) {
  return {
    model: ctx.modelId,
    model_version: ctx.model.version,
    mode: ctx.mode,
    method,
    result,
    sources,
    finish_reason: stop ? 'stop' : 'length',
    usage: { prompt_tokens: ctx.prompt, completion_tokens: n, total_tokens: ctx.prompt + n },
    activity: {
      elapsed_ms: Date.now() - ctx.start,
      steps: ctx.steps,
      first_tokens: ctx.first_tokens,
      context_turn: ctx.context_turn,
      history_pairs: ctx.hist.length,
      skipped_prompt_tokens: ctx.skipped_prompt_tokens,
      max_tokens: ctx.limit,
    },
  };
}
function context(data) {
  const { model: modelId = 'iskra' } = data;
  const model =
    typeof modelId === 'string' && (Object.hasOwn(aliases, modelId) ? primary : checkpoints.get(modelId));
  if (!model) throw Error('Неизвестная модель. Доступные версии перечислены в /v1/models.');
  const mode = data.mode === undefined ? (aliases[modelId] ?? 'chat') : data.mode;
  const {
    prompt,
    history: hist = [],
    temperature: temp = mode === 'story' ? 0.82 : 0.76,
    max_tokens: limit = 1024,
    tool = 'auto',
    seed,
  } = data;
  if (modelId !== 'iskra' && Object.hasOwn(aliases, modelId) && mode !== aliases[modelId])
    throw Error('Режим не совпадает с псевдонимом модели.');
  if (
    !Object.values(aliases).includes(mode) ||
    typeof prompt !== 'string' ||
    (!prompt.trim() && mode !== 'story') ||
    [...prompt].length > 4096
  )
    throw Error('Проверьте режим и длину сообщения.');
  if (
    !Array.isArray(hist) ||
    hist.length > 12 ||
    hist.some(
      (p) =>
        !p ||
        typeof p.user !== 'string' ||
        typeof p.assistant !== 'string' ||
        p.user.length > 4096 ||
        p.assistant.length > 16000,
    )
  )
    throw Error('Проверьте историю диалога.');
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 1024 ||
    typeof temp !== 'number' ||
    temp < 0 ||
    temp > 1 ||
    (seed != null && (!Number.isInteger(seed) || seed < 0 || seed > 4294967295))
  )
    throw Error('Проверьте параметры генерации.');
  if (
    !['auto', 'off', 'web', 'dictionary'].includes(tool) ||
    (mode !== 'chat' && !['auto', 'off'].includes(tool))
  )
    throw Error('Инструменты доступны в режиме «Диалог».');
  const ctx = {
    model,
    modelId,
    mode,
    q: prompt.trim(),
    hist,
    temp,
    limit,
    tool,
    rng: randomStream(seed),
    prompt: split(prompt).length + 3,
    start: Date.now(),
    steps: [],
    first_tokens: [],
    context_turn: null,
    skipped_prompt_tokens: 0,
    mark(label) {
      const step = { label, at_ms: Date.now() - this.start };
      this.steps.push(step);
      this.emit?.(step);
    },
  };
  return ctx;
}
async function answer(ctx, env) {
  ctx.mark(ctx.mode === 'raw' ? 'Токенизация запроса' : 'Разбор запроса');
  if (ctx.mode === 'chat') return await assisted(ctx, env);
  if (ctx.mode === 'command') return command(ctx);
  return talk(ctx);
}
function json(obj, status = 200) {
  return Response.json(obj, {
    status,
    headers: { 'Cache-Control': 'no-store', 'X-Iskra-Version': obj.model_version ?? health.model_version },
  });
}
async function handle(request, env) {
  const path = new URL(request.url).pathname;
  if (['HEAD', 'GET'].includes(request.method)) {
    const file = path === '/' ? '/index.html' : path;
    if (Object.hasOwn(assets, file)) {
      const [type, b64] = assets[file];
      return new Response(request.method === 'HEAD' ? null : bytes(b64), {
        headers: {
          'Content-Type': type + (type.startsWith('text') ? '; charset=utf-8' : ''),
          'Cache-Control': 'no-cache',
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        },
      });
    }
    if (path === '/health') return json(health);
    if (path === '/v1/models')
      return json({
        object: 'list',
        default_model: primary.id,
        data: [
          ...catalog,
          ...Object.entries(aliases).map(([id, mode]) => ({ id, mode, alias_of: primary.id })),
        ].map((item) => ({ ...item, object: 'model', owned_by: 'iskra', created: 0 })),
      });
    if (path === '/openapi.json') return json(apiSchema);
    return json({ detail: 'Страница не найдена.' }, 404);
  }
  if (
    request.method !== 'POST' ||
    ![
      '/v1/generate',
      '/v1/generate/events',
      '/v1/chat/completions',
      '/v1/tokenize',
      '/v1/detokenize',
    ].includes(path)
  )
    return json({ detail: 'Неизвестный маршрут.' }, 404);
  if (!/^application\/json\b/i.test(request.headers.get('content-type') || ''))
    return json({ detail: 'Ожидается JSON.' }, 415);
  if (Number(request.headers.get('content-length')) > 65536) return json({ detail: 'Лимит 64 КБ.' }, 413);
  const reader = request.body?.getReader(),
    chunks = [];
  let length = 0;
  if (reader)
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 65536) {
        await reader.cancel();
        return json({ detail: 'Лимит 64 КБ.' }, 413);
      }
      chunks.push(value);
    }
  let data;
  try {
    data = JSON.parse(await new Blob(chunks).text());
  } catch {
    return json({ detail: 'Некорректный JSON.' }, 400);
  }
  if (!data || typeof data !== 'object') return json({ detail: 'Нужен объект запроса.' }, 422);
  if (path === '/v1/tokenize')
    return typeof data.text === 'string' && data.text.length <= 4096
      ? json(tokenize(data.text))
      : json({ detail: 'Проверьте текст.' }, 422);
  if (path === '/v1/detokenize') {
    initBPE();
    if (
      !Array.isArray(data.ids) ||
      data.ids.length > 16384 ||
      data.ids.some((i) => !Number.isInteger(i) || !rawBytes[i])
    )
      return json({ detail: 'Недопустимые токены.' }, 422);
    try {
      return json({
        text: new TextDecoder('utf-8', { fatal: true }).decode(
          new Uint8Array(data.ids.flatMap((i) => rawBytes[i])),
        ),
      });
    } catch {
      return json({ detail: 'Неполная строка UTF-8.' }, 422);
    }
  }
  const completion = path === '/v1/chat/completions';
  if (completion) {
    const m = data.messages;
    if (
      data.stream ||
      !Array.isArray(m) ||
      !(m.length % 2) ||
      m.length > 25 ||
      m.some((p, i) => !p || p.role !== (i % 2 ? 'assistant' : 'user') || typeof p.content !== 'string')
    )
      return json({ detail: 'Проверьте модель и сообщения.' }, 422);
    data.prompt = m.at(-1).content;
    data.history = m
      .slice(0, -1)
      .filter((_, i) => !(i % 2))
      .map((p, i) => ({ user: p.content, assistant: m[i * 2 + 1].content }));
  }
  let ctx;
  try {
    ctx = context(data);
  } catch (err) {
    return json({ detail: err.message }, 422);
  }
  if (path.endsWith('/events')) {
    return new Response(
      new ReadableStream({
        async start(controller) {
          const emit = (obj) => controller.enqueue(enc.encode(JSON.stringify(obj) + '\n'));
          ctx.emit = (step) => emit({ step });
          try {
            emit({ answer: await answer(ctx, env) });
          } catch {
            emit({
              error: 'Не удалось получить ответ. Сократите запрос или попробуйте ещё раз.',
              status: 500,
            });
          }
          controller.close();
        },
      }),
      {
        headers: {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Iskra-Version': ctx.model.version,
        },
      },
    );
  }
  const a = await answer(ctx, env);
  if (completion)
    return json({
      id: 'chatcmpl-' + crypto.randomUUID(),
      object: 'chat.completion',
      created: Math.floor(Date.now() / 1000),
      model: a.model,
      model_version: a.model_version,
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content: typeof a.result === 'string' ? a.result : JSON.stringify(a.result),
          },
          finish_reason: a.finish_reason,
        },
      ],
      usage: a.usage,
      method: a.method,
      sources: a.sources,
      activity: a.activity,
    });
  return json(a);
}
export default {
  async fetch(request, env) {
    try {
      return await handle(request, env);
    } catch {
      return json({ detail: 'Не удалось получить ответ. Проверьте запрос.' }, 500);
    }
  },
};
