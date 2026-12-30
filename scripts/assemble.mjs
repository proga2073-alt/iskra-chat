import { readFileSync as read, writeFileSync as write, readdirSync } from 'node:fs';
let js = '// Generated from src, data and public via scripts/assemble.mjs\n';
for (const name of readdirSync('data')) {
  if (name.endsWith('.json'))
    js += 'const D_' + name.split('.')[0] + ' = ' + read('data/' + name, 'utf8') + ';\n';
  if (name.endsWith('.gz'))
    js +=
      'const G_' +
      name.split('.')[0] +
      ' = ' +
      JSON.stringify(read('data/' + name).toString('base64')) +
      ';\n';
}
const assets = {};
for (const path of readdirSync('public', { recursive: true })) {
  if (path === 'static') continue;
  const type = {
    html: 'text/html',
    js: 'text/javascript',
    svg: 'image/svg+xml',
    woff2: 'font/woff2',
    css: 'text/css',
    txt: 'text/plain',
  }[path.split('.').at(-1)];
  if (!type) throw Error(path);
  assets['/' + path] = [type, read('public/' + path).toString('base64')];
}
js += 'const assets = ' + JSON.stringify(assets) + ';\n';
for (const name of readdirSync('src').sort()) js += read('src/' + name, 'utf8') + '\n';
write('worker/index.js', js);
