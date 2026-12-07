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

test('パターン: どれも1小節16の16分音符で、楽器がそろっている。単調な手拍子・和太鼓は無い', () => {
  const names = new Set(['kick', 'snare', 'hat', 'ohat', 'clap', 'hi', 'lo']);
  assert.deepEqual([...R.PATTERNS].map((p) => p.id), ['metro', 'zun', 'beat8', 'hiphop', 'disco']);
  for (const p of R.PATTERNS) {
    for (const [k, v] of Object.entries(p.seq)) {
      assert.ok(names.has(k), `${p.id}: 楽器 ${k}`);
      assert.match(v, /^[xo.]{16}$/, `${p.id}.${k}`);
    }
    assert.equal(R.barSteps(p.id), 16);
  }
});

test('ズンズンチャ: ズン・ズン・ズンズン・チャ（1・2・3拍目の表と裏・4拍目がスネア）、裏に小さなハット', () => {
  const at = (i) => R.hits('zun', i).join('+');
  assert.deepEqual([0, 4, 8, 10, 12].map(at), ['kick', 'kick', 'kick', 'kick+hat', 'snare']);
  assert.deepEqual([...R.hitsV('zun', 2)].map((h) => [...h]), [['hat', 0.45]], '裏のハットは弱く');
  assert.deepEqual([...R.hits('zun', 16)], ['kick'], '17番目は次の小節の1番目');
  assert.deepEqual([...R.hits('none', 0)], ['hi'], '知らないパターンはメトロノーム');
});

test('ノれるビート: 2・4拍目にスネア（クラップ）、裏の音がある', () => {
  for (const id of ['beat8', 'hiphop', 'disco']) {
    const back = [4, 12].every((i) => R.hits(id, i).some((n) => n === 'snare' || n === 'clap'));
    const off = Array.from({ length: 16 }, (_, i) => i).filter((i) => i % 4 !== 0).some((i) => R.hits(id, i).length);
    assert.ok(back && off, id);
  }
  assert.ok(R.hits('hiphop', 7).includes('kick'), 'ヒップホップ：16分の裏のキック');
  assert.ok([2, 6, 10, 14].every((i) => R.hits('disco', i).includes('ohat')) && [0, 4, 8, 12].every((i) => R.hits('disco', i).includes('kick')), 'ディスコ：4つ打ち＋裏のオープンハット');
});

test('はやさ: 40〜300 にまるめ、1つの16分音符は 60/BPM/4 秒', () => {
  assert.equal(R.clampBpm(10), 40);
  assert.equal(R.clampBpm(999), 300);
  assert.equal(R.clampBpm('abc'), R.BPM_DEF);
  assert.equal(R.clampBpm(89.6), 90);
  assert.equal(R.stepDur(120), 0.125);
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

test('だんだん速く: 4小節ごと（0小節目は除く）に +5、300 でとまる', () => {
  assert.equal(R.nextBpm(90, 0, true), 90);
  assert.equal(R.nextBpm(90, 3, true), 90);
  assert.equal(R.nextBpm(90, 4, true), 95);
  assert.equal(R.nextBpm(90, 4, false), 90);
  assert.equal(R.nextBpm(298, 8, true), 300);
});

test('設定: 壊れた値は既定にもどす', () => {
  assert.deepEqual({ ...R.normSettings(null) }, { ...R.DEFAULTS });
  const s = R.normSettings({ pattern: 'x', bpm: 500, voice: 'scr', countIn: 'yes', volR: 'l' });
  assert.equal(s.pattern, 'zun'); assert.equal(s.bpm, 300); assert.equal(s.voice, 'scr');
  assert.equal(R.normSettings({ voice: 'yo' }).voice, 'hey', '消した声（よぉ〜っ）が保存されていたら HEY! にもどす');
  assert.equal(R.normSettings({ voice: 'hai' }).voice, 'hey', '消した声（ハイ!）も HEY! にもどす');
  assert.equal(R.normSettings({ pattern: 'taiko' }).pattern, 'zun', '消したパターン（和太鼓・手拍子）はズンズンチャにもどす'); assert.equal(s.countIn, true); assert.equal(s.volR, 'l');
});
