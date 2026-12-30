async function unpack(bin) {
  const stream = new Response(bin).body.pipeThrough(new DecompressionStream('gzip'));
  return new Response(stream).json();
}
let common, articles;
async function entry(lang, word, env) {
  common ??= await unpack(bytes(G_common));
  if (Object.hasOwn(common, word)) return common[word];
  if (!env?.BUCKET) return null;
  const index = lang === 'ru' ? D_ru : D_en;
  let a = 0,
    b = index.length;
  while (a < b) {
    const m = (a + b) >> 1;
    if (index[m][0] <= word) a = m + 1;
    else b = m;
  }
  if (!a) return null;
  const [, offset, length] = index[a - 1];
  try {
    const obj = await env.BUCKET.get('dictionary-' + lang, { range: { offset, length } });
    if (!obj) return null;
    const pg = await unpack(await obj.arrayBuffer());
    return Object.hasOwn(pg, word) ? pg[word] : null;
  } catch {
    return null;
  }
}
function info(ctx, method, text, sources = []) {
  const matches = Array.from(text.matchAll(/[\p{L}_]+|\d|[^\s]/gu));
  const stop = matches.length <= ctx.limit;
  if (!stop) text = text.slice(0, matches[ctx.limit].index).trimEnd();
  return response(ctx, method, text, Math.min(matches.length, ctx.limit), stop, sources);
}
const source = (title, url, license = 'CC BY-SA 4.0') => ({ title, url, license });
async function lookup(ctx, word, env) {
  if (!word || word.length > 81) return null;
  const lang = /[а-яё]/i.test(word) ? 'ru' : 'en';
  let item = await entry(lang, word, env);
  if (typeof item === 'string') item = await entry(lang, item, env);
  if (!item && lang === 'en' && word.endsWith('s')) item = await entry(lang, word.slice(0, -1), env);
  if (!item || typeof item !== 'object') return null;
  const title = item.word,
    defs = item.definitions || item.gloss;
  let result = title + ' — ' + defs.map((s) => s.replace(/\.$/, '') + '.').join('\n');
  const sources = [];
  if (lang === 'en') {
    sources.push(source('WordNet 3.0', 'https://wordnetcode.princeton.edu/3.0/', 'WordNet'));
    if (item.gloss) result += '\nПо-русски — ' + item.gloss.slice(0, 3).join(', ') + '.';
  } else if (item.en) result += '\nПо-английски — ' + item.en.slice(0, 2).join(', ') + '.';
  if (lang === 'ru' || item.gloss)
    sources.push(
      source(
        'Викисловарь · ' + title,
        'https://ru.wiktionary.org/wiki/' + encodeURIComponent(title.replaceAll(' ', '_')),
      ),
    );
  ctx.mark('Проверка словарной статьи');
  return info(ctx, 'dictionary', result, sources);
}
async function requestJSON(url) {
  const r = await fetch(url, {
    headers: { 'User-Agent': 'IskraChat/1.10 (https://iskra-chat.team-4211.chatgpt.site)' },
    signal: AbortSignal.timeout(7000),
    redirect: 'error',
  });
  if (!r.ok) throw Error('Источник недоступен.');
  return r.json();
}
async function search(ctx, topic, weather, env) {
  if (
    !topic ||
    topic.length > 160 ||
    /пароль|bearer|password|api[-_ ]?key|www\.|token\s*=/i.test(topic) ||
    /[<>@\/\n]/.test(topic)
  )
    return info(ctx, 'clarification', 'Уточните тему или название города.');
  try {
    if (weather) {
      ctx.mark('Запрос погоды в Open-Meteo');
      topic = topic.replace(/ (?:сегодня|сейчас|today|now)$/, '');
      const normalized = await entry('ru', topic, env);
      if (typeof normalized === 'string') topic = normalized;
      if (!/^[a-zа-яё '-]{1,70}$/i.test(topic)) return info(ctx, 'weather', 'Укажите название города.');
      const geo = await requestJSON(
        'https://geocoding-api.open-meteo.com/v1/search?count=1&language=ru&name=' +
          encodeURIComponent(topic),
      );
      const city = geo.results?.[0];
      if (!city) return info(ctx, 'weather', 'Не удалось найти этот город. Уточните название.');
      const { latitude, longitude, name, country } = city;
      try {
        const { current } = await requestJSON(
          'https://api.open-meteo.com/v1/forecast?current=temperature_2m,wind_speed_10m,relative_humidity_2m&timezone=auto&wind_speed_unit=ms&latitude=' +
            latitude +
            '&longitude=' +
            longitude,
        );
        return info(
          ctx,
          'weather',
          name +
            ', ' +
            country +
            ' · ' +
            current.time.replace('T', ' ') +
            '\nТемпература ' +
            current.temperature_2m +
            ' °C, влажность ' +
            current.relative_humidity_2m +
            ' %, ветер ' +
            current.wind_speed_10m +
            ' м/с.',
          [
            source('Open-Meteo', 'https://open-meteo.com/', 'CC BY 4.0'),
            source('GeoNames', 'https://www.geonames.org/', 'CC BY 4.0'),
          ],
        );
      } catch {
        ctx.mark('Резервный прогноз MET Norway');
        const lat = Number(latitude).toFixed(3),
          lon = Number(longitude).toFixed(3);
        const forecast = await requestJSON(
          'https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=' + lat + '&lon=' + lon,
        );
        const point = forecast.properties.timeseries[0];
        const d = point.data.instant.details;
        return info(
          ctx,
          'weather',
          name +
            ', ' +
            country +
            ' · прогноз на ' +
            point.time.replace('T', ' ').replace('Z', ' UTC') +
            '\nТемпература ' +
            d.air_temperature +
            ' °C, влажность ' +
            d.relative_humidity +
            ' %, ветер ' +
            d.wind_speed +
            ' м/с.',
          [
            source('MET Norway', 'https://api.met.no/', 'CC BY 4.0'),
            source('GeoNames', 'https://www.geonames.org/', 'CC BY 4.0'),
          ],
        );
      }
    }
    ctx.mark('Поиск в Википедии');
    const lang = /[а-яё]/i.test(topic) ? 'ru' : 'en';
    const host = 'https://' + lang + '.wikipedia.org';
    const article = await requestJSON(
      host + '/api/rest_v1/page/summary/' + encodeURIComponent(topic.replaceAll(' ', '_')),
    );
    if (!article.extract) throw Error('Нет статьи');
    return info(ctx, 'web', article.extract, [
      source('Википедия · ' + article.title, host + '/wiki/' + encodeURIComponent(article.title)),
    ]);
  } catch {
    const fallback = weather ? null : await report(ctx, topic);
    if (weather) return info(ctx, 'weather', 'Служба погоды временно недоступна. Попробуйте позже.');
    return (
      fallback ||
      info(
        ctx,
        'clarification',
        'Источник недоступен или нет точного совпадения. Попробуйте другое название.',
      )
    );
  }
}
async function report(ctx, topic) {
  articles ??= await unpack(bytes(G_articles));
  const t = clean(topic).trim();
  const entry = articles.find((a) => [a.title, ...a.aliases, ...a.forms].some((x) => clean(x) === t));
  if (!entry) return null;
  ctx.mark('Подбор статьи из местной коллекции');
  return info(ctx, 'report', entry.extract.replaceAll('\u0301', ''), [
    source(
      'Википедия · ' + entry.title,
      'https://' + entry.lang + '.wikipedia.org/w/index.php?oldid=' + entry.revision,
    ),
  ]);
}
