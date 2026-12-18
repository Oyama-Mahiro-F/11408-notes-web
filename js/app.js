/* site2 — 前端主逻辑：路由 + 目录树 + md 渲染管线 + TOC + 首页 */
(function () {
  'use strict';

  var $ = function (s, el) { return (el || document).querySelector(s); };
  var content = $('#content'), treeEl = $('#tree'), tocEl = $('#toc'),
      tocList = $('#toc-list'), tabsEl = $('#tabs'), sidebar = $('#sidebar'),
      mask = $('#sidebar-mask');

  var manifest = null;
  var expanded = {};          // 目录树展开状态: key(path prefix) -> true
  var currentPath = null;
  var spyHeadings = [];
  var scrollMem = {};         // 路由 key -> 离开时的滚动位置
  var prevRouteKey = null;
  var pendingRestore = 0;     // 待恢复的滚动位置（内容渲染完成后生效）

  function restoreScroll() {
    window.scrollTo(0, pendingRestore || 0);
    pendingRestore = 0;
  }

  /* ================= 工具 ================= */
  function enc(path) { return path.split('/').map(encodeURIComponent).join('/'); }
  function esc(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }

  /* ================= markdown 渲染管线 =================
     核心：先摘走代码块与公式（占位符），再交给 marked，最后还原并渲染 KaTeX。
     这样矩阵里的 \\ 、_ 、& 和表格里的 | 都不会被 markdown 解析器破坏。 */
  var mathStore = [];

  /* markdown 目标地址规范化：本地路径逐段 encodeURIComponent（空格 → %20）。
     源文件名普遍带空格甚至括号（"第5章 树.assets/…"），marked(v12)/CommonMark 不接受
     裸空格，会把整段链接当纯文本吐出来；已编码的路径先解码再编码，避免 %2520。 */
  function encodeDest(raw) {
    var dest = (raw || '').trim();
    var title = '';
    var tm = dest.match(/\s+(["'])([^"']*)\1$/);        // 兼容 `路径 "标题"` 写法
    if (tm) { title = dest.slice(tm.index); dest = dest.slice(0, tm.index); }
    dest = dest.replace(/^<|>$/g, '');
    if (/^(?:[a-z][a-z0-9+.\-]*:|\/|#)/i.test(dest)) return dest + title;   // 外链/绝对路径/锚点
    var plain = dest;
    try { plain = decodeURIComponent(dest); } catch (e) {}
    return plain.split('/').map(encodeURIComponent).join('/') + title;
  }

  function stashMath(text) {
    mathStore = [];
    // 1. 围栏代码块（吞掉行首缩进，避免占位符被当成缩进代码块）
    var codes = [];
    text = text.replace(/(^|\n)[ \t]*(```[\s\S]*?```)/g, function (m, nl, fence) {
      codes.push(fence); return nl + 'ZZCODE' + (codes.length - 1) + 'ZZ';
    });
    // 2. 行内代码
    text = text.replace(/`[^`\n]+`/g, function (m) {
      codes.push(m); return 'ZZCODE' + (codes.length - 1) + 'ZZ';
    });
    // 3. 块级公式 $$...$$
    text = text.replace(/\$\$([\s\S]+?)\$\$/g, function (m, tex) {
      mathStore.push({ tex: tex.trim(), display: true });
      return '\nZZMATH' + (mathStore.length - 1) + 'ZZ\n';
    });
    // 4. 行内公式 $...$
    text = text.replace(/\$(?!\s)([^$\n]+?)(?<!\s)\$/g, function (m, tex) {
      mathStore.push({ tex: tex, display: false });
      return 'ZZMATH' + (mathStore.length - 1) + 'ZZ';
    });
    // 5. \(...\) 与 \[...\]
    text = text.replace(/\\\([\s\S]+?\\\)/g, function (m, tex) {
      mathStore.push({ tex: tex, display: false }); return 'ZZMATH' + (mathStore.length - 1) + 'ZZ';
    });
    text = text.replace(/\\\[([\s\S]+?)\\\]/g, function (m, tex) {
      mathStore.push({ tex: tex.trim(), display: true }); return '\nZZMATH' + (mathStore.length - 1) + 'ZZ\n';
    });
    // 6. 图片与链接的地址预编码（放在公式摘除之后，避免误伤公式里的 []()）。
    //    括号目标用一层嵌套括号匹配，兼容 "ascii-art-image (2).png" 这类文件名。
    text = text.replace(/(!?)\[([^\]\n]*)\]\(([^\n()]*(?:\([^\n()]*\)[^\n()]*)*)\)/g,
      function (m, bang, label, dest) {
        return bang + '[' + label + '](' + encodeDest(dest) + ')';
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

  function renderMath(rootEl) {
    var nodes = rootEl.querySelectorAll('.math-tex');
    Array.prototype.forEach.call(nodes, function (el) {
      var s = mathStore[+el.getAttribute('data-i')];
      if (!s) return;
      var holder = document.createElement(s.display ? 'div' : 'span');
      holder.className = s.display ? 'math-block' : 'math-inline';
      el.parentNode.replaceChild(holder, el);
      try {
        katex.render(s.tex, holder, {
          displayMode: s.display, throwOnError: false, strict: 'ignore',
          errorColor: '#c62828', macros: { '\\bm': '\\boldsymbol{#1}' }
        });
      } catch (e) {
        holder.textContent = s.tex; holder.className += ' math-error';
      }
    });
  }

  /* ---- Obsidian 兼容修复：** 紧贴中文标点时，CommonMark 的 flanking 规则不成立，
     marked 会把 ** 原样输出（页面上看到字面的 **）。作者在 Obsidian 里看到的是粗体，
     这里在渲染后把 marked 漏掉的 **粗体** / ***粗斜体*** 补成标签；只处理“没被解析掉的
     残留”，代码块、行内代码、KaTeX 公式一律不碰。 ---- */
  var MD_BLOCK_SEL = 'p, li, td, th, h1, h2, h3, h4, h5, h6, dt, dd, caption, figcaption, summary, details';
  var MD_SKIP_SEL = 'pre, code, script, style, svg, .katex, .hljs, .math-block, .math-inline, .mm-svg';

  /* 收集块内直属的行内文本节点（跳过代码/公式，嵌套块交给它自己处理） */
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

  /* 在拼接后的文本里找第一对残留标记；返回 开标记位置 / 闭标记位置 / 标记长度 */
  function findLooseStrong(text) {
    var m3 = /\*\*\*([^*]{1,200}?)\*\*\*/.exec(text);
    if (m3) return { open: m3.index, close: m3.index + 3 + m3[1].length, len: 3 };
    var m2 = /\*\*([^*]{1,300}?)\*\*/.exec(text);
    if (m2) return { open: m2.index, close: m2.index + 2 + m2[1].length, len: 2 };
    return null;
  }

  /* 删掉加粗范围两侧残留的标记字符（* 或 **） */
  function trimEmphasisMarkers(strong, len) {
    var marker = new Array(len + 1).join('*');
    var prev = lastTextNode(strong.previousSibling);
    if (prev && prev.nodeValue.slice(-len) === marker) {
      prev.deleteData(prev.nodeValue.length - len, len);
    }
    var next = firstTextNode(strong.nextSibling);
    if (next && next.nodeValue.slice(0, len) === marker) {
      next.deleteData(0, len);
    }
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
        if (!frag.textContent.trim()) return;      // 空内容：不是粗体，别乱改
        var strong = document.createElement('strong');
        strong.appendChild(frag);
        range.insertNode(strong);
        trimEmphasisMarkers(strong, pair.len);
        if (pair.len === 3) {                      // ***x*** = 粗体 + 斜体
          var em = document.createElement('em');
          while (strong.firstChild) em.appendChild(strong.firstChild);
          strong.appendChild(em);
        }
      }
    });
  }

  function renderMarkdown(raw, bodyEl) {
    var st = stashMath(raw);
    var html = marked.parse(st.text);
    html = restoreCode(html, st.codes);
    html = html.replace(/ZZMATH(\d+)ZZ/g, function (m, i) {
      return '<span class="math-tex" data-i="' + i + '"></span>';
    });
    bodyEl.innerHTML = html;
    // 还原公式
    renderMath(bodyEl);
    // 修复 CJK 标点紧贴 ** 导致 marked（严格 CommonMark）没解析掉的粗体
    repairEmphasis(bodyEl);
    // 图片路径 rebase（相对 md 文件所在目录）
    var base = enc(currentPath.replace(/[^/]*$/, ''));
    Array.prototype.forEach.call(bodyEl.querySelectorAll('img'), function (img) {
      var src = img.getAttribute('src') || '';
      if (!/^(https?:|data:|\/)/.test(src)) img.src = new URL(src, location.origin + location.pathname.replace(/index\.html$/, '') + base).href;
    });
    // 附件链接 rebase：演示 HTML 等相对资源同样要以 md 所在目录为基准，
    // 否则会按站点根目录解析而 404。`.md` 链接交给下面的站内路由处理，保持相对不动。
    Array.prototype.forEach.call(bodyEl.querySelectorAll('a[href]'), function (a) {
      var href = a.getAttribute('href') || '';
      if (/^(https?:|mailto:|#|\/)/i.test(href) || /\.md($|[?#])/i.test(href)) return;
      a.href = new URL(href, location.origin + location.pathname.replace(/index\.html$/, '') + base).href;
      if (/\.html?($|[?#])/i.test(href)) { a.target = '_blank'; a.rel = 'noopener'; }
    });
    // 标题 id + TOC
    buildToc(bodyEl);
    // 代码高亮
    if (window.hljs) {
      Array.prototype.forEach.call(bodyEl.querySelectorAll('pre code'), function (el) {
        try { hljs.highlightElement(el); } catch (e) {}
      });
    }
  }

  /* ================= 思维导图（markmap） ================= */
  function renderMindmap(title, text, body) {
    if (!(window.markmap && window.markmap.Transformer && window.markmap.Markmap)) {
      return renderMarkdown(text, body);      // 库缺失时降级为普通 md 渲染
    }
    body.innerHTML =
      '<h2 style="text-align:center;margin-top:.2em">' + esc(title) + '</h2>' +
      '<div class="mindmap-tools"><button id="mm-fit" type="button">适应画布</button>' +
      '<span class="hint">滚轮缩放 · 拖拽平移 · 点击节点展开/收起</span></div>' +
      '<div class="mindmap-wrap"><svg id="mm-svg"></svg></div>';
    try {
      var transformer = new window.markmap.Transformer();
      var result = transformer.transform(text);
      var mm = window.markmap.Markmap.create(document.getElementById('mm-svg'), {
        maxWidth: 300, duration: 250, spacingHorizontal: 90,
        // markmap 把 H1 记为 depth 1：2 会让章节点一进来就是折叠的（只看到标题）。
        // 3 = 展开到「章/节」层（H1 + 各章），知识块与 📖/🧭 链接点一下章节点即展开。
        spacingVertical: 8, initialExpandLevel: 3
      }, result.root);
      document.getElementById('mm-fit').onclick = function () { mm.fit(); };
    } catch (e) {
      body.innerHTML = '<div class="empty-state">思维导图渲染失败：' + esc(String(e)) + '</div>';
    }
  }

  /* ================= 图片灯箱 + 站内链接拦截 ================= */
  function initLightbox() {
    var box = document.createElement('div');
    box.id = 'lightbox';
    box.innerHTML = '<img alt="">';
    document.body.appendChild(box);
    content.addEventListener('click', function (ev) {
      var img = ev.target;
      if (img.tagName !== 'IMG' || !img.closest('.md-body')) return;
      box.querySelector('img').src = img.src;
      box.classList.add('open');
    });
    box.addEventListener('click', function () { box.classList.remove('open'); });
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') box.classList.remove('open');
    });
    // 站内 .md 链接 → hash 路由（思维导图大纲里的 📖 链接等）
    content.addEventListener('click', function (ev) {
      var a = ev.target.closest ? ev.target.closest('a') : null;
      if (!a || !a.closest('.md-body')) return;
      var href = a.getAttribute('href') || '';
      if (/^(https?:|mailto:)/i.test(href) || href.charAt(0) === '#') return;
      var clean = href.split('#')[0].split('?')[0];
      if (!/\.md$/i.test(clean)) return;
      ev.preventDefault();
      var rel;
      try { rel = decodeURIComponent(clean); } catch (e) { rel = clean; }
      rel = rel.replace(/^\.\//, '');
      if (rel.charAt(0) !== '/') rel = currentPath.replace(/[^/]*$/, '') + rel;
      location.hash = '#/p/' + encodeURIComponent(rel.replace(/^\/+/, ''));
    });
  }

  /* ================= TOC（层级树：默认只到节标题，点击/滚动展开） ================= */
  var tocNodes = {};      // id -> node
  var tocUser = {};       // 用户手动展开的节点
  var tocAuto = {};       // 滚动时自动展开的祖先链（随 active 切换重建）

  function tocIsOpen(id) { return !!(tocUser[id] || tocAuto[id]); }

  /* 取标题纯文本：KaTeX 会同时输出 MathML 与 HTML 两份，直接 textContent 会把公式读两遍、
     还会把 annotation 里的 TeX 源码（"\cdot"、"1^\infty"）一起读出来。做法：只留 MathML 一份，
     去掉 annotation；再把 MathML 的二维结构改写成线性写法：分数 → "分子/分母"、上下标 → "x^2"、"a_n" */
  function headingText(h) {
    var clone = h.cloneNode(true);
    Array.prototype.forEach.call(clone.querySelectorAll('.katex-html'), function (n) {
      n.parentNode.removeChild(n);
    });
    Array.prototype.forEach.call(clone.querySelectorAll('annotation'), function (n) {
      n.parentNode.removeChild(n);
    });
    Array.prototype.forEach.call(clone.querySelectorAll('mfrac'), function (f) {
      var num = f.children[0], den = f.children[1];
      if (!num || !den) return;
      f.textContent = num.textContent + '/' + den.textContent;
    });
    Array.prototype.forEach.call(clone.querySelectorAll('msqrt'), function (r) {
      r.textContent = '√(' + r.textContent + ')';
    });
    Array.prototype.forEach.call(clone.querySelectorAll('msub'), function (n) {
      if (n.children.length >= 2) n.textContent = n.children[0].textContent + '_' + n.children[1].textContent;
    });
    Array.prototype.forEach.call(clone.querySelectorAll('msup'), function (n) {
      if (n.children.length >= 2) n.textContent = n.children[0].textContent + '^' + n.children[1].textContent;
    });
    Array.prototype.forEach.call(clone.querySelectorAll('msubsup'), function (n) {
      if (n.children.length >= 3) {
        n.textContent = n.children[0].textContent + '_' + n.children[1].textContent + '^' + n.children[2].textContent;
      }
    });
    return (clone.textContent || '').replace(/\s+/g, ' ').trim();
  }

  function buildToc(bodyEl) {
    spyHeadings = [];
    tocNodes = {}; tocUser = {}; tocAuto = {};
    var heads = bodyEl.querySelectorAll('h2,h3,h4,h5,h6');
    var root = { id: '__root__', lv: 1, children: [], parent: null };
    var stack = [root];
    Array.prototype.forEach.call(heads, function (h, i) {
      h.id = 'sec-' + i;
      var n = { id: h.id, lv: +h.tagName[1],
        text: (headingText(h) || '（无标题）').slice(0, 60),
        el: h, children: [], parent: null };
      tocNodes[n.id] = n;
      while (stack.length > 1 && stack[stack.length - 1].lv >= n.lv) stack.pop();
      n.parent = stack[stack.length - 1].id;
      stack[stack.length - 1].children.push(n);
      stack.push(n);
      spyHeadings.push(n);
    });
    // 默认展开到节标题（h3）：打开章标题（h2）这一层
    root.children.forEach(function (n) { tocAuto[n.id] = 1; });
    tocList.innerHTML = '';
    tocList.appendChild(renderTocChildren(root, true));
    applyTocState();
    $('#toc').style.display = spyHeadings.length ? '' : 'none';
    // 窄屏的顶栏「📑 目录」按钮只在有页内目录时出现
    document.body.classList.toggle('has-toc', spyHeadings.length > 0);
  }

  function renderTocChildren(node, isRoot) {
    var container = document.createElement('div');
    if (!isRoot) { container.className = 'toc-children'; container.setAttribute('data-parent', node.id); }
    node.children.forEach(function (n) {
      var wrap = document.createElement('div');
      wrap.className = 'toc-node';
      wrap.setAttribute('data-id', n.id);
      wrap.setAttribute('data-lv', n.lv);
      var row = document.createElement('div');
      row.className = 'toc-row';
      row.setAttribute('data-target', n.id);
      row.title = n.text;
      row.innerHTML = '<span class="toc-caret' + (n.children.length ? '' : ' leaf') + '">▸</span>' +
        '<span class="toc-text">' + esc(n.text) + '</span>';
      wrap.appendChild(row);
      if (n.children.length) wrap.appendChild(renderTocChildren(n, false));
      container.appendChild(wrap);
    });
    return container;
  }

  function applyTocState() {
    Array.prototype.forEach.call(tocList.querySelectorAll('.toc-node'), function (w) {
      w.classList.toggle('open', tocIsOpen(w.getAttribute('data-id')));
    });
  }

  tocList.addEventListener('click', function (ev) {
    var row = ev.target.closest('.toc-row');
    if (!row) return;
    var id = row.getAttribute('data-target');
    var n = tocNodes[id];
    if (!n) return;
    var caret = ev.target.closest('.toc-caret');
    if (caret && !caret.classList.contains('leaf')) {
      // 点箭头：仅切换展开/收起，不滚动
      if (tocIsOpen(id)) delete tocUser[id]; else tocUser[id] = 1;
      applyTocState();
      return;
    }
    // 点条目：跳转；有子标题则顺手展开
    if (n.children.length) tocUser[id] = 1;
    var t = document.getElementById(id);
    if (t) window.scrollTo({ top: t.getBoundingClientRect().top + window.pageYOffset - 66, behavior: 'smooth' });
    applyTocState();
    if (tocDrawerMode()) closeTocDrawer();      // 抽屉模式下选完即收起，不挡正文
  });

  var spyTick = false;
  window.addEventListener('scroll', function () {
    if (spyTick) return;
    spyTick = true;
    requestAnimationFrame(function () {
      spyTick = false;
      var act = null;
      for (var i = 0; i < spyHeadings.length; i++) {
        if (spyHeadings[i].el.getBoundingClientRect().top < 80) act = spyHeadings[i].id;
      }
      Array.prototype.forEach.call(tocList.querySelectorAll('.toc-row'), function (a) {
        a.classList.toggle('active', a.getAttribute('data-target') === act);
      });
      // 滚动联动：自动展开到当前显示部分（祖先链）
      if (act) {
        tocAuto = {};
        var p = tocNodes[act] && tocNodes[act].parent;
        while (p && p !== '__root__') { tocAuto[p] = 1; p = tocNodes[p] && tocNodes[p].parent; }
        applyTocState();
        var actEl = tocList.querySelector('.toc-row.active');
        if (actEl && !tocEl.classList.contains('collapsed')) {
          var top = actEl.offsetTop - tocEl.clientHeight / 2;
          tocEl.scrollTop = Math.max(0, Math.min(top, tocList.scrollHeight - tocEl.clientHeight));
        }
      }
    });
  });

  /* ================= 目录树 ================= */
  function fileIcon(name) {
    if (/作业/.test(name)) return '✏️ ';
    if (/公式/.test(name)) return '📐 ';
    if (/思维导图/.test(name)) return '🧠 ';
    if (/复习自查/.test(name)) return '✅ ';
    if (/教案|教材/.test(name)) return '📘 ';
    return '📄 ';
  }
  function folderIcon(name) { return /笔记/.test(name) ? '📚 ' : '📁 '; }

  function nodeRow(node, key, isFile) {
    var row = document.createElement('div');
    row.className = 'node-row';
    row.setAttribute('data-key', key);
    if (isFile) {
      row.setAttribute('data-path', node.path);
      row.innerHTML = '<span class="node-caret" style="visibility:hidden"></span><span>' + fileIcon(node.name) + esc(node.name) + '</span>';
      row.onclick = function () { location.hash = '#/p/' + encodeURIComponent(node.path); closeSidebarMobile(); };
    } else {
      row.innerHTML = '<span class="node-caret' + (expanded[key] ? ' open' : '') + '">▶</span><span>' + folderIcon(node.name) + esc(node.name) + '</span>';
      row.onclick = function () {
        expanded[key] = !expanded[key];
        var ch = row.nextElementSibling;
        if (ch) { ch.classList.toggle('open', expanded[key]); row.querySelector('.node-caret').classList.toggle('open', expanded[key]); }
      };
    }
    return row;
  }

  function buildNodes(nodes, parentKey, container) {
    nodes.forEach(function (n) {
      var key = parentKey ? parentKey + '/' + n.name : n.name;
      if (n.path) {
        container.appendChild(nodeRow(n, key, true));
      } else {
        container.appendChild(nodeRow(n, key, false));
        var ch = document.createElement('div');
        ch.className = 'node-children' + (expanded[key] ? ' open' : '');
        buildNodes(n.children || [], key, ch);
        container.appendChild(ch);
      }
    });
  }

  function renderTree() {
    treeEl.innerHTML = '';
    var quizLink = document.createElement('a');
    quizLink.className = 'tree-quiz';
    quizLink.href = 'quiz/index.html';
    quizLink.title = '408 / 数学错题与数学一 / 英语一 / 408 / 政治真题';
    quizLink.innerHTML = '<span class="tree-quiz-ico">🎯</span><span class="tree-quiz-txt">刷题 · 错题与真题</span><span class="tree-quiz-go">→</span>';
    treeEl.appendChild(quizLink);
    manifest.subjects.forEach(function (s) {
      var wrap = document.createElement('div');
      wrap.className = 'tree-subject';
      buildNodes([s], '', wrap);
      treeEl.appendChild(wrap);
    });
  }

  function expandTo(path) {
    var parts = path.split('/');
    for (var i = 1; i < parts.length; i++) expanded[parts.slice(0, i).join('/')] = true;
  }

  function markActive(path) {
    Array.prototype.forEach.call(treeEl.querySelectorAll('.node-row'), function (row) {
      var p = row.getAttribute('data-path');
      var active = !!path && !!p && p === path;
      row.classList.toggle('active', active);
      if (active) {
        var el = row.parentNode;
        while (el && el !== treeEl) {
          if (el.classList && el.classList.contains('node-children')) {
            el.classList.add('open');
            var frow = el.previousElementSibling;
            if (frow && frow.classList && frow.classList.contains('node-row')) {
              var c = frow.querySelector('.node-caret');
              if (c) c.classList.add('open');
            }
          }
          el = el.parentNode;
        }
      }
    });
  }

  function setActiveTab(name) {
    Array.prototype.forEach.call(tabsEl.querySelectorAll('a'), function (a) {
      a.classList.toggle('active', a.getAttribute('data-tab') === name);
    });
  }

  function closeSidebarMobile() {
    sidebar.classList.remove('open'); mask.classList.remove('open');
  }
  $('#menu-btn').onclick = function () {
    sidebar.classList.toggle('open'); mask.classList.toggle('open');
    closeTocDrawer();                          // 两个抽屉不同时展开
  };
  mask.onclick = closeSidebarMobile;

  /* 左侧目录树收起/展开（桌面端，默认展开，状态跨页保持） */
  sidebar.addEventListener('click', function (ev) {
    if (sidebar.classList.contains('collapsed')) {
      sidebar.classList.remove('collapsed');
    }
  });
  $('#sidebar-collapse').addEventListener('click', function (ev) {
    ev.stopPropagation();
    sidebar.classList.add('collapsed');
  });

  /* TOC 收起/展开（默认展开，状态跨页面保持） */
  var tocOpen = true;
  function setTocCollapsed(v) {
    tocOpen = !v;
    tocEl.classList.toggle('collapsed', v);
  }
  // 收起后细条上仍有明确的「展开」按钮（«），不依赖点击整条
  $('#toc-collapse').addEventListener('click', function (ev) {
    ev.stopPropagation();
    setTocCollapsed(true);
  });
  $('#toc-expand').addEventListener('click', function (ev) {
    ev.stopPropagation();
    setTocCollapsed(false);
  });
  tocEl.addEventListener('click', function (ev) {
    if (tocEl.classList.contains('collapsed')) {
      tocOpen = true;
      tocEl.classList.remove('collapsed');
      return;
    }
    if (ev.target.closest && ev.target.closest('#toc-head') && !ev.target.closest('.toc-btn')) {
      tocOpen = false;
      tocEl.classList.add('collapsed');
    }
  });

  /* 窄屏（≤1100px）：目录变成抽屉 —— 顶栏「📑 目录」滑出，遮罩 / ✕ / Esc 关闭 */
  var tocMask = $('#toc-mask'), tocToggle = $('#toc-toggle');
  function tocDrawerMode() {
    return window.matchMedia('(max-width: 1100px)').matches;
  }
  function openTocDrawer() {
    closeSidebarMobile();                      // 两个抽屉不同时展开
    tocEl.classList.add('open');
    tocMask.classList.add('open');
    tocToggle.setAttribute('aria-expanded', 'true');
  }
  function closeTocDrawer() {
    if (!tocEl.classList.contains('open')) return;
    tocEl.classList.remove('open');
    tocMask.classList.remove('open');
    tocToggle.setAttribute('aria-expanded', 'false');
  }
  tocToggle.addEventListener('click', function () {
    if (tocEl.classList.contains('open')) closeTocDrawer(); else openTocDrawer();
  });
  $('#toc-close').addEventListener('click', function (ev) {
    ev.stopPropagation();
    closeTocDrawer();
  });
  tocMask.addEventListener('click', closeTocDrawer);
  document.addEventListener('keydown', function (ev) {
    if (ev.key === 'Escape') closeTocDrawer();
  });
  window.addEventListener('resize', function () {
    if (!tocDrawerMode()) closeTocDrawer();    // 拉宽回到桌面端：抽屉状态作废
  });

  /* ================= 路由 ================= */
  function route() {
    var raw = location.hash.slice(1);
    var parts = raw.split('/');
    var cmd = parts[1] || 'home';
    var arg = parts.slice(2).join('/');
    try { arg = decodeURIComponent(arg); } catch (e) {}
    // 滚动位置记忆：离开时保存，重访同一页时恢复（含浏览器后退）
    if (prevRouteKey !== null) scrollMem[prevRouteKey] = window.pageYOffset;
    var key = (cmd || 'home') + (arg ? ':' + arg : '');
    pendingRestore = (key in scrollMem) ? scrollMem[key] : 0;
    prevRouteKey = key;
    tocList.innerHTML = ''; tocEl.style.display = 'none';
    document.body.classList.remove('has-toc');
    closeTocDrawer();                          // 换页时收起目录抽屉
    if (cmd === 'p' && arg) return showPage(arg);
    if (cmd === 'd' && arg) return showIndex(arg);
    if (cmd === 'search' && arg) return showSearch(arg);
    if (cmd === 'empty') return showEmpty(arg);
    setActiveTab('home');
    showHome();
  }

  function showPage(rel) {
    currentPath = rel;
    var stem = rel.replace(/.*\//, '').replace(/\.md$/, '');
    document.title = stem + ' - 2026考研笔记';
    setActiveTab(rel.split('/')[0]);
    expandTo(rel);
    if (!treeEl.querySelector('.node-row[data-path]')) renderTree();
    markActive(rel);
    content.innerHTML = '<div class="md-body"><div class="loading">加载中...</div></div>';
    fetch(enc(rel), { cache: 'no-cache' }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.text();
    }).then(function (text) {
      var body = content.querySelector('.md-body');
      body.innerHTML = '';
      if (/思维导图大纲/.test(rel)) { renderMindmap(stem, text, body); restoreScroll(); return; }
      renderMarkdown(text, body);
      restoreScroll();
      try {
        SearchUI.highlightBody(body);
        if (sessionStorage.getItem('site:jump') === '1') {
          sessionStorage.removeItem('site:jump');
          SearchUI.jumpToFirstHit(body);   // 从搜索结果点入：滚到命中词位置
        }
      } catch (e) {}
    }).catch(function (e) {
      content.querySelector('.md-body').innerHTML =
        '<div class="empty-state"><p>😢 笔记加载失败：' + esc(String(e)) + '</p><p style="margin-top:8px;font-size:.85rem">' + esc(rel) + '</p></div>';
      restoreScroll();
    });
  }

  /* ================= 目录索引页（照搬旧站 idx 逻辑） ================= */
  function nodeForDir(dir) {
    if (!manifest) return null;
    var parts = dir.split('/');
    var list = manifest.subjects, node = null;
    for (var i = 0; i < parts.length; i++) {
      node = (list || []).filter(function (n) { return n.name === parts[i]; })[0];
      if (!node) return null;
      list = node.children;
    }
    return node;
  }
  function countPages(node) {
    if (node.path) return 1;
    return (node.children || []).reduce(function (s, c) { return s + countPages(c); }, 0);
  }
  function subjectIcon(path) {
    var p = path.split('/');
    if (p[0] === '408') return { '操作系统': '💿', '数据结构': '🌲', '计算机组成原理': '⚙️', '计算机网络': '🌐' }[p[1]] || '💻';
    if (p[0] === '数学') return '📐';
    if (p[0] === '英语') return '📖';
    return '📄';
  }
  function highlightTreeDir(dir) {
    expandTo(dir + '/x');
    renderTree();
    Array.prototype.forEach.call(treeEl.querySelectorAll('.node-row'), function (row) {
      var key = row.getAttribute('data-key');
      row.classList.toggle('active', !row.getAttribute('data-path') && key === dir);
    });
  }

  function showIndex(dir) {
    currentPath = null;
    var node = nodeForDir(dir);
    if (!node || node.path) return showEmpty(dir);
    var parts = dir.split('/');
    var name = parts[parts.length - 1];
    document.title = name + ' - 2026考研笔记';
    setActiveTab(parts[0]);
    highlightTreeDir(dir);
    closeSidebarMobile();
    var total = countPages(node);
    var bc = ['<a href="#/home">首页</a>'], acc = [];
    for (var i = 0; i < parts.length - 1; i++) {
      acc.push(parts[i]);
      bc.push('<a href="#/d/' + encodeURIComponent(acc.join('/')) + '">' + esc(parts[i]) + '</a>');
    }
    var folders = (node.children || []).filter(function (c) { return !c.path; });
    var files = (node.children || []).filter(function (c) { return c.path; });
    var cards = '';
    folders.forEach(function (c) {
      cards += '<a class="idx-card" href="#/d/' + encodeURIComponent(dir + '/' + c.name) + '">' +
        '<span class="card-icon">' + folderIcon(c.name).trim() + '</span>' +
        '<span class="card-body"><span class="card-title">' + esc(c.name) + '</span>' +
        '<span class="card-desc">' + countPages(c) + ' 个章节</span></span></a>';
    });
    files.forEach(function (c) {
      cards += '<a class="idx-card" href="#/p/' + encodeURIComponent(c.path) + '">' +
        '<span class="card-icon">' + subjectIcon(c.path) + '</span>' +
        '<span class="card-body"><span class="card-title">' + esc(c.name) + '</span>' +
        '<span class="card-desc">点击查看</span></span></a>';
    });
    content.innerHTML = '<div class="idx-wrap">' +
      '<div class="idx-breadcrumb">' + bc.join(' <span>/</span> ') + '</div>' +
      '<h1 class="idx-title">' + esc(name) + '</h1>' +
      '<div class="idx-subtitle">' +
      (folders.length ? folders.length + ' 个目录 · ' : '') + total + ' 个章节</div>' +
      '<div class="idx-grid">' + cards + '</div></div>';
    restoreScroll();
  }

  /* ================= 首页 ================= */
  function countPagesOf(node) {
    if (!node) return 0;
    if (node.path) return 1;
    return (node.children || []).reduce(function (s, c) { return s + countPagesOf(c); }, 0);
  }
  function subjectHref(name, n) {
    return n ? '#/d/' + encodeURIComponent(name) : '#/empty/' + encodeURIComponent(name);
  }
  function subjectOf(name) {
    return (manifest.subjects || []).filter(function (n) { return n.name === name; })[0] || null;
  }

  function showHome() {
    currentPath = null;
    document.title = '2026考研笔记资料库';
    markActive(null);
    var cards = '';
    manifest.subjects.forEach(function (s) {
      var n = countPagesOf(s);
      var hint = n ? s.icon + ' 共 ' + n + ' 篇笔记' : '笔记整理中';
      cards += '<a class="subject-card' + (n ? '' : ' empty') + '" href="' + subjectHref(s.name, n) + '">' +
        '<span class="icon">' + s.icon + '</span><span class="label">' + esc(s.name) + '</span>' +
        '<span class="hint">' + esc(hint) + '</span></a>';
    });
    content.innerHTML =
      '<div class="home">' +
      '<h1>2026考研笔记资料库</h1><p class="subtitle">Markdown 直渲染 · KaTeX 公式</p>' +
      '<p class="countdown-label">距离 2026 考研（12.19）</p><div class="countdown-row" id="countdown"></div>' +
      '<div class="home-search"><div class="box"><span>🔍</span><input id="home-search-input" placeholder="搜索笔记关键词..." autocomplete="off"></div>' +
      '<div class="dropdown" id="home-search-dd"></div></div>' +
      '<div class="subject-grid">' + cards + '</div>' +
      '<a class="quiz-banner" href="quiz/index.html">' +
        '<span class="quiz-banner-ico">🎯</span>' +
        '<span class="quiz-banner-body"><b>错题刷题 · 真题练习</b>' +
        '<small>408 与数学错题 + 数学一 / 英语一 / 408 / 政治历年真题（共 4399 题）· 自动判分、错题本与报告导出</small></span>' +
        '<span class="quiz-banner-go">进入刷题 →</span></a>' +
      '<p class="footer">基于 Markdown 文件渲染 · sync.py 同步 · 本地部署</p></div>';
    SearchUI.bind($('#home-search-input'), $('#home-search-dd'));
    restoreScroll();
    countdown();
  }

  function countdown() {
    var el = $('#countdown'); if (!el) return;
    var exam = new Date(2026, 11, 19, 8, 30, 0);
    function tick() {
      if (!document.getElementById('countdown')) { clearInterval(t); return; }
      var diff = exam - new Date();
      if (diff <= 0) { el.innerHTML = '<p style="font-weight:700;color:#e53935">考研加油！</p>'; clearInterval(t); return; }
      var d = Math.floor(diff / 864e5), h = Math.floor(diff % 864e5 / 36e5),
          m = Math.floor(diff % 36e5 / 6e4), s = Math.floor(diff % 6e4 / 1e3);
      el.innerHTML = [d, h, m, s].map(function (v, i) {
        return '<div class="countdown-item"><div class="num">' + v + '</div><div class="unit">' + ['天', '时', '分', '秒'][i] + '</div></div>';
      }).join('');
    }
    tick(); var t = setInterval(tick, 1000);
  }

  /* ================= 搜索结果页 / 空状态 ================= */
  function showSearch(q) {
    setActiveTab('');
    document.title = '搜索: ' + q;
    content.innerHTML = '<div class="panel"><h2>搜索“' + esc(q) + '”</h2><p class="sub" id="sr-count">搜索中...</p><div id="sr-list"></div></div>';
    SearchUI.searchAll(q, function (results) {
      $('#sr-count').textContent = results.length ? '共 ' + results.length + ' 条结果' : '没有找到相关笔记';
      $('#sr-list').innerHTML = results.slice(0, 50).map(function (r) {
        var crumb = r.path.split('/').slice(0, -1).join(' &gt; ');
        return '<a class="sr-item" href="#/p/' + encodeURIComponent(r.path) + '">' +
          '<div class="sr-title">' + r.title + '</div>' +
          '<div class="sr-path">' + crumb + '</div>' +
          '<div class="sr-snippet">' + r.snippet + '</div></a>';
      }).join('');
      restoreScroll();
    });
  }

  function showEmpty(name) {
    setActiveTab(name);
    content.innerHTML = '<div class="panel"><div class="empty-state"><p style="font-size:2rem">📋</p><p>' + esc(name) + '笔记整理中，敬请期待</p></div></div>';
    restoreScroll();
  }

  /* ================= 启动 ================= */
  function buildTabs() {
    var html = '<a data-tab="home" href="#/home">首页</a>';
    manifest.subjects.forEach(function (s) {
      html += '<a data-tab="' + esc(s.name) + '" href="' + subjectHref(s.name, true) + '">' + esc(s.name) + '</a>';
    });
    html += '<a class="quiz-tab" href="quiz/index.html" title="408 与数学错题刷题">🎯 刷题</a>';
    tabsEl.innerHTML = html;
  }

  fetch('manifest.json', { cache: 'no-cache' }).then(function (r) { return r.json(); }).then(function (m) {
    manifest = m;
    renderTree();
    buildTabs();
    SearchUI.setSubjects((m.subjects || []).map(function (s) { return s.name; }));
    SearchUI.init();
    initLightbox();
    route();
  });
  window.addEventListener('hashchange', route);
})();
