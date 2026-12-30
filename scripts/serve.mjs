import { open } from 'node:fs/promises';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import worker from '../dist/server/index.js';

// Match the range reads that the hosted Worker uses for R2.
const BUCKET = {
  async get(name, { range: { offset, length } }) {
    if (!['dictionary-en', 'dictionary-ru'].includes(name)) return null;
    const file = await open(new URL('../dictionaries/' + name, import.meta.url));
    try {
      const bytes = new Uint8Array(length);
      const result = await file.read(bytes, 0, length, offset);
      if (result.bytesRead !== length) throw new Error('Incomplete dictionary block');
      return { arrayBuffer: async () => bytes.buffer };
    } finally {
      await file.close();
    }
  },
};

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST || '127.0.0.1';
const server = createServer(async (req, res) => {
  try {
    const { method, headers } = req;
    const options = { method, headers };
    if (!['GET', 'HEAD'].includes(method)) {
      options.body = Readable.toWeb(req);
      options.duplex = 'half';
    }
    const request = new Request('http://localhost' + req.url, options);
    const response = await worker.fetch(request, { BUCKET });
    res.writeHead(response.status, Object.fromEntries(response.headers));
    if (response.body) await pipeline(Readable.fromWeb(response.body), res);
    else res.end();
  } catch {
    if (res.headersSent) res.destroy();
    else res.writeHead(500).end('Request failed');
  }
});
server.listen(port, host, () => console.log('Iskra listening at http://' + host + ':' + server.address().port));
