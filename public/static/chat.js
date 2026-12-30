'use strict';
const $ = (id) => document.getElementById(id);
const input = $('prompt'),
  modal = $('modal'),
  menu = $('menu'),
  thread = $('thread');
const prefix = 'iskra.v2.chat.',
  prefsKey = 'iskra.v2.prefs',
  currentKey = 'iskra.v2.current';
const originalModel = 'iskra-1.4.0';
const models = new Map();
const modelVersion = (id) => models.get(id)?.model_version || id.slice('iskra-'.length);
const turnVersion = (t) => t.data?.model_version || modelVersion(t.model || originalModel);
const validId = (id) => typeof id === 'string' && /^iskra-\d+\.\d+\.\d+$/.test(id);
const narrow = matchMedia('(max-width:780px)');
const chats = new Map(),
  running = new Map(),
  modes = {
    chat: ['Диалог', 'chat', 'Автовыбор инструментов', 'Напишите Искре…'],
    raw: ['Только модель', 'chip', 'Без инструментов и проверки', 'Напишите короткий запрос Искре…'],
    web: ['Интернет', 'web', 'Википедия и погода', 'Тема для поиска или погода в городе…'],
    dictionary: ['Словарь', 'book', 'Русский и английский', 'Введите слово или выражение…'],
    command: ['Команда', 'cmd', 'Команда в формате JSON', 'Например, «Включи свет на кухне»'],
    story: ['История', 'story', 'Продолжение вашей истории', 'Однажды маленький робот…'],
  };
let timer,
  health = {},
  prefs = { limit: 1024, thoughts: true, dark: false, model: originalModel },
  active,
  menuAnchor;
const node = (tag, cls = '', text = '') => {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  return el;
};
function icon(name, cls = '') {
  const ns = 'http://www.w3.org/2000/svg',
    svg = document.createElementNS(ns, 'svg'),
    use = document.createElementNS(ns, 'use');
  use.setAttribute('href', '#i-' + name);
  svg.setAttribute('aria-hidden', 'true');
  if (cls) svg.setAttribute('class', cls);
  svg.append(use);
  return svg;
}
function btn(label, action, name, cls = '') {
  const el = node('button', cls, cls === 'icon' ? '' : label);
  if (name) el.prepend(icon(name));
  if (cls === 'icon') {
    el.title = label;
    el.setAttribute('aria-label', label);
  }
  el.onclick = action;
  return el;
}
function notify(text) {
  const n = $('notice');
  n.textContent = text;
  n.hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => (n.hidden = true), 3200);
}
function store(k, v) {
  try {
    localStorage.setItem(k, JSON.stringify(v));
    return true;
  } catch {
    notify('Не удалось сохранить данные в браузере. Скачайте важные чаты.');
    return false;
  }
}
function save(chat) {
  if (chats.has(chat.id)) store(prefix + chat.id, chat);
}
function refreshPrefs() {
  document.documentElement.classList.toggle('dark', prefs.dark);
  const title = prefs.dark ? 'Светлая тема' : 'Тёмная тема';
  $('theme').replaceChildren(icon(prefs.dark ? 'sun' : 'moon'));
  $('theme').title = title;
  $('theme').setAttribute('aria-label', title);
  $('limit').replaceChildren(icon('tune'), String(prefs.limit));
  $('limit').setAttribute('aria-label', 'Лимит ответа · ' + prefs.limit + ' токенов');
  $('thoughts').setAttribute('aria-pressed', String(prefs.thoughts));
}
function changePref(k, v) {
  prefs[k] = v;
  store(prefsKey, prefs);
  refreshPrefs();
  if (k === 'thoughts') document.querySelectorAll('.thought').forEach((el) => (el.open = v));
}
function load() {
  try {
    Object.assign(prefs, JSON.parse(localStorage.getItem(prefsKey)));
    if (!validId(prefs.model)) prefs.model = originalModel;
    if (![128, 256, 512, 1024].includes(prefs.limit)) prefs.limit = 1024;
    for (const k of Object.keys(localStorage)) {
      if (!k.startsWith(prefix)) continue;
      try {
        const c = JSON.parse(localStorage.getItem(k));
        if (c && k === prefix + c.id && Array.isArray(c.turns) && Object.hasOwn(modes, c.mode)) {
          if (!validId(c.model)) c.model = originalModel;
          chats.set(c.id, c);
        }
      } catch {
        /* Ignore an unreadable record, preserving other chats. */
      }
    }
    active = chats.get(localStorage.getItem(currentKey));
  } catch {
    notify('Браузер ограничил хранение чатов.');
  }
}
function select(chat) {
  closeMenu();
  hideDrawer();
  active = chat || {
    id: crypto.randomUUID?.() || crypto.getRandomValues(new Uint32Array(4)).join('-'),
    title: 'Новый чат',
    model: prefs.model,
    mode: 'chat',
    turns: [],
    draft: '',
    updated: Date.now(),
  };
  try {
    localStorage.setItem(currentKey, active.id);
  } catch {}
  input.value = active.draft || '';
  refreshModel();
  renderList();
  renderChat();
  if (!narrow.matches) input.focus({ preventScroll: true });
}
function newChat() {
  $('search').value = '';
  select();
}
function renderList() {
  const q = $('search').value.toLocaleLowerCase().trim();
  const entries = [...chats.values()]
    .filter(
      (c) =>
        !q ||
        c.title.toLowerCase().includes(q) ||
        c.turns.some((t) => (t.q + ' ' + t.text).toLowerCase().includes(q)),
    )
    .sort((a, b) => b.updated - a.updated);
  const list = $('list');
  list.replaceChildren();
  const today = new Date().setHours(0, 0, 0, 0);
  const groups = new Map();
  for (const item of entries.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned))) {
    const title = item.pinned
      ? 'Закреплённые'
      : item.updated >= today
        ? 'Сегодня'
        : item.updated >= today - 86400000
          ? 'Вчера'
          : 'Ранее';
    if (!groups.has(title)) {
      list.append(node('h3', '', title));
      groups.set(title, true);
    }
    const row = node('div', 'chatrow' + (item.id === active.id ? ' current' : ''));
    const open = btn(item.title, () => select(item));
    open.title = item.title;
    open.setAttribute('aria-current', String(item.id === active.id));
    if (running.has(item.id)) open.prepend('⋯ ');
    row.append(
      open,
      btn('Действия · ' + item.title, (e) => actions(item, e.currentTarget), 'more', 'icon'),
    );
    list.append(row);
  }
  if (!entries.length)
    list.append(
      node('h3', '', q ? 'Поиск' : 'История чатов'),
      node('p', '', q ? 'Ничего не найдено' : 'Здесь появятся ваши диалоги.'),
    );
}
function showDrawer() {
  if (narrow.matches) document.body.classList.add('drawer');
  else document.body.classList.remove('collapsed');
}
function hideDrawer() {
  document.body.classList.remove('drawer');
}
function closeMenu() {
  if (menuAnchor === $('model')) menuAnchor.setAttribute('aria-expanded', 'false');
  menu.hidden = true;
  menuAnchor = null;
}
function popup(anchor, items, label, note) {
  if (menuAnchor === anchor) return closeMenu();
  closeMenu();
  const isModel = anchor === $('model');
  menu.classList.toggle('modelMenu', isModel);
  if (isModel) anchor.setAttribute('aria-expanded', 'true');
  menuAnchor = anchor;
  menu.replaceChildren();
  if (label) menu.append(node('h3', '', label));
  for (const [text, fn, ico, cls, desc] of items) {
    const b = btn(
      '',
      () => {
        closeMenu();
        fn();
      },
      ico,
      cls,
    );
    const title = node('span', '', text);
    if (desc) title.append(node('small', '', desc));
    b.append(title);
    if (isModel) b.setAttribute('aria-pressed', String(cls === 'chosen'));
    if (cls === 'chosen') {
      if (!isModel) b.append(node('span', 'spacer'));
      b.append(icon('check'));
    }
    menu.append(b);
  }
  if (note) menu.append(node('p', 'menuNote', note));
  menu.hidden = false;
  const r = anchor.getBoundingClientRect();
  const top =
    innerHeight - r.bottom > menu.offsetHeight + 12 || r.top < menu.offsetHeight + 12
      ? r.bottom + 6
      : r.top - menu.offsetHeight - 6;
  menu.style.top = Math.max(8, Math.min(innerHeight - menu.offsetHeight - 8, top)) + 'px';
  menu.style.left = Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8, r.left)) + 'px';
  (menu.querySelector('.chosen') || menu.querySelector('button')).focus({ preventScroll: true });
}
function refreshModel() {
  if (models.size && !models.has(active.model)) {
    active.model = health.default_model;
    save(active);
    notify('Эта версия недоступна. Выбрана Искра ' + modelVersion(active.model) + '.');
  }
  const model = models.get(active.model);
  const version = modelVersion(active.model);
  $('modelName').textContent = 'Искра ' + version;
  $('model').setAttribute('aria-label', 'Выбрать модель. Сейчас Искра ' + version);
  $('model').disabled = models.size < 2;
  if (health.api_version) $('version').textContent = 'Модель ' + version + ' · API ' + health.api_version;
  for (const el of document.querySelectorAll('[data-needs]')) {
    const alt = model && !model[el.dataset.needs];
    el.querySelector('span').hidden = !!alt;
    el.querySelector('.altPrompt').hidden = !alt;
  }
}
function chooseModel(id) {
  if (!models.has(id)) return;
  active.model = id;
  save(active);
  changePref('model', id);
  refreshModel();
  $('model').focus({ preventScroll: true });
}
function showModels() {
  const items = [...models.values()].map((m) => {
    const count = (m.parameters / 1e6).toLocaleString('ru-RU', { maximumFractionDigits: 2 });
    const description = m.lessons ? 'Код и уроки' : m.code ? 'Диалоги и код' : 'Короткие диалоги';
    return [
      'Искра ' + m.model_version,
      () => chooseModel(m.id),
      'chip',
      active.model === m.id ? 'chosen' : '',
      description + ' · ' + count + ' млн параметров',
    ];
  });
  popup(
    $('model'),
    items,
    'Модель для этого чата',
    'Новая версия ответит на следующее сообщение. Переписка сохранится.',
  );
}
function dialog(title, wide = false) {
  closeMenu();
  modal.className = wide ? 'wide' : '';
  $('modalTitle').textContent = title;
  $('modalBody').replaceChildren();
  modal.setAttribute('aria-labelledby', 'modalTitle');
  if (!modal.open) modal.showModal();
  return $('modalBody');
}
function actions(chat, anchor) {
  popup(anchor, [
    [
      'Переименовать',
      () => {
        const body = dialog('Название чата'),
          field = node('input');
        field.value = chat.title;
        field.maxLength = 80;
        field.setAttribute('aria-label', 'Название чата');
        const commit = () => {
          if (field.value.trim()) {
            chat.title = field.value.trim();
            save(chat);
            renderList();
            title();
            modal.close();
          }
        };
        field.onkeydown = (e) => {
          if (e.key === 'Enter') commit();
        };
        body.append(field, btn('Сохранить', commit, null, 'primary'));
        field.select();
      },
      'edit',
    ],
    [
      chat.pinned ? 'Открепить' : 'Закрепить',
      () => {
        chat.pinned = !chat.pinned;
        save(chat);
        renderList();
      },
      'pin',
    ],
    [
      'Скачать чат',
      () =>
        download(
          chat.turns
            .map(
              (t) =>
                'Вы\n' +
                t.q +
                '\n\nИскра ' +
                turnVersion(t) +
                (t.mode === 'raw' ? ' · Только модель\n' : '\n') +
                t.text +
                '\n' +
                (t.data?.sources || []).map((s) => s.url).join('\n'),
            )
            .join('\n\n'),
          chat.title.slice(0, 60) + '.txt',
          'text/plain',
        ),
      'download',
    ],
    [
      'Удалить чат',
      () => {
        const body = dialog('Удалить чат?');
        const row = node('div', 'row');
        row.append(
          btn('Отмена', () => modal.close(), null, 'secondary'),
          btn(
            'Удалить',
            () => {
              running.get(chat.id)?.abort();
              chats.delete(chat.id);
              try {
                localStorage.removeItem(prefix + chat.id);
              } catch {
                notify('Не удалось удалить чат в хранилище браузера.');
              }
              modal.close();
              if (chat.id === active.id) newChat();
              else renderList();
            },
            'trash',
            'primary red',
          ),
        );
        body.append(node('p', '', 'Переписка «' + chat.title + '» будет удалена из этого браузера.'), row);
      },
      'trash',
      'danger',
    ],
  ]);
}
function title() {
  $('chatTitle').textContent = active.title;
  document.title = active.title + ' · Искра';
  $('actions').hidden = !active.turns.length;
}
function grow() {
  input.rows = 1;
  input.style.height = 'auto';
  input.style.height = input.scrollHeight + 'px';
}
function toolbar() {
  const [name, ico, , hint] = modes[active.mode];
  $('main').classList.toggle('raw', active.mode === 'raw');
  $('mode').replaceChildren(icon(ico), name, icon('down'));
  input.placeholder = hint;
  const busy = running.has(active.id);
  $('send').replaceChildren(icon(busy ? 'stop' : 'send'));
  $('send').title = busy ? 'Остановить' : 'Отправить';
  $('send').setAttribute('aria-label', $('send').title);
  $('send').disabled = !busy && !input.value.trim() && active.mode !== 'story';
  grow();
}
function isLatestTurn(chat, turn) {
  return chat === active && chat.turns.at(-1) === turn;
}
function renderChat() {
  title();
  $('main').classList.toggle('empty', !active.turns.length);
  $('messages').replaceChildren(...active.turns.map((t, i) => renderTurn(t, i)));
  toolbar();
  thread.scrollTop = thread.scrollHeight;
}
function download(text, name, type) {
  const a = node('a');
  a.href = URL.createObjectURL(new Blob([text + '\n'], { type: type + ';charset=utf-8' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
async function copy(txt, el) {
  try {
    await navigator.clipboard.writeText(txt);
    notify('Скопировано');
  } catch {
    const range = document.createRange();
    range.selectNodeContents(el);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
    notify('Текст выделен. Нажмите Ctrl+C.');
  }
}
function renderSteps(box, steps, elapsed, estimates = []) {
  const summary = node('summary');
  summary.append(icon('think'), 'Мысли Искры');
  summary.title = 'Этапы обработки запроса';
  if (elapsed != null) summary.append(node('small', '', '· ' + elapsed + ' мс'));
  summary.append(icon('down'));
  const list = node('ol', 'steps');
  for (const step of steps) {
    const li = node('li', '', step.label);
    if (step.at_ms > 0) li.append(node('span', '', step.at_ms + ' мс'));
    list.append(li);
  }
  box.replaceChildren(summary, list);
  if (estimates.length) {
    const row = node('div', 'estimates');
    row.title =
      'Вероятности токенов на первом шаге генерации до применения температуры. Это не оценка правильности ответа.';
    row.append(node('span', '', 'Первый токен'));
    for (const estimate of estimates) {
      const prob = (100 * estimate.probability).toLocaleString('ru-RU', { maximumFractionDigits: 1 }) + '%';
      const chip = node('span', 'estimate', estimate.token + ' ');
      chip.append(node('b', '', prob));
      row.append(chip);
    }
    box.append(row);
  }
}
function safeLink(label, url) {
  const a = node('a', '', label);
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener noreferrer';
  return a;
}
function sources(data) {
  const links = node('div', 'sources');
  const licenses = {
    'CC BY-SA 4.0': 'https://creativecommons.org/licenses/by-sa/4.0/',
    'CC BY 4.0': 'https://creativecommons.org/licenses/by/4.0/',
    WordNet: '/wordnet-license.txt',
  };
  for (const src of data.sources) {
    if (!src.url.startsWith('https://')) continue;
    const row = node('span');
    row.append(safeLink(src.title, src.url));
    if (Object.hasOwn(licenses, src.license)) row.append(' · ', safeLink(src.license, licenses[src.license]));
    links.append(row);
  }
  return links;
}
function play(html) {
  const frame = node('iframe');
  frame.id = 'gameFrame';
  frame.title = 'Игра Искры';
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.referrerPolicy = 'no-referrer';
  frame.srcdoc = html;
  dialog('Игра на HTML', true).append(frame);
}
function program(text, type) {
  const block = node('div', 'codeBlock'),
    head = node('div', 'codeHead'),
    pre = node('pre', '', text);
  head.append(type === 'html' ? 'HTML' : type === 'python' ? 'Python' : 'JSON', node('span', 'spacer'));
  if (type === 'html') head.append(btn('Играть', () => play(text), null, 'primary'));
  const ext = type === 'python' ? 'py' : type;
  head.append(
    btn(
      'Скачать .' + ext,
      () => download(text, 'iskra.' + ext, type === 'html' ? 'text/html' : 'text/plain'),
      'download',
    ),
  );
  block.append(head, pre);
  return block;
}
function renderTurn(t, index) {
  const holder = node('article', 'pair'),
    data = t.data,
    latest = index === active.turns.length - 1;
  const pending = latest && running.has(active.id);
  if (pending) holder.classList.add('pending');
  holder.append(node('div', 'user', t.q || 'Новая история'));
  const who = node('div', 'speaker'),
    logo = node('img');
  logo.src = '/static/mark.svg';
  logo.alt = '';
  who.append(
    logo,
    'Искра',
    node('span', 'speakerVersion', turnVersion(t)),
    node('time', '', new Date(t.at).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })),
  );
  if (t.mode === 'raw') {
    const tag = node('span', 'rawTag', modes.raw[0]);
    if (t.isolated) tag.title = 'Для сравнения отправлен только этот запрос, без истории';
    tag.prepend(icon('chip'));
    who.append(tag);
  }
  holder.append(who);
  if (data?.activity || pending) {
    const box = node('details', 'thought');
    box.open = prefs.thoughts && latest;
    renderSteps(
      box,
      data?.activity.steps || t.steps || [],
      data?.activity.elapsed_ms,
      data?.activity.first_tokens,
    );
    holder.append(box);
  }
  if (pending) {
    holder.append(node('span', 'working', 'Готовлю ответ…'));
    return holder;
  }
  const text = t.text || '',
    answer = node('div', 'reply');
  if (data?.activity?.skipped_prompt_tokens) {
    holder.append(
      node(
        'p',
        'contextNote',
        'Начало запроса не поместилось в контекст. Пропущено токенов — ' +
          data.activity.skipped_prompt_tokens +
          '.',
      ),
    );
  }
  if (!data) {
    answer.classList.add('error');
    answer.textContent = t.error || 'Запрос был прерван.';
  } else if (!text && data.method === 'raw') {
    holder.append(node('p', 'contextNote', 'Искра завершила генерацию без текста.'));
  } else if (text && (data.method === 'html' || data.method === 'python' || data.mode === 'command')) {
    answer.append(program(text, data.mode === 'command' ? 'json' : data.method));
  } else if (data.method === 'lesson' && /^1\. /.test(text)) {
    for (const part of text.split(/\n\n(?=\d+\. )/)) {
      const [heading, ...rest] = part.split('\n');
      answer.append(node('h3', '', heading), rest.join('\n'));
    }
  } else if (text && data.method === 'numbers') {
    answer.classList.add('numbers');
    answer.textContent = text;
  } else answer.textContent = text;
  holder.append(answer);
  if (data?.finish_reason === 'length')
    holder.append(
      node(
        'p',
        'length',
        data.method === 'numbers'
          ? 'Список целиком не помещается в лимит. Запросите меньше чисел или выберите более высокий доступный лимит.'
          : 'Достигнут лимит. Увеличьте его и повторите запрос.',
      ),
    );
  if (data?.sources.length) holder.append(sources(data));
  const tools = node('div', 'tools');
  if (text) tools.append(btn('Копировать ответ', () => copy(text, answer), 'copy', 'icon'));
  if (data?.method === 'numbers' && text) {
    tools.append(
      btn('Скачать числа', () => download(text, 'iskra-numbers.txt', 'text/plain'), 'download', 'icon'),
    );
  }
  const compare = () => submit(t.q, 'raw', { isolated: true });
  if (latest)
    tools.append(
      btn(
        data ? 'Ещё вариант' : 'Повторить запрос',
        () => {
          if (active.mode === 'raw' && t.mode !== 'raw') return compare();
          submit(t.q, t.mode, { retry: true, isolated: t.isolated });
        },
        'retry',
        'icon',
      ),
    );
  tools.append(
    btn(
      'Изменить запрос',
      () => {
        if (active.mode !== 'raw') active.mode = t.mode;
        input.value = t.q;
        input.dispatchEvent(new Event('input'));
        input.focus();
      },
      'edit',
      'icon',
    ),
  );
  if (data) {
    const count = node(
      'span',
      'count',
      (data.method === 'numbers' && text ? 'Чисел · ' + text.split(/\s+/).length + '   /   ' : '') +
        data.usage.completion_tokens +
        ' из ' +
        data.activity.max_tokens +
        ' токенов',
    );
    count.title =
      'Искра ' +
      data.model_version +
      ' · На входе ' +
      data.usage.prompt_tokens +
      ' · Всего ' +
      data.usage.total_tokens;
    tools.append(count);
  }
  if (data?.method === 'model_limit') {
    tools.append(
      btn(
        'Повторить с Искрой ' + modelVersion(originalModel),
        () => {
          chooseModel(originalModel);
          submit(t.q, 'chat', { isolated: true });
        },
        'chip',
        'compare',
      ),
    );
  }
  if (data?.method === 'raw' && /(?:numeri|números|integers|numbers|чисел|числа|число)/iu.test(t.q)) {
    const button = btn(
      'Повторить в «Диалоге»',
      () => submit(t.q, 'chat', { isolated: true }),
      'chat',
      'compare',
    );
    button.title =
      'Отправить запрос без истории с автоматическим выбором инструментов. Оба ответа останутся в чате';
    tools.append(button);
  }
  if (data?.method === 'numbers') {
    const button = btn('Спросить только модель', compare, 'chip', 'compare');
    button.title = 'Повторить запрос без истории и инструментов. Оба ответа останутся в чате';
    tools.append(button);
  }
  holder.append(tools);
  return holder;
}
function payload(chat, q, choice, end = chat.turns.length) {
  const mode = ['story', 'command', 'raw'].includes(choice) ? choice : 'chat';
  const data = { model: chat.model, mode, prompt: q, max_tokens: prefs.limit };
  if (['dictionary', 'web'].includes(choice)) data.tool = choice;
  if (choice === 'chat' || choice === 'raw') {
    const history = chat.turns
      .slice(0, end)
      .filter((t) => t.mode === choice && t.text && t.q && t.data?.finish_reason === 'stop')
      .slice(-12)
      .map((t) => ({ user: t.q, assistant: t.text.slice(0, 16000) }));
    while (history.length && new Blob([JSON.stringify({ ...data, history })]).size > 65000) history.shift();
    if (history.length) data.history = history;
  }
  return data;
}
function headers() {
  return { 'Content-Type': 'application/json' };
}
async function readStream(data, signal, onStep) {
  const res = await fetch('/v1/generate/events', {
    method: 'POST',
    headers: headers(),
    body: JSON.stringify(data),
    signal,
  });
  if (!res.ok) {
    const detail = (await res.json()).detail;
    throw Error(typeof detail === 'string' ? detail : 'Проверьте длину сообщения и параметры запроса.');
  }
  const reader = res.body.getReader(),
    decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const part = await reader.read();
    buffer += decoder.decode(part.value, { stream: !part.done });
    const lines = buffer.split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      if (!line) continue;
      const event = JSON.parse(line);
      if (event.error) throw Error(event.error);
      if (event.answer) return event.answer;
      if (event.step) onStep(event.step);
    }
    if (part.done) throw Error('Соединение прервано. Повторите запрос.');
  }
}
async function submit(
  q = input.value.trim(),
  choice = active.mode,
  { retry = false, isolated = false } = {},
) {
  const chat = active;
  if (running.has(chat.id) || (!q && choice !== 'story')) return;
  const data = payload(chat, q, choice, isolated ? 0 : chat.turns.length - Number(retry));
  if (!retry) chat.mode = choice;
  const t = { q, mode: choice, model: data.model, at: Date.now(), steps: [], text: '' };
  if (isolated) t.isolated = true;
  // Keep the earlier answer when retrying the same prompt with a different model.
  const old = retry && turnVersion(chat.turns.at(-1)) === modelVersion(data.model) ? chat.turns.pop() : null;
  if (!chats.has(chat.id)) {
    chat.title = (q || 'Новая история').replace(/\s+/g, ' ').slice(0, 55);
    chats.set(chat.id, chat);
  }
  if (!retry && !isolated) {
    chat.draft = '';
    input.value = '';
  }
  chat.turns.push(t);
  chat.updated = t.at;
  const controller = new AbortController();
  running.set(chat.id, controller);
  save(chat);
  renderList();
  renderChat();
  if (!narrow.matches) input.focus();
  try {
    const started = performance.now();
    const answer = await readStream(data, controller.signal, (step) => {
      t.steps.push(step);
      if (isLatestTurn(chat, t)) {
        const box = $('messages').lastElementChild.querySelector('.thought');
        const near = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 100;
        renderSteps(box, t.steps);
        if (near) thread.scrollTop = thread.scrollHeight;
      }
    });
    const { result, ...meta } = answer;
    meta.activity.elapsed_ms = Math.round(performance.now() - started);
    t.data = meta;
    t.text = typeof result === 'string' ? result : JSON.stringify(result, null, 2);
    if (old?.text && old.text === t.text) notify('Искра дала тот же ответ.');
  } catch (err) {
    t.error = controller.signal.aborted ? 'Запрос остановлен.' : err.message;
    if (old?.data) {
      chat.turns[chat.turns.length - 1] = old;
      if (active === chat) notify(t.error);
    }
  } finally {
    delete t.steps;
    running.delete(chat.id);
    if (chats.has(chat.id)) {
      save(chat);
      renderList();
      if (active === chat) {
        const index = chat.turns.length - 1,
          last = $('messages').lastElementChild;
        const near = thread.scrollHeight - thread.scrollTop - thread.clientHeight < 140;
        const open = last.querySelector('.thought')?.open;
        const updated = renderTurn(chat.turns[index], index);
        const box = updated.querySelector('.thought');
        if (box) box.open = open ?? prefs.thoughts;
        last.replaceWith(updated);
        toolbar();
        if (near) thread.scrollTop = updated.offsetTop - $('messages').offsetTop - 12;
      }
    }
  }
}
function highlighter(el, s) {
  el.replaceChildren();
  for (const part of s.split(
    /("(?:[^"\\]|\\.)*"|\b(?:import|const|await|print|fetch|True|False|from|curl)\b)/g,
  )) {
    if (part.startsWith('"') || /^(import|const|await|print|fetch|True|False|from|curl)$/.test(part)) {
      const mark = document.createElement(part[0] === '"' ? 'i' : 'b');
      mark.textContent = part;
      el.append(mark);
    } else el.append(part);
  }
}
function sampleCode(request, lang) {
  const url = location.origin + '/v1/generate';
  const data = JSON.stringify(request, null, 2);
  const examples = {
    Python: `import requests

url = "${url}"
data = ${data}

response = requests.post(
    url, json=data, timeout=45,
)

response.raise_for_status()
print(response.json()["result"])`,
    JavaScript: `const url = "${url}";
const data = ${data};

const response = await fetch(url, {
  method: "POST",
  headers: {
    "Content-Type": "application/json"
  },
  body: JSON.stringify(data)
});

if (!response.ok) throw Error(response.status);
console.log((await response.json()).result);`,
    cURL: `curl -fsS "${url}" \\
  -H "Content-Type: application/json" \\
  --data '${data.replaceAll("'", "'\\''")}'`,
  };
  return examples[lang];
}
async function tokenView(text, area) {
  area.textContent = 'Разбираю…';
  try {
    const res = await fetch('/v1/tokenize', {
      method: 'POST',
      headers: headers(),
      body: JSON.stringify({ text }),
    });
    if (!res.ok) throw Error();
    const data = await res.json(),
      chars = Array.from(text),
      groups = [];
    area.replaceChildren(node('p', '', 'Токенов DeepSeek · ' + data.count));
    for (let i = 0; i < data.count; i++) {
      const [start, end] = data.offsets[i],
        last = groups.at(-1);
      if (last && start < last.end) {
        last.end = Math.max(last.end, end);
        last.ids.push(data.ids[i]);
      } else groups.push({ start, end, ids: [data.ids[i]] });
    }
    const chips = node('div', 'chips');
    for (const g of groups) {
      const chip = node(
        'span',
        '',
        chars.slice(g.start, g.end).join('').replaceAll(' ', '·').replaceAll('\n', '↵'),
      );
      chip.append(node('small', '', g.ids.join(' + ')));
      chips.append(chip);
    }
    area.append(chips);
  } catch {
    area.textContent = 'Токенизатор недоступен. Проверьте подключение.';
  }
}
function api() {
  const body = dialog('Подключение к API', true),
    tabs = node('div', 'tabs'),
    code = node('pre');
  const last = active.turns.at(-1);
  const fromLast = !input.value.trim() && last && last.mode === active.mode;
  const example =
    active.mode === 'raw'
      ? 'Что такое Python?'
      : models.get(active.model)?.lessons
        ? 'Объясни подробно, как работает нейросеть'
        : 'Как тебя зовут?';
  const data = fromLast
    ? payload(active, last.q, last.mode, last.isolated ? 0 : active.turns.length - 1)
    : payload(active, input.value.trim() || example, active.mode);
  for (const lang of ['Python', 'JavaScript', 'cURL']) {
    const b = btn(lang, () => {
      highlighter(code, sampleCode(data, lang));
      [...tabs.children].forEach((t) => t.classList.toggle('active', t === b));
    });
    tabs.append(b);
  }
  tabs.firstChild.click();
  tabs.append(
    node('span', 'spacer'),
    btn('Скопировать код', () => copy(code.textContent, code), 'copy', 'icon'),
  );
  const detail = node('details'),
    result = node('div');
  const summary = node('summary', '', 'Токены DeepSeek');
  summary.append(icon('down'));
  detail.append(summary, result);
  detail.ontoggle = () => {
    if (detail.open) tokenView(data.prompt, result);
  };
  body.append(
    node('p', '', 'POST /v1/generate · Пример для текущего запроса. Регистрация и ключ API не нужны.'),
    tabs,
    code,
    node(
      'p',
      '',
      'Для /v1/chat/completions укажите model «' +
        data.model +
        '» и mode «' +
        data.mode +
        '». Список моделей доступен по GET /v1/models.',
    ),
    detail,
    node(
      'p',
      '',
      'Маршрут /v1/generate/events передаёт ход обработки и ответ в формате NDJSON. Также доступен /v1/chat/completions.',
    ),
    safeLink('Схема OpenAPI ↗', '/openapi.json'),
  );
}
function settings() {
  const body = dialog('Настройки');
  const model = models.get(active.model);
  const label = (title, field) => {
    const l = node('label', '', title);
    l.append(field);
    body.append(l);
  };
  const limitSelect = node('select');
  for (const n of [128, 256, 512, 1024]) limitSelect.append(new Option(n + ' токенов', n));
  limitSelect.value = prefs.limit;
  limitSelect.onchange = () => changePref('limit', Number(limitSelect.value));
  label('Лимит ответа', limitSelect);
  for (const [text, k] of [
    ['Раскрывать мысли Искры', 'thoughts'],
    ['Тёмная тема', 'dark'],
  ]) {
    const field = node('input');
    field.type = 'checkbox';
    field.checked = prefs[k];
    field.onchange = () => changePref(k, field.checked);
    label(text, field);
  }
  body.append(
    node(
      'p',
      '',
      '«Мысли Искры» показывают этапы обработки и общее время ожидания с учётом сети. Искра может закончить ответ раньше лимита.',
    ),
    model?.lessons
      ? btn(
          'Мини-курс в режиме «Диалог»',
          () => {
            modal.close();
            hideDrawer();
            submit('Составь мини-курс по программированию и нейросетям', 'chat');
          },
          'book',
          'secondary',
        )
      : node('p', '', 'Мини-курс доступен в Искре ' + modelVersion(originalModel) + '.'),
    node(
      'p',
      '',
      'Чаты сохраняются в этом браузере. Сервер получает до 12 последних пар реплик текущего режима. В «Диалоге» Искра выбирает одну подходящую пару.',
    ),
    node(
      'p',
      '',
      'В режиме «Только модель» Искра выбирает по одному токену. Она учитывает запрос и последние полные пары реплик, которые помещаются в контекст. Интернет, словари и калькулятор отключены. Длина и формат списков могут отличаться от запроса.',
    ),
    node(
      'p',
      '',
      'Поиск по Википедии и погода через Open-Meteo и MET Norway доступны в режиме «Интернет» и по прямой просьбе. Сервисам передаётся только запрос или название города и его координаты.',
    ),
    safeLink('Источники словарей и статей', '/sources.txt'),
    node(
      'small',
      '',
      model
        ? 'Искра ' +
            model.model_version +
            ' · ' +
            model.parameters.toLocaleString('ru-RU') +
            ' параметров' +
            ' · API ' +
            health.api_version +
            ' · Облачная версия, веса INT8. Контекст в токенах — «Диалог» ' +
            health.context +
            ', «Только модель» ' +
            (health.raw_context ?? health.context) +
            (model.lessons && health.extended ? ', учебный режим ' + health.extended.context : '') +
            '.'
        : 'Нет связи с моделью.',
    ),
  );
}
async function status() {
  try {
    const res = await fetch('/health');
    health = await res.json();
    if (health.status !== 'ok') throw Error();
    $('rawHint').textContent =
      'Без инструментов и проверки. В контексте до ' + (health.raw_context ?? health.context) + ' токенов.';
    $('health').textContent = 'Искра в сети';
    $('dot').className = 'ok';
    for (const model of health.models || []) models.set(model.id, model);
    if (models.size && !models.has(prefs.model)) prefs.model = health.default_model;
    refreshModel();
  } catch {
    $('health').textContent = 'Нет связи с Искрой';
    $('dot').className = 'error';
    $('version').textContent = 'Повторяю подключение…';
    setTimeout(status, 10000);
  }
}
document.querySelectorAll('[data-icon]').forEach((el) => {
  el.prepend(icon(el.dataset.icon));
  if (el.title && !el.textContent) el.setAttribute('aria-label', el.title);
});
document.querySelectorAll('[data-q]').forEach((el) => {
  if (el.dataset.alt) el.append(node('span', 'altPrompt', el.dataset.alt));
  el.append(node('span', 'rawHint', el.dataset.raw), icon('forward', 'next'));
  el.onclick = () => {
    if (active.mode === 'raw') return submit(el.dataset.raw, 'raw');
    submit(el.querySelector('span').hidden ? el.dataset.alt : el.dataset.q, 'chat');
  };
});
$('model').onclick = showModels;
menu.onkeydown = (event) => {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = [...menu.querySelectorAll('button')];
  const current = items.indexOf(document.activeElement);
  const next =
    event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? items.length - 1
        : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
  event.preventDefault();
  items[next].focus();
};
document.addEventListener('focusin', (event) => {
  if (menuAnchor && !menu.contains(event.target) && !menuAnchor.contains(event.target)) closeMenu();
});
$('new').onclick = newChat;
$('hide').onclick = () => (narrow.matches ? hideDrawer() : document.body.classList.add('collapsed'));
$('show').onclick = showDrawer;
$('veil').onclick = hideDrawer;
$('settings').onclick = settings;
$('actions').onclick = (e) => actions(active, e.currentTarget);
$('search').oninput = renderList;
$('theme').onclick = () => changePref('dark', !prefs.dark);
$('thoughts').onclick = () => changePref('thoughts', !prefs.thoughts);
$('api').onclick = api;
$('mode').onclick = (e) =>
  popup(
    e.currentTarget,
    Object.entries(modes).map(([m, [label, ico, desc]]) => [
      label,
      () => {
        active.mode = m;
        save(active);
        toolbar();
        input.focus();
      },
      ico,
      active.mode === m ? 'chosen' : '',
      desc,
    ]),
    'Режим',
  );
$('limit').onclick = (e) =>
  popup(
    e.currentTarget,
    [128, 256, 512, 1024].map((n) => [
      n + ' токенов',
      () => {
        changePref('limit', n);
        input.focus();
      },
      null,
      prefs.limit === n ? 'chosen' : '',
    ]),
    'Максимум на ответ',
  );
$('send').onclick = () => (running.has(active.id) ? running.get(active.id).abort() : submit());
$('close').onclick = () => modal.close();
modal.onclose = () => $('modalBody').replaceChildren();
modal.onclick = (e) => {
  const r = modal.getBoundingClientRect();
  if (
    e.target === modal &&
    (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom)
  )
    modal.close();
};
input.oninput = () => {
  active.draft = input.value;
  save(active);
  toolbar();
};
input.onkeydown = (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    submit();
  }
};
document.addEventListener('click', (e) => {
  if (!menu.hidden && !menu.contains(e.target) && !menuAnchor?.contains(e.target)) closeMenu();
});
document.addEventListener('keydown', (e) => {
  if (modal.open) return;
  if (e.key === 'Escape') {
    if (menuAnchor) {
      menuAnchor.focus();
      closeMenu();
    } else hideDrawer();
  }
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    showDrawer();
    $('search').focus();
  }
});
window.addEventListener('resize', () => {
  closeMenu();
  grow();
});
if (!navigator.platform.includes('Mac')) document.querySelector('kbd').textContent = 'Ctrl K';
load();
refreshPrefs();
select(active);
status();
