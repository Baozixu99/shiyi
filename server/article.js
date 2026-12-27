'use strict';

/* 只读抓取公开的静态正文。重定向逐跳校验，DNS 结果直接供本次 socket 使用。 */
const http = require('node:http');
const https = require('node:https');
const dns = require('node:dns');
const net = require('node:net');

const MAX_BYTES = 3_000_000;
const MAX_CHARS = 30_000;
const blocked4 = new net.BlockList();
const blocked6 = new net.BlockList();
for (const [base, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16],
  ['192.0.0.0', 24], ['198.18.0.0', 15], ['224.0.0.0', 3]
]) blocked4.addSubnet(base, prefix);
for (const [base, prefix] of [
  ['::', 96], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['fc00::', 7],
  ['fe80::', 10], ['ff00::', 8], ['2002::', 16]
]) blocked6.addSubnet(base, prefix, 'ipv6');

function isBlocked(ip) {
  const family = net.isIP(ip);
  return !family || (family === 4 ? blocked4.check(ip) : blocked6.check(ip, 'ipv6'));
}

function safeLookup(host, options, done) {
  dns.lookup(host, { all: true }, (err, addresses) => {
    if (err || !addresses.length) return done(new Error('dns failed'));
    if (addresses.some(a => isBlocked(a.address))) return done(new Error('blocked address'));
    if (options.all) return done(null, addresses);
    done(null, addresses[0].address, addresses[0].family);
  });
}

function validateUrl(url) {
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('invalid url');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (net.isIP(host)) {
    if (isBlocked(host)) throw new Error('blocked address');
  } else if (!host.includes('.') || /\.(?:localhost|local|internal)$/i.test(host)) {
    throw new Error('blocked host');
  }
}

function getPage(url, signal) {
  const agent = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    agent.get(url, {
      lookup: safeLookup, agent: false, signal,
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'Accept-Encoding': 'identity'
      }
    }, resolve).on('error', reject);
  });
}

async function readPage(res) {
  const type = res.headers['content-type'] || 'text/html';
  if (!/^(?:text\/(?:html|plain)|application\/xhtml\+xml)(?:;|$)/i.test(type)) {
    throw new Error('unsupported content type');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error('page too large');
    chunks.push(chunk);
  }
  const buffer = Buffer.concat(chunks);
  const charset = (type + ' ' + buffer.subarray(0, 4096).toString('latin1'))
    .match(/charset\s*=\s*["']?([\w.-]+)/i);
  let decoder;
  try { decoder = new TextDecoder(charset?.[1] || 'utf-8'); }
  catch { decoder = new TextDecoder('utf-8'); }
  return extractArticle(decoder.decode(buffer), /^text\/plain/i.test(type));
}

async function fetchArticle(input, get = getPage) {
  let url;
  try { url = new URL(input); } catch { return { ok: false, error: 'invalid url' }; }
  const signal = AbortSignal.timeout(25_000);
  try {
    for (let hop = 0; hop < 3; hop++) {
      validateUrl(url);
      const res = await get(url, signal);
      try {
        if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
          url = new URL(res.headers.location, url);
          continue;
        }
        if (res.statusCode !== 200) return { ok: false, error: 'HTTP ' + res.statusCode };
        return await readPage(res);
      } finally { res.destroy(); }
    }
    return { ok: false, error: 'redirect limit' };
  } catch (e) {
    const known = ['invalid url', 'blocked host', 'blocked address', 'dns failed',
      'unsupported content type', 'page too large'];
    const error = signal.aborted ? 'fetch timeout' : known.includes(e.message) ? e.message : 'fetch failed';
    return { ok: false, error };
  }
}

function decodeEntities(text) {
  const named = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", ndash: '–', mdash: '—' };
  return text.replace(/&(#x[\da-f]{1,6}|#\d{1,7}|\w{2,10});/gi, (raw, key) => {
    if (!key.startsWith('#')) return Object.hasOwn(named, key) ? named[key] : raw;
    const code = /^#x/i.test(key) ? parseInt(key.slice(2), 16) : Number(key.slice(1));
    return code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : raw;
  });
}

/* 保留段落、短句和标题。内联标签只去标签，不在原句中间插空格。 */
function htmlToText(html) {
  return decodeEntities(html.replace(/\s+/g, ' ')
    .replace(/<\/?(?:p|div|br|hr|h[1-6]|section|article|li|blockquote|tr|td|pre)\b[^>]*>/gi, '\n')
    .replace(/<\/?[a-z][^>]*>/gi, ''));
}

function extractArticle(raw, plain = false) {
  let title = '';
  let body = raw;
  if (!plain) {
    const titleTag = raw.match(/<title\b[^>]*>([^<]{1,1000})<\/title>/i)?.[1]?.trim();
    const fallback = raw.match(/msg_title\s*=\s*['"]([^'"]{1,300})['"]/)
      || raw.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']{1,300})["']/i)
      || raw.match(/<meta[^>]+content=["']([^"']{1,300})["'][^>]+property=["']og:title["']/i);
    title = decodeEntities(titleTag || fallback?.[1] || '').trim().slice(0, 200);
    const cleaned = raw.replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<(script|style|noscript|template|svg|head|title|nav|footer|aside)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
    const content = cleaned.match(/<(div|section)\b[^>]*\bid\s*=\s*["']js_content["'][^>]*>/i);
    let main = cleaned;
    if (content) {
      // 微信正文常由嵌套的 section/div 组成，按同名标签深度找结束位置。
      const rest = cleaned.slice(content.index + content[0].length);
      const tags = new RegExp('</?' + content[1] + '\\b[^>]*>', 'ig');
      let depth = 1;
      main = rest;
      for (const tag of rest.matchAll(tags)) {
        depth += tag[0].startsWith('</') ? -1 : 1;
        if (!depth) { main = rest.slice(0, tag.index); break; }
      }
    } else {
      main = cleaned.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i)?.[1]
        || cleaned.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i)?.[1]
        || cleaned.match(/<body\b[^>]*>([\s\S]*?)<\/body>/i)?.[1] || cleaned;
    }
    body = htmlToText(main);
  }
  const source = body.split(/\r?\n/).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
  if (!plain && source.length < 800 && /环境异常|请完成验证|操作存在异常|访问过于频繁|去验证|异常访问/.test(title + source)) {
    return { ok: false, error: 'wx-verify' };
  }
  if (!source) return { ok: false, error: 'no content' };
  const text = source.slice(0, MAX_CHARS).replace(/[\ud800-\udbff]$/, '').trimEnd();
  const truncated = text.length < source.length;
  return { ok: true, title, text, paragraphs: text.split('\n'), sourceLength: source.length, truncated, textTruncated: truncated };
}

module.exports = { fetchArticle, extractArticle };
