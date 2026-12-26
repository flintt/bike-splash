// 版本戳必须和当前文件内容一致，否则线上会按旧版本号加载新文件。忘了就运行 npm run stamp。
import test from 'node:test';
import assert from 'node:assert/strict';
import { computeStamp, readStamp } from '../tools/stamp.mjs';

test('版本戳是最新的（不是就运行 npm run stamp）', () => {
  const want = computeStamp(), have = readStamp();
  assert.equal(have.json.v, want.v, 'version.json 过期了');
  assert.equal(have.htmlBuild, want.v, 'index.html 里的 BUILD 过期了');
  assert.equal(have.htmlCss, want.v, 'index.html 里样式表的版本号过期了');
  assert.deepEqual(have.json.modules, want.modules, '脚本清单过期了');
  assert.ok(want.modules.includes('js/main.js') && want.modules.includes('vendor/three.module.min.js'));
});
