/* 拾忆 · Node 20，无第三方依赖。源码目录托管 app/，发布包托管 public/。 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { TOOLS, CARD_TAIL } = require('./toolbox.js');
const { fetchArticle } = require('./article.js');
const { createFeedback, validFeedback } = require('./feedback.js');

const appDir = path.join(__dirname, '..', 'app');
const defaultDir = path.basename(__dirname) === 'server' && fs.existsSync(path.join(appDir, 'index.html'))
  ? appDir : path.join(__dirname, 'public');

const routes = new Map([
  ['/api/fetch',       { cap: 8192,   perHour: 60 }],
  ['/api/llm',         { cap: 131072, perHour: 20, ai: true }],
  ['/api/llm-toolbox', { cap: 131072, perHour: 40, ai: true }],
  ['/api/feedback',    { cap: 512,    perHour: 30 }]
]);

/* 进程内限流。IP 不写盘，定期释放过期记录。两条 AI 通道共享 24 小时总额。 */
function createLimiter() {
  const buckets = new Map();
  let lastCleanup = 0;
  let day = [];
  return (ip, name, route) => {
    const now = Date.now();
    if (now - lastCleanup >= 3600000) {
      for (const [key, times] of buckets) {
        if (now - times.at(-1) >= 3600000) buckets.delete(key);
      }
      lastCleanup = now;
    }
    const key = ip + name;
    const times = (buckets.get(key) || []).filter(t => now - t < 3600000);
    if (times.length >= route.perHour) return false;
    if (route.ai) {
      day = day.filter(t => now - t < 86400000);
      if (day.length >= 400) return false;
      day.push(now);
    }
    times.push(now);
    buckets.set(key, times);
    return true;
  };
}

/* ---------------- 工具 ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webp': 'image/webp'
};
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
/* 长请求保活：部署网关约 30s 无响应字节即断（504 request_timeout）。
   立即写响应头，等待上游期间每 10s 写一个换行——JSON.parse 容忍前导空白，
   客户端 r.json() 不受影响。上游完成后一次性写完整 JSON。 */
async function sendJsonKeepalive(res, work) {
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  const ping = setInterval(() => res.write('\n'), 10000);
  res.once('close', () => clearInterval(ping));
  try {
    const result = await work;
    if (!res.destroyed) res.end(JSON.stringify(result));
  } catch {
    if (!res.destroyed) res.end(JSON.stringify({ ok: false, error: 'request failed' }));
  } finally { clearInterval(ping); }
}

function readBody(req, cap) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > cap) return reject(new Error('body too large'));
      chunks.push(c);
    });
    req.on('end', () => {
      if (size > cap) return;
      try {
        const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (input && typeof input === 'object' && !Array.isArray(input)) return resolve(input);
      } catch {}
      reject(new Error('bad json'));
    });
    req.on('error', reject);
  });
}

/* 只返回通用错误与状态码，不把上游返回的请求片段、凭据或异常栈传入页面。 */
function modelClient(env, request) {
  const apiKey = (env.SHIYI_API_KEY || '').trim();
  const model = env.SHIYI_MODEL || 'deepseek-v4.1-flash';
  const base = (env.SHIYI_BASE_URL || 'https://ws-87k3b558xqetd2mn.cn-beijing.maas.aliyuncs.com/compatible-mode/v1').replace(/\/+$/, '');
  async function generate(messages) {
    if (!apiKey) return { ok: false, error: 'server missing SHIYI_API_KEY' };
    const signal = AbortSignal.timeout(120000);
    try {
      const r = await request(base + '/chat/completions', {
        method: 'POST', redirect: 'error', signal,
        headers: { 'Authorization': 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, messages, temperature: 0.4, stream: false })
      });
      if (!r.ok) {
        await r.body?.cancel();
        return { ok: false, error: 'upstream HTTP ' + r.status };
      }
      const content = (await r.json()).choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) return { ok: false, error: 'empty model response' };
      return { ok: true, content };
    } catch {
      return { ok: false, error: signal.aborted ? 'upstream timeout' : 'upstream unavailable' };
    }
  }
  return { generate, configured: Boolean(apiKey) };
}

function handleLlm(res, input, generate, allowed) {
  const msgs = input.messages;
  if (!Array.isArray(msgs) || msgs.length !== 2 || msgs[0]?.role !== 'system' || msgs[1]?.role !== 'user') {
    return sendJson(res, 400, { ok: false, error: 'bad messages' });
  }
  const [sys, user] = msgs.map(m => m.content);
  if (!allowed.has(sys)) return sendJson(res, 403, { ok: false, error: 'prompt not allowed' });
  if (typeof user !== 'string' || !user.trim() || user.length > 28000) {
    return sendJson(res, 400, { ok: false, error: 'bad user content' });
  }
  return sendJsonKeepalive(res, generate([
    { role: 'system', content: sys },
    { role: 'user', content: user }
  ]));
}

/* ---------------- /api/llm-toolbox ----------------
   工具箱专用通道：prompt 模板全部保存在服务端（toolbox.js），
   前端只传工具 id + 填空值 +（多轮对话时的）历史消息。
   不接受任意 system prompt，与主线一样无法被当作开放代理使用。 */
function fillTemplate(tpl, values) {
  return String(tpl).replace(/\{(\w+)\}/g, (m, k) => {
    const v = values && values[k] !== undefined ? String(values[k]).trim() : '';
    return v;
  }).replace(/^\s+/, '').replace(/\n{3,}/g, '\n\n');
}
function handleToolbox(res, input, generate) {
  const tool = typeof input.tool === 'string' && Object.hasOwn(TOOLS, input.tool) && TOOLS[input.tool];
  if (!tool) return sendJson(res, 400, { ok: false, error: 'unknown tool' });
  const values = input.values && typeof input.values === 'object' && !Array.isArray(input.values) ? input.values : {};
  const history = Array.isArray(input.history) ? input.history : [];
  if (tool.mode === 'single' || !history.length) {
    for (const { key, required } of tool.fields) {
      const v = values[key] ?? '';
      if (typeof v !== 'string' || v.length > 12000 || (required && !v.trim())) {
        return sendJson(res, 400, { ok: false, error: 'invalid field: ' + key });
      }
    }
  }

  let messages;
  if (tool.mode === 'single') {
    const user = fillTemplate(tool.user, values);
    if (user.length > 28000) return sendJson(res, 400, { ok: false, error: 'content too large' });
    messages = [
      { role: 'system', content: tool.system + CARD_TAIL },
      { role: 'user', content: user }
    ];
  } else {
    if (history.length > 40) return sendJson(res, 400, { ok: false, error: 'history too long' });
    const hmsgs = [];
    for (const h of history) {
      const role = h && h.role;
      const content = h && typeof h.content === 'string' ? h.content : '';
      if ((role !== 'user' && role !== 'assistant') || !content || content.length > 8000) {
        return sendJson(res, 400, { ok: false, error: 'bad history' });
      }
      hmsgs.push({ role, content });
    }
    const turn = history.length === 0 ? fillTemplate(tool.first, values) : input.input;
    if (typeof turn !== 'string' || !turn.trim() || turn.length > 8000) {
      return sendJson(res, 400, { ok: false, error: 'bad input' });
    }
    messages = [{ role: 'system', content: tool.system }, ...hmsgs, { role: 'user', content: turn }];
  }

  return sendJsonKeepalive(res, generate(messages).then(result => {
    if (result.ok && tool.mode === 'chat') result.turn = messages.at(-1).content;
    return result;
  }));
}

/* ---------------- 静态文件 ---------------- */
function serveStatic(res, pathname, publicDir) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.normalize(path.join(publicDir, rel));
  if (!file.startsWith(publicDir + path.sep) && file !== path.join(publicDir, 'index.html')) {
    res.writeHead(403); res.end('forbidden'); return;
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('not found'); return; }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(data);
  });
}

function createServer({ env = process.env, request = fetch, loadArticle = fetchArticle } = {}) {
  const dir = path.resolve(env.SHIYI_STATIC_DIR || defaultDir);
  const allowed = new Set(Object.values(require(path.join(dir, 'prompts.js'))));
  const { generate, configured } = modelClient(env, request);
  const saveFeedback = createFeedback(env.SHIYI_FEEDBACK_DIR, dir);
  if (env.SHIYI_FEEDBACK_DIR && !saveFeedback) console.warn('反馈目录不可用，已关闭试用反馈。');
  const rateLimit = createLimiter();

  return http.createServer(async (req, res) => {
    const pathname = (req.url || '/').split('?')[0];
    try {
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (pathname === '/api/status') {
          return sendJson(res, 200, {
            ok: true, aiAvailable: configured, fetchAvailable: true,
            toolboxAvailable: configured, feedbackEnabled: Boolean(saveFeedback)
          });
        }
        return serveStatic(res, pathname, dir);
      }
      const route = routes.get(pathname);
      if (!route || req.method !== 'POST') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
      if (pathname === '/api/feedback') {
        if (!saveFeedback) return sendJson(res, 403, { ok: false, error: 'feedback disabled' });
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
          return sendJson(res, 415, { ok: false, error: 'JSON required' });
        }
      }
      if (!rateLimit(req.socket.remoteAddress, pathname, route)) {
        return sendJson(res, 429, { ok: false, error: 'rate limited, try later' });
      }
      const input = await readBody(req, route.cap);
      switch (pathname) {
        case '/api/fetch': return await sendJsonKeepalive(res, loadArticle(input.url));
        case '/api/llm': return await handleLlm(res, input, generate, allowed);
        case '/api/llm-toolbox': return await handleToolbox(res, input, generate);
        case '/api/feedback':
          if (!validFeedback(input)) return sendJson(res, 400, { ok: false, error: 'invalid feedback' });
          try { await saveFeedback(input); }
          catch { return sendJson(res, 503, { ok: false, error: 'feedback unavailable' }); }
          return sendJson(res, 201, { ok: true });
      }
    } catch (e) {
      if (res.headersSent || res.destroyed) return;
      const status = e.message === 'body too large' ? 413 : e.message === 'bad json' || e instanceof URIError ? 400 : 500;
      sendJson(res, status, { ok: false, error: status === 500 ? 'internal error' : 'invalid request' });
    }
  });
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8000);
  const host = process.env.SHIYI_HOST || '0.0.0.0';
  const server = createServer();
  server.listen(port, host, () => console.log('ShiYi listening on ' + host + ':' + server.address().port));
}
module.exports = { createServer };
