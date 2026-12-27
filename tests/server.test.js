'use strict';

/* node --test tests/server.test.js。只访问临时回环端口；网页和模型返回均为固定样例。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { createServer } = require('../server/server');
const { extractArticle, fetchArticle } = require('../server/article');
const { createFeedback, summarize } = require('../server/feedback');
const { AI_SYSTEM_PROMPT_V4 } = require('../app/prompts');

async function local(t, options = {}) {
  const server = createServer({ env: {}, ...options });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  t.after(() => new Promise(done => server.close(done)));
  const url = 'http://127.0.0.1:' + server.address().port;
  return async (route, data) => {
    const r = await fetch(url + '/api/' + route, data === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
    });
    return { status: r.status, data: await r.json() };
  };
}

const payload = {
  messages: [{ role: 'system', content: AI_SYSTEM_PROMPT_V4 }, { role: 'user', content: '样例正文' }]
};
const vote = { rating: 4, task: 'review', completed: true };

test('无密钥也可启动，状态与反馈默认关闭，模型失败不伪造结果', async t => {
  const api = await local(t, { request: () => assert.fail('不应向上游发请求') });
  assert.deepEqual((await api('status')).data, {
    ok: true, aiAvailable: false, toolboxAvailable: false, fetchAvailable: true, feedbackEnabled: false
  });
  assert.equal((await api('feedback', vote)).status, 403);
  assert.equal((await api('llm', payload)).data.ok, false);
  assert.equal((await api('llm-toolbox', { tool: 'talent' })).data.ok, false);
  assert.equal((await api('llm', null)).status, 400);
  assert.equal((await api('llm', { messages: [null, {}] })).status, 400);
  assert.equal((await api('fetch', { url: 'a'.repeat(8400) })).status, 413);
});

test('主线仅允许完整模板；工具箱复用模型通道，限制历史角色，错误不回显上游正文', async t => {
  const calls = [];
  const api = await local(t, {
    env: { SHIYI_API_KEY: 'fixture', SHIYI_MODEL: 'local-test', SHIYI_BASE_URL: 'https://example.invalid/v1/' },
    request: async (url, options) => {
      calls.push({ url, ...JSON.parse(options.body) });
      if (calls.length === 4) return new Response('sensitive upstream text', { status: 502 });
      return Response.json({ choices: [{ message: { content: '上游样例' } }] });
    }
  });
  assert.equal((await api('status')).data.aiAvailable, true);
  const altered = structuredClone(payload);
  altered.messages[0].content += '附加说明';
  assert.equal((await api('llm', altered)).status, 403);
  assert.equal((await api('llm-toolbox', { tool: 'duallayer' })).status, 400);
  assert.equal((await api('llm-toolbox', { tool: 'socratic', history: [{ role: 'system', content: 'x' }] })).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await api('llm', payload)).data.content, '上游样例');
  assert.deepEqual(calls[0].messages, payload.messages);
  assert.equal(calls[0].url, 'https://example.invalid/v1/chat/completions');
  assert.equal(calls[0].model, 'local-test');
  await api('llm-toolbox', { tool: 'duallayer', values: { topic: '虚拟内存' } });
  assert.match(calls[1].messages[0].content, /CARD_JSON/);
  const chat = await api('llm-toolbox', { tool: 'socratic', values: { confusion: '样例问题' } });
  assert.match(chat.data.turn, /样例问题/);
  assert.deepEqual((await api('llm', payload)).data, { ok: false, error: 'upstream HTTP 502' });
});

test('正文可按换行逐段重建，短标题和内联引文保留，导航、脚本和页脚排除', () => {
  const raw = '<head><title>读书 &amp; 记忆</title></head><body><nav>跳转</nav>' +
    '<article><h2>原理</h2><p>主动<b>回忆</b>比重读更有效。<br/>第二条&#x3002;</p>' +
    '<script>unused()</script><p>最后一句</p></article><footer>版权</footer></body>';
  const r = extractArticle(raw);
  assert.equal(r.title, '读书 & 记忆');
  assert.deepEqual(r.paragraphs, ['原理', '主动回忆比重读更有效。', '第二条。', '最后一句']);
  assert.equal(r.text, r.paragraphs.join('\n'));
  assert.equal(r.sourceLength, r.text.length);
  assert.equal(r.truncated, false);
  const wx = extractArticle('<script>msg_title="读书"</script><div id="js_content"><div>一</div><p>二</p></div>关注');
  assert.equal(wx.title, '读书');
  assert.equal(wx.text, '一\n二');
  assert.deepEqual(extractArticle('<p>请完成验证</p>'), { ok: false, error: 'wx-verify' });
});

test('正文截断显式标注完整长度，在 UTF-16 代理对边界保留完整字符', () => {
  const source = 'a'.repeat(29999) + '💡漏读部分';
  const r = extractArticle(source, true);
  assert.equal(r.truncated, true);
  assert.equal(r.sourceLength, source.length);
  assert.equal(r.text, 'a'.repeat(29999));
});

test('网页请求对每跳校验，限定正文体积，接口返回来源覆盖信息', async t => {
  let requests = 0;
  const sample = async url => {
    requests++;
    if (url.pathname === '/redirect') {
      return Object.assign(Readable.from([]), { statusCode: 302, headers: { location: 'http://127.0.0.1/' } });
    }
    const chunk = url.pathname === '/large' ? Buffer.alloc(3_000_001) : Buffer.from('<p>段一</p><p>段二</p>');
    return Object.assign(Readable.from([chunk]), { statusCode: 200, headers: {} });
  };
  const api = await local(t, { loadArticle: url => fetchArticle(url, sample) });
  const blocked = await api('fetch', { url: 'https://example.invalid/redirect' });
  assert.equal(blocked.data.error, 'blocked address');
  assert.equal(requests, 1);
  assert.equal((await api('fetch', { url: 'https://example.invalid/large' })).data.error, 'page too large');
  const r = (await api('fetch', { url: 'https://example.invalid/' })).data;
  assert.equal(r.text, '段一\n段二');
  assert.equal(r.sourceLength, 5);
  assert.equal(r.truncated, false);
});

test('试用反馈仅保存约定字段，禁止项目内存放，离线按任务汇总', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'shiyi-pilot-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const app = path.resolve(__dirname, '../app');
  assert.equal(createFeedback(app, app), null);
  const api = await local(t, { env: { SHIYI_FEEDBACK_DIR: dir } });
  assert.equal((await api('status')).data.feedbackEnabled, true);
  for (const invalid of [{ raw: '不应记录' }, { rating: 1.2 }, { rating: 0 }, { rating: 6 }, { task: 'x' }, { completed: 1 }]) {
    assert.equal((await api('feedback', { ...vote, ...invalid })).status, 400);
  }
  assert.equal((await api('feedback', vote)).status, 201);
  const line = await fs.readFile(path.join(dir, 'feedback.jsonl'), 'utf8');
  assert.equal(line, JSON.stringify(vote) + '\n');
  await api('feedback', { rating: 3, task: 'capture', completed: false });
  const summary = await summarize(dir);
  assert.deepEqual(summary.all, { responses: 2, completed: 1, meanRating: 3.5, completionRate: 0.5 });
  assert.equal(summary.tasks.review.meanRating, 4);
  assert.equal(summary.tasks.toolbox.completionRate, null);
  await fs.unlink(path.join(dir, 'feedback.jsonl'));
  await fs.rmdir(dir);
  assert.equal((await api('feedback', vote)).status, 503);
});
