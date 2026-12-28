// 画面（設計書 §4・§5）。
// 児童: メニュー（学年タブ・木）→ 漢字を ぜんぶ見る（見る／選ぶ）／よむ／かく／カード／えらんだ漢字を見る
// 先生: 見せる学年・進度・つまずき集計、書き順の提示、児童画面のおためし
(function () {
  'use strict';
  var D = KANZI_DATA, ST = KANZI_STROKES;
  var app = document.getElementById('app');
  // 日本語の字形を使わせる（中国語フォント・中国語の字形を出さない）。GAS の埋め込みでも確実にするため JS でも付ける
  document.documentElement.lang = 'ja'; document.body.lang = 'ja';
  var S = { info: null, p: null, grades: [3], kana: [], grade: 3, pointers: {}, orders: {}, sinceFlush: 0, session: null, open: {}, gates: [],
    view: null, arch: null, archV: {}, archY: '' }; // view/arch/archV は先生画面の読み結果の控え（学年タブの切り替えで読み直さない）
  var FLUSH_EVERY = 10;
  var SIZE = { read: 10, write: 5, fk: 10, fy: 10 }; // 1回の問題数（えらんだ漢字は全部。上限 SEL_MAX）
  var SEL_MAX = 30;
  window.KanziState = S; // 検証・デバッグ用（tests/e2e.mjs が現在の字を読む）

  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function $(sel) { return app.querySelector(sel); }
  // 待ちの表示：文の終わりの「…」（先頭の「… 」）を、回る点に置き換えて出す（設計書・- の ui-layout「待ちの表示」）
  function setMsg(el, t) { if (!el) return; t = String(t); var w = /…$/.test(t) || /^… /.test(t); el.textContent = w ? t.replace(/…$/, '').replace(/^… /, '') : t; if (w) el.insertAdjacentHTML('beforeend', '<span class="ldots" aria-hidden="true"></span>'); }
  function on(sel, fn) { var e = $(sel); if (e) e.addEventListener('click', fn); }
  // 先生のおためしでは「1日すすめる」で日付をずらせる（S.dayOffset）。本番の児童は常に0
  function nowMs() { return Date.now() + (S.dayOffset || 0) * 86400000; }
  function today() { return Sched.day(new Date(nowMs())); }
  function shuffle(a) { for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)), x = a[i]; a[i] = a[j]; a[j] = x; } return a; }

  var canSpeak = 'speechSynthesis' in window;
  function speak(t) {
    if (!canSpeak) return;
    try { speechSynthesis.cancel(); var u = new SpeechSynthesisUtterance(t); u.lang = 'ja-JP'; u.rate = 0.9; speechSynthesis.speak(u); } catch (e) {}
  }

  // 学年ごとの出題順（先生が貼り付けた順があればそれ、なければ配当表の順）
  function orderOf(g) { return S.orders[g] || D.grades[g].order; }
  // 漢字一覧の学期の区切り（利用者の指定）: i 字目が学期のはじめなら、小さく「1学期」などを1行に出し、字は次の行から。
  // 区切りは data-src/order-gN.txt の行（いまは3年だけ）。先生が別の出題順を貼った時は 区切りが合わないので出さない
  function termLabel(g, i) {
    var t = D.grades[g] && D.grades[g].terms;
    if (!t || orderOf(g) !== D.grades[g].order) return '';
    for (var k = 0, at = 0; k < t.length; at += t[k++]) if (at === i) return '<span class="term-label" aria-hidden="true">' + (k + 1) + '学期</span>';
    return '';
  }
  function maxGrade() { return Math.max.apply(null, S.grades); }
  // ひらがな・カタカナ（1年。先生が見せると決めた時だけタブに出る）。学年と同じ「タブ」として扱い、キーは h・k。
  // 漢字ではないので、できるのは「見る」と「書く」だけ。字の情報は D.kana にある（D.kanji と同じ形: n 画数・w 例語）
  var KANA_NAME = { h: 'ひらがな', k: 'カタカナ' };
  function isKana(g) { return g === 'h' || g === 'k'; }
  function gName(g) { return isKana(g) ? KANA_NAME[g] : g + '年'; }
  function info(c) { return D.kanji[c] || D.kana[c]; }
  function hira(str) { return String(str).replace(/[ァ-ヶ]/g, function (ch) { return String.fromCharCode(ch.charCodeAt(0) - 0x60); }); }
  // 見せる学年の設定（[1,2,'h','k'] のように かなも入る）を、漢字の学年と かなに分ける
  function applyGrades(list) {
    list = list || [];
    S.kana = ['h', 'k'].filter(function (x) { return list.indexOf(x) >= 0; });
    S.grades = list.map(Number).filter(function (g) { return g >= 1 && g <= 6; }).sort(function (a, b) { return a - b; });
    if (!S.grades.length) S.grades = [3];
    S.grade = maxGrade();
  }
  function tabKey(v) { return isKana(v) ? v : +v; }
  // 習った漢字: 下の学年は全部。いちばん上の学年は先生の進度まで（進度を設定していなければ全部）
  function learnedChars(g) {
    if (isKana(g)) return orderOf(g).split('');
    var o = orderOf(g), ptr = S.pointers[g];
    return (g < maxGrade() || !ptr) ? o.split('') : o.slice(0, ptr).split('');
  }
  // 児童向けの文言: [漢|よみ] と書いた漢字は、その子の学年（見せる学年のいちばん上）までに習う字なら漢字、
  // まだ習わない字なら よみ（ひらがな）で出す。学年別漢字配当表どおりの交ぜ書き（例: 1・2年「かん字」、3年から「漢字」）
  function K(str) {
    var g = maxGrade();
    return String(str).replace(/\[([^|\]]+)\|([^\]]+)\]/g, function (_, k, r) { var i = D.kanji[k]; return i && i.g <= g ? k : r; });
  }
  // 次の漢字テストの範囲（先生が指定した字。学年をまたいでよい）
  function testChars() { return S.test && S.test.chars ? Array.from(S.test.chars).filter(function (c) { return D.kanji[c]; }) : []; }
  function testOkuri() { return S.test && S.test.okuri ? String(S.test.okuri) : ''; } // テストで送りがなを問う字（先生の印）
  // れんしゅうプリントで問う字（利用者の指定）: テストの範囲のうち、いちばん上の学年の字だけ（3年のテストなら3年の字）。
  // 範囲には「作業」「休日」のような2字の語の 下の学年の字も入っているが、それはテストで問う字ではないので出さない
  function printChars() {
    var cs = testChars(), top = Math.max.apply(null, cs.map(function (c) { return D.kanji[c].g; }).concat([0]));
    return cs.filter(function (c) { return D.kanji[c].g === top; });
  }
  // 出題範囲の予測（利用者の指定）: その学年の並び（出題順）で、問う字のうち いちばん早く習う字から いちばん遅く習う字までの間。
  // 問う字をぜんぶ出しても50問に空きがある時は、同じ字をくり返さずに この範囲の別の字を出す
  function printExtra(chars) {
    if (!chars.length) return '';
    var o = orderOf(D.kanji[chars[0]].g), pos = chars.map(function (c) { return o.indexOf(c); }).filter(function (i) { return i >= 0; });
    if (!pos.length) return '';
    return Array.from(o.slice(Math.min.apply(null, pos), Math.max.apply(null, pos) + 1)).filter(function (c) { return chars.indexOf(c) < 0; }).join('');
  }
  function allowedChars() { return S.grades.map(orderOf).join('').split(''); }

  // 例語は答えた回数ごとに入れ替える（音・訓を交互に：D7）
  // 例語がない字（カタカナのヲ）は、その字だけを例語にする
  function wordFor(c, n) { var w = info(c).w; return w.length ? w[(n || 0) % w.length] : [c, hira(c), hira(c), 'kana']; }
  // 例語の学年より上の字にはルビ（w[4] = { 何字目: よみ }。交ぜ書きにしない）
  function rubyOf(w) { return w[4] && !Array.isArray(w[4]) ? w[4] : {}; }
  function withRuby(ch, rt) { return rt ? '<ruby>' + esc(ch) + '<rt>' + esc(rt) + '</rt></ruby>' : esc(ch); }
  function wordHtml(w, c) { var rb = rubyOf(w); return Array.from(w[0]).map(function (ch, i) { return '<span class="' + (ch === c ? 'tg' : 'ot') + '">' + withRuby(ch, rb[i]) + '</span>'; }).join(''); }

  function commit() {
    Platform.save(S.p);
    if (++S.sinceFlush >= FLUSH_EVERY) flush();
  }
  function flush() {
    S.sinceFlush = 0;
    if (!S.p) return Promise.resolve();
    var trial = !!S.trial;
    // 送信中に答えた分は Platform が「いまの S.p」と統合して返す。戻るまでに おためしの開始・終了があれば捨てる
    return Platform.flush(function () { return S.p; }).then(function (m) { if (S.p && !!S.trial === trial && m) S.p = m; });
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden' && S.p) flush(); });

  // 画面を切り替えるたびに、動いている書き順アニメ・キー操作を止める
  var cleanup = [];
  function clearScreen() { cleanup.forEach(function (f) { try { f(); } catch (e) {} }); cleanup = []; }
  function onKey(fn) { document.addEventListener('keydown', fn); cleanup.push(function () { document.removeEventListener('keydown', fn); }); }

  // タイトル「漢字の森」。森は筆順データの線で描き、3つの木（1〜4画・5〜8画・9〜12画）を別の色にする（色は飾り）
  function titleHtml(extra) {
    var st = ST['森'], trees = [[0, 4], [4, 8], [8, 12]];
    var mori = '<svg class="mori" viewBox="8 5.5 94.3 98" role="img" aria-label="森">' + trees.map(function (t, i) {
      return '<g class="tree' + (i + 1) + '">' + st.slice(t[0], t[1]).map(function (d) { return '<path d="' + d + '"/>'; }).join('') + '</g>';
    }).join('') + '</svg>';
    return '<h1 class="title">漢字の' + mori + (extra ? '<span class="title-extra">' + extra + '</span>' : '') + '</h1>';
  }

  // 答えあわせの瞬間に、画面の中央に 大きく 正解は赤い ○、まちがいは青い ✕ を一瞬出す（利用者の指定。押す操作は じゃましない）
  function flashMark(ok) {
    var old = document.querySelector('.flash-mark'); if (old) old.remove();
    var el = document.createElement('div');
    el.className = 'flash-mark ' + (ok ? 'ok' : 'ng'); el.setAttribute('aria-hidden', 'true');
    el.innerHTML = '<svg viewBox="0 0 100 100">' + (ok ? '<circle cx="50" cy="50" r="40"/>' : '<path d="M20 20L80 80M80 20L20 80"/>') + '</svg>';
    document.body.appendChild(el);
    setTimeout(function () { el.remove(); }, 900);
  }
  // ================= 児童画面のボタンのオン・オフ（学級ごと。先生が おためし画面のチップで切り替える）
  // いま使わない活動を、先生の説明なしで児童が見分けられるようにする。キーは Sched.GATE_KEYS
  //   児童: オフのボタンは押せず、うすく見える（disabled。「選んだ漢字がない」時と同じ見た目）
  //   先生のおためし: ボタンの右上にチップを重ねる（ボタンの外にも中の文字にも場所を取らないので、並びは児童画面と同じ）
  var GATE_LABEL = { 'm.browse': 'ぜんぶ見る', 'm.read': '読む', 'm.write': '書く', 'm.fk': 'カード（漢字→読み）', 'm.fy': 'カード（読み→漢字）',
    'm.test': 'テストの範囲を見る', 'm.seen': '選んだ漢字を見る', 'm.other': 'その他', 'o.bunkai': '一文の分解', 'o.setsumei': '説明文の分解', 'o.sakubun': '説明文を書く', 'o.report': 'レポートを書く', 'o.kumi': 'レポートを組み立てる', 's.test': '出す字: テストの範囲', 's.due': '出す字: おすすめ',
    's.sel': '出す字: 選んだ漢字', 's.rnd': '出す字: ランダム', 's.miss': '出す字: まちがいの多い漢字',
    't.p50': 'れんしゅうプリント50問', 't.p10': 'れんしゅうプリント10問', 't.hint': 'れんしゅうプリントのヒント', 't.paper': '紙で練習', 't.juku': '二文字モード' };
  var GATE_POLL_MS = 30000;
  function gateOff(k) { return S.gates.indexOf(k) >= 0; }
  function paintGates() {
    app.querySelectorAll('[data-gate]').forEach(function (b) {
      if (b.dataset.base === undefined) b.dataset.base = b.disabled ? '1' : ''; // 中身がなくて押せないボタン（えらんだ字が0など）
      var off = gateOff(b.dataset.gate), base = b.dataset.base === '1';
      b.classList.toggle('gated', off);
      if (!S.trial) { b.disabled = base || off; return; }
      // おためし: disabled にするとチップも押せなくなるので使わない。うすい見た目は .dim、押した時の動きは gateClick で止める
      b.disabled = false;
      b.classList.toggle('dim', base || off);
      if (base || off) b.setAttribute('aria-disabled', 'true'); else b.removeAttribute('aria-disabled');
      var chip = b.querySelector('.gate-chip');
      if (!chip) { chip = document.createElement('span'); chip.className = 'gate-chip'; chip.setAttribute('role', 'switch'); chip.tabIndex = 0; b.appendChild(chip); }
      chip.setAttribute('aria-checked', String(!off));
      chip.setAttribute('aria-label', GATE_LABEL[b.dataset.gate] + 'を 児童に使わせる');
      chip.textContent = off ? '✕' : '✓';
      chip.title = off ? 'オフ（児童は押せない）。押すと オン' : 'オン（児童が使える）。押すと オフ';
    });
  }
  // おためしのチップ: 押すと切り替える。うすいボタン（オフ・中身なし）の本体を押しても何もしない
  function gateClick(ev) {
    if (!S.trial || !ev.target.closest) return;
    var b = ev.target.closest('[data-gate]');
    if (!b) return;
    if (ev.target.closest('.gate-chip')) { ev.stopPropagation(); ev.preventDefault(); toggleGate(b.dataset.gate); }
    else if (b.classList.contains('dim')) { ev.stopPropagation(); ev.preventDefault(); }
  }
  app.addEventListener('click', gateClick, true); // ボタン自身の動きより先に受ける
  app.addEventListener('keydown', function (ev) {
    if (S.trial && ev.target.classList && ev.target.classList.contains('gate-chip') && (ev.key === 'Enter' || ev.key === ' ')) {
      ev.preventDefault(); ev.stopPropagation(); toggleGate(ev.target.closest('[data-gate]').dataset.gate);
    }
  }, true);
  // 保存は1つずつ順に送る（続けて押した時に古い一覧が後から届いて上書きしないように）。
  // 送っている間に押された分は、終わってから最新の一覧を1回だけ送る。失敗したら最後に保存できた状態に戻す
  var gateSaving = false, gateDirty = false;
  function toggleGate(k) {
    S.gates = Sched.normGates(gateOff(k) ? S.gates.filter(function (x) { return x !== k; }) : S.gates.concat([k]));
    paintGates();
    saveGates();
  }
  function saveGates() {
    if (gateSaving) { gateDirty = true; return; }
    gateSaving = true; gateMsg('保存中…');
    Platform.setGates(S.klass, S.gates).then(function (v) {
      gateSaving = false;
      S.gatesSaved = v;
      if (S.view && S.view.klass === S.klass) S.view.gates = v;
      if (gateDirty) { gateDirty = false; return saveGates(); }
      S.gates = v; paintGates();
      gateMsg('✓ 保存（30秒ほどで 児童に とどく）');
    }, function () {
      gateSaving = false; gateDirty = false;
      S.gates = (S.gatesSaved || []).slice(); paintGates();
      gateMsg('× 保存できませんでした。もう一度 押してください');
    });
  }
  function gateMsg(t) { var m = document.getElementById('tb-msg'); setMsg(m, t); }
  // 児童: メニュー・「どの字で やる？」を出すたびと、開いている間 30秒ごとに読み直す（授業中の切り替えを、開いたままの画面に届ける）
  var gateFetchedAt = 0;
  function watchGates() {
    paintGates();
    if (S.trial || !S.p) return;
    function fetch(force) {
      if (!force && Date.now() - gateFetchedAt < 5000) return; // メニューと選ぶ画面を行き来しても続けて読まない
      gateFetchedAt = Date.now();
      Platform.gates().then(function (v) { if (!S.trial && v.join() !== S.gates.join()) { S.gates = v; paintGates(); } }, function () {}); // 通信できなければ今のまま
    }
    fetch(false);
    var timer = setInterval(function () { if (document.visibilityState === 'visible') fetch(true); }, GATE_POLL_MS);
    function vis() { if (document.visibilityState === 'visible') fetch(false); }
    document.addEventListener('visibilitychange', vis);
    cleanup.push(function () { clearInterval(timer); document.removeEventListener('visibilitychange', vis); });
  }

  // ================= 児童: メニュー
  function tabs(cur, cls) {
    var list = S.kana.concat(S.grades);
    if (list.length < 2) return '';
    return '<nav class="tabs ' + (cls || '') + '" role="tablist">' + list.map(function (g) {
      return '<button role="tab" class="tab' + (isKana(g) ? ' kana' : '') + '" data-g="' + g + '" aria-selected="' + (g === cur) + '">' + gName(g) + '</button>';
    }).join('') + '</nav>';
  }
  function bindTabs(fn) { app.querySelectorAll('.tab').forEach(function (b) { b.addEventListener('click', function () { fn(tabKey(b.dataset.g)); }); }); }

  function menu() {
    clearScreen();
    var p = S.p, g = S.grade;
    // 森の成長は mount にも使うので1回だけ計算する（記録が増えるほど重いので）
    var growth = Sched.forestGrowth(p), act = growth.completed.length * Sched.FOREST_CAP + growth.log.length + growth.fraction;
    var pk = 'kanzi.prevGrowth.' + (S.trial ? 'trial.' : '') + S.info.email, prev = Platform.store.get(pk);
    Platform.store.set(pk, act);
    var nSel = Sched.selected(p, orderOf(g)).length;
    var kana = isKana(g), noun = kana ? KANA_NAME[g] : K('[漢|かん][字|じ]');
    app.innerHTML =
      '<header class="top">' + titleHtml() + tabs(g) + '</header>' +
      '<main class="menu">' +
      '<section class="tree-box"><div id="forest"></div></section>' +
      '<section class="actions">' +
      (kana
        ? '<button class="big" id="go-browse" data-gate="m.browse">' + noun + K('を ぜんぶ[見|み]る<span class="meta">') + orderOf(g).length + K('[字|じ]・[見|み]る／[選|えら]ぶ</span></button>') +
          '<button class="big primary" id="go-write" data-gate="m.write">' + K('[書|か]く<span class="meta">') + (g === 'h' ? K('[聞|き]いて ひらがなを [書|か]く') : K('ひらがな → カタカナを [書|か]く')) + '</span></button>'
        : '<button class="big" id="go-browse" data-gate="m.browse">' + g + K('年の[漢|かん][字|じ]を ぜんぶ[見|み]る<span class="meta">') + orderOf(g).length + K('[字|じ]・[見|み]る／[選|えら]ぶ</span></button>') +
          K('<div class="two"><button class="big primary" id="go-read" data-gate="m.read">[読|よ]む<span class="meta">[漢|かん][字|じ] → [読|よ]みを [書|か]く</span></button>') +
          K('<button class="big primary" id="go-write" data-gate="m.write">[書|か]く<span class="meta">[読|よ]み → [漢|かん][字|じ]を [書|か]く</span></button></div>') +
          K('<div class="two"><button class="big" id="go-fk" data-gate="m.fk">カード<span class="meta">[漢|かん][字|じ] → [読|よ]み</span></button>') +
          K('<button class="big" id="go-fy" data-gate="m.fy">カード<span class="meta">[読|よ]み → [漢|かん][字|じ]</span></button></div>') +
          (testChars().length ? '<button class="big test" id="go-test" data-gate="m.test">' + K('[次|つぎ]の[漢|かん][字|じ]テストの はんいを [見|み]る') + '<span class="meta">' + (S.test.label ? esc(S.test.label) + '・' : '') + testChars().length + K('[字|じ]') + '</span></button>' : '')) +
      '<button class="big" id="go-seen" data-gate="m.seen"' + (nSel ? '' : ' disabled') + '>' + K('[選|えら]んだ') + noun + K('を[見|み]る') + '<span class="meta">' + (nSel ? nSel + K('[字|じ]') : K('まだ [選|えら]んでいないよ')) + '</span></button>' +
      '<button class="big" id="go-other" data-gate="m.other">' + K('その[他|た]') + '<span class="meta">ぶんかい など</span></button>' +
      '</section></main>' + (S.info.demo && !S.trial ? '<p class="demo-note">デモ（この端末にだけ保存）</p>' : '');
    // メニューは画面の高さに収める（スクロールしない）。ほかの画面に移る時に外す
    document.body.classList.add('menu-screen');
    cleanup.push(function () { document.body.classList.remove('menu-screen'); });
    var forestView = Tree.mount($('#forest'), { progress: p, prevActivity: prev, growth: growth });
    S.treeView = forestView;
    cleanup.push(function () { forestView.destroy(); });
    bindTabs(function (ng) { S.grade = ng; menu(); });
    on('#go-browse', function () { browse('look'); });
    on('#go-read', function () { chooser('read'); });
    on('#go-write', function () { chooser('write'); });
    on('#go-fk', function () { chooser('fk'); });
    on('#go-fy', function () { chooser('fy'); });
    on('#go-test', testOverview);
    on('#go-other', otherMenu);
    on('#go-seen', function () { var l = Sched.selected(S.p, orderOf(S.grade)); if (l.length) viewChars(l, 0, menu); });
    watchGates();
  }

  // テスト範囲は全字を先生の指定順で一覧。練習の30問上限・学年タブでは切り詰めない。
  function testOverview(focusChar, scroll) {
    clearScreen();
    var chars = testChars(), miss = {};
    chars.forEach(function (c) { // 自分が まちがいの おおい字（よむ・かくの まちがいが あわせて2回以上）→ あかい わく
      var n = (S.p.read[c] ? S.p.read[c][4] || 0 : 0) + (S.p.write[c] ? S.p.write[c][4] || 0 : 0);
      if (n >= 2) miss[c] = true;
    });
    app.innerHTML = '<header class="bar"><button class="back" id="back">もどる</button>' +
      '<span class="prog">' + K('[次|つぎ]の[漢|かん][字|じ]テストの はんい') + '</span><span></span></header>' +
      '<main class="test-overview"><h2>' + esc(S.test && S.test.label || K('[漢|かん][字|じ]テスト')) +
      ' <span class="test-count">' + chars.length + K('[字|じ]') + '</span></h2>' +
      '<p class="browse-hint">' + (chars.length ? K('[字|じ]を おすと、[読|よ]みと [書|か]き[順|じゅん]が [見|み]られるよ') + (Object.keys(miss).length ? K('。<span class="miss-mark">あかい わく</span>は まちがいが おおい字 だよ') : '') : 'まだ はんいが きまっていないよ') + '</p>' +
      (chars.length ? '<div class="tp-start">' + [50, 10].map(function (n) {
        return '<button class="big' + (n === 50 ? ' primary' : '') + '" id="tp-' + n + '" data-gate="t.p' + n + '">' + K('れんしゅうプリント') + '<span class="meta">' + n + K('[問|もん]・テストと にた[問|もん][題|だい]') + '</span></button>';
      }).join('') + '</div>' +
        // 二文字モード（利用者の指定）: テストと同じ二字熟語を 2字とも書く。ボタンは「むずかしそう」に見せる（濃い地・金の二重わく・★）
        '<div class="tp-start"><button class="big tp-hard" id="tpj-20" data-gate="t.juku"><span class="tp-hard-stars" aria-hidden="true">★★★</span>' + K('[二|に][文|も][字|じ]モード') + '<span class="meta">' + K('20[問|もん]・2[字|じ]とも [書|か]く ちょうせん') + '</span></button></div>' +
        // 紙で練習（利用者の指定）
        '<div class="tp-start">' + [50, 10].map(function (n) {
          return '<button class="big" id="tpp-' + n + '" data-gate="t.paper">' + K('[紙|かみ]で[練|れん][習|しゅう]') + '<span class="meta">' + n + K('[問|もん]・[紙|かみ]に [書|か]いて [答|こた]えあわせ') + '</span></button>';
        }).join('') + '</div>' : '') +
      '<div class="kgrid" id="test-grid">' + chars.map(function (c) {
        return '<button class="kc' + (miss[c] ? ' kmiss' : '') + '" data-c="' + esc(c) + '">' + esc(c) + '</button>';
      }).join('') + '</div></main>';
    on('#back', menu);
    on('#tp-50', function () { tprint(50); });
    on('#tp-10', function () { tprint(10); });
    on('#tpj-20', function () { tprint(20, false, true); });
    on('#tpp-50', function () { tpaper(50); });
    on('#tpp-10', function () { tpaper(10); });
    app.querySelectorAll('#test-grid .kc').forEach(function (b, i) {
      if (b.dataset.c === focusChar) b.focus({ preventScroll: true });
      b.addEventListener('click', function () {
        var y = window.scrollY;
        viewChars(chars, i, function () { testOverview(b.dataset.c, y); });
      });
    });
    window.scrollTo(0, scroll || 0);
    watchGates();
  }

  // ================= 児童: れんしゅうプリント（漢字テストの練習。問題づくりは src/tprint.js、問題文は src/tprint-data.js）
  // 画面は3つ（利用者の指定）: ① プリント全体（50問または10問を縦書きで一覧。押すと その10問へ）
  //   ② 10問（大きな字で横一列。画面より広いので横にスクロールする前提。「プリント全体へ」「前の10問」「次の10問」）
  //   ③ 答える（②で問題を押すと右に開く。漢字1字を手書き、送りがなの問題は ひらがなも）。
  // 書いている間は判定しない。「丸つけ」で まとめて判定し、点数と まちがえた字を出す。書きかけは端末に保存し、画面を閉じても続きから
  var TP_VER = 2; // 保存の形（問題の形を変えたら上げる。古い形の書きかけは捨てて作り直す）
  var TP_COLS = 10; // プリント全体の1行の問題数（右から左へ）。50問は 四角の問題40＝4行・送りがな10＝1行で、行がそろう
  var TP_BLOCK = 10; // ②で一度に見せる問題数
  function tpKey(n, jk) { return 'kanzi.tprint.' + (S.trial ? 'trial.' : '') + S.info.email + '.' + n + (jk ? '.j' : ''); }
  function circled(i) { return String.fromCharCode(i <= 20 ? 0x245F + i : i <= 35 ? 0x3250 + i - 20 : 0x32B0 + i - 35); }
  // 問題文の {字|よみ} をルビに
  function tpRuby(s) { return esc(String(s)).replace(/\{([^|}]+)\|([^}]+)\}/g, '<ruby>$1<rt>$2</rt></ruby>'); }
  // jk: 二文字モード（利用者の指定）。範囲の字をふくむ二字熟語を 2字とも四角で書く。送りがなの問題はなし。丸つけの ○× は1字ずつ見せ、点は2字そろって1問
  function tprint(n, fresh, jk) {
    clearScreen();
    var chars = printChars(), sig = chars.join('') + '/' + testOkuri() + '/' + printExtra(chars);
    var st = fresh ? null : Platform.store.get(tpKey(n, jk));
    if (!st || st.v !== TP_VER || st.sig !== sig || !st.items || !st.items.length) {
      // 先に出す字: 自分が「書く」で まちがえたことのある字
      var first = chars.filter(function (c) { return S.p.write[c] && (S.p.write[c][4] || 0) > 0; });
      st = { v: TP_VER, sig: sig, items: TPrint.make(chars, KANZI_TPRINT, n, Math.random, first, testOkuri(), printExtra(chars), { jukugo: !!jk }), ans: {}, startedAt: nowMs(), result: null, view: 'all', cur: 0 };
    }
    var items = st.items, confirmUnanswered = false;
    var revealUpTo = Infinity; // 丸つけの途中: この番号の問題まで ○× を見せる
    function save() { Platform.store.set(tpKey(n, jk), st); }
    save();
    function ans(i) { return st.ans[i] || (st.ans[i] = { s: [], o: '' }); }
    function BX(i) { return TPrint.boxes(items[i]); } // 四角に書く字（文の順。二字熟語は2つ）
    function strokes(a, b) { return !a ? [] : b ? a.s2 || [] : a.s; } // b 番目の四角に書いた画
    function answered(i) { var a = st.ans[i]; return !!a && (a.s.length > 0 || strokes(a, 1).length > 0); }
    function boxOk(r, b) { return r.ks ? r.ks[b] : r.ok; }
    var units = items.length; // 点数の分母は問題の数（二字熟語は 2字そろって1問。利用者の指定）
    function res(i) { return st.result && i <= revealUpTo ? st.result.items[i] : null; }
    function revealing() { return revealUpTo !== Infinity; }
    // ヒントモード（利用者の指定）: どの問題も 2画目までを先に書いておく（うすい色）。画数が2以下の字は 最後の1画を残す（一はヒントなし）。
    // 丸つけでは 先に書いた画を足して判定する。1回でも使ったプリントは「ヒントあり」として記録し、平均点・「書く」の記録には入れない
    function hintOn() { return !!st.hint && !(gateOff('t.hint') && !S.trial); }
    function hintD(i, b) { var d = ST[BX(i)[b || 0].c] || []; return hintOn() ? d.slice(0, Math.max(0, Math.min(2, d.length - 1))) : []; }
    function hintPaths(i, b) { return hintD(i, b).map(function (d) { return '<path d="' + d + '"/>'; }).join(''); }
    document.body.classList.add('tp-screen');
    cleanup.push(function () { document.body.classList.remove('tp-screen'); });

    // 問題1つ（縦書き）。四角には書いた字を小さく写す
    // 丸つけの印: 赤ペンで 四角の上に書いたように かぶせる（正解は ○、まちがいは ✓。利用者の指定）
    function markSvg(ok, pop) {
      return '<svg class="tp-mark ' + (ok ? 'ok' : 'ng') + (pop ? ' pop' : '') + '" viewBox="0 0 100 100" aria-label="' + (ok ? 'せいかい' : 'まちがい') + '">' +
        (ok ? '<path d="M52 8 C22 6 6 30 9 55 C12 82 40 95 64 89 C88 82 96 56 89 33 C83 15 66 6 46 10"/>' : '<path d="M14 52 L40 82 L92 12"/>') + '</svg>';
    }
    function boxInner(i, b) {
      var a = st.ans[i], r = res(i), sk = strokes(a, b);
      var h = hintPaths(i, b);
      return (sk.length || h ? '<svg viewBox="0 0 109 109" class="tp-mini"><g class="tp-hint">' + h + '</g>' + sk.map(function (s) { return '<polyline points="' + s.join(' ') + '"/>'; }).join('') + '</svg>' : '') + (r ? markSvg(boxOk(r, b)) : '');
    }
    function boxHtml(i, b) {
      var r = res(i);
      return '<span class="tp-box' + (r ? (boxOk(r, b) ? ' ok' : ' ng') : '') + '">' + boxInner(i, b) + '</span>';
    }
    function qHtml(i, cls) {
      var it = items[i], r = res(i), a = st.ans[i];
      var body = it.okuri
        ? tpRuby(it.pre) + '<span class="tp-yomi">' + esc(it.rt + it.okuri) + '</span>' + tpRuby(it.post) +
          '<span class="tp-paren">' + boxHtml(i) + '<span class="tp-okuri">' + esc(a && a.o || '') + '</span></span>'
        : tpRuby(it.pre) + BX(i).map(function (x, b) { return '<ruby class="tp-target">' + boxHtml(i, b) + '<rt>' + esc(x.rt) + '</rt></ruby>'; }).join('') + tpRuby(it.post);
      return '<button class="tp-q ' + (cls || '') + (it.okuri ? ' tp-oq' : '') + (i === st.cur ? ' cur' : '') + (answered(i) ? ' done' : '') + '" data-i="' + i + '">' +
        '<span class="tp-no">' + circled(i + 1) + '</span><span class="tp-text">' + body + '</span></button>';
    }
    function header(nav) {
      var done = items.filter(function (_, i) { return answered(i); }).length;
      return '<header class="bar tp-bar"><button class="back" id="back">もどる</button>' +
        '<span class="prog" id="tp-prog">' + (revealing() ? K('[丸|まる]つけ[中|ちゅう]') + '<span class="ldots" aria-hidden="true"></span>' : st.result ? st.result.score + K('[点|てん]') + '（' + st.result.ok + ' / ' + units + '）' : (jk ? K('[二|に][文|も][字|じ] ') : K('れんしゅうプリント ')) + done + ' / ' + items.length) + '</span>' +
        '<span class="nav">' + (revealing() ? '' : (nav || '') + '<button id="tp-new">' + K('[新|あたら]しい プリント') + '</button>' + (st.result ? '' : (gateOff('t.hint') && !S.trial ? '' : '<button class="tp-hintbtn" id="tp-hint" data-gate="t.hint" aria-pressed="' + hintOn() + '">' + K('ヒント（2[画|かく]めまで）') + (hintOn() ? ' ✓' : '') + '</button>') + '<button class="primary" id="tp-grade">' + K('[丸|まる]つけ') + '</button>')) + '</span></header>';
    }
    function bindHeader() {
      on('#back', function () { save(); testOverview(); });
      on('#tp-new', function () { tprint(n, true, jk); });
      on('#tp-grade', grade);
      on('#tp-hint', function () { st.hint = !st.hint; if (st.hint) st.hintUsed = true; save(); render(); });
      if ($('#tp-hint')) paintGates();
    }
    function render() { clearScreen(); document.body.classList.add('tp-screen'); cleanup.push(function () { document.body.classList.remove('tp-screen'); }); (st.view === 'block' ? blockView : allView)(); }

    // ---- ① プリント全体
    function allView() {
      st.view = 'all'; save();
      var firstOk = -1;
      items.forEach(function (it, i) { if (it.okuri && firstOk < 0) firstOk = i; });
      app.innerHTML = header() + '<main class="tp-all"><p class="hint">' + K('[問|もん][題|だい]を おすと、その10[問|もん]が [大|おお]きく [出|で]るよ') + '</p>' +
        (st.result && !revealing() ? resultHtml() : '') +
        '<div class="tp-sheet"><div class="tp-paper" id="tp-paper" style="grid-template-columns:repeat(' + Math.min(TP_COLS, items.length) + ', 3.6em)">' +
        items.map(function (_, i) { return (i === firstOk && i > 0 ? '<div class="tp-sep" aria-hidden="true"></div>' : '') + qHtml(i); }).join('') + '</div></div></main>';
      bindHeader(); bindResult();
      // はじめは横幅に収まる大きさ
      var paper = $('#tp-paper'), w = $('.tp-sheet').clientWidth - 24;
      paper.style.fontSize = Math.max(12, Math.min(30, Math.floor(w / (Math.min(TP_COLS, items.length) * 3.75)))) + 'px';
      app.querySelectorAll('.tp-q').forEach(function (b) {
        b.addEventListener('click', function () { if (revealing()) return; st.cur = +b.dataset.i; st.block = Math.floor(st.cur / TP_BLOCK); st.open = true; blockView(); });
      });
    }

    // ---- ② 10問（横一列・横スクロール）＋ ③ 答える
    function blockView() {
      clearScreen(); document.body.classList.add('tp-screen'); cleanup.push(function () { document.body.classList.remove('tp-screen'); });
      st.view = 'block';
      var nb = Math.ceil(items.length / TP_BLOCK), b = Math.max(0, Math.min(nb - 1, st.block || 0)), from = b * TP_BLOCK, to = Math.min(items.length, from + TP_BLOCK);
      st.block = b;
      if (st.cur < from || st.cur >= to) st.cur = from;
      save();
      var nav = '<button id="tp-all">' + K('プリント[全|ぜん][体|たい]へ') + '</button>' +
        '<button id="tp-prevb"' + (b > 0 ? '' : ' disabled') + '>← ' + K('[前|まえ]の10[問|もん]') + '</button>' +
        '<button id="tp-nextb"' + (b < nb - 1 ? '' : ' disabled') + '>' + K('[次|つぎ]の10[問|もん]') + ' →</button>';
      var list = [];
      for (var i = from; i < to; i++) list.push(i);
      app.innerHTML = header(nav) + (st.result ? resultHtml() : '') +
        '<main class="tp-block' + (st.open ? ' open' : '') + '"><section class="tp-strip" id="tp-strip"><div class="tp-row">' + list.map(function (i) { return qHtml(i, 'big'); }).join('') + '</div></section>' +
        '<section class="tp-input" id="tp-input"' + (st.open ? '' : ' hidden') + '></section></main>';
      bindHeader(); bindResult();
      on('#tp-all', function () { st.open = false; allView(); });
      on('#tp-prevb', function () { st.block = b - 1; st.cur = (b - 1) * TP_BLOCK; blockView(); });
      on('#tp-nextb', function () { st.block = b + 1; st.cur = (b + 1) * TP_BLOCK; blockView(); });
      app.querySelectorAll('.tp-row .tp-q').forEach(function (q) {
        q.addEventListener('click', function () { st.cur = +q.dataset.i; st.open = true; save(); paintStrip(); paintInput(); });
      });
      fitRow();
      window.addEventListener('resize', fitRow); cleanup.push(function () { window.removeEventListener('resize', fitRow); });
      if (st.open) paintInput();
      paintStrip();
    }
    // 10問は かならず横一段（利用者の指定。折り返し・横スクロールなし）。入らなければ 字を小さくする
    function fitRow() {
      var strip = $('#tp-strip'), row = strip && strip.querySelector('.tp-row');
      if (!row) return;
      strip.style.fontSize = '';
      var f = parseFloat(getComputedStyle(strip).fontSize);
      for (var k = 0; k < 3; k++) {
        var s = Math.min(strip.clientWidth / row.scrollWidth, strip.clientHeight / row.scrollHeight, 1);
        if (s >= 0.995) break;
        f = Math.max(12, Math.floor(f * s * 10) / 10); strip.style.fontSize = f + 'px';
      }
      // 小さくしきっても入らない時だけ スクロールを許す（段は増やさない）。いまの問題が見えるように 自動で動かす
      var over = row.scrollWidth > strip.clientWidth + 1 || row.scrollHeight > strip.clientHeight + 1;
      strip.classList.toggle('scroll', over);
      if (over) { var q = strip.querySelector('.tp-q[data-i="' + st.cur + '"]'); if (q) q.scrollIntoView({ block: 'nearest', inline: 'center' }); else strip.scrollLeft = strip.scrollWidth; }
    }
    // 押した問題を目立たせ、見える位置までスクロールする。書いた字を四角に写す
    function paintStrip() {
      app.querySelectorAll('.tp-row .tp-q').forEach(function (q) {
        var i = +q.dataset.i;
        q.classList.toggle('cur', i === st.cur && st.open);
        q.classList.toggle('done', answered(i));
        var a = st.ans[i];
        q.querySelectorAll('.tp-box').forEach(function (box, b) { box.innerHTML = boxInner(i, b); });
        var ok = q.querySelector('.tp-okuri'); if (ok) ok.textContent = a && a.o || '';
        if (i === st.cur && st.open) q.scrollIntoView({ block: 'nearest', inline: 'nearest' });
      });
      var main = $('.tp-block'); if (main && main.classList.contains('open') !== !!st.open) { main.classList.toggle('open', !!st.open); fitRow(); }
      var done = items.filter(function (_, i) { return answered(i); }).length;
      if (!st.result) $('#tp-prog').textContent = (jk ? K('[二|に][文|も][字|じ] ') : K('れんしゅうプリント ')) + done + ' / ' + items.length;
    }
    function paintInput() {
      var i = st.cur, it = items[i], a = ans(i), r = res(i), box = $('#tp-input');
      box.hidden = false;
      var q = it.okuri
        ? '<p class="tp-iq">' + tpRuby(it.pre) + '<span class="tp-iyomi">' + esc(it.rt + it.okuri) + '</span>' + tpRuby(it.post) + '</p><p class="hint">' + K('―の ところを [漢|かん][字|じ]と おくりがなで [書|か]こう') + '</p>'
        : '<p class="tp-iq">' + tpRuby(it.pre) + BX(i).map(function (x) { return '<ruby><span class="tp-ibox">□</span><rt>' + esc(x.rt) + '</rt></ruby>'; }).join('') + tpRuby(it.post) + '</p>' +
          (it.j ? '<p class="hint">' + K('2[字|じ]とも [書|か]こう（[右|みぎ]の わくが あとの[字|じ]）') + '</p>' : '');
      var bx = BX(i), ansText = bx.map(function (x) { return x.c; }).join('') + it.okuri;
      var pid = function (name, b) { return name + (b ? '-' + b : ''); }; // 1つ目の四角は これまでと同じ id
      var from = st.block * TP_BLOCK, to = Math.min(items.length, from + TP_BLOCK);
      box.innerHTML = '<h2>' + circled(i + 1) + (r ? ' <span class="tp-mark ' + (r.ok ? 'ok' : 'ng') + '">' + (r.ok ? K('○ [正|せい][解|かい]') : '✓ ' + K('[答|こた]えは ') + esc(ansText)) + '</span>' : '') +
        '<button class="tp-close" id="tp-close" aria-label="とじる">×</button></h2>' + q +
        '<div class="tp-pads">' + bx.map(function (_, b) {
          return '<div class="tp-cell"><div class="tp-padbox" id="' + pid('tp-pad', b) + '"></div>' +
            (r ? '' : '<p class="tp-tools"><button id="' + pid('tp-undo', b) + '">' + K('1[画|かく] もどす') + '</button><button id="' + pid('tp-clear', b) + '">' + K('けす') + '</button></p>') + '</div>';
        }).join('') +
        (it.okuri ? '<div class="tp-cell tp-ocell"><input id="tp-okuri" lang="ja" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="おくりがな" placeholder="' + K('おくりがな') + '"' + (r ? ' readonly' : '') + '></div>' : '') + '</div>' +
        (r ? '<div class="tp-correct">' + bx.map(function (x) { return kanjiSvg(x.c, 'tp-ans', false); }).join('') + '<button id="tp-show">' + K('[書|か]き[順|じゅん]を [見|み]る') + '</button></div>' : '') +
        '<p class="tp-move"><button id="tp-prev"' + (i > from ? '' : ' disabled') + '>← ' + K('まえ') + '</button><button id="tp-next"' + (i < to - 1 ? '' : ' disabled') + '>' + K('つぎ') + ' →</button></p>';
      bx.forEach(function (x, b) {
        var pad = null, el = $('#' + pid('tp-pad', b)), hh = r && (r.hs ? r.hs[b] : r.h);
        if (r) el.innerHTML = Ink.strokesSvg(strokes(a, b), 'pad tp-pad tp-done ' + (boxOk(r, b) ? 'ok' : 'ng')).replace('>', '><g class="tp-hint">' + (hh ? (ST[x.c] || []).slice(0, hh).map(function (d) { return '<path d="' + d + '"/>'; }).join('') : '') + '</g>');
        else pad = new Ink.Recorder(el, strokes(a, b), function (s) { var v = s.map(function (y) { return y.slice(); }); if (b) a.s2 = v; else a.s = v; save(); paintStrip(); });
        if (pad && hintD(i, b).length) pad.ink.insertAdjacentHTML('beforebegin', '<g class="tp-hint">' + hintPaths(i, b) + '</g>');
        on('#' + pid('tp-undo', b), function () { pad.undo(); });
        on('#' + pid('tp-clear', b), function () { pad.clear(); });
      });
      on('#tp-close', function () { st.open = false; save(); box.hidden = true; paintStrip(); });
      var oi = $('#tp-okuri');
      if (oi) {
        oi.value = a.o || '';
        var composing = false;
        var tidy = function () { // 読むと同じく、ローマ字は ひらがなに、ほかの字は入らない
          if (composing || r) return;
          var k = Kana.normalize(oi.value, false), v = k.text + k.rest;
          if (v !== oi.value) oi.value = v;
          a.o = Kana.normalize(oi.value, true).text; save(); paintStrip();
        };
        oi.addEventListener('compositionstart', function () { composing = true; });
        oi.addEventListener('compositionend', function () { composing = false; tidy(); });
        oi.addEventListener('input', tidy);
      }
      on('#tp-prev', function () { st.cur--; save(); paintStrip(); paintInput(); });
      on('#tp-next', function () { st.cur++; save(); paintStrip(); paintInput(); });
      on('#tp-show', function () { var svgs = Array.from(box.querySelectorAll('.tp-ans')); cleanup.push(playLoop(svgs)); });
    }

    // ---- 丸つけ: 漢字は Ink.grade（書き順・向きは問わない。紙のテストと同じ基準）、送りがなは文字の一致
    function grade() {
      var blank = items.filter(function (_, i) { return !answered(i); }).length;
      if (blank && !confirmUnanswered) {
        confirmUnanswered = true;
        $('#tp-prog').textContent = K('まだ ') + blank + K('[問|もん] [書|か]いていないよ。もう[一|いち][度|ど] おすと [丸|まる]つけ');
        return;
      }
      var hint = !!st.hintUsed, result = { items: [], ok: 0, hint: hint }, now = nowMs(), seen = {}, wrong = [];
      items.forEach(function (it, i) {
        var a = ans(i), ks = [], hs = [];
        // 1字ずつ判定（二字熟語は2字。利用者の指定で 字ごとに ○×）
        BX(i).forEach(function (x, b) {
          var sk = strokes(a, b), hd = hintD(i, b), kOk = sk.length ? Ink.grade(ST[x.c], (hd.length ? Ink.pathPoints(hd) : []).concat(sk), S.writeLevel === 'easy' ? 'easy' : 'normal').ok : false;
          ks.push(kOk); hs.push(hd.length);
          if (jk && !kOk && wrong.indexOf(x.c) < 0) wrong.push(x.c); // まちがえた字は 1字ずつ
          // 書いた字だけを「書く」の記録に入れる（何も書いていない四角は数えない。同じ字は1回）
          if (!hint && sk.length && !seen[x.c] && D.kanji[x.c]) { seen[x.c] = true; Sched.answerWrite(S.p, x.c, kOk, today(), now); }
        });
        var ok = ks.every(Boolean) && (!it.okuri || a.o === it.okuri);
        var ri = { ok: ok, k: ks[0] };
        if (jk) { ri.ks = ks; if (hs.some(Boolean)) ri.hs = hs; } else if (hs[0]) ri.h = hs[0];
        result.items.push(ri);
        if (ok) result.ok++; // ○×は1字ずつ見せるが、点は 2字そろって正しい時だけ（利用者の指定）
        if (!jk && !ok && wrong.indexOf(it.c) < 0) wrong.push(it.c);
      });
      result.score = Math.round(result.ok * 100 / units);
      result.wrong = wrong;
      st.result = result; save();
      Sched.addTprint(S.p, now, result.score, units, hint); // 先生画面の 直近2週間の平均点（ヒントありは 回数だけ別に）
      Sched.finishSession(S.p, st.startedAt, items.filter(function (_, i) { return answered(i); }).length, 'write'); // 書いた問題の数だけ 森が育つ（書くと同じ）
      commit(); flush();
      reveal();
    }
    // 1問目から順に ○× をつけていき（利用者の指定）、最後に 点数と まちがえた字を大きく出す
    function reveal() {
      revealUpTo = -1; st.view = 'all'; st.open = false;
      render();
      var step = items.length > 10 ? 110 : 280, stop = false, timer = null;
      if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) step = 0;
      cleanup.push(function () { stop = true; clearTimeout(timer); revealUpTo = Infinity; });
      (function next() {
        if (stop) return;
        if (revealUpTo >= items.length - 1) { revealUpTo = Infinity; render(); popup(); return; }
        revealUpTo++;
        var q = app.querySelector('.tp-paper .tp-q[data-i="' + revealUpTo + '"]'), r = res(revealUpTo);
        if (q && r) {
          q.querySelectorAll('.tp-box').forEach(function (box, b) { var ok = boxOk(r, b); box.classList.add(ok ? 'ok' : 'ng'); box.insertAdjacentHTML('beforeend', markSvg(ok, true)); });
          q.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
        timer = setTimeout(next, step);
      })();
    }
    function popup() {
      var r = st.result, el = document.createElement('div');
      el.className = 'tp-pop'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-modal', 'true');
      el.innerHTML = '<div class="tp-pop-box"><p class="tp-pop-score">' + r.score + '<small>' + K('[点|てん]') + '</small></p>' + (r.hint ? '<p class="tp-pop-sub">' + K('ヒントあり') + '</p>' : '') +
        '<p class="tp-pop-sub">' + r.ok + ' / ' + units + K('[問|もん] [正|せい][解|かい]') + '</p>' +
        (r.wrong.length ? '<p class="tp-pop-h">' + K('まちがえた[字|じ]') + '</p><p class="tp-pop-wrong">' + r.wrong.map(esc).join('') + '</p>' +
          '<p><button id="tp-pop-sel">' + K('まちがえた[字|じ]を [選|えら]んだ[漢|かん][字|じ]に [入|い]れる') + '</button> <span id="tp-pop-msg" aria-live="polite"></span></p>' : '<p class="tp-pop-h">' + K('ぜんぶ [正|せい][解|かい]！') + '</p>') +
        '<p><button class="primary" id="tp-pop-close">' + K('とじる') + '</button></p></div>';
      app.appendChild(el);
      cleanup.push(function () { el.remove(); });
      on('#tp-pop-sel', function () { r.wrong.forEach(function (c) { Sched.setSel(S.p, c, true, nowMs()); }); commit(); $('#tp-pop-msg').textContent = '✓'; });
      on('#tp-pop-close', function () { el.remove(); });
      $('#tp-pop-close').focus();
    }
    function resultHtml() {
      var r = st.result;
      return '<div class="tp-result"><span class="tp-score">' + r.score + K('[点|てん]') + (r.hint ? K('（ヒントあり）') : '') + '</span>' +
        (r.wrong.length ? '<span>' + K('まちがえた[字|じ]: ') + '<span class="tp-wrong">' + r.wrong.map(esc).join(' ') + '</span></span>' +
          '<button id="tp-sel">' + K('まちがえた[字|じ]を [選|えら]んだ[漢|かん][字|じ]に [入|い]れる') + '</button><span id="tp-selmsg" aria-live="polite"></span>' : '<span>' + K('ぜんぶ [正|せい][解|かい]！') + '</span>') + '</div>';
    }
    function bindResult() {
      on('#tp-sel', function () { st.result.wrong.forEach(function (c) { Sched.setSel(S.p, c, true, nowMs()); }); commit(); $('#tp-selmsg').textContent = '✓'; });
    }
    render();
  }

  // ================= 児童: 紙で練習（利用者の指定）。れんしゅうプリントと同じ問題を 画面に出し、子どもは紙に書く。
  // 「答えを見る」で 四角に答えの字（と送りがな）を出して 自分で答えあわせする。記録はしない。50問・10問
  function tpaper(n, fresh) {
    clearScreen();
    var chars = printChars(), sig = chars.join('') + '/' + testOkuri() + '/' + printExtra(chars), key = 'kanzi.tpaper.' + (S.trial ? 'trial.' : '') + S.info.email + '.' + n;
    var st = fresh ? null : Platform.store.get(key);
    if (!st || st.v !== TP_VER || st.sig !== sig || !st.items || !st.items.length) st = { v: TP_VER, sig: sig, items: TPrint.make(chars, KANZI_TPRINT, n, Math.random, null, testOkuri(), printExtra(chars)), show: false };
    Platform.store.set(key, st);
    var items = st.items, firstOk = -1;
    items.forEach(function (it, i) { if (it.okuri && firstOk < 0) firstOk = i; });
    document.body.classList.add('tp-screen');
    cleanup.push(function () { document.body.classList.remove('tp-screen'); });
    function q(it, i) {
      var box = '<span class="tp-box">' + (st.show ? '<span class="tp-akanji">' + esc(it.c) + '</span>' : '') + '</span>';
      var body = it.okuri
        ? tpRuby(it.pre) + '<span class="tp-yomi">' + esc(it.rt + it.okuri) + '</span>' + tpRuby(it.post) + '<span class="tp-paren">' + box + '<span class="tp-okuri tp-aokuri">' + (st.show ? esc(it.okuri) : '') + '</span></span>'
        : tpRuby(it.pre) + '<ruby class="tp-target">' + box + '<rt>' + esc(it.rt) + '</rt></ruby>' + tpRuby(it.post);
      return '<div class="tp-q' + (it.okuri ? ' tp-oq' : '') + '"><span class="tp-no">' + circled(i + 1) + '</span><span class="tp-text">' + body + '</span></div>';
    }
    app.innerHTML = '<header class="bar tp-bar"><button class="back" id="back">もどる</button><span class="prog">' + K('[紙|かみ]で[練|れん][習|しゅう] ') + items.length + K('[問|もん]') + '</span>' +
      '<span class="nav"><button id="tpp-new">' + K('[新|あたら]しい プリント') + '</button><button class="primary" id="tpp-show" aria-pressed="' + st.show + '">' + (st.show ? K('[答|こた]えを かくす') : K('[答|こた]えを [見|み]る')) + '</button></span></header>' +
      '<main class="tp-all"><p class="hint">' + K('ノートに [番|ばん][号|ごう]と [答|こた]えを [書|か]いてから、「[答|こた]えを [見|み]る」で たしかめよう') + '</p>' +
      '<div class="tp-sheet"><div class="tp-paper' + (st.show ? ' tp-answers' : '') + '" id="tp-paper" style="grid-template-columns:repeat(' + Math.min(TP_COLS, items.length) + ', 3.6em)">' +
      items.map(function (it, i) { return (i === firstOk && i > 0 ? '<div class="tp-sep" aria-hidden="true"></div>' : '') + q(it, i); }).join('') + '</div></div></main>';
    var paper = $('#tp-paper'), w = $('.tp-sheet').clientWidth - 24;
    paper.style.fontSize = Math.max(12, Math.min(30, Math.floor(w / (Math.min(TP_COLS, items.length) * 3.75)))) + 'px';
    on('#back', function () { testOverview(); });
    on('#tpp-new', function () { tpaper(n, true); });
    on('#tpp-show', function () { st.show = !st.show; Platform.store.set(key, st); tpaper(n); });
  }

  // ================= 児童: 漢字を ぜんぶ見る（見る／えらぶ）
  function browse(mode) {
    clearScreen();
    var g = S.grade, order = orderOf(g).split('');
    app.innerHTML =
      '<header class="bar"><button class="back" id="back">もどる</button><span class="prog">' + (isKana(g) ? KANA_NAME[g] + '（' : g + K('年の[漢|かん][字|じ]（')) + order.length + K('[字|じ]）') + '</span><span></span></header>' +
      '<div class="browse-tools"><div class="seg" role="group" aria-label="おしたときの うごき">' +
      '<button id="m-look" aria-pressed="' + (mode === 'look') + '">👀 ' + K('[見|み]る') + '</button><button id="m-pick" aria-pressed="' + (mode === 'pick') + '">✓ ' + K('[選|えら]ぶ') + '</button></div>' +
      '<span class="sel-count" id="selc"></span>' +
      (mode === 'pick' ? K('<button class="clear" id="clear">[選|えら]んだ[字|じ]を ぜんぶ はずす</button>') : '') + '</div>' +
      '<p class="browse-hint">' + (mode === 'look' ? K('[字|じ]を おすと、[書|か]き[順|じゅん]と [言|こと][葉|ば]が [見|み]られるよ') : K('[字|じ]を おすと、[問|もん][題|だい]に [出|だ]す[字|じ]に [選|えら]べるよ（もう[一|いち][度|ど] おすと はずれる）')) + '</p>' +
      '<div class="kgrid" id="kgrid">' + order.map(function (c) { return '<button class="kc" data-c="' + esc(c) + '">' + esc(c) + '</button>'; }).join('') + '</div>';
    function paint() {
      var n = 0;
      app.querySelectorAll('.kc').forEach(function (b) {
        var s = Sched.isSel(S.p, b.dataset.c); if (s) n++;
        b.classList.toggle('sel', s);
        b.setAttribute('aria-pressed', s);
      });
      $('#selc').textContent = K('[選|えら]んだ[字|じ] ') + n;
    }
    on('#back', menu);
    on('#m-look', function () { browse('look'); });
    on('#m-pick', function () { browse('pick'); });
    on('#clear', function () { order.forEach(function (c) { if (Sched.isSel(S.p, c)) Sched.setSel(S.p, c, false, nowMs()); }); commit(); paint(); });
    app.querySelectorAll('.kc').forEach(function (b, i) {
      b.addEventListener('click', function () {
        if (mode === 'look') return viewChars(order, i, function () { browse('look'); });
        Sched.setSel(S.p, b.dataset.c, !Sched.isSel(S.p, b.dataset.c), nowMs());
        commit();
        paint();
      });
    });
    paint();
  }

  // ================= 字の表示（先生のモニター表示と同じ形: 外枠・十字・うす文字の上を黒で書き順、左右に読み）
  var SHOW_OPTS_KEY = 'kanzi.showOpts';
  // gap: 1画と1画の間に止まる時間（0.1秒単位の整数。既定6＝0.6秒、0〜30）。空書きが追いつくように 先生が決める（利用者の指定）
  var GAP_MAX = 30;
  function showOpts() { var o = Platform.store.get(SHOW_OPTS_KEY) || {}; return { base: o.base !== false, color: !!o.color, gap: typeof o.gap === 'number' ? Math.max(0, Math.min(GAP_MAX, Math.round(o.gap))) : 6 }; }
  function setShowOpt(k, v) { var o = showOpts(); o[k] = v; Platform.store.set(SHOW_OPTS_KEY, o); }
  // 一〜四画目の色分け（先生の提示）。何画目かは書き順の再生（描く順番）でも分かるので、色だけに頼らない。
  // 色は線用の4色（青・橙・茶・緑）。黒（5画目から）・うすい下地・白地と、どの色覚の型でも見分けられることを検査済み（docs/design.md §17）
  var COLOR_STROKES = 4;
  // color: 一〜四画目を色分けする（先生の提示だけ）
  function kanjiSvg(c, cls, base, color) {
    // 十字の点線（字全体のバランスの目安）。線は <line> にして、書き順アニメ（path が対象）に巻き込まない
    return '<svg viewBox="0 0 109 109" class="' + cls + (color ? ' colored' : '') + '"><rect class="frame" x="0.8" y="0.8" width="107.4" height="107.4"/><line class="cross" x1="54.5" y1="1" x2="54.5" y2="108"/><line class="cross" x1="1" y1="54.5" x2="108" y2="54.5"/>' +
      (base ? '<g class="base">' + ST[c].map(function (d) { return '<path d="' + d + '"/>'; }).join('') + '</g>' : '') +
      '<g class="ink">' + ST[c].map(function (d, i) { return '<path' + (color && i < COLOR_STROKES ? ' class="s' + (i + 1) + '"' : '') + ' d="' + d + '"/>'; }).join('') + '</g>' +
      '</svg>';
  }
  // 読みがなの大きさ: 字の高さ H の14%を基本とし、長い読み・複数の読みが左右の幅 side に収まらない時だけ縮める
  function readSize(list, H, side) {
    var len = Math.max.apply(null, list.map(function (r) { return r.replace('.', '').length + (r.indexOf('.') >= 0 ? 0.7 : 0); }).concat([1]));
    return Math.floor(Math.min(H * 0.14, H * 0.88 / (len * 1.15), side * 0.9 / (list.length * 1.25 || 1))) + 'px';
  }
  // 読みを1文字ずつ縦に積む（CSS の縦書きより位置が安定し、区切りの縦棒を字の間に確実に置ける）
  var SMALL_KANA = 'ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮ';
  function stackChars(str, cls) {
    return Array.from(str).map(function (ch) {
      var c = 'ch' + (cls ? ' ' + cls : '') + (SMALL_KANA.indexOf(ch) >= 0 ? ' small' : '') + (ch === 'ー' ? ' long' : '');
      return '<span class="' + c + '">' + esc(ch) + '</span>';
    }).join('');
  }
  function readingHtml(list, kun) {
    return list.map(function (r) {
      var p = kun ? r.split('.') : [r];
      return '<span class="rd">' + stackChars(p[0]) + (p[1] ? '<span class="sep" aria-hidden="true"></span>' + stackChars(p[1], 'okuri') : '') + '</span>';
    }).join('');
  }
  // 書き順をくり返し再生する。終わったら1.5秒止めてから最初から。戻り値で止める
  function playLoop(svgs, gap) {
    var me = { stop: false };
    (function play() {
      if (me.stop) return;
      Promise.all(svgs.map(function (svg) { return Ink.animate(Array.from(svg.querySelectorAll('.ink path')), 0.9, gap); }))
        .then(function () { setTimeout(function () {
          if (me.stop) return;
          svgs.forEach(function (svg) { svg.querySelectorAll('.ink path').forEach(function (p) { p.getAnimations().forEach(function (a) { a.cancel(); }); }); });
          play();
        }, 1500); });
    })();
    return function () { me.stop = true; };
  }
  // 左右に読み、中央に字（H: 字の一辺 px、side: 左右それぞれの幅 px）
  function monitorHtml(c, H, side) {
    var k = info(c);
    return '<div class="kun" aria-label="訓読み" style="font-size:' + readSize(k.kun, H, side) + '">' + readingHtml(k.kun, true) + '</div>' +
      '<div class="mon-kanji" style="width:' + H + 'px;height:' + H + 'px">' + kanjiSvg(c, 'show-svg', true) + '</div>' +
      '<div class="on" aria-label="音読み" style="font-size:' + readSize(k.on, H, side) + '">' + readingHtml(k.on, false) + '</div>';
  }

  // 1字ずつ見る（右に字、左にその字を使ったことば）。←→ で前後、「えらぶ」で問題に出す字にできる
  function viewChars(list, idx, back) {
    clearScreen();
    var c = list[idx], k = info(c);
    var H = Math.floor(Math.min(window.innerHeight * 0.66, window.innerWidth * 0.36)), side = Math.floor(H * 0.3);
    var words = k.w.map(function (w, i) {
      return '<li><span class="vw">' + wordHtml(w, c) + '</span><span class="vk">' + esc(w[1]) + '</span>' +
        (canSpeak ? '<button class="say" data-i="' + i + '" aria-label="きく">🔊</button>' : '') + '</li>';
    }).join('');
    app.innerHTML =
      '<header class="bar"><button class="back" id="back">もどる</button><span class="prog">' + (idx + 1) + ' / ' + list.length + '</span>' +
      '<span class="nav"><button id="prev"' + (idx ? '' : ' disabled') + '>← ' + K('[前|まえ]') + '</button><button id="next"' + (idx < list.length - 1 ? '' : ' disabled') + '>' + K('[次|つぎ]') + ' →</button></span></header>' +
      '<main class="view"><section class="vwords"><h2>' + esc(c) + K(' を [使|つか]う [言|こと][葉|ば]</h2>') + '<ul>' + words + '</ul>' +
      '<p class="vmeta">' + k.n + K('[画|かく]・') + (k.g ? k.g + '年' : KANA_NAME[k.s]) + '</p>' +
      '<button class="pick-one" id="pick" aria-pressed="' + Sched.isSel(S.p, c) + '"></button></section>' +
      '<section class="monitor">' + monitorHtml(c, H, side) + '</section></main>';
    function paintPick() { var s = Sched.isSel(S.p, c); var b = $('#pick'); b.setAttribute('aria-pressed', s); b.textContent = s ? K('✓ [選|えら]んでいる（おすと はずす）') : K('☆ この[字|じ]を [選|えら]ぶ'); }
    paintPick();
    cleanup.push(playLoop(Array.from(app.querySelectorAll('.show-svg'))));
    on('#back', back);
    on('#prev', function () { if (idx > 0) viewChars(list, idx - 1, back); });
    on('#next', function () { if (idx < list.length - 1) viewChars(list, idx + 1, back); });
    on('#pick', function () { Sched.setSel(S.p, c, !Sched.isSel(S.p, c), nowMs()); commit(); paintPick(); });
    app.querySelectorAll('.say').forEach(function (b) { b.addEventListener('click', function () { speak(k.w[+b.dataset.i][1]); }); });
    onKey(function (ev) {
      if (ev.key === 'ArrowLeft' && idx > 0) viewChars(list, idx - 1, back);
      else if (ev.key === 'ArrowRight' && idx < list.length - 1) viewChars(list, idx + 1, back);
    });
  }

  // ================= 児童: 問題の始め方（どの字で やるか）
  var KIND_NAME = { read: '[読|よ]む', write: '[書|か]く', fk: 'カード（[漢|かん][字|じ] → [読|よ]み）', fy: 'カード（[読|よ]み → [漢|かん][字|じ]）' };
  // 学級の集計から まちがいのおおい字（先生のおためし用。Sched.classMissTop＝学級まちがい判定の唯一の実装）
  function classMissList(order) {
    var perChar = (S.view && S.view.stats && S.view.stats.perChar) || {};
    return Sched.classMissTop(perChar, { chars: order, top: 0 }).map(function (x) { return x.c; });
  }
  function sources(kind) {
    var g = S.grade, order = orderOf(g), n = SIZE[kind], tbl = kind === 'write' ? 'write' : 'read';
    var due = Sched.dueList(S.p, today(), order)[tbl];
    var kana = isKana(g), noun = kana ? KANA_NAME[g] : '[漢|かん][字|じ]';
    var test = kana ? [] : testChars(); // テストの範囲は漢字。かなのタブでは出さない
    return (test.length ? [{ id: 'test', label: '[次|つぎ]の[漢|かん][字|じ]テストの はんい', sub: S.test.label ? esc(S.test.label) : '', list: shuffle(test.slice()).slice(0, SEL_MAX) }] : []).concat([
      { id: 'due', label: 'おすすめ', sub: '[忘|わす]れそうな[字|じ]', list: due.slice(0, n) },
      { id: 'sel', label: '[選|えら]んだ' + noun, sub: '[自|じ][分|ぶん]で [選|えら]んだ[字|じ]', list: Sched.selected(S.p, order).slice(0, SEL_MAX) },
      { id: 'rnd', label: kana ? noun + 'から ランダム' : '[習|なら]った[漢|かん][字|じ]から ランダム', sub: '', list: shuffle(learnedChars(g).slice()).slice(0, n) },
      { id: 'miss', label: 'まちがいの [多|おお]い' + noun, sub: S.trial ? '[学|がく][級|きゅう]で おおい' : '', list: (S.trial ? classMissList(order) : Sched.missList(S.p, tbl, order)).slice(0, n) }
    ]);
  }
  function chooser(kind) {
    clearScreen();
    var src = sources(kind);
    // 横長の画面ではスクロールせずに全部の選択肢が見える（メニューと同じ仕組み）
    document.body.classList.add('chooser-screen');
    cleanup.push(function () { document.body.classList.remove('chooser-screen'); });
    app.innerHTML =
      '<header class="bar"><button class="back" id="back">もどる</button><span class="prog">' + K(KIND_NAME[kind]) + '・' + gName(S.grade) + '</span><span></span></header>' +
      K('<main class="chooser"><h2>どの[字|じ]で やる？</h2>') + src.map(function (s) {
        return '<button class="big' + (s.list.length ? '' : ' empty') + '" data-id="' + s.id + '" data-gate="s.' + s.id + '"' + (s.list.length ? '' : ' disabled') + '>' + K(s.label) +
          '<span class="meta">' + (s.list.length ? s.list.length + K('[問|もん]') + (s.sub ? '・' + K(s.sub) : '') : K('[今|いま]は ないよ')) + '</span></button>';
      }).join('') + '</main>';
    on('#back', menu);
    app.querySelectorAll('.chooser .big').forEach(function (b) {
      b.addEventListener('click', function () {
        var s = src.filter(function (x) { return x.id === b.dataset.id; })[0];
        startSession(kind, s.list.slice());
      });
    });
    watchGates();
  }
  function startSession(kind, list) {
    S.session = { kind: kind, items: list, i: 0, results: {}, skipped: {}, startedAt: nowMs() }; // skipped: 「わからない」で答えを見た字（木には数えない）
    nextItem();
  }
  function nextItem() {
    clearScreen();
    var s = S.session;
    if (s.i >= s.items.length) return sessionDone();
    var c = s.items[s.i];
    s.cur = c;
    if (s.kind === 'read') readCard(c); else if (s.kind === 'write') writeCard(c); else if (s.kind === 'bunkai') bunkaiCard(c); else if (s.kind === 'setsumei') setsumeiCard(c); else flashCard(c, s.kind === 'fk' ? 'k' : 'y');
  }
  function bar() {
    var s = S.session;
    return '<header class="bar"><button class="back" id="back">やめる</button>' +
      '<span class="prog">' + Math.min(s.i + 1, s.items.length) + ' / ' + s.items.length + '</span><span></span></header>';
  }
  // 途中でやめた回は木に数えない
  function quit() { flush(); menu(); }

  // よむ: 読みをひらがなで入力して機械が採点する（設計書 D3）。答えは送り仮名をのぞいた部分（悪い → わる）。
  // 1回目で正解した時だけ「できた」。間違えたら1回だけ打ち直せ、2回目も違えば答えを見せる。
  function readCard(c) {
    var e = S.p.read[c], w = wordFor(c, e && e[2]);
    // 答えが一つに決まるように問う（例語は2字以上。data-src の書式を参照）:
    //   漢字だけの語（空港）は語全体の読み。かなを含む語は その字の読みだけ（港に船が入る → みなと）。
    //   その字＋送り仮名だけの語（悪い・始める）は、送り仮名を入力欄の後ろに出す（送り仮名まで書いても正解）
    var kanjiOnly = /^[\u4e00-\u9fff々]+$/.test(w[0]);
    var okuri = kanjiOnly ? '' : (w[0].slice(w[0].indexOf(c) + 1).match(/^[ぁ-ゖ]+/) || [''])[0];
    var inflect = !kanjiOnly && w[0] === c + okuri, part = !kanjiOnly && !inflect;
    var answers = kanjiOnly ? [w[1]] : [w[2], w[2] + okuri];
    var shown = kanjiOnly ? w[1] : w[2];
    if (!inflect) okuri = '';
    app.innerHTML = bar() +
      '<main class="read">' +
      '<div class="card' + (part ? ' part' : '') + '" id="card"><span class="kana" id="kana">' + esc(w[1]) + '</span><span class="word">' + wordHtml(w, c) + '</span></div>' +
      '<form class="answer" id="form" autocomplete="off"><label class="q" for="yomi">' + (part ? K('[線|せん]を[引|ひ]いた[字|じ]の [読|よ]みだけを ひらがなで [書|か]こう') : K('[読|よ]みを ひらがなで [書|か]こう') + (okuri ? K('（[送|おく]りがなは [書|か]かない）') : '')) + '</label>' +
      '<div class="answer-row"><input id="yomi" lang="ja" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="done">' +
      (okuri ? '<span class="okuri-after" aria-label="おくりがな">' + esc(okuri) + '</span>' : '') +
      K('<button class="btn-ok" id="ok" type="submit">[答|こた]える</button></div></form>') +
      '<p class="rmsg" id="rmsg" aria-live="polite"></p>' +
      '<div class="after" id="after"><button class="btn-mada" id="idk" type="button">' + K('わからない（[答|こた]えを [見|み]る）') + '</button></div>' +
      '</main>';
    on('#back', quit);
    var input = $('#yomi'), msg = $('#rmsg'), composing = false, tries = 0, done = false;
    function say(t, cls) { msg.textContent = t; msg.className = 'rmsg' + (cls ? ' ' + cls : ''); if (cls === 'good') flashMark(true); }
    // 入力をひらがなだけに保つ（変換中は触らない）
    function tidy() {
      if (composing) return;
      var r = Kana.normalize(input.value, false), v = r.text + r.rest;
      if (v !== input.value) input.value = v;
      if (r.dropped) say('ひらがなで 入れてね'); else if (msg.textContent === 'ひらがなで 入れてね') say('');
    }
    input.addEventListener('compositionstart', function () { composing = true; });
    input.addEventListener('compositionend', function () { composing = false; tidy(); });
    input.addEventListener('input', tidy);
    input.focus();
    $('#form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      if (done || composing) return;
      var v = Kana.normalize(input.value, true).text;
      input.value = v;
      if (!v) { say('ひらがなで 入れてね'); return; }
      if (answers.indexOf(v) >= 0) return finish(tries === 0, true);
      tries++;
      flashMark(false);
      if (tries < 2) { say(K('× ちがうよ。もう[一|いち][度|ど]'), 'ng'); input.select(); return; }
      finish(false, false);
    });
    on('#idk', function () { if (!done) { S.session.skipped[c] = true; finish(false, false); } });
    function finish(ok, correct) {
      done = true;
      Sched.answerRead(S.p, c, ok, today(), nowMs());
      S.session.results[c] = ok;
      S.session.i++;
      commit();
      input.readOnly = true;
      $('#card').classList.add('flipped');
      speak(w[1]);
      say(correct ? (ok ? K('✓ [正|せい][解|かい]！') : K('✓ [正|せい][解|かい]（2[回|かい]め）')) : K('[答|こた]えは「') + shown + '」' + (okuri ? '（' + okuri + '）' : ''), correct ? 'good' : 'ans');
      $('#after').innerHTML = (canSpeak ? K('<button class="speak" id="speak" type="button">🔊 [聞|き]く</button>') : '') +
        K('<button class="big primary" id="next" type="button">[次|つぎ]へ</button>');
      on('#speak', function () { speak(w[1]); });
      var next = $('#next'), moved = false;
      function go() { if (moved) return; moved = true; nextItem(); }
      next.addEventListener('click', go);
      next.focus();
      setTimeout(function () { if (document.body.contains(next)) go(); }, ok ? 1100 : 2600); // 自動で次へ（まちがいは答えを読む時間を長めに）
    }
  }

  // かく: 読みを見て、見本なしで書く。1画ずつ判定。同じ線を2回続けてまちがえたら正しい書き順を見せて「まちがい」で次へ
  // ひらがな: ことばの その字を□にして、ことばを読み上げる（□の上に読みは出さない。読み＝答えになるため）。
  // カタカナ: □の上に その字の ひらがなを出す（例: □イス の□の上に「あ」）
  function writeCard(c) {
    var e = S.p.write[c], w = wordFor(c, e && e[2]), hiraQ = !!(D.kana[c] && D.kana[c].s === 'h'), listen = hiraQ && canSpeak;
    var rb = rubyOf(w);
    var prompt = Array.from(w[0]).map(function (ch, i) {
      return ch === c ? '<span class="blank"><ruby><span class="box">　</span><rt>' + (listen ? '' : esc(w[2])) + '</rt></ruby></span>' : '<span class="ot">' + withRuby(ch, rb[i]) + '</span>';
    }).join('');
    app.innerHTML = bar() +
      '<main class="write">' +
      '<div class="wl"><p class="prompt">' + prompt + '</p>' +
      (listen ? '<p class="prompt-kana"><button class="speak" id="say" type="button">🔊 ' + K('[聞|き]く') + '</button></p>' : '<p class="prompt-kana">' + esc(w[1]) + '</p>') +
      K('<p class="msg" id="msg" aria-live="polite">□の [字|じ]を [書|か]こう</p>') +
      K('<div class="tools"><button id="redo">[書|か]きなおす</button><button class="btn-mada" id="skip">わからない（[書|か]き[順|じゅん]を [見|み]る）</button></div></div>') +
      '<div class="padbox" id="pad"></div></main>';
    on('#back', quit);
    if (listen) { speak(w[1]); on('#say', function () { speak(w[1]); }); }
    var msg = $('#msg'), finished = false;
    function say(t) { msg.textContent = t; }
    function record(ok, note) {
      if (finished) return; finished = true;
      Sched.answerWrite(S.p, c, ok, today(), nowMs());
      S.session.results[c] = ok;
      S.session.i++;
      commit();
      return note;
    }
    var pad = new Ink.Pad($('#pad'), {
      strokes: ST[c], mode: 'free', level: S.writeLevel === 'easy' ? 'easy' : 'normal', // 判定の強さは先生が学級ごとに選ぶ
      onMiss: function (kind) { say(kind === 'reverse' ? K('[書|か]く [向|む]きが ちがうよ。もう[一|いち][度|ど]') : K('もう[一|いち][度|ど] [書|か]いてみよう')); },
      onStroke: function () { say(''); },
      // ぐちゃぐちゃ書き込みは「わからない」を押したのと同じ: すぐ答えを見せる（森には数えない）
      onStuck: function (res) { if (res && res.scribble) S.session.skipped[c] = true; showAnswer(); },
      onDone: function (res) {
        var ok = !res.assisted;
        record(ok);
        var after = res.orderMiss > 0 ? (say(K('[字|じ]は できたよ。[書|か]き[順|じゅん]を [見|み]てみよう')), pad.demo(0.8)) : Promise.resolve();
        after.then(function () { result(ok, res.orderMiss > 0); });
      }
    });
    // まちがいが続いた時・「わからない」を押した時: 正しい書き順を見せて「まちがい」で次へ
    function showAnswer() {
      if (finished) return;
      record(false);
      pad.stuck = true;
      $('.tools').hidden = true;
      say(K('[正|ただ]しい [書|か]き[順|じゅん]を [見|み]よう'));
      pad.demo(0.8).then(function () { pad.mode = 'show'; pad.tplPaths.forEach(function (p) { p.setAttribute('class', 'g-demo'); }); result(false, false); });
    }
    on('#redo', function () { if (!finished) { pad.reset(); say(K('□の [字|じ]を [書|か]こう')); } });
    on('#skip', function () { if (!finished) { S.session.skipped[c] = true; showAnswer(); } });
    function result(ok, orderMiss) {
      var box = document.createElement('div');
      box.className = 'result';
      if (ok || !S.session.skipped[c]) flashMark(ok); // 「わからない」で答えを見た時は出さない
      box.innerHTML = '<p class="res ' + (ok ? 'good' : 'again') + '">' + (ok ? '✓ できた！' : K('↺ また [今|こん][度|ど] [書|か]こう')) + '</p>' +
        (orderMiss ? K('<p class="res-note">[書|か]き[順|じゅん]を たしかめたよ</p>') : '') +
        K('<button class="big primary" id="next">[次|つぎ]へ</button>');
      $('.wl').appendChild(box);
      $('.tools').hidden = true;
      var moved = false, go = function () { if (!moved) { moved = true; nextItem(); } };
      on('#next', go);
      $('#next').focus();
      setTimeout(function () { if (!moved && document.body.contains(box)) go(); }, ok ? 1300 : 2200); // 自動で次へ
    }
  }

  // カード: 答えの入力なし。画面のどこを押しても 答え → 次 と進む（キーは Space・Enter・→）。記録はしない。
  // よみは上・漢字は下に固定し、答えの欄も はじめから場所をとっておく（visibility で隠すだけ）。答えが出ても字が動かない
  function flashCard(c, dir) {
    var w = wordFor(c, S.session.i), ans = dir === 'k' ? 'fy-row' : 'fk-row';
    app.innerHTML = bar() + '<main class="flash" id="flash"><div class="fcard" id="card">' +
      '<div class="frow fy-row' + (ans === 'fy-row' ? ' ans' : '') + '"><span class="fy">' + esc(w[1]) + '</span></div>' +
      '<div class="frow fk-row' + (ans === 'fk-row' ? ' ans' : '') + '"><span class="word">' + wordHtml(w, c) + '</span></div>' +
      K('<p class="ftap" id="ftap">おすと [答|こた]え</p></div></main>');
    on('#back', quit);
    var shown = false;
    function step() {
      if (!shown) { shown = true; $('#card').classList.add('flipped'); $('#ftap').textContent = K('おすと [次|つぎ]へ'); speak(w[1]); return; }
      S.session.i++; nextItem();
    }
    $('#flash').addEventListener('click', step);
    onKey(function (ev) { if (ev.key === ' ' || ev.key === 'Enter' || ev.key === 'ArrowRight') { ev.preventDefault(); step(); } });
  }

  // ================= ぶんの ぶんかい（その他画面から入る。設計書 §25）====================
  // 文節チップに役割を当て（判定）→ 修飾語の係り先をつなぐ（判定）の2段。操作はおすだけ（ドラッグは使わない: 利用者の指定）
  // 役割は色でなく語バッジで示す（5役割は色分けの上限4色を超えるため）。漢字の学年は3年まで（正本側で機械検査）
  var BK_ROLE = ['主', '述', '修', '接', '独'];
  var BK_KANA = { '主': 'しゅご', '述': 'じゅつご', '修': 'しゅうしょくご', '接': 'せつぞくご', '独': 'どくりつご' };
  var BK_NAME = { '主': '主語', '述': '述語', '修': '修飾語', '接': '接続語', '独': '独立語' };
  function rubyText(s) { return esc(String(s)).replace(/\{([^|}]+)\|([^}]+)\}/g, '<ruby>$1<rt>$2</rt></ruby>'); } // 文節の {字|よみ} をルビに
  function plain(s) { return String(s).replace(/\{([^|}]+)\|([^}]+)\}/g, '$1'); }
  function bunkaiSentence(prob) { return prob.segs.map(function (s) { return s.t; }).join(' '); }
  function roleBadge(r) { return '<ruby>' + BK_NAME[r] + '<rt>' + BK_KANA[r] + '</rt></ruby>'; }

  // ================= 説明文を書く（その他画面から入る。設計書 §28）====================
  // 原稿用紙（20×20）に1マス1字で縦書き。字は見えない入力欄で受け、マス目に描く（変換中の字もマスに出す）。
  // 左に操作、右（7割以上）に原稿用紙。用紙が足りなければ左へ増え、用紙の中だけを左右にスクロールする（利用者の指定）
  // レポートを書く（§30）は横書き: GK.yoko の間は 行＝上から下へ、マス＝左から右へ。用紙は下へ増え、ページごと縦にスクロールする
  var GK = { cell: 32, yoko: false };
  function gkSize(extra) { GK.cell = Math.max(22, Math.min(36, Math.floor((window.innerHeight - (extra || 0) - (window.innerWidth >= 760 ? 70 : 330)) / Genko.ROWS))); }
  function gkPad() { return Math.round(GK.cell * 0.9); }
  function gkPageW() { return Genko.COLS * GK.cell + gkPad() * 2; }
  function gkPageH() { return Genko.ROWS * GK.cell + gkPad() * 2; }
  var GK_GAP = 16;
  // pt(col, row) → マスの左上 { x, y }。span(cls) の向き: 縦書きは行が縦、横書きは行が横
  function gkGeom(nP) {
    if (GK.yoko) {
      var H = nP * gkPageH() + (nP - 1) * GK_GAP;
      return { W: gkPageW(), H: H, pageAt: function (p) { return { left: 0, top: p * (gkPageH() + GK_GAP) }; },
        pt: function (col, row) { var p = Math.floor(col / Genko.COLS), c = col % Genko.COLS; return { x: gkPad() + row * GK.cell, y: p * (gkPageH() + GK_GAP) + gkPad() + c * GK.cell }; } };
    }
    var W = nP * gkPageW() + (nP - 1) * GK_GAP;
    return { W: W, H: gkPageH(), pageAt: function (p) { return { left: W - (p + 1) * gkPageW() - p * GK_GAP, top: 0 }; },
      pt: function (col, row) { var p = Math.floor(col / Genko.COLS), c = col % Genko.COLS; return { x: W - p * (gkPageW() + GK_GAP) - gkPad() - (c + 1) * GK.cell, y: gkPad() + row * GK.cell }; } };
  }
  function gkDrawPage(cv, w, h) {
    var dpr = window.devicePixelRatio || 1; cv.width = w * dpr; cv.height = h * dpr; cv.style.width = w + 'px'; cv.style.height = h + 'px';
    var g = cv.getContext('2d'); g.scale(dpr, dpr);
    var col = getComputedStyle(document.documentElement).getPropertyValue('--gk-grid').trim() || '#D9A88A', P = gkPad(), C = GK.cell, xr = w - P, a = xr - Genko.COLS * C;
    g.strokeStyle = col; g.lineWidth = 2; g.strokeRect(a + 0.5, P + 0.5, Genko.COLS * C, Genko.ROWS * C); g.lineWidth = 1;
    // 行の区切りは濃く、マスの区切りは うすく（縦書きは縦の線、横書きは横の線が行の区切り）
    function vl(k) { var x = Math.round(a + k * C) + 0.5; g.beginPath(); g.moveTo(x, P); g.lineTo(x, P + Genko.ROWS * C); g.stroke(); }
    function hl(k) { var y = P + k * C + 0.5; g.beginPath(); g.moveTo(a, y); g.lineTo(xr, y); g.stroke(); }
    for (var k = 1; k < Genko.COLS; k++) (GK.yoko ? hl : vl)(k);
    g.globalAlpha = 0.55;
    for (var r = 1; r < Genko.ROWS; r++) (GK.yoko ? vl : hl)(r);
    g.globalAlpha = 1;
  }
  function gkLineStarts(s) { var r = [0]; for (var i = 0; i < s.length; i++) if (s[i] === '\n') r.push(i + 1); return r; }
  // src を el（.gk-sheet）に描く。opt: { comp:{at,text}, caret, flags:[{line,tag}], holes, marks:[{line,label,cls,onClick}] }
  function gkRender(el, src, opt) {
    opt = opt || {};
    GK.yoko = !!opt.yoko; el.classList.toggle('yoko', GK.yoko); if (el.parentNode) el.parentNode.classList.toggle('yoko', GK.yoko);
    var disp = src, compAt = -1, compLen = 0;
    if (opt.comp && opt.comp.text) { compAt = opt.comp.at; compLen = opt.comp.text.length; disp = src.slice(0, compAt) + opt.comp.text + src.slice(compAt); }
    var L = Genko.layout(disp), nP = Genko.pages(L.cols), G = gkGeom(nP), C = GK.cell, fs = Math.round(C * 0.7);
    el.style.width = G.W + 'px'; el.style.height = G.H + 'px';
    var keep = el.querySelector('textarea.gk-ime');
    Array.prototype.slice.call(el.children).forEach(function (ch) { if (ch !== keep) ch.remove(); }); // 入力欄は消さない（消すと入力が切れる）
    var frag = document.createDocumentFragment();
    for (var p = 0; p < nP; p++) {
      var d = document.createElement('div'); d.className = 'gk-page';
      var pa = G.pageAt(p); d.style.left = pa.left + 'px'; d.style.top = pa.top + 'px'; d.style.width = gkPageW() + 'px'; d.style.height = gkPageH() + 'px';
      var cv = document.createElement('canvas'); d.appendChild(cv); frag.appendChild(d); gkDrawPage(cv, gkPageW(), gkPageH());
    }
    // span＝行にそって何マス分か（行全体なら Genko.ROWS）
    function box(cls, col, row, span) { var b = document.createElement('div'), q = G.pt(col, row), L2 = (span || 1) * C; b.className = cls; b.style.cssText = 'left:' + q.x + 'px;top:' + q.y + 'px;width:' + (GK.yoko ? L2 : C) + 'px;height:' + (GK.yoko ? C : L2) + 'px'; frag.appendChild(b); return b; }
    if (opt.holes) { var inH = false; L.cells.forEach(function (c) { if (c.c === '【') inH = true; if (inH) box('gk-hole', c.col, c.row); if (c.c === '】') inH = false; }); }
    L.cells.forEach(function (c) {
      var e = document.createElement('div');
      e.className = 'gk-ch' + (c.small ? ' small' : '') + (c.hang ? ' hang' : '') + (c.i >= compAt && c.i < compAt + compLen ? ' comp' : '');
      var q = G.pt(c.col, c.row); e.style.cssText = 'left:' + q.x + 'px;top:' + q.y + 'px;width:' + C + 'px;height:' + C + 'px;font-size:' + fs + 'px';
      e.textContent = c.c; frag.appendChild(e);
    });
    var starts = gkLineStarts(disp);
    if (opt.selLine != null && starts[opt.selLine] != null) { // 入れかえる段落: その段落のマスを全部囲む（空の段落は その行を1本）
      var s0 = starts[opt.selLine], s1 = opt.selLine + 1 < starts.length ? starts[opt.selLine + 1] - 1 : disp.length, any = false;
      L.cells.forEach(function (c) { if (c.i >= s0 && c.i < s1) { box('gk-sel', c.col, c.row); any = true; } });
      if (!any && L.pos[s0]) box('gk-sel', L.pos[s0].col, 0, Genko.ROWS);
    }
    // 修正案: もとの字を赤い わくで囲み、なおした字を その行の左に小さく赤で（空なら「けす」）
    if (opt.fixes) opt.fixes.forEach(function (f) {
      var first = null;
      L.cells.forEach(function (c) { if (c.i >= f.at && c.i < f.at + f.len) { box('gk-fix', c.col, c.row); if (!first) first = c; } });
      if (!first) return;
      var n = document.createElement('div'); n.className = 'gk-fixto'; n.textContent = f.to || 'けす';
      var fq = G.pt(first.col, first.row), fz = Math.round(C * 0.42);
      n.style.cssText = (GK.yoko ? 'left:' + fq.x + 'px;top:' + (fq.y - fz) + 'px;writing-mode:horizontal-tb' : 'left:' + (fq.x - fz) + 'px;top:' + fq.y + 'px') + ';font-size:' + fz + 'px'; frag.appendChild(n);
    });
    if (opt.pick) L.cells.forEach(function (c) { if (c.i >= opt.pick.a && c.i <= opt.pick.b) box('gk-pick', c.col, c.row); });
    if (opt.flags) opt.flags.forEach(function (f, fi) {
      if (f.line < 0) return;
      var at = L.pos[starts[f.line]]; if (!at) return;
      var ats = f.tag === '中みを 書く'; // 見出しの指摘は 見出しの行全体
      box('gk-flag', at.col, 0, f.line <= 1 || ats ? Genko.ROWS : 1);
      if (fi === 0) { var t = document.createElement('div'), tq = G.pt(at.col, GK.yoko ? 0 : Genko.ROWS); t.className = 'gk-flagtag'; t.textContent = '▲ ' + f.tag;
        if (GK.yoko) { var te = G.pt(at.col, Genko.ROWS); t.style.left = (te.x - 4) + 'px'; t.style.top = (te.y + 4) + 'px'; t.style.transform = 'translateX(-100%)'; } // 横書き: 行の右はし（ふつう空いている） else { t.style.left = (tq.x + C / 2) + 'px'; t.style.top = (tq.y + 2) + 'px'; }
        frag.appendChild(t); }
    });
    if (opt.marks) opt.marks.forEach(function (m) {
      var at = L.pos[starts[m.line]]; if (!at) return;
      var b = document.createElement('button'); b.type = 'button'; b.className = 'gk-mark ' + (m.cls || ''); b.textContent = m.label; if (m.title) b.title = m.title;
      var mq = G.pt(at.col, 0);
      if (GK.yoko) { b.style.left = '2px'; b.style.top = mq.y + 'px'; b.style.width = (gkPad() - 4) + 'px'; b.style.height = C + 'px'; b.style.transform = 'none'; b.style.padding = '0'; }
      else { b.style.left = (mq.x + C / 2) + 'px'; b.style.top = '2px'; b.style.width = C + 'px'; }
      b.addEventListener('click', function (ev) { ev.stopPropagation(); m.onClick(); }); frag.appendChild(b);
    });
    if (opt.caret != null) {
      var cp = L.pos[opt.caret + compLen];
      if (cp) {
        var cq = G.pt(cp.col, cp.row), ce = document.createElement('div'); ce.className = 'gk-caret';
        if (GK.yoko) { var x = cq.x + (cp.after ? C : 0); ce.style.cssText = 'left:' + (x - 1) + 'px;top:' + (cq.y + 3) + 'px;width:3px;height:' + (C - 6) + 'px'; if (keep) { keep.style.left = x + 'px'; keep.style.top = cq.y + 'px'; } }
        else { var y = cq.y + (cp.after ? C : 0); ce.style.cssText = 'left:' + (cq.x + 3) + 'px;top:' + (y - 1) + 'px;width:' + (C - 6) + 'px;height:3px'; if (keep) { keep.style.left = cq.x + 'px'; keep.style.top = y + 'px'; } }
        frag.appendChild(ce);
      }
    }
    el.insertBefore(frag, keep || null);
    return { L: L, G: G };
  }
  // 押した所に一番近い文字の位置（カーソルを置く場所）
  function gkHit(el, src, ev) {
    var r = el.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top, L = Genko.layout(src), G = gkGeom(Genko.pages(L.cols)), best = src.length, bd = 1e9;
    L.pos.forEach(function (p, i) { if (!p) return; var q = G.pt(p.col, p.row), d = GK.yoko ? Math.abs(q.y + GK.cell / 2 - y) * 3 + Math.abs(q.x + (p.after ? GK.cell : 0) - x) : Math.abs(q.x + GK.cell / 2 - x) * 3 + Math.abs(q.y + (p.after ? GK.cell : 0) - y); if (d < bd) { bd = d; best = i; } });
    return best;
  }
  // 押した所の字の番号（マスの中なら その字、外なら一番近い字。字がなければ -1）
  function gkCellAt(el, src, ev) {
    var r = el.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top, L = Genko.layout(src), G = gkGeom(Genko.pages(L.cols)), best = -1, bd = 1e9;
    L.cells.forEach(function (c) { var q = G.pt(c.col, c.row), cx = q.x + GK.cell / 2, cy = q.y + GK.cell / 2, d = GK.yoko ? Math.abs(cy - y) * 3 + Math.abs(cx - x) : Math.abs(cx - x) * 3 + Math.abs(cy - y); if (d < bd) { bd = d; best = c.i; } });
    return bd < GK.cell * 4 ? best : -1;
  }
  // 作品の修正案を、いまの本文で あてはまる所に（あてはまらないものは出さない）
  function gkFixView(w) { return (w.fixes || []).map(function (f) { var p = Genko.fixLocate(w.text, f); return p ? { at: p.at, len: p.len, to: f.to, id: f.id } : null; }).filter(Boolean); }
  function gkNearest(L, col, row, dflt) { var best = dflt, bd = 1e9; L.pos.forEach(function (p, i) { if (!p) return; var d = Math.abs(p.col - col) * 100 + Math.abs(p.row + (p.after ? 1 : 0) - row); if (d < bd) { bd = d; best = i; } }); return best; }
  var GK_RULES = '<details class="gk-rules"><summary>' + '原稿用紙の きまり' + '</summary><ul>' +
    '<li>1行は20マス。右の行から書いて、左へすすむ。</li><li>1行目に題名（上を3マスあける）。2行目に名前（下につめて、いちばん下は1マスあける。名字と名前のあいだも1マス）。本文は3行目から。</li>' +
    '<li>段落のはじめは1マスあける。1マスに1字。小さい「ゃ・ゅ・ょ・っ」も1マス。</li><li>「、」「。」は行のいちばん上に書かない。前の行の最後のマスに、字といっしょに入れる。</li></ul></details>';
  var GK_RULES_YOKO = '<details class="gk-rules"><summary>' + '横書きの きまり' + '</summary><ul>' +
    '<li>1行は20マス。左から右へ書いて、下の行へすすむ。</li><li>1行目に題名（左を3マスあける）。2行目に名前（右につめて、いちばん右は1マスあける）。</li>' +
    '<li>「１．調べたきっかけや理由」などの見出しは そのまま。見出しの下の段落は、はじめを1マスあける。</li><li>「、」「。」は行のいちばん左に書かない。前の行の最後のマスに、字といっしょに入れる。</li>' +
    '<li>人から聞いたことは「 」に入れたり、「〜そうです」と書いたりする。〈使った本〉に、書いた人・本の名前・出した会社・年・ページを書く。</li></ul></details>';
  // 説明文（縦書き）と レポート（横書き・§30）で ちがう所
  function gkKind(R) {
    // レポートは お手本を まるごと見せない。見出しごとのヒント（段階的に開く）が お手本の かわり（§30）
    return R ? { title: K('レポートを [書|か]く'), rules: GK_RULES_YOKO, sample: '', sampleName: '', tname: 'レポートを書く' }
      : { title: K('[説|せつ][明|めい][文|ぶん]を [書|か]く'), rules: GK_RULES, sample: Genko.SAMPLE, sampleName: 'すがたをかえる葉っぱ', tname: '説明文を書く' };
  }
  function dateShort(t) { if (!t) return ''; var d = new Date(t); return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + d.getHours() + ':' + ('0' + d.getMinutes()).slice(-2); }
  function unread(w) { return Object.keys(w.comments || {}).filter(function (k) { return !w.comments[k].read; }).length; }

  // 児童: 作品の一覧（いくつでも書ける。友だちに見せるのは1つだけ: 利用者の指定）
  function sakubunHome(R) {
    R = R === true; var KD = gkKind(R), home = function () { sakubunHome(R); };
    clearScreen();
    app.innerHTML = '<header class="bar"><button class="back" id="back">もどる</button><span class="prog">' + KD.title + '</span><span></span></header><main class="gk-home"><p>よみこみ中<span class="ldots" aria-hidden="true"></span></p></main>';
    on('#back', otherMenu);
    var alive = true; cleanup.push(function () { alive = false; });
    Platform.sakuMine(S.info.email).then(function (r) {
      if (!alive) return;
      S.saku = r; var works = r.works.filter(function (w) { return Genko.isReport(w) === R; }); KD = gkKind(R);
      $('.gk-home').innerHTML =
        (R ? '<div class="gk-new"><button class="big primary" id="gk-rep">' + K('[酒|さけ]づくりの レポートを [書|か]く') + '<span class="meta">' + K('こまったら、[見|み][出|だ]しごとの ヒントを [見|み]られるよ') + '</span></button></div>'
          : '<div class="gk-new"><button class="big primary" id="gk-tpl">' + K('テンプレートで [書|か]く') + '<span class="meta">' + K('[題|だい][名|めい]・はじめ・おわりが [入|はい]っている') + '</span></button>' +
        '<button class="big" id="gk-free">' + K('[白|はく][紙|し]に [書|か]く') + '<span class="meta">' + K('[自|じ][分|ぶん]で ぜんぶ [書|か]く') + '</span></button></div>') +
        '<div class="gk-new">' + (R ? '' : '<button class="big" id="gk-sample">' + K('お[手|て][本|ほん]を [見|み]る') + '<span class="meta">' + KD.sampleName + '</span></button>') +
        (r.share ? '<button class="big" id="gk-friends">' + K('[友|とも]だちの[文|ぶん]を [読|よ]む') + '<span class="meta">' + K('[先|せん][生|せい]が ひらいているよ') + '</span></button>' : '') + '</div>' +
        (r.offline ? '<p class="hint">' + K('つうしんが できないので、この たんまつに [書|か]いたものだけ [出|だ]しているよ') + '</p>' : '') +
        (works.length ? '<h2>' + K(R ? '[書|か]いたレポート' : '[書|か]いた[文|ぶん]') + '</h2><div class="gk-works">' + works.map(function (w) {
          var u = unread(w);
          return '<button class="gk-work" data-id="' + esc(w.id) + '"><b>' + esc(Genko.title(w.text)) + '</b><span class="meta">' + Genko.count(w.text) + K('[字|じ]・') + esc(dateShort(w.updated)) + '</span>' +
            (w.show ? '<span class="gk-badge">' + K('👀 [友|とも]だちに [見|み]せる') + '</span>' : '') + (u ? '<span class="gk-badge c">💬 ' + K('[先|せん][生|せい]から ') + u + '</span>' : '') + (w.fixes.length ? '<span class="gk-badge c">✏️ ' + K('[先|せん][生|せい]の なおし ') + w.fixes.length + '</span>' : '') + '</button>';
        }).join('') + '</div>' : '');
      on('#gk-tpl', function () { sakubunEdit(Genko.normWork({ id: Genko.newId(), text: Genko.template(myName()), mode: 'tpl', updated: Date.now() }), true); });
      on('#gk-free', function () { sakubunEdit(Genko.normWork({ id: Genko.newId(), text: Genko.blank(myName()), mode: 'free', updated: Date.now() }), true); });
      on('#gk-rep', function () { sakubunEdit(Genko.normWork({ id: Genko.newId(), text: Genko.reportTemplate(myName()), mode: 'report', updated: Date.now() }), true); });
      on('#gk-sample', function () { sakubunView([{ id: 'sample', text: KD.sample }], K('お[手|て][本|ほん]'), home, R); });
      on('#gk-friends', function () { Platform.sakuFriends().then(function (f) { if (!f.share) return home(); sakubunView(f.works.filter(function (w) { return Genko.isReport(w) === R; }), K('[友|とも]だちの[文|ぶん]'), home, R); }); });
      app.querySelectorAll('.gk-work').forEach(function (b) { b.addEventListener('click', function () { sakubunEdit(S.saku.works.filter(function (w) { return w.id === b.dataset.id; })[0]); }); });
    });
  }
  function myName() { return (S.info && S.info.name) || ''; }

  // 児童: 書く画面
  function sakubunEdit(work, fresh) {
    clearScreen();
    document.body.classList.add('gk-screen'); cleanup.push(function () { document.body.classList.remove('gk-screen'); });
    var w = Genko.normWork(work), R = Genko.isReport(w), KD = gkKind(R), home = function () { sakubunHome(R); }, flags = null, comp = null, focused = false, timer = null, dirty = !!fresh, sample = false;
    var order = false, selLine = null; w.remap = {}; w.fixDone = []; // fixDone＝児童が「なおす」「そのまま」で済ませた修正案（次の保存で先生の列から外す） // 段落の入れかえ: order＝入れかえ中、selLine＝えらんだ段落（改行で数えた番号）、w.remap＝まだ送っていないコメントの付け先の移し方
    app.innerHTML = '<div class="gk-app"><aside class="gk-side">' +
      '<button class="back" id="back">もどる</button>' +
      '<button class="gk-btn" id="gk-sample" aria-pressed="false"' + (R ? ' hidden' : '') + '>' + K('📄 お[手|て][本|ほん]を [見|み]る') + '</button>' +
      '<button class="gk-btn primary" id="gk-check">' + K('[見|み]なおす') + '</button>' +
      '<button class="gk-btn" id="gk-order" aria-pressed="false">' + K('↔ [段|だん][落|らく]の じゅんばんを かえる') + '</button>' +
      '<div class="gk-orderbox" id="gk-orderbox" hidden><p class="gk-hint" id="gk-orderhint">' + K('うごかしたい [段|だん][落|らく]を おしてね') + '</p>' +
        '<div class="gk-two"><button class="gk-btn" id="gk-prev" disabled>' + K('→ [前|まえ]へ') + '</button><button class="gk-btn" id="gk-next" disabled>' + K('← [後|うし]ろへ') + '</button></div>' +
        '<button class="gk-btn" id="gk-orderdone">' + K('できた') + '</button></div>' +
      '<div class="gk-result" id="gk-result" aria-live="polite"></div>' +
      '<label class="gk-show"><input type="checkbox" id="gk-show"' + (w.show ? ' checked' : '') + '> ' + K('この[文|ぶん]を [友|とも]だちに [見|み]せる') + '</label>' +
      (R ? '<div id="gk-ex" class="gk-ex"></div>' : '') +
      '<div id="gk-fixes"></div><div id="gk-comments"></div>' +
      '<span class="gk-saved" id="gk-saved" aria-live="polite">' + (fresh ? '' : '✓ ほぞんしました') + '</span>' + KD.rules +
      '<details class="gk-del"><summary>' + K('この[文|ぶん]を [消|け]す') + '</summary><button class="gk-btn danger" id="gk-del">' + K('[消|け]す（もとに もどせません）') + '</button></details>' +
      '</aside><main class="gk-main"><div class="gk-scroll" id="gk-sc"><div class="gk-sheet" id="gk-sheet"></div></div></main></div>';
    var sheet = $('#gk-sheet'), ta = document.createElement('textarea');
    ta.className = 'gk-ime'; ta.setAttribute('aria-label', '原稿用紙に 書く'); ta.spellcheck = false; ta.setAttribute('autocapitalize', 'off'); ta.value = w.text;
    sheet.appendChild(ta);
    gkSize();
    function draw() {
      if (sample) { gkRender(sheet, KD.sample, { yoko: R }); return; }
      gkRender(sheet, ta.value, { yoko: R, caret: focused && !order ? ta.selectionStart : null, comp: comp, flags: flags, holes: w.mode !== 'free', marks: commentMarks(), selLine: order ? selLine : null, fixes: gkFixView({ text: ta.value, fixes: w.fixes }) });
    }
    function commentMarks() {
      return Object.keys(w.comments).map(function (k) { return { line: +k, label: '💬', cls: w.comments[k].read ? 'read' : '', title: w.comments[k].t, onClick: function () { var e = document.getElementById('gk-c-' + k); if (e) e.focus(); } }; });
    }
    function paintComments() {
      var ks = Object.keys(w.comments).sort(function (a, b) { return a - b; });
      $('#gk-comments').innerHTML = ks.length ? '<h3>' + K('[先|せん][生|せい]から') + '</h3><ul class="gk-clist">' + ks.map(function (k) {
        var c = w.comments[k];
        return '<li tabindex="-1" id="gk-c-' + k + '"' + (c.read ? ' class="read"' : '') + '><span class="meta">' + (Number(k) + 1) + K('[行|ぎょう][目|め]の [段|だん][落|らく]') + '</span>' + esc(c.t) +
          (c.read ? '' : ' <button class="gk-read" data-k="' + k + '">' + K('よんだ') + '</button>') + '</li>';
      }).join('') + '</ul>' : '';
      app.querySelectorAll('.gk-read[data-k]').forEach(function (b) { b.addEventListener('click', function () {
        var k = b.dataset.k; w.comments[k].read = true; Platform.sakuRead(w.id, Number(k)); paintComments(); draw(); }); });
    }
    function paintFixes() {
      $('#gk-fixes').innerHTML = w.fixes.length ? '<h3>' + K('[先|せん][生|せい]の なおし') + '</h3><ul class="gk-clist gk-flist">' + w.fixes.map(function (f) {
        var ok = Genko.fixLocate(ta.value, f);
        return '<li><span class="meta">' + (ok ? Genko.paraNo(ta.value, f.line) + K('[番|ばん][目|め]の [段|だん][落|らく]') : K('[文|ぶん]が かわったので あてはまらないよ')) + '</span>「' + esc(f.from) + '」→「' + (f.to ? esc(f.to) + '」' : '」（けす）') +
          '<span class="gk-two">' + (ok ? '<button class="gk-read" data-fix="' + esc(f.id) + '">' + K('なおす') + '</button>' : '') + '<button class="gk-read" data-keep="' + esc(f.id) + '">' + K('そのまま') + '</button></span></li>';
      }).join('') + '</ul>' : '';
      app.querySelectorAll('[data-fix],[data-keep]').forEach(function (b) { b.addEventListener('click', function () {
        var id = b.dataset.fix || b.dataset.keep, f = w.fixes.filter(function (x) { return x.id === id; })[0]; if (!f) return;
        if (b.dataset.fix) { var t = Genko.applyFix(ta.value, f); if (t != null && (!R || Genko.headSig(t) === sig)) ta.value = t; }
        w.fixes = w.fixes.filter(function (x) { return x.id !== id; }); w.fixDone.push(id);
        changed(); paintFixes(); draw();
      }); });
    }
    // レポートのヒント（§30）: 酒づくりの作文例を、見出しごとに 児童が自分で1段ずつ開く（はじめは かくしてある）
    //   ヒント1＝何を書くか（ア〜ウの見出し）→ ヒント2＝文を読む → ヒント3＝文を本文に入れる（【　】は自分のことばに かえる穴）
    var hintLv = {}, picked = {}, inlineSample = false;
    // 見本（酒づくりの作文例のア）を別のまどで開く。見ながら打ちこめるように（利用者の指定）。
    // まどが開けない時（ポップアップを止める設定など）は、左に見本を出す
    function sampleHtml() {
      var ls = Genko.reportCopyModel('', Genko.REPORT_EXAMPLES).split('\n'), body = '';
      ls.forEach(function (l, i) {
        if (i === 1 || !l.replace(/[　 ]/g, '')) return;
        if (i === 0) body += '<h1>' + esc(l.replace(/^[　]+/, '')) + '</h1>';
        else if (Genko.isHead(l) || l === Genko.BOOK) body += '<h2>' + esc(l) + '</h2>';
        else if (Genko.isSub(l)) body += '<h3>' + esc(l) + '</h3>';
        else body += '<p>' + esc(l.replace(/^[　]+/, '')) + '</p>'; // 1マスあけは text-indent で出す
      });
      return body;
    }
    function openSample() {
      var wnd = null;
      try { wnd = window.open('', 'kanzi-report-sample', 'width=560,height=760'); } catch (e) { wnd = null; }
      try {
        if (!wnd) throw new Error('blocked');
        wnd.document.open();
        wnd.document.write('<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>見本：西宮の酒づくりのくふう</title>' +
          '<style>body{margin:0;padding:16px 20px;background:#fff;color:#222;font-family:"Noto Sans JP","Hiragino Sans",sans-serif;font-size:22px;line-height:1.9}' +
          'h1{font-size:26px;margin:0 0 8px}h2{font-size:22px;margin:18px 0 4px;color:#0F5EA8}h3{font-size:21px;margin:8px 0 0}p{margin:0;text-indent:1em}.top{font-size:16px;color:#555;margin:0 0 10px}</style></head><body>' +
          '<p class="top">見本（このまどを 横にならべて、見ながら 書こう）</p>' + sampleHtml() + '</body></html>');
        wnd.document.close(); wnd.focus();
        $('#gk-exmsg').innerHTML = K('[見|み][本|ほん]を べつの まどで ひらいたよ');
      } catch (e) {
        inlineSample = true; paintEx();
        $('#gk-exmsg').innerHTML = K('べつの まどが ひらけないので、ここに [見|み][本|ほん]を [出|だ]したよ');
      }
    }
    var HINT_NEXT = ['💡 ヒント1：[何|なに]を [書|か]くか', '💡 ヒント2：[文|ぶん]を [読|よ]む', '💡 ヒント3：[文|ぶん]を [入|い]れる'];
    function paintEx() {
      var box = $('#gk-ex'); if (!box) return;
      var E = Genko.REPORT_EXAMPLES;
      box.innerHTML = '<button class="gk-btn" id="gk-sampwin">' + K('📄 [見|み][本|ほん]を べつの まどで ひらく') + '</button>' +
        (inlineSample ? '<div class="gk-exmodel gk-samp">' + sampleHtml() + '</div>' : '') +
        '<h3>' + K('こまったら ヒントを [見|み]よう') + '</h3>' + E.parts.map(function (list, i) {
        var lv = hintLv[i] || 0, body = '';
        if (lv >= 1) body = '<div class="gk-exbtns">' + list.map(function (ex, j) {
          var lab = '<b>' + String.fromCharCode(0x30A2 + j * 2) + '　' + esc(ex.label) + '</b>';
          var txt = lv >= 2 ? '<span class="gk-extxt">' + ex.lines.map(function (l) { return esc(lv >= 3 ? l : l.replace(/[【】]/g, '')); }).join('<br>') + '</span>' : '';
          return lv >= 3 ? '<button class="gk-read gk-exopt" data-ex="' + i + ':' + j + '" aria-pressed="' + (picked[i] === ex.id) + '">' + lab + txt + '</button>' : '<div class="gk-exopt">' + lab + txt + '</div>';
        }).join('') + '</div>' + (lv >= 3 ? '<p class="gk-hint">' + K('おすと [文|ぶん]が [入|はい]るよ。【　】は [自|じ][分|ぶん]の ことばに かえよう') + '</p>' : '');
        return '<div class="gk-exg"><b>' + esc(Genko.REPORT_HEADS[i]) + '</b>' + body +
          (lv < 3 ? '<button class="gk-hintbtn" data-hint="' + i + '">' + K(HINT_NEXT[lv]) + '</button>' : '') + '</div>';
      }).join('') + '<p class="gk-hint" id="gk-exmsg" aria-live="polite"></p>';
      on('#gk-sampwin', openSample);
      box.querySelectorAll('[data-hint]').forEach(function (b) { b.addEventListener('click', function () { var i = +b.dataset.hint; hintLv[i] = (hintLv[i] || 0) + 1; paintEx(); }); });
      box.querySelectorAll('[data-ex]').forEach(function (b) { b.addEventListener('click', function () {
        var ij = b.dataset.ex.split(':'), i = +ij[0], ex = E.parts[i][+ij[1]];
        var t = Genko.setSection(ta.value, i, Genko.exLines(ex, true));
        if (t == null || Genko.headSig(t) !== sig) { $('#gk-exmsg').innerHTML = K('[見|み][出|だ]しが [見|み]つからないので [入|い]れられないよ'); return; }
        ta.value = t; picked[i] = ex.id; flags = null; changed(); paintEx(); paintFixes(); draw();
      }); });
    }
    function status(t) { setMsg($('#gk-saved'), t); }
    function changed() {
      w.text = ta.value; if (R) last = { v: ta.value, c: ta.selectionStart }; Platform.sakuDraft(w); dirty = true; flags = null; $('#gk-result').innerHTML = ''; status('… ほぞん中');
      clearTimeout(timer); timer = setTimeout(send, 3000);
    }
    function send() {
      clearTimeout(timer); timer = null;
      if (!dirty) return Promise.resolve();
      dirty = false; w.text = ta.value;
      var rm = w.remap; w.remap = {}; // 送る分のコメントの移し方。送っている間に入れかえた分は次に送る
      var out = Genko.normWork(w); out.remap = rm; var fd = w.fixDone; w.fixDone = []; out.fixDone = fd;
      return Platform.sakuSave(out).then(function (back) {
        if (back && back.deleted) { clearTimeout(timer); dirty = false; status(K('この[文|ぶん]は [消|け]されています')); setTimeout(function () { if ($('#gk-saved')) home(); }, 1500); return; }
        if (back && back.comments && !Object.keys(w.remap).length) w.comments = back.comments;
        if (back && back.fixes && !Object.keys(w.remap).length) w.fixes = back.fixes.filter(function (f) { return w.fixDone.indexOf(f.id) < 0; });
        status('✓ ほぞんしました'); paintComments(); paintFixes(); draw(); },
        function () { dirty = true; w.remap = Genko.composeMap(rm, w.remap); w.fixDone = fd.concat(w.fixDone); status(K('× つうしんできません。この たんまつに のこしています')); });
    }
    cleanup.push(function () { if (timer || dirty) send(); });
    function vis() { if (document.visibilityState === 'hidden') send(); }
    document.addEventListener('visibilitychange', vis); cleanup.push(function () { document.removeEventListener('visibilitychange', vis); });
    function normalize() { var c = ta.selectionStart, v = Genko.toZen(ta.value); if (v !== ta.value) { ta.value = v; ta.selectionStart = ta.selectionEnd = c; } }
    // レポート: 見出しの行（と直前の空き行）を変える入力は もとに戻す（§30。見出しは書きかえられない）
    var last = { v: ta.value, c: 0 }, sig = R ? Genko.headSig(ta.value) : '';
    function guard() {
      if (!R) return true;
      if (Genko.headSig(ta.value) === sig) { last = { v: ta.value, c: ta.selectionStart }; return true; }
      ta.value = last.v; ta.selectionStart = ta.selectionEnd = last.c;
      $('#gk-result').innerHTML = '<span class="ng">▲ ' + K('[見|み][出|だ]しは かえられないよ。[見|み][出|だ]しの [下|した]の [行|ぎょう]に [書|か]こう') + '</span>';
      draw(); return false;
    }
    function remember() { last = { v: ta.value, c: ta.selectionStart }; }
    ta.addEventListener('focus', function () { focused = true; draw(); });
    ta.addEventListener('blur', function () { focused = false; draw(); });
    ta.addEventListener('compositionstart', function () { comp = { at: ta.selectionStart, text: '' }; });
    ta.addEventListener('compositionupdate', function (e) { if (comp) { comp.text = e.data || ''; draw(); } });
    ta.addEventListener('compositionend', function () { comp = null; setTimeout(function () { normalize(); if (!guard()) return; changed(); draw(); }, 0); });
    ta.addEventListener('input', function (e) { if (e.isComposing || comp) return; normalize(); if (!guard()) return; changed(); draw(); });
    ['keyup', 'select'].forEach(function (ev) { ta.addEventListener(ev, function () { if (!comp) { remember(); draw(); } }); });
    // 矢印は縦書きの向きに読みかえる（↓次の字 ↑前の字 ←次の行 →前の行）。横書き: →次の字 ←前の字 ↓次の行 ↑前の行
    ta.addEventListener('keydown', function (e) {
      if (comp || ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].indexOf(e.key) < 0) return;
      e.preventDefault();
      var s = ta.selectionStart, n = s, L = Genko.layout(ta.value);
      var nx = R ? 'ArrowRight' : 'ArrowDown', pv = R ? 'ArrowLeft' : 'ArrowUp', nl = R ? 'ArrowDown' : 'ArrowLeft';
      if (e.key === nx) n = Math.min(ta.value.length, s + 1);
      else if (e.key === pv) n = Math.max(0, s - 1);
      else { var p = L.pos[s]; n = gkNearest(L, p.col + (e.key === nl ? 1 : -1), p.row, s); }
      ta.selectionStart = ta.selectionEnd = n; draw();
    });
    // マスを押す → そこにカーソル。テンプレートの【】の中を押したら穴ごと選ぶ（打つと置きかわる）
    sheet.addEventListener('pointerup', function (ev) {
      if (sample || (ev.target.closest && ev.target.closest('button'))) return;
      if (order) { // 入れかえ中: 押した段落をえらぶ（題名・名前の行はえらばない）
        var hi = gkHit(sheet, ta.value, ev), ln = ta.value.slice(0, hi).split('\n').length - 1;
        selLine = ln >= 2 ? ln : null; paintOrder(); draw(); return;
      }
      var best = gkHit(sheet, ta.value, ev), v = ta.value, a = v.lastIndexOf('【', best), b = v.indexOf('】', a);
      ta.focus({ preventScroll: true });
      if (R) { // 見出しの行・直前の空き行を押したら、見出しの下の行のはじめ（1マスあけの後ろ）へ
        var ls0 = v.split('\n'), ln0 = v.slice(0, best).split('\n').length - 1, tgt = Genko.isHead(ls0[ln0]) ? ln0 + 1 : (ls0[ln0] === '' && Genko.isHead(ls0[ln0 + 1] || '') ? ln0 + 2 : -1);
        if (tgt > 0 && tgt < ls0.length) { var st = 0; for (var q = 0; q < tgt; q++) st += ls0[q].length + 1; best = st + (ls0[tgt][0] === Genko.Z ? 1 : 0); }
      }
      if (w.mode !== 'free' && a >= 0 && b >= best - 1 && v.lastIndexOf('】', best - 1) < a) { ta.selectionStart = a; ta.selectionEnd = b + 1; }
      else ta.selectionStart = ta.selectionEnd = best;
      remember(); draw();
    });
    on('#back', function () { send().then(home, home); });
    on('#gk-check', function () {
      if (order) { order = false; selLine = null; paintOrder(); }
      var out = Genko.check(ta.value, w.mode);
      flags = out.length ? out : null;
      $('#gk-result').innerHTML = out.length ? out.map(function (f) { return '<span class="ng">▲ ' + esc(K(f.msg)) + '</span>'; }).join('') : '<span class="ok">✓ ' + K(R ? '[題|だい][名|めい]・[名|な][前|まえ]・[見|み][出|だ]しの[中|なか]み・1マスあけ、だいじょうぶ！' : '[題|だい][名|めい]・[名|な][前|まえ]・1マスあけ、だいじょうぶ！') + '</span>';
      draw();
    });
    on('#gk-sample', function () {
      sample = !sample; var b = $('#gk-sample'); b.setAttribute('aria-pressed', String(sample));
      b.innerHTML = sample ? K('✏️ [自|じ][分|ぶん]の[文|ぶん]に もどる') : K('📄 お[手|て][本|ほん]を [見|み]る');
      $('#gk-check').disabled = sample; $('#gk-order').disabled = sample; if (sample) { ta.blur(); order = false; selLine = null; paintOrder(); } draw(); $('#gk-sc').scrollLeft = 0; $('#gk-sc').scrollTop = 0;
    });
    function paintOrder() {
      $('#gk-orderbox').hidden = !order;
      var b = $('#gk-order'); b.setAttribute('aria-pressed', String(order)); b.hidden = order;
      var n = ta.value.split('\n').length;
      $('#gk-prev').disabled = !(selLine != null && selLine > 2);
      $('#gk-next').disabled = !(selLine != null && selLine < n - 1);
      $('#gk-orderhint').innerHTML = selLine == null ? K('うごかしたい [段|だん][落|らく]を おしてね') : K(Genko.paraNo(ta.value, selLine) ? Genko.paraNo(ta.value, selLine) + '[番|ばん][目|め]の [段|だん][落|らく]を えらんでいるよ' : 'からの [段|だん][落|らく]を えらんでいるよ');
    }
    function move(dir) {
      if (selLine == null) return;
      var r = Genko.moveParagraph(ta.value, selLine, dir);
      if (!r) return;
      if (R && Genko.headSig(r.text) !== sig) { $('#gk-orderhint').innerHTML = K('[見|み][出|だ]しは うごかせないよ'); return; }
      ta.value = r.text; w.comments = Genko.remapComments(w.comments, r.map); w.fixes = Genko.remapFixes(w.fixes, r.map); w.remap = Genko.composeMap(w.remap, r.map);
      selLine += dir; changed(); paintComments(); paintFixes(); paintOrder(); draw();
    }
    on('#gk-order', function () { order = true; selLine = null; flags = null; ta.blur(); if (sample) $('#gk-sample').click(); paintOrder(); draw(); });
    on('#gk-orderdone', function () { order = false; selLine = null; paintOrder(); draw(); });
    on('#gk-prev', function () { move(-1); });
    on('#gk-next', function () { move(1); });
    $('#gk-show').addEventListener('change', function (e) { w.show = e.target.checked; dirty = true; status('… ほぞん中'); send(); });
    on('#gk-del', function () { clearTimeout(timer); dirty = false; Platform.sakuDelete(w.id).then(home, home); });
    function resize() { gkSize(); draw(); }
    window.addEventListener('resize', resize); cleanup.push(function () { window.removeEventListener('resize', resize); });
    paintComments(); paintFixes(); paintEx(); draw();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { if (sheet.isConnected) draw(); });
    if (fresh) { Platform.sakuDraft(w); send(); }
  }

  // 読むだけの原稿用紙（お手本・友だちの文）。左に作品の一覧、右に用紙
  function sakubunView(list, heading, back, R) {
    clearScreen();
    document.body.classList.add('gk-screen'); cleanup.push(function () { document.body.classList.remove('gk-screen'); });
    var cur = 0;
    app.innerHTML = '<div class="gk-app"><aside class="gk-side"><button class="back" id="back">もどる</button><h2>' + heading + '</h2>' +
      (list.length ? (list.length > 1 ? '<div class="gk-works">' + list.map(function (w, i) { return '<button class="gk-work" data-i="' + i + '" aria-pressed="' + (i === 0) + '"><b>' + esc(Genko.title(w.text)) + '</b></button>'; }).join('') + '</div>' : '')
        : '<p>' + K('まだ [見|み]られる[文|ぶん]が ないよ') + '</p>') +
      gkKind(R).rules + '</aside><main class="gk-main"><div class="gk-scroll"><div class="gk-sheet" id="gk-sheet"></div></div></main></div>';
    on('#back', back);
    function draw() { gkSize(); if (list[cur]) gkRender($('#gk-sheet'), list[cur].text, { yoko: !!R }); }
    app.querySelectorAll('.gk-work').forEach(function (b) { b.addEventListener('click', function () {
      cur = +b.dataset.i; app.querySelectorAll('.gk-work').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); }); draw(); }); });
    window.addEventListener('resize', draw); cleanup.push(function () { window.removeEventListener('resize', draw); });
    draw();
  }


  // ---- 印刷（B4 横・400字詰めの原稿用紙。利用者の指定）。1枚＝20行×20マス。字は画面と同じ組み方（Genko.layout）
  // 寸法は mm。B4 横＝364×257。マスは11mm角（紙に収まり、字が大きく読める大きさ）。原稿用紙1枚分ずつ紙を分ける
  var PR = { W: 364, H: 257, C: 11 };
  function gkPrintPages(text, yoko) {
    var L = Genko.layout(text), nP = Genko.pages(L.cols), C = PR.C, gw = Genko.COLS * C, gh = Genko.ROWS * C;
    var x0 = (PR.W - gw) / 2, y0 = (PR.H - gh) / 2, out = '';
    for (var p = 0; p < nP; p++) {
      var g = '<svg class="gk-pgrid" width="' + PR.W + 'mm" height="' + PR.H + 'mm" viewBox="0 0 ' + PR.W + ' ' + PR.H + '"><rect x="' + x0 + '" y="' + y0 + '" width="' + gw + '" height="' + gh + '" fill="none" stroke-width="0.5"/>';
      for (var k = 1; k < Genko.COLS; k++) g += '<line x1="' + (x0 + k * C) + '" y1="' + y0 + '" x2="' + (x0 + k * C) + '" y2="' + (y0 + gh) + '" stroke-width="' + (yoko ? 0.12 : 0.25) + '"/>';
      for (var r = 1; r < Genko.ROWS; r++) g += '<line x1="' + x0 + '" y1="' + (y0 + r * C) + '" x2="' + (x0 + gw) + '" y2="' + (y0 + r * C) + '" stroke-width="' + (yoko ? 0.25 : 0.12) + '"/>';
      g += '</svg>';
      var chs = L.cells.filter(function (c) { return Math.floor(c.col / Genko.COLS) === p; }).map(function (c) {
        var x = yoko ? x0 + c.row * C : x0 + gw - (c.col % Genko.COLS + 1) * C, y = yoko ? y0 + (c.col % Genko.COLS) * C : y0 + c.row * C;
        return '<div class="gk-pch' + (c.small ? ' small' : '') + (c.hang ? ' hang' : '') + '" style="left:' + x + 'mm;top:' + y + 'mm">' + esc(c.c) + '</div>';
      }).join('');
      out += '<section class="gk-pp' + (yoko ? ' yoko' : '') + '">' + g + chs + (nP > 1 ? '<div class="gk-pno">' + (p + 1) + ' / ' + nP + '</div>' : '') + '</section>';
    }
    return out;
  }
  // works: 印刷する本文の配列。紙は作品ごとに分ける。印刷が終わったら（または取りやめたら）消す
  function gkPrint(texts, yoko) {
    var old = document.getElementById('gk-print'); if (old) old.remove();
    var box = document.createElement('div'); box.id = 'gk-print'; box.lang = 'ja';
    box.innerHTML = texts.map(function (t) { return gkPrintPages(t, yoko); }).join('');
    document.body.appendChild(box); document.body.classList.add('gk-printing');
    var done = function () { document.body.classList.remove('gk-printing'); box.remove(); window.removeEventListener('afterprint', done); };
    window.addEventListener('afterprint', done);
    var go = function () { try { window.print(); } catch (e) { done(); alert('印刷を ひらけませんでした: ' + (e && e.message || e)); } };
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(go); else go();
    return box;
  }

  // 先生: 学級の作文を児童ごとにまとめて見る（上の 1・2・3 で その児童の作品を切りかえる。文字数の多い順）。
  // 段落ごとのコメントと、字を えらんで出す修正案（児童が「なおす」で採用する: W2）。読み合いのオン／オフ
  function sakubunTeacher(klass, R) {
    R = R === true; var KD = gkKind(R);
    clearScreen();
    document.body.classList.add('gk-screen'); cleanup.push(function () { document.body.classList.remove('gk-screen'); });
    app.innerHTML = '<div class="gk-app"><aside class="gk-side"><button class="back" id="back">先生画面に もどる</button><h2>' + KD.tname + '（' + esc(klassLabel(klass)) + '）</h2><div id="gk-tside"><p>よみこみ中<span class="ldots" aria-hidden="true"></span></p></div></aside>' +
      '<main class="gk-main"><h2 id="gk-tname" class="gk-tname"></h2><nav class="gk-wtabs" id="gk-wtabs" role="tablist" aria-label="この児童の作品"></nav>' +
      '<div class="gk-scroll"><div class="gk-sheet" id="gk-sheet"></div></div><div id="gk-tc"></div></main></div>';
    on('#back', function () { teacher(klass, null, true); });
    var data = null, kidKey = null, wid = null, editLine = null, pick = null, alive = true; cleanup.push(function () { alive = false; });
    function keyOf(k) { return k.trial ? 'trial' : String(k.no) + ':' + k.name; }
    function sorted(k) { return (k.works || []).slice().sort(function (a, b) { return Genko.count(b.text) - Genko.count(a.text) || b.updated - a.updated; }); }
    function curKid() { return (data.students || []).filter(function (k) { return keyOf(k) === kidKey; })[0]; }
    function curWork() { var k = curKid(); return k ? sorted(k).filter(function (w) { return w.id === wid; })[0] : null; }
    function selectKid(k) { kidKey = keyOf(k); var l = sorted(k); wid = l[0] ? l[0].id : null; editLine = null; pick = null; }
    function side() {
      var kids = data.students || [];
      $('#gk-tside').innerHTML =
        (R ? '<div class="gk-stagebox">' +
          '<details class="gk-exall"><summary>ヒントの作文例（' + esc(Genko.REPORT_EXAMPLES.topic) + '）を見る</summary>' + Genko.REPORT_EXAMPLES.parts.map(function (list, i) {
            return '<h3>' + esc(Genko.REPORT_HEADS[i]) + '</h3>' + list.map(function (ex, j) { return '<p><b>' + String.fromCharCode(0x30A2 + j * 2) + '　' + esc(ex.label) + '</b><br>' + esc(ex.lines.join('\n')).replace(/\n/g, '<br>') + '</p>'; }).join('');
          }).join('') + '<p class="hint">児童は見出しごとに ヒント1（何を書くか）→ ヒント2（文を読む）→ ヒント3（文を入れる。【　】は自分のことばに変える穴）を自分で開きます。事実は地域教材にあるものだけです。</p></details></div>' : '') +
        '<p class="gk-share"><b>読み合う</b> <button class="gk-btn" id="gk-share" aria-pressed="' + data.share + '">' + (data.share ? '✓ ひらいている' : '✕ とじている') + '</button></p>' +
        '<p class="hint">ひらいている間、この学級の児童に「友だちの文」が出ます（各児童が「見せる」にした1作品の本文だけ。コメント・字数は見せません）。児童の画面には、メニューから入り直した時に とどきます。</p>' +
        '<p class="hint">' + kids.filter(function (k) { return k.works.length && !k.trial; }).length + '人 / ' + kids.filter(function (k) { return !k.trial; }).length + '人が書いています</p>' +
        '<p><button class="gk-btn" id="gk-printall"' + (kids.some(function (k) { return k.works.length && !k.trial; }) ? '' : ' disabled') + '>🖨 全員分を印刷（B4）</button></p>' +
        '<p class="hint">書いた児童の「1」（いちばん長い作品）を、番号順に 1人ずつ別の紙に印刷します。印刷の画面で 用紙サイズが B4 になっているかを確かめてください。</p>' +
        '<div class="gk-kids">' + kids.slice().sort(function (a, b) { return (b.trial ? 1 : 0) - (a.trial ? 1 : 0) || (a.works.length ? 1 : 0) - (b.works.length ? 1 : 0); }).map(function (k) {
          var nm = esc((k.no ? k.no + ' ' : '') + k.name);
          if (!k.works.length) return '<div class="gk-kid none"><b>' + nm + '</b><span class="meta">まだ書いていない</span></div>';
          var top = sorted(k)[0], fl = Genko.check(top.text, top.mode).length, nf = k.works.reduce(function (n, w) { return n + w.fixes.length; }, 0);
          return '<button class="gk-kid' + (k.trial ? ' trial' : '') + '" data-k="' + esc(keyOf(k)) + '" aria-pressed="' + (keyOf(k) === kidKey) + '"><b>' + nm + '</b>' +
            '<span class="meta">' + k.works.length + '作品・いちばん長い作品 ' + Genko.count(top.text) + '字・' + esc(dateShort(Math.max.apply(null, k.works.map(function (w) { return w.updated; })))) + '</span>' +
            (fl ? '<span class="gk-warn">▲ 見なおしの指摘 ' + fl + '件（いちばん長い作品）</span>' : '') + (nf ? '<span class="meta">✏️ 修正案 ' + nf + '件（児童がまだ見ていない）</span>' : '') + '</button>';
        }).join('') + '</div>';
      on('#gk-printall', function () {
        gkPrint(kids.filter(function (k) { return k.works.length && !k.trial; }).sort(function (a, b) { return (Number(a.no) || 999) - (Number(b.no) || 999); }).map(function (k) { return sorted(k)[0].text; }), R);
      });
      on('#gk-share', function () { var v = !data.share; Platform.sakuShare(klass, v).then(function (r) { data.share = r; side(); }); });
      app.querySelectorAll('.gk-kid[data-k]').forEach(function (b) { b.addEventListener('click', function () { selectKid(kids.filter(function (k) { return keyOf(k) === b.dataset.k; })[0]); side(); main(); }); });
    }
    function tabs(k) {
      var l = sorted(k);
      $('#gk-wtabs').innerHTML = l.map(function (w, i) {
        return '<button role="tab" class="gk-wtab" data-id="' + esc(w.id) + '" aria-selected="' + (w.id === wid) + '"><b>' + (i + 1) + '</b><span>' + esc(Genko.title(w.text)) + '</span><span class="meta">' + Genko.count(w.text) + '字' + (w.show ? '・👀見せる' : '') + '</span></button>';
      }).join('') + '<button class="gk-btn gk-printone" id="gk-printone">🖨 この作品を印刷（B4）</button>';
      on('#gk-printone', function () { var w = curWork(); if (w) gkPrint([w.text], R); });
      app.querySelectorAll('.gk-wtab').forEach(function (b) { b.addEventListener('click', function () { wid = b.dataset.id; editLine = null; pick = null; main(); }); });
    }
    function main() {
      var k = curKid(), w = curWork(), sh = $('#gk-sheet');
      if (!k || !w) { $('#gk-tname').textContent = '左の一覧から 児童を えらんでください'; $('#gk-wtabs').innerHTML = ''; sh.innerHTML = ''; sh.style.width = sh.style.height = '0'; $('#gk-tc').innerHTML = ''; return; }
      $('#gk-tname').textContent = (k.no ? k.no + ' ' : '') + k.name;
      tabs(k);
      var lines = w.text.split('\n');
      gkSize(200);
      var marks = []; for (var i = 2; i < lines.length; i++) if (lines[i].replace(/[　 ]/g, '')) (function (i) {
        var c = w.comments[i]; marks.push({ line: i, label: c ? '💬' : '＋', cls: c ? 'has' : '', title: c ? c.t : 'コメントを書く', onClick: function () { editLine = i; pick = null; main(); } });
      })(i);
      gkRender(sh, w.text, { yoko: R, flags: Genko.check(w.text, w.mode), marks: marks, fixes: gkFixView(w), pick: pick });
      var trialEmail = k.trial ? S.info.email : '';
      var ks = Object.keys(w.comments).sort(function (a, b) { return a - b; });
      var picked = pick ? w.text.slice(pick.a, pick.b + 1) : '';
      $('#gk-tc').innerHTML =
        (pick ? '<div class="gk-cedit"><p class="gk-hint">えらんだ字「' + esc(picked) + '」<span class="meta">（つづけて おすと、同じ段落の中で はんいを のばせます）</span></p>' +
            '<label>なおした字（空にすると「けす」）<input id="gk-fixto" maxlength="100" value="' + esc(picked) + '"></label>' +
            '<p><button class="gk-btn primary" id="gk-fixsave">修正案を出す</button> <button class="gk-btn" id="gk-fixcancel">やめる</button> <span id="gk-fmsg" aria-live="polite"></span></p></div>'
          : editLine != null ? '<div class="gk-cedit"><label>' + Genko.paraNo(w.text, editLine) + '番目の段落へのコメント<textarea id="gk-ctext" maxlength="200" rows="2">' + esc(w.comments[editLine] ? w.comments[editLine].t : '') + '</textarea></label>' +
            '<p><button class="gk-btn primary" id="gk-csave">コメントを保存</button> <button class="gk-btn" id="gk-ccancel">やめる</button>' + (w.comments[editLine] ? ' <button class="gk-btn danger" id="gk-cdel">このコメントを消す</button>' : '') + ' <span id="gk-cmsg" aria-live="polite"></span></p></div>'
          : '<p class="hint">本文の字を おすと、その字の修正案を出せます（もう一度 おすと はんいを のばせる。児童の画面に赤で出て、児童が「なおす」を押すと本文に入ります）。段落の上の「＋」で、その段落にコメントを書けます。</p>') +
        (w.fixes.length ? '<h3>修正案（児童がまだ見ていない）</h3><ol class="gk-clist gk-flist">' + w.fixes.map(function (f) {
          var ok = Genko.fixLocate(w.text, f);
          return '<li><span class="meta">' + Genko.paraNo(w.text, f.line) + '番目の段落' + (ok ? '' : '・児童が書きかえたので あてはまらない') + '</span>「' + esc(f.from) + '」→「' + (f.to ? esc(f.to) + '」' : '」（けす）') +
            ' <button class="gk-read" data-f="' + esc(f.id) + '">取り消す</button></li>';
        }).join('') + '</ol>' : '') +
        (ks.length ? '<h3>コメント</h3><ol class="gk-clist">' + ks.map(function (kk) { var c = w.comments[kk]; return '<li><span class="meta">' + Genko.paraNo(w.text, Number(kk)) + '番目の段落' + (c.read ? '・児童が よんだ' : '・まだ よんでいない') + '</span>' + esc(c.t) + '</li>'; }).join('') + '</ol>' : '') +
        '<details class="gk-del"><summary>この作品を消す</summary><p class="hint">本文・コメント・修正案を消します。もとに戻せません（児童の画面からも消えます）。</p><button class="gk-btn danger" id="gk-tdel">「' + esc(Genko.title(w.text)) + '」を消す</button> <span id="gk-dmsg" aria-live="polite"></span></details>';
      on('#gk-tdel', function () {
        setMsg($('#gk-dmsg'), '消しています…');
        Platform.sakuTeacherDelete(klass, w.id, trialEmail).then(function () {
          k.works = k.works.filter(function (x) { return x.id !== w.id; });
          var l = sorted(k); wid = l[0] ? l[0].id : null; pick = null; editLine = null; side(); main();
        }, function (e) { $('#gk-dmsg').textContent = '× ' + (e && e.message || '消せませんでした'); });
      });
      app.querySelectorAll('.gk-flist .gk-read').forEach(function (b) { b.addEventListener('click', function () {
        Platform.sakuFixDel(klass, w.id, b.dataset.f, trialEmail).then(function (fx) { w.fixes = Genko.normFixes(fx); side(); main(); }); }); });
      if (pick) {
        var inp = $('#gk-fixto'); inp.focus(); inp.select();
        on('#gk-fixsave', function () {
          var ls = w.text.split('\n'), base = 0; for (var j = 0; j < pick.line; j++) base += ls[j].length + 1;
          setMsg($('#gk-fmsg'), '保存中…');
          Platform.sakuFix(klass, w.id, { line: pick.line, start: pick.a - base, from: picked, to: inp.value }, trialEmail).then(function (fx) { w.fixes = Genko.normFixes(fx); pick = null; side(); main(); },
            function (e) { $('#gk-fmsg').textContent = '× ' + (e && e.message || '保存できませんでした'); });
        });
        on('#gk-fixcancel', function () { pick = null; main(); });
      } else if (editLine != null) {
        var tx = $('#gk-ctext'); tx.focus();
        var put = function (text) { setMsg($('#gk-cmsg'), '保存中…'); Platform.sakuComment(klass, w.id, editLine, text, trialEmail).then(function (c) { w.comments = c; editLine = null; main(); }, function () { $('#gk-cmsg').textContent = '× 保存できませんでした'; }); };
        on('#gk-csave', function () { put(tx.value); });
        on('#gk-cdel', function () { put(''); });
        on('#gk-ccancel', function () { editLine = null; main(); });
      }
    }
    // 字を おす: 1回目でその字、同じ段落の字を続けて おすと はんいをのばす（ほかの段落なら えらびなおし）
    $('#gk-sheet').addEventListener('pointerup', function (ev) {
      var w = curWork(); if (!w || (ev.target.closest && ev.target.closest('button'))) return;
      var i = gkCellAt($('#gk-sheet'), w.text, ev); if (i < 0) return;
      var line = w.text.slice(0, i).split('\n').length - 1; if (line < 2) return; // 題名・名前は修正案の対象にしない
      if (R && Genko.isHead(w.text.split('\n')[line])) return; // レポートの見出しも対象にしない（§30）
      if (pick && pick.line === line) { pick.a = Math.min(pick.a, i); pick.b = Math.max(pick.b, i); } else pick = { line: line, a: i, b: i };
      editLine = null; main();
    });
    function load() {
      Platform.sakuTeacher(klass).then(function (d) {
        if (!alive) return;
        data = d;
        var mine = function (w) { return Genko.isReport(w) === R; }; // 説明文とレポートは 別の画面で見る
        (data.students || []).forEach(function (k) { k.works = (k.works || []).map(Genko.normWork).filter(mine); });
        // 「児童画面を ためす」で書いた作品は、この端末だけに残る（サーバーへは送らない）。見分けがつくように別の行で出す
        var tw = Platform.sakuTrialWorks(S.info.email).filter(mine);
        if (tw.length) data.students.unshift({ no: '', name: 'おためし（この端末だけ・児童には届きません）', works: tw, trial: true });
        if (!kidKey) { var f = data.students.filter(function (k) { return k.works.length; })[0]; if (f) selectKid(f); }
        side(); main();
      }, function (e) {
        if (!alive) return;
        $('#gk-tside').innerHTML = '<p class="gk-warn">× 作品を読めませんでした: ' + esc(e && e.message || e) + '</p><p class="hint">gas/ の5ファイル（Genko.js をふくむ）を同じ版で貼り直し、「新しいバージョン」でデプロイし直したかを確かめてください。</p><p><button class="gk-btn" id="gk-retry">もう一度 読む</button></p>';
        on('#gk-retry', load);
      });
    }
    window.addEventListener('resize', main); cleanup.push(function () { window.removeEventListener('resize', main); });
    load();
  }

  // ================= レポートを組み立てる（その他画面から入る。§30）====================
  // 練習「ふでばこの道具」の作文例（見出しごとに ア〜ウ）を組み合わせた レポートを見て、①「合う／合わない」を判定し、
  // ②合わない所を えらびなおして 合うレポートに組み立てる。記録は残さない（練習）
  function kumitate() {
    clearScreen();
    document.body.classList.add('gk-screen'); cleanup.push(function () { document.body.classList.remove('gk-screen'); });
    var E = Genko.REPORT_FUDE, sel = [-1, -1, -1, -1], phase = 'start', flagged = [], done = 0;
    app.innerHTML = '<div class="gk-app"><aside class="gk-side"><button class="back" id="back">もどる</button><h2>' + K('レポートを [組|く]み[立|た]てる') + '</h2>' +
      '<div id="km-q" class="gk-ex"></div><div class="gk-result" id="km-res" aria-live="polite"></div><div id="km-cards" class="gk-ex"></div></aside>' +
      '<main class="gk-main"><div class="gk-scroll"><div class="gk-sheet" id="gk-sheet"></div></div></main></div>';
    on('#back', otherMenu);
    function draw() {
      var t = Genko.kumiText(sel, E), ls = t.split('\n'), fl = [];
      flagged.forEach(function (i) { var h = ls.indexOf(Genko.REPORT_HEADS[i]); if (h >= 0) fl.push({ line: h, tag: '中みを 書く', msg: '' }); });
      gkSize(); gkRender($('#gk-sheet'), t, { yoko: true, flags: fl });
      if (fl.length) { var tg = $('.gk-flagtag'); if (tg) tg.textContent = K('▲ ここが [合|あ]わない'); }
    }
    function reasons(list) { return list.map(function (r) { return '<span class="ng">▲ ' + esc(r.msg) + '</span>'; }).join(''); }
    function paint() {
      if (phase === 'start') { // はじめ: 自分で えらんで組み立てる／組み合わせを見分ける もんだい
        $('#km-res').innerHTML = ''; $('#km-cards').innerHTML = '';
        $('#km-q').innerHTML = '<button class="gk-btn primary" id="km-self">' + K('[自|じ][分|ぶん]で えらんで [組|く]み[立|た]てる') + '</button><button class="gk-btn" id="km-quiz">' + K('[合|あ]っているか [見|み][分|わ]ける もんだい') + '</button>';
        on('#km-self', function () { sel = [-1, -1, -1, -1]; flagged = []; phase = 'fix'; paintNext(); draw(); });
        on('#km-quiz', function () { sel = Genko.kumiProblem(); flagged = []; phase = 'judge'; paint(); draw(); });
        return;
      }
      var bad = Genko.kumiCheck(sel);
      if (phase === 'judge') {
        $('#km-q').innerHTML = '<p class="gk-hint">' + K('この レポートは、[文|ぶん]と[文|ぶん]が [合|あ]っているかな？') + '</p><div class="gk-two"><button class="gk-btn" id="km-ok">' + K('[合|あ]っている') + '</button><button class="gk-btn" id="km-ng">' + K('[合|あ]っていない') + '</button></div>';
        $('#km-res').innerHTML = ''; $('#km-cards').innerHTML = '';
        ['ok', 'ng'].forEach(function (k) { on('#km-' + k, function () {
          var right = (k === 'ok') === !bad.length;
          flagged = []; bad.forEach(function (r) { r.parts.forEach(function (i) { if (flagged.indexOf(i) < 0) flagged.push(i); }); });
          $('#km-res').innerHTML = (right ? '<span class="ok">' + K('✓ せいかい！') + '</span>' : '<span class="ng">' + K('✕ ざんねん。') + '</span>') +
            (bad.length ? reasons(bad) : '<span class="ok">' + K('きっかけ・[調|しら]べ[方|かた]・[分|わ]かったこと・まとめが つながっているね') + '</span>');
          phase = bad.length ? 'fix' : 'next'; paintNext(); draw();
        }); });
        return;
      }
    }
    function paintNext() {
      var bad = Genko.kumiCheck(sel);
      if (phase === 'next') {
        $('#km-q').innerHTML = '<button class="gk-btn primary" id="km-next">' + K('[次|つぎ]の もんだい') + '</button><button class="gk-btn" id="km-self2">' + K('[自|じ][分|ぶん]で [組|く]み[立|た]てる') + '</button>';
        on('#km-self2', function () { sel = [-1, -1, -1, -1]; flagged = []; phase = 'fix'; $('#km-res').innerHTML = ''; paintNext(); draw(); });
        $('#km-cards').innerHTML = done ? '<p class="gk-hint">' + K('[組|く]み[立|た]てた [数|かず]: ') + done + '</p>' : '';
        on('#km-next', function () { sel = Genko.kumiProblem(); phase = 'judge'; flagged = []; paint(); draw(); });
        return;
      }
      // fix: 見出しごとに えらびなおす。合うようになったら できあがり
      $('#km-q').innerHTML = '<p class="gk-hint">' + K(sel.indexOf(-1) >= 0 && !flagged.length ? '[見|み][出|だ]しごとに [文|ぶん]を えらんで、[合|あ]う レポートを [組|く]み[立|た]てよう' : '[合|あ]わない [所|ところ]を えらびなおして、[合|あ]う レポートに しよう') + '</p>';
      $('#km-cards').innerHTML = E.parts.map(function (list, i) {
        return '<div class="gk-exg"><b>' + esc(Genko.REPORT_HEADS[i]) + '</b><div class="gk-exbtns">' + list.map(function (ex, j) {
          return '<button class="gk-read" data-km="' + i + ':' + j + '" aria-pressed="' + (sel[i] === j) + '">' + String.fromCharCode(0x30A2 + j * 2) + '　' + esc(ex.label) + '</button>';
        }).join('') + '</div></div>';
      }).join('') + '<button class="gk-btn primary" id="km-check">' + K('[合|あ]っているか たしかめる') + '</button>';
      app.querySelectorAll('[data-km]').forEach(function (b) { b.addEventListener('click', function () {
        var ij = b.dataset.km.split(':'); sel[+ij[0]] = +ij[1]; flagged = []; $('#km-res').innerHTML = ''; paintNext(); draw(); }); });
      on('#km-check', function () {
        if (sel.indexOf(-1) >= 0) { $('#km-res').innerHTML = '<span class="ng">' + K('▲ ぜんぶの [見|み][出|だ]しで [文|ぶん]を えらんでね') + '</span>'; return; }
        var nb = Genko.kumiCheck(sel);
        flagged = []; nb.forEach(function (r) { r.parts.forEach(function (i) { if (flagged.indexOf(i) < 0) flagged.push(i); }); });
        if (!nb.length) { done++; phase = 'next'; $('#km-res').innerHTML = '<span class="ok">' + K('✓ できあがり！ [合|あ]う レポートに なったね') + '</span>'; paintNext(); }
        else $('#km-res').innerHTML = reasons(nb);
        draw();
      });
    }
    window.addEventListener('resize', draw); cleanup.push(function () { window.removeEventListener('resize', draw); });
    paint(); draw();
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { if ($('#gk-sheet')) draw(); });
  }

  // その他画面: 今後の活動の入口を並べる chooser 型の画面
  function otherMenu() {
    clearScreen();
    document.body.classList.add('chooser-screen');
    cleanup.push(function () { document.body.classList.remove('chooser-screen'); });
    var acts = [{ id: 'bunkai', label: K('[一|いち][文|ぶん]の [分|ぶん][解|かい]'), sub: 'ぶんを 5つの やくわりに わける' },
      { id: 'setsumei', label: K('[説|せつ][明|めい][文|ぶん]の [分|ぶん][解|かい]'), sub: K('はじめ・[中|なか]・おわりに わける') },
      { id: 'sakubun', label: K('[説|せつ][明|めい][文|ぶん]を [書|か]く'), sub: K('げんこう[用|よう][紙|し]に [書|か]く') },
      { id: 'report', label: K('レポートを [書|か]く'), sub: K('[横|よこ][書|が]きで [調|しら]べたことを [書|か]く') },
      { id: 'kumi', label: K('レポートを [組|く]み[立|た]てる'), sub: K('[文|ぶん]を えらんで、[合|あ]うか たしかめる') }];
    app.innerHTML =
      '<header class="bar"><button class="back" id="back">もどる</button><span class="prog">' + K('その[他|た]') + '</span><span></span></header>' +
      K('<main class="chooser"><h2>その[他|た]</h2>') + acts.map(function (a) {
        return '<button class="big" data-id="' + a.id + '" data-gate="o.' + a.id + '">' + a.label + '<span class="meta">' + a.sub + '</span></button>';
      }).join('') + '</main>';
    on('#back', menu);
    app.querySelectorAll('.chooser .big').forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.dataset.id === 'setsumei') return startSession('setsumei', Sched.setsumeiPick(KANZI_SETSUMEI, S.p));
        if (b.dataset.id === 'sakubun') return sakubunHome(false);
        if (b.dataset.id === 'report') return sakubunHome(true);
        if (b.dataset.id === 'kumi') return kumitate();
        if (b.dataset.id !== 'bunkai') return;
        b.disabled = true;
        // 内蔵の問題集 + 学級の自作問題（取れなければ内蔵だけ）。1回5問
        Platform.bunkai().then(function (custom) {
          startSession('bunkai', Sched.bunkaiPick(KANZI_BUNKAI.concat(custom || []), S.p));
        }, function () { startSession('bunkai', Sched.bunkaiPick(KANZI_BUNKAI, S.p)); });
      });
    });
    watchGates();
  }

  // ぶんかいの1問。author=true なら先生の作る画面（当てた内容がそのまま答えになる。判定・わからないはなし）。host は描く先（既定は app 全体）
  function bunkaiCard(prob, opts, host) {
    opts = opts || {};
    host = host || app;
    var author = !!opts.author;
    // 横長の画面ではスクロールなしを目標にする（メニューと同じ仕組み。先生の作る画面はページ内なので対象外）
    if (!author) {
      document.body.classList.add('bunkai-screen');
      cleanup.push(function () { document.body.classList.remove('bunkai-screen'); });
    }
    var n = prob.segs.length;
    var st = { phase: 'role', role: [], target: [], locked: [], tries: 0, done: false, sel: -1, picking: false, errs: { role: 0, link: 0 }, revealed: false };
    for (var i = 0; i < n; i++) { st.role[i] = null; st.target[i] = null; st.locked[i] = false; }

    host.innerHTML = (author ? '' : bar()) +
      '<main class="bk">' +
      '<p class="bk-sent">' + rubyText(bunkaiSentence(prob)) + '</p>' +
      '<div class="bk-wrap"><div class="bk-line" id="bkline">' +
        prob.segs.map(function (s, i) {
          // 箱は5文字分で統一。それより長い文節は文字を縮めて箱の幅を揃える（利用者の指定）
          var len = plain(s.t).length, fs = len > 5 ? ' style="font-size:' + Math.floor(150 / len) + 'px"' : '';
          return '<button type="button" class="bk-chip" data-i="' + i + '"' + fs + '><span class="bkt">' + rubyText(s.t) + '</span><span class="badge" hidden></span></button>';
        }).join('') +
        '<svg class="bk-svg" id="bksvg"></svg>' +
      '</div></div>' +
      '<p class="bk-hint" id="bkhint" aria-live="polite"></p>' +
      '<div class="bk-pal" id="bkpal">' + BK_ROLE.map(function (r) {
        return '<button type="button" class="bk-role" data-r="' + r + '">' + roleBadge(r) + '</button>';
      }).join('') + '</div>' +
      '<div class="bk-tools"><button type="button" class="bk-erase" id="bkerase" disabled>' + K('けす') + '</button>' +
      (author ? '<button type="button" class="bk-erase" id="bkrole" hidden>やくわりに もどる</button><button type="button" class="big primary" id="bksave" disabled>この文を登録</button>'
              : '<button type="button" class="btn-mada" id="bkidk">わからない（こたえを 見る）</button>') + '</div>' +
      (author ? '<p class="hint" id="bkmsg" aria-live="polite"></p>' : '<div class="next-row" id="bknextrow"></div>') +
      '</main>';
    on('#back', author ? (opts.onBack || function () {}) : quit);

    var line = $('#bkline'), hint = $('#bkhint'), svg = $('#bksvg'), pal = $('#bkpal');
    function chipEl(i) { return line.querySelector('.bk-chip[data-i="' + i + '"]'); }
    function say(t, cls) { hint.textContent = t; hint.className = 'bk-hint' + (cls ? ' ' + cls : ''); }
    function needLinks() { return st.role.indexOf('修') >= 0; } // 修飾語が1つでも当てられていれば つなぎの段へ
    function paint() {
      line.classList.toggle('picking', st.picking);
      prob.segs.forEach(function (s, i) {
        var el = chipEl(i), badge = el.querySelector('.badge');
        el.classList.toggle('sel', st.sel === i);
        el.classList.toggle('locked', st.locked[i]);
        el.classList.toggle('pickme', st.picking && st.sel === i);
        el.disabled = st.done;
        if (st.role[i]) {
          badge.hidden = false;
          badge.className = 'badge r' + BK_ROLE.indexOf(st.role[i]);
          badge.innerHTML = (st.locked[i] && !author ? '✓ ' : '') + roleBadge(st.role[i]) + (st.role[i] === '修' && st.target[i] === null && !st.done ? '<i class="bka">→？</i>' : '');
        } else badge.hidden = true;
      });
      $('#bkerase').disabled = st.sel < 0 || st.done || st.locked[st.sel] || (st.phase === 'link' && st.role[st.sel] !== '修');
      pal.hidden = st.phase !== 'role' || st.done;
      app.querySelectorAll('.bk-role').forEach(function (b) {
        // 文節を選んでいない間はタップで当てられないのでうすくする（disabled は使わない: 置くとタップも止まる。うすくてもおせる見た目に）
        var dim = st.sel < 0 || st.done || st.locked[st.sel];
        b.classList.toggle('dim', dim);
        b.setAttribute('aria-disabled', dim ? 'true' : 'false');
      });
      if (author) { $('#bksave').disabled = !(st.phase === 'link' && phaseComplete()); $('#bkrole').hidden = st.phase !== 'link'; }
      drawLinks();
    }

    // 係り線。同じ係り先（かつ出し手が同じ行）へ向かう線は共通レーンに束ねる（出し手ごとの垂線＋係り先へ矢じり1つ）。
    // 係り先の違う線は束ねない: まず行の下にレーンを取り、短い線ほど文節に近い浅いレーン（教科書の括弧どおり）。
    // 垂線が他の線の横線を突き抜けてしまう並びは行の上側へ回し、行をまたぐ線は行と行の間を通る。
    // 文節の辺には接続点を複数設ける: 同じ行間・同じ横位置の辺から出入りする垂線は辺の中でxをずらし、
    // 垂線どうしが重ならないようにする（入れ子の係り受けで同じ文節に線が出入りするときも別の点）。
    // それでも触れ合う並びだけ破線にする（線色は係り先ごと: 利用者より許可）。矢じりは係り先の辺を指す向き。
    var LANE0 = 12, LANE = 15;
    function drawLinks() {
      var wrap, rows = [], chip = [];
      function measure() {
        wrap = line.getBoundingClientRect(); rows = []; chip = [];
        prob.segs.forEach(function (s, i) {
          var r = chipEl(i).getBoundingClientRect();
          chip[i] = { x: r.left + r.width / 2 - wrap.left, top: r.top - wrap.top, bottom: r.bottom - wrap.top, w: r.width, ri: -1 };
          var top = Math.round(chip[i].top), row = rows.filter(function (x) { return Math.abs(x.top - top) < 4; })[0];
          if (!row) { row = { top: top, bottom: chip[i].bottom }; rows.push(row); }
          row.bottom = Math.max(row.bottom, chip[i].bottom);
        });
        rows.sort(function (a, b) { return a.top - b.top; });
        chip.forEach(function (c) { c.ri = rows.indexOf(rows.filter(function (x) { return Math.abs(x.top - Math.round(c.top)) < 4; })[0]); });
      }
      // 既定の余白に戻してから測る（前回の係り線用の余白が残っていると行の判定が狂う）
      line.style.gap = ''; line.style.paddingTop = ''; line.style.paddingBottom = '';
      measure();

      // 出し手の行と係り先が同じ線は1グループに束ねる
      var groups = [];
      prob.segs.forEach(function (s, i) {
        if (st.role[i] !== '修' || st.target[i] === null) return;
        var j = st.target[i], g = groups.filter(function (x) { return x.dst === j && chip[x.srcs[0]].ri === chip[i].ri; })[0];
        if (!g) { g = { dst: j, srcs: [] }; groups.push(g); }
        g.srcs.push(i);
      });
      groups.forEach(function (g) {
        g.dx = chip[g.dst].x;
        g.vxs = g.srcs.map(function (i) { return chip[i].x; });
        g.left = Math.min.apply(null, g.vxs.concat([g.dx])); g.right = Math.max.apply(null, g.vxs.concat([g.dx]));
        g.sri = chip[g.srcs[0]].ri; g.dri = chip[g.dst].ri;
        g.span = g.right - g.left;
        g.flag = false;
        // side: 'b' 行の下（既定） / 't' 行の上 / 'x' 行またぎ（行間のレーン）。gap = レーンが収まる行間の番号（行 i の下が i、上が i-1）
        if (g.sri === g.dri) { g.side = 'b'; g.gap = g.sri; }
        else { g.side = 'x'; g.gap = Math.min(g.sri, g.dri); }
      });
      if (!groups.length) { svg.innerHTML = ''; return; }

      // レーンの割り当て。gap g の中の順: 上の行の下レーン → またぎレーン → 下の行の上レーン
      var nb = rows.map(function () { return 0; }), nt = rows.map(function () { return 0; });
      var xc = rows.map(function () { return 0; });
      var placed = {}; // gap番号 → 置いた順のグループ
      function laneY(g) {
        if (g.side === 'b') return rows[g.sri].bottom + LANE0 + g.slot * LANE;
        if (g.side === 't') return rows[g.sri].top - LANE0 - g.slot * LANE;
        return rows[g.gap].bottom + LANE0 + (nb[g.gap] + g.slot) * LANE;
      }
      // g の垂線（出し手＋係り先への筋）。y0 < y1 にそろえる
      function verticals(g, y) {
        var v = [], e;
        if (g.side === 'b' || (g.side === 'x' && g.dri > g.sri)) {
          g.srcs.forEach(function (i) { v.push({ x: chip[i].x, y0: chip[i].bottom, y1: y }); });
          e = g.side === 'x' ? chip[g.dst].top : chip[g.dst].bottom;
        } else {
          g.srcs.forEach(function (i) { v.push({ x: chip[i].x, y0: y, y1: chip[i].top }); });
          e = g.side === 'x' ? chip[g.dst].bottom : chip[g.dst].top;
        }
        v.push({ x: g.dx, y0: Math.min(y, e), y1: Math.max(y, e) });
        return v;
      }
      // 垂線が横線を突き抜けるか（レーンの端＝線の合流点はOK、係り先のジョイント上を通る入れ子の係り受けもOKとして1px内側で見る）
      function crosses(vs, h, hy) {
        return vs.some(function (v) { return Math.abs(v.x - h.dx) > 2 && v.x >= h.left - 1 && v.x <= h.right + 1 && hy > v.y0 + 1 && hy < v.y1 - 1; });
      }
      // 垂線どうしの重なり（同じxで縦区間がかぶる）。文節の辺の端を共有する組は合流点として1本にするので衝突ではない
      function vHit(v, w) {
        return Math.abs(v.x - w.x) <= 2 && v.y0 < w.y1 - 1 && w.y0 < v.y1 - 1 &&
          Math.abs(v.y0 - w.y0) > 2 && Math.abs(v.y1 - w.y1) > 2;
      }
      // 置くと線が触れ合うか（突き抜け・重なり）
      function clash(g, y, h) {
        var vs = verticals(g, y), hv = verticals(h, h.laneY);
        return crosses(vs, h, h.laneY) || crosses(hv, g, y) ||
          vs.some(function (v) { return hv.some(function (w) { return vHit(v, w); }); }) ||
          (Math.abs(y - h.laneY) <= 1 && g.left < h.right && h.left < g.right);
      }
      function conflicts(g, y) {
        return (placed[g.gap] || []).some(function (h) { return clash(g, y, h); });
      }
      function put(g) { g.laneY = laneY(g); (placed[g.gap] = placed[g.gap] || []).push(g); }
      function tryBottom(g) { g.side = 'b'; g.gap = g.sri; g.slot = nb[g.sri]; var y = laneY(g); if (conflicts(g, y)) return false; nb[g.sri]++; put(g); return true; }
      function tryTop(g) { g.side = 't'; g.gap = g.sri - 1; g.slot = nt[g.sri]; var y = laneY(g); if (conflicts(g, y)) return false; nt[g.sri]++; put(g); return true; }

      var same = groups.filter(function (g) { return g.side !== 'x'; });
      var cross = groups.filter(function (g) { return g.side === 'x'; });
      same.sort(function (a, b) { return a.span - b.span; });
      same.forEach(function (g) { if (!tryBottom(g) && !tryTop(g)) { g.side = 'b'; g.gap = g.sri; g.slot = nb[g.sri]++; g.flag = true; put(g); } });
      cross.sort(function (a, b) { return a.span - b.span; });
      cross.forEach(function (g) {
        g.slot = xc[g.gap]; var y = laneY(g);
        if (conflicts(g, y)) g.flag = true; // またぎ線は回す先がない。触れ合う並びだけ破線に
        xc[g.gap]++; put(g);
        if (Math.abs(g.dri - g.sri) > 1) g.flag = true; // 行を2つ以上またぐ筋は途中の行を通ってしまう
      });

      // 行間・上下の余白をレーンの本数に合わせる（線が文節にかぶらないように）
      var rowGap = 46, padT = 0, padB = 30;
      for (var gi = 0; gi < rows.length - 1; gi++) {
        var need = LANE0 + (nb[gi] + xc[gi]) * LANE + nt[gi + 1] * LANE + LANE0 + 4;
        if (need > rowGap) rowGap = need;
      }
      if (nt[0]) padT = LANE0 + nt[0] * LANE + 4;
      if ((nb[rows.length - 1] + xc[rows.length - 1]) * LANE + LANE0 + 8 > padB) padB = (nb[rows.length - 1] + xc[rows.length - 1]) * LANE + LANE0 + 8;
      if (rowGap > 46) line.style.gap = rowGap + 'px 14px';
      if (padT) line.style.paddingTop = padT + 'px';
      if (padB > 30) line.style.paddingBottom = padB + 'px';
      void line.offsetHeight; // 余白を反映させてから測り直す
      measure();
      groups.forEach(function (g) { g.laneY = laneY(g); });

      // 垂線を接続点つきで組み立てる（edge: 't' 文節の上辺 / 'b' 下辺、cx: 相手側のx＝接続点の割り当て順づけ用）
      var stems = [];
      groups.forEach(function (g) {
        var y = g.laneY, up = g.side === 't' || (g.side === 'x' && g.dri < g.sri);
        g.srcs.forEach(function (i) {
          var e = up ? chip[i].top : chip[i].bottom;
          stems.push({ g: g, ci: i, edge: up ? 't' : 'b', x: chip[i].x, cx: chip[g.dst].x, y0: Math.min(e, y), y1: Math.max(e, y) });
        });
        var tipTop = g.side === 't' || (g.side === 'x' && g.dri > g.sri);
        var de = tipTop ? chip[g.dst].top : chip[g.dst].bottom;
        var mx = 0; g.srcs.forEach(function (i) { mx += chip[i].x; }); mx /= g.srcs.length;
        stems.push({ g: g, ci: g.dst, edge: tipTop ? 't' : 'b', dst: true, x: chip[g.dst].x, cx: mx, y0: Math.min(y, de), y1: Math.max(y, de) });
      });
      // 同じ行間（band）を同じ横位置の文節の辺から出入りする垂線は、辺の内側でxをずらして重複させない
      var bands = {};
      stems.forEach(function (s) {
        var band = s.edge === 'b' ? chip[s.ci].ri : chip[s.ci].ri - 1;
        var key = band + '|' + Math.round(chip[s.ci].x);
        (bands[key] = bands[key] || []).push(s);
      });
      Object.keys(bands).forEach(function (k) {
        var ss = bands[k];
        if (ss.length < 2) return;
        ss.sort(function (a, b) { return a.cx - b.cx || a.y0 - b.y0; });
        var w = chip[ss[0].ci].w - 24;
        var step = Math.min(20, w / (ss.length - 1)), x0 = ss[0].x - step * (ss.length - 1) / 2;
        ss.forEach(function (s, i) { s.x = x0 + i * step; });
      });
      // ずらした接続点で線区を確定し、実座標で最終確認（ここで触れ合う並びは破線に）
      groups.forEach(function (g) { g.left = Infinity; g.right = -Infinity; });
      stems.forEach(function (s) {
        var g = s.g;
        if (s.x < g.left) g.left = s.x;
        if (s.x > g.right) g.right = s.x;
        if (s.dst) g.dax = s.x;
      });
      function clashReal(g, h) {
        var vs = stems.filter(function (s) { return s.g === g; });
        var hv = stems.filter(function (s) { return s.g === h; });
        return vs.some(function (v) { return Math.abs(v.x - h.dax) > 2 && v.x >= h.left - 1 && v.x <= h.right + 1 && h.laneY > v.y0 + 1 && h.laneY < v.y1 - 1; }) ||
          hv.some(function (v) { return Math.abs(v.x - g.dax) > 2 && v.x >= g.left - 1 && v.x <= g.right + 1 && g.laneY > v.y0 + 1 && g.laneY < v.y1 - 1; }) ||
          vs.some(function (v) { return hv.some(function (w) { return vHit(v, w); }); }) ||
          (Math.abs(g.laneY - h.laneY) <= 1 && g.left < h.right && h.left < g.right);
      }
      Object.keys(placed).forEach(function (k) {
        placed[k].forEach(function (g) {
          placed[k].forEach(function (h) {
            if (g !== h && !g.flag && clashReal(g, h)) g.flag = true;
          });
        });
      });

      function arrow(x, y, dir) { var s = dir === 'up' ? 1 : -1; return 'M' + (x - 6) + ' ' + (y + 8 * s) + ' L' + x + ' ' + y + ' L' + (x + 6) + ' ' + (y + 8 * s) + ' Z'; }
      var out = [];
      groups.forEach(function (g, gi) {
        var cls = 'lk c' + (gi % 4 + 1) + (g.flag ? ' bad' : '');
        out.push('<path class="' + cls + '" d="M' + g.left + ' ' + g.laneY + ' L' + g.right + ' ' + g.laneY + '"/>');
      });
      stems.forEach(function (s) {
        var gi = groups.indexOf(s.g);
        var cls = 'lk c' + (gi % 4 + 1) + (s.g.flag ? ' bad' : '');
        out.push('<path class="' + cls + '" d="M' + s.x + ' ' + s.y0 + ' L' + s.x + ' ' + s.y1 + '"/>');
        if (s.dst) out.push('<path class="lkhead c' + (gi % 4 + 1) + (s.g.flag ? ' bad' : '') + '" d="' + arrow(s.x, s.edge === 't' ? chip[s.ci].top : chip[s.ci].bottom, s.edge === 't' ? 'down' : 'up') + '"/>');
      });
      svg.innerHTML = out.join('');
    }
    var onResize = function () { drawLinks(); };
    window.addEventListener('resize', onResize);
    cleanup.push(function () { window.removeEventListener('resize', onResize); });

    function phaseComplete() {
      if (st.phase === 'role') { for (var i = 0; i < n; i++) if (!st.role[i]) return false; return true; }
      for (var j = 0; j < n; j++) if (st.role[j] === '修' && st.target[j] === null) return false;
      return true;
    }
    function flashBad(i) {
      var el = chipEl(i); el.classList.add('flash-bad');
      var x = document.createElement('span'); x.className = 'badx'; x.textContent = '×'; el.appendChild(x);
      setTimeout(function () { el.classList.remove('flash-bad'); if (x.parentNode) x.remove(); }, 900);
    }
    // 段の入力がそろった時の判定。author では判定せず、そろえば次へ進む（当てた内容がそのまま答え）
    function judge() {
      if (author) { if (st.phase === 'role') goLink(); else paint(); return; }
      if (st.phase === 'role') {
        var wrong = [];
        prob.segs.forEach(function (s, i) { if (st.role[i] !== s.r) wrong.push(i); });
        if (!wrong.length) return goLink();
        st.errs.role += wrong.length; flashMark(false);
        if (++st.tries >= 2) return reveal(false);
        prob.segs.forEach(function (s, i) { if (wrong.indexOf(i) < 0) st.locked[i] = true; else { st.role[i] = null; flashBad(i); } });
        st.sel = -1;
        say(K('× の ところを なおしてね'), 'err');
        paint();
      } else {
        var wrongL = [];
        prob.segs.forEach(function (s, i) { if (s.r === '修' && st.target[i] !== s.m - 1) wrongL.push(i); }); // st.target は0始まり、s.m は1始まりの係り先番号
        if (!wrongL.length) return finishProblem();
        st.errs.link += wrongL.length; flashMark(false);
        if (++st.tries >= 2) return reveal(false);
        wrongL.forEach(function (i) { st.target[i] = null; flashBad(i); });
        st.sel = -1; st.picking = false;
        say(K('× の せんを なおしてね'), 'err');
        paint();
      }
    }
    function goLink() {
      prob.segs.forEach(function (s, i) { if (!author) st.locked[i] = true; });
      st.sel = -1; st.picking = false;
      if (!needLinks()) return finishProblem();
      st.phase = 'link'; st.tries = 0;
      flashMark(true);
      say(K('しゅうしょくご が くわしくする ことばを つないで'));
      paint();
    }
    // 答えを見せる。役割の段で見せたら係り先の段へ進み、係り先の段なら終える
    function reveal(skipped) {
      st.revealed = true;
      if (skipped) S.session.skipped[prob.id] = true;
      if (st.phase === 'role') {
        prob.segs.forEach(function (s, i) { st.role[i] = s.r; if (!author) st.locked[i] = true; });
        st.sel = -1; st.picking = false;
        if (!needLinks()) return finishProblem();
        st.phase = 'link'; st.tries = 0;
        say(K('やくわりの こたえ。つぎは しゅうしょくごの つながりを しよう'), 'err');
        paint();
      } else {
        prob.segs.forEach(function (s, i) { if (s.r === '修') st.target[i] = s.m - 1; });
        st.sel = -1; st.picking = false;
        finishProblem();
      }
    }
    function finishProblem() {
      if (author) { st.sel = -1; st.picking = false; paint(); return; } // 登録ボタンを押すまでは直せる
      if (st.done) return;
      st.done = true; st.sel = -1; st.picking = false;
      var ok = !st.revealed;
      S.session.results[prob.id] = ok;
      Sched.answerBunkai(S.p, prob.id, ok, { role: st.errs.role, link: st.errs.link }, nowMs());
      commit();
      if (ok) { prob.segs.forEach(function (s, i) { st.locked[i] = true; }); say('✓ せいかい！', 'good'); flashMark(true); }
      else say(K('こたえを みよう'), 'err');
      paint();
      $('#bknextrow').innerHTML = '<button type="button" class="big primary" id="bknext">つぎへ</button>';
      var moved = false, go = function () { if (!moved) { moved = true; S.session.i++; nextItem(); } };
      on('#bknext', go);
      $('#bknext').focus();
      setTimeout(function () { if (!moved && document.body.contains($('#bknext'))) go(); }, ok ? 1500 : 3200);
    }

    // ---- 操作（おすだけ。ドラッグは使わない: 利用者の指定）----
    prob.segs.forEach(function (s, i) {
      chipEl(i).addEventListener('click', function () {
        if (st.done) return;
        if (st.phase === 'link') {
          if (st.picking && i !== st.sel) { st.target[st.sel] = i; st.picking = false; st.sel = -1; say(K('つぎの しゅうしょくごを おそう')); paint(); if (phaseComplete()) judge(); return; }
          if (st.role[i] !== '修') { st.sel = -1; st.picking = false; paint(); return; }
          st.picking = i === st.sel ? !st.picking : true;
          st.sel = i;
          say(st.picking ? '『' + plain(s.t) + '』が くわしくする ことばを おそう' : K('しゅうしょくご が くわしくする ことばを つないで'));
          paint();
          return;
        }
        if (st.locked[i]) return;
        st.sel = i === st.sel ? -1 : i;
        say(st.sel >= 0 ? '『' + plain(s.t) + '』の やくわりを えらぼう' : K('ことばを おして、やくわりを えらぼう'));
        paint();
      });
    });
    // 役割パレット: おしたら選択中の文節に当てる
    app.querySelectorAll('.bk-role').forEach(function (b) {
      b.addEventListener('click', function () {
        if (st.sel < 0 || st.done || st.locked[st.sel] || st.phase !== 'role') return;
        var i = st.sel;
        if (st.role[i] === '修' && b.dataset.r !== '修') st.target[i] = null; // 修飾語以外に変えたら自分の線を消す
        st.role[i] = b.dataset.r;
        say(K('ことばを おして、やくわりを えらぼう'));
        paint();
        if (phaseComplete()) judge();
      });
    });
    $('#bkerase').addEventListener('click', function () {
      if (st.sel < 0 || st.done || st.locked[st.sel]) return;
      var i = st.sel;
      if (st.phase === 'role') st.role[i] = null;
      else if (st.role[i] === '修') st.target[i] = null;
      st.picking = false;
      say(st.phase === 'role' ? K('ことばを おして、やくわりを えらぼう') : K('つぎの しゅうしょくごを おそう'));
      paint();
    });
    if (author) {
      say('ぶんせつを おして、やくわりを つけよう');
      $('#bkrole').addEventListener('click', function () { st.phase = 'role'; st.sel = -1; st.picking = false; say('ぶんせつを おして、やくわりを つけよう'); paint(); });
      $('#bksave').addEventListener('click', function () {
        if (st.phase !== 'link' || !phaseComplete()) return;
        var ans = { id: 'c' + Date.now().toString(36), segs: prob.segs.map(function (s, i) { return { t: s.t, r: st.role[i], m: st.target[i] === null ? 0 : st.target[i] + 1 }; }) };
        if (opts.onSave) opts.onSave(ans);
      });
    } else {
      say(K('ことばを おして、やくわりを えらぼう'));
      $('#bkidk').addEventListener('click', function () { if (!st.done) reveal(true); });
    }
    paint();
  }

  // ぶんかいを最後まで終えた時: 文ごとの でき・まちがい・わからない を一覧で（選ぶ漢字のチェックはないので別画面）
  function bunkaiDone() {
    var s = S.session;
    var nSkip = s.items.filter(function (p) { return s.skipped[p.id]; }).length;
    Sched.finishSession(S.p, s.startedAt, s.items.length - nSkip, 'bunkai');
    Platform.save(S.p);
    flush();
    app.innerHTML =
      '<main class="done wide"><p class="done-big">おわり！ ' + s.items.length + K('[問|もん] やったよ</p>') +
      (nSkip ? '<p class="hint">' + K('「わからない」の ') + nSkip + K('[問|もん]は、[木|き]には [入|はい]らないよ') + '</p>' : '') +
      '<ul class="endlist bunkai">' + s.items.map(function (p) {
        var ok = s.results[p.id];
        return '<li><span class="er ' + (ok ? 'good' : 'again') + '">' + (ok ? '○ できた' : s.skipped[p.id] ? K('？ わからない') : '× まちがい') + '</span> <span class="bs">' + rubyText(bunkaiSentence(p)) + '</span></li>';
      }).join('') + '</ul>' +
      '<button class="big primary" id="menu">メニューへ</button></main>';
    on('#menu', menu);
  }

  // ================= せつめい文の くみたて（その他画面から入る。設計書 §27）====================
  // 1回1文章（利用者の指定）。①段落番号 → ②中の切れ目 → ③文さがし（a はじめ → b 中の段落ごと → c いちばん つたえたい こと）。
  // 各段は「こたえあわせ」で判定。1回目の失敗は まちがいだけ消して正解は残す（ロック）、2回目か「わからない」で答えを出す（ぶんかいと同じ約束）
  var SM_ASK = {
    toi: 'はじめで、といかけている[文|ぶん]を おそう',
    wadai: 'はじめで、[何|なに]について [書|か]くのかを しめしている[文|ぶん]を おそう',
    kangae: 'はじめで、[書|か]いた[人|ひと]が いちばん つたえたい [考|かんが]えの [文|ぶん]を おそう',
    kotae: '[中|なか]の [段|だん][落|らく]ごとに、といの こたえに なる[文|ぶん]を 1つずつ おそう',
    rei: '[中|なか]の [段|だん][落|らく]ごとに、れいの まん[中|なか]に なる[文|ぶん]を 1つずつ おそう',
    wake: '[中|なか]の [段|だん][落|らく]ごとに、[考|かんが]えの わけを [書|か]いた[文|ぶん]を 1つずつ おそう',
    c: '[文|ぶん][章|しょう]ぜんたいで いちばん つたえたい ことが [書|か]いてある[文|ぶん]を ぜんぶ おそう'
  };
  var SM_PART = { h: 'はじめ', m: '[中|なか]', o: 'おわり' };
  function setsumeiCard(t) {
    document.body.classList.add('sm-screen');
    cleanup.push(function () { document.body.classList.remove('sm-screen'); });
    var n = t.paras.length, cols = [], firstCol = []; // firstCol[段落] = その段落の始まりの行の番号
    t.paras.forEach(function (p, pi) {
      Setsumei.layout(p).forEach(function (c) { if (c.first) firstCol[pi] = cols.length; cols.push({ p: pi, first: c.first, items: c.items }); });
    });
    var partOf = function (pi, cut) { return pi < cut[0] ? 'h' : pi < cut[1] ? 'm' : 'o'; }; // pi は0から、cut は段落数
    var st = {
      step: 1, sub: 'a', tries: 0, done: false, revealed: false, errs: [0, 0, 0], wrong: false,
      num: {}, lockNum: {},          // ① 行の番号 → つけた番号
      cuts: [], lockCut: {},         // ② 選んだ切れ目（段落 g の後ろ = g、1から n-1）
      pick: [], lockPick: {}         // ③ 選んだ文 'p.s'（1から）
    };
    function setsMid() { return st.step >= 2 && st.cuts.length === 2 ? st.cuts.slice().sort(function (a, b) { return a - b; }) : null; }

    app.innerHTML =
      '<header class="bar"><button class="back" id="back">やめる</button><span class="prog">' + rubyText(t.title) + '</span><span class="sm-step" id="smstep"></span></header>' +
      '<main class="sm">' +
      '<div class="sm-text" id="smtext">' + t.paras.map(function (p, pi) {
        return (pi ? '<button type="button" class="sm-gap" data-g="' + pi + '" aria-label="' + pi + 'と' + (pi + 1) + 'の あいだ" tabindex="-1"></button>' : '') +
          '<div class="sm-para" data-p="' + pi + '"><div class="sm-cols">' +
          cols.map(function (c, ci) {
            if (c.p !== pi) return '';
            return '<div class="sm-col" data-c="' + ci + '"><span class="sm-num"></span><span class="sm-body">' + (c.first ? '<span class="sm-ind">　</span>' : '') + c.items.map(function (it) {
              return '<span class="sm-ch" data-s="' + (pi + 1) + '.' + (it.si + 1) + '">' + (it.rt ? '<ruby>' + esc(it.t) + '<rt>' + esc(it.rt) + '</rt></ruby>' : esc(it.t)) + '</span>';
            }).join('') + '</span></div>';
          }).join('') + '</div><div class="sm-lab"></div></div>';
      }).join('') + '</div>' +
      '<p class="sm-ask" id="smask" aria-live="polite"></p>' +
      '<div class="sm-tools"><button type="button" class="btn-mada" id="smidk">わからない（こたえを 見る）</button>' +
      '<button type="button" class="big primary" id="smcheck">こたえあわせ</button></div>' +
      '</main>';
    on('#back', quit);
    var text = $('#smtext'), ask = $('#smask');
    function say(s, cls) { ask.innerHTML = s; ask.className = 'sm-ask' + (cls ? ' ' + cls : ''); }
    function askText() {
      if (st.step === 1) return K('[段|だん][落|らく]の はじまりの [行|ぎょう]を おして、[番|ばん][号|ごう]を つけよう（もう[一|いち][度|ど] おすと [消|き]える）');
      if (st.step === 2) return K('「[中|なか]」は どこから どこまで？ [段|だん][落|らく]の あいだを 2つ おそう');
      return K(st.sub === 'a' ? SM_ASK[t.a.k] : st.sub === 'b' ? SM_ASK[t.b.k] : SM_ASK.c);
    }
    function subGroups() { return st.sub === 'a' ? t.a.g : st.sub === 'b' ? t.b.g : t.c.g; }

    function paint() {
      $('#smstep').textContent = st.step === 3 ? '3 ' + K('[文|ぶん]を さがす') + '（' + ({ a: 1, b: 2, c: 3 })[st.sub] + '/3）' : st.step === 1 ? '1 ' + K('[番|ばん][号|ごう]') : '2 ' + K('[切|き]れ[目|め]');
      text.classList.toggle('s1', st.step === 1);
      // ① 番号
      text.querySelectorAll('.sm-col').forEach(function (el) {
        var ci = +el.dataset.c, v = st.num[ci];
        var num = el.querySelector('.sm-num');
        num.textContent = v ? String(v) : '';
        el.classList.toggle('numbered', !!v);
        el.classList.toggle('locked', !!st.lockNum[ci]);
      });
      // ② 切れ目と部分のラベル
      var mid = setsMid();
      text.querySelectorAll('.sm-gap').forEach(function (g) {
        var on = st.cuts.indexOf(+g.dataset.g) >= 0;
        g.classList.toggle('on', on); g.classList.toggle('locked', !!st.lockCut[g.dataset.g]);
        g.tabIndex = st.step === 2 && !st.done ? 0 : -1;
      });
      text.querySelectorAll('.sm-para').forEach(function (el) {
        var pi = +el.dataset.p, part = mid ? partOf(pi, mid) : '';
        el.dataset.part = part;
        el.querySelector('.sm-lab').innerHTML = part ? K(SM_PART[part]) : '';
      });
      // ③ 選んだ文
      text.querySelectorAll('.sm-ch').forEach(function (el) {
        var s = el.dataset.s;
        el.classList.toggle('sm-on', st.step === 3 && st.pick.indexOf(s) >= 0);
      });
      text.classList.toggle('s3', st.step === 3);
      $('#smcheck').disabled = st.done || (st.step === 2 && st.cuts.length !== 2) ||
        (st.step === 1 && !Object.keys(st.num).length) || (st.step === 3 && !st.pick.length);
      $('#smidk').disabled = st.done;
    }

    // ---- 操作（おすだけ）----
    text.addEventListener('click', function (ev) {
      if (st.done || st.wait) return;
      var gap = ev.target.closest('.sm-gap');
      if (st.step === 2) {
        if (!gap) return;
        var g = +gap.dataset.g, i = st.cuts.indexOf(g);
        if (st.lockCut[g]) return;
        if (i >= 0) st.cuts.splice(i, 1);
        else if (st.cuts.length >= 2) { say(K('[切|き]れ[目|め]は 2つ。[消|け]したい [切|き]れ[目|め]を もう[一|いち][度|ど] おしてね'), 'err'); return; }
        else st.cuts.push(g);
        say(askText()); paint(); return;
      }
      if (st.step === 1) {
        var col = ev.target.closest('.sm-col');
        if (!col) return;
        var ci = +col.dataset.c;
        if (st.lockNum[ci]) return;
        if (st.num[ci]) delete st.num[ci];
        else {
          // 押した順に番号。消して空いた番号があれば、いちばん小さい空きから入れる
          var used = {}, k = 1;
          for (var c in st.num) used[st.num[c]] = 1;
          while (used[k]) k++;
          st.num[ci] = k;
        }
        say(askText()); paint(); return;
      }
      var ch = ev.target.closest('.sm-ch');
      if (!ch) return;
      var s = ch.dataset.s, pi = +s.split('.')[0] - 1, mid = setsMid() || [t.cut[0], t.cut[1]];
      if (st.lockPick[s]) return;
      var at = st.pick.indexOf(s);
      if (at >= 0) { st.pick.splice(at, 1); say(askText()); paint(); return; }
      if (st.sub === 'a') {
        if (partOf(pi, t.cut) !== 'h') { say(K('はじめの [中|なか]から えらぼう'), 'err'); return; }
        st.pick = st.pick.filter(function (x) { return st.lockPick[x]; });
        if (st.pick.length) return;
      } else if (st.sub === 'b') {
        if (partOf(pi, t.cut) !== 'm') { say(K('[中|なか]の [段|だん][落|らく]から えらぼう'), 'err'); return; }
        // 1つの段落に1つ: 同じ段落の前の選択と入れかえる
        var locked = st.pick.some(function (x) { return x.split('.')[0] === s.split('.')[0] && st.lockPick[x]; });
        if (locked) return;
        st.pick = st.pick.filter(function (x) { return x.split('.')[0] !== s.split('.')[0]; });
      }
      st.pick.push(s);
      say(askText()); paint();
    });
    text.addEventListener('keydown', function (ev) { if ((ev.key === 'Enter' || ev.key === ' ') && ev.target.classList.contains('sm-gap')) { ev.preventDefault(); ev.target.click(); } });

    // ---- 判定 ----
    function judge() {
      var ok;
      if (st.step === 1) {
        // 番号のついた行 = 段落の始まり、かつ 段落の順の番号
        ok = Object.keys(st.num).length === n && firstCol.every(function (ci, pi) { return st.num[ci] === pi + 1; });
        if (!ok) firstCol.forEach(function (ci, pi) { if (st.num[ci] === pi + 1) st.lockNum[ci] = true; });
      } else if (st.step === 2) {
        ok = st.cuts.indexOf(t.cut[0]) >= 0 && st.cuts.indexOf(t.cut[1]) >= 0;
        if (!ok) st.cuts.forEach(function (g) { if (g === t.cut[0] || g === t.cut[1]) st.lockCut[g] = true; });
      } else {
        var gs = subGroups();
        ok = Setsumei.matchGroups(gs, st.pick);
        if (!ok) st.pick.forEach(function (r) { if (gs.some(function (g) { return g.indexOf(r) >= 0; })) st.lockPick[r] = true; });
      }
      if (ok) return next(false);
      st.errs[st.step - 1]++; st.wrong = true; flashMark(false);
      if (++st.tries >= 2) return reveal(false);
      // まちがいだけ消す
      if (st.step === 1) { for (var c in st.num) if (!st.lockNum[c]) delete st.num[c]; }
      else if (st.step === 2) st.cuts = st.cuts.filter(function (g) { return st.lockCut[g]; });
      else st.pick = st.pick.filter(function (r) { return st.lockPick[r]; });
      say(K('のこったのは あっているよ。もう[一|いち][度|ど]'), 'err');
      paint();
    }
    function reveal(skipped) {
      if (skipped) st.skipped = true;
      st.revealed = true;
      if (st.step === 1) { st.num = {}; firstCol.forEach(function (ci, pi) { st.num[ci] = pi + 1; st.lockNum[ci] = true; }); }
      else if (st.step === 2) { st.cuts = [t.cut[0], t.cut[1]]; st.lockCut = {}; st.lockCut[t.cut[0]] = st.lockCut[t.cut[1]] = true; }
      else { st.pick = subGroups().map(function (g) { return g[0]; }); }
      next(true);
    }
    // 段を進める。答えを見せた時は「つぎへ」を押すまで そのまま見せる
    function next(shown) {
      var go = function () {
        st.wait = false; st.tries = 0;
        if (st.step === 3) {
          if (st.sub === 'c') return finish();
          st.sub = st.sub === 'a' ? 'b' : 'c'; st.pick = []; st.lockPick = {};
        } else st.step++;
        say(askText()); paint();
        $('#smcheck').textContent = 'こたえあわせ';
      };
      st.wait = true;
      paint();
      $('#smcheck').disabled = false;
      if (shown) {
        say(K('こたえを [見|み]よう。[見|み]たら 「つぎへ」'), 'err');
        $('#smcheck').textContent = 'つぎへ';
        $('#smcheck').onclick = function () { $('#smcheck').onclick = null; go(); };
        $('#smcheck').disabled = false; $('#smidk').disabled = true;
      } else {
        say('✓ せいかい！', 'good'); flashMark(true);
        $('#smcheck').disabled = true;
        setTimeout(function () { if (document.body.contains(text)) go(); }, 900);
      }
    }
    function finish() {
      st.done = true;
      var ok = !st.wrong;
      S.session.results[t.id] = { ok: ok, errs: st.errs.slice() };
      if (st.skipped) S.session.skipped[t.id] = true;
      Sched.answerSetsumei(S.p, t.id, ok, st.errs, nowMs());
      commit();
      S.session.i++; nextItem();
    }
    $('#smcheck').addEventListener('click', function () { if (!st.done && !st.wait) judge(); });
    $('#smidk').addEventListener('click', function () { if (!st.done && !st.wait) { st.errs[st.step - 1]++; st.wrong = true; reveal(true); } });
    say(askText());
    paint();
  }
  function setsumeiDone() {
    var s = S.session, t = s.items[0], r = s.results[t.id] || { ok: false, errs: [0, 0, 0] };
    // 1文章 = 3段（番号・切れ目・文さがし）なので 木には3問ぶんとして数える。「わからない」を押した文章は数えない
    Sched.finishSession(S.p, s.startedAt, s.skipped[t.id] ? 0 : 3, 'setsumei');
    Platform.save(S.p);
    flush();
    var mark = function (e) { return e ? '<span class="er again">× ' + e + K('[回|かい] まちがい') + '</span>' : '<span class="er good">○</span>'; };
    app.innerHTML =
      '<main class="done wide"><p class="done-big">おわり！ 「' + rubyText(t.title) + '」</p>' +
      (s.skipped[t.id] ? '<p class="hint">' + K('「わからない」を おした [文|ぶん][章|しょう]は、[木|き]には [入|はい]らないよ') + '</p>' : '') +
      '<ul class="endlist">' +
      '<li>' + K('1 [段|だん][落|らく]の [番|ばん][号|ごう] ') + mark(r.errs[0]) + '</li>' +
      '<li>' + K('2 [中|なか]の [切|き]れ[目|め] ') + mark(r.errs[1]) + '</li>' +
      '<li>' + K('3 [文|ぶん]を さがす ') + mark(r.errs[2]) + '</li></ul>' +
      '<p><button class="big" id="again">' + K('つぎの [文|ぶん][章|しょう]') + '</button></p>' +
      '<button class="big primary" id="menu">メニューへ</button></main>';
    on('#menu', menu);
    on('#again', function () { startSession('setsumei', Sched.setsumeiPick(KANZI_SETSUMEI, S.p)); });
  }

  // 最後まで終えた時: 学習を記録（読む・書くなら木も育つ）し、出た字の一覧とチェックを出す
  function sessionDone() {
    var s = S.session;
    if (s.kind === 'bunkai') return bunkaiDone();
    if (s.kind === 'setsumei') return setsumeiDone();
    var graded = s.kind === 'read' || s.kind === 'write';
    // 読む・書くの「わからない」以外の問題数が成長対象。カードは集計だけ残す。
    var nSkip = s.items.filter(function (c) { return s.skipped[c]; }).length;
    Sched.finishSession(S.p, s.startedAt, s.items.length - nSkip, s.kind);
    Platform.save(S.p);
    flush();
    app.innerHTML =
      '<main class="done wide"><p class="done-big">おわり！ ' + s.items.length + K('[問|もん] やったよ</p>') +
      (nSkip ? '<p class="hint">' + K('「わからない」の ') + nSkip + K('[問|もん]は、[木|き]には [入|はい]らないよ') + '</p>' : '') +
      K('<p class="hint">チェックを はずすと、[選|えら]んだ[漢|かん][字|じ]から はずれるよ</p>') +
      '<ul class="endlist">' + s.items.map(function (c) {
        var r = s.results[c];
        return '<li><label><input type="checkbox" data-c="' + esc(c) + '"' + (Sched.isSel(S.p, c) ? ' checked' : '') + '>' +
          '<span class="ec">' + esc(c) + '</span>' + (graded ? '<span class="er ' + (r ? 'good' : 'again') + '">' + (r ? '○ できた' : s.skipped[c] ? K('？ わからない') : '× まちがい') + '</span>' : '') + '</label></li>';
      }).join('') + '</ul>' +
      '<button class="big primary" id="menu">メニューへ</button></main>';
    app.querySelectorAll('.endlist input').forEach(function (cb) {
      cb.addEventListener('change', function () { Sched.setSel(S.p, cb.dataset.c, cb.checked, nowMs()); commit(); });
    });
    on('#menu', menu);
  }

  // ================= 先生用（設計書 §5・§13。担当学級だけ。子どもごとの記録は先生画面にだけ出す）
  var ALL_GRADES = [1, 2, 3, 4, 5, 6];
  var ALL_TABS = ['h', 'k', 1, 2, 3, 4, 5, 6]; // 見せる学年の選択肢（ひらがな・カタカナ・1〜6年）
  // 学級キー「学年-組」を「3年1組」の形に
  function klassLabel(k) { var m = String(k).match(/^([1-6])-(.+)$/); return m ? m[1] + '年' + m[2] + (/組$/.test(m[2]) ? '' : '組') : String(k); }
  function dateLabel(ms) {
    if (!ms) return '—';
    var d = new Date(ms), days = Math.floor((Date.now() - ms) / 86400000);
    return (d.getMonth() + 1) + '/' + d.getDate() + (days <= 0 ? '（きょう）' : days <= 6 ? '（' + days + '日前）' : '');
  }
  // ---- 過年度データ（先生画面のいちばん下の区画。年度末に「残す」を押すと 名簿・進捗が年度つきのシートに写される）
  function schoolYear(now) { var d = now || new Date(); return d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1; }
  // 年度の欄の初めの値：4〜6月で 前の年度をまだ残していなければ 前の年度（3月に押し忘れた時のため）。ほかは今年度
  function archDefaultYear(years, now) {
    var m = (now || new Date()).getMonth(), y = schoolYear(now);
    return m >= 3 && m <= 5 && !years.some(function (x) { return String(x.year) === String(y - 1); }) ? y - 1 : y;
  }
  function loadArch() {
    var el = $('#arch');
    if (!el) return;
    // 残した年度の一覧・各年度の集計は控えておき、タブ切り替え・先生画面の再描画では読み直さない（§16「0往復」）
    if (S.arch) renderArch(el, S.arch);
    else Platform.archiveYears().then(function (years) { S.arch = years; renderArch(el, years); }, function () { el.innerHTML = '<p class="hint">よめませんでした。</p>'; });
  }
  function renderArch(el, years) {
    el.innerHTML = '<p class="hint">年度の終わりに「残す」を押すと、いまの名簿と進捗が「名簿2025」「進捗2025」のような別シートに写されます（いまのシートはそのまま残ります）。残した年度ごとに、自分のクラスで まちがいの おおかった字が見られます。</p>' +
      '<p><label>年度 <input id="arch-year" size="6" maxlength="4" inputmode="numeric" value="' + archDefaultYear(years) + '"></label> <button id="arch-save">この年度のデータを 残す</button> <span id="arch-msg" class="hint" aria-live="polite"></span></p>' +
      (years.length ? '<nav class="tabs t" id="arch-tabs">' + years.map(function (y) { return '<button class="atab" role="tab" data-y="' + y.year + '" aria-selected="false">' + y.year + '年度</button>'; }).join('') + '</nav><div id="arch-body"></div>' : '<p>まだ 過年度のデータは ありません。</p>');
    $('#arch-save').addEventListener('click', function () {
      setMsg($('#arch-msg'), '残しています…');
      var year = $('#arch-year').value.trim();
      Platform.archiveSave(year).then(function () { S.arch = null; S.archV = {}; S.archY = String(year); loadArch(); }, function (e) { $('#arch-msg').textContent = (e && e.message) || '残せませんでした'; });
    });
    el.querySelectorAll('.atab').forEach(function (b) { b.addEventListener('click', function () { showArchYear(b.dataset.y); }); });
    if (years.length) showArchYear(years.some(function (y) { return y.year === S.archY; }) ? S.archY : years[years.length - 1].year);
  }
  // 消した記録 { year, at, count, by } を1行で読める文にする（先生だけが見るのでプレーンな日本語）
  function anonLogText(l) {
    var d = new Date(l.at);
    var when = isNaN(d) ? String(l.at) : d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日';
    return when + '・' + l.count + '人分・' + l.by;
  }
  function showArchYear(year) {
    var body = $('#arch-body');
    if (!body) return;
    body.parentNode.querySelectorAll('.atab').forEach(function (b) { b.setAttribute('aria-selected', String(b.dataset.y === String(year))); });
    S.archY = String(year);
    var show = function (v) {
      // 「まとめて消す」は消す年度名の入力で確定する（入力する語はサーバーが返す anonWord）。消すと もどせないため注意色で出す
      // 使えるのは その年度の全学級を担当する先生だけ（canAnonymize。担当外の先生には案内だけ出す）
      var anon = v.anonymized
        ? '<span class="hint">' + year + '年度の メール・名前は 消してあります。' + (v.anonLog ? ' 消した記録: ' + esc(anonLogText(v.anonLog)) : '') + '</span>'
        : !v.canAnonymize
          ? '<span class="hint">メール・名前をまとめて消せるのは、' + year + '年度の 全学級を 担当する先生だけです' + (v.remaining ? '（まだ 消えていない行が ' + v.remaining + '）' : '') + '。</span>'
          : '<label for="arch-word">「' + esc(v.anonWord) + '」と 入力してください</label> <input id="arch-word" size="10" autocomplete="off"> ' +
            '<button id="arch-anon" class="btn-danger" disabled>' + year + '年度の メール・名前をまとめて消す</button>' +
            (v.remaining ? ' <span class="hint">前回は 途中で止まりました（メールが残る行: ' + v.remaining + '）。続きを消せます。</span>' : '') +
            ' <span class="hint">消すと もどせません（学年・組・番号・答えの記録は残ります）。説明文を書く の作品は、メールと 本文の2行目（名前の行）を消します。本文のほかの所や コメントに書かれた名前は 消えません</span>';
      body.innerHTML = v.classes.map(function (cl) {
        return '<h3>' + esc(klassLabel(cl.klass)) + '（' + cl.students + '人・おぼえた字 ' + cl.learned + '字）</h3>' +
          (cl.missTop.length ? '<ol class="hard">' + cl.missTop.map(function (x) { return '<li><span class="hc">' + esc(x.c) + '</span>' + x.s + '人中 ' + x.b + '人（' + Math.round(x.r * 100) + '%）</li>'; }).join('') + '</ol>' : '<p>まちがいのデータは ありません。</p>');
      }).join('') +
      '<p>' + anon + ' <span id="arch-msg2" class="hint" aria-live="polite"></span></p>' +
      '<p class="hint">なお、スプレッドシートの版履歴（変更履歴）には 消す前の値が残ります。</p>';
      var btn = $('#arch-anon'), wi = $('#arch-word');
      if (btn && wi) {
        wi.addEventListener('input', function () { btn.disabled = wi.value.trim() !== String(v.anonWord); });
        btn.addEventListener('click', function () {
          setMsg($('#arch-msg2'), '消しています…');
          Platform.archiveAnonymize(year, wi.value.trim()).then(function (r) {
            delete S.archV[year]; // 消した年度だけ控えを捨てて読み直す（一覧の消去済み表示も新しい値にする）
            // 残っている行があれば消去済みにしない（サーバーの remaining を見る。未完なら再開の案内が出る）
            if (S.arch) S.arch.forEach(function (y) { if (y.year === String(year)) y.anonymized = !!(r && r.remaining === 0); });
            showArchYear(year);
          }, function () { $('#arch-msg2').textContent = '消せませんでした'; });
        });
      }
    };
    if (S.archV[year]) { show(S.archV[year]); return; }
    body.innerHTML = '<p class="hint">よみこみ中<span class="ldots" aria-hidden="true"></span></p>';
    Platform.archiveView(year).then(function (v) { S.archV[year] = v; show(v); }, function (e) { body.innerHTML = '<p class="hint">' + esc((e && e.message) || 'よめませんでした') + '</p>'; });
  }
  // 先生画面のデータは学級ごとに1回の通信で読み、学年タブの切り替えでは読み直さない（reuse）。
  // 学級を変えた時・おためしから戻った時は読み直す
  function teacher(klass, tgrade, reuse) {
    clearScreen();
    klass = klass || S.klass || (S.info.classes || [])[0] || '';
    S.klass = klass;
    app.innerHTML = '<header class="top t">' + titleHtml('先生用') + '<p class="sub">' + esc(klassLabel(klass)) + (S.info.demo ? '（架空のデータ）' : '') + '</p>' +
      '<button class="try" id="show">書き順を 大きく見せる</button><button class="try" id="try">児童画面を ためす</button></header><main class="teacher"><p>よみこみ中<span class="ldots" aria-hidden="true"></span></p></main>';
    on('#try', function () { startTrial(klass); });
    on('#show', function () { showPick(); });
    if (!klass) {
      $('#try').hidden = true;
      $('.teacher').innerHTML = '<section><h2>担当の学級がありません</h2><p>スプレッドシートの「教師」シートに、あなたのメールアドレスと 学年・組 を入れてください（1人で何行でも。組を空けると その学年の全学級）。「書き順を 大きく見せる」は使えます。</p></section>';
      return;
    }
    var cached = reuse && S.view && S.view.klass === klass;
    // 読み込み中に「書き順を 大きく見せる」などへ移ったら、届いたデータで その画面を上書きしない（読んだデータは使えるように残す）
    var alive = true; cleanup.push(function () { alive = false; });
    (cached ? Promise.resolve(S.view) : Platform.teacherView(klass)).then(function (view) {
      view.klass = klass; view.pointers = view.pointers || {}; S.view = view;
      view.gates = Sched.normGates(view.gates);
      if (!alive) return;
      var kids = view.students || [], tests = Sched.normTests(view.tests !== undefined ? view.tests : view.test), st = view.stats || { students: 0, perChar: {} };
      // view.grades は見せるタブ全部（かなを含む）。学年タブ・進度・出題順は漢字の学年だけ
      var shown = view.grades, grades = shown.filter(function (g) { return !isKana(g); }).map(Number), pointers = view.pointers;
      tgrade = tgrade && grades.indexOf(tgrade) >= 0 ? tgrade : Math.max.apply(null, grades);
      (function () {
        var order = orderOf(tgrade), pointer = pointers[tgrade] || 0, isTop = tgrade === Math.max.apply(null, grades);
        var classes = (S.info.classes || []).length > 1 ? '<p><label>学級 <select id="klass">' + S.info.classes.map(function (k) { return '<option value="' + esc(k) + '"' + (k === klass ? ' selected' : '') + '>' + esc(klassLabel(k)) + '</option>'; }).join('') + '</select></label></p>' : '';
        // 子どもごとの記録は たたむ（利用者の指定）。見出しに 人数だけ出す
        var kidsHtml = '<details class="tset kids-fold" id="d-kids"' + (S.open['d-kids'] !== false ? ' open' : '') + '><summary><span class="ts-title">子どもごとの記録</span><span class="ts-now">' + kids.length + '人</span></summary><div class="ts-body"><p class="hint">この画面だけに出します（児童の画面には出しません）。「終えた回」は よむ・かく・カード・ぶんかいを最後までやった回数、「おぼえた字」は よむで続けて正解して箱3以上になった字の数、「テスト練習」は れんしゅうプリントの 直近2週間の平均点（丸つけした回数。ヒントありの回は平均に入れず、回数だけ別に出す）。</p>' +
          (kids.length ? '<div class="kids-wrap"><table class="kids"><thead><tr><th>番号</th><th>名前</th><th>最後に使った日</th><th>終えた回（問題数）</th><th>おぼえた字</th><th>テスト練習（2週間）</th><th>まちがいの多い字</th></tr></thead><tbody>' +
            kids.map(function (k) {
              var idle = !k.last || (Date.now() - k.last) > 7 * 86400000;
              return '<tr' + (idle ? ' class="idle"' : '') + '><td>' + esc(k.no) + '</td><td>' + esc(k.name) + '</td><td>' + (idle ? '▲ ' : '') + esc(dateLabel(k.last)) + '</td>' +
                '<td>' + k.sessions + '（' + k.items + '）</td><td>' + k.learned + '</td><td>' + (k.tp ? (k.tp.n ? k.tp.avg + '点（' + k.tp.n + '回）' : '—') + (k.tp.hint ? '<br>ヒントあり ' + k.tp.hint + '回' : '') : '—') + '</td><td class="kmiss">' + esc((k.miss || []).join(' ')) + '</td></tr>';
            }).join('') + '</tbody></table></div><p class="hint">▲＝7日以上 使っていない</p>' : '<p>名簿に この学級の子どもが いません（「名簿」シートの 学年・組 を確認してください）。</p>') + '</div></details>';
        // 学級で まちがいのおおい字（その学年の字。上位20字）
        var hard = Sched.classMissTop(st.perChar, { chars: Object.keys(st.perChar).filter(function (c) { return D.kanji[c] && D.kanji[c].g === tgrade; }), top: 20 });
        var gradeTabs = grades.length > 1 ? '<nav class="tabs t" role="tablist">' + grades.map(function (g) { return '<button role="tab" class="ttab" data-g="' + g + '" aria-selected="' + (g === tgrade) + '">' + g + '年</button>'; }).join('') + '</nav>' : '';
        // 設定は開閉式（押すと開く）。見出しの右に いまの値を出すので、開かなくても状態がわかる。開いた・閉じたは画面を描き直しても保つ
        function fold(id, title, now, body) {
          return '<details class="tset" id="' + id + '"' + (S.open[id] ? ' open' : '') + '><summary><span class="ts-title">' + title + '</span><span class="ts-now" id="' + id + '-now">' + now + '</span></summary><div class="ts-body">' + body + '</div></details>';
        }
        function gatesNow(list) { return list.length ? 'オフ: ' + list.map(function (k) { return GATE_LABEL[k]; }).join('・') : 'ぜんぶ オン'; }
        function gradesNow(list) {
          var gs = list.filter(function (g) { return !isKana(g); }).map(Number), ks = list.filter(isKana).map(function (g) { return KANA_NAME[g]; });
          var gl = gs.length > 1 && gs[gs.length - 1] - gs[0] === gs.length - 1 ? gs[0] + '〜' + gs[gs.length - 1] + '年' : gs.map(function (g) { return g + '年'; }).join('・');
          return ks.concat([gl]).join('・');
        }
        // いまの進捗（子どもごとの記録）をいちばん上に。設定はその下
        $('.teacher').innerHTML = '<section class="tsets" data-tab="記録">' + classes + kidsHtml + '</section>' +
          '<section class="tsets"><h2>設定</h2>' +
          fold('d-grades', '児童に見せる学年', esc(gradesNow(shown)),
            '<p class="hint">児童のメニューは、いちばん上の学年のタブで開きます。ひらがな・カタカナは「見る」と「書く」だけです（1年向け）。</p>' +
            '<div class="gchecks">' + ALL_TABS.map(function (g) { return '<label class="opt"><input type="checkbox" data-g="' + g + '"' + (shown.map(String).indexOf(String(g)) >= 0 ? ' checked' : '') + '> ' + gName(g) + '</label>'; }).join('') + '</div>' +
            '<p class="hint" id="gmsg" aria-live="polite"></p>') +
          fold('d-write', '書く問題の判定', view.writeLevel === 'easy' ? 'やさしい' : 'ふつう',
            '<p class="hint">児童の「書く」で、字の形をどこまで正解にするか（この学級の全員。書き順は どちらでも見ます）。</p>' +
            '<div class="wlevel">' + [['', 'ふつう', '字の形・位置のずれが小さい時だけ正解。2回続けてまちがえると正しい書き順を見せる'],
              ['easy', 'やさしい', 'ずれが大きくても正解にしやすい。3回続けてまちがえるまで待つ（形のちがう字を正解にすることも少し増える）']].map(function (o) {
              return '<label class="opt"><input type="radio" name="wlevel" value="' + o[0] + '"' + ((view.writeLevel || '') === o[0] ? ' checked' : '') + '> <b>' + o[1] + '</b> <span class="hint">' + o[2] + '</span></label>';
            }).join('') + '</div><p class="hint" id="wmsg" aria-live="polite"></p>') +
          fold('d-gates', '児童画面のボタン', esc(gatesNow(view.gates)),
            '<p class="hint">「児童画面を ためす」で、ボタンの右上の <b>✓</b>（児童が使える）／<b>✕</b>（使えない）を押して切り替えます（押すたびに自動で保存）。オフのボタンは、この学級の児童の画面で うすくなり、押せなくなります。開いたままの児童の画面にも 30秒ほどで とどきます。メニューのボタンと、読む・書く・カードの「どの字で やる？」の選び方を切り替えられます。</p>' +
            '<p><button id="gate-try">児童画面を ためして 切り替える</button>' + (view.gates.length ? ' <button id="gate-reset">ぜんぶ オンにもどす</button>' : '') + ' <span id="gate-msg" aria-live="polite"></span></p>') +
          '</section><section class="tsets" data-tab="学年の漢字"><h2>' + tgrade + '年</h2>' + gradeTabs +
          fold('d-test', '漢字テストの範囲', '',
            '<p class="hint">テストごとに 範囲を 作り、児童に見せるテストを 1つ えらびます（押すたびに自動で保存）。上の学年タブを切り替えると、ほかの学年の字も足せます。見せているテストは、児童の「読む・書く・カード」の はじめかたと メニューに出ます。</p>' +
            '<div id="test-mgr"></div>' +
            '<div id="test-editor">' +
            '<p><label>テストの名前 <input id="test-label" maxlength="40" placeholder="例: 9月の50問テスト"></label></p>' +
            '<p class="picked" id="test-picked"></p>' +
            '<p class="tmode">字を押すと: <span class="seg" role="group"><button id="tm-range">範囲に入れる・はずす</button><button id="tm-okuri">送りがなで出す（<b>送</b>の印）</button></span></p>' +
            '<p class="hint">テストで送りがなを問う字に <b>送</b> の印をつけると、児童の「れんしゅうプリント」の送りがなの問題は その字だけから出ます（印のない字は 四角の問題だけ）。</p>' +
            '<div class="grid">' + Array.from(order).map(function (c, i) { return termLabel(tgrade, i) + '<button class="tcell" data-c="' + esc(c) + '">' + esc(c) + '</button>'; }).join('') + '</div>' +
            '<p class="hint">あかい わくは、学級で まちがいの おおい字です（よむで3人以上が答え、まちがいが3割以上）</p>' +
            '<p><button id="test-clear">このテストの範囲を ぜんぶ はずす</button> <span id="test-msg" aria-live="polite"></span></p></div>') +
          fold('d-ptr', tgrade + '年の 授業の進度', isTop ? (pointer ? pointer + '字目まで' : '未設定（全部）') : '全部（下の学年）',
            '<p class="hint">' + (isTop
              ? '授業で習った最後の字を押すと、そこまでが「習った漢字」になります（「ならった漢字から ランダム」の出題範囲）。設定しないと ' + tgrade + '年の字は全部が対象です。いまは <b id="ptr">' + (pointer || '未設定') + '</b>' + (pointer ? ' 字目まで' : '') + '。'
              : tgrade + '年は下の学年なので、全部の字が「習った漢字」です。') + '</p>' +
            (isTop ? '<div class="grid">' + Array.from(order).map(function (c, i) { return termLabel(tgrade, i) + '<button class="cell' + (i < pointer ? ' taught' : '') + '" data-i="' + i + '" aria-pressed="' + (i < pointer) + '">' + esc(c) + '</button>'; }).join('') + '</div>' +
              '<p><button id="unset">進度を 未設定にもどす</button></p>' : '')) +
          fold('d-order', tgrade + '年の 出題順', S.orders[tgrade] ? '設定済みの順' : '配当表の順（仮）',
            '<p class="hint">教科書の新出順を貼り付けます。' + tgrade + '年の' + D.grades[tgrade].order.length + '字を順番どおりに（区切りの空白・改行はあってもよい）。</p>' +
            '<textarea id="order" rows="5">' + esc(order) + '</textarea><p><button id="save-order">この順番にする</button> <span id="order-msg" aria-live="polite"></span></p>') +
          '<h3>学級でつまずいている字</h3><p class="hint">よむで答えたことのある児童のうち、最後の答えがまちがいだった児童の割合が高い字（' + st.students + '人中。児童名は出しません）。</p>' +
          (hard.length ? '<ol class="hard">' + hard.map(function (x) { return '<li><span class="hc">' + esc(x.c) + '</span>' + x.s + '人中 ' + x.b + '人（' + Math.round(x.r * 100) + '%）</li>'; }).join('') + '</ol>' : '<p>まだ データが ありません。</p>') +
          '</section><section class="tsets"><h2>一文の分解（文の成分・係り受け）</h2>' +
          '<p class="hint">児童は「その他 → 一文の分解」で解きます。「まちがい」は、いま最後の答えがまちがいの児童の数（児童名は出しません）。</p>' +
          '<div id="bk-probs"></div>' +
          fold('d-bk-list', 'つくった問題の一覧', '<span id="d-bk-list-now"></span>', '<div id="bk-list"></div>') +
          fold('d-bk-new', '一文の分解の 問題を つくる', '',
            '<p class="hint">文を書きます。文節（ことばのかたまり）の間に 空白を入れます（例: ぼくは あした ともだちに 手紙を かく。）。漢字は「{字|よみ}」でルビがつけられます（例: {泳|およ}いだ）。つぎに、児童と同じ操作で 役割と 係り先をつけて登録します。</p>' +
            '<div class="bk-input"><p><input id="bk-new" placeholder="例: ぼくは あした ともだちに 手紙を かく。" maxlength="200"></p>' +
            '<p><button id="bk-edit" type="button">文節に分けて 役割をつける</button> <span id="bkmsg2" aria-live="polite"></span></p></div>' +
            '<div id="bk-editor"></div>') +
          '</section><section class="tsets"><h2>説明文の分解（はじめ・中・おわり）</h2>' +
          '<p class="hint">児童は「その他 → 説明文の分解」で、1回1文章を解きます（全20文章・易→難の順）。「まちがい」は、いま最後の答えがまちがいの児童の数。①番号・②切れ目・③文さがし は まちがえた回数の累計（児童名は出しません）。</p>' +
          '<div id="sm-texts"></div>' +
          '</section><section class="tsets"><h2>説明文を書く</h2>' +
          '<p class="hint">児童は「その他 → 説明文を書く」で、原稿用紙に縦書きで書きます（1人いくつでも。友だちに見せるのは1人1つ）。作品を一覧して、段落ごとにコメントを付けられます。「読み合う」をひらくと、児童どうしで見せる作品を読めます。</p>' +
          '<p><button id="gk-open">作品を見る・コメントする</button></p>' +
          '</section><section class="tsets"><h2>レポートを書く</h2>' +
          '<p class="hint">児童は「その他 → レポートを書く」で、横書きの原稿用紙に書きます。題材は社会の「西宮の酒づくり」。はじめから見出しと〈使った本〉が入り、見出しごとのヒント（3段階）を児童が自分で開けます。練習は「その他 → レポートを組み立てる」（ふでばこの道具）。コメント・修正案・読み合い・印刷は 説明文を書く と同じです（読み合いの オン／オフも共通）。</p>' +
          '<p><button id="gk-open-rep">作品を見る・コメントする</button></p>' +
          '</section><section class="tsets"><h2>過年度データ</h2><div id="arch"><p class="hint">よみこみ中<span class="ldots" aria-hidden="true"></span></p></div></section>';
        app.querySelectorAll('details.tset').forEach(function (d) { d.addEventListener('toggle', function () { S.open[d.id] = d.open; }); });
        var sel = $('#klass'); if (sel) sel.addEventListener('change', function () { teacher(sel.value); });
        loadArch();
        // 区分タブ（ui-layout）: 縦に長い1ページを、記録・設定・学年・分解・過年度に分けて1つずつ見せる。選んだタブは描き直しても保つ
        (function () {
          var secs = [].slice.call($('.teacher').querySelectorAll(':scope > section.tsets'));
          var labels = secs.map(function (sec) { var h = sec.querySelector('h2'); return sec.dataset.tab || (h ? h.textContent.replace(/（.*$/, '') : ''); });
          var cur = labels.indexOf(S.tTab) >= 0 ? S.tTab : labels[0];
          var nav = document.createElement('nav');
          nav.className = 'tabs t sect-tabs'; nav.setAttribute('role', 'tablist');
          nav.innerHTML = labels.map(function (l) { return '<button role="tab" class="stab" aria-selected="' + (l === cur) + '">' + esc(l) + '</button>'; }).join('');
          $('.teacher').insertBefore(nav, $('.teacher').firstChild);
          function show(l) {
            S.tTab = l;
            secs.forEach(function (sec, i) { sec.hidden = labels[i] !== l; });
            nav.querySelectorAll('.stab').forEach(function (b, i) { b.setAttribute('aria-selected', String(labels[i] === l)); });
          }
          nav.querySelectorAll('.stab').forEach(function (b, i) { b.addEventListener('click', function () { show(labels[i]); }); });
          show(cur);
        })();
        on('#gk-open', function () { sakubunTeacher(klass, false); });
        on('#gk-open-rep', function () { sakubunTeacher(klass, true); });
        // 漢字テストの範囲: テストごとに管理。編集・見せる切替とも押すたびに保存（自動保存）
        // 学級で まちがいの おおい字（よむ: 3人以上が答え、最後の答えがまちがいの人が3割以上）→ あかい わく
        var fails = {};
        Sched.classMissTop(st.perChar, { minRate: 0.3, top: 0 }).forEach(function (x) { fails[x.c] = true; });
        var testCur = (S.testCur && tests.list.some(function (t) { return t.id === S.testCur; }) ? S.testCur : null) || tests.active || (tests.list[0] && tests.list[0].id) || null;
        function curTest() { return tests.list.filter(function (t) { return t.id === testCur; })[0] || null; }
        function paintTest() {
          var cur = curTest(), tchars = cur ? Array.from(cur.chars) : [];
          var at = tests.list.filter(function (t) { return t.id === tests.active; })[0];
          $('#d-test-now').textContent = tests.list.length
            ? tests.list.length + 'テスト・' + (at ? '見せている: ' + (at.label || 'なまえなし') + ' ' + Array.from(at.chars).length + '字' : '見せていない')
            : 'なし';
          $('#test-mgr').innerHTML =
            '<p class="tmgr"><label>テスト <select id="test-sel">' +
              tests.list.map(function (t) { return '<option value="' + esc(t.id) + '"' + (t.id === testCur ? ' selected' : '') + '>' + esc(t.label || 'なまえなし'); }).join('') + '</select></label>' +
              ' <button id="test-new" type="button">＋ 新しいテスト</button>' +
              (cur ? ' <button id="test-del" type="button">このテストを 消す</button>' : '') + '</p>' +
            (cur ? '<p><label class="opt"><input type="checkbox" id="test-show"' + (tests.active === testCur ? ' checked' : '') + '> このテストを 児童に見せる</label></p>' : '<p class="hint">「＋ 新しいテスト」で作ります。</p>');
          $('#test-editor').hidden = !cur;
          $('#test-label').value = cur ? cur.label : '';
          var tok = cur ? Array.from(cur.okuri || '') : [];
          $('#test-picked').innerHTML = tchars.length ? '<b>' + tchars.length + '字</b> <span class="tlist">' + tchars.map(esc).join(' ') + '</span>' + (tok.length ? '<br>送りがなで出す字 <b>' + tok.length + '字</b> <span class="tlist">' + tok.map(esc).join(' ') + '</span>' : '') : '<span class="hint">まだ ありません</span>';
          app.querySelectorAll('.tcell').forEach(function (b) { var on = tchars.indexOf(b.dataset.c) >= 0; b.classList.toggle('tsel', on); b.classList.toggle('tfail', !!fails[b.dataset.c]); b.classList.toggle('tok', tok.indexOf(b.dataset.c) >= 0); b.setAttribute('aria-pressed', on); });
          $('#tm-range').setAttribute('aria-pressed', tmode === 'range'); $('#tm-okuri').setAttribute('aria-pressed', tmode === 'okuri');
          // #test-mgr を 描き直したので 中の操作を 付け直す
          var sel = $('#test-sel'); if (sel) sel.addEventListener('change', function () { testCur = S.testCur = sel.value; paintTest(); });
          var show = $('#test-show'); if (show) show.addEventListener('change', function () {
            tests.active = show.checked ? testCur : (tests.active === testCur ? null : tests.active);
            paintTest(); saveTests();
          });
          on('#test-new', function () {
            var id = 't' + Date.now().toString(36) + Math.floor(Math.random() * 36).toString(36);
            tests.list.push({ id: id, label: '', chars: '' });
            if (tests.list.length === 1 && !tests.active) tests.active = id; // 最初のテストは そのまま見せる
            testCur = S.testCur = id;
            paintTest(); saveTests();
          });
          on('#test-del', function () {
            tests.list = tests.list.filter(function (t) { return t.id !== testCur; });
            if (tests.active === testCur) tests.active = null;
            testCur = S.testCur = tests.active || (tests.list[0] && tests.list[0].id) || null;
            paintTest(); saveTests();
          });
        }
        // 保存は1つずつ順に送る。続けて押した時、先の保存の返事で 後の変更を上書きしない（字が消えたり もどったりした）
        var testSaving = false, testAgain = false;
        function saveTests() {
          setMsg($('#test-msg'), '保存中…');
          if (testSaving) { testAgain = true; return; }
          testSaving = true; testAgain = false;
          Platform.setTests(klass, JSON.parse(JSON.stringify(tests))).then(function (v) {
            testSaving = false;
            if (testAgain) return saveTests(); // 返事を待つ間に 変わった。手元の状態を 送り直す
            var n = Sched.normTests(v);
            tests.active = n.active; tests.list = n.list; view.tests = tests; view.test = Sched.activeTest(tests);
            paintTest();
            $('#test-msg').textContent = '✓ 保存しました';
          }, function () { testSaving = false; if (testAgain) return saveTests(); $('#test-msg').textContent = '× 保存できませんでした'; });
        }
        // 字を押した時: 範囲に入れる・はずす／送りがなで出す印をつける・はずす（印をつけた字は範囲にも入る。範囲からはずすと印も消える）
        var tmode = 'range';
        on('#tm-range', function () { tmode = 'range'; paintTest(); });
        on('#tm-okuri', function () { tmode = 'okuri'; paintTest(); });
        function pressT(cur, c) {
          var arr = Array.from(cur.chars), i = arr.indexOf(c), ok = Array.from(cur.okuri || ''), k = ok.indexOf(c);
          if (tmode === 'okuri') { if (k >= 0) ok.splice(k, 1); else { ok.push(c); if (i < 0) arr.push(c); } }
          else if (i >= 0) { arr.splice(i, 1); if (k >= 0) ok.splice(k, 1); } else arr.push(c);
          cur.chars = arr.join(''); cur.okuri = ok.join('');
        }
        var dragged = false;
        app.querySelectorAll('.tcell').forEach(function (b) {
          b.addEventListener('click', function () {
            if (dragged) return; // ドラッグで囲んだ後の click は 数えない
            var cur = curTest(); if (!cur) return;
            pressT(cur, b.dataset.c); paintTest(); saveTests();
          });
        });
        // マウス・ペンでドラッグして囲んだ字は、1字ずつ押したのと同じ（利用者の指定）。指は ふつうにスクロール
        var tgrid = $('#test-editor .grid');
        tgrid.addEventListener('pointerdown', function (e) {
          if (e.pointerType === 'touch' || e.button !== 0) return;
          var x0 = e.clientX, y0 = e.clientY, box = null;
          dragged = false;
          function rect(e2) { return { l: Math.min(x0, e2.clientX), t: Math.min(y0, e2.clientY), r: Math.max(x0, e2.clientX), b: Math.max(y0, e2.clientY) }; }
          function hits(r) { return Array.from(tgrid.querySelectorAll('.tcell')).filter(function (b) { var q = b.getBoundingClientRect(); return q.left < r.r && q.right > r.l && q.top < r.b && q.bottom > r.t; }); }
          function move(e2) {
            if (!box && Math.abs(e2.clientX - x0) + Math.abs(e2.clientY - y0) < 8) return;
            e2.preventDefault();
            if (!box) { box = document.createElement('div'); box.className = 'tbox'; document.body.appendChild(box); }
            var r = rect(e2);
            box.style.cssText = 'left:' + r.l + 'px;top:' + r.t + 'px;width:' + (r.r - r.l) + 'px;height:' + (r.b - r.t) + 'px';
            var h = hits(r);
            tgrid.querySelectorAll('.tcell').forEach(function (b) { b.classList.toggle('thit', h.indexOf(b) >= 0); });
          }
          function up(e2) {
            document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', up);
            if (!box) return;
            box.remove(); dragged = true; setTimeout(function () { dragged = false; }, 0);
            tgrid.querySelectorAll('.thit').forEach(function (b) { b.classList.remove('thit'); });
            var cur = curTest(), h = e2.type === 'pointerup' ? hits(rect(e2)) : [];
            if (!cur || !h.length) return;
            h.forEach(function (b) { pressT(cur, b.dataset.c); });
            paintTest(); saveTests();
          }
          document.addEventListener('pointermove', move); document.addEventListener('pointerup', up); document.addEventListener('pointercancel', up);
        });
        $('#test-label').addEventListener('change', function () { var cur = curTest(); if (cur) { cur.label = $('#test-label').value.trim().slice(0, 40); } paintTest(); saveTests(); });
        on('#test-clear', function () { var cur = curTest(); if (cur) { cur.chars = ''; cur.okuri = ''; } paintTest(); saveTests(); });
        paintTest();
        app.querySelectorAll('.gchecks input').forEach(function (cb) {
          cb.addEventListener('change', function () {
            var list = Array.from(app.querySelectorAll('.gchecks input')).filter(function (x) { return x.checked; }).map(function (x) { return tabKey(x.dataset.g); });
            if (!list.some(function (g) { return !isKana(g); })) { cb.checked = true; $('#gmsg').textContent = '× 1年〜6年から1つ以上 えらんでください'; return; }
            setMsg($('#gmsg'), '保存中…');
            // 学年を変えたら、いちばん上の学年を開く
            Platform.setGrades(klass, list).then(function () { view.grades = list; teacher(klass, 0, true); }, function () { cb.checked = !cb.checked; $('#gmsg').textContent = '× 保存できませんでした'; });
          });
        });
        on('#gate-try', function () { startTrial(klass); });
        on('#gate-reset', function () {
          setMsg($('#gate-msg'), '保存中…');
          Platform.setGates(klass, []).then(function (v) { view.gates = v; teacher(klass, tgrade, true); }, function () { $('#gate-msg').textContent = '× 保存できませんでした'; });
        });
        // ---- ぶんかい: 問題ごとのまちがい集計・つくる画面・自作一覧 ----
        var bkAll = KANZI_BUNKAI.concat(view.bunkai || []), perP = st.perProblem || {};
        var hardP = Object.keys(perP).map(function (pid) {
          var v = perP[pid], pr = bkAll.filter(function (p) { return p.id === pid; })[0];
          return pr && v[0] > 0 && v[1] > 0 ? { p: pr, s: v[0], b: v[1], roleErr: v[2], linkErr: v[3], r: v[1] / v[0] } : null;
        }).filter(Boolean).sort(function (a, b) { return (b.r - a.r) || (b.b - a.b) || (a.p.id < b.p.id ? -1 : 1); }).slice(0, 10);
        $('#bk-probs').innerHTML =
          '<h3>まちがいの多い問題</h3>' +
          (hardP.length ? '<ol class="hard bk">' + hardP.map(function (x) {
            var seg = x.p.segs.map(function (s) { return '<i class="bs" data-r="' + s.r + '">' + rubyText(s.t) + '</i>'; }).join(' ');
            return '<li>' + seg + '<span class="bp">' + x.s + '人中 ' + x.b + '人まちがい（' + Math.round(x.r * 100) + '%）</span>' +
              '<span class="bp2">役割まちがい ' + x.roleErr + '・係り先まちがい ' + x.linkErr + '</span></li>';
          }).join('') + '</ol>' : '<p>まだ データが ありません。</p>');
        // ---- せつめい文: 文章ごとのまちがい集計（型は先生にだけ見せる）----
        var perT = st.perText || {};
        var smRows = KANZI_SETSUMEI.map(function (t) {
          var v = perT[t.id];
          return v && v[0] > 0 ? { t: t, s: v[0], b: v[1], e: [v[2], v[3], v[4]], r: v[1] / v[0] } : null;
        }).filter(Boolean).sort(function (a, b) { return (b.r - a.r) || (b.b - a.b) || (a.t.id < b.t.id ? -1 : 1); });
        $('#sm-texts').innerHTML = smRows.length ? '<table class="sm-tbl"><thead><tr><th>文章</th><th>型・難しさ</th><th>まちがい</th><th>①番号</th><th>②切れ目</th><th>③文さがし</th></tr></thead><tbody>' +
          smRows.map(function (x) {
            return '<tr><td>' + esc(x.t.id) + ' ' + rubyText(x.t.title) + '</td><td>' + esc(x.t.type) + '型・' + esc(x.t.level) + '</td><td>' + x.s + '人中 ' + x.b + '人（' + Math.round(x.r * 100) + '%）</td><td>' + x.e[0] + '</td><td>' + x.e[1] + '</td><td>' + x.e[2] + '</td></tr>';
          }).join('') + '</tbody></table>' : '<p>まだ データが ありません。</p>';
        // つくる画面: 文 → 空白で文節に分ける → 児童と同じ操作で 役割・係り先をつける → 登録
        var bkMsg = function (t) { setMsg($('#bkmsg2'), t); };
        function paintBkList() {
          var list = Sched.normBunkai(view.bunkai);
          $('#d-bk-list-now').textContent = list.length ? list.length + '問' : 'なし';
          $('#bk-list').innerHTML = list.length ? '<ol class="hard bk">' + list.map(function (p) {
            return '<li>' + p.segs.map(function (s) { return '<i class="bs" data-r="' + s.r + '">' + rubyText(s.t) + '</i>'; }).join(' ') +
              '<button class="bk-del" data-id="' + esc(p.id) + '">消す</button></li>';
          }).join('') + '</ol>' : '<p>まだ 自作の問題は ありません。</p>';
          app.querySelectorAll('.bk-del').forEach(function (b) {
            b.addEventListener('click', function () {
              var next = Sched.normBunkai(view.bunkai).filter(function (p) { return p.id !== b.dataset.id; });
              $('#bk-list').innerHTML = '<p class="hint">保存中<span class="ldots" aria-hidden="true"></span></p>';
              Platform.setBunkai(klass, next).then(function (v) { view.bunkai = v; paintBkList(); }, function () { paintBkList(); });
            });
          });
        }
        paintBkList();
        on('#bk-edit', function () {
          var segs = $('#bk-new').value.trim().split(/[\s　]+/).filter(Boolean).map(function (t) { return { t: t }; });
          if (segs.length < 2 || segs.length > 8) { bkMsg('× 文節は2〜8つに分けてください'); return; }
          bkMsg('');
          bunkaiCard({ id: '', segs: segs }, { author: true, onSave: function (ans) {
            var merged = Sched.normBunkai(Sched.normBunkai(view.bunkai).concat([ans]));
            if (!merged || merged.length !== Sched.normBunkai(view.bunkai).length + 1) {
              bkMsg('× この形では登録できません（述語は1つ・主語は1つまで・修飾語には係り先が要ります）');
              return;
            }
            if (merged.length > 50) { bkMsg('× 自作の問題は50問までです'); return; }
            bkMsg('保存中…');
            Platform.setBunkai(klass, merged).then(function (v) {
              view.bunkai = v; paintBkList();
              $('#bk-new').value = ''; $('#bk-editor').innerHTML = '';
              bkMsg('✓ 登録しました（30秒ほどで 児童に とどきます）');
            }, function () { bkMsg('× 保存できませんでした'); });
          } }, $('#bk-editor'));
        });
        app.querySelectorAll('input[name="wlevel"]').forEach(function (r) {
          r.addEventListener('change', function () {
            var v = r.value, prev = view.writeLevel || '';
            setMsg($('#wmsg'), '保存中…');
            Platform.setWriteLevel(klass, v).then(function () {
              view.writeLevel = v; $('#d-write-now').textContent = v === 'easy' ? 'やさしい' : 'ふつう'; $('#wmsg').textContent = '✓ 保存しました';
            }, function () {
              app.querySelector('input[name="wlevel"][value="' + prev + '"]').checked = true; $('#wmsg').textContent = '× 保存できませんでした';
            });
          });
        });
        app.querySelectorAll('.ttab').forEach(function (b) { b.addEventListener('click', function () { teacher(klass, +b.dataset.g, true); }); });
        app.querySelectorAll('.cell').forEach(function (b) {
          b.addEventListener('click', function () {
            var n = +b.dataset.i + 1;
            if (n === pointer) n = +b.dataset.i; // 同じ字をもう一度押すと1つ戻す
            pointer = n;
            app.querySelectorAll('.cell').forEach(function (x, i) { x.classList.toggle('taught', i < n); x.setAttribute('aria-pressed', i < n); });
            $('#ptr').textContent = n || '未設定';
            $('#d-ptr-now').textContent = n ? n + '字目まで' : '未設定（全部）';
            pointers[tgrade] = n;
            Platform.setPointer(klass, tgrade, n).then(null, function () { $('#ptr').textContent = '× 保存できませんでした。もう一度 押してください'; });
          });
        });
        on('#unset', function () { Platform.setPointer(klass, tgrade, 0).then(function () { pointers[tgrade] = 0; teacher(klass, tgrade, true); }, function () { $('#ptr').textContent = '× 保存できませんでした'; }); });
        on('#save-order', function () {
          var v = $('#order').value.replace(/[\s,、，・]/g, ''), m = $('#order-msg'), base = D.grades[tgrade].order, arr = Array.from(v);
          var ok = arr.length === base.length && arr.every(function (c) { return base.indexOf(c) >= 0; }) && new Set(arr).size === base.length;
          if (!ok) { m.textContent = '× ' + tgrade + '年の' + base.length + '字がちょうど1回ずつ入っていません（' + arr.length + '字）'; return; }
          Platform.setOrder(tgrade, v).then(function () { S.orders[tgrade] = v; m.textContent = '✓ 保存しました'; $('#d-order-now').textContent = '設定済みの順'; }, function (e) { m.textContent = '× ' + (e && e.message || '保存できませんでした'); });
        });
      })();
    }).catch(function (e) { if (alive) $('.teacher').innerHTML = '<p>よみこめませんでした: ' + esc(e && e.message || e) + '</p>'; });
  }

  // ================= 書き順の提示（先生がモニターに映す）
  // 1〜6字を選ぶ → 1字ずつ画面いっぱいに（右に音読み・左に訓読み）→ 最後にならべて書き順をくり返し再生
  var SHOW_MAX = 6;
  function showPick(picked, pg) {
    clearScreen();
    picked = picked || [];
    pg = pg || 3;
    // 学級が 習った字（下の学年は全部、いちばん上の学年は進度まで、かなは全部）を みどりの線で示す
    var view = S.view || null, hasView = !!view, learned = {};
    if (view) {
      if (isKana(pg)) orderOf(pg).split('').forEach(function (c) { learned[c] = true; });
      else {
        var gs = (view.grades || []).filter(function (g) { return !isKana(g); }).map(Number), top = gs.length ? Math.max.apply(null, gs) : 0;
        if (pg <= top) {
          var o = orderOf(pg), ptr = (view.pointers || {})[pg] || 0;
          Array.from(pg < top || !ptr ? o : o.slice(0, ptr)).forEach(function (c) { learned[c] = true; });
        }
      }
    }
    // 学年タブと漢字一覧を上に置き、一覧が最初から最上部に見えるようにする
    app.innerHTML = '<header class="top t"><h1>書き順を 大きく見せる</h1><p class="sub">見せる字を 順に押す（1〜' + SHOW_MAX + '字）</p></header>' +
      '<main class="teacher">' +
      '<nav class="tabs t" role="tablist">' + ALL_TABS.map(function (g) { return '<button role="tab" class="ptab" data-g="' + g + '" aria-selected="' + (g === pg) + '">' + gName(g) + '</button>'; }).join('') + '</nav>' +
      '<p class="hint">' + (hasView ? '<span class="learned-mark">みどり</span>の 線が ある字は この学級が 習った字' : '習った漢字は 出せません（学級の設定を開くと出ます）') + '</p>' +
      '<div class="grid">' + Array.from(orderOf(pg)).map(function (c, i) { return termLabel(pg, i) + '<button class="cell' + (learned[c] ? ' learned' : '') + '" data-c="' + esc(c) + '">' + esc(c) + '</button>'; }).join('') + '</div>' +
      '<p class="picked" id="picked"></p>' +
      '<p><label class="opt"><input type="checkbox" id="opt-base"' + (showOpts().base ? ' checked' : '') + '> 完成した字を うすく表示して、その上に書き順を黒で重ねる</label></p>' +
      '<p><label class="opt"><input type="checkbox" id="opt-color"' + (showOpts().color ? ' checked' : '') + '> 一〜四画目に色をつける（' +
        ['青', '橙', '茶', '緑'].map(function (n, i) { return '<span class="cswatch s' + (i + 1) + '">' + (i + 1) + n + '</span>'; }).join('') + '）</label></p>' +
      '<p class="gapset"><span id="gap-label">1画ごとに 止まる時間</span> <button id="gap-dn" aria-label="0.1秒 みじかく">−</button>' +
        '<output id="gap-v" aria-labelledby="gap-label" aria-live="polite"></output><button id="gap-up" aria-label="0.1秒 ながく">＋</button> <span class="hint">0.1秒きざみ（0〜3秒）。空書きが 追いつく長さに</span></p>' +
      '<p><button class="big primary" id="go" disabled>はじめる</button></p>' +
      '<p><button id="cancel">先生画面にもどる</button></p></main>';
    function paint() {
      $('#picked').innerHTML = picked.length ? picked.map(function (c, i) { return '<span class="pk-item">' + (i + 1) + ' <b>' + esc(c) + '</b></span>'; }).join('') : '<span class="hint">まだ えらんでいません</span>';
      app.querySelectorAll('.cell').forEach(function (b) {
        var i = picked.indexOf(b.dataset.c);
        b.classList.toggle('taught', i >= 0);
        b.setAttribute('aria-pressed', i >= 0);
        b.disabled = i < 0 && picked.length >= SHOW_MAX;
      });
      $('#go').disabled = !picked.length;
    }
    app.querySelectorAll('.cell').forEach(function (b) {
      b.addEventListener('click', function () {
        var i = picked.indexOf(b.dataset.c);
        if (i >= 0) picked.splice(i, 1); else if (picked.length < SHOW_MAX) picked.push(b.dataset.c);
        paint();
      });
    });
    app.querySelectorAll('.ptab').forEach(function (b) { b.addEventListener('click', function () { showPick(picked, tabKey(b.dataset.g)); }); });
    $('#opt-base').addEventListener('change', function () { setShowOpt('base', this.checked); });
    $('#opt-color').addEventListener('change', function () { setShowOpt('color', this.checked); });
    function paintGap() { var g = showOpts().gap; $('#gap-v').textContent = (g / 10).toFixed(1) + '秒'; $('#gap-dn').disabled = g <= 0; $('#gap-up').disabled = g >= GAP_MAX; }
    on('#gap-dn', function () { setShowOpt('gap', showOpts().gap - 1); paintGap(); });
    on('#gap-up', function () { setShowOpt('gap', showOpts().gap + 1); paintGap(); });
    paintGap();
    on('#go', function () { showStart(picked.slice(), function () { showPick(picked, pg); }); });
    on('#cancel', function () { teacher(S.klass); });
    paint();
    // 学年タブ（その下に漢字一覧）が画面の最上部に来る位置に戻す
    var pickTabs = $('nav.tabs');
    if (pickTabs) pickTabs.scrollIntoView();
  }

  function showStart(list, back) {
    var stage = document.createElement('div');
    stage.id = 'stage';
    document.body.appendChild(stage);
    // 全画面: 始める時に入り、Esc 等で抜けても、クリック・キー・右上のボタンでまた全画面に戻る
    function goFull() {
      if (document.fullscreenElement || !document.fullscreenEnabled) return;
      try { document.documentElement.requestFullscreen().catch(function () {}); } catch (e) {}
    }
    goFull();
    var idx = 0, stopAnim = null, opts = showOpts(), base = opts.base, color = opts.color, gapMs = opts.gap * 100;
    function stopLoop() { if (stopAnim) { stopAnim(); stopAnim = null; } }
    function single() {
      stopLoop();
      var c = list[idx], k = info(c), H = window.innerHeight, side = Math.max(120, (window.innerWidth - Math.min(H, window.innerWidth * 0.78)) / 2);
      stage.className = 'single';
      stage.innerHTML = '<div class="kun" aria-label="訓読み" style="font-size:' + readSize(k.kun, H, side) + '">' + readingHtml(k.kun, true) + '</div>' +
        '<div class="big-kanji">' + kanjiSvg(c, 'show-svg', base, color) + '</div>' +
        '<div class="on" aria-label="音読み" style="font-size:' + readSize(k.on, H, side) + '">' + readingHtml(k.on, false) + '</div>' +
        '<div class="stage-pos">' + (idx + 1) + ' / ' + list.length + '</div>';
      stopAnim = playLoop(Array.from(stage.querySelectorAll('.show-svg')), gapMs);
    }
    // ならべて表示: 字がいちばん大きくなる行数を選ぶ
    function all() {
      stopLoop();
      // 字と字の間を少し空ける（十字の点線が隣の字とつながって見えないように）
      var W = stage.clientWidth, H = stage.clientHeight, n = list.length, best = { size: 0 }, gap = Math.round(Math.min(W, H) * 0.04);
      for (var rows = 1; rows <= n; rows++) {
        var cols = Math.ceil(n / rows), size = Math.min((W - gap * (cols - 1)) / cols, (H - gap * (rows - 1)) / rows);
        if (size > best.size) best = { size: size, rows: rows, cols: cols };
      }
      stage.className = 'all';
      stage.innerHTML = '<div class="all-grid" style="gap:' + gap + 'px;grid-template-columns:repeat(' + best.cols + ',' + Math.floor(best.size) + 'px);grid-auto-rows:' + Math.floor(best.size) + 'px">' +
        list.map(function (c) { return kanjiSvg(c, 'show-svg', base, color); }).join('') + '</div>';
      stopAnim = playLoop(Array.from(stage.querySelectorAll('.show-svg')), gapMs);
    }
    function next() { if (idx < list.length - 1) { idx++; single(); } else if (idx === list.length - 1) { idx++; all(); } }
    function prev() { if (idx > 0) { idx = Math.min(idx, list.length) - 1; single(); } }
    function exit() {
      stopLoop();
      document.removeEventListener('keydown', key);
      document.removeEventListener('fullscreenchange', paintFull);
      full.remove(); x.remove();
      stage.remove();
      try { if (document.fullscreenElement) document.exitFullscreen(); } catch (e) {}
      back();
    }
    function key(ev) {
      if (ev.key !== 'Escape') goFull();
      if (ev.key === 'ArrowLeft') { ev.preventDefault(); prev(); }
      else if (ev.key === 'ArrowRight' || ev.key === ' ' || ev.key === 'Enter') { ev.preventDefault(); next(); }
      else if (ev.key === 'Escape') exit();
    }
    stage.addEventListener('click', function () { goFull(); next(); });
    document.addEventListener('keydown', key);
    // 全画面でない時だけ出すボタン。埋め込み（GAS）で全画面が許可されていない時は、全画面キーの案内にする
    var full = document.createElement('button');
    full.className = 'stage-full';
    full.textContent = document.fullscreenEnabled ? '⛶ 全画面' : '全画面キー（□）を押してね';
    full.addEventListener('click', function (ev) { ev.stopPropagation(); goFull(); });
    document.body.appendChild(full);
    function paintFull() { full.hidden = !!document.fullscreenElement; }
    document.addEventListener('fullscreenchange', paintFull);
    paintFull();
    var x = document.createElement('button');
    x.className = 'stage-exit'; x.textContent = '×'; x.setAttribute('aria-label', 'おわる');
    document.body.appendChild(x);
    x.addEventListener('click', exit);
    single();
  }

  // ================= 先生のおためし（児童画面を試す。記録はこの端末だけ、サーバーへは送らない）
  function trialBar() {
    var bar = document.getElementById('trial-bar');
    document.body.classList.toggle('trial', !!S.trial); // 帯は画面の左に置く（style.css）。児童画面の高さを削らない
    if (!S.trial) { if (bar) bar.remove(); return; }
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'trial-bar';
      document.body.insertBefore(bar, app);
    }
    bar.innerHTML = '<span class="tb-label">先生のおためし中（記録は この端末だけ）' + (S.dayOffset ? '・' + S.dayOffset + '日後' : '') + '</span>' +
      '<span class="tb-gate"><span class="tb-gl">ボタンの右上:</span> <span class="tb-gl"><b class="on">✓</b>児童が使える</span> <span class="tb-gl"><b class="off">✕</b>使えない</span><span id="tb-msg" aria-live="polite"></span></span>' +
      '<button id="tb-day">1日すすめる</button><button id="tb-reset">はじめから</button><button id="tb-back">先生画面にもどる</button>';
    bar.querySelector('#tb-day').addEventListener('click', function () { S.dayOffset = (S.dayOffset || 0) + 1; trialBar(); menu(); });
    bar.querySelector('#tb-reset').addEventListener('click', function () {
      Platform.resetTrial(); S.p = Sched.newProgress(); S.dayOffset = 0;
      Platform.store.set('kanzi.prevGrowth.trial.' + S.info.email, 0);
      trialBar(); menu();
    });
    bar.querySelector('#tb-back').addEventListener('click', endTrial);
  }
  function startTrial(klass) {
    // 見せる学年・進度・テスト範囲は、先生画面で読んだ その学級のもの（読み直さない）
    var v = S.view && S.view.klass === klass ? Promise.resolve(S.view) : Platform.teacherView(klass);
    v.then(function (view) {
      S.trial = true;
      S.test = view.test || null;
      applyGrades(view.grades); S.pointers = view.pointers || {}; S.writeLevel = view.writeLevel || '';
      S.gates = Sched.normGates(view.gates); S.gatesSaved = S.gates.slice();
      S.p = Platform.startTrial(S.info.email);
      S.dayOffset = 0;
      trialBar();
      menu();
    }, function (e) { alert('ひらけませんでした: ' + (e && e.message || e)); });
  }
  function endTrial() {
    S.trial = false; S.p = null; S.dayOffset = 0;
    Platform.endTrial();
    trialBar();
    teacher(S.klass);
  }

  // ================= 起動
  Platform.init().then(function (info) {
    // 開いている HTML とサーバーの Scheduler.js の版が違う時は、古いまま使わせず開き直してもらう（§24）
    var ver = document.querySelector('meta[name="kanzi-ver"]');
    if (ver && info.ver && ver.content !== info.ver) {
      var warn = document.createElement('div');
      warn.className = 'ver-warn';
      warn.innerHTML = '<p>バージョンが古いので ひらきなおしてね</p><button class="big primary" onclick="location.reload()">ひらきなおす</button>';
      document.body.insertBefore(warn, document.body.firstChild);
    }
    S.info = info;
    S.orders = info.orders || {};
    S.pointers = info.pointers || {};
    S.test = info.test || null;
    applyGrades(info.grades);
    S.writeLevel = info.writeLevel || '';
    S.gates = Sched.normGates(info.gates);
    if (info.role === 'teacher') return teacher();
    // 名簿にいない児童は どの学級の児童ページにも対応しない（進捗が どの先生の画面にも出ないため）
    if (info.role === 'student' && !info.klass) {
      app.innerHTML = '<main class="done"><p>名簿に あなたが 入っていません。先生に いってね。</p></main>';
      return;
    }
    if (info.role !== 'student') {
      app.innerHTML = '<main class="done"><p>このアカウントでは つかえません。学校のアカウントで ひらいてね。</p></main>';
      return;
    }
    S.p = Sched.norm(info.progress);
    menu();
  }).catch(function () {
    app.innerHTML = '<main class="done"><p>よみこめませんでした。</p><button class="big primary" onclick="location.reload()">もういちど ひらく</button></main>';
  });
})();
