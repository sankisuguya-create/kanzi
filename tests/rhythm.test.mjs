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

test('パターン: どれも1小節16の16分音符で、楽器がそろっている。メトロノーム・手拍子・和太鼓・ディスコは無い', () => {
  const names = new Set(['kick', 'snare', 'hat', 'ohat', 'ep', 'piano', 'bass', 'harp', 'koto', 'lkoto', 'sbass', 'pad', 'skank']);
  assert.deepEqual([...R.PATTERNS].map((p) => p.id), ['zun', 'beat8', 'hiphop', 'lofi', 'waltz', 'harp', 'wafu', 'cyber', 'reggae']);
  for (const p of R.PATTERNS) {
    for (const [k, v] of Object.entries(p.seq)) {
      assert.ok(names.has(k), `${p.id}: 楽器 ${k}`);
      assert.match(v, /^[xo.]{16}$/, `${p.id}.${k}`);
    }
    assert.equal(R.barSteps(p.id), 16);
    for (const r of ['H', 'W', 'B']) for (const [k, v] of Object.entries(p.cell[r])) { assert.ok(k in p.seq, `${p.id}.${r}.${k}`); assert.match(v, /^[xo.]{4}$/); }
  }
});

test('ズンズンチャ: ズン・ズン・ズンズン・チャ（1・2・3拍目の表と裏・4拍目がスネア）、裏に小さなハット', () => {
  const at = (i) => R.hits('zun', i).join('+');
  assert.deepEqual([0, 4, 8, 10, 12].map(at), ['kick', 'kick', 'kick', 'kick+hat', 'snare']);
  assert.deepEqual([...R.hitsV('zun', 2)].map((h) => [...h]), [['hat', 0.45]], '裏のハットは弱く');
  assert.deepEqual([...R.hits('zun', 16)], ['kick'], '17番目は次の小節の1番目');
  assert.deepEqual([...R.hits('none', 0)], ['kick'], '知らないパターンはズンズンチャ');
});

test('ノれるビート: 2・4拍目にスネア（クラップ）、裏の音がある', () => {
  for (const id of ['beat8', 'hiphop']) {
    const back = [4, 12].every((i) => R.hits(id, i).includes('snare'));
    const off = Array.from({ length: 16 }, (_, i) => i).filter((i) => i % 4 !== 0).some((i) => R.hits(id, i).length);
    assert.ok(back && off, id);
  }
  assert.ok(R.hits('hiphop', 7).includes('kick'), 'ヒップホップ：16分の裏のキック');
  assert.ok(R.hits('beat8', 14).includes('ohat'), '8ビート：小節の終わりにオープンハット');
});

test('優雅系・メロディ系: 和音の進行を持ち、小節ごとに和音が変わる。旋律の楽器は無い（和音とベースだけ）', () => {
  for (const id of ['lofi', 'waltz', 'harp', 'wafu', 'cyber', 'reggae']) {
    const p = R.PATTERNS.find((x) => x.id === id);
    assert.ok(p.prog.length >= 4, id);
    for (const c of p.prog) { assert.ok(Number.isInteger(c.b) && c.b >= 36 && c.b <= 48, `${id} 低音 ${c.b}`); for (const m of [...(c.c || []), ...(c.t || [])]) assert.ok(m >= 52 && m <= 84, `${id} 音 ${m}`); }
    assert.notEqual(JSON.stringify(R.chordAt(id, 0)), JSON.stringify(R.chordAt(id, 1)), '次の小節で和音が変わる');
    assert.equal(JSON.stringify(R.chordAt(id, p.prog.length)), JSON.stringify(R.chordAt(id, 0)), '一回りしたら初めにもどる');
    assert.equal(R.chordAt(id, -1), null, 'カウント中は和音なし');
  }
  assert.equal(R.chordAt('zun', 0), null);
  assert.ok(!R.hits('reggae', 0).includes('kick') && R.hits('reggae', 8).includes('kick'), 'レゲエ：1拍目は空け、3拍目にキック（ワンドロップ）');
  assert.equal(R.barSeq('reggae', '4', 0).skank, '..x...x...x...x.', 'レゲエ：和音は裏拍');
  assert.equal(R.barSeq('cyber', '4', 0).sbass.length, 16); assert.equal(R.hitIndex('cyber', 'sbass', 5, '4', 0), 5, 'サイバー：ベースは16分で毎回');
  assert.equal(R.PATTERNS.find((x) => x.id === 'waltz').meter, '3', 'ワルツは3拍子');
  const w = R.barSeq('waltz', '3', 0);
  assert.equal(w.bass, 'x...........'); assert.equal(w.piano, '....o...o...', 'ワルツ：ズン（低音）・チャ・チャ（和音）');
  assert.deepEqual([0, 2, 4, 6, 8, 10, 12, 14].map((i) => R.hitIndex('harp', 'harp', i, '4', 0)), [0, 1, 2, 3, 4, 5, 6, 7], 'ハープ：小節の中で何番目の音か');
  assert.ok(R.hits('wafu', 0).includes('koto') && R.hits('wafu', 0).includes('lkoto'), '和風：1拍目に琴のシャンと低い琴');
});

test('跳ねるリズム: ローファイだけ裏の8分を遅らせ（タッタ）、拍の頭は動かさない', () => {
  const near = (a, b) => Math.abs(a - b) < 1e-9;
  assert.ok(near(R.swingAt('lofi', 0), 0) && near(R.swingAt('lofi', 4), 0), '拍の頭は動かない');
  assert.ok(near(R.swingAt('lofi', 2), 0.64 - 0.5), '裏の8分は拍の0.64の所（3連符の0.667に近い）');
  assert.ok(R.swingAt('lofi', 1) > 0 && R.swingAt('lofi', 3) > 0 && 0.75 + R.swingAt('lofi', 3) < 1, '16分も順番は変わらず、次の拍より前');
  for (const p of R.PATTERNS) if (p.id !== 'lofi') assert.equal(R.swingAt(p.id, 2), 0, p.id + ' は均等');
  for (const p of R.PATTERNS.filter((x) => x.swing)) for (const m of ['4', '3']) for (let i = 1; i < 16; i += 2) assert.deepEqual([...R.hits(p.id, i)].length, 0, `${p.id}: 16分の裏（${i}）に音を置かない（跳ねると詰まる）`);
});

test('拍子: 4・3拍子（五七五系・2拍子は外した）。小節の拍の数とカウント', () => {
  assert.deepEqual([...R.METERS].map((m) => m.id), ['4', '3']);
  assert.equal(R.barBeats('3', 5), 3); assert.equal(R.barBeats('3', -1), 3);
  assert.equal(R.normSettings({ meter: '2' }).meter, '4', '消した2拍子は4拍子にもどす');
  assert.deepEqual([...R.roles(2)], ['H', 'B'], '2拍子＝ズン・チャ'); assert.deepEqual([...R.roles(3)], ['H', 'B', 'B'], '3拍子＝ズン・チャ・チャ');
  assert.equal(R.lampPlan('3', 0).n, 3);
});

test('拍子ごとの楽譜: 4拍子はパターンの楽譜のまま、3拍子のズンズンチャは ズン・チャ・チャ', () => {
  const seq = R.PATTERNS.find((p) => p.id === 'beat8').seq;
  assert.equal(R.barSeq('beat8', '4', 0), seq);
  const z3 = R.barSeq('zun', '3', 0);
  assert.equal(z3.kick, 'x...........'); assert.equal(z3.snare, '....x...x...');
  assert.ok(R.hits('zun', 0, '3', 0).includes('kick') && R.hits('zun', 4, '3', 0).includes('snare') && R.hits('zun', 8, '3', 0).includes('snare'), '3拍子：1拍目キック、2・3拍目スネア');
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
  assert.equal(R.normSettings({ pattern: 'taiko' }).pattern, 'zun', '消したパターン（和太鼓・手拍子）はズンズンチャにもどす');
  assert.equal(R.normSettings({ pattern: 'metro' }).pattern, 'zun', '消したメトロノームも');
  assert.equal(R.normSettings({ meter: '3' }).meter, '3'); assert.equal(R.normSettings({ meter: '575' }).meter, '4', '消した五七五は4拍子にもどす');
  assert.equal(R.normSettings({ pattern: 'disco' }).pattern, 'zun', '消したディスコはズンズンチャにもどす'); assert.equal(s.countIn, true); assert.equal(s.volR, 'l');
});
