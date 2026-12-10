// HTTP 层：路由、解析请求、状态码与错误码映射。业务判断全部在 service。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AppError } from './errors.mjs';
import { LIMITS } from './contracts.mjs';
import { markdownHeaders } from './export.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = join(here, '..', 'public');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(text),
    'cache-control': 'no-store',
  });
  res.end(text);
}

function sendText(res, status, body, headers = {}) {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(body);
}

async function readBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > LIMITS.bodyMaxBytes) {
      throw new AppError('E_PAYLOAD_TOO_LARGE', `请求体超过 ${Math.round(LIMITS.bodyMaxBytes / 1024)}KB 上限`);
    }
    chunks.push(chunk);
  }
  if (size === 0) return {};
  const text = Buffer.concat(chunks).toString('utf8');
  try {
    const parsed = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new AppError('E_PAYLOAD_INVALID', '请求体必须是 JSON 对象');
    }
    return parsed;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('E_PAYLOAD_INVALID', '请求体不是合法 JSON');
  }
}

function compile(pattern) {
  const keys = [];
  const regex = new RegExp(
    `^${pattern
      .split('/')
      .map((seg) => {
        if (seg.startsWith(':')) {
          keys.push(seg.slice(1));
          return '([^/]+)';
        }
        return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      })
      .join('/')}$`,
  );
  return { regex, keys };
}

async function serveStatic(res, pathname) {
  const relative = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const resolved = normalize(join(PUBLIC_DIR, relative));
  if (!resolved.startsWith(PUBLIC_DIR)) {
    sendText(res, 403, '禁止访问');
    return;
  }
  try {
    const file = await readFile(resolved);
    res.writeHead(200, {
      'content-type': MIME[extname(resolved)] ?? 'application/octet-stream',
      'cache-control': 'no-cache',
    });
    res.end(file);
  } catch {
    sendText(res, 404, '页面不存在');
  }
}

export function createHttpServer({ service, logger = console }) {
  const routes = [];
  const add = (method, pattern, handler) => routes.push({ method, ...compile(pattern), handler });

  add('GET', '/api/health', () => ({ status: 200, body: service.health() }));

  add('GET', '/api/projects', ({ query }) => ({ status: 200, body: service.listProjects({ status: query.get('status') ?? undefined }) }));

  add('POST', '/api/projects', ({ body }) => ({ status: 201, body: service.createProject(body) }));

  add('POST', '/api/projects/import', ({ body }) => ({ status: 201, body: service.importProject(body) }));

  add('GET', '/api/projects/:id', ({ params }) => ({ status: 200, body: service.getProject(params.id) }));

  add('GET', '/api/projects/:id/export', ({ params, query }) => {
    const view = query.get('view') ?? 'student';
    const result = service.exportProject(params.id, view);
    if (result.kind === 'json') {
      return {
        status: 200,
        body: result.body,
        headers: { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent('项目.json')}` },
      };
    }
    return { status: 200, raw: result.body, headers: markdownHeaders(view) };
  });

  add('POST', '/api/projects/:id/finalize', ({ params }) => ({ status: 200, body: service.finalizeProject(params.id) }));

  add('POST', '/api/projects/:id/generation-jobs', ({ params, body }) => {
    const result = service.submitGeneration(params.id, body);
    return { status: 202, body: { taskId: result.job.id, status: result.job.status, deduplicated: result.deduplicated } };
  });

  add('GET', '/api/projects/:id/jobs', ({ params }) => ({ status: 200, body: service.listJobs(params.id) }));

  add('GET', '/api/projects/:id/jobs/:jobId', ({ params }) => ({ status: 200, body: service.getJob(params.id, params.jobId) }));

  add('POST', '/api/projects/:id/jobs/:jobId/cancel', ({ params }) => ({ status: 200, body: service.cancelJob(params.id, params.jobId) }));

  add('GET', '/api/projects/:id/proposals', ({ params, query }) => ({
    status: 200,
    body: service.listProposals(params.id, { status: query.get('status') ?? undefined }),
  }));

  add('POST', '/api/projects/:id/proposals/:proposalId/apply', ({ params, body }) => ({
    status: 200,
    body: service.applyProposal(params.id, params.proposalId, body),
  }));

  add('POST', '/api/projects/:id/proposals/:proposalId/discard', ({ params }) => ({
    status: 200,
    body: service.discardProposal(params.id, params.proposalId),
  }));

  add('PATCH', '/api/projects/:id/questions/:questionId', ({ params, body }) => ({
    status: 200,
    body: service.patchQuestion(params.id, params.questionId, body),
  }));

  add('POST', '/api/projects/:id/questions/:questionId/review', ({ params, body }) => ({
    status: 200,
    body: service.reviewQuestion(params.id, params.questionId, body),
  }));

  add('POST', '/api/projects/:id/questions/:questionId/revision-jobs', ({ params, body }) => {
    const job = service.submitRevision(params.id, params.questionId, body);
    return { status: 202, body: { taskId: job.id, status: job.status } };
  });

  const server = createServer(async (req, res) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      sendText(res, 400, '请求地址不合法');
      return;
    }

    const method = req.method ?? 'GET';
    const pathname = decodeURIComponent(url.pathname);

    if (method === 'GET' && !pathname.startsWith('/api/')) {
      await serveStatic(res, pathname);
      return;
    }

    let matched = null;
    let pathExists = false;
    for (const route of routes) {
      const m = route.regex.exec(pathname);
      if (!m) continue;
      pathExists = true;
      if (route.method !== method) continue;
      matched = { route, params: Object.fromEntries(route.keys.map((key, i) => [key, m[i + 1]])) };
      break;
    }

    if (!matched) {
      if (pathExists) sendJson(res, 405, { error: { code: 'E_METHOD_NOT_ALLOWED', message: '该地址不支持此请求方法' } });
      else sendJson(res, 404, { error: { code: 'E_NOT_FOUND', message: '接口不存在' } });
      return;
    }

    try {
      const body = ['POST', 'PATCH', 'PUT'].includes(method) ? await readBody(req) : {};
      const result = await matched.route.handler({
        params: matched.params,
        query: url.searchParams,
        body,
      });
      if (result.raw !== undefined) {
        const headers = { 'content-type': 'text/markdown; charset=utf-8', ...result.headers };
        res.writeHead(result.status ?? 200, headers);
        res.end(result.raw);
        return;
      }
      sendJson(res, result.status ?? 200, result.body);
    } catch (error) {
      if (error instanceof AppError) {
        sendJson(res, error.status, error.toJSON());
        return;
      }
      logger.error?.('[http] 未处理异常', error?.message);
      sendJson(res, 500, {
        error: { code: 'E_INTERNAL', message: '服务内部错误，已记录日志；本次操作未保存' },
      });
    }
  });

  return server;
}
