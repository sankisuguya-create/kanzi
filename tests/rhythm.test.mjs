// リズムで音読（rhythm/index.html）の計算の検査。ページの <script> を取り出して Node で読む（1ファイルのページのまま検査するため）
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const html = fs.readFileSync(new URL('../rhythm/index.html', import.meta.url), 'utf8');
const src = html.match(/<script>\n([\s\S]*?)<\/script>/)[1];
const ctx = { module: { exports: {} } };
vm.createContext(ctx);
vm.runInContext(src, ctx);
const R = ctx.module.exports;

test('ページは1ファイルで、外のファイル・通信に頼らない', () => {
  assert.ok(!/<script[^>]+src=|<link[^>]+stylesheet|https?:\/\/(?!www\.w3\.org)/.test(html.replace(/<!--[\s\S]*?-->/g, '')), '外部の読み込みがある');
  assert.ok(html.includes('<html lang="ja">'), 'lang="ja"');
  assert.ok(/<meta name="ui-layout" content="target=64; unit=10">/.test(html), '寸法の宣言');
});

test('パターン: どれも8つの8分音符で、名前と楽器がそろっている', () => {
  const names = new Set(['kick', 'snare', 'hat', 'clap', 'hi', 'lo', 'don', 'kaa']);
  assert.equal(R.PATTERNS.length, 5);
  for (const p of R.PATTERNS) for (const [k, v] of Object.entries(p.seq)) {
    assert.ok(names.has(k), `${p.id}: 楽器 ${k}`);
    assert.match(v, /^[x.]{8}$/, `${p.id}.${k}`);
  }
});

test('ズンズンチャ: ズン・ズン・ズンズン・チャ（1拍目・2拍目・3拍目の表と裏・4拍目がスネア）', () => {
  const seq = Array.from({ length: 8 }, (_, i) => R.hits('zun', i).join('+'));
  assert.deepEqual(seq, ['kick', '', 'kick', '', 'kick', 'kick', 'snare', '']);
  assert.deepEqual([...R.hits('zun', 8)], ['kick'], '9つ目は次の小節の1つ目');
  assert.deepEqual([...R.hits('none', 0)], ['hi'], '知らないパターンはメトロノーム');
});

test('はやさ: 40〜180 にまるめ、1つの8分音符は 60/BPM/2 秒', () => {
  assert.equal(R.clampBpm(10), 40);
  assert.equal(R.clampBpm(999), 180);
  assert.equal(R.clampBpm('abc'), R.BPM_DEF);
  assert.equal(R.clampBpm(89.6), 90);
  assert.equal(R.stepDur(120), 0.25);
});

test('拍にそろえる: 格子点から0.08秒以内はすぐ、それより後は次の格子点', () => {
  assert.equal(R.quantize(1.05, 1, 1.25), 1.05);
  assert.equal(R.quantize(1.08, 1, 1.25), 1.08);
  assert.equal(R.quantize(1.1, 1, 1.25), 1.25);
  assert.equal(R.quantize(0.9, 1, 1.25), 1, '格子点より前に来ない');
});

test('タップテンポ: 直近の続きの間隔の平均。2秒より空いたら数え直す', () => {
  assert.equal(R.tapTempo([0]), null);
  assert.equal(R.tapTempo([0, 0.5, 1, 1.5]), 120);
  assert.equal(R.tapTempo([0, 1, 2, 5, 5.5]), 120, '2秒より前のタップは使わない');
  assert.equal(R.tapTempo([0, 0.6, 1.2, 1.8, 2.4, 2.9, 3.4, 3.9, 4.4]), 120, '直近4間隔だけ');
});

test('だんだん速く: 4小節ごと（0小節目は除く）に +5、180 でとまる', () => {
  assert.equal(R.nextBpm(90, 0, true), 90);
  assert.equal(R.nextBpm(90, 3, true), 90);
  assert.equal(R.nextBpm(90, 4, true), 95);
  assert.equal(R.nextBpm(90, 4, false), 90);
  assert.equal(R.nextBpm(178, 8, true), 180);
});

test('設定: 壊れた値は既定にもどす', () => {
  assert.deepEqual({ ...R.normSettings(null) }, { ...R.DEFAULTS });
  const s = R.normSettings({ pattern: 'x', bpm: 500, voice: 'scr', countIn: 'yes', volR: 'l' });
  assert.equal(s.pattern, 'zun'); assert.equal(s.bpm, 180); assert.equal(s.voice, 'scr');
  assert.equal(R.normSettings({ voice: 'yo' }).voice, 'hey', '消した声（よぉ〜っ）が保存されていたら HEY! にもどす'); assert.equal(s.countIn, true); assert.equal(s.volR, 'l');
});
