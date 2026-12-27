/* 拾忆 · 本地收藏、原文摘读与 AI 研读。
 * 只有网页提取和模型调用经过同源服务。失败的任务保留来源，不产生演示卡。 */
'use strict';

function nextId(prefix) { return DB.nextId(prefix); }

async function proxyJSON(path, payload) {
  if (typeof portable !== 'undefined' && portable) throw new Error('单文件版不联网，请使用原文摘读。');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), path === '/api/fetch' ? 95000 : 130000);
  try {
    const r = await fetch(path, {
      method: 'POST', signal: controller.signal,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload)
    });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('请求超时，请稍后重试');
    throw e;
  } finally { clearTimeout(timer); }
}

async function askModel(prompt, content) {
  const r = await proxyJSON('/api/llm', { messages: [
    { role: 'system', content: prompt }, { role: 'user', content }
  ] });
  if (!r || r.error || !r.content) throw new Error(r?.error || '模型服务暂不可用');
  return r.content;
}

function parseModelJSON(txt) {
  const raw = String(txt || '').trim();
  const start = raw.indexOf('{'), end = raw.lastIndexOf('}');
  if (start !== -1 && end > start) {
    try {
      const obj = JSON.parse(raw.slice(start, end + 1));
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) return obj;
    } catch (_) { /* 不向用户显示可能含正文片段的解析器错误 */ }
  }
  throw new Error('模型返回格式不正确');
}
function cleanText(value, max = 500) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}
function parseCardFields(o) {
  const title = cleanText(o.title, 160);
  const points = Array.isArray(o.points) ? o.points.map(p => cleanText(p)).filter(Boolean).slice(0, 6) : [];
  if (!title) throw new Error('模型未返回有效标题');
  return { title, points, excerpt: cleanText(o.excerpt) };
}
function parseScenario(txt) {
  const o = parseModelJSON(txt);
  const worth = ['worth', '值得', '值得读'].includes(o.value);
  if (!worth && !['not', '不值得', '不建议读'].includes(o.value)) throw new Error('未识别的阅读建议');
  const fields = parseCardFields(o);
  if (worth && !fields.points.length) throw new Error('模型未返回可用要点');
  return {
    ...fields, value: worth ? 'worth' : 'not', contentType: cleanText(o.contentType, 40) || '内容',
    action: cleanText(o.action, 120), reason: cleanText(o.reason),
    evidence: Array.isArray(o.evidence) ? o.evidence.slice(0, 6) : []
  };
}
function parseV4(txt) {
  const o = parseModelJSON(txt);
  if (!['read_full', 'read_parts', 'skim', 'skip', 'insufficient'].includes(o.verdict)) {
    throw new Error('未识别的目标核对结果');
  }
  const points = Array.isArray(o.points) ? o.points.slice(0, 3) : [];
  return {
    verdict: o.verdict, lead: cleanText(o.lead), limitation: cleanText(o.limitation),
    points: points.filter(p => p && cleanText(p.gist)).map(p => ({
      gist: cleanText(p.gist), why: cleanText(p.why), question: cleanText(p.question, 120),
      blockId: cleanText(p.blockId, 12), endBlockId: cleanText(p.endBlockId, 12),
      quote: cleanText(p.quote), linkLabel: cleanText(p.linkLabel, 48) || '看原文'
    }))
  };
}

function captureInput({ kind, value, filename, goal, mode }) {
  let title, sourceName, sourceUrl = null, raw = null;
  if (kind === 'link') {
    const link = String(value || '').trim();
    let url;
    try { url = new URL(/^https?:\/\//i.test(link) ? link : 'https://' + link); }
    catch (_) { throw new Error('链接格式不正确'); }
    if (url.username || url.password || url.href.length > 4096) throw new Error('请提供普通网页链接');
    url.hash = '';
    sourceUrl = url.href;
    title = url.hostname.replace(/^www\./, '');
    sourceName = title === 'mp.weixin.qq.com' ? '微信公众号' : title;
  } else {
    raw = limitSourceText(value);
    if (kind === 'file') {
      title = (filename || '').replace(/\.[^.]+$/, '') || '导入的文档';
      sourceName = '本地文档' + (filename ? ' · ' + filename : '');
    } else {
      const line = raw.split(/\r?\n/, 1)[0];
      title = line.length > 40 ? line.slice(0, 40) + '…' : line || '未命名笔记';
      sourceName = '粘贴文本';
    }
  }
  return {
    type: kind === 'file' ? 'doc' : kind, title, sourceName, sourceUrl, raw,
    goal: cleanText(goal, 60) || null, mode: mode === 'offline' ? 'offline' : 'ai'
  };
}

async function prepareSource(cap, local = false) {
  const fromLink = cap.type === 'link' && !cap.replenished;
  const floor = fromLink && !local ? 60 : 12;
  /* 模型失败后的重试、转本地摘录均使用已留存的同一份快照。 */
  if (fromLink && cap.snapshot && cap.blocks?.length &&
    cap.blocks.map(b => b.text).join('').replace(/\s/g, '').length >= floor) return;
  let article = cap.raw || '', truncated = false;
  if (fromLink) {
    const r = await proxyJSON('/api/fetch', { url: cap.sourceUrl });
    if (!r?.ok) throw new Error(r?.error || '未获取到正文');
    article = limitSourceText(r.text || (r.paragraphs || []).join('\n'));
    if (r.title) cap.title = cleanText(r.title, 200) || cap.title;
    truncated = !!(r.textTruncated ?? r.truncated ?? (r.sourceLength > article.length));
  }
  cap.blocks = buildBlocks(null, article);
  cap.snapshot = cap.blocks.length > 0;
  cap.truncated = truncated;
  if (article.replace(/\s/g, '').length < floor) throw new Error('正文不足 ' + floor + ' 字，请补充内容');
}

async function readWithModel(cap, plan, compare = false) {
  const material = { coverage: plan.scope.coverage, blocks: plan.blocks };
  const main = askModel(AI_SYSTEM_PROMPT, JSON.stringify({
    title: cleanText(cap.title, 200), source: cleanText(cap.sourceName, 160), ...material
  })).then(parseScenario).then(sc => groundScenario(sc, plan, cap.title));
  const goal = (compare || cap.goal)
    ? askModel(AI_SYSTEM_PROMPT_V4, JSON.stringify({ goal: cap.goal, ...material }))
      .then(parseV4).then(v4 => groundGoal(v4, plan))
    : Promise.resolve(null);
  const [primary, secondary] = await Promise.allSettled([main, goal]);
  const v4 = secondary.status === 'fulfilled'
    ? secondary.value && { ...secondary.value, ok: true, goal: cap.goal }
    : { ok: false, error: errorLabel(secondary.reason) };
  if (primary.status === 'rejected') {
    if (!compare) throw primary.reason;
    return { v1: { ok: false, error: errorLabel(primary.reason) }, v4 };
  }
  const { checked, refs, removed } = primary.value;
  return { v1: { ...checked, ok: true }, v4, refs, removed };
}

function errorLabel(error) {
  const message = String(error?.message || error || '');
  if (/wx-verify/.test(message)) return '微信要求验证，暂时无法读取正文';
  if (/fetch failed|failed to fetch|network|ECONN|unreachable/i.test(message)) return '服务连接失败，请检查网络';
  if (/missing .*KEY|not configured|未配置/i.test(message)) return '当前未配置模型服务';
  if (/HTTP\s*429|rate limit/i.test(message)) return '请求频繁，请稍后重试';
  return message.slice(0, 100) || '服务暂不可用，请稍后重试';
}

function buildCard(cap, data) {
  return {
    id: nextId('card'), captureId: cap?.id || null, title: data.title, points: data.points.slice(),
    excerpt: data.excerpt || '', excerptVerbatim: data.excerptVerbatim ?? null,
    sourceName: data.sourceName || cap?.sourceName || '手动创建', sourceUrl: cap?.sourceUrl || null,
    tags: data.tags || [data.contentType || '个人笔记'], status: 'learning', stage: 0,
    reviews: 0, due: true, dueAt: startOfTodayMs(), nextLabel: '今日到期',
    shared: false, cover: cap?.cover || null, createdAt: '刚刚', createdAtMs: Date.now(),
    demo: !!(cap?.demo && !cap.replenished), offline: !!data.offline
  };
}
function addCard(cap, data) {
  const card = buildCard(cap, data);
  DB.cards.unshift(card);
  DB.commit({ card });
  return card;
}
function existingCapture(cap) {
  return {
    cap, card: cap.cardId ? DB.cardById(cap.cardId) || null : null,
    duplicate: true, failed: cap.status === 'failed', restricted: cap.status === 'restricted'
  };
}
function attachCard(cap, data) {
  if (cap.cardId && DB.cardById(cap.cardId)) return existingCapture(cap);
  const card = buildCard(cap, data);
  DB.cards.unshift(card);
  cap.cardId = card.id;
  delete cap.cardDeleted;
  cap.status = 'analyzed';
  DB.commit({ card, cap });
  return { cap, card };
}
function sourceCard(cap, refs) {
  return {
    title: cap.goal || cap.title, points: refs.map(r => r.quote),
    excerpt: refs[0].quote, excerptVerbatim: true, tags: ['原文摘录'], offline: true
  };
}

/* 同标签用 Promise 合并，支持 Web Locks 时还跨标签串行分配收藏和处理任务。 */
const activeReadings = new Map();
function readingLock(key, fn) {
  if (globalThis.navigator?.locks?.request) return navigator.locks.request('shiyi:' + key, fn);
  return fn();
}
const readingOwner = (() => {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2);
  try {
    const stored = sessionStorage.getItem('shiyi-reading-owner');
    if (stored) return stored;
    sessionStorage.setItem('shiyi-reading-owner', id);
  } catch (_) { /* 禁用存储时仅本页生效 */ }
  return id;
})();
function markReading(cap) {
  cap.status = 'processing';
  cap.step = 0;
  cap.job = { owner: readingOwner, started: Date.now() };
  cap.failReason = null;
  cap.fetchError = null;
}
function interruptReading(cap) {
  cap.status = 'failed';
  cap.failReason = '上次处理已中断，原始材料已保留，可重新处理';
  delete cap.job;
}
function recoverReadings() {
  const isReload = globalThis.performance?.getEntriesByType?.('navigation')?.[0]?.type === 'reload';
  let changed = false;
  for (const cap of DB.captures) {
    if (cap.status !== 'processing' || activeReadings.has(cap.id)) continue;
    if (cap.job?.started > Date.now() - 240000 && !(cap.job.owner === readingOwner && isReload)) continue;
    interruptReading(cap);
    changed = true;
  }
  if (changed) DB.save();
  return changed;
}
recoverReadings();
if (typeof window !== 'undefined') {
  window.addEventListener('focus', () => {
    if (recoverReadings() && typeof render === 'function') render();
  });
  window.addEventListener('pagehide', event => {
    if (event.persisted) return;
    const unfinished = DB.captures.filter(c => activeReadings.has(c.id) &&
      c.status === 'processing' && c.job?.owner === readingOwner);
    unfinished.forEach(interruptReading);
    if (unfinished.length) DB.save();
  });
}

async function processReading(id, local, onStep) {
  DB.sync?.();
  const cap = DB.captureById(id);
  if (!cap) return null;
  if (cap.status !== 'processing' && !(local && ['failed', 'restricted'].includes(cap.status))) {
    return existingCapture(cap);
  }
  if (cap.cardId && DB.cardById(cap.cardId)) return existingCapture(cap);
  markReading(cap);
  const job = cap.job;
  function current() {
    const currentCap = DB.captureById(id);
    return currentCap === cap && currentCap.job === job && currentCap.status === 'processing';
  }
  function step(n) { cap.step = n; if (onStep) onStep(n); }
  Object.assign(cap, {
    mode: local ? 'offline' : 'ai', realAI: false, offline: false, scope: null,
    evidence: [], removedPoints: 0, verdict: null, scenario: null, v4: null,
    goalUnavailable: false, cardId: null
  });
  try {
    step(1);
    await prepareSource(cap, local);
    if (!current()) return null;
    const plan = readingPlan(cap.blocks, cap.goal, cap.truncated, local);
    cap.scope = plan.scope;
    step(2);
    DB.commit({ cap }); // 长时间模型请求前保存快照，刷新中断仍可摘读
    if (local) {
      const refs = extractSourceLines(cap.blocks, cap.goal);
      if (!refs.length) throw new Error('未找到可供摘录的正文');
      cap.offline = true;
      cap.evidence = refs;
      cap.verdict = {
        value: 'worth', contentType: '原文摘录',
        reason: '按你的选择保留原句，未调用 AI，也未评定阅读价值。'
      };
      step(4);
      delete cap.job;
      return attachCard(cap, sourceCard(cap, refs));
    }
    const { v1, v4, refs, removed } = await readWithModel(cap, plan);
    DB.sync?.();
    if (!current()) return null;
    step(3);
    cap.realAI = true;
    cap.v4 = v4?.ok ? v4 : null;
    cap.goalUnavailable = !!(cap.goal && !cap.v4);
    cap.evidence = refs;
    cap.removedPoints = removed;
    cap.verdict = { value: v1.value, contentType: v1.contentType, reason: v1.reason };
    cap.scenario = v1;
    step(4);
    delete cap.job;
    if (v1.value === 'worth') return attachCard(cap, v1);
    cap.status = 'awaiting';
    DB.commit({ cap });
    return { cap, card: null };
  } catch (error) {
    if (error.name === 'StorageWriteError') throw error;
    if (!current()) return null;
    const sourceFailed = cap.step === 1;
    const message = errorLabel(error);
    const restricted = sourceFailed && cap.type === 'link' && /^HTTP\s*(401|402|403)\b/i.test(message);
    cap.status = restricted ? 'restricted' : 'failed';
    cap.fetchError = sourceFailed ? message : null;
    cap.failReason = restricted ? '该页面需要登录或付费，无法抓取全文'
      : (sourceFailed ? '' : local ? '摘读未完成 · ' : 'AI 分析未完成 · ') + message;
    delete cap.job;
    DB.commit({ cap });
    return { cap, card: null, failed: !restricted, restricted };
  }
}
async function runReading(id, local, onStep) {
  const active = activeReadings.get(id);
  if (active) {
    const result = await active;
    return result && { ...result, duplicate: true };
  }
  const job = readingLock('reading:' + id, () => processReading(id, local, onStep));
  activeReadings.set(id, job);
  try { return await job; }
  catch (e) {
    const cap = DB.captureById(id);
    if (e.name === 'StorageWriteError' && cap?.status === 'processing' && cap.job?.owner === readingOwner) {
      // 主库仍含提交时的原文。写不下分析结果时，允许在本页直接重试。
      interruptReading(cap);
      cap.failReason = e.message;
      DB.save();
    }
    throw e;
  } finally { activeReadings.delete(id); }
}

function groundedCard(content, material, fallbackTitle, hasSource = true) {
  const data = parseCardFields(parseModelJSON(content));
  data.points = data.points.filter(p => numbersBound(p, material));
  if (!data.points.length) throw new Error('未能提炼出可核对的要点，请检查材料后重试');
  if (!numbersBound(data.title, material)) data.title = fallbackTitle;
  if (!numbersBound(data.excerpt, material)) data.excerpt = '';
  return { ...data, ...(hasSource ? verifyExcerpt(material, data.excerpt) : { excerptVerbatim: null }) };
}
function sourceForCard(cap, query) {
  if (!cap) return '';
  const blocks = cap.blocks?.length ? cap.blocks : buildBlocks(null, cap.raw || '');
  const plan = readingPlan(blocks, query, cap.truncated);
  return plan.blocks.map(b => b.text).join('\n');
}

const api = {
  async abTest({ kind, value, goal }) {
    const cap = captureInput({ kind, value, goal });
    await prepareSource(cap);
    const plan = readingPlan(cap.blocks, cap.goal, cap.truncated);
    const t = Date.now();
    const { v1, v4 } = await readWithModel(cap, plan, true);
    return {
      sourceName: cap.sourceName, pageTitle: cap.title, coverage: plan.scope.coverage,
      chars: plan.scope.readChars, blockCount: plan.blocks.length, blocks: plan.blocks,
      scope: plan.scope, totalMs: Date.now() - t, v1, v4
    };
  },

  async submitCapture(input) {
    const data = captureInput(input);
    return readingLock('capture', () => {
      DB.sync?.();
      const existing = DB.captures.find(c => !!c.demo === !!input.demo && c.status !== 'dropped' &&
        (!input.mode || (c.mode || 'ai') === data.mode) && (c.goal || null) === data.goal &&
        (data.sourceUrl ? c.sourceUrl === data.sourceUrl : !c.sourceUrl && c.raw === data.raw));
      if (existing) return existing;
      const cap = {
        ...data, id: nextId('cap'), collectedAt: '刚刚', collectedAtMs: Date.now(),
        cover: null, snapshot: false, verdict: null, cardId: null, realAI: false,
        demo: !!input.demo, scenario: null
      };
      markReading(cap);
      DB.captures.unshift(cap);
      DB.commit({ cap });
      return cap;
    });
  },
  analyzeCapture(id, onStep) { return runReading(id, false, onStep); },
  offlineCard(id, onStep) { return runReading(id, true, onStep); },
  async retryCapture(id) {
    const cap = DB.captureById(id);
    if (!cap || !['failed', 'restricted'].includes(cap.status)) return cap;
    markReading(cap);
    DB.commit({ cap });
    return cap;
  },

  async decideCapture(id, action) {
    return readingLock('reading:' + id, () => {
      DB.sync?.();
      const cap = DB.captureById(id);
      if (!cap) return null;
      if (action === 'drop') {
        if (cap.status !== 'dropped') {
          cap.prevStatus = cap.status;
          cap.status = 'dropped';
          cap.droppedAt = Date.now();
          DB.commit({ cap });
        }
        return { cap, card: null };
      }
      if (action !== 'keep') return existingCapture(cap);
      if (cap.status === 'analyzed' && cap.cardDeleted && !cap.cardId) {
        if (cap.scenario?.points?.length) return attachCard(cap, cap.scenario);
        const refs = extractSourceLines(cap.blocks || [], cap.goal);
        if (refs.length) return attachCard(cap, sourceCard(cap, refs));
        return existingCapture(cap);
      }
      if (cap.status !== 'awaiting') return existingCapture(cap);
      cap.userDecision = 'keep';
      const sc = cap.scenario || {};
      const excerpt = verifyExcerpt((cap.blocks || []).map(b => b.text).join('\n'), sc.excerpt);
      return attachCard(cap, {
        title: sc.title || cap.title, points: sc.points?.length ? sc.points : ['已保留这条材料，请编辑卡片补充要点。'],
        excerpt: excerpt.excerpt, excerptVerbatim: excerpt.verbatim, tags: ['用户保留']
      });
    });
  },
  async restoreCapture(id) {
    const cap = DB.captureById(id);
    if (!cap || cap.status !== 'dropped') return cap;
    cap.status = cap.prevStatus && cap.prevStatus !== 'dropped' ? cap.prevStatus : 'awaiting';
    cap.prevStatus = null;
    delete cap.droppedAt;
    DB.commit({ cap });
    return cap;
  },

  async toolboxRun(tool, values, history, input) {
    const r = await proxyJSON('/api/llm-toolbox', { tool, values: values || {}, history: history || [], input: input || '' });
    if (!r.ok) throw new Error(r.error || '生成失败');
    return r;
  },
  async deepDive(capId, mode, query) {
    const cap = DB.captureById(capId);
    const text = sourceForCard(cap, query);
    if (!text.trim()) throw new Error('这条收藏没有可用的正文');
    const reverse = mode === 'reverse';
    const content = await askModel(reverse ? AI_DEEP_REVERSE : AI_DEEP_DUAL,
      (reverse ? '拆解方向：' : '想深入理解的概念：') + cleanText(query, 500) + '\n\n选用材料：\n' + text);
    const data = groundedCard(content, text, cap.title);
    return addCard(cap, { ...data, tags: ['深挖 · ' + (reverse ? '反向拆解' : '双层解释')] });
  },
  async extractCardFromChat(toolName, msgs) {
    const transcript = (Array.isArray(msgs) ? msgs : [])
      .map(m => (m.role === 'user' ? '用户：' : '教练：') + String(m.content || '').trim())
      .join('\n\n').slice(-22000);
    if (!transcript.trim()) throw new Error('对话内容为空');
    const sourceName = '工具箱 · ' + toolName;
    const content = await askModel(AI_CHAT, '工具方法：' + toolName + '\n\n对话记录：\n' + transcript);
    const data = groundedCard(content, transcript, sourceName, false);
    return addCard(null, { ...data, sourceName, tags: [sourceName] });
  },
  async createCard({ title, points, excerpt, tags }) {
    const cleaned = items => Array.isArray(items) ? items.map(s => String(s).trim()).filter(Boolean) : [];
    const labels = cleaned(tags);
    return addCard(null, {
      title: String(title || '').trim(), points: cleaned(points), excerpt: String(excerpt || '').trim(),
      tags: labels.length ? labels : ['个人笔记']
    });
  },
  async updateCard(id, patch) {
    const card = DB.cardById(id);
    if (!card) throw new Error('卡片已不存在');
    if (patch.excerpt !== undefined && patch.excerpt !== card.excerpt) {
      const cap = DB.captureById(card.captureId);
      card.excerptVerbatim = cap?.blocks?.length && patch.excerpt
        ? !!locateSource(cap.blocks, patch.excerpt) : null;
    }
    Object.assign(card, patch);
    DB.commit({ card });
    return card;
  },
  async reextractCard(id) {
    const card = DB.cardById(id);
    if (!card) throw new Error('卡片不存在');
    const cap = card.captureId ? DB.captureById(card.captureId) : null;
    const text = sourceForCard(cap, card.title);
    const material = text || [card.title, ...card.points, card.excerpt].join('\n').slice(0, 22000);
    const content = await askModel(text ? AI_REEXTRACT : AI_REFINE, '原标题：' + cleanText(card.title, 200) + '\n材料：\n' + material);
    const data = groundedCard(content, material, card.title, !!text);
    Object.assign(card, data, { offline: false });
    if (card.tags?.includes('原文摘录')) card.tags = card.tags.map(t => t === '原文摘录' ? 'AI 重提炼' : t);
    DB.commit({ card });
    return card;
  },
  async setCardStatus(id, status) {
    const card = DB.cardById(id);
    if (!card) throw new Error('卡片已不存在');
    card.status = status;
    DB.commit({ card });
    return card;
  },
  async deleteCard(id) {
    const index = DB.cards.findIndex(c => c.id === id);
    if (index < 0) return false;
    const [card] = DB.cards.splice(index, 1);
    const cap = DB.captures.find(c => c.cardId === id);
    if (cap) {
      cap.cardId = null;
      cap.cardDeleted = true;
    }
    DB.commit({ card, cap, deleting: true });
    return true;
  },
  reviewFeedback(cardId, feedback, opts) {
    return applyReviewFeedback(cardId, feedback, opts);
  }
};
