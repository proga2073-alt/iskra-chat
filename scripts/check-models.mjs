import backend from '../worker/index.js';
import assert from 'node:assert/strict';

function request(path, data) {
  const options = data && {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(data),
  };
  return backend.fetch(new Request('https://test' + path, options), {});
}
async function generate(params) {
  const r = await request('/v1/generate', { prompt: 'Привет', seed: 42, ...params });
  assert.equal(r.status, 200);
  const a = await r.json();
  assert.equal(r.headers.get('x-iskra-version'), a.model_version);
  return a;
}
const health = await (await request('/health')).json();
const list = await (await request('/v1/models')).json();
assert.equal(list.default_model, 'iskra-1.4.0');
const ids = list.data.filter((m) => !m.alias_of).map((m) => m.id);
assert.deepEqual(ids, ['iskra-1.4.0', 'iskra-1.3.1', 'iskra-1.2.1']);
assert.deepEqual(
  health.models.map((m) => m.id),
  ids,
);
const replies = await Promise.all(ids.map((model) => generate({ model, mode: 'raw' })));
assert.equal(new Set(replies.map((a) => JSON.stringify(a.activity.first_tokens))).size, ids.length);
assert.equal((await generate({ mode: 'raw' })).result, replies[0].result);
for (const [i, model] of ids.entries()) {
  const version = health.models[i].model_version;
  assert.equal(replies[i].model, model);
  assert.equal(replies[i].model_version, version);
  const events = await request('/v1/generate/events', { model, mode: 'raw', prompt: 'Привет', seed: 42 });
  const a = JSON.parse((await events.text()).trim().split('\n').at(-1)).answer;
  assert.equal(a.model, model);
  assert.equal(a.model_version, version);
  assert.equal(a.result, replies[i].result);
  assert.equal(events.headers.get('x-iskra-version'), version);
  const r = await request('/v1/chat/completions', {
    model,
    mode: 'raw',
    messages: [{ role: 'user', content: 'Привет' }],
    seed: 42,
  });
  const b = await r.json();
  assert.equal(b.model, model);
  assert.equal(b.model_version, version);
  assert.equal(b.choices[0].message.content, a.result);
  const history = [{ user: 'Привет', assistant: replies[(i + 1) % ids.length].result }];
  const c = await generate({ model, history, prompt: 'Как тебя зовут?' });
  assert.equal(c.activity.context_turn, 1);
  assert.equal(c.model, model);
  const story = await generate({
    model,
    mode: 'story',
    prompt: 'Однажды незнакомец открыл аэростат',
    max_tokens: 18,
  });
  assert.ok(story.result.length);
  assert.equal(story.model_version, version);
  const code = await generate({ model, prompt: 'Напиши программу на Python' });
  assert.equal(code.method, health.models[i].code ? 'python' : 'model_limit');
  const lesson = await generate({ model, prompt: 'Объясни подробно алгоритм' });
  assert.equal(lesson.method, health.models[i].lessons ? 'lesson' : 'model_limit');
  const chat = await generate({ model, mode: 'raw', prompt: 'Незнакомый 123 '.repeat(94), max_tokens: 3 });
  assert.equal(chat.usage.prompt_tokens, 256);
  assert.ok(chat.activity.skipped_prompt_tokens > 0);
  console.log(model, a.activity.first_tokens[0], a.result);
}
for (const item of list.data.filter((m) => m.alias_of)) {
  const r = await request('/v1/chat/completions', {
    model: item.id,
    messages: [{ role: 'user', content: 'Привет' }],
    seed: 42,
  });
  const a = await r.json();
  assert.equal(a.model, item.id);
  assert.equal(a.model_version, '1.4.0');
  if (item.mode === 'raw') assert.equal(a.choices[0].message.content, replies[0].result);
}
for (const path of ['/v1/generate', '/v1/generate/events', '/v1/chat/completions']) {
  for (const model of ['nonexistent', 'constructor', null, [], {}, ['iskra-1.2.1']]) {
    const r = await request(path, {
      model,
      prompt: 'Привет',
      messages: [{ role: 'user', content: 'Привет' }],
    });
    assert.equal(r.status, 422);
  }
}
console.log('OK: checkpoints, legacy aliases, history, raw, tools, events, and invalid IDs');
