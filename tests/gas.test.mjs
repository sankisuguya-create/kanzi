// GAS サーバー（gas/Code.js）の検査。スプレッドシート・セッションを模した環境で実行する
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// calls = スプレッドシートへの呼び出し回数（速さの目安。GAS では1回ごとに通信が入る）
function makeEnv(sheets, email) {
  const book = {}, calls = { n: 0, log: [] }, cache = sheets.__cache || (sheets.__cache = {});
  const tick = (f) => (...a) => { calls.n++; return f(...a); };
  for (const [name, rows] of Object.entries(sheets)) if (name !== '__cache') book[name] = rows.map((r) => r.slice());
  function sheetObj(name) {
    const data = book[name];
    const range = (r, c, nr = 1, nc = 1) => { const o = {
      getValues: tick(() => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (data[r - 1 + i] || [])[c - 1 + j] ?? ''))),
      setValues: tick((v) => { calls.log.push(name); v.forEach((row, i) => row.forEach((x, j) => { (data[r - 1 + i] = data[r - 1 + i] || [])[c - 1 + j] = x; })); return o; }),
      getValue: tick(() => (data[r - 1] || [])[c - 1] ?? ''),
      setValue: tick((x) => { (data[r - 1] = data[r - 1] || [])[c - 1] = x; }),
      setFontWeight: () => {},
      createTextFinder: (t) => ({ matchEntireCell: () => ({ findNext: tick(() => { const i = data.findIndex((row) => String(row[0]) === t); return i >= 0 ? { getRow: () => i + 1 } : null; }) }) })
    }; return o; };
    return {
      getName: () => name,
      getMaxColumns: () => Math.max(26, ...data.map((r) => r.length)), insertColumnsAfter: () => {},
      getLastRow: tick(() => data.length), getLastColumn: tick(() => Math.max(0, ...data.map((r) => r.length))),
      getRange: (a, c, nr, nc) => (typeof a === 'string' ? range(1, 1, data.length, 1) : range(a, c, nr, nc)),
      appendRow: tick((row) => data.push(row.slice())), setFrozenRows: () => {}
    };
  }
  const ctx = {
    console, JSON, Date, Math, Number, String, Array, Object, Set,
    SpreadsheetApp: { getActiveSpreadsheet: () => ({ getSheetByName: tick((n) => (book[n] ? sheetObj(n) : null)), insertSheet: (n) => { book[n] = []; return sheetObj(n); }, deleteSheet: (s) => { delete book[s.getName()]; }, getSheets: () => Object.keys(book).map((n) => ({ getName: () => n })) }) },
    Session: { getActiveUser: () => ({ getEmail: () => email }) },
    LockService: { getUserLock: () => ({ waitLock: () => {}, releaseLock: () => {} }), getScriptLock: () => ({ waitLock: () => {}, releaseLock: () => {} }) },
    CacheService: { getScriptCache: () => ({ get: (k) => (k in cache ? cache[k] : null), put: (k, v) => { cache[k] = String(v); } }) },
    HtmlService: {}
  };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../src/scheduler.js', import.meta.url), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(new URL('../src/genko.js', import.meta.url), 'utf8'), ctx);
  vm.runInContext(fs.readFileSync(new URL('../gas/Code.js', import.meta.url), 'utf8'), ctx);
  ctx.book = book; ctx.calls = calls;
  return ctx;
}

const T = 'sensei@edu.nishi.or.jp', T2 = 'shunin@edu.nishi.or.jp', K1 = '10000001@kyoiku.edu.nishi.or.jp', K2 = '10000002@kyoiku.edu.nishi.or.jp', K3 = '10000003@kyoiku.edu.nishi.or.jp';
const base = () => ({
  名簿: [['メール', '学年', '組', '番号', '名前'], [K1, 3, 1, 1, 'あおい'], [K2, 3, 1, 2, 'はると'], [K3, 3, 2, 1, 'ゆい']],
  教師: [['メール', '学年', '組'], [T, 3, 1], [T2, 3, '']],
  進捗: [['メール', 'read', 'write', 'meta', '更新'], [K1, JSON.stringify({ 悪: [3, 0, 4, 1790000000000, 1], 安: [1, 0, 2, 1790000000000, 2] }), '{}', JSON.stringify({ sel: {}, done: { 1790000000000: 10 } }), '']],
  設定: [['キー', '値']]
});

test('森: 完成森を集約して1列に保存し、旧5列・別児童・再送・先生の集計を保つ', () => {
  const env = makeEnv(base(), K2), p = env.Sched.newProgress();
  p.old = [1, 10000, 100000];
  p.forest = { base: 'rwky'.repeat(25000), modes: {} }; // 旧版の形（1問1字）で送られても読める
  const saved = JSON.parse(env.api_save(JSON.stringify(p)));
  const row = env.book['進捗'].find(r => r[0] === K2);
  assert.equal(row.length, 6);
  assert.ok(row[5].length < 2100, '森の列 ' + row[5].length + '字'); // 1問ごとに色が変わる最悪の場合でも 972×2字ほど
  const want = 'r'.repeat(243) + 'w'.repeat(243) + 'k'.repeat(486);
  assert.equal(env.Sched.forestLog(env.api_init().progress), want);
  assert.equal(env.Sched.forestLog(JSON.parse(env.api_save(JSON.stringify(saved)))), want);
  assert.equal(env.book['進捗'].find(r => r[0] === K1).length, 5);
  assert.equal(JSON.parse(row[3]).old[2], 100000); // 学習の記録は打ち切らない
  assert.equal(row[4] instanceof Date, true);
  assert.equal(env.book['進捗'][0][5], '森1');
});

test('森: 色の列が壊れていても、その児童は開けて保存もできる（色だけ失う）', () => {
  const s = base();
  s.進捗[0].push('森1'); s.進捗[1].push('{"rle":"r1'); // 途中で切れた JSON
  const env = makeEnv(s, K1);
  const info = env.api_init();
  assert.equal(env.Sched.activity(info.progress), 10);
  assert.doesNotThrow(() => env.api_save(JSON.stringify(info.progress)));
});

test('森v2: 成長・カード除外・3/4の端数をGAS保存と再送で維持', () => {
  const env = makeEnv(base(), K2), p = env.Sched.newProgress();
  const now = Date.now();
  env.Sched.finishSession(p, now - 3, 972, 'read');
  env.Sched.finishSession(p, now - 2, 1, 'write');
  env.Sched.finishSession(p, now - 1, 30, 'fk');
  env.Sched.finishSession(p, now, 30, 'fy');
  const saved = JSON.parse(env.api_save(JSON.stringify(p)));
  assert.equal(env.Sched.forestActivity(saved), 972.75);
  assert.equal(env.Sched.activity(saved), 1033);
  assert.equal(env.Sched.forestActivity(env.api_init().progress), 972.75);
  assert.equal(env.Sched.forestActivity(JSON.parse(env.api_save(JSON.stringify(p)))), 972.75);
  const row = env.book['進捗'].find(r => r[0] === K2);
  assert.equal(row.length, 6);
  assert.ok(row[5].length < 1000);
});

test('担当学級: 教師シートの 学年・組。組が空なら その学年の全学級', () => {
  assert.deepEqual(Array.from(makeEnv(base(), T).api_init().classes), ['3-1']);
  assert.deepEqual(Array.from(makeEnv(base(), T2).api_init().classes), ['3-1', '3-2']);
  assert.deepEqual(Array.from(makeEnv(base(), 'other@edu.nishi.or.jp').api_init().classes), []);
});

test('児童: 名簿の 学年・組 から学級と見せる学年が決まる', () => {
  const info = makeEnv(base(), K3).api_init();
  assert.equal(info.klass, '3-2');
  assert.deepEqual(Array.from(info.grades), [3]);
});

test('担当外の学級は読めない・変えられない', () => {
  const env = makeEnv(base(), T);
  assert.throws(() => env.api_teacherView('3-2'), /担当学級ではありません/);
  assert.throws(() => env.api_setGrades('3-2', [1, 2, 3]), /担当学級ではありません/);
  assert.doesNotThrow(() => env.api_setGrades('3-1', [2, 3]));
  assert.deepEqual(Array.from(env.api_teacherView('3-1').grades), [2, 3]);
});

test('先生画面: 1回の通信で 学年・進度・テスト範囲・子どもごとの記録・字ごとの集計', () => {
  const v = makeEnv(base(), T).api_teacherView('3-1');
  assert.deepEqual(Array.from(v.grades), [3]);
  assert.equal(v.stats.students, 2);
  assert.deepEqual(Array.from(v.stats.perChar['安']), [1, 1]); // 安は箱1＝最後の答えがまちがい
  assert.deepEqual(Array.from(v.stats.perChar['悪']), [1, 0]);
  const kids = v.students;
  assert.deepEqual(kids.map((k) => k.name), ['あおい', 'はると']);
  assert.equal(kids[0].sessions, 1); assert.equal(kids[0].items, 10); assert.equal(kids[0].learned, 1);
  assert.deepEqual(Array.from(kids[0].miss), ['安', '悪']);
  assert.equal(kids[1].last, 0);
});

test('旧版の名簿（メール, 組）でも読める', () => {
  const s = base(); s.名簿 = [['メール', '組'], [K1, '3-1']];
  assert.equal(makeEnv(s, K1).api_init().klass, '3-1');
});

test('保存: 本人の行だけを更新し、meta に えらんだ漢字・終えた回を入れる', () => {
  const env = makeEnv(base(), K2);
  const p = { read: { 暗: [2, 0, 1, 1, 0] }, write: {}, sel: { 暗: [1, 5] }, done: { 9: 5 } };
  const m = JSON.parse(env.api_save(JSON.stringify(p)));
  assert.ok(m.read['暗']);
  const row = env.book['進捗'].find((r) => r[0] === K2);
  assert.deepEqual(JSON.parse(row[3]), { sel: { 暗: [1, 5] }, done: {}, old: [JSON.parse(row[3]).old[0], 1, 5], bunkai: {}, setsumei: {}, tp: {} }); // 古い回は合計にまとめる
  assert.throws(() => makeEnv(base(), T).api_save('{}'), /児童のアカウントではありません/);
});

test('保存: 形の違う字エントリは字単位で落とし、残る分は正しく保存する', () => {
  const env = makeEnv(base(), K2);
  const p = {
    read: { 暗: [2, 0, 1, 1, 0], 悪: [9, 0, 1, 0, 0], 安: '壊れ', 意: [1, 0, -3, 0, 0], 運: [1, 0, 2, 0] },
    write: { 暗: [0, 0, 0, 0, 0], 悪: [1, 0, 1, 0, 0, 99] },
    sel: {}, done: {}
  };
  const m = JSON.parse(env.api_save(JSON.stringify(p)));
  assert.deepEqual(Object.keys(m.read).sort(), ['暗', '運']); // 悪(箱9)・安(文字列)・意(負)は落ちる
  assert.deepEqual(m.read['運'], [1, 0, 2, 0, 0]); // 4要素の旧形式はまちがい回数0で補う
  assert.deepEqual(Object.keys(m.write).sort(), ['暗']); // 悪(6要素)は落ちる
  const row = env.book['進捗'].find((r) => r[0] === K2);
  assert.deepEqual(JSON.parse(row[1]), { 暗: [2, 0, 1, 1, 0], 運: [1, 0, 2, 0, 0] });
  assert.deepEqual(JSON.parse(JSON.stringify(env.Sched.check(m))), []);
});

test('不変条件の検査: エントリの形・箱の範囲・負の値・v を検査する', () => {
  const p = makeEnv(base(), K2).Sched.newProgress();
  p.read['あ'] = [1, 0, 1, 0, 0]; p.write['い'] = [0, 0, 0, 0, 0];
  assert.deepEqual(JSON.parse(JSON.stringify(makeEnv(base(), K2).Sched.check(p))), []);
  p.read['う'] = [6, 0, 1, 0, 0]; p.read['え'] = [1, 0, 1]; p.write['お'] = [1, 0, -1, 0, 0]; p.v = 1;
  const bad = makeEnv(base(), K2).Sched.check(p);
  assert.ok(bad.length === 4, bad.join(','));
});

test('GAS版ずれ検知: Index.html のメタと Scheduler.js の Sched.VER が一致し、api_init が ver を返す', () => {
  const html = fs.readFileSync(new URL('../gas/Index.html', import.meta.url), 'utf8');
  const meta = html.match(/<meta name="kanzi-ver" content="([^"]+)">/);
  assert.ok(meta, 'gas/Index.html に kanzi-ver のメタタグがない（npm run build:gas を実行したか）');
  const ctx = { console, JSON, Date, Math, Number, String, Array, Object, Set };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL('../gas/Scheduler.js', import.meta.url), 'utf8'), ctx);
  assert.equal(ctx.Sched.VER, meta[1]);
  // テスト環境は src/scheduler.js を読むので VER は空。GAS ではデプロイした Scheduler.js の VER が返る
  assert.equal(makeEnv(base(), T).api_init().ver, '');
});

test('漢字テストの範囲: テストごとに管理し、児童に見せるのは1つ（担当の先生だけ）', () => {
  const env = makeEnv(base(), T);
  const t = env.api_setTests('3-1', JSON.stringify({ active: 't2', list: [
    { id: 't1', label: '9月テスト', chars: '悪安悪abc暗' },
    { id: 't2', label: '10月テスト', chars: '悪悪悪' }] }));
  assert.equal(t.list[0].chars, '悪安暗'); // 漢字以外と重複は捨てる
  assert.equal(t.active, 't2');
  const view = env.api_teacherView('3-1');
  assert.equal(view.tests.list.length, 2);
  assert.equal(view.test.chars, '悪'); // 見せているテストだけが 児童に届く
  assert.equal(view.test.label, '10月テスト');
  assert.throws(() => env.api_setTests('3-2', JSON.stringify({ active: null, list: [] })), /担当学級ではありません/);
  const kid = makeEnv(env.book, K1).api_init();
  assert.equal(kid.test.chars, '悪');
  assert.equal(makeEnv(env.book, K3).api_init().test, null); // 3年2組には届かない
  env.api_setTests('3-1', JSON.stringify({ active: null, list: t.list })); // 見せるのをやめる
  assert.equal(makeEnv(env.book, K1).api_init().test, null);
  const cleared = env.api_setTests('3-1', JSON.stringify({ active: 'x', list: [] })); // 全部消す
  assert.equal(JSON.stringify(cleared), '{"active":null,"list":[]}');
  assert.equal(env.api_teacherView('3-1').tests.list.length, 0);
});

test('漢字テストの範囲: 旧形式 {label,chars} は 見せている1つのテストとして読める', () => {
  const s = base();
  s.設定.push(['test:3-1', JSON.stringify({ label: '旧テスト', chars: '悪安' })]);
  const kid = makeEnv(s, K1).api_init();
  assert.equal(kid.test.chars, '悪安');
  assert.equal(kid.test.label, '旧テスト');
  const view = makeEnv(s, T).api_teacherView('3-1');
  assert.equal(view.tests.list.length, 1);
  assert.equal(view.tests.active, view.tests.list[0].id);
});


test('設定は1回の読み込みで全部そろう（キーごとに探さない）', () => {
  const s = base();
  for (let g = 1; g <= 6; g++) s.設定.push(['pointer:3-1:' + g, g * 10]);
  const env = makeEnv(s, K1);
  const info = env.api_init();
  assert.equal(info.pointers[6], 60);
  assert.ok(env.calls.n <= 12, 'シートへの呼び出し ' + env.calls.n + '回');
  const t = makeEnv(s, T);
  t.api_teacherView('3-1');
  assert.ok(t.calls.n <= 16, '先生画面のシートへの呼び出し ' + t.calls.n + '回');
});

test('設定の書きかえ: 既存の行は上書き、ない時は1行足す', () => {
  const env = makeEnv(base(), T);
  env.api_setPointer('3-1', 3, 20); env.api_setPointer('3-1', 3, 25);
  assert.equal(env.book['設定'].filter((r) => r[0] === 'pointer:3-1:3').length, 1);
  assert.equal(env.api_teacherView('3-1').pointers[3], 25);
});

test('終えた回のまとめ: 保存を何度しても木の大きさが変わらない', () => {
  const s = base(), env = makeEnv(s, K1);
  const old = Date.now() - 400 * 86400000, now = Date.now();
  const p = { read: {}, write: {}, sel: {}, done: { [old]: 10, [old + 1]: 10, [now]: 4 } };
  const m1 = JSON.parse(env.api_save(JSON.stringify(p)));
  const m2 = JSON.parse(env.api_save(JSON.stringify(p))); // 古い端末が まとめる前の記録を また送っても二重にならない
  const act = (x) => x.old[2] + Object.values(x.done).reduce((a, b) => a + b, 0);
  assert.equal(act(m1), 10 + 24); assert.equal(act(m2), 10 + 24); // 10 は元からあった 1790000000000 の回
  const kid = makeEnv(env.book, T).api_teacherView('3-1').students[0];
  assert.equal(kid.items, 34);
});

test('見せる学年に ひらがな・カタカナを入れられる（1〜6年が1つ以上 必要）', () => {
  const env = makeEnv(base(), T);
  assert.deepEqual(Array.from(env.api_setGrades('3-1', ['h', 'k', 1, 'x', 9, 1])), ['h', 'k', 1]);
  assert.deepEqual(Array.from(env.api_teacherView('3-1').grades), ['h', 'k', 1]);
  assert.deepEqual(Array.from(makeEnv(env.book, K1).api_init().grades), ['h', 'k', 1]);
  assert.throws(() => env.api_setGrades('3-1', ['h']), /1年〜6年から/);
});

test('過年度データ: 残す→一覧→集計（担当学級だけ）→個人情報をまとめて消す（全学級の担当だけ）', () => {
  const s = base();
  for (let i = 4; i <= 7; i++) { // 3-1 に 計6人。安をまちがえた人が4人増えるとクラス集計に出る
    const k = `1000000${i}@kyoiku.edu.nishi.or.jp`;
    s.名簿.push([k, 3, 1, i, 'kid' + i]);
    s.進捗.push([k, JSON.stringify({ 安: [1, 0, 2, 1790000000000, 1] }), '{}', '{}', '']);
  }
  const env = makeEnv(s, T);
  assert.throws(() => makeEnv(s, K1).api_archiveYears(), /先生のアカウントではありません/);
  assert.equal(env.api_archiveSave('2025'), '2025');
  assert.deepEqual(env.book['名簿2025'], s.名簿.map((r) => r.slice()));
  assert.deepEqual(env.book['進捗2025'], s.進捗.map((r) => r.slice()));
  assert.equal(env.book['名簿'].length, s.名簿.length); // いまのシートはそのまま残る
  assert.throws(() => env.api_archiveSave('2025'), /すでに残してあります/);
  assert.throws(() => env.api_archiveSave('20A5'), /4桁/);
  assert.deepEqual(JSON.parse(JSON.stringify(env.api_archiveYears())), [{ year: '2025', anonymized: false }]);
  const v = env.api_archiveView('2025'); // T は 3-1 だけ担当 → 3-2 は見えず、まとめて消すこともできない
  assert.equal(v.anonymized, false);
  assert.equal(v.canAnonymize, false);
  assert.deepEqual(v.classes.map((c) => c.klass), ['3-1']);
  const c1 = v.classes.find((c) => c.klass === '3-1');
  assert.equal(c1.students, 6); assert.equal(c1.learned, 1); // K1の 悪が箱3
  assert.equal(c1.missTop[0].c, '安'); assert.deepEqual([c1.missTop[0].s, c1.missTop[0].b], [5, 5]); // K1＋4人
  assert.throws(() => env.api_archiveAnonymize('2025', '2024'), /名前が違います/); // 確定語が違えば何もしない
  assert.throws(() => env.api_archiveAnonymize('2025', '2025'), /全学級を 担当する先生だけ/); // 担当外（3-2）が残る年度は消せない
  // 3年の全学級を担当する先生（教師シートで 組を空けた行）なら全部見えて消せる
  const env2 = makeEnv(env.book, T2);
  const w = env2.api_archiveView('2025');
  assert.equal(w.canAnonymize, true);
  assert.equal(w.classes.find((c) => c.klass === '3-2').students, 1);
  const res = env2.api_archiveAnonymize('2025', '2025');
  assert.equal(res.remaining, 0);
  const arch = env2.book['名簿2025'];
  assert.equal(arch[1][0], '児童001'); assert.equal(arch[1][4], ''); // メール・名前を消す
  assert.equal(env2.book['進捗2025'][1][0], '児童001'); // 進捗側も同じIDにして集計を保つ
  assert.equal(env2.book['照合2025'], undefined); // 対応表は消えている（メールが残るため残せない）
  const log = env2.book['設定'].find((r) => r[0] === 'archLog:2025');
  assert.ok(log && JSON.parse(log[1]).by === T2, '消した記録が設定シートに残る');
  const v2 = env2.api_archiveView('2025');
  assert.equal(v2.anonymized, true); assert.equal(v2.remaining, 0);
  assert.equal(v2.anonLog.count, 7); // 名簿+進捗の重複しないメール数（7人）
  assert.equal(v2.classes.find((c) => c.klass === '3-1').missTop[0].c, '安'); // 消しても集計は読める
});

test('過年度データ: 担当学級のない先生には使わせない', () => {
  const s = base(), env = makeEnv(s, T2);
  env.api_archiveSave('2025');
  const nope = () => makeEnv(env.book, 'other@edu.nishi.or.jp'); // 先生ドメインだが 教師シートに行が無い
  assert.throws(() => nope().api_archiveYears(), /担当の学級がありません/);
  assert.throws(() => nope().api_archiveView('2025'), /担当の学級がありません/);
  assert.throws(() => nope().api_archiveSave('2026'), /担当の学級がありません/);
  assert.throws(() => nope().api_archiveAnonymize('2025', '2025'), /担当の学級がありません/);
});

test('名簿にいない児童は どの学級にも対応しないので使えない', () => {
  const env = makeEnv(base(), '19999999@kyoiku.edu.nishi.or.jp');
  assert.equal(env.api_init().klass, '');
  assert.throws(() => env.api_save('{}'), /名簿に あなたが 入っていません/);
  assert.deepEqual(Array.from(env.api_gates()), []);
  assert.equal(env.api_bunkai().length, 0);
});

test('過年度の消去: 途中で止まったら残数を出し、同じ番号で続きを消せる', () => {
  const s = base();
  const env = makeEnv(s, T2);
  env.api_archiveSave('2025');
  // 名簿だけ消えて 進捗が残っている状態（途中で止まった）を作る
  const rs = env.book['名簿2025'];
  for (let i = 1; i < rs.length; i++) { rs[i][0] = '児童' + ('00' + i).slice(-3); rs[i][4] = ''; }
  env.book['照合2025'] = env.book['名簿2025'].slice(1).map((r, i) => [s.名簿[i + 1][0], '児童' + ('00' + (i + 1)).slice(-3)]);
  const v = env.api_archiveView('2025');
  assert.equal(v.anonymized, false); assert.equal(v.remaining, 1); // 進捗側にK1の1行だけ残っている
  const res = env.api_archiveAnonymize('2025', '2025');
  assert.equal(res.remaining, 0);
  assert.equal(env.book['進捗2025'][1][0], '児童001'); // 名簿と同じ番号に引き継がれる
  assert.equal(env.book['照合2025'], undefined);
  assert.equal(env.api_archiveView('2025').anonymized, true);
});

test('過年度の消去: 消し終わった年度をもう一度消しても無害（同時実行の後続と同じ処理）', () => {
  const s = base(), env = makeEnv(s, T2);
  env.api_archiveSave('2025');
  const first = env.api_archiveAnonymize('2025', '2025');
  assert.equal(first.remaining, 0);
  const roster = env.book['名簿2025'].map((r) => r.slice()), progress = env.book['進捗2025'].map((r) => r.slice());
  // ロックで直列化されるので、2回目が走るのは消し終わったあと。空の照合表から始めても、
  // 消えた行はメールが無いので飛ばされ、別の番号を付け直すことがない
  const second = env.api_archiveAnonymize('2025', '2025');
  assert.equal(second.remaining, 0);
  assert.deepEqual(env.book['名簿2025'], roster);
  assert.deepEqual(env.book['進捗2025'], progress); // 番号が変わらない（結合が壊れない）
  assert.equal(env.book['照合2025'], undefined); // 対応表はやはり消えている
  assert.equal(env.book['設定'].filter((r) => r[0] === 'archLog:2025').length, 1);
  assert.equal(env.api_archiveView('2025').anonymized, true);
});

test('過年度の消去: 照合表を先に保存してから名簿・進捗を書き換える', () => {
  const s = base(), env = makeEnv(s, T2);
  env.api_archiveSave('2025');
  env.calls.log.length = 0; // 消去の呼び出しだけを見る
  env.api_archiveAnonymize('2025', '2025');
  const log = env.calls.log, map = log.indexOf('照合2025'), roster = log.indexOf('名簿2025'), prog = log.indexOf('進捗2025');
  assert.ok(map >= 0 && roster >= 0 && prog >= 0, '書き換え対象: ' + log.join(','));
  assert.ok(map < roster && map < prog, '照合表の保存が名簿・進捗の書き換えより先（途中で止まっても同じ番号で再開できる）');
});

test('設定の同時保存: ロックの中で読み直すので、同じキーの行が二つできない', () => {
  const env = makeEnv(base(), T);
  env.setting_('order:3'); // この実行の控えを先に埋める（ロック前の値）
  env.book['設定'].push(['order:3', '先に別の人が保存']); // 控えを読んだあとに別の実行が入れた行
  env.setSetting_('order:3', '後から保存');
  const rows = env.book['設定'].filter((r) => r[0] === 'order:3');
  assert.equal(rows.length, 1); // 同じキーの行が二つできない
  assert.equal(rows[0][1], '後から保存'); // 先頭行を読むので、後の保存が効く
  assert.equal(env.setting_('order:3'), '後から保存');
});

test('ゲート設定: 保存と同じ順番で児童側のキャッシュを書き換える', () => {
  const s = base(), env = makeEnv(s, T);
  s.__cache['gates:3-1'] = 'm.read'; // 前の値が残っている状態
  env.api_setGates('3-1', ['m.write']);
  assert.equal(s.__cache['gates:3-1'], 'm.write'); // シートの新しい値と同じものがキャッシュに入る
  assert.equal(env.book['設定'].find((r) => r[0] === 'gates:3-1')[1], 'm.write');
  const kid = makeEnv(s, K1); // 児童が読むのはキャッシュ（新しい値）
  assert.deepEqual(Array.from(kid.api_gates()), ['m.write']);
});

test('書く問題の判定: 担当の先生が学級ごとに選び、その学級の児童に届く', () => {
  const env = makeEnv(base(), T);
  assert.equal(env.api_teacherView('3-1').writeLevel, '');
  assert.equal(env.api_setWriteLevel('3-1', 'easy'), 'easy');
  assert.equal(env.api_teacherView('3-1').writeLevel, 'easy');
  assert.equal(env.api_setWriteLevel('3-1', 'hack'), '');
  env.api_setWriteLevel('3-1', 'easy');
  assert.throws(() => env.api_setWriteLevel('3-2', 'easy'), /担当学級ではありません/);
  assert.equal(makeEnv(env.book, K1).api_init().writeLevel, 'easy');
  assert.equal(makeEnv(env.book, K3).api_init().writeLevel, '');
});

test('児童画面のボタンのオン・オフ: 先生が担当学級だけ保存し、その学級の児童に届く（読み直しはキャッシュから）', () => {
  const s = base(), t = makeEnv(s, T);
  assert.deepEqual(Array.from(t.api_teacherView('3-1').gates), []);
  // 知らないキー・重なりは捨て、決まった順に並べる
  assert.deepEqual(Array.from(t.api_setGates('3-1', ['s.rnd', 'm.write', 'x.bad', 'm.write'])), ['m.write', 's.rnd']);
  assert.throws(() => t.api_setGates('3-2', ['m.read']), /担当学級ではありません/);
  assert.equal(t.book['設定'].find((r) => r[0] === 'gates:3-1')[1], 'm.write,s.rnd');
  assert.deepEqual(Array.from(t.api_teacherView('3-1').gates), ['m.write', 's.rnd']);
  const kid = makeEnv(Object.assign(t.book, { __cache: s.__cache }), K1);
  assert.deepEqual(Array.from(kid.api_init().gates), ['m.write', 's.rnd']);
  assert.deepEqual(Array.from(kid.api_gates()), ['m.write', 's.rnd']);
  const before = kid.calls.n;
  assert.deepEqual(Array.from(kid.api_gates()), ['m.write', 's.rnd']);
  assert.equal(kid.calls.n, before, '2回目からは シートを読まない');
  t.api_setGates('3-1', []); // 先生が戻すと、キャッシュも すぐ変わる
  assert.deepEqual(Array.from(kid.api_gates()), []);
  assert.deepEqual(Array.from(makeEnv(Object.assign(t.book, { __cache: {} }), K3).api_gates()), []); // 3年2組には届かない
  assert.throws(() => t.api_gates(), /児童のアカウントではありません/);
});

test('過年度の消去: 名簿の列の順が違っても、見出しで メール・名前を探して消す', () => {
  const s = base();
  s.名簿 = [['番号', '名前', 'メール', '学年', '組'], [1, 'あおい', K1, 3, 1], [2, 'はると', K2, 3, 1], [1, 'ゆい', K3, 3, 2]];
  const env = makeEnv(s, T2);
  env.api_archiveSave('2025');
  assert.equal(env.api_archiveView('2025').remaining, 4); // 名簿3行＋進捗1行
  const res = env.api_archiveAnonymize('2025', '2025');
  assert.equal(res.remaining, 0);
  const r = env.book['名簿2025'];
  assert.deepEqual(r.slice(1).map((x) => [x[1], x[2]]), [['', '児童001'], ['', '児童002'], ['', '児童003']]);
  assert.deepEqual(r.slice(1).map((x) => [x[0], x[3], x[4]]), [[1, 3, 1], [2, 3, 1], [1, 3, 2]]); // ほかの列はそのまま
  assert.equal(env.book['進捗2025'][1][0], '児童001'); // 進捗（アプリが書く決まった列の順）も同じIDで、名簿との結合を保つ
  assert.ok(!JSON.stringify(env.book['名簿2025']).includes('@') && !JSON.stringify(env.book['進捗2025']).includes('@'));
  const v = env.api_archiveView('2025');
  assert.equal(v.anonymized, true);
  assert.equal(v.classes.find((c) => c.klass === '3-1').students, 2); // 消したあとも学級の集計が読める
});

test('過年度の消去: メールの列が見つからなければ、何も書き換えずに止める（消したと記録しない）', () => {
  const s = base();
  const env = makeEnv(s, T2);
  env.api_archiveSave('2025');
  env.book['名簿2025'][0][0] = 'mail'; // 見出しを手で書き換えた
  const before = JSON.stringify(env.book['名簿2025']);
  assert.throws(() => env.api_archiveAnonymize('2025', '2025'), /「メール」の列が見つかりません/);
  assert.equal(JSON.stringify(env.book['名簿2025']), before);
  assert.equal(env.book['設定'].find((r) => r[0] === 'archLog:2025'), undefined);
});

test('ぶんかい: 先生が自作問題を保存すると学級の児童へ届く（キャッシュ経由・他学級は見えない）', () => {
  const s = base(), t = makeEnv(s, T);
  const list = [{ id: 'cx1', segs: [{ t: 'あした', r: '修', m: 3 }, { t: 'はなが', r: '主', m: 0 }, { t: 'さいた。', r: '述', m: 0 }] }];
  assert.equal(t.api_setBunkai('3-1', JSON.stringify(list)).length, 1);
  // 設定シートに bunkai:<学級> のキーで入っている
  assert.equal(t.book['設定'].find((r) => r[0] === 'bunkai:3-1')[1], JSON.stringify(list));
  const kid = makeEnv(Object.assign(t.book, { __cache: s.__cache }), K1);
  assert.deepEqual(kid.api_bunkai()[0].segs[1].r, '主');
  const kid2 = makeEnv(Object.assign(t.book, { __cache: {} }), K3);
  assert.equal(kid2.api_bunkai().length, 0); // 3年2組には届かない
  assert.throws(() => t.api_bunkai(), /児童のアカウントではありません/);
  assert.throws(() => makeEnv(t.book, K1).api_setBunkai('3-1', '[]'), /担当学級|先生のアカウント/);
});

test('ぶんかい: 形の違う自作問題は落とす（述語2つ・係り先なしの修飾語など）', () => {
  const t = makeEnv(base(), T);
  const bad = [{ id: 'cx2', segs: [{ t: 'a', r: '述', m: 0 }, { t: 'b', r: '述', m: 0 }] }];
  assert.equal(t.api_setBunkai('3-1', JSON.stringify(bad)).length, 0);
});

test('先生の集計: ぶんかいの問題ごとに [答えた人数, 最後がまちがいの人数, 役割まちがい, 係り先まちがい]', () => {
  const s = base();
  s.進捗[1] = [K1, '{}', '{}', JSON.stringify({ sel: {}, done: {}, bunkai: { b01: [3, 2, 1790000000000, 1790000000000, 5, 7] } })];
  const v = makeEnv(s, T).api_teacherView('3-1');
  assert.deepEqual(JSON.parse(JSON.stringify(v.stats.perProblem['b01'])), [1, 1, 5, 7]);
  assert.equal(v.bunkai.length, 0);
});

test('漢字テストの範囲: 送りがなで出す字の印を保存する（範囲の字の中だけ・漢字だけ）', () => {
  const env = makeEnv(base(), T);
  const t = env.api_setTests('3-1', JSON.stringify({ active: 't1', list: [{ id: 't1', label: '9月', chars: '悪安暑', okuri: '悪x港暑悪' }] }));
  assert.equal(t.list[0].okuri, '悪暑');
  assert.equal(makeEnv(env.book, K1).api_init().test.okuri, '悪暑');
});

test('れんしゅうプリントの点: 保存して、先生画面に 直近2週間の平均点（古い回・形の違う回は入れない）', () => {
  const env = makeEnv(base(), K2), now = Date.now(), D = 86400000;
  env.api_save(JSON.stringify({ read: {}, write: {}, sel: {}, done: {}, tp: { [now - D]: [80, 50], [now - 2 * D]: [60, 10], [now - 20 * D]: [0, 50], [now]: [500, 10], x: [50, 10], [now - 3 * D]: [100, 10, 1], [now - 4 * D]: [100, 10, 2] } }));
  const row = env.book['進捗'].find((r) => r[0] === K2);
  assert.equal(Object.keys(JSON.parse(row[3]).tp).length, 4); // ヒントあり [点, 問題数, 1] は残り、3つめが1以外は捨てる
  const T2 = makeEnv(env.book, T).api_teacherView('3-1').students.find((k) => k.name === 'はると').tp;
  assert.deepEqual({ ...T2 }, { avg: 70, n: 2, hint: 1 }); // ヒントありは平均に入れず 回数だけ
});

// ---- 説明文を書く（§28）
const sakuWork = (id, text, extra = {}) => JSON.stringify({ id, text, mode: 'tpl', ...extra });
test('説明文を書く: 児童は自分の作品だけ保存・一覧でき、ほかの児童の作品は書きかえられない', () => {
  const sheets = base();
  let env = makeEnv(sheets, K1);
  const r = JSON.parse(env.api_sakuSave(sakuWork('wabc01', '　　　すがたをかえる米\nabc')));
  assert.equal(r.text, '　　　すがたをかえる米\nａｂｃ', '半角は全角にそろえる');
  env.api_sakuSave(sakuWork('wabc02', '二つ目'));
  const mine = JSON.parse(env.api_sakuMine());
  assert.equal(mine.works.length, 2); assert.equal(mine.share, false);
  sheets.作文 = env.book['作文'];
  env = makeEnv(sheets, K2);
  assert.throws(() => env.api_sakuSave(sakuWork('wabc01', 'のっとり')), /ほかの人/);
  assert.equal(JSON.parse(env.api_sakuMine()).works.length, 0);
  assert.throws(() => makeEnv(sheets, T).api_sakuSave(sakuWork('wabc09', 'x')), /児童/);
});
test('説明文を書く: 見せる作品は1人1つ（見せるにすると自分のほかの作品が外れる）', () => {
  const sheets = base(); const env = makeEnv(sheets, K1);
  env.api_sakuSave(sakuWork('wshow1', 'a', { show: true }));
  env.api_sakuSave(sakuWork('wshow2', 'b', { show: true }));
  const w = JSON.parse(env.api_sakuMine()).works;
  assert.deepEqual(w.filter((x) => x.show).map((x) => x.id), ['wshow2']);
});
test('説明文を書く: 友だちの文は 先生が開いた間だけ、同じ学級の見せる作品の本文だけ', () => {
  const sheets = base();
  let env = makeEnv(sheets, K1); env.api_sakuSave(sakuWork('wk1aaa', 'あおいの文', { show: true })); env.api_sakuSave(sakuWork('wk1bbb', '見せない文')); sheets.作文 = env.book['作文'];
  env = makeEnv(sheets, K3); env.api_sakuSave(sakuWork('wk3aaa', '2組の文', { show: true })); sheets.作文 = env.book['作文'];
  env = makeEnv(sheets, K2);
  assert.deepEqual(JSON.parse(env.api_sakuFriends()), { share: false, works: [] }, '閉じている間は何も返さない');
  const t = makeEnv(sheets, T); t.api_sakuShare('3-1', true); sheets.設定 = t.book['設定']; sheets.__cache = {};
  env = makeEnv(sheets, K2);
  const f = JSON.parse(env.api_sakuFriends());
  assert.equal(f.share, true);
  assert.deepEqual(f.works.map((w) => w.text), ['あおいの文']);
  assert.deepEqual(Object.keys(f.works[0]).sort(), ['id', 'mode', 'text'], 'メール・コメントは返さない（mode は説明文とレポートの区別だけ）');
  assert.throws(() => makeEnv(sheets, T).api_sakuShare('3-2', true), /担当/);
});
test('説明文を書く: 先生は担当学級の作品にコメントでき、児童の保存はコメントの列を上書きしない', () => {
  const sheets = base();
  let env = makeEnv(sheets, K1); env.api_sakuSave(sakuWork('wcmt01', '題\n名\n　本文')); sheets.作文 = env.book['作文'];
  const t = makeEnv(sheets, T);
  const v = JSON.parse(t.api_sakuTeacher('3-1'));
  assert.equal(v.students.find((k) => k.name === 'あおい').works[0].id, 'wcmt01');
  assert.ok(!JSON.stringify(v).includes('@'), '先生画面にもメールは送らない');
  t.api_sakuComment('3-1', 'wcmt01', 2, 'よく書けたね');
  sheets.作文 = t.book['作文'];
  assert.throws(() => makeEnv(sheets, T).api_sakuTeacher('3-2'), /担当/);
  assert.throws(() => makeEnv(sheets, T).api_sakuComment('3-2', 'wcmt01', 2, 'x'), /担当/);
  env = makeEnv(sheets, K1);
  // 児童が古いコメント（なし）を持ったまま保存しても、先生のコメントは残る
  env.api_sakuSave(JSON.stringify({ id: 'wcmt01', text: '題\n名\n　本文を直した', comments: {} }));
  const w = JSON.parse(env.api_sakuMine()).works[0];
  assert.equal(w.comments[2].t, 'よく書けたね'); assert.equal(w.comments[2].read, false);
  env.api_sakuRead('wcmt01', 2);
  assert.equal(JSON.parse(env.api_sakuMine()).works[0].comments[2].read, true);
});
test('説明文を書く: 消した作品は一覧に出ない（行は残す）', () => {
  const sheets = base(); const env = makeEnv(sheets, K1);
  env.api_sakuSave(sakuWork('wdel01', 'a')); env.api_sakuDelete('wdel01');
  assert.equal(JSON.parse(env.api_sakuMine()).works.length, 0);
  assert.equal(env.book['作文'].length, 2);
});
test('説明文を書く: 過年度に残し、消去でメールと本文の名前の行（2行目）を消す', () => {
  const sheets = base();
  let env = makeEnv(sheets, K1); env.api_sakuSave(sakuWork('warc01', '題名\nあおい　たろう\n　本文')); sheets.作文 = env.book['作文'];
  env = makeEnv(sheets, T2);
  env.api_archiveSave('2025');
  assert.ok(env.book['作文2025'], '作文も写す');
  env.api_archiveAnonymize('2025', '2025');
  const row = env.book['作文2025'][1];
  assert.ok(!String(row[1]).includes('@'));
  assert.equal(row[3], '題名\n\n　本文');
  const id = env.book['名簿2025'].find((r) => r[3] === 1 && r[2] === 1)[0];
  assert.equal(row[1], id, '名簿と同じ番号に置きかえる');
  assert.equal(env.book['作文'][1][1], K1, '今年度の作文はそのまま');
});

// ---- 学習BASE の中で動く時（learning-base が Code.js を関数に包み、LB_APP_COMMIT などを渡す）
function makeBaseEnv(sheets, email, props = { KANZI_SS_ID: 'KANZI' }) {
  const ctx = makeEnv(sheets, email);
  const book = ctx.SpreadsheetApp.getActiveSpreadsheet();
  ctx.opened = [];
  ctx.SpreadsheetApp = { getActiveSpreadsheet: () => { throw new Error('学習BASE には付属のスプレッドシートが無い'); }, openById: (id) => { ctx.opened.push(id); return book; } };
  ctx.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => (k in props ? props[k] : null) }) };
  ctx.HtmlService = { createHtmlOutput: (h) => ({ html: h, setTitle() { return this; }, addMetaTag() { return this; } }) };
  ctx.LB_FILES = { 'kanzi/shell': fs.readFileSync(new URL('../dist/shell.html', import.meta.url), 'utf8') };
  vm.runInContext("var LB_APP_COMMIT = '0123456789abcdef0123456789abcdef01234567', LB_APP_REPO = 'sankisuguya-create/kanzi'; Sched.VER = 'abc1234';", ctx);
  return ctx;
}
test('学習BASE: データは台帳（無ければ KANZI_SS_ID）のスプレッドシート。一時保存の名前に kanzi: を付ける。単体の時は今まで通り', () => {
  const sheets = base();
  const ctx = makeBaseEnv(sheets, K1);
  const info = ctx.lbApi_('api_init', []);
  assert.equal(info.role, 'student'); assert.equal(info.klass, '3-1'); assert.equal(info.ver, 'abc1234');
  assert.deepEqual(ctx.opened, ['KANZI'], '1回の実行で1回だけ開く');
  ctx.lbApi_('api_gates', []);
  assert.ok(Object.keys(sheets.__cache).length > 0 && Object.keys(sheets.__cache).every((k) => k.startsWith('kanzi:')), JSON.stringify(Object.keys(sheets.__cache)));
  assert.equal(ctx.lbReady_(), true);
  const none = makeBaseEnv(base(), K1, {});
  assert.equal(none.lbReady_(), false);
  assert.throws(() => none.lbApi_('api_init', []), /app_sheets/);
  const alone = makeEnv(base(), K1);
  assert.equal(alone.inBase_(), false);
  assert.equal(alone.api_init().klass, '3-1', '単体では付いているスプレッドシート');
});
test('学習BASE: 画面から呼べるのは api_ の関数だけ。Code.js の api_ は全部 窓口の表にある', () => {
  const ctx = makeBaseEnv(base(), T);
  for (const bad of ['setup', 'doGet', 'me_', 'anonymize_', 'constructor', 'toString', '__proto__', 'ss_']) assert.throws(() => ctx.lbApi_(bad, []), /呼べない関数/, bad);
  const src = fs.readFileSync(new URL('../gas/Code.js', import.meta.url), 'utf8');
  const all = [...src.matchAll(/^function (api_[A-Za-z]+)\(/gm)].map((m) => m[1]);
  const table = src.match(/var API = \{([^}]*)\}/)[1];
  assert.ok(all.length >= 20);
  for (const f of all) assert.ok(new RegExp('\\b' + f + ': ' + f + '\\b').test(table), '窓口の表に無い: ' + f);
  assert.equal(ctx.lbApi_('api_init', []).role, 'teacher');
});
test('学習BASE: 枠だけを返し、プログラムは jsDelivr から版で固定して読む。版ずれの検知はサーバーの版と同じ。呼び出しは学習BASE の窓口へ', () => {
  const ctx = makeBaseEnv(base(), K1);
  const html = ctx.doGet().html;
  const srcs = [...html.matchAll(/<script src="([^"]+)"/g)].map((m) => m[1]);
  const index = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const want = [...index.matchAll(/<script src="([^"]+)"/g)].map((m) => 'https://cdn.jsdelivr.net/gh/sankisuguya-create/kanzi@0123456789abcdef0123456789abcdef01234567/' + m[1]);
  assert.deepEqual(srcs, want, 'index.html と同じ順で、全部が版つきの jsDelivr');
  assert.ok(!/@main|@latest/.test(html));
  assert.match(html, /<meta name="kanzi-ver" content="abc1234">/);
  assert.ok(html.indexOf('window.LB_GAS=') > 0 && html.indexOf('window.LB_GAS=') < html.indexOf('src/data.js'), '差し替えはプログラムより前');
  assert.match(html, /lbCall\("app:kanzi",fn,args\)/);
  assert.ok(html.length < 100000, '枠は小さい（' + html.length + '字）');
  assert.ok(!html.includes('fonts/mori-jp'), '同梱フォントは参照しない');
  // 画面の側：LB_GAS があればそれを通す
  const calls = [];
  const win = { LB_GAS: (fn, args) => { calls.push([fn, args]); return Promise.resolve({ role: 'unknown' }); }, google: { script: { run: {} } }, localStorage: { getItem: () => null, setItem() {} }, document: {}, navigator: {} };
  win.window = win; vm.createContext(win);
  for (const f of ['scheduler.js', 'genko.js', 'platform.js']) vm.runInContext(fs.readFileSync(new URL('../src/' + f, import.meta.url), 'utf8'), win);
  win.Platform.init();
  assert.deepEqual(JSON.parse(JSON.stringify(calls[0])), ['api_init', []]);
});

// ---- 段階2b：名簿と担当を学習BASE に切り替える（所有者だけ・照らし合わせて食い違いが0件の時だけ）
function withBase(ctx, roster, { owner = true, props, fy = 2026, past = {} } = {}) {
  ctx.Base = {
    fy: () => fy,
    roster: (y) => (y === undefined || y === fy ? roster : past[y] || []),
    classKey: (g, c) => Number(g) + '-' + String(c).replace(/組$/, ''),
    me: () => ({ role: /@edu\./.test(ctx.Session.getActiveUser().getEmail()) ? 'teacher' : 'child' }),
    canSeeClass: (mail) => /@edu\.nishi\.or\.jp$/.test(mail)
  };
  const store = props || { KANZI_SS_ID: 'KANZI' };
  ctx.PropertiesService = { getScriptProperties: () => ({ getProperty: (k) => (k in store ? store[k] : null), setProperty: (k, v) => { store[k] = v; }, deleteProperty: (k) => { delete store[k]; } }) };
  ctx.Session.getEffectiveUser = () => ({ getEmail: () => (owner ? ctx.Session.getActiveUser().getEmail() : 'owner@edu.nishi.or.jp') });
  ctx.store = store;
  return ctx;
}
const BASE_ROSTER = [
  { mail: K1, grade: 3, cls: '1', no: 1, name: 'あおい' }, { mail: K2, grade: 3, cls: '1組', no: 2, name: 'はると' }, { mail: K3, grade: 3, cls: '2', no: 1, name: 'ゆい' },
  { mail: '', lid: 'Lx', grade: 3, cls: '1', no: 30, name: '転入' }];
test('名簿の切り替え：照らし合わせ（漢字の森だけにいる児童・学級が違う児童・学級の無い設定）。0件なら切り替えられ、児童・先生は学習BASE の名簿と担当で動く', () => {
  const sheets = base(); sheets.設定.push(['grades:3-1', '3'], ['grades:4-9', '4']);
  const ctx = withBase(makeBaseEnv(sheets, T), BASE_ROSTER);
  let c = ctx.api_lbRosterCheck();
  assert.equal(c.using, 'sheet'); assert.equal(c.ok, false);
  assert.deepEqual(JSON.parse(JSON.stringify(c.orphanSettings)), ['grades:4-9']);
  assert.equal(c.kanziOnly.length, 0); assert.equal(c.classMoved.length, 0, '「1組」は 1 と同じ学級');
  assert.throws(() => ctx.api_lbRosterUse(true), /食い違い/);
  assert.equal(ctx.store.KANZI_ROSTER, undefined, '食い違いがあれば切り替えない');
  sheets.設定.pop();
  const ctx2 = withBase(makeBaseEnv(sheets, T), BASE_ROSTER);
  c = ctx2.api_lbRosterUse(true);
  assert.equal(c.using, 'base'); assert.equal(ctx2.store.KANZI_ROSTER, 'base');
  // 先生：担当のシートに無い 3-2 も見られる（教師ドメインは全学級。作文も同じ入口）
  const tv = withBase(makeBaseEnv(sheets, T), BASE_ROSTER, { props: ctx2.store });
  assert.deepEqual(JSON.parse(JSON.stringify(tv.lbApi_('api_init', []).classes)), ['3-1', '3-2']);
  assert.ok(tv.lbApi_('api_teacherView', ['3-2']));
  // 児童：学習BASE の名簿の学級で開く。メールの無い転入生は扱わない
  const kv = withBase(makeBaseEnv(sheets, K3), BASE_ROSTER, { props: ctx2.store });
  assert.equal(kv.lbApi_('api_init', []).klass, '3-2');
  // 年度の保存：名簿YYYY は学習BASE の名簿から
  tv.api_archiveSave(2026);
  const kept = tv.book.名簿2026;
  assert.equal(kept.length, 1 + 3); assert.ok(kept.some((r) => r[0] === K3 && r[2] === '2'));
  // 元に戻せる
  const back = withBase(makeBaseEnv(sheets, T), BASE_ROSTER, { props: ctx2.store });
  assert.equal(back.api_lbRosterUse(false).using, 'sheet');
});
test('年度の保存：4月に名簿が入れ替わった後は、学習BASE が残した前の年度の名簿から写す。無ければ何も書かずに止める', () => {
  const NEXT = [{ mail: K1, grade: 4, cls: '2', no: 5, name: 'あおい' }, { mail: K2, grade: 4, cls: '1', no: 9, name: 'はると' }];
  const props = { KANZI_SS_ID: 'KANZI', KANZI_ROSTER: 'base' };
  const april = (past) => withBase(makeBaseEnv(base(), T), NEXT, { props: { ...props }, fy: 2027, past });
  const ok = april({ 2026: BASE_ROSTER });
  ok.lbApi_('api_archiveSave', ['2026']); // 画面からは文字で届く
  assert.deepEqual(ok.book.名簿2026.slice(1).map((r) => [r[0], r[1], r[2]]), [[K1, 3, '1'], [K2, 3, '1'], [K3, 3, '2']], '前の年度の組');
  assert.ok(ok.book.進捗2026);
  const no = april({});
  assert.throws(() => no.lbApi_('api_archiveSave', ['2026']), /見つからない/);
  assert.equal(no.book.名簿2026, undefined); assert.equal(no.book.進捗2026, undefined, '後で押し直せる');
  no.lbApi_('api_archiveSave', ['2027']);
  assert.deepEqual(no.book.名簿2027.slice(1).map((r) => r[1] + '-' + r[2]), ['4-2', '4-1'], '今年度は いまの名簿');
});
test('年度の欄の初めの値：4〜6月は、残していなければ前の年度', () => {
  const src = fs.readFileSync(new URL('../src/app.js', import.meta.url), 'utf8');
  const f = vm.runInNewContext(src.match(/function schoolYear\(now\).*\n/)[0] + src.match(/function archDefaultYear[\s\S]*?\n  }\n/)[0] + ';archDefaultYear');
  const at = (y, m) => new Date(y, m - 1, 10);
  assert.equal(f([], at(2027, 3)), 2026); assert.equal(f([], at(2027, 4)), 2026); assert.equal(f([], at(2027, 6)), 2026);
  assert.equal(f([{ year: '2026' }], at(2027, 4)), 2027); assert.equal(f([], at(2027, 7)), 2027);
});
test('名簿の切り替え：所有者だけ。単体の GAS では使えない', () => {
  const ctx = withBase(makeBaseEnv(base(), T), BASE_ROSTER, { owner: false });
  assert.throws(() => ctx.api_lbRosterCheck(), /所有者/);
  assert.throws(() => ctx.api_lbRosterUse(true), /所有者/);
  assert.throws(() => makeEnv(base(), T).api_lbRosterCheck(), /所有者/);
  const kanziOnly = withBase(makeBaseEnv(base(), T), BASE_ROSTER.slice(1));
  const c = kanziOnly.api_lbRosterCheck();
  assert.equal(c.kanziOnly.length, 1); assert.equal(c.kanziOnly[0].klass, '3-1');
});

test('説明文を書く: 段落を入れかえて保存すると、先生のコメントの付け先も移る', () => {
  const sheets = base();
  let env = makeEnv(sheets, K1); env.api_sakuSave(sakuWork('wmove1', '題\n名\nあ\nい')); sheets.作文 = env.book['作文'];
  const t = makeEnv(sheets, T); t.api_sakuComment('3-1', 'wmove1', 2, 'あへのコメント'); sheets.作文 = t.book['作文'];
  env = makeEnv(sheets, K1);
  env.api_sakuSave(JSON.stringify({ id: 'wmove1', text: '題\n名\nい\nあ', remap: { 2: 3, 3: 2, 1: 5 } }));
  const w = JSON.parse(env.api_sakuMine()).works[0];
  assert.equal(w.text, '題\n名\nい\nあ');
  assert.deepEqual(Object.keys(w.comments), ['3']); assert.equal(w.comments[3].t, 'あへのコメント');
});
test('説明文を書く: 学級の列がスプレッドシートで日付（3-1 → 3月1日）に変わっても、先生画面と友だちの文に出る', () => {
  const sheets = base();
  let env = makeEnv(sheets, K1); env.api_sakuSave(sakuWork('wdate1', 'あおいの文', { show: true }));
  // 本番のスプレッドシートは "3-1" という文字を日付と読みかえる（appendRow・setValues のどちらでも）。ここで同じ状態を作る
  env.book['作文'][1][2] = new Date(2026, 2, 1);
  sheets.作文 = env.book['作文'];
  const v = JSON.parse(makeEnv(sheets, T).api_sakuTeacher('3-1'));
  assert.equal(v.students.find((k) => k.name === 'あおい').works.length, 1, '先生画面に出る');
  const t = makeEnv(sheets, T); t.api_sakuShare('3-1', true); sheets.設定 = t.book['設定']; sheets.__cache = {};
  assert.deepEqual(JSON.parse(makeEnv(sheets, K2).api_sakuFriends()).works.map((w) => w.text), ['あおいの文'], '友だちの文に出る');
  makeEnv(sheets, T).api_sakuComment('3-1', 'wdate1', 2, 'コメント');
});
test('説明文を書く: 学級は文字として書く（日付に読みかえられないよう先頭に \' を付ける）', () => {
  const sheets = base(); const env = makeEnv(sheets, K1);
  env.api_sakuSave(sakuWork('wtext1', 'a'));
  assert.equal(env.book['作文'][1][2], "'3-1");
  env.api_sakuSave(sakuWork('wtext1', 'b'));
  assert.equal(env.book['作文'][1][2], "'3-1");
});

test('説明文を書く: 先生の修正案を足す・取り消す。児童が済ませたら外れ、段落の入れかえで移る', () => {
  const sheets = base();
  let env = makeEnv(sheets, K1); env.api_sakuSave(sakuWork('wfix01', '題\n名\n　米をたべる\n　もち')); sheets.作文 = env.book['作文'];
  const t = makeEnv(sheets, T);
  let fx = JSON.parse(t.api_sakuFix('3-1', 'wfix01', JSON.stringify({ line: 2, start: 3, from: 'たべる', to: '食べる' })));
  assert.equal(fx.length, 1);
  assert.throws(() => t.api_sakuFix('3-1', 'wfix01', JSON.stringify({ line: 2, start: 0, from: 'ない字', to: 'x' })), /書きかえた/);
  assert.throws(() => makeEnv(sheets, T).api_sakuFix('3-2', 'wfix01', '{}'), /担当/);
  fx = JSON.parse(t.api_sakuFix('3-1', 'wfix01', JSON.stringify({ line: 3, start: 1, from: 'もち', to: '餅' })));
  fx = JSON.parse(t.api_sakuFixDel('3-1', 'wfix01', fx[1].id));
  assert.equal(fx.length, 1);
  sheets.作文 = t.book['作文'];
  env = makeEnv(sheets, K1);
  let w = JSON.parse(env.api_sakuMine()).works[0];
  assert.equal(w.fixes[0].to, '食べる', '児童に届く');
  // 児童が段落を入れかえて保存 → 修正案の段落も移る（児童の保存は修正案の列を消さない）
  env.api_sakuSave(JSON.stringify({ id: 'wfix01', text: '題\n名\n　もち\n　米をたべる', remap: { 2: 3, 3: 2 } }));
  w = JSON.parse(env.api_sakuMine()).works[0];
  assert.equal(w.fixes[0].line, 3);
  // なおす: 本文に当てて、済ませた修正案を外す
  env.api_sakuSave(JSON.stringify({ id: 'wfix01', text: '題\n名\n　もち\n　米を食べる', fixDone: [w.fixes[0].id] }));
  w = JSON.parse(env.api_sakuMine()).works[0];
  assert.equal(w.fixes.length, 0); assert.equal(w.text, '題\n名\n　もち\n　米を食べる');
});
test('説明文を書く: 前の版のシート（なおしの列がない）にも見出しを足して使える', () => {
  const sheets = base();
  sheets.作文 = [['作品', 'メール', '学級', '本文', '型', '見せる', 'コメント', '更新'], ['wold01', K1, "'3-1", '題\n名\n　米', 'tpl', false, '{}', 1]];
  const t = makeEnv(sheets, T);
  t.api_sakuFix('3-1', 'wold01', JSON.stringify({ line: 2, start: 1, from: '米', to: 'こめ' }));
  assert.equal(t.book['作文'][0][8], 'なおし');
  assert.equal(JSON.parse(t.book['作文'][1][8]).length, 1);
});

test('説明文を書く: 消すと 本文・コメント・修正案も消え、端末の控えから送り直しても戻らない', () => {
  const sheets = base();
  let env = makeEnv(sheets, K1); env.api_sakuSave(sakuWork('wera01', '題\n名\n　ひみつの文')); sheets.作文 = env.book['作文'];
  const t = makeEnv(sheets, T); t.api_sakuComment('3-1', 'wera01', 2, 'コメント'); sheets.作文 = t.book['作文'];
  env = makeEnv(sheets, K1); env.api_sakuDelete('wera01');
  const row = env.book['作文'][1];
  assert.equal(row[4], 'del'); assert.equal(row[3], '', '本文を消す'); assert.equal(row[6], '', 'コメントを消す');
  assert.equal(JSON.stringify(env.book['作文']).includes('ひみつ'), false);
  const r = JSON.parse(env.api_sakuSave(sakuWork('wera01', '題\n名\n　ひみつの文'))); // 別の端末の控えから
  assert.equal(r.deleted, true);
  assert.equal(JSON.parse(env.api_sakuMine()).works.length, 0);
  assert.deepEqual(JSON.parse(env.api_sakuMine()).deleted, ['wera01'], '消した番号を返す（端末の控えを捨てさせる）');
  sheets.作文 = env.book['作文'];
  assert.throws(() => makeEnv(sheets, K2).api_sakuSave(sakuWork('wera01', 'のっとり')), /ほかの人/);
});
test('説明文を書く: 先生は担当学級の作品を消せる（ほかの学級は消せない）', () => {
  const sheets = base();
  let env = makeEnv(sheets, K1); env.api_sakuSave(sakuWork('wtdel1', '題\n名\n　本文')); sheets.作文 = env.book['作文'];
  assert.throws(() => makeEnv(sheets, T).api_sakuTeacherDelete('3-2', 'wtdel1'), /担当/);
  const t = makeEnv(sheets, T); t.api_sakuTeacherDelete('3-1', 'wtdel1');
  assert.equal(t.book['作文'][1][3], '');
  sheets.作文 = t.book['作文'];
  assert.equal(JSON.parse(makeEnv(sheets, T).api_sakuTeacher('3-1')).students.find((k) => k.name === 'あおい').works.length, 0);
  assert.equal(JSON.parse(makeEnv(sheets, K1).api_sakuMine()).works.length, 0);
  assert.throws(() => makeEnv(sheets, T).api_sakuTeacherDelete('3-1', 'wtdel1'), /見つかりません/);
});
