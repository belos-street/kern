(function () {
  const CHAPTERS = [
    { num: '00', file: '00-quickstart.html', title: '先把 Agent 跑起来', meta: '10min' },
    { num: '01', file: '01-agent-intuition.html', title: '直觉：Agent 是什么', meta: '15min' },
    { num: '02', file: '02-architecture-monorepo.html', title: '三层地图与 Monorepo', meta: '10min' },
    { num: '03', file: '03-ai-package.html', title: '第一层 @kern/ai', meta: '25min' },
    { num: '04', file: '04-agent-package.html', title: '第二层 @kern/agent', meta: '30min' },
    { num: '05', file: '05-cli-package.html', title: '第三层 @kern/cli', meta: '25min' },
    { num: '06', file: '06-exercises.html', title: '动手做 4 个实验', meta: '40min' },
    { num: '07', file: '07-self-test.html', title: '自测问答与下一步', meta: '15min' }
  ];

  function currentFileName() {
    const path = window.location.pathname;
    const name = path.substring(path.lastIndexOf('/') + 1);
    return name || 'index.html';
  }

  function mountChrome() {
    const currentFile = currentFileName();
    const idx = CHAPTERS.findIndex((c) => c.file === currentFile);
    const brandTitle = document.querySelector('.brand span:last-of-type');
    if (brandTitle) {
      brandTitle.textContent = idx >= 0
        ? 'Kern 源码精读课 · 第 ' + CHAPTERS[idx].num + ' 章'
        : 'Kern 第一版 · 小白源码精读课';
    }

    const progress = document.getElementById('progressLabel');
    if (progress) {
      if (idx >= 0) {
        progress.innerHTML = '<a href="index.html" style="color:inherit;text-decoration:underline">导览首页</a> · 第 ' + (idx + 1) + ' / ' + CHAPTERS.length + ' 章';
      } else {
        progress.textContent = '共 ' + CHAPTERS.length + ' 章 · 导览页';
      }
    }

    const navList = document.getElementById('navList');
    if (navList) {
      const items = [
        '<li><a href="index.html"' + (idx < 0 ? ' class="active"' : '') + '><span><span class="nav-num">★</span>导览首页（从这里开始）</span></a></li>'
      ];
      for (const c of CHAPTERS) {
        const activeClass = c.file === currentFile ? ' active' : '';
        items.push(
          '<li><a class="nav-ch' + activeClass + '" href="' + c.file + '">' +
          '<span><span class="nav-num">' + c.num + '</span>' + c.title + '</span>' +
          '<span class="nav-meta">' + c.meta + '</span></a></li>'
        );
      }
      navList.innerHTML = items.join('');
    }

    const section = document.querySelector('.chapter');
    if (section && idx >= 0) {
      const pager = document.createElement('div');
      pager.className = 'pager';
      const prevHtml = idx === 0
        ? '<span class="pager-btn prev disabled">已经是第 1 章</span>'
        : '<a class="pager-btn prev" href="' + CHAPTERS[idx - 1].file + '">← 上一章：' + CHAPTERS[idx - 1].num + '</a>';
      const nextHtml = idx === CHAPTERS.length - 1
        ? '<span class="pager-btn disabled">已经是最后一章</span>'
        : '<a class="pager-btn" href="' + CHAPTERS[idx + 1].file + '">下一章：' + CHAPTERS[idx + 1].num + ' →</a>';
      pager.innerHTML = prevHtml + nextHtml;
      section.appendChild(pager);
    }

    const menuToggle = document.getElementById('menuToggle');
    if (menuToggle) {
      menuToggle.addEventListener('click', () => document.body.classList.toggle('sidebar-open'));
    }
  }

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.copy-btn');
    if (!btn) return;
    const wrap = btn.closest('.code-wrap');
    const code = wrap ? wrap.querySelector('code') : null;
    if (!code) return;
    navigator.clipboard.writeText(code.textContent).then(() => {
      btn.textContent = '已复制 ✓';
      setTimeout(() => { btn.textContent = '复制'; }, 1500);
    }).catch(() => {
      btn.textContent = '请手动选中复制';
      setTimeout(() => { btn.textContent = '复制'; }, 2000);
    });
  });

  function esc(s) {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  const tsRe = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`)|\b(const|let|var|function|return|await|async|if|else|for|of|in|while|new|class|export|import|from|type|interface|extends|default|switch|case|break|continue|throw|try|catch|finally|true|false|null|undefined|as)\b|\b(\d+(?:\.\d+)?)\b/g;
  const bashRe = /(#[^\n]*)|('(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*")|(--?[a-zA-Z0-9_-]+)|(\b\d+\b)/g;

  function highlight() {
    document.querySelectorAll('pre code').forEach((block) => {
      const lang = block.dataset.lang || 'ts';
      const text = block.textContent;
      const re = new RegExp(lang === 'bash' ? bashRe.source : tsRe.source, 'g');
      let out = '';
      let last = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        out += esc(text.slice(last, m.index));
        const cls = lang === 'bash'
          ? (m[1] ? 'tok-comment' : m[2] ? 'tok-string' : m[3] ? 'tok-keyword' : 'tok-number')
          : (m[1] ? 'tok-comment' : m[2] ? 'tok-string' : m[3] ? 'tok-keyword' : 'tok-number');
        const val = lang === 'bash'
          ? (m[1] || m[2] || m[3] || m[4])
          : (m[1] || m[2] || m[3] || m[4]);
        out += '<span class="' + cls + '">' + esc(val) + '</span>';
        last = re.lastIndex;
      }
      out += esc(text.slice(last));
      block.innerHTML = out;
    });
  }

  mountChrome();
  highlight();
})();
