import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ClassroomError, createClassroom } from './classroom.mjs';

const routes = [
  ['GET', /^\/me$/, null, (app, id) => app.identity(id)],
  ['GET', /^\/teacher\/classes\/([1-9]\d*)\/materials$/, 'teacher', (app, id, key) => app.teacherMaterials(id, key)],
  ['GET', /^\/teacher\/assignments\/([1-9]\d*)$/, 'teacher', (app, id, key) => app.teacherAssignment(id, key)],
  ['POST', /^\/teacher\/assignments$/, 'teacher', (app, id, _, body) => app.publish(id, body)],
  ['POST', /^\/teacher\/recipients\/([1-9]\d*)\/revision-rounds$/, 'teacher', (app, id, key, body) => app.openRevision(id, key, body.round)],
  ['GET', /^\/student\/assignments$/, 'student', (app, id) => app.studentAssignments(id)],
  ['POST', /^\/student\/assignments\/([1-9]\d*)\/submissions$/, 'student', (app, id, key, body) => app.submit(id, key, body)],
];

async function readJSON(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) throw new ClassroomError(415, '只接受 JSON。');
  const chunks = [];
  let size = 0;
  for await (const part of req.iterator({destroyOnReturn: false})) {
    size += part.length;
    if (size > 128 * 1024) { req.resume(); throw new ClassroomError(413, '内容太长。'); }
    chunks.push(part);
  }
  let body;
  try { body = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks))); }
  catch { throw new ClassroomError(400, 'JSON 格式不正确。'); }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ClassroomError(400, '需要 JSON 对象。');
  return body;
}

export function createClassroomServer(app, credentials, {extraRoutes=[],assets=new Map(),demoAccounts} = {}) {
  return createServer(async (req, res) => {
    const send = (status, payload) => {
      res.writeHead(status, {'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff'});
      res.end(JSON.stringify(payload));
    };
    try {
      const host = req.headers.host;
      if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host ?? '') || (req.headers.origin && req.headers.origin !== `http://${host}`)) {
        throw new ClassroomError(403, '只允许本机访问。');
      }
      if (req.method === 'GET' && assets.has(req.url)) {
        const {type,content}=assets.get(req.url);
        res.writeHead(200,{'content-type':type,'cache-control':'no-store','x-content-type-options':'nosniff',
          'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'"});
        return res.end(content);
      }
      if (req.method === 'GET' && req.url === '/') return send(200, {service: '作业证据工作台 · 身份与收答 API', mode: '仅限虚构数据'});
      const url = new URL(req.url, `http://${host}`);
      const path = url.pathname.startsWith('/api/v1/') ? url.pathname.slice(7) : '';
      if (demoAccounts && path === '/demo-login' && ['GET','POST'].includes(req.method)) {
        if (req.socket.localAddress !== '127.0.0.1' || req.socket.remoteAddress !== '127.0.0.1') {
          throw new ClassroomError(403, '只允许本机演示登录。');
        }
        if (req.method === 'GET') return send(200, [...demoAccounts.keys()].map(id => ({id, name: app.identity(id).name})));
        const {id} = await readJSON(req);
        const token = demoAccounts.get(id);
        if (!token || credentials.get(token) !== id) throw new ClassroomError(404, '找不到该演示账号。');
        return send(200, {token});
      }
      for (const [method, pattern, role, invoke] of [...routes,...extraRoutes]) {
        const match = method === req.method && pattern.exec(path);
        if (!match) continue;
        const token = /^Bearer ([a-zA-Z0-9_-]+)$/.exec(req.headers.authorization ?? '')?.[1];
        const actor = credentials.get(token);
        if (!actor) throw new ClassroomError(401, '需要有效的演示账号令牌。');
        const identity = app.identity(actor);
        if (role && !identity.memberships.some(m => m.role === role)) throw new ClassroomError(403, '当前账号无权执行此操作。');
        const key = match[1] === undefined ? undefined : Number(match[1]);
        if (key !== undefined && !Number.isSafeInteger(key)) throw new ClassroomError(404, '找不到该资源。');
        const body = method === 'POST' ? await readJSON(req) : undefined;
        const result = role ? await invoke(app, actor, key, body, url.searchParams) : identity;
        if (Buffer.isBuffer(result)) {
          res.writeHead(200,{'content-type':'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            'content-disposition':`${method==='GET'?'inline':'attachment'}; filename="assignment.docx"`,'cache-control':'no-store','x-content-type-options':'nosniff'});
          return res.end(result);
        }
        return send(method === 'POST' && !result.replay ? 201 : 200, result);
      }
      throw new ClassroomError(404, '找不到该资源。');
    } catch (error) {
      if (!(error instanceof ClassroomError)) console.error('[classroom]', error.code || error.name);
      send(error instanceof ClassroomError ? error.status : 500, {error: error instanceof ClassroomError ? error.message : '服务出错，请稍后重试。'});
    }
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.length !== 3 || process.argv[2] !== '--demo') {
    console.error('当前仅支持虚构数据：node src/classroom-main.mjs --demo');
    process.exit(1);
  }
  const port = Number(process.env.CLASSROOM_PORT ?? 8094);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('CLASSROOM_PORT 无效。');
  const path = process.env.CLASSROOM_DEMO_DB_PATH ?? fileURLToPath(new URL('../data/classroom-demo.sqlite', import.meta.url));
  const app = createClassroom(path);
  app.demoSeed();
  const credentials = new Map([1,2,3,4,5].map(id => [randomBytes(24).toString('base64url'), id]));
  const server = createClassroomServer(app, credentials);
  server.listen(port, '127.0.0.1', () => {
    console.log(`本机收答 API（仅虚构数据）：http://127.0.0.1:${server.address().port}/api/v1`);
    console.log('以下是本次启动的演示令牌，重启即失效：');
    for (const [token, id] of credentials) {
      try { console.log(`${app.identity(id).name} ${token}`); }
      catch (error) { if (!(error instanceof ClassroomError)) throw error; }
    }
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close(() => { app.close(); process.exit(0); }));
}
