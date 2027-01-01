/* 证据核对层。只在本地切段、选段、摘录、校验和展示，绝不发起网络请求。 */
'use strict';

const SOURCE_TEXT_LIMIT = 120000;
function limitSourceText(value) {
  const text = String(value || '').trim();
  if (text.length > SOURCE_TEXT_LIMIT) throw new Error('正文超过 12 万字，请分篇导入或选取章节。');
  return text;
}

/* 按换行和句末标点分段。超长单段继续拆分，不能将段尾悄悄丢掉。 */
function buildBlocks(paragraphs, article) {
  const fromLines = (Array.isArray(paragraphs) ? paragraphs : []).join('\n');
  const compact = s => s.replace(/\s+/g, '');
  const source = !article || compact(fromLines) === compact(article) ? fromLines : article;
  const blocks = [];
  for (let line of source.split(/\r\n?|\n/)) {
    line = line.trim();
    let start = 0;
    while (start < line.length) {
      let end = line.length;
      if (end - start > 700) {
        end = start + 700;
        for (let i = end - 1; i >= start + 350; i--) {
          if (/[。！？；!?;]|\s/.test(line[i])) { end = i + 1; break; }
        }
        if (/[\uD800-\uDBFF]/.test(line[end - 1])) end--;
      }
      const text = line.slice(start, end).trim();
      if (text) blocks.push({ id: 'b' + (blocks.length + 1), text });
      start = end;
    }
  }
  return blocks;
}

function readingTerms(goal) {
  const terms = new Set();
  for (const token of String(goal || '').toLowerCase().slice(0, 100).match(/[a-z0-9]+|[\u3400-\u9fff]+/g) || []) {
    if (/^[a-z0-9]/.test(token)) terms.add(token);
    else {
      for (let i = 0; i + 1 < token.length; i++) {
        const word = token.slice(i, i + 2);
        if (!/^(什么|如何|怎么|为何|为什么|知道|请问|是否|有哪|哪些|可以|这个|文中|作者)$/.test(word)) terms.add(word);
      }
    }
  }
  return [...terms];
}
function termScore(text, terms) {
  const lower = text.toLowerCase();
  return terms.reduce((score, term) => score + (lower.includes(term) ? 1 : 0), 0);
}

/* V1、V4 对比须使用完全相同的正文。预算含分段 ID、序列化转义及分隔符。
 * 长文优先读首尾与目标相关段落，余量在全篇等距取样，最后按原文顺序发送。 */
function readingPlan(blocks, goal, truncated = false, local = false) {
  const allChars = blocks.reduce((n, b) => n + b.text.length, 0);
  const terms = readingTerms(goal);
  let selection = blocks;
  if (!local && (allChars > 22000 || JSON.stringify(blocks).length > 25000)) {
    const chosen = new Set();
    let remaining = 22000, budget = 25000 - 2;
    function include(index) {
      if (chosen.has(index)) return;
      const block = blocks[index];
      if (!block || block.text.length > remaining) return;
      const cost = JSON.stringify(block).length + 1;
      if (cost > budget) return;
      chosen.add(index);
      budget -= cost;
      remaining -= block.text.length;
    }
    include(0);
    include(blocks.length - 1);
    if (terms.length) {
      const ranked = blocks.map((b, i) => ({ i, score: termScore(b.text, terms) }))
        .filter(b => b.score).sort((a, b) => b.score - a.score || a.i - b.i);
      for (const b of ranked) { include(b.i); if (remaining < 11000 || budget < 12500) break; }
    }
    for (let parts = 2; parts < blocks.length * 2 && remaining && budget > 20; parts *= 2) {
      for (let i = 1; i < parts; i += 2) include(Math.floor(i * blocks.length / parts));
    }
    selection = blocks.filter((_, i) => chosen.has(i));
  }
  const scope = {
    coverage: !allChars ? 'none' : truncated || selection.length < blocks.length ? 'partial' : 'full',
    truncated: !!truncated, totalBlocks: blocks.length, readBlocks: selection.length, allChars,
    readChars: selection.reduce((n, b) => n + b.text.length, 0)
  };
  return { blocks: selection, scope };
}

/* 使用确定的字符串查找，不将未经信任的模型输出插入正则表达式。 */
function matchSourceQuote(text, quote) {
  if (typeof text !== 'string' || typeof quote !== 'string' || !quote.trim()) return null;
  if (text.includes(quote)) return quote;
  const plain = quote.replace(/\s/g, '');
  const offset = text.replace(/\s/g, '').indexOf(plain);
  if (offset < 0) return null;
  let start = -1, pos = 0;
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) continue;
    if (pos === offset) start = i;
    if (++pos === offset + plain.length) return text.slice(start, i + 1);
  }
  return null;
}
function verifyExcerpt(text, excerpt) {
  if (!excerpt) return { excerpt: '', verbatim: null };
  const hit = matchSourceQuote(text, excerpt);
  return { excerpt: hit || excerpt, verbatim: !!hit };
}
function locateSource(blocks, quote, blockId) {
  if (typeof quote !== 'string' || !quote.trim() || quote.length > 700) return null;
  for (const b of blocks) {
    if (blockId && b.id !== blockId) continue;
    const actual = matchSourceQuote(b.text, quote);
    if (actual) return { blockId: b.id, quote: actual };
  }
  return null;
}

/* 数值检查只认同一个数量短语，拒绝只命中数字子串、单位换算、截断区间、
 * 删除“约/最快/至少”等边界的写法。这里只做词面校验，不声称验证事实。 */
const QUANTITY_UNIT = /^(?:万亿|万|亿|千|百)?(?:个百分点|%|‰|°[CF]?|倍|人次|分钟|小时|毫秒|微秒|纳秒|星期|工作日|个月|季度|公斤|千克|千米|公里|厘米|毫米|平米|平方米|美元|人民币|元|年|月|周|日|天|时|分|秒|岁|次|个|人|项|组|页|条|种|例|份|张|篇|本|套|件|家|度|点|米|克|吨|辆|台|名|步|轮|级|场|章|段|[a-zA-Zµμ]+(?:\/[a-zA-Z]+)?)/;
const QUANTITY_BEFORE = /(?:不超过|不少于|不低于|不高于|约为|大约|约|至少|至多|超过|最低|最高|最快|最早|最晚|预计|预测|可能|接近|仅有|只有|不到|小于|大于|低于|高于|上限|下限|[<>≤≥≈]=?)(?:在|为|是|有|达到|到)?$/;
function quantities(input) {
  const str = String(input || '').normalize('NFKC').replace(/[ \t\u3000]/g, '');
  const re = /\d+(?:,\d{3})*(?:\.\d+)?|[零〇一二两三四五六七八九十百千万亿]+(?:分之[零〇一二两三四五六七八九十百千万亿]+)?/g;
  const tokens = [];
  let m;
  while ((m = re.exec(str))) {
    const after = str.slice(re.lastIndex, re.lastIndex + 20);
    const unit = (after.match(QUANTITY_UNIT) || after.match(/^(?:万亿|亿|万|千|百)/) || [''])[0];
    if (!unit && !/^\d|分之/.test(m[0]) && !/^[到至~—–-][零〇一二两三四五六七八九十百千万亿]/.test(after)) continue;
    const prefix = str.slice(Math.max(0, m.index - 12), m.index);
    const qualifier = (prefix.match(QUANTITY_BEFORE) || [''])[0];
    const suffix = (after.slice(unit.length).match(/^(?:以上|以下|左右|以内|上下|余|多)/) || [''])[0];
    const previous = tokens[tokens.length - 1];
    const gap = previous && str.slice(previous.end, m.index);
    const isRange = previous && /^(?:到|至|~|—|–|-|−|～)$/.test(gap);
    const sign = !isRange && /(?:^|[^\d])[±+−-]$/.test(prefix) ? prefix.slice(-1) : '';
    const value = qualifier + sign + m[0] + unit + suffix;
    const end = re.lastIndex + unit.length + suffix.length;
    if (isRange) {
      previous.value += '~' + value;
      previous.end = end;
    } else tokens.push({ value, end });
    re.lastIndex += unit.length + suffix.length;
  }
  return tokens.map(t => t.value);
}
function numbersBound(claim, source) {
  const needed = quantities(claim);
  if (!needed.length) return true;
  const available = new Set(quantities(source));
  return needed.every(q => available.has(q));
}

/* 研读结果中的引文与卡片要点分别核对。引文逐字命中仅证明出处，
 * 不把原文与模型解释的语义一致性伪装成自动事实核查。 */
function groundScenario(sc, plan, fallbackTitle) {
  const text = plan.blocks.map(b => b.text).join('\n');
  const refs = [], points = [];
  for (const [i, point] of sc.points.entries()) {
    const supplied = sc.evidence && sc.evidence[i];
    const hit = supplied && typeof supplied.blockId === 'string' && supplied.quote && supplied.quote.length >= 6
      ? locateSource(plan.blocks, supplied.quote, supplied.blockId) : null;
    const anchor = hit || locateSource(plan.blocks, point);
    const support = anchor ? plan.blocks.find(b => b.id === anchor.blockId).text : text;
    if (!numbersBound(point, support) || (anchor && !numbersBound(point, anchor.quote))) continue;
    points.push(point);
    if (anchor) refs.push({ ...anchor, point: points.length });
  }
  if (sc.value === 'worth' && !points.length) throw new Error('要点中的数字、单位或范围无法核对，请查看原文');
  const removed = sc.points.length - points.length;
  const excerpt = locateSource(plan.blocks, sc.excerpt);
  if (excerpt && !refs.some(r => r.quote === excerpt.quote && r.blockId === excerpt.blockId)) refs.push(excerpt);
  const safe = (value, fallback) => numbersBound(value, text) ? value : fallback;
  const checked = {
    ...sc, points, title: safe(sc.title, fallbackTitle), action: safe(sc.action, ''),
    reason: safe(sc.reason, '判定理由含未核实的数据，请直接核对原文。'),
    excerpt: excerpt ? excerpt.quote : safe(sc.excerpt, ''),
    excerptVerbatim: sc.excerpt ? !!excerpt : null
  };
  delete checked.evidence;
  return { checked, refs, removed };
}

function groundGoal(v4, plan) {
  const text = plan.blocks.map(b => b.text).join('\n');
  if (plan.scope.coverage !== 'full' && v4.verdict === 'read_full') v4.verdict = 'read_parts';
  v4.points = v4.points.filter(pt => {
    const hit = pt.blockId && pt.quote && pt.quote.length >= 6 && locateSource(plan.blocks, pt.quote, pt.blockId);
    if (!hit) return false;
    const support = plan.blocks.find(b => b.id === hit.blockId).text;
    if (!numbersBound(pt.gist, support) || !numbersBound(pt.gist, hit.quote)) return false;
    if (!numbersBound(pt.why, support)) pt.why = '';
    if (!numbersBound(pt.linkLabel, support)) pt.linkLabel = '看原文';
    pt.quote = hit.quote;
    const start = plan.blocks.findIndex(b => b.id === pt.blockId);
    const end = plan.blocks.findIndex(b => b.id === pt.endBlockId);
    if (end < start || end - start !== Number(pt.endBlockId?.slice(1)) - Number(pt.blockId.slice(1))) pt.endBlockId = null;
    return true;
  });
  if (!numbersBound(v4.lead, text)) v4.lead = '答复中有无法核对的数据，请查看原文。';
  if (!numbersBound(v4.limitation, text)) v4.limitation = null;
  if (!v4.points.length && (v4.verdict === 'read_parts' || v4.verdict === 'read_full')) {
    v4.verdict = 'insufficient';
    v4.lead = '没有找到可逐字核对的目标引文，请直接查看原文快照。';
  }
  return v4;
}

/* 本地模式只抽取原文。按阅读目标词组重合度排序，优先保留完整句。 */
function extractSourceLines(blocks, goal) {
  const terms = readingTerms(goal);
  const causal = /为什么|为何|原因|影响|why\b/i.test(goal || '');
  const candidates = [];
  for (const b of blocks) {
    for (const sentence of b.text.split(/(?<=[。！？；!?])|(?<=\.)\s+/)) {
      const quote = sentence.trim();
      if (quote.length < 6) continue;
      const cause = causal && /因为|由于|所以|导致|影响|如果|引起|because\b/i.test(quote);
      const score = termScore(quote, terms) * 10 + (cause ? 5 : 0) +
        (quote.length >= 15 && quote.length <= 180 ? 2 : 0) - (/[?？]$/.test(quote) ? 3 : 0);
      candidates.push({ quote, blockId: b.id, score });
    }
  }
  // 题目常与用户问题高度重合。正文有可摘录的回答时，避免用问句本身作答案。
  const answers = candidates.filter(c => !/[?？]$/.test(c.quote));
  const pool = terms.length && answers.some(c => termScore(c.quote, terms) > 0) ? answers : candidates;
  const seen = new Set();
  const lines = [];
  for (const candidate of pool.sort((a, b) => b.score - a.score)) {
    if (seen.has(candidate.quote)) continue;
    seen.add(candidate.quote);
    lines.push({ blockId: candidate.blockId, quote: candidate.quote, point: lines.length + 1 });
    if (lines.length >= 3) break;
  }
  if (!lines.length) {
    blocks.slice(0, 3).forEach((b, i) => lines.push({ blockId: b.id, quote: b.text, point: i + 1 }));
  }
  return lines;
}

/* 报告与阅读器共享 capSnap 入口，导入的外部备份同样先校验引文再建立跳转。 */
function evidencePanelHTML(cap) {
  if (!cap || cap.status === 'processing' || cap.status === 'dropped') return '';
  const blocks = Array.isArray(cap.blocks) ? cap.blocks : [];
  const scope = cap.scope;
  const failed = cap.status === 'failed' || cap.status === 'restricted';
  const canExtract = failed && !cap.cardId &&
    String(cap.raw || blocks.map(b => b.text).join('')).replace(/\s/g, '').length >= 12;
  const canRebuild = cap.status === 'analyzed' && cap.cardDeleted && !cap.cardId &&
    (blocks.length || cap.scenario?.points?.length);
  if ((!scope || !blocks.length) && !canExtract && !canRebuild) return '';
  const escId = esc(cap.id);
  const refs = (Array.isArray(cap.evidence) ? cap.evidence : []).slice(0, 7).filter(r =>
    r && r.blockId && locateSource(blocks, r.quote, r.blockId));
  const summary = [];
  if (scope) {
    const selected = scope.readBlocks < scope.totalBlocks;
    const action = failed ? '本次留存' : cap.offline ? '本地摘读' : '送交模型';
    summary.push(action + ' ' + (failed ? scope.totalBlocks : scope.readBlocks) + ' 段，共 ' +
      (failed ? scope.allChars : scope.readChars) + ' 字');
    if (selected && !failed) summary.push('快照共 ' + scope.totalBlocks + ' 段、' + scope.allChars + ' 字');
    if (scope.truncated) summary.push('网页仅抓取到部分正文');
  }
  const lines = refs.map(r => {
    const label = r.point ? '要点 ' + r.point : '摘录';
    return '<button type="button" class="evidence-line" data-act="capSnap" data-id="' + escId +
      '" data-block="' + esc(r.blockId) + '" data-quote="' + esc(r.quote) + '" data-label="核对原文">' +
      '<span>' + esc(label) + ' · 第 ' + esc(String(r.blockId).slice(1)) + ' 段</span>' +
      (cap.offline ? '' : '<q>' + esc(r.quote) + '</q>') + '<span aria-hidden="true">↗</span></button>';
  }).join('');
  const notes = [];
  if (scope && scope.coverage === 'partial' && !failed) notes.push('仅依据选段，请勿据此推断全文。');
  if (cap.goalUnavailable) notes.push('本次未能核对阅读目标。');
  if (cap.removedPoints) notes.push('有 ' + cap.removedPoints + ' 条要点未通过数值核对，已移除。');
  if (refs.length && !cap.offline) {
    const hits = refs.filter(r => r.point).length;
    const total = cap.scenario?.points?.length || 0;
    if (total) notes.push('保留的 ' + total + ' 条要点中，有 ' + hits + ' 条可定位引文。');
    notes.push('点击核对原句，解读仍需自己判断。');
  }
  if (!refs.length && !failed && cap.realAI) notes.push('没有可逐字匹配的引文，请自行核对模型解读。');
  return '<section class="evidence-panel" aria-label="研读范围与原文依据">' +
    '<h3>' + (failed ? '原文已留存' : '研读范围与原文依据') + '</h3>' +
    (summary.length ? '<p>' + esc(summary.join(' · ')) + '</p>' : '') +
    (notes.length ? '<p>' + esc(notes.join(' ')) + '</p>' : '') +
    (cap.offline && lines ? '<div class="evidence-links">' + lines + '</div>' : lines) +
    (canRebuild ? '<p>原卡已删除，重新制卡将从今天开始复习。</p><button type="button" class="btn sm" data-act="decide" data-action="keep" data-id="' +
      escId + '">根据原报告重新制卡</button>' : '') +
    (canExtract ? '<button type="button" class="btn sm" data-act="offlineCard" data-id="' + escId +
      '">从原文摘录制卡</button><p>仅在此设备提取原句，不调用 AI。</p>' : '') + '</section>';
}
