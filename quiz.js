/* KEscudriñar quiz.js v1.6（書章節クイズ3：画面・端末への保存・同期）
 * 仕様書：KEscudriñar_クイズ機能_仕様書_v1.6.md（同じ版）
 * v1.4の変更：問題文に【聖句本文】＜含まれる原則＞＜考慮すべき場面＞を足した（qAddBlock）。不正解の答え画面では聖句本文を繰り返さない。
 * v1.5の変更：問題文の順番を、【聖句本文】→【意味】→【例え】→＜含まれる原則＞→＜考慮すべき場面＞にした（聖句本文を先頭へ）。
 * v1.6の変更：進み具合の表示を「もんだい 1 / 5」から「問題 1 / 5」へ（quizcore.js の「まちがい」も「間違い」へ）。
 * 先に読み込むもの：versetable.js（節数の表）・quizcore.js（計算）。app.js より前に読み込む。
 * app.js の道具（state・el・$・clear・lsGet・lsSet・lsDel）は、画面を描くときに使う（読み込み時には使わない）。
 * 保管された文章・メモは、必ず textContent で出す（HTMLとして解釈しない）。 */
'use strict';

var Q = {
  phase: 'start',            // start / ask / ans / result
  loaded: false,
  queue: [],                 // まだ送っていない記録
  cache: { stats: {}, memos: {}, streak: 0, today: null, at: '' },
  set: null,                 // {id, qs:[{noteId, refText, choices, correctIndex, pat}], i, results:[], hintUsed, hintOpen, picked}
  syncMsg: '', syncing: null, lineStatus: {},
  timer: null, memoBox: null
};
var QDB = 'kescudrinar-quiz', QSTORE_Q = 'queue', QSTORE_C = 'cache';
var Q_MAX_QUEUE = 1000, Q_BATCH = 20, Q_MEMO_MAX = 300, Q_AUTO_MS = 1500;

/* ---------- 端末への保存（IndexedDB。使えないときは、画面を開いている間だけ覚える） ---------- */
function qOpen() {
  return new Promise(function (res, rej) {
    if (!window.indexedDB) { rej(new Error('no idb')); return; }
    var r = indexedDB.open(QDB, 1);
    r.onupgradeneeded = function () {
      r.result.createObjectStore(QSTORE_Q, { keyPath: 'id' });
      r.result.createObjectStore(QSTORE_C);
    };
    r.onsuccess = function () { res(r.result); };
    r.onerror = function () { rej(r.error); };
  });
}
function qTx(store, mode, fn) {
  return qOpen().then(function (db) {
    return new Promise(function (res, rej) {
      var tx = db.transaction(store, mode), out = fn(tx.objectStore(store));
      tx.oncomplete = function () { res(out && out.result !== undefined ? out.result : undefined); };
      tx.onerror = function () { rej(tx.error); };
    });
  });
}
function qLoad() {
  if (Q.loaded) return Promise.resolve();
  return qTx(QSTORE_Q, 'readonly', function (s) { return s.getAll(); })
    .then(function (all) { Q.queue = (all || []).sort(function (a, b) { return String(a.at).localeCompare(String(b.at)); }); })
    .catch(function () {})
    .then(function () { return qTx(QSTORE_C, 'readonly', function (s) { return s.get('main'); }).catch(function () { return null; }); })
    .then(function (c) { if (c && c.stats && c.memos) Q.cache = c; Q.loaded = true; });
}
function qEnqueue(ev) {
  Q.queue.push(ev);
  if (Q.queue.length > Q_MAX_QUEUE) Q.queue = Q.queue.slice(Q.queue.length - Q_MAX_QUEUE);
  return qTx(QSTORE_Q, 'readwrite', function (s) { return s.put(ev); }).catch(function () {});
}
function qDequeue(ids) {
  var gone = {}; ids.forEach(function (i) { gone[i] = 1; });
  Q.queue = Q.queue.filter(function (e) { return !gone[e.id]; });
  return qTx(QSTORE_Q, 'readwrite', function (s) { ids.forEach(function (i) { s.delete(i); }); }).catch(function () {});
}
function qSaveCache() {
  return qTx(QSTORE_C, 'readwrite', function (s) { return s.put(Q.cache, 'main'); }).catch(function () {});
}
/** ログアウト用：クイズの控え（未送信の記録も）をすべて消す。 */
function quizClearAll() {
  Q.queue = []; Q.cache = { stats: {}, memos: {}, streak: 0, today: null, at: '' }; Q.set = null; Q.phase = 'start'; Q.loaded = false; Q.syncMsg = ''; Q.lineStatus = {};
  ['kq_prev', 'kq_pats'].forEach(function (k) { try { lsDel(k); } catch (e) {} });
  return new Promise(function (res) {
    try { var r = indexedDB.deleteDatabase(QDB); r.onsuccess = r.onerror = r.onblocked = function () { res(); }; } catch (e) { res(); }
  });
}

/* ---------- 小さな道具 ---------- */
function qRng() { return Math.random(); }
function qToday() { return QC.jstDate(new Date().toISOString()); }
function qPending(t) { return Q.queue.filter(function (e) { return e.t === t; }); }
function qNames() {
  var m = {}; state.data.books.forEach(function (b) { m[b.no] = b.name; }); return m;
}
function qJson(k, d) { try { return JSON.parse(lsGet(k) || '') || d; } catch (e) { return d; } }
function qEligible() {
  if (!state.data || !state.idx) return [];
  var out = [];
  state.data.notes.forEach(function (n) {
    var refs = state.idx.refsByNote[n.id];
    if (!refs || !refs.length) return;
    if (!(String(n.meaning || '').trim() || String(n.analogy || '').trim())) return;
    out.push({ id: n.id, refs: refs.map(function (r) { return { startKey: r.startKey, endKey: r.endKey }; }) });
  });
  return out;
}

/* ---------- セットをつくる ---------- */
function qBuildSet() {
  var cands = qEligible();
  if (!cands.length) return null;
  var stats = QC.mergeStats(Q.cache.stats, Q.queue);
  var names = qNames(), today = qToday();
  var prev = qJson('kq_prev', []), hist = qJson('kq_pats', []);
  var qs = [], blocked = [], left = cands.slice();
  for (var round = 0; round < 4 && qs.length < QC.SET_SIZE && left.length; round++) {
    var chosen = QC.pickNotes(left, stats, prev, today, qRng, QC.SET_SIZE - qs.length, blocked);
    if (!chosen.length) break;
    var tried = {};
    chosen.forEach(function (c) {
      tried[c.id] = 1;
      var first = state.idx.refsByNote[c.id][0];
      var correct = { b: first.bookNo, c1: first.c1, v1: first.v1, c2: first.c2, v2: first.v2 };
      var made = QC.makeChoices(correct, c.refs, KEQ_VERSES, names, qRng, hist);
      if (!made) return;
      hist.push(made.pat);
      blocked = blocked.concat(c.refs);
      qs.push({ noteId: c.id, choices: made.choices, correctIndex: made.correctIndex, pat: made.pat });
    });
    left = left.filter(function (c) { return !tried[c.id]; });
  }
  if (!qs.length) return null;
  lsSet('kq_pats', JSON.stringify(hist.slice(-2)));
  lsSet('kq_prev', JSON.stringify(qs.map(function (q) { return q.noteId; })));
  return { id: QC.newId('s', qRng, Date.now()), qs: qs, i: 0, results: [], hintUsed: false, hintOpen: false, picked: -1 };
}

/* ---------- 同期（合言葉つき。記録をまとめて送り、成績・メモ・連続日数を受け取る） ---------- */
function qValidResp(j) {
  return j && j.ok === true && j.stats && typeof j.stats === 'object' && j.memos && typeof j.memos === 'object' &&
    typeof j.streak === 'number' && j.today && typeof j.today === 'object' && j.line && typeof j.line === 'object';
}
function qEvForSend(e) {
  var o = { t: e.t, id: e.id, at: e.at };
  if (e.t === 'ans') { o.note = e.note; o.ok = e.ok; o.hint = e.hint; o.pat = e.pat; o.set = e.set; }
  else if (e.t === 'memo') { o.note = e.note; o.memo = e.memo; }
  else if (e.t === 'set') { o.n = e.n; o.ok = e.ok; o.score = e.score; o.nohint = e.nohint; }
  return o;
}
function qSync() {
  if (!state.cfg.url || !state.cfg.pass) { Q.syncMsg = '設定でURLと合言葉を入れてください'; return Promise.resolve(); }
  if (Q.syncing) return Q.syncing;
  Q.syncMsg = '同期中…'; qRefreshStatus();
  var rounds = 0;
  function one() {
    var batch = Q.queue.slice(0, Q_BATCH);
    var body = JSON.stringify({ action: 'quizSync', pass: state.cfg.pass, events: batch.map(qEvForSend) });
    return fetch(state.cfg.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: body, redirect: 'follow', cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!qValidResp(j)) {
          var c = j && j.code;
          Q.syncMsg = c === 'auth' ? '合言葉が違います。設定で入れ直してください' : c === 'locked' ? 'しばらく使えません（30分）' : c === 'busy' ? 'いま混み合っています。あとでもう一度' : 'うまく受け取れませんでした';
          return false;
        }
        Object.keys(j.line).forEach(function (k) { Q.lineStatus[k] = j.line[k]; });
        return qDequeue(batch.map(function (e) { return e.id; })).then(function () {
          Q.cache = { stats: j.stats, memos: j.memos, streak: j.streak, today: j.today, at: new Date().toISOString() };
          rounds++;
          if (Q.queue.length > 0 && rounds < 5 && batch.length > 0) return one();
          Q.syncMsg = Q.queue.length ? '一部が未送信です（あとで自動で送ります）' : '';
          return qSaveCache().then(function () { return true; });
        });
      })
      .catch(function () { Q.syncMsg = '通信できません（記録は端末に残しています）'; return false; });
  }
  Q.syncing = one().then(function (r) { Q.syncing = null; qRefreshStatus(); return r; });
  return Q.syncing;
}
function qRefreshStatus() {
  var s = document.getElementById('qsync');
  if (s) s.textContent = Q.syncMsg + (Q.queue.length ? (Q.syncMsg ? '　' : '') + '未送信 ' + Q.queue.length + '件' : '');
}

/* ---------- 画面 ---------- */
function qClearTimer() { if (Q.timer) { clearTimeout(Q.timer); Q.timer = null; } }
function qBtn(text, cls, fn) {
  var b = el('button', cls, text); b.type = 'button';
  b.addEventListener('click', fn);
  return b;
}
function renderQuiz() {
  var v = $('view-quiz');
  clear(v);
  if (!state.data || !state.idx) { v.appendChild(el('p', 'hint', '読み込み中です…')); return; }
  if (!Q.loaded) {
    v.appendChild(el('p', 'hint', '読み込み中です…'));
    qLoad().then(function () { qSync().then(function () { if (state.tab === 'quiz') renderQuiz(); }); renderQuiz(); });
    return;
  }
  if (Q.phase === 'ask' || Q.phase === 'ans') renderQuestion(v);
  else if (Q.phase === 'result') renderResult(v);
  else renderQuizStart(v);
}
function todaySummary() {
  var t = qToday(), best = null;
  qPending('set').forEach(function (e) { if (QC.jstDate(e.at) === t) best = { n: e.n, ok: e.ok, score: e.score }; });
  if (!best && Q.cache.today && Q.cache.today.last) best = Q.cache.today.last;
  return best;
}
function renderQuizStart(v) {
  v.appendChild(el('h2', null, '書章節クイズ'));
  var streak = Q.cache.streak || 0;
  var done = todaySummary();
  var info = el('div', 'qinfo');
  info.appendChild(el('div', null, '連続 ' + streak + ' 日'));
  info.appendChild(el('div', null, done ? '今日：' + done.n + '問中' + done.ok + '問正解（' + done.score + '点）' : '今日は、まだです'));
  v.appendChild(info);
  var elig = qEligible().length;
  v.appendChild(el('p', 'hint', '出せるノート：' + elig + '件（【意味】か【例え】のあるもの）'));
  var go = qBtn('はじめる（' + QC.SET_SIZE + '問）', 'btn qgo', function () {
    var s = qBuildSet();
    if (!s) { Q.syncMsg = '問題を作れませんでした'; renderQuiz(); return; }
    Q.set = s; Q.phase = 'ask'; renderQuiz();
  });
  if (!elig) go.disabled = true;
  v.appendChild(go);
  var st = el('p', 'hint'); st.id = 'qsync'; v.appendChild(st); qRefreshStatus();
  v.appendChild(qBtn('今すぐ同期', 'btn sub', function () { qSync().then(function () { if (state.tab === 'quiz' && Q.phase === 'start') renderQuiz(); }); }));
}
/** 問題文の1項目を足す。本文が空（空白だけ含む）なら、見出しごと何も足さない。文字は textContent で出す。 */
function qAddBlock(card, label, text) {
  var s = String(text == null ? '' : text);
  if (!s.trim()) return;
  var b = el('div', 'qblock');
  b.appendChild(el('div', 'lbl', label));
  b.appendChild(el('div', 'body', s));
  card.appendChild(b);
}
function qCur() { return Q.set.qs[Q.set.i]; }
function renderQuestion(v) {
  var S = Q.set, q = qCur(), n = state.idx.byId[q.noteId], answered = Q.phase === 'ans';
  var head = el('div', 'row qhead');
  head.appendChild(el('div', 'qprog', '問題 ' + (S.i + 1) + ' / ' + S.qs.length));
  head.appendChild(qBtn('やめる', 'btn sub qquit', function () { qClearTimer(); Q.phase = 'start'; Q.set = null; renderQuiz(); }));
  v.appendChild(head);

  var card = el('div', 'qcard');
  qAddBlock(card, '【聖句本文】', n.verse);
  qAddBlock(card, '【意味】', n.meaning);
  qAddBlock(card, '【例え】', n.analogy);
  qAddBlock(card, '＜含まれる原則＞', n.principles);
  qAddBlock(card, '＜考慮すべき場面＞', n.scenes);
  v.appendChild(card);

  // ヒント（自分のメモ）
  var memo = QC.currentMemo(q.noteId, Q.cache.memos, qPending('memo'));
  var stat = QC.mergeStats(Q.cache.stats, Q.queue)[q.noteId];
  if (!answered) {
    var hb = qBtn(memo ? 'ヒント（自分のメモ）' : 'ヒント（メモなし）', 'btn sub qhint', function () {
      S.hintUsed = true; S.hintOpen = !S.hintOpen; renderQuiz();
    });
    if (!memo) hb.disabled = true;
    v.appendChild(hb);
    if (S.hintOpen && memo) {
      var hp = el('div', 'qhintbox');
      hp.appendChild(el('div', 'hint', QC.errorText(stat)));
      hp.appendChild(el('div', 'body', memo));
      v.appendChild(hp);
    }
  }

  // 4つの選択肢
  var list = el('div', 'qchoices');
  q.choices.forEach(function (c, i) {
    var b = el('button', 'qchoice', c.label); b.type = 'button';
    if (answered) {
      b.disabled = true;
      if (c.correct) b.className += ' right';
      else if (i === S.picked) b.className += ' wrong';
    } else {
      b.addEventListener('click', function () { qAnswer(i); });
    }
    list.appendChild(b);
  });
  v.appendChild(list);

  if (answered) renderAnswerPanel(v, q, n, memo);
}
function qAnswer(i) {
  if (Q.phase !== 'ask') return;
  var S = Q.set, q = qCur(), ok = i === q.correctIndex ? 1 : 0, hint = S.hintUsed ? 1 : 0;
  S.picked = i; S.results.push({ ok: ok, hint: hint });
  qEnqueue({ t: 'ans', id: QC.newId('a', qRng, Date.now()), at: new Date().toISOString(), note: q.noteId, ok: ok, hint: hint, pat: q.pat, set: S.id });
  Q.phase = 'ans';
  renderQuiz();
  qScrollBottom();
  if (ok) { qClearTimer(); Q.timer = setTimeout(function () { Q.timer = null; qNext(); }, Q_AUTO_MS); }
}
function renderAnswerPanel(v, q, n, memo) {
  var ok = Q.set.results[Q.set.results.length - 1].ok;
  var box = el('div', 'qans ' + (ok ? 'ok' : 'ng'));
  box.appendChild(el('div', 'qverdict', ok ? '◯ 正解！' : '× 不正解'));
  if (!ok) {
    box.appendChild(el('div', 'qcorrect', '正解：' + q.choices[q.correctIndex].label));
  }
  v.appendChild(box);
  Q.memoBox = null;
  if (!ok) {
    var wrap = el('div', 'qmemo');
    wrap.appendChild(el('label', 'lbl', '次に思い出すための手がかり（自分の言葉で）'));
    var ta = document.createElement('textarea');
    ta.maxLength = Q_MEMO_MAX; ta.rows = 3; ta.value = memo || ''; ta.setAttribute('autocomplete', 'off');
    ta.placeholder = '書かなくても進めます';
    wrap.appendChild(ta);
    wrap.appendChild(el('div', 'hint', '最大' + Q_MEMO_MAX + '文字。「次へ」を押すと保存されます。'));
    v.appendChild(wrap);
    Q.memoBox = { ta: ta, before: memo || '' };
  }
  v.appendChild(qBtn(Q.set.i + 1 >= Q.set.qs.length ? '結果を見る' : '次へ', 'btn qnext', function () { qNext(); }));
}
function qNext() {
  if (Q.phase !== 'ans') return;
  qClearTimer();
  var S = Q.set, q = qCur();
  if (Q.memoBox) {
    var t = Q.memoBox.ta.value.replace(/[​-‍⁠﻿­]/g, '').trim().slice(0, Q_MEMO_MAX);
    if (t && t !== Q.memoBox.before) qEnqueue({ t: 'memo', id: QC.newId('m', qRng, Date.now()), at: new Date().toISOString(), note: q.noteId, memo: t });
    Q.memoBox = null;
  }
  S.i++; S.hintUsed = false; S.hintOpen = false; S.picked = -1;
  if (S.i >= S.qs.length) { qFinish(); qScrollTop(); return; }
  Q.phase = 'ask'; renderQuiz(); qScrollTop();
}
// v1.9: 回答したら、正誤の表示と「次へ」が見える最下段へ即移動する
function qScrollBottom() {
  function go() {
    var h = Math.max(document.documentElement.scrollHeight, document.body.scrollHeight);
    window.scrollTo(0, h);
    document.documentElement.scrollTop = h;
    document.body.scrollTop = h;
  }
  go();
  if (window.requestAnimationFrame) window.requestAnimationFrame(go);
}
// v1.8: 次の問題・結果画面を、いつも最上段から読めるようにする（滑らかさなし・即移動）
function qScrollTop() {
  window.scrollTo(0, 0);
  document.documentElement.scrollTop = 0;
  document.body.scrollTop = 0;
  var m = document.getElementById('main'); if (m) m.scrollTop = 0;
  var qv = document.getElementById('view-quiz'); if (qv) qv.scrollTop = 0;
}
function qFinish() {
  var S = Q.set, sc = QC.score(S.results);
  S.score = sc;
  qEnqueue({ t: 'set', id: S.id, at: new Date().toISOString(), n: sc.n, ok: sc.ok, score: sc.total, nohint: sc.noHint });
  Q.phase = 'result'; renderQuiz();
  qSync().then(function () { if (state.tab === 'quiz' && Q.phase === 'result') renderQuiz(); });
}
function renderResult(v) {
  var S = Q.set, sc = S.score;
  var box = el('div', 'qresult');
  var big = el('div', 'qscore', String(sc.total)); big.style.color = QC.band(sc.total);
  box.appendChild(big);
  box.appendChild(el('div', 'qsub', sc.n + '問中' + sc.ok + '問正解'));
  box.appendChild(el('div', 'qsub', 'ヒントなし ' + sc.noHint + '問'));
  v.appendChild(box);
  var ln = Q.lineStatus[S.id];
  var msg = ln === '送信' ? '結果をLINEに送りました' : ln === '上限' ? 'LINEは、きょう（または今月）の上限のため送っていません'
    : ln === '失敗' ? 'LINEに送れませんでした' : ln === '未設定' ? 'LINEの設定がないため送っていません'
    : Q.queue.length ? '記録を送信待ちです（通信できると自動で送ります）' : '';
  if (msg) v.appendChild(el('p', 'hint', msg));
  v.appendChild(qBtn('もう一度（' + QC.SET_SIZE + '問）', 'btn', function () {
    var s = qBuildSet();
    if (!s) { Q.phase = 'start'; renderQuiz(); return; }
    Q.set = s; Q.phase = 'ask'; renderQuiz();
  }));
  v.appendChild(qBtn('戻る', 'btn sub', function () { Q.phase = 'start'; Q.set = null; renderQuiz(); }));
}
