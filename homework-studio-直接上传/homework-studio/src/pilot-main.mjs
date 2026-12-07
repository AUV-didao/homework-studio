import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createPilot, PilotError } from './pilot.mjs';

const staticFiles = new Map([
  ['/', ['pilot.html', 'text/html']], ['/pilot.js', ['pilot.js', 'text/javascript']], ['/pilot.css', ['pilot.css', 'text/css']],
].map(([route, [file, type]]) => [route, {type, content: readFileSync(new URL(`../public/${file}`, import.meta.url))}]));

export function createPilotServer(pilot) {
  const routes = {
    'GET /api/teacher': () => pilot.teacher(), 'GET /api/student': () => pilot.student(),
    'POST /api/submit': body => pilot.submit(body), 'POST /api/confirm': body => pilot.confirm(body),
    'POST /api/decide': body => pilot.decide(body),
  };
  return createServer(async (req, res) => {
    const send = (status, type, data) => {
      res.writeHead(status, {'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store',
        'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"});
      res.end(data);
    };
    try {
      const host = req.headers.host;
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? '') || (req.headers.origin && req.headers.origin !== `http://${host}`)) {
        throw new PilotError(403, '只允许本机页面访问。');
      }
      const key = `${req.method} ${req.url}`;
      const asset = req.method === 'GET' && staticFiles.get(req.url);
      if (asset) return send(200, asset.type, asset.content);
      if (!Object.hasOwn(routes, key)) throw new PilotError(404, '没有这个页面或操作。');
      let body;
      if (req.method === 'POST') {
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) throw new PilotError(415, '只接受 JSON。');
        const chunks = [];
        let size = 0;
        for await (const chunk of req.iterator({destroyOnReturn: false})) {
          size += chunk.length;
          if (size > 16384) { req.resume(); throw new PilotError(413, '内容太长。'); }
          chunks.push(chunk);
        }
        try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
        catch { throw new PilotError(400, 'JSON 格式不正确。'); }
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw new PilotError(400, '需要 JSON 对象。');
      }
      send(req.method === 'GET' ? 200 : 201, 'application/json', JSON.stringify(routes[key](body)));
    } catch (error) {
      if (!(error instanceof PilotError)) console.error('[pilot]', error.code || error.name);
      send(error instanceof PilotError ? error.status : 500, 'application/json', JSON.stringify({error: error instanceof PilotError ? error.message : '服务出错，请刷新查看记录。'}));
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const path = process.env.PILOT_DB_PATH ?? fileURLToPath(new URL('../data/equation-pilot.sqlite', import.meta.url));
  const pilot = createPilot(path);
  const server = createPilotServer(pilot);
  server.listen(Number(process.env.PILOT_PORT ?? 8093), '127.0.0.1', () => {
    console.log(`方程试点（仅虚构数据）：http://127.0.0.1:${server.address().port}/`);
    console.log(`SQLite：${path}`);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close(() => { pilot.close(); process.exit(0); }));
}
