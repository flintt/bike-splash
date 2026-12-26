// 给页面盖版本戳，解决线上缓存导致新旧脚本混用的问题。
// 用法：npm run stamp（改完代码、提交之前运行）。npm test 会检查戳是不是最新的。
//
// 做法：把所有脚本和样式的内容算成一个短哈希，写进 version.json 和 index.html。
// 页面启动时不走缓存地取 version.json，再用“文件名?v=哈希”加载每个脚本——
// 同一个版本的脚本地址全都带同一个哈希，浏览器就不可能把不同版本的文件拼在一起。
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUILD_RE = /const BUILD = '[^']*';/, MODS_RE = /const MODULES = \[[^\]]*\];/, CSS_RE = /css\/style\.css\?v=[^"]*/;

function walk(dir, out = []) {
  for (const n of readdirSync(join(ROOT, dir)).sort()) {
    const p = join(dir, n);
    if (statSync(join(ROOT, p)).isDirectory()) walk(p, out); else out.push(p.split('\\').join('/'));
  }
  return out;
}

export function computeStamp() {
  const modules = [...walk('js'), ...walk('vendor')].filter(f => f.endsWith('.js'));
  const h = createHash('sha256');
  for (const f of [...modules, 'css/style.css']) { h.update(f); h.update(readFileSync(join(ROOT, f))); }
  // index.html 自己也算进去，但先把戳抹掉，否则每次盖戳都会变
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  h.update(html.replace(BUILD_RE, '').replace(MODS_RE, '').replace(CSS_RE, ''));
  return { v: h.digest('hex').slice(0, 10), modules };
}

export function readStamp() {
  const html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  const json = JSON.parse(readFileSync(join(ROOT, 'version.json'), 'utf8'));
  return { json, htmlBuild: (/const BUILD = '([^']*)';/.exec(html) || [])[1], htmlCss: (/css\/style\.css\?v=([^"]*)/.exec(html) || [])[1] };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const s = computeStamp();
  let html = readFileSync(join(ROOT, 'index.html'), 'utf8');
  for (const re of [BUILD_RE, MODS_RE, CSS_RE]) if (!re.test(html)) throw new Error(`index.html 里找不到 ${re}`);
  html = html.replace(BUILD_RE, `const BUILD = '${s.v}';`).replace(MODS_RE, `const MODULES = ${JSON.stringify(s.modules)};`).replace(CSS_RE, `css/style.css?v=${s.v}`);
  writeFileSync(join(ROOT, 'index.html'), html);
  writeFileSync(join(ROOT, 'version.json'), JSON.stringify(s) + '\n');
  console.log('版本戳', s.v, `（${s.modules.length} 个脚本）`);
}
