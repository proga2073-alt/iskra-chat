function command(ctx) {
  const txt = clean(ctx.q),
    nums = txt.match(/\d+/g) || [];
  ctx.mark('Проверка команды');
  let result = { action: 'unknown' };
  if (!/(?:^| )(не|если|без|или|и|кроме|никогда|запрещаю) |[+-]\s*\d/.test(txt)) {
    const rooms = Object.entries(D_base.rooms).filter(([room, words]) => words.some((w) => txt.includes(w)));
    const hour = /час/.test(txt),
      minute = /мин/.test(txt),
      stop = /отмени|отключи|выключи|останови|сбрось|удали/.test(txt);
    if (
      !nums.length &&
      /свет|ламп|освещ/.test(txt) &&
      rooms.length <= 1 &&
      /включи|зажги|выключи|погаси|отключи/.test(txt)
    )
      result = {
        action: /выключи|погаси|отключи/.test(txt) ? 'light_off' : 'light_on',
        room: rooms[0]?.[0] || 'here',
      };
    else if (/таймер/.test(txt) && stop && !nums.length) result = { action: 'cancel_timer' };
    else if (
      /таймер/.test(txt) &&
      nums.length === 1 &&
      +nums[0] > 0 &&
      +nums[0] <= (hour ? 23 : 59) &&
      (hour || minute || /сек/.test(txt))
    )
      result = {
        action: 'set_timer',
        value: +nums[0],
        unit: hour ? 'hours' : minute ? 'minutes' : 'seconds',
      };
    else if (/громк/.test(txt) && nums.length === 1 && +nums[0] <= 100)
      result = { action: 'set_volume', percent: +nums[0] };
    else if (
      /будильник/.test(txt) &&
      nums.length === 2 &&
      +nums[0] < 24 &&
      +nums[1] < 60 &&
      txt.includes(':')
    )
      result = { action: 'set_alarm', time: nums.map((n) => n.padStart(2, '0')).join(':') };
    else if (/музык/.test(txt) && !nums.length)
      result = { action: stop || /пауз/.test(txt) ? 'pause_music' : 'play_music' };
  }
  const n = split(JSON.stringify(result)).length;
  return response(
    ctx,
    'command',
    n > ctx.limit ? { action: 'unknown' } : result,
    Math.min(n, ctx.limit),
    n <= ctx.limit,
  );
}
function numbers(ctx, q) {
  if (/программу|напиши код|переведи|explain|translate|traduci/.test(q)) return null;
  const match = q.match(
    /(?:^|\s)(?:(\d{1,6})\s+|(?:выбери|назови|choose a|scegli un|elige un) )(?:(?:случайны[хе]|целы[хе]|random|independent) )*(?:чисел|числа|число|цифр|numeri(?: interi)?|n[uú]meros?(?: enteros?)?|numero|interi|enteros|integers?|numbers?)\s+(?:от|с|между|da|del?|tra|fra|entre|from|between)\s+(-?\d{1,9})\s+(?:до|по|и|a|al|e|y|to|and)\s+(-?\d{1,9})(?!\d)/u,
  );
  if (!match) return null;
  const count = Number(match[1] ?? 1),
    lo = +match[2],
    hi = +match[3];
  if (
    count < 1 ||
    count > 1024 ||
    hi < lo ||
    hi - lo >= 10000 ||
    /без повтор|уникальн|distinti|senza ripetizioni|unique|distinct/.test(q)
  )
    return info(
      ctx,
      'clarification',
      'Выберите от 1 до 1024 чисел из диапазона до 10 000 значений. Повторы возможны.',
    );
  ctx.mark('Выбор целых чисел · ' + count + ' шт. от ' + lo + ' до ' + hi);
  const branches = new Map(),
    symbols = '0123456789-';
  for (let i = lo; i <= hi; i++) {
    const s = String(i);
    for (let j = 0; j <= s.length; j++) {
      const prefix = s.slice(0, j);
      if (!branches.has(prefix)) branches.set(prefix, new Int32Array(12));
      branches.get(prefix)[j === s.length ? 11 : symbols.indexOf(s[j])]++;
    }
  }
  const scored = new Map(),
    net = transformer(ctx.model, 'model', 160);
  const prefix = [4, 7, ...split('число от ' + lo + ' до ' + hi).map((w) => ctx.model.token(w)), 6];
  const vocab = [...symbols].map((w) => D_base.ids.get(w)).concat(2);
  function scores(word) {
    if (scored.has(word)) return scored.get(word);
    const mask = branches.get(word),
      ids = [...prefix, ...[...word].map((ch) => D_base.ids.get(ch))];
    let logits;
    if (mask.filter((n) => n > 0).length > 1)
      for (let t = 0; t < ids.length; t++) logits = net(ids[t], t, null, t === ids.length - 1);
    const row = Float32Array.from(
      mask,
      (n, j) => Math.log(n) + 0.25 * Math.tanh((logits?.[vocab[j]] || 0) / 5),
    );
    scored.set(word, row);
    return row;
  }
  const out = [];
  let size = 0;
  for (let k = 0; k < count; k++) {
    let word = '';
    for (;;) {
      const idx = choice(scores(word).slice(), ctx.temp, ctx.rng);
      if (idx === 11) break;
      word += symbols[idx];
    }
    if ((size += word.length) > ctx.limit) return response(ctx, 'numbers', '', 0, false);
    out.push(word);
  }
  ctx.mark('Сформировано чисел · ' + count);
  return response(ctx, 'numbers', out.join(' '), size);
}
const lessonTopics = {
  algorithm: /алгоритм/,
  python: /python|питон|пайтон/,
  variable: /переменн/,
  loop: /цикл/,
  function: /функци/,
  html: /html/,
  css: /css/,
  javascript: /javascript/,
  api: /\bapi\b/,
  network: /нейросет/,
  token: /токен/,
  llm: /языков.*модел|\bllm\b/,
};
function requireNewer(ctx) {
  ctx.mark('Проверка возможностей модели');
  return info(
    ctx,
    'model_limit',
    'В Искре ' +
      ctx.model.version +
      ' нет этого модуля. Выберите Искру ' +
      primary.version +
      ' и повторите запрос.',
  );
}
async function teaching(ctx, q) {
  const game = /игр/.test(q) && /html|javascript|браузер/.test(q);
  const course = /мини[- ]курс|составь курс/.test(q);
  const topic = Object.keys(lessonTopics).find((t) => lessonTopics[t].test(q));
  if (!game && !course && (!topic || !/подробн|развернуто|как работает|по шагам/.test(q))) return null;
  if (game ? !ctx.model.code : !ctx.model.lessons) return requireNewer(ctx);
  const tasks = game
    ? [q.includes('пар') ? 'game pairs' : 'game chase']
    : course
      ? Object.keys(lessonTopics).map((t) => 'lesson ' + t)
      : ['lesson ' + topic];
  const sections = [];
  let used = 0;
  ctx.mark(game ? 'Сборка HTML-игры' : 'Подготовка объяснения');
  for (const task of tasks) {
    const ids = task
      .split(' ')
      .map((w) => D_extended.ids.get(w))
      .concat(6);
    const { ids: out, stop } = generate(ctx, 'extended', ids, {
      limit: Math.min(381, ctx.limit - used),
      temp: game ? 0 : ctx.temp,
      hide: game,
    });
    const words = out.map((i) => D_extended.words[i]);
    if (game) {
      if (!stop) return response(ctx, 'html', '', out.length, false);
      const html = words.join('\n');
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(html))), (v) =>
        v.toString(16).padStart(2, '0'),
      ).join('');
      if (D_extended.hashes[task.split(' ')[1]].includes(hash))
        return response(ctx, 'html', html, out.length + 1);
      return info(ctx, 'clarification', 'Игра не прошла проверку. Попробуйте ещё раз.');
    }
    const text = words
      .join(' ')
      .replaceAll(' <para> ', '\n\n')
      .replaceAll(' <line> ', '\n')
      .replaceAll('<indent> ', '    ');
    sections.push((course ? sections.length + 1 + '. ' : '') + text);
    used += words.length + Number(stop);
    if (!stop || used >= ctx.limit) break;
  }
  return response(ctx, 'lesson', sections.join('\n\n'), used, used < ctx.limit);
}
function practice(ctx, q) {
  const prior = ctx.hist.at(-1)?.assistant || '';
  const follow = prior.includes('print(') && /друго|еще|кажд/.test(q);
  if (!follow && (!/python|питон|пайтон/.test(q) || !/напиши|сделай|покажи|пример|код|программу/.test(q)))
    return null;
  if (!ctx.model.code) return requireNewer(ctx);
  let task = follow ? 'even' : 'greet';
  const delay = q.match(/(?:кажд[а-я]+|раз в|через)\s*(\d+|две|три|пять)?\s*(сек|мин)/);
  const literal = ctx.q.match(/«([^»]*)»|"([^"]*)"/);
  const text = literal ? JSON.stringify(literal[1] ?? literal[2]) : null;
  if (delay) task = 'repeat ' + (text ? 'literal' : 'echo') + ' forever';
  else if (text) task = 'literal';
  else if (/сумм|слож/.test(q)) task = 'sum';
  else if (/квадрат/.test(q)) task = 'square';
  else if (/умнож/.test(q)) task = 'product';
  else if (/четн/.test(q)) task = 'even';
  else if (/введ|ввод|пользовател/.test(q)) task = 'echo';
  ctx.mark('Подготовка программы на Python');
  const input = ('python ' + task)
    .split(' ')
    .map((t) => D_practice.ids.get(t))
    .concat(6);
  const { ids, stop } = generate(ctx, 'practice', input, { temp: 0, limit: 86 });
  let src = '';
  for (const id of ids) {
    const t = D_practice.words[id];
    if (src && !/[ \n]$/.test(src) && t !== '\n') src += ' ';
    src += t;
  }
  const num = delay?.[1] ?? '1';
  const seconds = ({ две: 2, три: 3, пять: 5 }[num] || +num) * (delay?.[2] === 'мин' ? 60 : 1);
  if (!stop) return response(ctx, 'python', '', ids.length, false);
  if (!src.includes('print(') || !Number.isFinite(seconds) || seconds <= 0 || seconds > 86400)
    return info(ctx, 'clarification', 'Уточните, что должна делать программа.');
  src = src.replace(/__(text|delay)__/g, (_, k) => (k === 'text' ? text : String(seconds)));
  return response(ctx, 'python', src, ids.length + 1);
}
async function assisted(ctx, env) {
  const q = clean(ctx.q)
    .trim()
    .replace(/[.?!]+$/, '');
  if (ctx.tool !== 'dictionary') {
    const nums = numbers(ctx, q);
    if (nums) return nums;
    const calc = q.match(
      /^(?:(?:сколько (?:будет|получится)|вычисли|посчитай) )?(-?\d{1,10})\s*([+*×/÷-])\s*(-?\d{1,10})(?:\s+(носка|носков|яблока|яблок))?$/,
    );
    if (calc) {
      const x = +calc[1],
        y = +calc[3],
        op = calc[2];
      const v = op === '+' ? x + y : op === '-' ? x - y : '*×'.includes(op) ? x * y : x / y;
      ctx.mark('Вычисление выражения');
      let suffix = '';
      if (calc[4]) {
        const n = Math.abs(v),
          i = n % 100 >= 11 && n % 100 <= 14 ? 2 : n % 10 === 1 ? 0 : [2, 3, 4].includes(n % 10) ? 1 : 2;
        suffix =
          ' ' + (calc[4].includes('нос') ? ['носок', 'носка', 'носков'] : ['яблоко', 'яблока', 'яблок'])[i];
      }
      return info(ctx, 'calculator', Number.isFinite(v) ? String(v) + suffix : 'На ноль делить нельзя.');
    }
    const code = practice(ctx, q);
    if (code) return code;
    const lesson = await teaching(ctx, q);
    if (lesson) return lesson;
  }
  if (ctx.tool !== 'off') {
    const weather = q.match(/^(?:какая )?(?:погода|weather)(?: сегодня)?(?: в| in)? (.+)$/);
    const web = q.match(/^(?:найди в интернете|поищи в интернете|найди в википедии|search for) (.+)$/);
    const msg = q.match(
      /^(?:напиши |составь |подготовь )?(?:сообщение|доклад|реферат) (?:на тему |про |о |об )?(.+)$/,
    );
    const topic = (msg?.[1] || web?.[1] || q).replace(/^(?:озеро|озере|реке|река|планете|планета) /, '');
    if (ctx.tool !== 'dictionary' && (weather || web || ctx.tool === 'web'))
      return search(ctx, weather?.[1] || topic, !!weather, env);
    if (msg) {
      const r = await report(ctx, topic);
      if (r) return r;
    }
    const word = q
      .replace(
        /^(?:словарь:?|что значит(?: слово)?|значение слова|что означает(?: слово)?|объясни слово|что такое|кто такой|define|what is(?: a| an)?) /,
        '',
      )
      .replace(/[«»"“”]/g, '')
      .trim();
    if (
      ctx.tool === 'dictionary' ||
      q !== word ||
      (!word.includes(' ') &&
        !/^(привет|пока|спасибо|здравствуй|здравствуйте|да|нет|искра|hello)$/.test(word))
    ) {
      const r = await lookup(ctx, word, env);
      if (r) return r;
      if (ctx.tool === 'dictionary')
        return info(ctx, 'clarification', 'Словарная статья не найдена. Проверьте написание слова.');
    }
  }
  return talk(ctx);
}
