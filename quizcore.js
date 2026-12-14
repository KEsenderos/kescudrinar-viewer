/* KEscudriñar quizcore.js v1.6（書章節クイズ3：画面を持たない計算の部品）
 * 仕様書：KEscudriñar_クイズ機能_仕様書_v1.6.md（同じ版）
 * v1.6の変更：ヒントの間違い率の文を「まちがい」から「間違い」へ（errorText の1語だけ）。
 * 役割：選択肢づくり・出題の優先・得点・成績の合算。画面にも通信にも触らない（試験しやすくするため）。
 * 聖句の位置：{b:書番号, c1, v1, c2, v2}（始まりの章・節〜終わりの章・節）。節数の表 T は KEQ_VERSES（書番号→章ごとの節数の配列）。 */
'use strict';

var QC = (function () {
  var PATS = ['A', 'B', 'C', 'D', 'E', 'F'];
  var SET_SIZE = 5;
  var TOP_N = 10;          // 優先の高い上位から、ここまでの中で選ぶ

  /* ---------- 小さな道具 ---------- */
  function key(b, c, v) { return b * 1000000 + c * 1000 + v; }
  function nch(T, b) { return T[b] ? T[b].length : 0; }
  function nv(T, b, c) { return (T[b] && T[b][c - 1]) ? T[b][c - 1] : 0; }
  function ri(rng, n) { return Math.floor(rng() * n); }
  function pick(rng, arr) { return arr[ri(rng, arr.length)]; }
  function shuffle(rng, arr) {
    var a = arr.slice();
    for (var i = a.length - 1; i > 0; i--) { var j = ri(rng, i + 1), t = a[i]; a[i] = a[j]; a[j] = t; }
    return a;
  }
  function fmtRef(name, c1, v1, c2, v2) {
    var s = name + ' ' + c1 + ':' + v1;
    if (c1 !== c2) return s + '-' + c2 + ':' + v2;
    if (v1 !== v2) return s + '-' + v2;
    return s;
  }
  function lo(ch) { return key(ch.b, ch.c1, ch.v1); }
  function hi(ch) { return key(ch.b, ch.c2, ch.v2); }
  function overlapChoice(a, b) { return lo(a) <= hi(b) && hi(a) >= lo(b); }
  function overlapKeys(ch, refs) {
    for (var i = 0; i < refs.length; i++) if (lo(ch) <= refs[i].endKey && hi(ch) >= refs[i].startKey) return true;
    return false;
  }
  function overlapRefs(ra, rb) {
    for (var i = 0; i < ra.length; i++) for (var j = 0; j < rb.length; j++)
      if (ra[i].startKey <= rb[j].endKey && ra[i].endKey >= rb[j].startKey) return true;
    return false;
  }

  /* ---------- 選択肢 ---------- */
  function shapeOf(c) { return { cross: c.c2 - c.c1, w: c.v2 - c.v1, ve: c.v2 }; }

  /** 書b・章c・節vから、正解と同じ形（同じ幅の範囲）の聖句を作る。実在しなければ null。 */
  function makeAt(T, b, c, v, sh) {
    var n = nch(T, b);
    if (c < 1 || c > n) return null;
    var cv = nv(T, b, c);
    if (v < 1 || v > cv) return null;
    if (sh.cross === 0) {
      var ve = v + sh.w;
      return ve > cv ? null : { b: b, c1: c, v1: v, c2: c, v2: ve };
    }
    var c2 = c + sh.cross;
    if (c2 > n) return null;
    return { b: b, c1: c, v1: v, c2: c2, v2: Math.min(sh.ve, nv(T, b, c2)) };
  }
  function anyAt(T, b, rng, sh) {
    var n = nch(T, b);
    if (!n) return null;
    var c = 1 + ri(rng, n);
    return makeAt(T, b, c, 1 + ri(rng, nv(T, b, c)), sh);
  }
  function otherBooks(T, cb, rng, k) {
    var list = Object.keys(T).map(Number).filter(function (b) { return b !== cb && nch(T, b) > 0; });
    return list.length < k ? null : shuffle(rng, list).slice(0, k);
  }
  function allOk(arr) { for (var i = 0; i < arr.length; i++) if (!arr[i]) return false; return true; }

  // 迷わせ型。どれも「正解以外の3つ」を1回分つくって返す（作れなければ null）
  var GEN = {
    // A：同じ書の別の聖句1つ＋別の書の聖句2つ
    A: function (T, cr, sh, rng) {
      if (!nch(T, cr.b)) return null;
      var bs = otherBooks(T, cr.b, rng, 2); if (!bs) return null;
      var d = [anyAt(T, cr.b, rng, sh), anyAt(T, bs[0], rng, sh), anyAt(T, bs[1], rng, sh)];
      return allOk(d) ? d : null;
    },
    // B：4つとも同じ書。章がすべて違う
    B: function (T, cr, sh, rng) {
      var n = nch(T, cr.b); if (n < 4) return null;
      var pool = [];
      for (var c = 1; c <= n; c++) if (c !== cr.c1 && c !== cr.c2) pool.push(c);
      if (pool.length < 3) return null;
      var cs = shuffle(rng, pool).slice(0, 3);
      var d = cs.map(function (c) { return makeAt(T, cr.b, c, 1 + ri(rng, nv(T, cr.b, c)), sh); });
      return allOk(d) ? d : null;
    },
    // C：4つとも別の書
    C: function (T, cr, sh, rng) {
      var bs = otherBooks(T, cr.b, rng, 3); if (!bs) return null;
      var d = bs.map(function (b) { return anyAt(T, b, rng, sh); });
      return allOk(d) ? d : null;
    },
    // D：4つとも同じ章番号。書名と節番号はすべて違う
    D: function (T, cr, sh, rng) {
      var bs = otherBooks(T, cr.b, rng, 3); if (!bs) return null;
      var d = bs.map(function (b) { return makeAt(T, b, cr.c1, 1 + ri(rng, nv(T, b, cr.c1)), sh); });
      if (!allOk(d)) return null;
      var vs = [cr.v1];
      for (var i = 0; i < d.length; i++) { if (vs.indexOf(d[i].v1) >= 0) return null; vs.push(d[i].v1); }
      return d;
    },
    // E：4つとも同じ書・同じ章。節だけ違う（正解が章をまたぐ範囲のときは作らない）
    E: function (T, cr, sh, rng) {
      if (cr.c1 !== cr.c2 || !nv(T, cr.b, cr.c1)) return null;
      var d = [];
      for (var i = 0; i < 3; i++) d.push(makeAt(T, cr.b, cr.c1, 1 + ri(rng, nv(T, cr.b, cr.c1)), sh));
      return allOk(d) ? d : null;
    },
    // F：4つとも同じ節番号。書名と章が違う
    F: function (T, cr, sh, rng) {
      var bs = otherBooks(T, cr.b, rng, 3); if (!bs) return null;
      var cs = [cr.c1], d = [];
      for (var i = 0; i < 3; i++) {
        var n = nch(T, bs[i]), c = 1 + ri(rng, n);
        if (cs.indexOf(c) >= 0) return null;
        cs.push(c);
        d.push(makeAt(T, bs[i], c, cr.v1, sh));
      }
      return allOk(d) ? d : null;
    }
  };

  /** 3つのひっかけが使えるか：ノートの聖句と重ならない／互いに重ならない／正解とも重ならない */
  function decoysValid(d, cr, refs) {
    for (var i = 0; i < d.length; i++) {
      if (overlapKeys(d[i], refs) || overlapChoice(d[i], cr)) return false;
      for (var j = i + 1; j < d.length; j++) if (overlapChoice(d[i], d[j])) return false;
    }
    return true;
  }

  /**
   * 4択をつくる。
   *  correct：ノートの先頭の聖句 {b,c1,v1,c2,v2}　refs：そのノートの全部の聖句 [{startKey,endKey}]
   *  T：節数の表　names：書番号→書名　rng：0以上1未満の乱数の関数　hist：直前の型の並び（同じ型が3回続かないように）
   * 返り値：{pat, choices:[{b,c1,v1,c2,v2,label,correct}], correctIndex} か null
   */
  function makeChoices(correct, refs, T, names, rng, hist) {
    var sh = shapeOf(correct);
    var last2 = (hist || []).slice(-2);
    var banned = (last2.length === 2 && last2[0] === last2[1]) ? last2[1] : '';
    var order = shuffle(rng, PATS);
    var seq = order.filter(function (p) { return p !== banned; });
    if (banned) seq.push(banned);
    for (var s = 0; s < seq.length; s++) {
      var p = seq[s];
      for (var t = 0; t < 80; t++) {
        var d = GEN[p](T, correct, sh, rng);
        if (!d || !decoysValid(d, correct, refs)) continue;
        var all = [{ b: correct.b, c1: correct.c1, v1: correct.v1, c2: correct.c2, v2: correct.v2, correct: true }]
          .concat(d.map(function (x) { x.correct = false; return x; }));
        var okNames = all.every(function (x) { return !!names[x.b]; });
        if (!okNames) continue;
        all.forEach(function (x) { x.label = fmtRef(names[x.b], x.c1, x.v1, x.c2, x.v2); });
        var labels = {}, dup = false;
        all.forEach(function (x) { if (labels[x.label]) dup = true; labels[x.label] = 1; });
        if (dup) continue;
        var mixed = shuffle(rng, all);
        var ci = 0;
        mixed.forEach(function (x, i) { if (x.correct) ci = i; });
        return { pat: p, choices: mixed, correctIndex: ci };
      }
    }
    return null;
  }

  /* ---------- 日付 ---------- */
  function jstDate(iso) {
    var ms = Date.parse(iso);
    if (isNaN(ms)) return '';
    return new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
  }
  function daysBetween(a, b) {   // 'yyyy-MM-dd' の a から b までの日数
    var pa = a.split('-'), pb = b.split('-');
    return Math.round((Date.UTC(+pb[0], +pb[1] - 1, +pb[2]) - Date.UTC(+pa[0], +pa[1] - 1, +pa[2])) / 86400000);
  }

  /* ---------- 出題の優先 ---------- */
  /** 点数＝間違い率×70（未解答は50）＋経過日数（最大30。未解答は30）＋直近が不正解なら10 */
  function priority(stat, today) {
    var rate, days, extra = 0;
    if (!stat || !stat.n) { rate = 50; days = 30; }
    else {
      rate = (1 - stat.ok / stat.n) * 70;
      days = stat.lastDate ? Math.min(30, Math.max(0, daysBetween(stat.lastDate, today))) : 30;
      if (stat.last === 0) extra = 10;
    }
    return rate + days + extra;
  }

  /**
   * 出す問題を選ぶ。cands：[{id, refs:[{startKey,endKey}]}]　stats：ノートid→成績
   * prevIds：前のセットのノートid（続けて同じ5問にならないように避ける）　blockRefs：すでに選んだ聖句（重ならないように）
   */
  function pickNotes(cands, stats, prevIds, today, rng, n, blockRefs) {
    var prev = {}; (prevIds || []).forEach(function (id) { prev[id] = 1; });
    var fresh = cands.filter(function (c) { return !prev[c.id]; });
    var stale = cands.filter(function (c) { return prev[c.id]; });
    // 優先の高い順に並べ、上位 TOP_N 件は順番をまぜる（その中からランダムに選ぶ）
    function ordered(list) {
      var scored = shuffle(rng, list).map(function (c) { return { c: c, s: priority(stats[c.id], today) }; });
      scored.sort(function (a, b) { return b.s - a.s; });
      return shuffle(rng, scored.slice(0, TOP_N)).concat(scored.slice(TOP_N)).map(function (x) { return x.c; });
    }
    // 前のセットに出していないノートが足りているときは、それを先に使う。足りなければ全体から選ぶ
    var order = fresh.length >= n ? ordered(fresh).concat(ordered(stale)) : ordered(cands);
    var chosen = [], blocked = (blockRefs || []).slice();
    for (var i = 0; i < order.length && chosen.length < n; i++) {
      var c = order[i];
      if (overlapRefs(blocked, c.refs)) continue;
      chosen.push(c);
      blocked = blocked.concat(c.refs);
    }
    return chosen;
  }

  /* ---------- 成績・メモ・得点 ---------- */
  /** サーバーの成績に、まだ送っていない解答（pending）を足した成績を返す。元は変えない。 */
  function mergeStats(base, pending) {
    var out = {};
    Object.keys(base || {}).forEach(function (k) { var s = base[k]; out[k] = { n: s.n, ok: s.ok, last: s.last, lastDate: s.lastDate }; });
    (pending || []).filter(function (e) { return e.t === 'ans'; })
      .sort(function (a, b) { return String(a.at).localeCompare(String(b.at)); })
      .forEach(function (e) {
        var s = out[e.note] || (out[e.note] = { n: 0, ok: 0, last: 0, lastDate: '' });
        s.n++; s.ok += e.ok; s.last = e.ok; s.lastDate = jstDate(e.at);
      });
    return out;
  }
  function jstStrToMs(s) { return Date.parse(String(s).replace(' ', 'T') + '+09:00'); }
  /** いまのメモ：サーバーのメモと、まだ送っていないメモのうち、新しいほう。なければ ''。 */
  function currentMemo(noteId, memos, pending) {
    var best = '', bestMs = -1;
    var m = memos && memos[noteId];
    if (m && m.text) { best = m.text; bestMs = jstStrToMs(m.at); if (isNaN(bestMs)) bestMs = 0; }
    (pending || []).forEach(function (e) {
      if (e.t !== 'memo' || e.note !== noteId || !e.memo) return;
      var ms = Date.parse(e.at); if (isNaN(ms)) ms = Date.now();
      if (ms >= bestMs) { best = e.memo; bestMs = ms; }
    });
    return best;
  }
  function errorText(stat) {
    if (!stat || !stat.n) return 'まだ解いていません';
    return 'これまで' + stat.n + '回中' + (stat.n - stat.ok) + '回間違い';
  }
  /** results：[{ok:0/1, hint:0/1}] → 100点満点。ヒントなしの正解＝1、ヒントを見た正解＝0.7、不正解＝0（5問なら20点・14点・0点） */
  function score(results) {
    var n = results.length, sum = 0, okN = 0, noHint = 0;
    results.forEach(function (r) {
      if (r.ok) { okN++; sum += r.hint ? 0.7 : 1; }
      if (!r.hint) noHint++;
    });
    return { n: n, ok: okN, noHint: noHint, total: n ? Math.round(100 * sum / n) : 0 };
  }
  function band(total) {
    if (total >= 100) return '#FFD700';
    if (total >= 80) return '#ADFF2F';
    if (total >= 60) return '#FFFFFF';
    if (total >= 40) return '#5599FF';
    return '#FF4444';
  }
  function newId(prefix, rng, nowMs) {
    var chars = 'abcdefghijklmnopqrstuvwxyz0123456789', s = '';
    for (var i = 0; i < 6; i++) s += chars.charAt(ri(rng, chars.length));
    return prefix + '-' + nowMs.toString(36) + s;
  }

  return {
    PATS: PATS, SET_SIZE: SET_SIZE, TOP_N: TOP_N,
    fmtRef: fmtRef, makeChoices: makeChoices, shapeOf: shapeOf, makeAt: makeAt,
    jstDate: jstDate, daysBetween: daysBetween, priority: priority, pickNotes: pickNotes,
    mergeStats: mergeStats, currentMemo: currentMemo, errorText: errorText,
    score: score, band: band, newId: newId, shuffle: shuffle, overlapRefs: overlapRefs
  };
})();

if (typeof module !== 'undefined') module.exports = QC;
