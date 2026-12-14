/* KEscudriñar 閲覧アプリ app.js v1.0
 * 仕様書：KEscudriñar_閲覧アプリ_仕様書_v0.9.3.md（目録・検索）／KEscudriñar_クイズ機能_仕様書_v1.0.md（同じ版。クイズは quiz.js）
 * v0.9.3からの変更は「v1.0」と書いた3か所だけ（版・タブ・ログアウト）。
 * 目録は読むだけ。保管された文章は必ず textContent で出す（HTMLとして解釈しない）。 */
'use strict';

var APP_VERSION = '1.0';
var DB_NAME = 'kescudrinar', DB_STORE = 'snapshot', DB_KEY = 'main';
var PAGE = 20;                 // 新着の1回の件数（W2）
var STALE_DAYS = 3;            // 最終同期がこれ以上前なら帯を目立たせる

var state = {
  cfg: { url: '', pass: '' },
  data: null,                  // 目録
  checkedAt: '',               // 最後に通信に成功した日時（ISO）
  net: '',                     // 通信状態の文字（失敗の理由）
  idx: null,                   // 索引
  tab: 'new', newCount: PAGE, tagSel: [], tagMode: 'OR', verseQ: ''
};

/* ---------- 小さな道具 ---------- */
function $(id) { return document.getElementById(id); }
function el(tag, cls, text) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null) e.textContent = text;
  return e;
}
function clear(node) { while (node.firstChild) node.removeChild(node.firstChild); }
function lsGet(k) { try { return localStorage.getItem(k) || ''; } catch (e) { return ''; } }
function lsSet(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }
function lsDel(k) { try { localStorage.removeItem(k); } catch (e) {} }
function fmtDT(iso) {
  var d = new Date(iso);
  if (isNaN(d)) return '';
  return (d.getMonth() + 1) + '月' + d.getDate() + '日 ' + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
}
function toast(msg) {
  var t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(function () { t.hidden = true; }, 1800);
}

/* ---------- 端末内の控え（IndexedDB） ---------- */
function idbOpen() {
  return new Promise(function (res, rej) {
    var r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = function () { r.result.createObjectStore(DB_STORE); };
    r.onsuccess = function () { res(r.result); };
    r.onerror = function () { rej(r.error); };
  });
}
function idbGet() {
  return idbOpen().then(function (db) {
    return new Promise(function (res, rej) {
      var q = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(DB_KEY);
      q.onsuccess = function () { res(q.result || null); };
      q.onerror = function () { rej(q.error); };
    });
  }).catch(function () { return null; });
}
function idbSet(v) {
  return idbOpen().then(function (db) {
    return new Promise(function (res, rej) {
      var tx = db.transaction(DB_STORE, 'readwrite');
      if (v === null) tx.objectStore(DB_STORE).delete(DB_KEY); else tx.objectStore(DB_STORE).put(v, DB_KEY);
      tx.oncomplete = function () { res(); };
      tx.onerror = function () { rej(tx.error); };
    });
  }).catch(function () {});
}

/* ---------- 設定 ---------- */
function loadConfig() {
  state.cfg.url = lsGet('ks_url'); state.cfg.pass = lsGet('ks_pass');
  state.tab = lsGet('ks_tab') || 'new';
  state.tagMode = lsGet('ks_mode') === 'AND' ? 'AND' : 'OR';
  state.checkedAt = lsGet('ks_checked');
}
function saveConfig(url, pass) {
  state.cfg.url = url; lsSet('ks_url', url);
  if (pass) { state.cfg.pass = pass; lsSet('ks_pass', pass); }
}
function clearAll() {
  ['ks_url', 'ks_pass', 'ks_tab', 'ks_mode', 'ks_checked'].forEach(lsDel);
  state.cfg = { url: '', pass: '' }; state.data = null; state.idx = null; state.checkedAt = ''; state.net = '';
  if (typeof quizClearAll === 'function') quizClearAll();   // v1.0：クイズの控えと未送信の記録も消す
  return idbSet(null);
}

/* ---------- 通信 ---------- */
function fetchSnapshot(force) {
  if (!state.cfg.url || !state.cfg.pass) return Promise.resolve();
  state.net = '更新中…'; setStatus();
  var body = JSON.stringify({ action: 'snapshot', pass: state.cfg.pass, known: force ? '' : (state.data ? state.data.version : ''), force: !!force });
  return fetch(state.cfg.url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: body, redirect: 'follow', cache: 'no-store' })
    .then(function (r) { return r.json(); })
    .then(function (j) {
      if (!j || j.ok !== true) {
        var c = j && j.code;
        state.net = c === 'auth' ? '合言葉が違います。設定で入れ直してください'
          : c === 'locked' ? 'しばらく使えません（30分）' : 'うまく受け取れませんでした';
        return;
      }
      if (j.unchanged) { markChecked(); return; }
      var data = validateSnapshot(j);
      if (!data) { state.net = 'うまく受け取れませんでした'; return; }
      return applySnapshot(data).then(markChecked);
    })
    .catch(function () { state.net = '通信できません'; })
    .then(function () { setStatus(); render(); });
}
function markChecked() {
  state.net = ''; state.checkedAt = new Date().toISOString(); lsSet('ks_checked', state.checkedAt);
}

/* ---------- 受信データの検査と索引 ---------- */
function isStr(v) { return typeof v === 'string'; }
function isNum(v) { return typeof v === 'number' && isFinite(v); }
function validateSnapshot(j) {
  if (!j || !isStr(j.version) || !Array.isArray(j.notes) || !Array.isArray(j.refs) || !Array.isArray(j.tags) || !Array.isArray(j.books)) return null;
  var okN = j.notes.every(function (n) { return n && isStr(n.id) && isStr(n.date) && isStr(n.refText) && ['verse', 'material', 'source', 'meaning', 'analogy', 'principles', 'scenes', 'createdAt', 'updatedAt'].every(function (f) { return isStr(n[f]); }); });
  var okR = j.refs.every(function (r) { return r && isStr(r.noteId) && isNum(r.bookNo) && isNum(r.startKey) && isNum(r.endKey); });
  var okT = j.tags.every(function (t) { return t && isStr(t.noteId) && isStr(t.tag); });
  var okB = j.books.every(function (b) { return b && isNum(b.no) && isStr(b.name) && isStr(b.abbr) && Array.isArray(b.aliases) && isNum(b.chapters); });
  if (!(okN && okR && okT && okB)) return null;
  return { version: j.version, updatedAt: isStr(j.updatedAt) ? j.updatedAt : '', notes: j.notes, refs: j.refs, tags: j.tags, books: j.books };
}
function applySnapshot(data) {
  state.data = data; buildIndex();
  return idbSet(data);
}
function buildIndex() {
  var d = state.data, ix = { byId: {}, refsByNote: {}, tagsByNote: {}, bookByNo: {}, names: [] };
  d.notes.forEach(function (n) { ix.byId[n.id] = n; });
  d.refs.forEach(function (r) { (ix.refsByNote[r.noteId] = ix.refsByNote[r.noteId] || []).push(r); });
  d.tags.forEach(function (t) { (ix.tagsByNote[t.noteId] = ix.tagsByNote[t.noteId] || []).push(t.tag); });
  d.books.forEach(function (b) {
    ix.bookByNo[b.no] = b;
    [b.name, b.abbr].concat(b.aliases).forEach(function (nm) {
      var k = nameKey(nm); if (k) ix.names.push({ key: k, book: b });
    });
  });
  ix.names.sort(function (a, b) { return b.key.length - a.key.length; });   // 長い名前を先に試す
  state.idx = ix;
}

/* ---------- 聖句の検索 ---------- */
function nameKey(s) { return String(s || '').replace(/[\s　]+/g, '').normalize('NFKC'); }
function keyOf(bookNo, c, v) { return bookNo * 1000000 + c * 1000 + v; }

/** 入力を解釈。{book, S, E} か {error} か null（解釈できない）を返す。 */
function parseRefQuery(q) {
  var s = nameKey(q);
  if (!s || !state.idx) return null;
  var hit = null;
  for (var i = 0; i < state.idx.names.length; i++) {
    if (s.indexOf(state.idx.names[i].key) === 0) { hit = state.idx.names[i]; break; }   // 最長一致
  }
  if (!hit) return null;
  var b = hit.book, rest = s.slice(hit.key.length).replace(/[－―〜~‐–—−ーｰ]/g, '-').replace(/[：;]/g, ':');
  var base = b.no * 1000000, m;
  function chk(c) { return c >= 1 && c <= b.chapters; }
  function over(c) { return { error: b.name + 'は' + b.chapters + '章までです' }; }
  if (rest === '') return { book: b, S: base, E: base + 999999 };
  if ((m = /^(\d+)$/.exec(rest))) { var c = +m[1]; if (!chk(c)) return over(c); return { book: b, S: base + c * 1000, E: base + c * 1000 + 999 }; }
  if ((m = /^(\d+)-(\d+)$/.exec(rest))) {
    var c1 = +m[1], c2 = +m[2]; if (!chk(c1)) return over(c1); if (!chk(c2)) return over(c2); if (c2 < c1) return null;
    return { book: b, S: base + c1 * 1000, E: base + c2 * 1000 + 999 };
  }
  if ((m = /^(\d+):(\d+)$/.exec(rest))) { var c3 = +m[1], v = +m[2]; if (!chk(c3)) return over(c3); return { book: b, S: keyOf(b.no, c3, v), E: keyOf(b.no, c3, v) }; }
  if ((m = /^(\d+):(\d+)-(\d+)$/.exec(rest))) {
    var c4 = +m[1], va = +m[2], vb = +m[3]; if (!chk(c4)) return over(c4); if (vb < va) return null;
    return { book: b, S: keyOf(b.no, c4, va), E: keyOf(b.no, c4, vb) };
  }
  if ((m = /^(\d+):(\d+)-(\d+):(\d+)$/.exec(rest))) {
    var ca = +m[1], vs = +m[2], cb = +m[3], ve = +m[4];
    if (!chk(ca)) return over(ca); if (!chk(cb)) return over(cb);
    if (keyOf(b.no, cb, ve) < keyOf(b.no, ca, vs)) return null;
    return { book: b, S: keyOf(b.no, ca, vs), E: keyOf(b.no, cb, ve) };
  }
  return null;
}
function byDateDesc(a, b) { return (b.date + (b.updatedAt || b.createdAt)).localeCompare(a.date + (a.updatedAt || a.createdAt)); }
/** 範囲の重なりで探す：開始キー ≤ E かつ 終了キー ≥ S */
function searchByRef(p) {
  var found = {};
  state.data.refs.forEach(function (r) {
    if (r.startKey <= p.E && r.endKey >= p.S) {
      if (found[r.noteId] === undefined || r.startKey < found[r.noteId]) found[r.noteId] = r.startKey;
    }
  });
  return Object.keys(found).filter(function (id) { return state.idx.byId[id]; }).map(function (id) { return { n: state.idx.byId[id], k: found[id] }; })
    .sort(function (a, b) { return a.k - b.k || byDateDesc(a.n, b.n); }).map(function (x) { return x.n; });
}
/** 書ごとの件数（聖書の順。0件は出さない） */
function listByBook() {
  var cnt = {};
  state.data.refs.forEach(function (r) { (cnt[r.bookNo] = cnt[r.bookNo] || {})[r.noteId] = 1; });
  return state.data.books.slice().sort(function (a, b) { return a.no - b.no; })
    .map(function (b) { return { book: b, count: cnt[b.no] ? Object.keys(cnt[b.no]).length : 0 }; })
    .filter(function (x) { return x.count > 0; });
}
/** 入力の途中までを書名の候補にする（最大5） */
function suggestBooks(q) {
  var s = nameKey(q);
  if (!s || /\d/.test(s) || !state.idx) return [];
  var out = [], seen = {};
  state.data.books.slice().sort(function (a, b) { return a.no - b.no; }).forEach(function (b) {
    if (out.length >= 5 || seen[b.no]) return;
    if ([b.name, b.abbr].concat(b.aliases).some(function (nm) { var k = nameKey(nm); return k && k.indexOf(s) === 0; })) { seen[b.no] = 1; out.push(b); }
  });
  return out;
}

/* ---------- タグ ---------- */
function tagCounts() {
  var c = {};
  state.data.tags.forEach(function (t) { if (state.idx.byId[t.noteId]) { (c[t.tag] = c[t.tag] || {})[t.noteId] = 1; } });
  return Object.keys(c).map(function (t) { return { tag: t, count: Object.keys(c[t]).length }; })
    .sort(function (a, b) { return b.count - a.count || a.tag.localeCompare(b.tag, 'ja'); });
}
function listByTags(sel, mode) {
  if (!sel.length) return [];
  return state.data.notes.filter(function (n) {
    var tg = state.idx.tagsByNote[n.id] || [];
    return mode === 'AND' ? sel.every(function (t) { return tg.indexOf(t) >= 0; }) : sel.some(function (t) { return tg.indexOf(t) >= 0; });
  }).sort(byDateDesc);
}

/* ---------- 画面 ---------- */
function setStatus() {
  var s = $('status'); s.className = '';
  if (!state.cfg.url || !state.cfg.pass) { s.textContent = 'はじめに、設定でURLと合言葉を入れてください'; return; }
  var cnt = state.data ? state.data.notes.length : 0;
  var base = state.checkedAt ? '最終更新 ' + fmtDT(state.checkedAt) + '・' + cnt + '件' : '未更新・' + cnt + '件';
  if (state.net && state.net !== '更新中…') {
    s.className = 'bad';
    s.textContent = state.net + (state.checkedAt ? '（前回 ' + fmtDT(state.checkedAt) + ' の内容を表示中・' + cnt + '件）' : '');
  } else {
    s.textContent = state.net ? state.net + '　' + base : base;
    if (state.checkedAt && (Date.now() - new Date(state.checkedAt).getTime()) > STALE_DAYS * 86400000) s.className = 'stale';
  }
}
function noteItem(n, onTap) {
  var b = el('button', 'item');
  b.type = 'button';
  b.appendChild(el('div', 't', n.refText));
  b.appendChild(el('div', 'm', n.date));
  if (n.meaning) b.appendChild(el('div', 's', n.meaning));
  b.addEventListener('click', function () { renderNote(n.id); });
  return b;
}
function setTab(t) {
  state.tab = t; lsSet('ks_tab', t); render();
}
function render() {
  var configured = state.cfg.url && state.cfg.pass;
  var tab = configured ? state.tab : 'settings';
  $('tabs').hidden = !configured;
  ['new', 'verse', 'tags', 'quiz', 'settings'].forEach(function (t) { $('view-' + t).hidden = (t !== tab); });   // v1.0：quiz を追加
  Array.prototype.forEach.call($('tabs').children, function (b) { b.className = b.getAttribute('data-tab') === tab ? 'on' : ''; });
  setStatus();
  if (tab === 'new') renderNew(); else if (tab === 'verse') renderVerse(); else if (tab === 'tags') renderTags();
  else if (tab === 'quiz') { if (typeof renderQuiz === 'function') renderQuiz(); }   // v1.0
  else renderSettings();
}
function renderNew() {
  var v = $('view-new'); clear(v);
  if (!state.data) { v.appendChild(el('p', 'hint', '読み込み中です…')); return; }
  var list = state.data.notes.slice().sort(function (a, b) { return (b.updatedAt || b.createdAt || b.date).localeCompare(a.updatedAt || a.createdAt || a.date); });
  if (!list.length) { v.appendChild(el('p', 'hint', 'まだ聖句ノートがありません')); return; }
  list.slice(0, state.newCount).forEach(function (n) { v.appendChild(noteItem(n)); });
  if (list.length > state.newCount) {
    var more = el('button', 'btn sub', 'さらに' + PAGE + '件'); more.type = 'button';
    more.addEventListener('click', function () { state.newCount += PAGE; renderNew(); });
    v.appendChild(more);
  }
}
function renderVerse() {
  var v = $('view-verse');
  if (!state.data) { clear(v); v.appendChild(el('p', 'hint', '読み込み中です…')); return; }
  var inp = v.querySelector('input'), res = v.querySelector('.res');
  if (!inp) {
    clear(v);
    inp = el('input'); inp.type = 'text'; inp.placeholder = '例：詩編30:2'; inp.setAttribute('autocomplete', 'off'); inp.setAttribute('autocapitalize', 'off'); inp.setAttribute('enterkeyhint', 'search');
    inp.value = state.verseQ;
    inp.addEventListener('input', function () { state.verseQ = inp.value; fillVerse(); });
    v.appendChild(inp);
    res = el('div', 'res'); v.appendChild(res);
  }
  fillVerse();
}
function fillVerse() {
  var v = $('view-verse'), inp = v.querySelector('input'), res = v.querySelector('.res');
  clear(res);
  var q = state.verseQ.trim();
  if (!q) {
    var books = listByBook();
    if (!books.length) { res.appendChild(el('p', 'hint', 'まだ聖句ノートがありません')); return; }
    res.appendChild(el('h2', null, '書ごとの一覧'));
    books.forEach(function (x) {
      var b = el('button', 'item', x.book.name + '（' + x.count + '件）'); b.type = 'button';
      b.addEventListener('click', function () { state.verseQ = x.book.name; inp.value = x.book.name; fillVerse(); });
      res.appendChild(b);
    });
    return;
  }
  var sug = suggestBooks(q);
  if (sug.length) {
    var chips = el('div', 'chips');
    sug.forEach(function (b) {
      var c = el('button', 'chip', b.name); c.type = 'button';
      c.addEventListener('click', function () { state.verseQ = b.name; inp.value = b.name; fillVerse(); });
      chips.appendChild(c);
    });
    res.appendChild(chips);
  }
  var p = parseRefQuery(q);
  if (p && p.error) { res.appendChild(el('p', 'err', p.error)); return; }
  if (!p) { if (!sug.length) res.appendChild(el('p', 'err', '読み取れませんでした。例：詩編30:2')); return; }
  var list = searchByRef(p);
  res.appendChild(el('p', 'hint', list.length + '件'));
  list.forEach(function (n) { res.appendChild(noteItem(n)); });
}
function renderTags() {
  var v = $('view-tags'); clear(v);
  if (!state.data) { v.appendChild(el('p', 'hint', '読み込み中です…')); return; }
  var all = tagCounts();
  if (!all.length) { v.appendChild(el('p', 'hint', 'まだタグがありません')); return; }
  var chips = el('div', 'chips');
  all.forEach(function (t) {
    var c = el('button', 'chip' + (state.tagSel.indexOf(t.tag) >= 0 ? ' on' : ''), t.tag + '（' + t.count + '）'); c.type = 'button';
    c.addEventListener('click', function () {
      var i = state.tagSel.indexOf(t.tag);
      if (i >= 0) state.tagSel.splice(i, 1); else state.tagSel.push(t.tag);
      renderTags();
    });
    chips.appendChild(c);
  });
  v.appendChild(chips);
  if (state.tagSel.length > 1) {
    var row = el('div', 'row');
    [['AND', 'すべてを含む（AND）'], ['OR', 'どれかを含む（OR）']].forEach(function (m) {
      var b = el('button', 'chip' + (state.tagMode === m[0] ? ' on' : ''), m[1]); b.type = 'button';
      b.addEventListener('click', function () { state.tagMode = m[0]; lsSet('ks_mode', m[0]); renderTags(); });
      row.appendChild(b);
    });
    v.appendChild(row);
  }
  var list = listByTags(state.tagSel, state.tagMode);
  if (state.tagSel.length) { v.appendChild(el('p', 'hint', list.length + '件')); list.forEach(function (n) { v.appendChild(noteItem(n)); }); }
}
function renderSettings() {
  var v = $('view-settings'); clear(v);
  v.appendChild(el('h2', null, '接続'));
  var lu = el('label', 'hint', '閲覧用APIのURL'); v.appendChild(lu);
  var iu = el('input'); iu.type = 'url'; iu.value = state.cfg.url; iu.placeholder = 'https://script.google.com/macros/s/…/exec'; iu.setAttribute('autocomplete', 'off'); v.appendChild(iu);
  var lp = el('label', 'hint', state.cfg.pass ? '合言葉（保存済み。変えるときだけ入力）' : '合言葉'); v.appendChild(lp);
  var ip = el('input'); ip.type = 'password'; ip.placeholder = state.cfg.pass ? '••••••••••••••••' : ''; ip.setAttribute('autocomplete', 'off'); v.appendChild(ip);
  var msg = el('p', 'err'); v.appendChild(msg);
  var save = el('button', 'btn', '保存して更新'); save.type = 'button';
  save.addEventListener('click', function () {
    var url = iu.value.trim(), pass = ip.value.trim();
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[^\/\s]+\/exec$/.test(url)) { msg.textContent = 'URLの形が違います（…/exec で終わるもの）'; return; }
    if (!pass && !state.cfg.pass) { msg.textContent = '合言葉を入れてください'; return; }
    saveConfig(url, pass); ip.value = ''; msg.textContent = '';
    setTab(state.tab === 'settings' ? 'new' : state.tab); fetchSnapshot(true);
  });
  v.appendChild(save);
  if (state.cfg.url && state.cfg.pass) {
    var now = el('button', 'btn sub', '今すぐ更新'); now.type = 'button';
    now.addEventListener('click', function () { fetchSnapshot(true); });
    v.appendChild(now);
  }
  v.appendChild(el('h2', null, '状態'));
  var st = el('div', 'hint');
  st.textContent = '聖句ノート ' + (state.data ? state.data.notes.length : 0) + '件\n最終更新 ' + (state.checkedAt ? fmtDT(state.checkedAt) : 'なし') + '\nアプリの版 ' + APP_VERSION;
  st.style.whiteSpace = 'pre-wrap'; v.appendChild(st);
  if (state.cfg.url || state.cfg.pass) {
    var out = el('button', 'btn danger', 'ログアウト（設定と控えを消す）'); out.type = 'button';
    out.addEventListener('click', function () { if (confirm('設定と、この端末の控えをすべて消します。よろしいですか？\n（保管庫のデータは消えません）')) clearAll().then(render); });
    v.appendChild(out);
  }
}

/* ---------- 聖句ノートの画面 ---------- */
function renderNote(id) {
  var n = state.idx.byId[id]; if (!n) return;
  var o = $('note'); clear(o); o.hidden = false; o.scrollTop = 0;
  var bar = el('div', 'bar');
  var back = el('button', 'btn sub', '← 戻る'); back.type = 'button';
  back.addEventListener('click', function () { o.hidden = true; });
  var cp = el('button', 'btn', 'コピー'); cp.type = 'button';
  cp.addEventListener('click', function () { copyNote(id); });
  bar.appendChild(back); bar.appendChild(cp); o.appendChild(bar);

  var box = el('div', 'note');
  box.appendChild(el('h2', null, n.refText));
  box.appendChild(el('div', 'hint', n.date));
  if (n.verse) box.appendChild(el('p', 'body', n.verse));
  [['意味', n.meaning], ['例え', n.analogy]].forEach(function (x) { if (x[1]) { box.appendChild(el('div', 'lbl', '【' + x[0] + '】')); box.appendChild(el('div', 'body', x[1])); } });
  if (n.principles || n.scenes) {
    box.appendChild(el('div', 'lbl', '＜適用＞'));
    if (n.principles) { box.appendChild(el('div', 'lbl', '＜含まれる原則＞')); box.appendChild(el('div', 'body', n.principles)); }
    if (n.scenes) { box.appendChild(el('div', 'lbl', '＜考慮すべき場面＞')); box.appendChild(el('div', 'body', n.scenes)); }
  }
  var tg = state.idx.tagsByNote[id] || [];
  if (tg.length) {
    var chips = el('div', 'chips');
    tg.forEach(function (t) {
      var c = el('button', 'chip', t); c.type = 'button';
      c.addEventListener('click', function () { state.tagSel = [t]; o.hidden = true; setTab('tags'); });
      chips.appendChild(c);
    });
    box.appendChild(chips);
  }
  [['資料本文', n.material], ['出典', n.source]].forEach(function (x) {
    if (!x[1]) return;
    var d = el('details'); d.appendChild(el('summary', null, x[0])); d.appendChild(el('div', 'body', x[1])); box.appendChild(d);
  });
  var rel = relatedNotes(id);
  if (rel.length) {
    box.appendChild(el('h2', null, '同じ聖句の別の学び'));
    rel.forEach(function (r) {
      var b = noteItem(r); b.addEventListener('click', function () { /* noteItemが開く */ }); box.appendChild(b);
    });
  }
  o.appendChild(box);
}
function relatedNotes(id) {
  var mine = state.idx.refsByNote[id] || [], found = {};
  state.data.refs.forEach(function (r) {
    if (r.noteId === id) return;
    for (var i = 0; i < mine.length; i++) if (r.startKey <= mine[i].endKey && r.endKey >= mine[i].startKey) { found[r.noteId] = 1; break; }
  });
  return Object.keys(found).map(function (k) { return state.idx.byId[k]; }).filter(Boolean).sort(byDateDesc);
}
/** 【意味】【例え】＜適用＞の形でコピー（空の項目は見出しだけ残す。U8） */
function copyNote(id) {
  var n = state.idx.byId[id]; if (!n) return;
  var text = '【意味】\n' + n.meaning + '\n【例え】\n' + n.analogy + '\n＜適用＞\n＜含まれる原則＞\n' + n.principles + '\n＜考慮すべき場面＞\n' + n.scenes;
  var done = function () { toast('コピーしました'); };
  var fail = function () { toast('コピーできませんでした'); };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done, function () { legacyCopy(text) ? done() : fail(); });
  } else { legacyCopy(text) ? done() : fail(); }
}
function legacyCopy(text) {
  try {
    var ta = document.createElement('textarea'); ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select(); var ok = document.execCommand('copy'); document.body.removeChild(ta); return ok;
  } catch (e) { return false; }
}

/* ---------- 起動 ---------- */
function boot() {
  loadConfig();
  Array.prototype.forEach.call($('tabs').children, function (b) { b.addEventListener('click', function () { $('note').hidden = true; setTab(b.getAttribute('data-tab')); }); });
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
  idbGet().then(function (d) {
    if (d && validateSnapshot(d)) { state.data = d; buildIndex(); }
    render();
    return fetchSnapshot(false);
  });
}
boot();
