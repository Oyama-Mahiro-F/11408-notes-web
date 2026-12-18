/* 错题刷题站 — 408 / 数学错题自测（模仿 keshuo-offline 的侧栏 + 试卷 + 答题卡 + 错题本 + 导出报告） */
(function () {
  'use strict';

  var STORE_KEY = 'kaoyan_quiz_v1';
  var SIDE_KEY = 'kaoyan_quiz_side_v1';
  var COMPOSE_KEY = 'kaoyan_quiz_compose_v1';
  var REASONS = ['概念不清', '记忆混淆', '审题失误', '计算错误', '方法不会', '粗心大意', '掌握不牢'];
  var GRADE_LABEL = { good: '会做', fuzzy: '模糊', bad: '不会' };
  var LIB_META = {
    '408': { name: '408 错题', exam: false },
    'math': { name: '数学错题', exam: false },
    'math1': { name: '数学一真题', exam: true },
    'english1': { name: '英语一真题', exam: true },
    'cs408': { name: '408 真题', exam: true },
    'politics': { name: '政治真题', exam: true }
  };
  var EXAM_LIBS = ['math1', 'english1', 'cs408', 'politics'];
  var ENG_TYPE = { cloze: '完形填空', reading: '阅读理解', new_type: '新题型' };

  /* ================= 工具 ================= */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function pct(a, b) { return b ? Math.round(a * 100 / b) : 0; }
  function shuffle(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }
  function pad2(n) { return n < 10 ? '0' + n : '' + n; }
  function isoDate(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function stamp() {
    var d = new Date();
    return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '-' + pad2(d.getHours()) + pad2(d.getMinutes());
  }
  var toastTimer = null;
  function toast(msg) {
    var el = $('#toast'); if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove('show'); }, 2200);
  }

  /* ================= markdown 渲染（stash 公式 → marked → KaTeX，复用笔记站同款管线） ================= */
  var mathStore = [];
  var MACROS = { '\\bm': '\\boldsymbol{#1}' };

  function stashMath(text) {
    mathStore = [];
    var codes = [];
    text = text.replace(/(^|\n)[ \t]*(```[\s\S]*?```)/g, function (m, nl, fence) {
      codes.push(fence); return nl + 'ZZCODE' + (codes.length - 1) + 'ZZ';
    });
    text = text.replace(/`[^`\n]+`/g, function (m) {
      codes.push(m); return 'ZZCODE' + (codes.length - 1) + 'ZZ';
    });
    text = text.replace(/\$\$([\s\S]+?)\$\$/g, function (m, tex) {
      mathStore.push({ tex: tex.trim(), display: true });
      return '\nZZMATH' + (mathStore.length - 1) + 'ZZ\n';
    });
    text = text.replace(/\$(?!\s)([^$\n]+?)(?<!\s)\$/g, function (m, tex) {
      mathStore.push({ tex: tex, display: false });
      return 'ZZMATH' + (mathStore.length - 1) + 'ZZ';
    });
    text = text.replace(/\\\([\s\S]+?\\\)/g, function (m, tex) {
      mathStore.push({ tex: tex, display: false }); return 'ZZMATH' + (mathStore.length - 1) + 'ZZ';
    });
    text = text.replace(/\\\[([\s\S]+?)\\\]/g, function (m, tex) {
      mathStore.push({ tex: tex.trim(), display: true }); return '\nZZMATH' + (mathStore.length - 1) + 'ZZ\n';
    });
    return { text: text, codes: codes };
  }

  function restoreCode(html, codes) {
    return html.replace(/ZZCODE(\d+)ZZ/g, function (m, i) {
      var raw = codes[+i];
      if (raw.indexOf('```') === 0) {
        var mm = raw.match(/^```([^\n]*)\n([\s\S]*?)\n?```$/);
        var lang = mm && mm[1] ? mm[1].trim() : '';
        var body = mm ? mm[2] : raw;
        return '<pre><code class="' + (lang ? 'language-' + esc(lang) : '') + '">' + esc(body) + '</code></pre>';
      }
      return '<code>' + esc(raw.replace(/^`|`$/g, '')) + '</code>';
    });
  }

  var MD_BLOCK_SEL = 'p, li, td, th, h1, h2, h3, h4, h5, h6, dt, dd, caption, figcaption, summary, details';
  var MD_SKIP_SEL = 'pre, code, script, style, svg, .katex, .hljs, .math-block, .math-inline';

  function inlineTextNodes(block) {
    var out = [];
    (function walk(node) {
      for (var c = node.firstChild; c; c = c.nextSibling) {
        if (c.nodeType === 3) { out.push(c); continue; }
        if (c.nodeType !== 1) continue;
        if (c.matches && c.matches(MD_SKIP_SEL)) continue;
        if (c.matches && c.matches(MD_BLOCK_SEL)) continue;
        walk(c);
      }
    })(block);
    return out;
  }
  function lastTextNode(n) { while (n && n.nodeType !== 3) n = n.lastChild; return n; }
  function firstTextNode(n) { while (n && n.nodeType !== 3) n = n.firstChild; return n; }
  function findLooseStrong(text) {
    var m3 = /\*\*\*([^*]{1,200}?)\*\*\*/.exec(text);
    if (m3) return { open: m3.index, close: m3.index + 3 + m3[1].length, len: 3 };
    var m2 = /\*\*([^*]{1,300}?)\*\*/.exec(text);
    if (m2) return { open: m2.index, close: m2.index + 2 + m2[1].length, len: 2 };
    return null;
  }
  function trimEmphasisMarkers(strong, len) {
    var marker = new Array(len + 1).join('*');
    var prev = lastTextNode(strong.previousSibling);
    if (prev && prev.nodeValue.slice(-len) === marker) prev.deleteData(prev.nodeValue.length - len, len);
    var next = firstTextNode(strong.nextSibling);
    if (next && next.nodeValue.slice(0, len) === marker) next.deleteData(0, len);
  }
  function repairEmphasis(rootEl) {
    var blocks = rootEl.querySelectorAll(MD_BLOCK_SEL);
    Array.prototype.forEach.call(blocks, function (block) {
      for (var guard = 0; guard < 40; guard++) {
        var nodes = inlineTextNodes(block);
        if (!nodes.length) return;
        var text = '', pos = [];
        for (var i = 0; i < nodes.length; i++) {
          var v = nodes[i].nodeValue || '';
          for (var k = 0; k < v.length; k++) pos.push([nodes[i], k]);
          text += v;
        }
        var pair = findLooseStrong(text);
        if (!pair) return;
        var start = pos[pair.open + pair.len], end = pos[pair.close];
        if (!start || !end) return;
        var range = document.createRange();
        range.setStart(start[0], start[1]);
        range.setEnd(end[0], end[1]);
        var frag = range.extractContents();
        if (!frag.textContent.trim()) return;
        var strong = document.createElement('strong');
        strong.appendChild(frag);
        range.insertNode(strong);
        trimEmphasisMarkers(strong, pair.len);
        if (pair.len === 3) {
          var em = document.createElement('em');
          while (strong.firstChild) em.appendChild(strong.firstChild);
          strong.appendChild(em);
        }
      }
    });
  }

  function md(text) {
    if (!text) return '';
    var st = stashMath(String(text));
    var html = marked.parse(st.text);
    html = restoreCode(html, st.codes);
    html = html.replace(/ZZMATH(\d+)ZZ/g, function (m, i) {
      return '<span class="math-tex" data-i="' + i + '"></span>';
    });
    var box = document.createElement('div');
    box.innerHTML = html;
    Array.prototype.forEach.call(box.querySelectorAll('.math-tex'), function (el) {
      var s = mathStore[+el.getAttribute('data-i')];
      if (!s) return;
      var holder = document.createElement(s.display ? 'div' : 'span');
      holder.className = s.display ? 'math-block' : 'math-inline';
      try {
        katex.render(s.tex, holder, { displayMode: s.display, throwOnError: false, strict: 'ignore', macros: MACROS });
      } catch (e) {
        holder.textContent = s.tex; holder.className += ' math-error';
      }
      el.parentNode.replaceChild(holder, el);
    });
    repairEmphasis(box);
    return box.innerHTML;
  }
  function mdInline(text) {
    var h = md(text || '').trim();
    var m = h.match(/^<p>([\s\S]*)<\/p>$/);
    if (m && m[1].indexOf('<p>') < 0) return m[1];
    return h;
  }

  /* ================= 数据与状态 ================= */
  var DATA = null;
  var SUBJECTS = {}, SECTIONS = {}, QUESTIONS = {}, ALL_IDS = [];
  var store = loadStore();
  var ui = {
    ctx: null, openAna: {}, reveal: {}, drafts: {},
    wbFilter: { subj: 'all', reason: 'all' }, wbLimit: 30,
    redo: null, lastPage: null, activeQid: null
  };

  function emptyStore() { return { answers: {}, self: {}, wrong: {}, starred: {} }; }
  function loadStore() {
    try {
      var s = JSON.parse(localStorage.getItem(STORE_KEY) || 'null');
      if (!s || typeof s !== 'object') return emptyStore();
      return { answers: s.answers || {}, self: s.self || {}, wrong: s.wrong || {}, starred: s.starred || {} };
    } catch (e) { return emptyStore(); }
  }
  function saveStore() {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (e) {}
  }
  function isAuto(q) {
    return q.type === 'choice' && q.mode === 'single' && /^[A-D]$/.test(q.key || '');
  }
  function isMultiAuto(q) {
    return q.type === 'choice' && q.mode === 'multi' && !!q.key && q.options && Object.keys(q.options).length >= 2;
  }
  function isChoiceLike(q) {
    return q.type === 'choice' && q.options && Object.keys(q.options).length >= 2;
  }
  function optionLetters(q) {
    return Object.keys(q.options || {}).sort();
  }
  function qState(qid) {
    var ent = QUESTIONS[qid], q = ent.q;
    var ans = store.answers[qid] || null;
    var self = store.self[qid] || null;
    var wrong = store.wrong[qid] || null;
    var starred = store.starred[qid] || null;
    var answered = false, ok = null;
    if (isAuto(q) || isMultiAuto(q)) {
      if (ans && ans.pick) { answered = true; ok = !!ans.correct; }
    } else if (self && self.grade) {
      answered = true; ok = self.grade === 'good';
    }
    return { ans: ans, self: self, wrong: wrong, starred: starred, answered: answered, ok: ok };
  }
  function sheetClass(qid) {
    var s = qState(qid);
    if (s.wrong) return 'bad';
    if (s.answered) return s.ok === true ? 'ok' : (s.ok === false ? 'bad' : 'mid');
    return '';
  }
  function typeLabel(q) {
    if (q.typeLabel) return q.typeLabel;
    if (q.type === 'choice') return isAuto(q) ? '选择题' : '选择题 · 多空';
    if (q.type === 'freeform') return '综合应用题';
    if (/证明/.test(q.topic || '') || /\*\*【证明】\*\*/.test(q.analysis || '')) return '证明题';
    return '解答题';
  }
  function numTag(q) {
    var sid = q.subjId;
    if (sid === 'zt' || sid === 'cs408' || sid === 'zz' || sid === 'en1') {
      return '<span class="tag tag-num">第 ' + q.num + ' 题</span>';
    }
    if (sid === 'gs' || sid === 'la' || sid === 'gsbig' || sid === 'm1') {
      return '<span class="tag tag-num">题 ' + q.num + '</span>';
    }
    return '<span class="tag tag-num">原题 ' + q.num + '</span>';
  }
  function plainStem(q) {
    return String(q.stem || '')
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '[图]')
      .replace(/\$[^$]*\$/g, '…')
      .replace(/[`*_#>]/g, '')
      .replace(/\s+/g, ' ').trim();
  }

  /* ================= 状态变更 ================= */
  function replaceCard(qid) {
    var el = document.querySelector('[data-card="' + qid + '"]');
    if (!el || !ui.ctx) return;
    var html = null;
    if (ui.ctx.type === 'paper' || ui.ctx.type === 'redo') html = qCardHTML(qid, ui.ctx);
    else if (ui.ctx.type === 'list') html = listItemHTML(qid, ui.ctx);
    if (html) el.outerHTML = html;
  }
  function afterChange(qid) {
    saveStore();
    refreshSidebar();
    if (!ui.ctx) return;
    if (ui.ctx.type === 'paper') {
      replaceCard(qid);
      updateRail();
    } else if (ui.ctx.type === 'list') {
      if (ui.ctx.mode === 'wrong' && !store.wrong[qid]) renderRoute(true);
      else replaceCard(qid);
    } else if (ui.ctx.type === 'redo') {
      renderRoute(true);
    }
  }
  function pickOption(qid, opt) {
    var q = QUESTIONS[qid].q;
    if (!isAuto(q)) return;
    var correct = opt === q.key;
    store.answers[qid] = { pick: opt, correct: correct, ts: Date.now() };
    if (correct) {
      var wr = store.wrong[qid];
      if (wr && wr.auto && !wr.reason && !wr.note) delete store.wrong[qid];
    } else {
      if (!store.wrong[qid]) store.wrong[qid] = { auto: true, reason: '', note: '', ts: Date.now() };
      ui.openAna[qid] = true;
    }
    afterChange(qid);
  }
  function toggleStar(qid) {
    if (store.starred[qid]) delete store.starred[qid];
    else store.starred[qid] = Date.now();
    saveStore(); refreshSidebar();
    if (ui.ctx && ui.ctx.type === 'list' && ui.ctx.mode === 'star' && !store.starred[qid]) {
      renderRoute(true); return;
    }
    replaceCard(qid);
    if (ui.ctx && ui.ctx.type === 'paper') updateRail();
  }
  function toggleWrong(qid) {
    if (store.wrong[qid]) delete store.wrong[qid];
    else store.wrong[qid] = { auto: false, reason: '', note: '', ts: Date.now() };
    afterChange(qid);
  }
  function setReason(qid, reason) {
    var wr = store.wrong[qid];
    if (!wr) wr = store.wrong[qid] = { auto: false, reason: '', note: '', ts: Date.now() };
    wr.reason = wr.reason === reason ? '' : reason;
    wr.ts = Date.now();
    afterChange(qid);
  }
  function selfGrade(qid, grade) {
    var q = QUESTIONS[qid].q;
    store.self[qid] = { grade: grade, ts: Date.now() };
    if (grade === 'good') {
      var wr = store.wrong[qid];
      if (wr && wr.auto && !wr.reason && !wr.note) delete store.wrong[qid];
    } else {
      if (!store.wrong[qid]) {
        store.wrong[qid] = { auto: true, reason: grade === 'bad' ? '方法不会' : '掌握不牢', note: '', ts: Date.now() };
      }
    }
    void q;
    afterChange(qid);
  }
  function toggleMulti(qid, opt) {
    var q = QUESTIONS[qid].q;
    if (!isMultiAuto(q)) return;
    if (store.answers[qid]) return;          // 已提交，需先「重新作答」
    var d = ui.drafts[qid] || (ui.drafts[qid] = []);
    var i = d.indexOf(opt);
    if (i >= 0) d.splice(i, 1); else d.push(opt);
    d.sort();
    replaceCard(qid);
  }
  function submitMulti(qid) {
    var q = QUESTIONS[qid].q;
    if (!isMultiAuto(q)) return;
    var d = (ui.drafts[qid] || []).slice().sort().join('');
    if (!d) { toast('请先选择选项'); return; }
    var correct = d === q.key;
    store.answers[qid] = { pick: d, correct: correct, ts: Date.now() };
    if (correct) {
      var wr = store.wrong[qid];
      if (wr && wr.auto && !wr.reason && !wr.note) delete store.wrong[qid];
    } else {
      if (!store.wrong[qid]) store.wrong[qid] = { auto: true, reason: '', note: '', ts: Date.now() };
      ui.openAna[qid] = true;
    }
    delete ui.drafts[qid];
    afterChange(qid);
  }
  function redoMulti(qid) {
    delete store.answers[qid];
    delete ui.drafts[qid];
    var wr = store.wrong[qid];
    if (wr && wr.auto && !wr.reason && !wr.note) delete store.wrong[qid];
    afterChange(qid);
  }

  /* ================= 侧栏 / 外壳 ================= */
  function navItem(key, ico, txt, href, extra) {
    return '<a class="nav-item" data-nav="' + key + '" href="' + href + '">' +
      '<span class="nav-ico">' + ico + '</span><span class="nav-txt">' + txt + '</span>' + (extra || '') + '</a>';
  }
  function sidebarHTML() {
    return '<aside class="side" id="side">' +
      '<div class="side-head">' +
        '<a class="brand" href="#/home"><span class="brand-logo">刷</span>' +
        '<span class="brand-text"><b>错题刷题</b><small>408 · 数学 · 11408</small></span></a>' +
        '<button class="side-collapse" id="sideCollapse" title="收起侧栏" aria-label="收起侧栏">«</button>' +
      '</div>' +
      '<nav class="side-nav">' +
        '<div class="nav-label">学习</div>' +
        navItem('home', '🏠', '首页', '#/home') +
        navItem('408', '💻', '408 错题', '#/lib/408') +
        navItem('math', '📐', '数学错题', '#/lib/math') +
        '<div class="nav-label">真题</div>' +
        navItem('math1', '📕', '数学一真题', '#/lib/math1') +
        navItem('english1', '📘', '英语一真题', '#/lib/english1') +
        navItem('cs408', '🧪', '408 真题', '#/lib/cs408') +
        navItem('politics', '📋', '政治真题', '#/lib/politics') +
        '<div class="nav-label">复习</div>' +
        navItem('wrongbook', '🚩', '错题本', '#/wrongbook', '<span class="nav-badge" id="sideBadgeWrong">0</span>') +
        navItem('starred', '⭐', '重点题本', '#/starred', '<span class="nav-badge" id="sideBadgeStar">0</span>') +
        navItem('redo', '🔁', '错题重做', '#/redo') +
        '<div class="nav-label">工具</div>' +
        navItem('compose', '🎲', '随机组卷', '#/compose') +
        navItem('guide', '📖', '使用说明', '#/guide') +
      '</nav>' +
      '<div class="side-foot">' +
        '<div class="side-progress" id="sideProgress"></div>' +
        '<a class="back-link" href="../index.html">← 返回笔记站</a>' +
      '</div></aside>';
  }
  function initShell() {
    var app = $('#app');
    app.className = 'app' + (localStorage.getItem(SIDE_KEY) === '1' ? ' collapsed' : '');
    app.innerHTML = sidebarHTML() +
      '<div class="side-mask" id="sideMask"></div>' +
      '<div class="content-wrap">' +
        '<header class="mobile-top"><button class="menu-btn" id="menuBtn" aria-label="打开导航">☰</button>' +
        '<a class="brand-mini" href="#/home">错题刷题</a></header>' +
        '<main class="main" id="main"></main>' +
      '</div>';
    $('#sideCollapse').addEventListener('click', function () {
      app.classList.toggle('collapsed');
      try { localStorage.setItem(SIDE_KEY, app.classList.contains('collapsed') ? '1' : '0'); } catch (e) {}
    });
    $('#menuBtn').addEventListener('click', function () {
      $('#side').classList.add('open'); $('#sideMask').classList.add('open');
    });
    $('#sideMask').addEventListener('click', closeSide);
    $('#side').addEventListener('click', function (ev) {
      if (ev.target.closest && ev.target.closest('a')) closeSide();
    });
    refreshSidebar();
  }
  function closeSide() {
    var s = $('#side'), m = $('#sideMask');
    if (s) s.classList.remove('open'); if (m) m.classList.remove('open');
  }
  function refreshSidebar() {
    var wrongCount = 0, starCount = 0, answered = 0;
    ALL_IDS.forEach(function (id) {
      var s = qState(id);
      if (s.wrong) wrongCount++;
      if (s.starred) starCount++;
      if (s.answered) answered++;
    });
    var bw = $('#sideBadgeWrong'), bs = $('#sideBadgeStar');
    if (bw) bw.textContent = wrongCount;
    if (bs) bs.textContent = starCount;
    var sp = $('#sideProgress');
    if (sp) {
      sp.innerHTML = '<span>已刷 <b>' + answered + '</b> / ' + ALL_IDS.length + '</span>' +
        '<div class="bar"><i style="width:' + pct(answered, ALL_IDS.length) + '%"></i></div>';
    }
  }
  function setActiveNav(nav) {
    $$('.nav-item').forEach(function (a) {
      a.classList.toggle('active', a.getAttribute('data-nav') === nav);
    });
  }
  function crumbs(items) {
    return '<div class="crumbs">' + items.map(function (it) {
      return it.href ? '<a href="' + it.href + '">' + esc(it.name) + '</a>' : '<span>' + esc(it.name) + '</span>';
    }).join('<span class="crumb-sep">›</span>') + '</div>';
  }
  function notFound() {
    return '<div class="page">' + crumbs([{ name: '首页', href: '#/home' }, { name: '页面不存在' }]) +
      '<div class="empty-state"><div class="big">🧭</div><p>没有找到这个页面</p>' +
      '<p><a class="link-teal" href="#/home">回到首页</a></p></div></div>';
  }

  /* ================= 路由 ================= */
  function navForPaper(sid) {
    if (sid === 'compose') return 'compose';
    var s = SUBJECTS[sid];
    return s ? s.lib : 'home';
  }
  function renderRoute(keepScroll) {
    var raw = (location.hash || '#/home').replace(/^#\/?/, '');
    if (!raw) raw = 'home';
    var parts = raw.split('/').map(function (x) { try { return decodeURIComponent(x); } catch (e) { return x; } });
    var page = parts[0] || 'home';
    var y = keepScroll ? window.pageYOffset : 0;
    var main = $('#main');
    var html, nav = page;
    ui.ctx = null;
    if (page === 'home') { html = renderHome(); nav = 'home'; }
    else if (page === 'lib') { html = renderLib(parts[1]); nav = LIB_META[parts[1]] ? parts[1] : '408'; }
    else if (page === 'subj') {
      html = renderSubject(parts[1]);
      var sj = SUBJECTS[parts[1]];
      nav = sj ? sj.lib : 'home';
    }
    else if (page === 'paper') { html = renderPaperPage(parts[1], parts[2]); nav = navForPaper(parts[1]); }
    else if (page === 'wrongbook') { html = renderListPage('wrong'); nav = 'wrongbook'; }
    else if (page === 'starred') { html = renderListPage('star'); nav = 'starred'; }
    else if (page === 'redo') {
      if (ui.lastPage !== 'redo') ui.redo = initRedo();
      html = renderRedo(); nav = 'redo';
    }
    else if (page === 'compose') {
      if (parts[1] === 'run') { html = renderPaperPage('compose', 'run'); nav = 'compose'; }
      else { html = renderCompose(); nav = 'compose'; }
    }
    else if (page === 'guide') { html = renderGuide(); nav = 'guide'; }
    else { html = notFound(); nav = 'home'; }
    ui.lastPage = page;
    main.innerHTML = html;
    setActiveNav(nav);
    closeSide();
    if (ui.ctx && ui.ctx.type === 'paper') {
      if (!ui.activeQid || ui.ctx.ids.indexOf(ui.activeQid) < 0) ui.activeQid = ui.ctx.ids[0] || null;
      applyActiveSheet();
    }
    if (keepScroll) window.scrollTo(0, y); else if (!keepScroll) window.scrollTo(0, 0);
  }

  /* ================= 首页 ================= */
  function libStats(lib) {
    var ids = ALL_IDS.filter(function (id) { return QUESTIONS[id].subject.lib === lib; });
    var answered = 0, ok = 0, graded = 0, wrong = 0, subjCount = 0, secCount = 0;
    DATA.subjects.forEach(function (s) {
      if (s.lib === lib) { subjCount++; secCount += s.sections.length; }
    });
    ids.forEach(function (id) {
      var st = qState(id);
      if (st.answered) {
        answered++;
        if (st.ok === true) { ok++; graded++; }
        else if (st.ok === false) graded++;
      }
      if (st.wrong) wrong++;
    });
    return { total: ids.length, answered: answered, ok: ok, graded: graded, wrong: wrong, subjCount: subjCount, secCount: secCount };
  }
  function statCard(label, val, unit, sub) {
    return '<div class="stat-card"><div class="stat-lab">' + esc(label) + '</div>' +
      '<div class="stat-val">' + val + (unit ? '<small>' + unit + '</small>' : '') + '</div>' +
      (sub ? '<div class="stat-sub">' + sub + '</div>' : '') + '</div>';
  }
  function renderHome() {
    var l408 = libStats('408'), lMath = libStats('math');
    var total = 0, answered = 0, graded = 0, ok = 0, wrong = 0, star = 0;
    ALL_IDS.forEach(function (id) {
      var s = qState(id);
      total++;
      if (s.answered) {
        answered++;
        if (s.ok === true) { ok++; graded++; }
        else if (s.ok === false) graded++;
      }
      if (s.wrong) wrong++;
      if (s.starred) star++;
    });
    var examTotal = total - l408.total - lMath.total;
    var d = new Date();
    var week = '日一二三四五六'[d.getDay()];
    var recentIds = Object.keys(store.wrong).filter(function (id) { return !!QUESTIONS[id]; })
      .sort(function (a, b) { return (store.wrong[b].ts || 0) - (store.wrong[a].ts || 0); }).slice(0, 6);
    var recentHTML = recentIds.length
      ? '<h2 class="sec-title">最近错题</h2><div class="recent-list">' + recentIds.map(function (id) {
          var ent = QUESTIONS[id], q = ent.q, wr = store.wrong[id];
          return '<a class="recent-item" href="#/paper/' + ent.subject.id + '/' + ent.section.id + '">' +
            '<span class="recent-tag">' + esc(ent.subject.name) + '</span>' +
            '<span class="recent-txt">' + esc(plainStem(q)) + '</span>' +
            '<span class="recent-go">' + (wr.reason ? esc(wr.reason) + ' · ' : '') + '去重做 →</span></a>';
        }).join('') + '</div>'
      : '';
    var examCards = EXAM_LIBS.map(function (lib) {
      var st = libStats(lib);
      var subj = DATA.subjects.filter(function (s) { return s.lib === lib; })[0];
      if (!subj) return '';
      var meta = LIB_META[lib];
      return '<a class="lib-card exam-card" href="#/lib/' + lib + '">' +
        '<div class="lib-head"><span class="lib-icon">' + subj.icon + '</span><div><div class="lib-title">' + esc(meta.name) + '</div>' +
        '<div class="lib-meta">' + st.secCount + ' 套 · ' + st.total + ' 题</div></div></div>' +
        '<div class="lib-desc">' + esc(subj.desc) + '</div>' +
        '<div class="progress-line"><div class="bar"><i style="width:' + pct(st.answered, st.total || 1) + '%"></i></div><span>' + st.answered + ' / ' + st.total + '</span></div>' +
        '<div class="lib-foot"><span>错题 ' + st.wrong + ' 题</span><span class="lib-enter">进入练习 →</span></div></a>';
    }).join('');

    return '<div class="page">' +
      '<div class="home-hero"><div class="hero-date">' + (d.getMonth() + 1) + '月' + d.getDate() + ' 日 星期' + week + '</div>' +
      '<h1>错题刷题</h1>' +
      '<p class="hero-sub">把整理的 <b>408</b> 与 <b>数学</b> 错题，连同 <b>数学一 / 英语一 / 408 / 政治</b> 真题做成一整套可以反复刷的题库：点选作答、自动判分、标记错因与备注；复盘时筛选错题，一键导出报告给 AI 分析。</p></div>' +
      '<div class="stat-row">' +
        statCard('题库总量', total, '题', '错题 ' + (l408.total + lMath.total) + ' · 真题 ' + examTotal) +
        statCard('已作答', answered, '题', '完成度 ' + pct(answered, total) + '%') +
        statCard('正确率', graded ? pct(ok, graded) + '%' : '—', '', graded ? '已判分 ' + graded + ' 题 · 答对 ' + ok + ' 题' : '作答后自动统计') +
        statCard('错题本', wrong, '题', '重点题 ' + star + ' 题') +
      '</div>' +
      '<h2 class="sec-title">题库</h2>' +
      '<div class="lib-grid">' +
        '<a class="lib-card" href="#/lib/408">' +
          '<div class="lib-head"><span class="lib-icon">💻</span><div><div class="lib-title">408 错题</div>' +
          '<div class="lib-meta">' + l408.subjCount + ' 册 · ' + l408.secCount + ' 节 · ' + l408.total + ' 题</div></div></div>' +
          '<div class="lib-desc">操作系统 · 数据结构 · 计算机组成原理 · 计算机网络（客观题知识漏洞）+ 2017 真题错题。</div>' +
          '<div class="progress-line"><div class="bar"><i style="width:' + pct(l408.answered, l408.total || 1) + '%"></i></div><span>' + l408.answered + ' / ' + l408.total + '</span></div>' +
          '<div class="lib-foot"><span>错题 ' + l408.wrong + ' 题</span><span class="lib-enter">进入练习 →</span></div>' +
        '</a>' +
        '<a class="lib-card math" href="#/lib/math">' +
          '<div class="lib-head"><span class="lib-icon math">📐</span><div><div class="lib-title">数学错题</div>' +
          '<div class="lib-meta">' + lMath.subjCount + ' 册 · ' + lMath.secCount + ' 章 · ' + lMath.total + ' 题</div></div></div>' +
          '<div class="lib-desc">高等数学 · 线性代数（题目精练）+ 高数大题（解答/证明题）。</div>' +
          '<div class="progress-line"><div class="bar"><i style="width:' + pct(lMath.answered, lMath.total || 1) + '%"></i></div><span>' + lMath.answered + ' / ' + lMath.total + '</span></div>' +
          '<div class="lib-foot"><span>错题 ' + lMath.wrong + ' 题</span><span class="lib-enter">进入练习 →</span></div>' +
        '</a>' +
      '</div>' +
      '<h2 class="sec-title">真题</h2>' +
      '<div class="lib-grid">' + examCards + '</div>' +
      '<h2 class="sec-title">复习</h2>' +
      '<div class="quick-grid">' +
        '<a class="quick-card" href="#/wrongbook"><div class="quick-ico">🚩</div><div class="quick-name"><span>错题本</span><span>›</span></div><div class="quick-desc">按错因筛选复盘 · ' + wrong + ' 题</div></a>' +
        '<a class="quick-card" href="#/starred"><div class="quick-ico">⭐</div><div class="quick-name"><span>重点题本</span><span>›</span></div><div class="quick-desc">集中复盘重点题 · ' + star + ' 题</div></a>' +
        '<a class="quick-card" href="#/redo"><div class="quick-ico">🔁</div><div class="quick-name"><span>错题重做</span><span>›</span></div><div class="quick-desc">随机抽错题再刷一遍</div></a>' +
        '<a class="quick-card" href="#/compose"><div class="quick-ico">🎲</div><div class="quick-name"><span>随机组卷</span><span>›</span></div><div class="quick-desc">按范围抽题组成一套卷</div></a>' +
      '</div>' +
      recentHTML +
      '</div>';
  }

  /* ================= 题库页 / 科目页 ================= */
  function renderLib(lib) {
    var meta = LIB_META[lib];
    if (!meta) return notFound();
    var subs = DATA.subjects.filter(function (s) { return s.lib === lib; });
    if (!subs.length) return notFound();
    var st = libStats(lib);
    var isMathNote = lib === 'math';
    var cards = subs.map(function (s) {
      var ids = [];
      s.sections.forEach(function (sec) { sec.questions.forEach(function (q) { ids.push(q.id); }); });
      var a = 0, w = 0;
      ids.forEach(function (id) { var qs = qState(id); if (qs.answered) a++; if (qs.wrong) w++; });
      var unit = meta.exam ? ' 套' : (isMathNote ? ' 章' : ' 节');
      return '<a class="paper-card" href="#/subj/' + s.id + '">' +
        '<div class="pt">' + s.icon + ' ' + esc(s.name) + '</div>' +
        '<div class="pm">' + s.sections.length + unit + ' · ' + ids.length + ' 题</div>' +
        '<div class="pm">' + esc(s.desc) + '</div>' +
        '<div class="progress-line" style="margin-top:6px"><div class="bar"><i style="width:' + pct(a, ids.length || 1) + '%"></i></div><span>' + a + '/' + ids.length + '</span></div>' +
        '<div class="pf"><span>错题 ' + w + ' · 已答 ' + a + '</span><span class="go">查看' + (meta.exam ? '年份' : (isMathNote ? '章节' : '小节')) + ' →</span></div></a>';
    }).join('');
    var subText = meta.exam
      ? '共 ' + st.secCount + ' 套 · ' + st.total + ' 题。按年份整套练习：选择题自动判分，主观题/解答题附参考答案并支持自评。'
      : (isMathNote
        ? '高数、线代与高数大题共 ' + st.subjCount + ' 册 · ' + st.secCount + ' 章 · ' + st.total + ' 题。源自《题目.md》《大题.md》：选择题自动判分，解答/证明题看完解析后自评。'
        : '四科客观题知识漏洞 + 2017 真题错题，共 ' + st.subjCount + ' 册 · ' + st.secCount + ' 节 · ' + st.total + ' 题。按小节练习，选择题自动判分，错题可选错因并导出报告。');
    var statHtml = meta.exam
      ? statCard('套数', st.secCount, '套', '按年份') +
        statCard('题目', st.total, '题', '已作答 ' + st.answered + ' 题') +
        statCard('已作答', st.answered, '题', '完成度 ' + pct(st.answered, st.total) + '%') +
        statCard('错题', st.wrong, '题', '错题本累计')
      : statCard('册数', st.subjCount, '册', '') +
        statCard(isMathNote ? '章节' : '小节', st.secCount, '', '') +
        statCard('题目', st.total, '题', '已作答 ' + st.answered + ' 题') +
        statCard('错题', st.wrong, '题', '错题本累计');
    return '<div class="page">' +
      crumbs([{ name: '首页', href: '#/home' }, { name: meta.name }]) +
      '<h1>' + meta.name + '</h1>' +
      '<p class="page-sub">' + subText + '</p>' +
      '<div class="stat-row">' + statHtml + '</div>' +
      '<h2 class="sec-title">' + (meta.exam ? '按册 / 年份练习' : (isMathNote ? '按册练习' : '按科目练习')) + '</h2>' +
      '<div class="paper-grid">' + cards + '</div></div>';
  }
  function renderSubject(sid) {
    var s = SUBJECTS[sid];
    if (!s) return notFound();
    var meta = LIB_META[s.lib] || { name: s.name, exam: false };
    var ids = [], a = 0, w = 0;
    s.sections.forEach(function (sec) { sec.questions.forEach(function (q) { ids.push(q.id); }); });
    ids.forEach(function (id) { var st = qState(id); if (st.answered) a++; if (st.wrong) w++; });
    var cards = s.sections.map(function (sec) {
      var sa = 0, sw = 0;
      sec.questions.forEach(function (q) { var st = qState(q.id); if (st.answered) sa++; if (st.wrong) sw++; });
      var extra = '';
      if (s.lib === 'english1') {
        var nMat = sec.materials ? Object.keys(sec.materials).length : 0;
        extra = nMat + ' 篇 · ';
      }
      return '<a class="paper-card" href="#/paper/' + s.id + '/' + sec.id + '">' +
        '<div class="pt">' + esc(sec.title) + '</div>' +
        '<div class="pm">' + extra + sec.questions.length + ' 题 · 已答 ' + sa + ' · 错题 ' + sw + '</div>' +
        '<div class="progress-line"><div class="bar"><i style="width:' + pct(sa, sec.questions.length || 1) + '%"></i></div></div>' +
        '<div class="pf"><span>' + sa + ' / ' + sec.questions.length + '</span><span class="go">开始练习 →</span></div></a>';
    }).join('');
    var unit = meta.exam ? ' 套' : (s.lib === 'math' ? ' 章' : ' 节');
    var subjCrumbs = [{ name: '首页', href: '#/home' }, { name: meta.name, href: '#/lib/' + s.lib }];
    if (s.name !== meta.name) subjCrumbs.push({ name: s.name });
    return '<div class="page">' +
      crumbs(subjCrumbs) +
      '<div class="subj-head"><h1>' + s.icon + ' ' + esc(s.name) + '</h1><span class="spacer"></span>' +
      (meta.exam ? '' : '<a class="btn btn-primary" href="#/paper/' + s.id + '/all">开始全部练习（' + ids.length + ' 题）</a>') +
      '</div>' +
      '<p class="page-sub">' + esc(s.desc) + ' · 共 ' + s.sections.length + unit + ' · ' + ids.length + ' 题 · 已作答 ' + a + ' 题 · 错题 ' + w + ' 题</p>' +
      '<div class="paper-grid">' + cards + '</div></div>';
  }

  /* ================= 试卷（刷题）页 ================= */
  function makePaperCtx(o) {
    var ctx = {
      type: 'paper', title: o.title, crumbs: o.crumbs, ids: o.ids, seq: {},
      subjId: o.subjId || null, secId: o.secId || null, pager: o.pager || null,
      exportTitle: o.exportTitle || o.title
    };
    o.ids.forEach(function (qid, i) { ctx.seq[qid] = i + 1; });
    return ctx;
  }
  function renderPaperPage(sid, secid) {
    var ctx;
    if (sid === 'compose') {
      var raw = null;
      try { raw = JSON.parse(sessionStorage.getItem(COMPOSE_KEY) || 'null'); } catch (e) {}
      if (!raw || !raw.ids || !raw.ids.length) {
        return '<div class="page">' + crumbs([{ name: '首页', href: '#/home' }, { name: '随机组卷', href: '#/compose' }, { name: '组卷结果' }]) +
          '<div class="empty-state"><div class="big">🎲</div><p>还没有组卷结果</p><p><a class="link-teal" href="#/compose">去随机组卷</a></p></div></div>';
      }
      var ids = raw.ids.filter(function (id) { return !!QUESTIONS[id]; });
      ctx = makePaperCtx({
        title: raw.title || ('随机组卷 · ' + ids.length + ' 题'),
        crumbs: [{ name: '首页', href: '#/home' }, { name: '随机组卷', href: '#/compose' }, { name: '组卷结果' }],
        ids: ids, exportTitle: raw.title || '随机组卷'
      });
      ui.ctx = ctx;
      return paperPageHTML(ctx);
    }
    var s = SUBJECTS[sid];
    if (!s) return notFound();
    var libMeta = LIB_META[s.lib] || { name: '408 错题', exam: false };
    var libName = libMeta.name;
    var crumbMid = (s.name === libName) ? [] : [{ name: s.name, href: '#/subj/' + s.id }];
    if (secid === 'all') {
      if (libMeta.exam) return notFound();
      var allIds = [];
      s.sections.forEach(function (sec) { sec.questions.forEach(function (q) { allIds.push(q.id); }); });
      ctx = makePaperCtx({
        title: s.name + ' · 全部题目',
        crumbs: [{ name: '首页', href: '#/home' }, { name: libName, href: '#/lib/' + s.lib }].concat(crumbMid).concat([{ name: '全部题目' }]),
        ids: allIds, subjId: s.id, secId: 'all', exportTitle: s.name + ' 全部错题'
      });
    } else {
      var sec = SECTIONS[secid];
      if (!sec || sec.subject.id !== s.id) return notFound();
      var sids = sec.questions.map(function (q) { return q.id; });
      ctx = makePaperCtx({
        title: sec.title,
        crumbs: [{ name: '首页', href: '#/home' }, { name: libName, href: '#/lib/' + s.lib }].concat(crumbMid).concat([{ name: sec.title }]),
        ids: sids, subjId: s.id, secId: sec.id, exportTitle: s.name + ' · ' + sec.title,
        pager: {
          prev: sec.si > 0 ? { href: '#/paper/' + s.id + '/' + s.sections[sec.si - 1].id, title: s.sections[sec.si - 1].title } : null,
          next: sec.si < s.sections.length - 1 ? { href: '#/paper/' + s.id + '/' + s.sections[sec.si + 1].id, title: s.sections[sec.si + 1].title } : null
        }
      });
    }
    ui.ctx = ctx;
    return paperPageHTML(ctx);
  }
  function paperSubHTML(ctx) {
    var a = 0, w = 0, s = 0;
    ctx.ids.forEach(function (qid) {
      var st = qState(qid);
      if (st.answered) a++;
      if (st.wrong) w++;
      if (st.starred) s++;
    });
    var hasAuto = ctx.ids.some(function (id) { return isAuto(QUESTIONS[id].q); });
    var hasMulti = ctx.ids.some(function (id) { return isMultiAuto(QUESTIONS[id].q); });
    var hint = hasMulti ? '选择题自动判分（多选题选出全部正确项后提交），做错的标上错因；解答题看完解析后自评。'
      : (hasAuto ? '选择题点选项自动判分，做错的标上错因；解答题看完解析后自评。' : '先自测再展开答案与解析，按「会做 / 模糊 / 不会」自评。');
    return '共 ' + ctx.ids.length + ' 题，已作答 ' + a + ' 题，标记错题 ' + w + ' 题' + (s ? '，重点 ' + s + ' 题' : '') + '。' + hint;
  }
  function paperPageHTML(ctx) {
    var lastMat = null;
    var cards = ctx.ids.map(function (qid) {
      var ent = QUESTIONS[qid], out = '';
      var mid = ent.q.materialId;
      if (mid && mid !== lastMat && ent.section.materials && ent.section.materials[mid]) {
        out += materialHTML(ent.section.materials[mid]);
        lastMat = mid;
      }
      return out + qCardHTML(qid, ctx);
    }).join('');
    var pager = '';
    if (ctx.pager) {
      var p = ctx.pager;
      pager = '<div class="paper-pager">' +
        (p.prev ? '<a class="pager-link prev" href="' + p.prev.href + '"><small>← 上一节</small>' + esc(p.prev.title) + '</a>' : '<span class="pager-link" style="visibility:hidden"></span>') +
        (p.next ? '<a class="pager-link next" href="' + p.next.href + '"><small>下一节 →</small>' + esc(p.next.title) + '</a>' : '') +
        '</div>';
    }
    return '<div class="page">' + crumbs(ctx.crumbs) +
      '<h1>' + esc(ctx.title) + '</h1>' +
      '<p class="page-sub" id="paperSub">' + paperSubHTML(ctx) + '</p>' +
      '<div class="paper-layout"><div class="paper-main" id="paperMain">' + cards + pager + '</div>' +
      '<aside class="paper-rail" id="paperRail">' + railHTML(ctx) + '</aside></div></div>';
  }
  /* ---------- 英语阅读材料 ---------- */
  function matParagraphsHTML(paras) {
    return (paras || []).map(function (p) {
      var s = esc(p || '');
      s = s.replace(/〔(\d+)〕/g, '<span class="blank-mark">〔$1〕</span>');
      return '<p class="mat-para">' + s + '</p>';
    }).join('');
  }
  function matOptionsHTML(opts, isPara) {
    if (!opts || !opts.length) return '';
    return '<div class="mat-opts' + (isPara ? ' para' : '') + '">' + opts.map(function (o) {
      return '<div class="mat-opt"><span class="mat-opt-l">' + esc(o.label || '') + '</span>' +
        '<span class="mat-opt-t">' + esc(o.text || '') + '</span></div>';
    }).join('') + '</div>';
  }
  function materialHTML(mat) {
    if (!mat) return '';
    var tl = ENG_TYPE[mat.type] || '材料';
    var html = '<section class="material-card">';
    html += '<div class="mat-head">' +
      (mat.title && mat.title !== tl ? '<span class="tag tag-mat">' + esc(mat.title) + '</span>' : '') +
      '<span class="tag tag-type">' + esc(tl) + '</span>' +
      (mat.section ? '<span class="mat-sec">' + esc(mat.section) + '</span>' : '') +
      (mat.translations && mat.translations.length ? '<span class="spacer"></span><button class="btn-ghost mat-trans-btn" data-act="toggle-trans">显示译文</button>' : '') +
      '</div>';
    var pb = mat.partB;
    if (pb) {
      if (pb.instructions) html += '<div class="mat-instr">' + esc(pb.instructions) + '</div>';
      if (pb.kind === 'ordering' && pb.order && pb.order.length) {
        html += '<div class="mat-order">' + pb.order.map(function (o) {
          if (o.given) return '<span class="mat-box given">' + esc(o.given) + '</span>';
          return '<span class="mat-box blank">' + esc(String(o.number)) + '</span>';
        }).join('<span class="mat-arrow">→</span>') + '</div>';
        html += matOptionsHTML(pb.options, true);
      } else {
        html += matParagraphsHTML(pb.passage || []);
        html += matOptionsHTML(pb.options, false);
      }
    } else {
      html += matParagraphsHTML(mat.paragraphs || []);
    }
    if (mat.translations && mat.translations.length) {
      html += '<div class="mat-trans"><div class="mat-tr-title">参考译文</div>' +
        mat.translations.map(function (t, i) {
          return '<div class="mat-tr-item"><span class="mat-tr-num">' + (i + 1) + '</span>' + esc(t || '') + '</div>';
        }).join('') + '</div>';
    }
    html += '</section>';
    return html;
  }
  function materialOf(qid) {
    var ent = QUESTIONS[qid];
    if (!ent || !ent.q || !ent.q.materialId) return null;
    var mats = ent.section && ent.section.materials;
    return mats ? (mats[ent.q.materialId] || null) : null;
  }
  function wrongPanelHTML(qid, wr) {
    var chips = REASONS.map(function (r) {
      return '<button class="reason-chip' + (wr.reason === r ? ' on' : '') + '" data-act="reason" data-qid="' + qid + '" data-reason="' + r + '">' + r + '</button>';
    }).join('');
    return '<div class="wrong-panel">' +
      '<div class="wrong-row"><span class="wrong-label">错因</span>' + chips + '</div>' +
      '<div class="wrong-row"><span class="wrong-label">备注</span>' +
      '<input class="note-input" data-act="note" data-qid="' + qid + '" value="' + esc(wr.note || '') + '" placeholder="卡在哪里？一句话记下来（自动保存）"></div></div>';
  }
  function qCardHTML(qid, ctx) {
    var ent = QUESTIONS[qid], q = ent.q;
    var st = qState(qid);
    var seq = (ctx.seq && ctx.seq[qid]) || 1;
    var auto = isAuto(q);
    var multi = isMultiAuto(q);
    var choiceLike = isChoiceLike(q);
    var open = !!ui.openAna[qid];
    var revealed = !!ui.reveal[qid];
    var pick = st.ans && st.ans.pick;
    var draft = ui.drafts[qid] || [];
    var html = '<article class="q-card" id="q-' + qid + '" data-card="' + qid + '">';
    html += '<div class="q-head"><div class="q-head-left"><span class="q-no">' + seq + '</span>' +
      '<span class="tag tag-type">' + esc(typeLabel(q)) + '</span>' + numTag(q) +
      (q.tags && q.tags.length ? q.tags.map(function (t) { return '<span class="tag tag-warn">' + esc(t) + '</span>'; }).join('') : '') +
      '<span class="q-topic" title="' + esc(q.topic || '') + '">' + mdInline(q.topic || '') + '</span></div>' +
      '<div class="q-head-right">' +
      '<button class="chip-btn' + (st.starred ? ' on gold' : '') + '" data-act="star" data-qid="' + qid + '">' + (st.starred ? '★ 已标重点' : '☆ 标重点') + '</button>' +
      '<button class="chip-btn' + (st.wrong ? ' on red' : '') + '" data-act="wrong" data-qid="' + qid + '">' + (st.wrong ? '🚩 已是错题' : '🚩 标记做错') + '</button>' +
      '</div></div>';
    html += '<div class="q-stem md">' + md(q.stem) + '</div>';
    if (q.stemTrans) html += '<div class="stem-tr">译：' + esc(q.stemTrans) + '</div>';
    if (choiceLike) {
      var letters = optionLetters(q);
      html += '<div class="opts' + ((auto || multi) ? '' : ' static') + '">';
      letters.forEach(function (L) {
        var cls = 'opt', mark = '';
        var tr = (q.optTrans && q.optTrans[L]) ? '<span class="opt-tr">' + esc(q.optTrans[L]) + '</span>' : '';
        if (auto) {
          if (st.ans && st.ans.pick) {
            if (L === q.key) { cls += ' correct'; mark = '<span class="opt-mark">✓ 正确答案</span>'; }
            else if (L === pick) { cls += ' wrong'; mark = '<span class="opt-mark">✗ 你的选择</span>'; }
          } else if (revealed || open) {
            if (L === q.key) { cls += ' correct'; mark = '<span class="opt-mark">✓ 正确答案</span>'; }
          }
          html += '<button class="' + cls + '" data-act="option" data-qid="' + qid + '" data-opt="' + L + '">' +
            '<span class="opt-l">' + L + '</span><span class="opt-t md">' + mdInline(q.options[L]) + mark + tr + '</span></button>';
        } else if (multi) {
          if (st.ans && st.ans.pick) {
            if (q.key.indexOf(L) >= 0) { cls += ' correct'; mark = '<span class="opt-mark">✓ 正确答案</span>'; }
            else if (pick.indexOf(L) >= 0) { cls += ' wrong'; mark = '<span class="opt-mark">✗ 你的选择</span>'; }
            html += '<div class="' + cls + '"><span class="opt-l">' + L + '</span><span class="opt-t md">' + mdInline(q.options[L]) + mark + tr + '</span></div>';
          } else if (revealed) {
            if (q.key.indexOf(L) >= 0) { cls += ' correct'; mark = '<span class="opt-mark">✓ 参考答案</span>'; }
            html += '<div class="' + cls + '"><span class="opt-l">' + L + '</span><span class="opt-t md">' + mdInline(q.options[L]) + mark + tr + '</span></div>';
          } else {
            if (draft.indexOf(L) >= 0) { cls += ' picked'; mark = '<span class="opt-mark">✓ 已选</span>'; }
            html += '<button class="' + cls + '" data-act="multi-toggle" data-qid="' + qid + '" data-opt="' + L + '">' +
              '<span class="opt-l">' + L + '</span><span class="opt-t md">' + mdInline(q.options[L]) + mark + tr + '</span></button>';
          }
        } else {
          var keyStr = q.key || '';
          if ((revealed || open) && keyStr.indexOf(L) >= 0) { cls += ' correct'; mark = '<span class="opt-mark">✓ 参考答案</span>'; }
          if (pick && pick.indexOf(L) >= 0 && keyStr.indexOf(L) < 0) { cls += ' wrong'; mark = '<span class="opt-mark">✗ 你的选择</span>'; }
          html += '<div class="' + cls + '"><span class="opt-l">' + L + '</span><span class="opt-t md">' + mdInline(q.options[L]) + mark + tr + '</span></div>';
        }
      });
      html += '</div>';
    }
    if (multi && !(st.ans && st.ans.pick) && !revealed) {
      var selTxt = draft.length ? '（已选 ' + esc(draft.join('、')) + '）' : '';
      html += '<div class="multi-actions"><span class="multi-tip">多选题：选出全部正确选项后提交' + selTxt + '</span>' +
        '<button class="btn btn-sm btn-primary" data-act="submit-multi" data-qid="' + qid + '"' + (draft.length ? '' : ' disabled') + '>提交答案</button></div>';
    }
    if ((auto || multi) && st.ans && st.ans.pick) {
      html += '<div class="q-result ' + (st.ans.correct ? 'ok' : 'bad') + '">' +
        (st.ans.correct ? '✓ 回答正确' : '✗ 回答错误 · 正确答案 ' + esc(q.key)) +
        '<span class="my-ans">（我的答案：' + esc(st.ans.pick) + '）</span></div>';
    } else if ((revealed || (open && !auto && !multi)) && q.answer) {
      html += '<div class="q-answer-box">参考答案：<b>' + esc(q.answer) + '</b></div>';
    }
    html += '<div class="q-foot"><div class="q-foot-left">';
    if (auto) {
      html += '<span class="my-answer">我的答案：<b>' + (st.ans && st.ans.pick ? esc(st.ans.pick) : '未记录') + '</b></span>';
      if (!st.ans || !st.ans.pick) {
        html += '<button class="btn-ghost" data-act="reveal" data-qid="' + qid + '">' + (revealed ? '隐藏答案' : '显示本题答案') + '</button>';
      }
    } else if (multi) {
      html += '<span class="my-answer">我的答案：<b>' + (st.ans && st.ans.pick ? esc(st.ans.pick) : '未记录') + '</b></span>';
      if (st.ans && st.ans.pick) {
        html += '<button class="btn-ghost" data-act="redo-multi" data-qid="' + qid + '">重新作答</button>';
      } else if (!draft.length) {
        html += '<button class="btn-ghost" data-act="reveal" data-qid="' + qid + '">' + (revealed ? '隐藏答案' : '显示本题答案') + '</button>';
      }
    } else {
      html += '<div class="self-row"><span>自评：</span>' +
        '<button class="self-btn' + (st.self && st.self.grade === 'good' ? ' on ok' : '') + '" data-act="self" data-qid="' + qid + '" data-grade="good">✅ 会做</button>' +
        '<button class="self-btn' + (st.self && st.self.grade === 'fuzzy' ? ' on mid' : '') + '" data-act="self" data-qid="' + qid + '" data-grade="fuzzy">⚠️ 模糊</button>' +
        '<button class="self-btn' + (st.self && st.self.grade === 'bad' ? ' on bad' : '') + '" data-act="self" data-qid="' + qid + '" data-grade="bad">❌ 不会</button></div>';
    }
    html += '</div><div class="q-foot-right">' +
      '<button class="btn-ghost" data-act="toggle-analysis" data-qid="' + qid + '">' +
      (open ? '收起解析 ∧' : ((auto || multi) ? '查看解析 ∨' : '查看答案与解析 ∨')) + '</button>' +
      '</div></div>';
    if (st.wrong) html += wrongPanelHTML(qid, st.wrong);
    if (open) {
      html += '<div class="q-analysis md">';
      if (!auto && !multi && q.answer) {
        html += '<div class="ref-answer"><div class="ref-label">参考答案</div><div class="ref-body md">' + md(q.answer) + '</div></div>';
      }
      html += q.analysis ? md(q.analysis) : '<p style="color:var(--ink-faint)">（暂无解析）</p>';
      html += '</div>';
    }
    html += '</article>';
    return html;
  }
  function railHTML(ctx) {
    var a = 0, ok = 0, wrong = 0, graded = 0;
    var btns = ctx.ids.map(function (qid, i) {
      var s = qState(qid);
      if (s.answered) { a++; if (s.ok === true) { ok++; graded++; } else if (s.ok === false) graded++; }
      if (s.wrong) wrong++;
      return '<button class="sheet-btn ' + sheetClass(qid) + '" data-act="sheet-jump" data-qid="' + qid + '" title="第 ' + (i + 1) + ' 题">' +
        (i + 1) + (s.starred ? '<i class="sheet-star">★</i>' : '') + '</button>';
    }).join('');
    var anyReveal = ctx.ids.some(function (id) { return ui.reveal[id]; });
    var anyAuto = ctx.ids.some(function (id) { return isAuto(QUESTIONS[id].q); });
    var stats = '已作答 <b>' + a + '</b> / ' + ctx.ids.length + (graded ? ' · 正确率 <b>' + pct(ok, graded) + '%</b>' : '') +
      '<br>答对 <span class="ok">' + ok + '</span> · 错题 <span class="bad">' + wrong + '</span> · 未答 ' + (ctx.ids.length - a);
    return '<div class="rail-card"><div class="rail-title"><span>答题卡</span><small>已作答 ' + a + '/' + ctx.ids.length + '</small></div>' +
      '<div class="rail-stats">' + stats + '</div>' +
      '<div class="sheet-grid">' + btns + '</div>' +
      '<div class="legend"><span><i class="l-ok"></i>答对</span><span><i class="l-bad"></i>答错 / 错题</span><span><i class="l-none"></i>未作答</span></div></div>' +
      '<div class="rail-card"><div class="rail-title"><span>快捷操作</span></div><div class="rail-actions">' +
      '<button class="rail-btn" data-act="reveal-all">' + (anyReveal ? '隐藏全卷答案' : '显示全卷答案') + '<span>👁</span></button>' +
      '<button class="rail-btn" data-act="to-first">回到第 1 题<span>↑</span></button>' +
      '<button class="rail-btn primary" data-act="export-paper-md">导出本卷错题报告<span>⬇</span></button>' +
      '<button class="rail-btn" data-act="export-paper-json">导出本卷 JSON<span>⬇</span></button>' +
      '<a class="rail-btn" href="#/wrongbook">去错题本复盘<span>→</span></a>' +
      '</div><div class="rail-kbd"><kbd>↑</kbd> <kbd>↓</kbd> 切换题目' +
      (anyAuto ? ' · <kbd>A</kbd>–<kbd>D</kbd> / <kbd>1</kbd>–<kbd>4</kbd> 选择当前题选项' : '') +
      '</div></div>';
  }
  function updateRail() {
    if (!ui.ctx || ui.ctx.type !== 'paper') return;
    var rail = $('#paperRail');
    if (rail) rail.innerHTML = railHTML(ui.ctx);
    var sub = $('#paperSub');
    if (sub) sub.innerHTML = paperSubHTML(ui.ctx);
    applyActiveSheet();
  }
  function jumpTo(qid) {
    var el = document.getElementById('q-' + qid);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    ui.activeQid = qid;
    applyActiveSheet();
  }
  function applyActiveSheet() {
    $$('.sheet-btn').forEach(function (b) {
      b.classList.toggle('active', b.getAttribute('data-qid') === ui.activeQid);
    });
  }
  function toggleRevealAll() {
    if (!ui.ctx || ui.ctx.type !== 'paper') return;
    var any = ui.ctx.ids.some(function (id) { return ui.reveal[id]; });
    ui.ctx.ids.forEach(function (id) {
      if (any) delete ui.reveal[id]; else ui.reveal[id] = true;
    });
    renderRoute(true);
  }

  /* ================= 错题本 / 重点题本 ================= */
  function listIds(mode) {
    if (mode === 'wrong') return ALL_IDS.filter(function (id) { return !!store.wrong[id]; });
    return ALL_IDS.filter(function (id) { return !!store.starred[id]; });
  }
  function listItemHTML(qid) {
    var ent = QUESTIONS[qid], q = ent.q;
    var st = qState(qid);
    var auto = isAuto(q);
    var multi = isMultiAuto(q);
    var choiceLike = isChoiceLike(q);
    var open = !!ui.openAna[qid];
    var pick = st.ans && st.ans.pick;
    var html = '<article class="q-card wb-item" id="q-' + qid + '" data-card="' + qid + '">';
    html += '<div class="q-head"><div class="q-head-left">' +
      '<span class="tag tag-type">' + esc(ent.subject.name) + '</span>' +
      '<span class="q-topic">' + esc(ent.section.title) + '</span>' +
      '<span class="tag tag-type">' + esc(typeLabel(q)) + '</span>' + numTag(q) +
      '</div><div class="q-head-right">' +
      '<button class="chip-btn' + (st.starred ? ' on gold' : '') + '" data-act="star" data-qid="' + qid + '">' + (st.starred ? '★ 已标重点' : '☆ 标重点') + '</button>' +
      '<button class="chip-btn' + (st.wrong ? ' on red' : '') + '" data-act="wrong" data-qid="' + qid + '">' + (st.wrong ? '🚩 移出错题本' : '🚩 标记做错') + '</button>' +
      '</div></div>';
    if (q.topic) html += '<div class="md" style="font-size:12px;color:var(--ink-faint);margin:-5px 0 8px">' + mdInline(q.topic) + '</div>';
    var mat = materialOf(qid);
    if (mat) {
      html += '<details class="mat-details"><summary>📖 原文：' + esc(mat.title || '') + '（点击展开）</summary>' +
        materialHTML(mat) + '</details>';
    }
    html += '<div class="q-stem md">' + md(q.stem) + '</div>';
    if (q.stemTrans) html += '<div class="stem-tr">译：' + esc(q.stemTrans) + '</div>';
    if (choiceLike) {
      var letters = optionLetters(q);
      html += '<div class="opts static">';
      letters.forEach(function (L) {
        var cls = 'opt', mark = '';
        var keyStr = q.key || '';
        var tr = (q.optTrans && q.optTrans[L]) ? '<span class="opt-tr">' + esc(q.optTrans[L]) + '</span>' : '';
        if (keyStr.indexOf(L) >= 0) { cls += ' correct'; mark = '<span class="opt-mark">✓ 正确答案</span>'; }
        if (pick && pick.indexOf(L) >= 0 && keyStr.indexOf(L) < 0) { cls += ' wrong'; mark = '<span class="opt-mark">✗ 你的选择</span>'; }
        html += '<div class="' + cls + '"><span class="opt-l">' + L + '</span><span class="opt-t md">' + mdInline(q.options[L]) + mark + tr + '</span></div>';
      });
      html += '</div>';
    }
    var al = [];
    if ((auto || multi) && st.ans && st.ans.pick) al.push('我的答案：<b class="' + (st.ans.correct ? 'ok' : 'bad') + '">' + esc(st.ans.pick) + '</b>');
    if (q.answer) al.push('正确答案：<b>' + esc(q.answer) + '</b>');
    if (st.self && st.self.grade) al.push('自评：<b>' + GRADE_LABEL[st.self.grade] + '</b>');
    if (al.length) html += '<div class="answer-line">' + al.map(function (x) { return '<span>' + x + '</span>'; }).join('') + '</div>';
    html += '<div class="q-foot"><div class="q-foot-left">' +
      '<button class="btn-ghost" data-act="toggle-analysis" data-qid="' + qid + '">' + (open ? '收起解析 ∧' : '查看答案与解析 ∨') + '</button>' +
      '<a class="btn-ghost" href="#/paper/' + ent.subject.id + '/' + ent.section.id + '">去原题重做 →</a>' +
      '</div><div class="q-foot-right">';
    if (!auto && !multi) {
      html += '<div class="self-row"><span>自评：</span>' +
        '<button class="self-btn' + (st.self && st.self.grade === 'good' ? ' on ok' : '') + '" data-act="self" data-qid="' + qid + '" data-grade="good">✅ 会做</button>' +
        '<button class="self-btn' + (st.self && st.self.grade === 'fuzzy' ? ' on mid' : '') + '" data-act="self" data-qid="' + qid + '" data-grade="fuzzy">⚠️ 模糊</button>' +
        '<button class="self-btn' + (st.self && st.self.grade === 'bad' ? ' on bad' : '') + '" data-act="self" data-qid="' + qid + '" data-grade="bad">❌ 不会</button></div>';
    }
    html += '</div></div>';
    if (st.wrong) html += wrongPanelHTML(qid, st.wrong);
    if (open) {
      html += '<div class="q-analysis md">';
      if (!auto && !multi && q.answer) {
        html += '<div class="ref-answer"><div class="ref-label">参考答案</div><div class="ref-body md">' + md(q.answer) + '</div></div>';
      }
      html += q.analysis ? md(q.analysis) : '<p style="color:var(--ink-faint)">（暂无解析）</p>';
      html += '</div>';
    }
    html += '</article>';
    return html;
  }
  function renderListPage(mode) {
    var isWrong = mode === 'wrong';
    var allIds = listIds(mode);
    var filtered = allIds.slice();
    if (isWrong) {
      if (ui.wbFilter.subj !== 'all') {
        filtered = filtered.filter(function (id) { return QUESTIONS[id].subject.id === ui.wbFilter.subj; });
      }
      if (ui.wbFilter.reason !== 'all') {
        var want = ui.wbFilter.reason === '__none__' ? '' : ui.wbFilter.reason;
        filtered = filtered.filter(function (id) { return (store.wrong[id].reason || '') === want; });
      }
    }
    var ctx = { type: 'list', mode: mode, ids: filtered };
    ui.ctx = ctx;
    var title = isWrong ? '错题本' : '重点题本';
    var sub = isWrong
      ? '所有标记做错的题都集中在这里。按册、按错因筛选复盘；调好错因和备注后，一键导出错题报告给 AI 分析。'
      : '所有标了「重点」的题目。集中复盘重点题，或导出重点题报告。';
    var html = '<div class="page">' +
      crumbs([{ name: '首页', href: '#/home' }, { name: title }]) +
      '<h1>' + title + '</h1><p class="page-sub">' + sub + '</p>';

    if (!allIds.length) {
      html += '<div class="empty-state"><div class="big">' + (isWrong ? '🚩' : '⭐') + '</div>' +
        '<p>' + (isWrong ? '错题本还是空的' : '还没有标重点的题') + '</p>' +
        '<p><a class="link-teal" href="#/lib/408">去刷 408 错题</a> · <a class="link-teal" href="#/lib/math">去刷数学错题</a></p></div></div>';
      return html;
    }

    var toolbar = '<div class="wb-toolbar">';
    if (isWrong) {
      var subjOpts = '<option value="all">全部科目</option>';
      DATA.subjects.forEach(function (s) {
        var c = 0;
        allIds.forEach(function (id) { if (QUESTIONS[id].subject.id === s.id) c++; });
        if (c) subjOpts += '<option value="' + s.id + '"' + (ui.wbFilter.subj === s.id ? ' selected' : '') + '>' + esc(s.name) + '（' + c + '）</option>';
      });
      var reasonOpts = '<option value="all">全部错因</option>';
      var noneCount = 0;
      REASONS.forEach(function (r) {
        var c = 0;
        allIds.forEach(function (id) { if (store.wrong[id].reason === r) c++; });
        if (c) reasonOpts += '<option value="' + r + '"' + (ui.wbFilter.reason === r ? ' selected' : '') + '>' + r + '（' + c + '）</option>';
      });
      allIds.forEach(function (id) { if (!store.wrong[id].reason) noneCount++; });
      if (noneCount) reasonOpts += '<option value="__none__"' + (ui.wbFilter.reason === '__none__' ? ' selected' : '') + '>未选错因（' + noneCount + '）</option>';
      toolbar += '<select class="select" id="wbSubj">' + subjOpts + '</select>' +
        '<select class="select" id="wbReason">' + reasonOpts + '</select>';
    }
    toolbar += '<span class="wb-count">' + (filtered.length === allIds.length ? '共 ' + allIds.length + ' 题' : '筛选后 ' + filtered.length + ' / ' + allIds.length + ' 题') + '</span>' +
      '<span class="spacer"></span>' +
      '<button class="btn btn-sm" data-act="export-list-md">导出 Markdown</button>' +
      '<button class="btn btn-sm" data-act="export-list-json">导出 JSON</button>' +
      (isWrong ? '<a class="btn btn-sm btn-primary" href="#/redo">错题重做 →</a>' : '') +
      '</div>';
    html += toolbar;

    if (!filtered.length) {
      html += '<div class="empty-state"><div class="big">🔍</div><p>当前筛选条件下没有题目</p><p><button class="btn btn-sm" data-act="wb-clear-filter">清除筛选</button></p></div></div>';
      return html;
    }
    var shown = filtered.slice(0, ui.wbLimit);
    html += shown.map(function (qid) { return listItemHTML(qid); }).join('');
    if (filtered.length > shown.length) {
      html += '<button class="btn load-more" data-act="load-more">加载更多（还有 ' + (filtered.length - shown.length) + ' 题）</button>';
    }
    html += '</div>';
    return html;
  }

  /* ================= 错题重做 ================= */
  function initRedo() {
    var ids = ALL_IDS.filter(function (id) { return !!store.wrong[id]; });
    if (!ids.length) return { ids: [], idx: 0, correct: 0 };
    shuffle(ids);
    return { ids: ids, idx: 0, correct: 0 };
  }
  function renderRedo() {
    var wrongNow = ALL_IDS.filter(function (id) { return !!store.wrong[id]; });
    if (!wrongNow.length) {
      return '<div class="page">' + crumbs([{ name: '首页', href: '#/home' }, { name: '错题重做' }]) +
        '<div class="empty-state"><div class="big">🎉</div><p>错题本是空的，没有需要重做的题</p>' +
        '<p><a class="link-teal" href="#/wrongbook">去错题本</a> · <a class="link-teal" href="#/lib/408">去刷 408</a> · <a class="link-teal" href="#/lib/math">去刷数学</a></p></div></div>';
    }
    var rd = ui.redo;
    if (!rd || !rd.ids.length) rd = ui.redo = initRedo();
    if (rd.idx >= rd.ids.length) return redoDoneHTML(rd, wrongNow.length);
    var qid = rd.ids[rd.idx];
    if (!QUESTIONS[qid]) { rd.idx++; return renderRedo(); }
    var ctx = { type: 'redo', seq: {} };
    ctx.seq[qid] = rd.idx + 1;
    ui.ctx = ctx;
    var q = QUESTIONS[qid].q, st = qState(qid);
    var doneCorrect = ((isAuto(q) || isMultiAuto(q)) && st.ans && st.ans.correct === true) ||
      (!isAuto(q) && !isMultiAuto(q) && st.self && st.self.grade === 'good');
    var removeTip = (st.wrong && doneCorrect)
      ? '<div class="redo-remove-tip"><span>✓ 这题答对了，要移出错题本吗？</span><button class="btn btn-sm" data-act="redo-remove" data-qid="' + qid + '">移出错题本</button></div>'
      : '';
    return '<div class="page">' + crumbs([{ name: '首页', href: '#/home' }, { name: '错题重做' }]) +
      '<h1>错题重做</h1>' +
      '<p class="page-sub">从错题本随机抽题重做；答错的题留在错题本，答对后可一键移出。错题本当前共 ' + wrongNow.length + ' 题。</p>' +
      '<div class="redo-bar"><div class="redo-progress">' +
      '<div class="rp-top"><span>第 <b>' + (rd.idx + 1) + '</b> / ' + rd.ids.length + ' 题</span><span>本轮答对 <b>' + rd.correct + '</b> 题</span></div>' +
      '<div class="bar"><i style="width:' + pct(rd.idx, rd.ids.length) + '%"></i></div></div>' +
      '<div class="redo-actions"><button class="btn" data-act="redo-skip">跳过</button>' +
      '<button class="btn btn-primary" data-act="redo-next">下一题 →</button></div></div>' +
      qCardHTML(qid, ctx) + removeTip + '</div>';
  }
  function redoDoneHTML(rd, wrongCount) {
    return '<div class="page">' + crumbs([{ name: '首页', href: '#/home' }, { name: '错题重做' }]) +
      '<div class="redo-done"><div class="big">🎉</div><h1>本轮重做完成</h1>' +
      '<p class="redo-num">共 ' + rd.ids.length + ' 题，答对 <b>' + rd.correct + '</b> 题' +
      (rd.ids.length ? '（正确率 ' + pct(rd.correct, rd.ids.length) + '%）' : '') + ' · 错题本还剩 ' + wrongCount + ' 题</p>' +
      '<div class="row"><button class="btn" data-act="redo-restart">再来一轮</button>' +
      '<a class="btn btn-primary" href="#/wrongbook">回错题本</a></div></div></div>';
  }
  function redoNext() {
    var rd = ui.redo;
    if (!rd || rd.idx >= rd.ids.length) return;
    var qid = rd.ids[rd.idx], q = QUESTIONS[qid].q, st = qState(qid);
    var ok = ((isAuto(q) || isMultiAuto(q)) && st.ans && st.ans.correct === true) ||
      (!isAuto(q) && !isMultiAuto(q) && st.self && st.self.grade === 'good');
    if (ok) rd.correct++;
    rd.idx++;
    renderRoute();
  }
  function redoSkip() {
    var rd = ui.redo;
    if (!rd || rd.idx >= rd.ids.length) return;
    rd.idx++;
    renderRoute();
  }

  /* ================= 随机组卷 ================= */
  function renderCompose() {
    var items = DATA.subjects.map(function (s) {
      var n = 0;
      s.sections.forEach(function (sec) { n += sec.questions.length; });
      return '<label class="scope-item"><input type="checkbox" data-scope="' + s.id + '" checked>' +
        '<span>' + s.icon + ' ' + esc(s.name) + '</span><small>' + n + ' 题</small></label>';
    }).join('');
    return '<div class="page">' + crumbs([{ name: '首页', href: '#/home' }, { name: '随机组卷' }]) +
      '<h1>随机组卷</h1><p class="page-sub">勾选范围，随机抽题组一套卷子来刷。组卷结果沿用试卷页的答题卡、自动判分、错题标记与报告导出。</p>' +
      '<div class="compose-box"><div class="compose-h">① 选择范围</div><div class="scope-grid">' + items + '</div>' +
      '<div class="compose-h">② 题量与题型</div><div class="compose-opts">' +
      '<label>题量 <select class="select" id="composeCount"><option value="10">10 题</option><option value="20" selected>20 题</option><option value="30">30 题</option><option value="50">50 题</option><option value="all">全部</option></select></label>' +
      '<label>题型 <select class="select" id="composeType"><option value="all">全部题型</option><option value="choice">只抽选择题</option><option value="solution">只抽解答 / 综合题</option></select></label>' +
      '</div><button class="btn btn-primary" data-act="compose-start">开始组卷 →</button></div></div>';
  }
  function composeStart() {
    var scopes = $$('input[data-scope]:checked').map(function (el) { return el.getAttribute('data-scope'); });
    if (!scopes.length) { toast('请至少选择一个范围'); return; }
    var countVal = ($('#composeCount') || {}).value || '20';
    var typeVal = ($('#composeType') || {}).value || 'all';
    var ids = ALL_IDS.filter(function (id) {
      var ent = QUESTIONS[id], q = ent.q;
      if (scopes.indexOf(ent.subject.id) < 0) return false;
      if (typeVal === 'choice' && !isChoiceLike(q)) return false;
      if (typeVal === 'solution' && isChoiceLike(q)) return false;
      return true;
    });
    if (!ids.length) { toast('所选范围里没有符合条件的题目'); return; }
    shuffle(ids);
    var n = countVal === 'all' ? ids.length : Math.min(parseInt(countVal, 10) || 20, ids.length);
    ids = ids.slice(0, n);
    try {
      sessionStorage.setItem(COMPOSE_KEY, JSON.stringify({ ids: ids, title: '随机组卷 · ' + ids.length + ' 题', ts: Date.now() }));
    } catch (e) {}
    location.hash = '#/compose/run';
  }

  /* ================= 导出报告 ================= */
  function reportItemLines(qid, idx) {
    var ent = QUESTIONS[qid], q = ent.q, st = qState(qid);
    var sid = q.subjId;
    var isMath = (ent.subject.lib === 'math' || sid === 'm1');
    var L = [];
    L.push('### ' + idx + '. 【' + ent.subject.name + ' · ' + ent.section.title + '】' +
      (q.num != null ? ' ' + (isMath ? '题 ' : (sid === 'zt' || sid === 'cs408' || sid === 'zz' || sid === 'en1' ? '第 ' : '原题 ')) + q.num + (sid === 'zt' || sid === 'cs408' || sid === 'zz' || sid === 'en1' ? ' 题' : '') : ''));
    if (q.topic) L.push('- 知识点：' + q.topic);
    L.push('- 题型：' + typeLabel(q));
    var mat = materialOf(qid);
    if (mat) {
      L.push('- 所属材料：' + (mat.title || '') + (mat.type ? '（' + (ENG_TYPE[mat.type] || mat.type) + '）' : ''));
      if (mat.paragraphs && mat.paragraphs.length) {
        L.push('');
        L.push('**原文**');
        L.push('');
        mat.paragraphs.forEach(function (p) { L.push(String(p || '')); L.push(''); });
      }
    }
    L.push('');
    L.push('**题目**');
    L.push('');
    L.push(q.stem);
    if (isChoiceLike(q)) {
      L.push('');
      optionLetters(q).forEach(function (k) {
        if (q.options[k]) L.push('- （' + k + '）' + q.options[k]);
      });
    }
    if (st.ans && st.ans.pick) {
      L.push('- 我的答案：' + st.ans.pick + (st.ans.correct === true ? '（正确）' : st.ans.correct === false ? '（错误）' : ''));
    }
    if (st.self && st.self.grade) L.push('- 自评：' + GRADE_LABEL[st.self.grade]);
    if (q.answer) L.push('- 正确答案：' + q.answer);
    if (st.wrong && st.wrong.reason) L.push('- 错因：' + st.wrong.reason);
    if (st.wrong && st.wrong.note) L.push('- 备注：' + st.wrong.note);
    L.push('');
    if (q.analysis) { L.push('**解析**'); L.push(''); L.push(q.analysis); }
    return L.join('\n');
  }
  function buildReportMd(title, ids) {
    var head = ['# ' + title + ' 错题报告', '',
      '> 错题 ' + ids.length + ' 题 · 导出日期 ' + isoDate(new Date()), '',
      '请逐题分析我的错误：指出知识点漏洞与实际出错原因，归纳共性问题，并给出按优先级的复习计划与同类题训练方向。', ''];
    return head.join('\n') + ids.map(function (id, i) { return reportItemLines(id, i + 1); }).join('\n\n---\n\n') + '\n';
  }
  function buildReportJson(scope, title, ids) {
    return JSON.stringify({
      scope: scope, title: title, exportedAt: new Date().toISOString(), count: ids.length,
      items: ids.map(function (id) {
        var ent = QUESTIONS[id], q = ent.q, st = qState(id);
        var mat = materialOf(id);
        return {
          id: id, subject: ent.subject.name, section: ent.section.title, num: q.num,
          topic: q.topic || '', type: typeLabel(q), stem: q.stem,
          materialTitle: mat ? (mat.title || '') : '',
          options: q.options || {}, answer: q.answer || '',
          myAnswer: st.ans && st.ans.pick ? st.ans.pick : null,
          correct: st.ans && typeof st.ans.correct === 'boolean' ? st.ans.correct : null,
          selfGrade: st.self ? st.self.grade : null,
          wrongReason: st.wrong ? (st.wrong.reason || '') : '',
          note: st.wrong ? (st.wrong.note || '') : '',
          starred: !!st.starred, analysis: q.analysis || ''
        };
      })
    }, null, 2);
  }
  function sanitizeFilename(s) {
    return String(s).replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60);
  }
  function download(filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 800);
  }
  function exportPaper(fmt) {
    if (!ui.ctx || ui.ctx.type !== 'paper') return;
    var ids = ui.ctx.ids.filter(function (id) { return !!store.wrong[id]; });
    if (!ids.length) { toast('本卷还没有标记错题'); return; }
    var title = ui.ctx.exportTitle || ui.ctx.title;
    if (fmt === 'md') {
      download('错题报告-' + sanitizeFilename(title) + '-' + stamp() + '.md', buildReportMd(title, ids), 'text/markdown;charset=utf-8');
    } else {
      download('错题报告-' + sanitizeFilename(title) + '-' + stamp() + '.json', buildReportJson('paper', title, ids), 'application/json;charset=utf-8');
    }
    toast('已导出本卷错题报告（' + ids.length + ' 题）');
  }
  function exportList(fmt) {
    if (!ui.ctx || ui.ctx.type !== 'list') return;
    var ids = ui.ctx.ids;
    if (!ids.length) { toast('没有可导出的题目'); return; }
    var mode = ui.ctx.mode;
    var title = mode === 'wrong' ? '错题本' : '重点题本';
    if (mode === 'wrong') {
      if (ui.wbFilter.subj !== 'all' && SUBJECTS[ui.wbFilter.subj]) title += ' · ' + SUBJECTS[ui.wbFilter.subj].name;
      if (ui.wbFilter.reason !== 'all') title += ' · ' + (ui.wbFilter.reason === '__none__' ? '未选错因' : ui.wbFilter.reason);
    }
    if (fmt === 'md') {
      download(sanitizeFilename(title) + '-' + stamp() + '.md', buildReportMd(title, ids), 'text/markdown;charset=utf-8');
    } else {
      download(sanitizeFilename(title) + '-' + stamp() + '.json', buildReportJson(mode, title, ids), 'application/json;charset=utf-8');
    }
    toast('已导出「' + title + '」（' + ids.length + ' 题）');
  }

  /* ================= 使用说明 ================= */
  function renderGuide() {
    var n408 = libStats('408').total, nMath = libStats('math').total;
    var nExam = EXAM_LIBS.reduce(function (s, lib) { return s + libStats(lib).total; }, 0);
    var nAll = n408 + nMath + nExam;
    return '<div class="page guide">' +
      crumbs([{ name: '首页', href: '#/home' }, { name: '使用说明' }]) +
      '<h1>使用说明</h1>' +
      '<div class="guide-card">' +
      '<h2>这是什么</h2>' +
      '<p>把笔记库里整理的 <b>408 错题</b>（四科《客观题知识漏洞》+ 2017 真题错题）与 <b>数学错题</b>（高数 / 线代《题目.md》+ 高数大题）做成错题库，再加上 <b>数学一 / 英语一 / 408 / 政治</b> 四类历年真题，共 <b>' + nAll + '</b> 题（408 错题 ' + n408 + ' · 数学错题 ' + nMath + ' · 真题 ' + nExam + '）。布局与交互参照「轲说」离线版：左侧导航 + 题库 + 逐题作答 + 右侧答题卡 + 错题本 + 报告导出。</p>' +
      '<h2>怎么刷</h2>' +
      '<ul>' +
      '<li><b>错题按册 / 按章节</b>：首页或侧栏进入「408 错题」「数学错题」，选科目 → 选小节 → 开始练习；也可以点「开始全部练习」一口气刷。</li>' +
      '<li><b>历年真题按年份整卷</b>：侧栏「真题」下分 <b>数学一真题</b>（1987–2026，40 套）、<b>英语一真题</b>（1998–2026，29 套，含原文译文与选项翻译）、<b>408 真题</b>（2009–2026，18 套）、<b>政治真题</b>（2003–2026，24 套）。进入科目后选年份卡片开始。</li>' +
      '<li><b>选择题</b>：点选项即记录答案并自动判分（绿 = 正确，红 = 错误）；答错会自动进错题本并展开解析。</li>' +
      '<li><b>多选题（政治）</b>：勾选全部正确选项后点「提交答案」，全对才算正确；提交后可点「重新作答」。</li>' +
      '<li><b>解答 / 证明 / 综合 / 材料分析题</b>：先自己写，再点「查看答案与解析」，按 <b>✅ 会做 / ⚠️ 模糊 / ❌ 不会</b> 自评（模糊、不会会自动进错题本）。</li>' +
      '<li><b>多空 / 组合选择题</b>（答案形如「A、C」）：不自动判分，显示参考答案后按自评计入。</li>' +
      '</ul>' +
      '<h2>英语原文与译文</h2>' +
      '<p>英语一每套卷按「完形填空 → Text 1–4 → 新题型」组织，每篇阅读先展示原文卡片，题目跟在原文之后；原文卡片右上角可点「显示译文」对照参考译文，题干与选项下方附中文翻译；新题型（排序 / 七选五 / 标题匹配 / 匹配题）的备选段落与小标题也展示在原文卡片中。</p>' +
      '<h2>错题本 · 重点题本</h2>' +
      '<ul>' +
      '<li>右上角「🚩 标记做错」可随时手动加入 / 移出错题本；加入后可选择<b>错因</b>（概念不清、记忆混淆、审题失误、计算错误、方法不会、粗心大意、掌握不牢）并填写<b>备注</b>。</li>' +
      '<li>「☆ 标重点」把题收入重点题本，答题卡上会带 ★ 角标。</li>' +
      '<li>错题本支持按科目、按错因筛选；「错题重做」从错题本随机抽题再刷，答对后可一键移出。</li>' +
      '</ul>' +
      '<h2>导出报告给 AI</h2>' +
      '<p>试卷页、错题本、重点题本都支持导出 <b>Markdown</b> 与 <b>JSON</b>：包含题号、题干、选项、我的答案、正确答案、错因、备注与解析（英语题附原文段落），开头带一段分析提示词，直接丢给 AI 即可让它分析薄弱点。</p>' +
      '<h2>随机组卷</h2>' +
      '<p>按册勾选范围、选择题量与题型，随机抽题组成一套临时试卷，同样支持答题卡、判分与错题导出（组卷结果保存在当前标签页会话中）。</p>' +
      '<h2>快捷键</h2>' +
      '<ul><li><kbd>↑</kbd> / <kbd>↓</kbd>：上一题 / 下一题（试卷页）</li><li><kbd>A</kbd>–<kbd>G</kbd> 或 <kbd>1</kbd>–<kbd>7</kbd>：给当前题选择选项（多选为勾选 / 取消）</li><li><kbd>Esc</kbd>：关闭图片放大预览</li></ul>' +
      '<h2>数据保存</h2>' +
      '<p>作答、错题、重点、错因与备注全部保存在<b>本机浏览器的 localStorage</b>（键名 <code>kaoyan_quiz_v1</code>），不上传、不同设备同步；清除浏览器站点数据会丢失进度。如需备份，可导出错题报告。</p>' +
      '<h2>数据来源与更新</h2>' +
      '<p>数据由 <code>quiz/build_quiz_data.py</code> + <code>quiz/build_exam_data.py</code> 从本地源抽取（只读源文件）：</p>' +
      '<ul><li><b>408 错题</b>：<code>408/操作系统/客观题知识漏洞.md</code>、<code>408/数据结构/客观题知识漏洞.md</code>、<code>408/计算机组成原理/客观题知识漏洞.md</code>、<code>408/计算机网络/客观题知识漏洞.md</code>、<code>408/真题错题.md</code></li>' +
      '<li><b>数学错题</b>：<code>数学/高数/题目.md</code>、<code>数学/线性代数/题目.md</code>、<code>数学/高数/大题.md</code></li>' +
      '<li><b>数学一 / 英语一真题</b>：<code>keshuo-offline.html</code> 内嵌的 <code>__KESHUO_MATH__</code>（1987–2026 数学一）与 <code>__KESHUO_CORPUS__</code>（1998–2026 英语一）；数学一缺图题从 <code>试卷/Kaoyan-Math1-Papers</code> 补图</li>' +
      '<li><b>408 真题</b>：<code>试卷/anki/CS408-Past-Exams-Full-Guide-20261109.apkg</code>（2009–2026，图在 <code>quiz/assets/cs408/</code>）</li>' +
      '<li><b>政治真题</b>：<code>试卷/anki/Politics-Past-Exams-2003-2026-20261203.apkg</code>（2003–2026，图在 <code>quiz/assets/politics/</code>）</li></ul>' +
      '<p>笔记或数据源更新后在 site 目录运行 <code>python quiz/build_quiz_data.py --check</code> 重新生成 <code>quiz/data.json</code>，再随站点推送即可。</p>' +
      '</div></div>';
  }

  /* ================= 事件 ================= */
  document.addEventListener('click', function (ev) {
    var img = ev.target.closest ? ev.target.closest('.md img') : null;
    if (img) {
      var lb = $('#lightbox');
      lb.querySelector('img').src = img.src;
      lb.classList.add('open');
      return;
    }
    var lbx = $('#lightbox');
    if (lbx && ev.target === lbx) { lbx.classList.remove('open'); return; }
    var el = ev.target.closest ? ev.target.closest('[data-act]') : null;
    if (!el) return;
    var act = el.getAttribute('data-act');
    var qid = el.getAttribute('data-qid');
    switch (act) {
      case 'option': pickOption(qid, el.getAttribute('data-opt')); break;
      case 'multi-toggle': toggleMulti(qid, el.getAttribute('data-opt')); break;
      case 'submit-multi': submitMulti(qid); break;
      case 'redo-multi': redoMulti(qid); break;
      case 'toggle-trans':
        var matCard = el.closest ? el.closest('.material-card') : null;
        if (matCard) {
          matCard.classList.toggle('show-trans');
          el.textContent = matCard.classList.contains('show-trans') ? '隐藏译文' : '显示译文';
        }
        break;
      case 'star': toggleStar(qid); break;
      case 'wrong': toggleWrong(qid); break;
      case 'reason': setReason(qid, el.getAttribute('data-reason')); break;
      case 'self': selfGrade(qid, el.getAttribute('data-grade')); break;
      case 'toggle-analysis': ui.openAna[qid] = !ui.openAna[qid]; replaceCard(qid); break;
      case 'reveal':
        ui.reveal[qid] = !ui.reveal[qid];
        replaceCard(qid);
        if (ui.ctx && ui.ctx.type === 'paper') updateRail();
        break;
      case 'sheet-jump': jumpTo(qid); break;
      case 'to-first': if (ui.ctx && ui.ctx.ids && ui.ctx.ids.length) jumpTo(ui.ctx.ids[0]); break;
      case 'reveal-all': toggleRevealAll(); break;
      case 'export-paper-md': exportPaper('md'); break;
      case 'export-paper-json': exportPaper('json'); break;
      case 'export-list-md': exportList('md'); break;
      case 'export-list-json': exportList('json'); break;
      case 'load-more': ui.wbLimit += 30; renderRoute(true); break;
      case 'redo-next': redoNext(); break;
      case 'redo-skip': redoSkip(); break;
      case 'redo-restart': ui.redo = initRedo(); renderRoute(); break;
      case 'redo-remove':
        if (qid && store.wrong[qid]) { delete store.wrong[qid]; saveStore(); refreshSidebar(); toast('已移出错题本'); }
        renderRoute(true);
        break;
      case 'compose-start': composeStart(); break;
      case 'wb-clear-filter':
        ui.wbFilter = { subj: 'all', reason: 'all' };
        renderRoute(true);
        break;
    }
  });
  document.addEventListener('change', function (ev) {
    var t = ev.target;
    if (!t || !t.id) return;
    if (t.id === 'wbSubj') { ui.wbFilter.subj = t.value; ui.wbLimit = 30; renderRoute(true); }
    else if (t.id === 'wbReason') { ui.wbFilter.reason = t.value; ui.wbLimit = 30; renderRoute(true); }
  });
  document.addEventListener('input', function (ev) {
    var t = ev.target;
    if (t && t.getAttribute && t.getAttribute('data-act') === 'note') {
      var qid = t.getAttribute('data-qid');
      var wr = store.wrong[qid];
      if (!wr) wr = store.wrong[qid] = { auto: false, reason: '', note: '', ts: Date.now() };
      wr.note = t.value; wr.ts = Date.now();
      saveStore();
    }
  });
  document.addEventListener('keydown', function (ev) {
    var tag = (ev.target && ev.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (ev.key === 'Escape') { var lb = $('#lightbox'); if (lb) lb.classList.remove('open'); return; }
    if (!ui.ctx || ui.ctx.type !== 'paper') return;
    var ids = ui.ctx.ids;
    if (!ids || !ids.length) return;
    var idx = ids.indexOf(ui.activeQid);
    if (idx < 0) idx = 0;
    if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
      ev.preventDefault();
      idx = Math.max(0, Math.min(ids.length - 1, idx + (ev.key === 'ArrowDown' ? 1 : -1)));
      ui.activeQid = ids[idx];
      jumpTo(ui.activeQid);
      return;
    }
    var k = ev.key.length === 1 ? ev.key.toUpperCase() : '';
    var byNum = { '1': 'A', '2': 'B', '3': 'C', '4': 'D', '5': 'E', '6': 'F', '7': 'G' };
    var letter = byNum[ev.key] || (['A', 'B', 'C', 'D', 'E', 'F', 'G'].indexOf(k) >= 0 ? k : null);
    if (letter) {
      var q = QUESTIONS[ui.activeQid] && QUESTIONS[ui.activeQid].q;
      if (q && isAuto(q) && q.options && q.options[letter]) { ev.preventDefault(); pickOption(ui.activeQid, letter); }
      else if (q && isMultiAuto(q) && q.options && q.options[letter] && !store.answers[ui.activeQid]) {
        ev.preventDefault(); toggleMulti(ui.activeQid, letter);
      }
    }
  });
  var scrollTick = false;
  window.addEventListener('scroll', function () {
    if (scrollTick) return;
    scrollTick = true;
    requestAnimationFrame(function () {
      scrollTick = false;
      if (!ui.ctx || ui.ctx.type !== 'paper') return;
      var cards = $$('#paperMain [data-card]');
      if (!cards.length) return;
      var cur = cards[0];
      for (var i = 0; i < cards.length; i++) {
        if (cards[i].getBoundingClientRect().top <= 140) cur = cards[i];
      }
      var qid = cur.getAttribute('data-card');
      if (qid !== ui.activeQid) { ui.activeQid = qid; applyActiveSheet(); }
    });
  });

  /* ================= 启动 ================= */
  function boot() {
    fetch('data.json', { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    }).then(function (data) {
      DATA = data;
      data.subjects.forEach(function (s) {
        SUBJECTS[s.id] = s;
        s.sections.forEach(function (sec, si) {
          SECTIONS[sec.id] = sec;
          sec.subject = s; sec.si = si;
          sec.questions.forEach(function (q, qi) {
            q.subjId = s.id; q.secId = sec.id;
            QUESTIONS[q.id] = { q: q, subject: s, section: sec, si: si, qi: qi };
            ALL_IDS.push(q.id);
          });
        });
      });
      initShell();
      window.addEventListener('hashchange', function () { renderRoute(); });
      renderRoute();
    }).catch(function (e) {
      var app = $('#app');
      if (app) {
        app.innerHTML = '<div class="boot-loading"><p>😢 题库加载失败：' + esc(String(e)) + '</p>' +
          '<p style="margin-top:8px">请通过 HTTP 访问（本地 <code>python -m http.server</code> 或 GitHub Pages），并确认 <code>quiz/data.json</code> 已生成。</p></div>';
      }
    });
  }

  boot();
})();
