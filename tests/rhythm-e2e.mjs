// リズムで音読（rhythm/index.html、漢字の森とは独立したページ）の通し操作。CHROMIUM=/path/to/chrome node tests/rhythm-e2e.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, devices } from 'playwright-core';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SHOTS = path.join(ROOT, 'tests/shots');
fs.mkdirSync(SHOTS, { recursive: true });
const server = http.createServer((req, res) => {
  const u = req.url.split('?')[0];
  const file = path.resolve(ROOT, '.' + decodeURIComponent(u === '/' ? '/index.html' : u));
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file)) { res.writeHead(404); res.end(); return; }
  res.setHeader('content-type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' }[path.extname(file)] || 'text/plain') + '; charset=utf-8');
  fs.createReadStream(file).pipe(res);
}).listen(0);
const CHINESE = /WenQuanYi|SimSun|SimHei|YaHei|PingFang|Heiti|CJK SC|CJK TC|CJK KR|Sans SC|Sans TC|AR PL|Droid Sans Fallback/i;
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/opt/pw-browsers/chromium', args: ['--autoplay-policy=no-user-gesture-required'] });
let fails = 0;
const check = (ok, msg) => { console.log((ok ? '✓ ' : '✘ ') + msg); if (!ok) fails++; };
try {
  const page = await browser.newPage({ viewport: { width: 1366, height: 768 } });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const base = `http://127.0.0.1:${server.address().port}/`;
  await page.goto(base + 'rhythm/index.html');
  await page.evaluate(() => localStorage.removeItem('rhythm-ondoku.v1'));
  await page.reload();
  await page.waitForSelector('.rh-play');
  check((await page.title()) === 'リズムで音読', 'ページ: タブの名前は リズムで音読'); 
  await page.screenshot({ path: path.join(SHOTS, 'rhythm-open.png') });
  check(await page.evaluate(() => document.querySelector('.rh').scrollHeight <= innerHeight && [...document.querySelectorAll('.rh button')].every((b) => { const r = b.getBoundingClientRect(); return b.offsetParent === null || r.bottom <= innerHeight + 0.5; })), '画面: 1366×768 にスクロールなしで収まる');
  check((await page.textContent('.rh-play')).includes('スタート') && (await page.textContent('.rh-hey')) === 'HEY!', '既定: ▶ スタート・声は HEY!');
  check(await page.getAttribute('[data-seg="pattern"] [data-v="zun"]', 'aria-checked') === 'true', '既定: ズンズンチャ');
  check((await page.textContent('.rh-bpm-n')) === '90', '既定: はやさ 90');

  // フォント: 中国語フォントで描かない
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
  const { root } = await cdp.send('DOM.getDocument', { depth: -1 });
  const { nodeIds } = await cdp.send('DOM.querySelectorAll', { nodeId: root.nodeId, selector: '.rh, .rh *' });
  const fonts = new Set();
  for (const id of nodeIds) { try { (await cdp.send('CSS.getPlatformFontsForNode', { nodeId: id })).fonts.forEach((f) => fonts.add(f.familyName)); } catch (e) {} }
  check(![...fonts].some((f) => CHINESE.test(f)), `フォント: 中国語フォントなし [${[...fonts].join(', ')}]`);

  // はやさ: −／＋は1ずつ（押し続けると連続）、←→も1ずつ、スライダーで大きく。端末に保存される
  await page.click('.rh-plus'); await page.click('.rh-plus');
  check((await page.textContent('.rh-bpm-n')) === '92', 'はやさ: ＋2回で 92（1ずつ）');
  const pb = await page.locator('.rh-plus').boundingBox();
  await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2); await page.mouse.down(); await page.waitForTimeout(1100); await page.mouse.up();
  const held = Number(await page.textContent('.rh-bpm-n'));
  check(held >= 98 && held <= 106, `はやさ: ＋を約1秒押し続けると連続で上がる（92 → ${held}）`);
  await page.waitForTimeout(300);
  check(Number(await page.textContent('.rh-bpm-n')) === held, 'はやさ: 離したら止まる');
  await page.locator('.rh-slider').fill('300');
  check((await page.textContent('.rh-bpm-n')) === '300' && await page.isDisabled('.rh-plus'), 'はやさ: スライダーで上限の 300（＋は押せない）');
  await page.locator('.rh-slider').fill('100');
  await page.keyboard.press('ArrowLeft');
  check((await page.textContent('.rh-bpm-n')) === '99' && await page.inputValue('.rh-slider') === '99', 'はやさ: ← で 99（スライダーも動く）');
  check(await page.evaluate(() => JSON.parse(localStorage.getItem('rhythm-ondoku.v1')).bpm) === 99, 'はやさ: 端末に保存');
  // タップテンポ: 0.5秒おきに5回 → 120
  // 押す間隔はページの中で刻む（Playwright の click は1回ごとに数十ms の待ちが入り、間隔が 0.5秒より伸びるため）
  await page.evaluate(() => new Promise((res) => { const b = document.querySelector('.rh-tap'); let n = 0; (function f() { b.click(); if (++n < 5) setTimeout(f, 500); else res(); })(); }));
  const tapped = Number(await page.textContent('.rh-bpm-n'));
  check(Math.abs(tapped - 120) <= 6, `タップテンポ: 0.5秒おき → ${tapped}（120前後）`);

  // パターン・声の切り替え
  check(await page.locator('[data-seg="pattern"] button').count() === 9 && !(await page.textContent('[data-seg="pattern"]')).match(/メトロノーム|手拍子|和太鼓|ディスコ/), 'パターン: ビート3つ＋優雅・メロディ系4つ＋サイバー・レゲエ');
  const segRows = await page.evaluate(() => new Set([...document.querySelectorAll('[data-seg="pattern"] button')].map((b) => Math.round(b.getBoundingClientRect().top))).size);
  check(segRows <= 2, `パターン: ボタンは${segRows}段に並ぶ`);
  await page.click('[data-seg="pattern"] [data-v="waltz"]');
  check(await page.getAttribute('[data-seg="meter"] [data-v="3"]', 'aria-checked') === 'true', 'パターン: ワルツを選ぶと 3拍子 になる');
  await page.click('[data-seg="pattern"] [data-v="harp"]');
  check(await page.getAttribute('[data-seg="meter"] [data-v="4"]', 'aria-checked') === 'true', 'パターン: ハープを選ぶと 4拍子 にもどる');
  await page.click('[data-seg="pattern"] [data-v="beat8"]');
  check(await page.getAttribute('[data-seg="pattern"] [data-v="beat8"]', 'aria-checked') === 'true' && await page.getAttribute('[data-seg="pattern"] [data-v="zun"]', 'aria-checked') === 'false', 'パターン: 押した1つだけが選ばれる');
  check(await page.locator('[data-seg="meter"] button').count() === 3 && await page.getAttribute('[data-seg="meter"] [data-v="4"]', 'aria-checked') === 'true', '拍子: 4・2・3拍子の3つ（既定は4拍子）');
  await page.click('[data-seg="voice"] [data-v="scr"]');
  check(await page.evaluate(() => { const h = document.querySelector('.rh-hey'); return h.textContent === 'キュルキュル' && h.scrollWidth <= h.clientWidth; }), '声: キュルキュル（DJのスクラッチ）を選べ、1行でボタンに収まる');
  check(await page.locator('[data-seg="voice"] button').count() === 2 && !(await page.textContent('[data-seg="voice"]')).includes('ハイ'), '声: HEY! と キュルキュル の2つ（ハイ! は無い）');
  // 長さはテンポに合わせる: キュルキュルはどのテンポでも1拍、HEY!は元の長さで、1拍を超える速いテンポでは1拍に縮める（声の長さは8分音符を単位に渡す）
  const lens = await page.evaluate(() => {
    const e = Rhythm.Engine(new OfflineAudioContext(1, 44100, 44100)), at = (id, bpm) => +e.voice(id, 0, 60 / bpm / 2).toFixed(3);
    return { scr: [40, 90, 300].map((b) => at('scr', b)), hey: [90, 300].map((b) => at('hey', b)), beat: [40, 90, 300].map((b) => +(60 / b).toFixed(3)) };
  });
  check(lens.scr.every((x, i) => Math.abs(x - lens.beat[i]) < 0.002), `キュルキュル: どのテンポでも1拍（テンポ40・90・300 → ${lens.scr.join('・')}秒）`);
  check(lens.hey[0] === 0.362 && lens.hey[1] <= lens.beat[2] + 0.001, `HEY!: テンポ90は元の長さ（${lens.hey[0]}秒）、テンポ300は1拍以内（${lens.hey[1]}秒 ≦ ${lens.beat[2]}秒）`);

  // 再生: はじめに4拍のカウント（橙＋「カウント」）→ パターン。ランプは拍ごとに進む
  await page.evaluate(() => {
    window.__lamp = [];
    new MutationObserver(() => {
      const i = [...document.querySelectorAll('.rh-lamp')].findIndex((l) => l.classList.contains('lit'));
      const last = window.__lamp[window.__lamp.length - 1];
      if (i >= 0 && (!last || last.i !== i)) window.__lamp.push({ i, t: performance.now(), count: document.querySelectorAll('.rh-lamp.count').length > 0, status: document.querySelector('.rh-status').textContent });
    }).observe(document.querySelector('.rh-lamps'), { subtree: true, attributes: true });
  });
  await page.click('.rh-play');
  check((await page.textContent('.rh-play')).includes('とめる'), '再生: ボタンが ■ とめる に変わる');
  await page.waitForTimeout(3600);
  const lamp = await page.evaluate(() => window.__lamp);
  check(lamp.length >= 6 && lamp.slice(0, 4).every((x, k) => x.i === k && x.count && x.status.startsWith('カウント')), `カウント: はじめの4拍は橙で「カウント」（${lamp.slice(0, 4).map((x) => x.i + (x.count ? 'c' : '')).join(' ')}）`);
  check(lamp[4] && lamp[4].i === 0 && !lamp[4].count && lamp[4].status.includes('8ビート'), 'カウントの後: 1拍目からパターン（♪ 8ビート）');
  const iv = lamp.slice(1).map((x, k) => x.t - lamp[k].t);
  const mean = iv.reduce((a, b) => a + b, 0) / iv.length, worst = Math.max(...iv.map((x) => Math.abs(x - 60000 / tapped)));
  check(Math.abs(mean - 60000 / tapped) < 15 && worst < 60, `ランプ: 1拍ごとに進む（平均 ${mean.toFixed(0)}ms・ずれ最大 ${worst.toFixed(0)}ms、1拍 ${(60000 / tapped).toFixed(0)}ms）`);
  await page.screenshot({ path: path.join(SHOTS, 'rhythm-playing.png') });

  // 掛け声: スペースは どこにフォーカスがあっても掛け声（スタート・とめる は動かない）
  await page.focus('.rh-play');
  await page.evaluate(() => { window.__fire = 0; new MutationObserver(() => { if (document.querySelector('.rh-hey').classList.contains('fire')) window.__fire++; }).observe(document.querySelector('.rh-hey'), { attributes: true }); });
  await page.keyboard.press('Space');
  await page.waitForTimeout(700);
  check((await page.textContent('.rh-play')).includes('とめる'), 'スペース: 再生は止まらない（フォーカスが とめる にあっても）');
  check(await page.evaluate(() => window.__fire) === 1, 'スペース: 掛け声が鳴り、ボタンが光る');
  await page.click('.rh-hey');
  await page.waitForTimeout(700);
  check(await page.evaluate(() => window.__fire) === 2, '掛け声ボタン: 押すと1回だけ鳴る（押した瞬間と離した時で2回鳴らない）');
  await page.keyboard.press('s');
  check((await page.textContent('.rh-play')).includes('スタート'), 'S キー: 止める');

  // くわしく: スイッチは押すとすぐ保存。Esc で閉じる
  await page.click('.rh-more > summary');
  await page.screenshot({ path: path.join(SHOTS, 'rhythm-more.png') });
  await page.click('[data-sw="speedUp"]');
  check(await page.getAttribute('[data-sw="speedUp"]', 'aria-checked') === 'true' && (await page.textContent('[data-sw="speedUp"]')) === 'オン' && await page.evaluate(() => JSON.parse(localStorage.getItem('rhythm-ondoku.v1')).speedUp) === true, 'くわしく: だんだん速く をオン（保存）');
  await page.click('[data-cyc="volR"]');
  check((await page.textContent('[data-cyc="volR"]')) === '音 大' && await page.evaluate(() => JSON.parse(localStorage.getItem('rhythm-ondoku.v1')).volR) === 'l', 'くわしく: リズムの音は押すたびに 中→大（保存）');
  await page.click('[data-cyc="volR"]');
  check((await page.textContent('[data-cyc="volR"]')) === '音 小', 'くわしく: 大の次は 小');
  await page.keyboard.press('Escape');
  check(!(await page.evaluate(() => document.querySelector('.rh-more').open)), 'Esc: くわしく を閉じる');
  // 設定は次に開いた時も残る
  await page.reload(); await page.waitForSelector('.rh-play');
  check(await page.getAttribute('[data-seg="pattern"] [data-v="beat8"]', 'aria-checked') === 'true' && (await page.textContent('.rh-hey')) === 'キュルキュル', '設定: 開き直しても パターン・声が残る');
  // 3拍子: カウント3拍 → ランプ3つで 1・2・3 をくり返す
  await page.click('[data-seg="meter"] [data-v="3"]');
  await page.locator('.rh-slider').fill('200');
  await page.evaluate(() => {
    window.__l3 = [];
    new MutationObserver(() => {
      const ls = [...document.querySelectorAll('.rh-lamp')].filter((l) => !l.hidden), i = ls.findIndex((l) => l.classList.contains('lit'));
      const last = window.__l3[window.__l3.length - 1];
      if (i >= 0 && (!last || last.i !== i)) window.__l3.push({ i, n: ls.length });
    }).observe(document.querySelector('.rh-lamps'), { subtree: true, attributes: true });
  });
  await page.click('.rh-play');
  await page.waitForTimeout(3500);
  await page.click('.rh-play');
  const l3 = await page.evaluate(() => window.__l3);
  check(l3.length >= 9 && l3.every((x) => x.n === 3) && l3.slice(0, 9).map((x) => x.i).join('') === '012012012', `3拍子: ランプ3つで 1・2・3 をくり返す（${l3.map((x) => x.i + 1).join('')}）`);
  await page.click('[data-seg="meter"] [data-v="4"]');

  // 見せる画面（モニターに映す時）: 操作と拍ランプは隠れ、大きな波と下の掛け声だけ。波は拍でふくらみ、すぐ平らにもどる。切り替えは保存
  await page.click('.rh-view');
  const sv = await page.evaluate(() => {
    const r = (s) => document.querySelector(s).getBoundingClientRect(), vis = (s) => document.querySelector(s).offsetParent !== null;
    return { show: document.querySelector('.rh').classList.contains('show'), ctl: vis('.rh-ctl'), lamps: vis('.rh-lamps'), more: vis('.rh-more'), play2: vis('.rh-play2'),
      wave: r('.rh-wave'), hey: r('.rh-hey'), scroll: document.querySelector('.rh').scrollHeight <= innerHeight, label: document.querySelector('.rh-view').textContent };
  });
  check(sv.show && !sv.ctl && !sv.lamps && !sv.more && sv.play2 && sv.label === '操作画面', '見せる画面: 操作・拍ランプ・くわしく を隠し、上は スタート・操作画面・全画面 だけ');
  check(sv.wave.height >= 350 && sv.wave.width >= 1200 && sv.hey.top >= sv.wave.bottom && sv.hey.bottom > 768 - 80 && sv.hey.width >= 1200 && sv.scroll, `見せる画面: 波 ${Math.round(sv.wave.width)}×${Math.round(sv.wave.height)}px・掛け声は下に横いっぱい（${Math.round(sv.hey.width)}×${Math.round(sv.hey.height)}px）・スクロールなし`);
  const barH = () => page.evaluate(() => { const cv = document.querySelector('.rh-wave'), d = cv.getContext('2d').getImageData(cv.width >> 1, 0, 1, cv.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; return n / cv.height; });
  check((await barH()) < 0.05, '見せる画面: 止まっている間は細い線');
  await page.click('.rh-play2');
  check((await page.textContent('.rh-play2')).includes('とめる'), '見せる画面: 上の ▶ スタート で再生');
  await page.waitForTimeout(500);
  const counted = await page.evaluate(() => new Promise((res) => { const t0 = performance.now(); (function f() { const n = document.querySelector('.rh-count > span').textContent; if (n) res(n); else if (performance.now() - t0 > 1500) res(''); else requestAnimationFrame(f); })(); }));
  check(/^[1-4]$/.test(counted), `見せる画面: カウント中は中央に数（${counted}）`);
  await page.waitForTimeout(2500);
  const hs = await page.evaluate(() => new Promise((res) => { const cv = document.querySelector('.rh-wave'), g = cv.getContext('2d'), out = [], t0 = performance.now();
    (function f() { const d = g.getImageData(cv.width >> 1, 0, 1, cv.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i]) n++; out.push(n / cv.height); if (performance.now() - t0 < 1500) requestAnimationFrame(f); else res(out); })(); }));
  const hi = Math.max(...hs), quiet = hs.filter((x) => x < 0.15).length / hs.length;
  check(hi > 0.5 && quiet > 0.4, `見せる画面: 波は拍でふくらみ（最大 ${(hi * 100).toFixed(0)}%）、半分近くの時間は平ら（${(quiet * 100).toFixed(0)}%）`);
  await page.screenshot({ path: path.join(SHOTS, 'rhythm-show.png') });
  await page.click('.rh-play2');
  await page.reload(); await page.waitForSelector('.rh-view');
  check(await page.evaluate(() => document.querySelector('.rh').classList.contains('show')), '見せる画面: 開き直しても残る');
  await page.click('.rh-view');
  check(await page.evaluate(() => !document.querySelector('.rh').classList.contains('show') && document.querySelector('.rh-ctl').offsetParent !== null), '操作画面: もどすと操作が出る');

  // 音: すべての楽器と声が鳴る（無音でない）。音量の差が大きすぎない
  const lv = await page.evaluate(async () => {
    const out = {};
    const names = ['kick', 'snare', 'hat', 'ohat', 'count', 'ep', 'piano', 'bass', 'harp', 'koto', 'lkoto', 'sbass', 'pad', 'skank', 'v:hey', 'v:scr'];
    const ch = { lofi: ['ep', 'bass'], waltz: ['piano'], harp: ['harp'], wafu: ['koto', 'lkoto'], cyber: ['sbass', 'pad'], reggae: ['skank'] };
    for (const n of names) {
      const ctx = new OfflineAudioContext(1, 88200, 44100), e = Rhythm.Engine(ctx), pid = Object.keys(ch).find((k) => ch[k].includes(n));
      if (n.startsWith('v:')) e.voice(n.slice(2), 0.05); else e.play(n, 0.05, undefined, 1, pid ? { ch: Rhythm.chordAt(pid, 0), idx: 0, beat: 0.5 } : null);
      const d = (await ctx.startRendering()).getChannelData(0);
      let peak = 0, sum = 0; for (const x of d) { peak = Math.max(peak, Math.abs(x)); sum += x * x; }
      out[n] = { peak: +peak.toFixed(3), rms: +Math.sqrt(sum / d.length).toFixed(4), nan: d.some((x) => Number.isNaN(x)) };
    }
    return out;
  });
  console.log('  音の大きさ: ' + Object.entries(lv).map(([k, v]) => `${k} ${v.peak}`).join(' / '));
  check(Object.values(lv).every((v) => !v.nan && v.peak > 0.1 && v.peak <= 1.0), '音: 楽器14種・声2種がすべて鳴る（無音・割れ・NaN なし）');
  // ビート: 各パターンを テンポ120・300 で2小節書き出し、鳴る・割れない。弱い音（o）は強い音より小さい
  const pats = await page.evaluate(async () => {
    const out = {};
    for (const p of Rhythm.PATTERNS) for (const bpm of [120, 300]) for (const m of ['4', '2', '3']) {
      const sr = 44100, steps = [0, 1].map((b) => Rhythm.barBeats(m, b) * Rhythm.SUB), dur = (steps[0] + steps[1]) * Rhythm.stepDur(bpm) + 0.5, ctx = new OfflineAudioContext(1, Math.ceil(sr * dur), sr), e = Rhythm.Engine(ctx);
      e.rhythmBus.gain.value = 0.42;
      let k = 0; for (const b of [0, 1]) for (let i = 0; i < steps[b]; i++, k++) { const ch = Rhythm.chordAt(p.id, b); Rhythm.hitsV(p.id, i, m, b).forEach((h) => e.play(h[0], 0.05 + k * Rhythm.stepDur(bpm), undefined, h[1], ch ? { ch, idx: Rhythm.hitIndex(p.id, h[0], i, m, b), beat: 60 / bpm } : null)); }
      const d = (await ctx.startRendering()).getChannelData(0); let peak = 0; for (const x of d) peak = Math.max(peak, Math.abs(x));
      out[p.id + '@' + bpm + '/' + m] = +peak.toFixed(2);
    }
    const one = async (v) => { const ctx = new OfflineAudioContext(1, 22050, 44100), e = Rhythm.Engine(ctx); e.play('hat', 0.02, undefined, v); const d = (await ctx.startRendering()).getChannelData(0); let q = 0; for (const x of d) q += x * x; return q; };
    out.soft = +((await one(0.45)) / (await one(1))).toFixed(2);
    return out;
  });
  check(Object.entries(pats).filter(([k]) => k !== 'soft').every(([, v]) => v > 0.1 && v < 1) && pats.soft < 0.5, `ビート: 9パターン×拍子（4・2・3）がテンポ120・300で鳴り、割れない（最大 ${Math.max(...Object.entries(pats).filter(([k]) => k !== 'soft').map(([, v]) => v))}）・弱い音のエネルギーは ${pats.soft} 倍`);
  // 掛け声を入れてもビートは小さくならない（圧縮器をリズムと声で分けている）。声と同時に鳴ったキックの低音（150Hz未満）を、キックだけの時と比べる
  const duck = await page.evaluate(async () => {
    const sr = 44100;
    async function render(voice) {
      const ctx = new OfflineAudioContext(1, sr, sr), e = Rhythm.Engine(ctx); e.rhythmBus.gain.value = 0.42;
      if (voice) e.voice(voice, 0.4, 0.333);
      [0.5, 0.6, 0.7].forEach((t) => e.play('kick', t));
      return (await ctx.startRendering()).getChannelData(0);
    }
    const low = (d) => { let y = 0, z = 0; const a = 1 - Math.exp(-2 * Math.PI * 150 / sr), o = new Float32Array(d.length); for (let i = 0; i < d.length; i++) { y += a * (d[i] - y); z += a * (y - z); o[i] = z; } return o; };
    const rms = (d) => { let q = 0; for (let i = 0.5 * sr; i < 0.8 * sr; i++) q += d[i] * d[i]; return Math.sqrt(q / (0.3 * sr)); };
    const alone = rms(low(await render(null))), out = {};
    for (const v of ['hey', 'scr']) { const both = await render(v); out[v] = +(rms(low(both)) / alone).toFixed(2); out[v + 'Peak'] = +Math.max(...both.map(Math.abs)).toFixed(2); }
    return out;
  });
  check(['hey', 'scr'].every((v) => duck[v] >= 0.95 && duck[v + 'Peak'] < 1), `掛け声: 同時に鳴ってもビートは小さくならず割れない（キックの低音 HEY! ${duck.hey}・キュルキュル ${duck.scr} 倍、最大 ${Math.max(duck.heyPeak, duck.scrPeak)}）`);

  // 低い画面（GAS の枠の中・全画面でない Chromebook 約 683px）: 切れずにスクロールでき、スタートまで届く
  {
    const c = await browser.newContext({ viewport: { width: 1366, height: 683 } }), m = await c.newPage();
    m.on('pageerror', (e) => errors.push('683: ' + e.message));
    await m.goto(base + 'rhythm/index.html'); await m.waitForSelector('.rh-play');
    await m.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
    const r = await m.evaluate(() => { const b = document.querySelector('.rh-play').getBoundingClientRect(); return { bottom: b.bottom, h: innerHeight, sw: document.documentElement.scrollWidth - innerWidth, sh: document.documentElement.scrollHeight }; });
    check(r.bottom <= r.h + 0.5 && r.sw <= 0, `低い画面（1366×683）: 下までスクロールすると スタート が見える（下端 ${Math.round(r.bottom)}/${r.h}px・横はみ出し ${r.sw}px・全体 ${r.sh}px）`);
    await m.screenshot({ path: path.join(SHOTS, 'rhythm-683.png'), fullPage: true });
    await c.close();
  }

  // スマホ（縦・横・幅320px）: 横にはみ出さない・押す所は56px以上・掛け声のボタンが見える
  for (const [name, dev] of [['iPhone 13', devices['iPhone 13']], ['iPhone 13 横', devices['iPhone 13 landscape']], ['iPhone SE', devices['iPhone SE']]]) {
    const c = await browser.newContext(dev), m = await c.newPage();
    m.on('pageerror', (e) => errors.push(name + ': ' + e.message));
    await m.goto(base + 'rhythm/index.html'); await m.waitForSelector('.rh-play');
    const r = await m.evaluate(() => ({
      over: document.documentElement.scrollWidth - innerWidth,
      min: Math.min(...[...document.querySelectorAll('button, input, summary')].filter((e) => e.offsetParent).map((e) => { const b = e.getBoundingClientRect(); return Math.min(b.width, b.height); })),
      hey: document.querySelector('.rh-hey').getBoundingClientRect().height
    }));
    check(r.over <= 0 && r.min >= 55.5 && r.hey >= 150, `スマホ（${name}）: はみ出し ${r.over}px・最小 ${Math.floor(r.min)}px・掛け声 ${Math.round(r.hey)}px`);
    await m.locator('.rh-hey').tap();
    for (const [v, label] of [['scr', 'キュルキュル']]) {
      await m.locator(`[data-seg="voice"] [data-v="${v}"]`).tap();
      const fit = await m.evaluate((label) => { const h = document.querySelector('.rh-hey'); return h.textContent === label && h.scrollWidth <= h.clientWidth && h.scrollHeight <= h.clientHeight; }, label);
      check(fit, `スマホ（${name}）: ${label} が1行でボタンに収まる`);
    }
    await m.screenshot({ path: path.join(SHOTS, `rhythm-${name.replace(/\s/g, '')}.png`), fullPage: true });
    await m.locator('.rh-view').tap();
    const q = await m.evaluate(() => ({
      over: Math.max(document.documentElement.scrollWidth - innerWidth, document.documentElement.scrollHeight - innerHeight),
      min: Math.min(...[...document.querySelectorAll('button, input, summary')].filter((e) => e.offsetParent).map((e) => { const b = e.getBoundingClientRect(); return Math.min(b.width, b.height); })),
      wave: document.querySelector('.rh-wave').getBoundingClientRect(), hey: document.querySelector('.rh-hey').getBoundingClientRect(),
      wrap: [...document.querySelectorAll('.rh-top > button')].filter((e) => e.offsetParent).some((e) => e.scrollWidth > e.clientWidth || e.getBoundingClientRect().height > 60)
    }));
    check(q.over <= 0 && q.min >= 55.5 && q.wave.height >= 110 && q.hey.top >= q.wave.bottom && q.hey.height >= 90 && !q.wrap, `スマホ（${name}）見せる画面: はみ出し ${q.over}px・最小 ${Math.floor(q.min)}px・波 ${Math.round(q.wave.height)}px・掛け声 ${Math.round(q.hey.height)}px（下）・上のボタンは1行`);
    await m.screenshot({ path: path.join(SHOTS, `rhythm-${name.replace(/\s/g, '')}-show.png`) });
    await c.close();
  }

  check(errors.length === 0, 'エラーなし' + (errors.length ? ': ' + errors.join(' / ') : ''));
} finally {
  await browser.close(); server.close();
}
if (fails) { console.log(`\n✘ ${fails}件 失敗`); process.exit(1); }
console.log('\nすべて合格');
