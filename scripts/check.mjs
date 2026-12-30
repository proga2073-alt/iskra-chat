import backend from '../worker/index.js';
import assert from 'node:assert/strict';
for (const [prompt, params, method] of [
  ['Привет', {}, 'model'],
  ['Что такое Python?', { mode: 'raw' }, 'raw'],
  ['Как тебя зовут?', {}, 'model'],
  ['кот', { tool: 'dictionary' }, 'dictionary'],
  ['apple', { tool: 'dictionary' }, 'dictionary'],
  ['Сколько будет 2+2 носка?', {}, 'calculator'],
  ['напиши сообщение про озеро Байкал', {}, 'report'],
  ['Включи свет на кухне', { mode: 'command' }, 'command'],
  ['Однажды маленький робот', { mode: 'story' }, 'model'],
  ['Scegli 317 numeri interi da 1 a 355', {}, 'numbers'],
  ['Напиши простую игру на HTML', {}, 'html'],
  ['Объясни подробно, как работает нейросеть', {}, 'lesson'],
  ['Напиши программу на Python которая будет раз в секунду выводить слово пользователя', {}, 'python'],
]) {
  const before = Date.now();
  const r = await backend.fetch(
    new Request('https://test/v1/generate', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt, seed: 42, ...params }),
    }),
    {},
  );
  const a = await r.json();
  console.log(Date.now() - before, method, a.method, JSON.stringify(a.result ?? a.detail).slice(0, 155));
  assert.equal(a.method, method);
  if (method === 'numbers') assert.equal(a.result.split(' ').length, 317);
}
console.log(process.memoryUsage());
for (const path of ['/', '/health', '/static/chat.js', '/v1/models']) {
  const res = await backend.fetch(new Request('https://test' + path), {});
  assert.equal(res.status, 200);
  assert(!res.headers.has('location'));
  assert(!res.headers.has('set-cookie'));
  if (path === '/health') assert.equal((await res.json()).requires_key, false);
}
const events = await backend.fetch(
  new Request('https://test/v1/generate/events', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ prompt: 'Привет!', mode: 'raw', seed: 42 }),
  }),
  {},
);
const rows = (await events.text())
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l));
assert.equal(rows.at(-1).answer.method, 'raw');
assert(rows.at(-1).answer.result.length > 0);
const write = await backend.fetch(new Request('https://test/import/ru', { method: 'PUT', body: 'abc' }), {});
assert.equal(write.status, 404);
