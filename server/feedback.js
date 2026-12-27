'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const TASKS = ['capture', 'review', 'toolbox', 'other'];
const FILE = 'feedback.jsonl';

function validFeedback(data) {
  return data && Object.keys(data).length === 3 &&
    Number.isInteger(data.rating) && data.rating >= 1 && data.rating <= 5 &&
    TASKS.includes(data.task) && typeof data.completed === 'boolean';
}

/* 只有管理员显式配置了外部目录才写入。公开站点目录、项目源码内均禁用。 */
function createFeedback(directory, staticDir) {
  if (!directory || !path.isAbsolute(directory)) return null;
  try {
    const project = path.basename(__dirname) === 'server' ? path.dirname(__dirname) : __dirname;
    const roots = [project, staticDir].map(p => fs.realpathSync(p));
    const isPublic = dir => roots.some(root => {
      const rel = path.relative(root, dir);
      return rel === '' || (!path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep));
    });
    if (isPublic(path.resolve(directory))) return null;
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const dir = fs.realpathSync(directory);
    if (isPublic(dir)) return null;
    fs.accessSync(dir, fs.constants.W_OK);
    const file = path.join(dir, FILE);
    if (fs.existsSync(file)) {
      if (!fs.lstatSync(file).isFile()) return null;
      fs.accessSync(file, fs.constants.W_OK);
    }
    return async ({ rating, task, completed }) => {
      const line = JSON.stringify({ rating, task, completed }) + '\n';
      await fs.promises.appendFile(file, line, { mode: 0o600 });
    };
  } catch {
    return null;
  }
}

/* 管理员仅在本机汇总。不输出单条记录，不提供 HTTP 读取接口。 */
async function summarize(directory) {
  const tally = () => ({ responses: 0, completed: 0, ratingSum: 0 });
  const all = tally();
  const tasks = Object.fromEntries(TASKS.map(t => [t, tally()]));
  const file = fs.createReadStream(path.join(directory, FILE), { encoding: 'utf8' });
  for await (const line of readline.createInterface({ input: file, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    const data = JSON.parse(line);
    if (!validFeedback(data)) throw new Error('invalid row');
    for (const bucket of [all, tasks[data.task]]) {
      bucket.responses++;
      if (data.completed) bucket.completed++;
      bucket.ratingSum += data.rating;
    }
  }
  for (const bucket of [all, ...Object.values(tasks)]) {
    bucket.meanRating = bucket.responses ? +(bucket.ratingSum / bucket.responses).toFixed(2) : null;
    bucket.completionRate = bucket.responses ? +(bucket.completed / bucket.responses).toFixed(4) : null;
    delete bucket.ratingSum;
  }
  return { all, tasks };
}

if (require.main === module) {
  summarize(process.argv[2] || process.env.SHIYI_FEEDBACK_DIR)
    .then(data => console.log(JSON.stringify(data, null, 2)))
    .catch(() => {
      console.error('请确认目录中存在可读取、格式正确的 feedback.jsonl。用法：node server/feedback.js <反馈目录>');
      process.exitCode = 1;
    });
}

module.exports = { validFeedback, createFeedback, summarize };
