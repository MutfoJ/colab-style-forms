// Colab-Style Forms panel (webview).
// In:  { type: 'render', model } | { type: 'error', key, message } | { type: 'command', name }
// Out: ready | set | browse | reveal | revealParam | run | toggleCode | runForms | runAll |
//      hideAll | showAll | insertField | openSettings
// @ts-check
(function () {
  // eslint-disable-next-line no-undef
  const vscode = acquireVsCodeApi();
  const app = /** @type {HTMLElement} */ (document.getElementById('app'));

  const saved = vscode.getState() || {};
  /** @type {Set<string>} cells folded in the panel */
  const folded = new Set(saved.folded || []);
  /** @type {Set<string>} Markdown sections folded within their cells */
  const foldedSections = new Set(saved.foldedSections || []);
  let filter = saved.filter || '';
  let filterOpen = !!saved.filterOpen || !!filter;
  let controlsOnly = !!saved.controlsOnly;

  /** @type {any} */ let model = null;
  let signature = '';
  let lastActive = '';
  let lastRevealed = '';
  /** key -> { input, apply(value), msg, field } */
  let controls = new Map();
  /** key -> last value sent or received, for Escape-to-revert */
  const lastValue = new Map();

  const saveState = () => vscode.setState({ folded: [...folded], foldedSections: [...foldedSections], filter, filterOpen, controlsOnly });
  // Cards scrolled into view must land below the sticky header.
  const headerObserver = new ResizeObserver((entries) => {
    const height = entries[0]?.contentRect.height ?? 0;
    document.body.style.setProperty('--header-h', `${Math.ceil(height) + 16}px`);
  });
  const send = (msg) => vscode.postMessage(msg);

  window.addEventListener('message', (event) => {
    const msg = event.data;
    if (msg.type === 'render') render(msg.model);
    else if (msg.type === 'error') showMessage(msg.key, msg.message, 'error');
    else if (msg.type === 'command') runCommand(msg.name);
  });
  send({ type: 'ready' });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && app.querySelector('.panel-options[open]')) {
      e.preventDefault();
      const options = app.querySelector('.panel-options');
      options.removeAttribute('open');
      options.querySelector('summary').focus();
      return;
    }
    const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement;
    if (e.key === '/' && !typing) {
      e.preventDefault();
      openFilter();
    }
  });
  for (const event of ['pointerdown', 'focusin']) {
    document.addEventListener(event, e => {
      const options = app.querySelector('.panel-options[open]');
      if (options && !options.contains(e.target)) options.removeAttribute('open');
    });
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  function structureOf(m) {
    // Everything except values, warnings, run status, hidden code and the active cell.
    // When it is unchanged, the rest is patched in place so focus and a dragged slider
    // are not lost.
    return JSON.stringify([
      m.notebook, m.runs,
      m.cells.map((c) => [
        c.uri, c.title, c.runAuto, c.titleOnly,
        c.items.map((i) => (i.kind === 'param'
          ? [i.key, i.name, i.type, i.options, i.min, i.max, i.step, i.allowInput, i.error, i.widget, i.expression, i.placeholder]
          : [i.kind, i.key, i.level, i.html])),
      ]),
    ]);
  }

  function render(m) {
    model = m;
    applySettings(m.settings);
    const sig = structureOf(m);
    if (sig === signature) {
      patch(m);
    } else {
      signature = sig;
      const filterFocused = document.activeElement === app.querySelector('.filter input');
      rebuild(m);
      if (filterFocused) focusFilterInput();
    }
    const target = m.scrollTo || (m.settings.followSelection && m.activeUri !== lastActive ? m.activeUri : '');
    lastActive = m.activeUri || '';
    if (target) scrollToCard(target, !!m.scrollTo);
  }

  function applySettings(s) {
    const b = document.body;
    b.classList.toggle('density-compact', s.density === 'compact');
    b.dataset.title = s.titleSize;
    b.dataset.layout = s.layout;
    b.classList.toggle('plain-cards', !s.cardColors);
    b.style.setProperty('--user-font-size', s.fontSize > 0 ? `${s.fontSize}px` : 'var(--vscode-font-size)');
    if (s.accentColor) b.style.setProperty('--accent', s.accentColor);
    else b.style.removeProperty('--accent');
  }

  function rebuild(m) {
    controls = new Map();
    lastValue.clear();
    app.replaceChildren();
    if (!m.notebook) {
      app.append(emptyState('notebook', 'No notebook open', 'Open a Jupyter notebook to see its forms here.'));
      return;
    }
    const top = header(m);
    app.append(top);
    headerObserver.disconnect();
    headerObserver.observe(top);
    if (!m.cells.length) {
      const empty = emptyState('symbol-parameter', 'No forms in this notebook',
        'Add a line like  lr = 0.01  # @param {type:"number"}  to any code cell, or use the button below.');
      const add = h('button', { className: 'primary', onclick: () => send({ type: 'insertField', notebook: m.notebook }) },
        icon('add'), 'Insert form field');
      empty.append(add);
      app.append(empty);
      return;
    }
    const list = h('main', { className: 'cards' });
    m.cells.forEach((cell, i) => list.append(renderCard(cell, i)));
    app.append(list);
    if (m.cells.every(c => c.titleOnly)) {
      const notice = emptyState('eye-closed', 'Code-only cards are hidden', 'Show them from Panel options above.');
      notice.classList.add('only-notice');
      app.append(notice);
    }
    patch(m);
  }

  function patch(m) {
    updateToolbar();
    const stats = app.querySelector('.stats');
    if (stats) stats.textContent = statsText(m);
    for (const cell of m.cells) {
      const card = cardEl(cell.uri);
      if (!card) continue;
      const running = cell.runningFor !== undefined;
      card.classList.toggle('active', cell.uri === m.activeUri);
      card.classList.toggle('code-hidden', cell.formOnly);
      card.classList.toggle('running', running);
      const chip = chipEl(cell.uri);
      chip?.classList.toggle('active', cell.uri === m.activeUri);
      chip?.classList.toggle('running', running);
      const eye = /** @type {HTMLElement|null} */ (card.querySelector('.eye'));
      if (eye) setEye(eye, cell.formOnly);
      const exec = card.querySelector('.exec');
      if (exec) renderExec(exec, cell.exec, cell.runningFor);
      for (const item of cell.items) {
        if (item.kind !== 'param') continue;
        const ctl = controls.get(item.key);
        if (!ctl) continue;
        lastValue.set(item.key, item.value);
        ctl.field.dataset.value = labelOf(item.value).toLowerCase();
        ctl.field.dataset.flags = item.error ? 'error warning' : item.warning ? 'warning' : '';
        if (!ctl.field.contains(document.activeElement)) ctl.apply(item.value);
        if (!ctl.msg.classList.contains('error')) showMessage(item.key, item.warning || '', 'warning');
      }
    }
    applyFilter();
  }

  function statsText(m) {
    const params = m.cells.reduce((n, c) => n + c.items.filter((i) => i.kind === 'param').length, 0);
    return `${m.cells.length} form${m.cells.length === 1 ? '' : 's'} · ${params} param${params === 1 ? '' : 's'}`;
  }

  function updateToolbar() {
    const cards = model.cells.filter(c => !c.titleOnly);
    const fold = app.querySelector('.fold-toggle');
    const eye = app.querySelector('.code-toggle');
    if (!fold || !eye) return;
    const toggle = (btn, glyph, label, disabled) => {
      if (btn.title !== label) {
        btn.title = label;
        btn.setAttribute('aria-label', label);
        btn.replaceChildren(icon(glyph));
      }
      btn.disabled = disabled;
    };
    const unfold = cards.length && cards.every(c => folded.has(c.uri));
    toggle(fold, unfold ? 'expand-all' : 'collapse-all', unfold ? 'Unfold all cards' : 'Fold all cards', !cards.length);
    fold.onclick = () => runCommand(unfold ? 'unfoldAll' : 'foldAll');
    const show = model.cells.length && model.cells.every(c => c.formOnly);
    toggle(eye, show ? 'eye' : 'eye-closed', show ? 'Show code in all form cells' : 'Hide code in all form cells', !model.cells.length);
    eye.onclick = () => send({ type: show ? 'showAll' : 'hideAll', notebook: model.notebook });
    const density = app.querySelector('.density-option');
    density?.setAttribute('aria-pressed', String(model.settings.density === 'compact'));
  }

  function panelOptions(m) {
    const label = 'Panel options';
    const summary = h('summary', { title: label, 'aria-label': label }, icon('more'));
    const menu = h('div', { className: 'options-list' });
    const options = h('details', { className: 'panel-options' }, summary, menu);
    function option(glyph, text, action) {
      const button = h('button', { onclick: () => {
        options.open = false;
        summary.focus();
        action();
      } }, icon(glyph), h('span', {}, text), icon('check'));
      menu.append(button);
      return button;
    }
    const only = option('symbol-parameter', 'Hide code-only cards', () => {
      controlsOnly = !controlsOnly;
      only.setAttribute('aria-pressed', String(controlsOnly));
      saveState();
      applyFilter();
    });
    only.setAttribute('aria-pressed', String(controlsOnly));
    const compact = option('list-flat', 'Compact layout', () => send({ type: 'toggleDensity' }));
    compact.classList.add('density-option');
    compact.setAttribute('aria-pressed', String(m.settings.density === 'compact'));
    if (m.cells.length) option('add', 'Insert form field…', () => send({ type: 'insertField', notebook: m.notebook }));
    option('settings-gear', 'Panel settings', () => send({ type: 'openSettings' }));
    return options;
  }

  function header(m) {
    const top = h('header', { className: 'top' });

    const filterBtn = tool('search', '', 'Filter forms and parameters  ( / )', () => (filterOpen ? closeFilter() : openFilter()));
    filterBtn.classList.add('filter-toggle');
    filterBtn.classList.toggle('on', filterOpen);

    const fold = tool('collapse-all', '', 'Fold all cards', () => {});
    fold.classList.add('fold-toggle');
    const eye = tool('eye-closed', '', 'Hide code in all form cells', () => {});
    eye.classList.add('code-toggle');
    fold.disabled = eye.disabled = !m.cells.length;
    const title = h('div', { className: 'nb' },
      icon('notebook'),
      h('span', { className: 'nb-name', title: m.notebookName }, m.notebookName || 'Notebook'),
      h('span', { className: 'stats' }, statsText(m)),
      h('div', { className: 'nb-tools' }, filterBtn, fold, eye, panelOptions(m)));

    const actions = h('div', { className: 'actions-bar' },
      tool('run-all', 'Run forms', 'Run every form cell', () => send({ type: 'runForms', notebook: m.notebook })),
      tool('play-circle', 'Run all', 'Run all cells of the notebook', () => send({ type: 'runAll', notebook: m.notebook })),
      tool(m.runs?.queued ? 'clock' : 'save', m.runs?.queued ? 'Queued' : 'Save run',
        m.runs?.queued ? 'Cancel queued save' : 'Save now or queue until execution ends',
        () => send({ type: 'saveRun', notebook: m.notebook })),
      tool('history', 'History', 'Saved runs and automatic model checkpoints', () => send({ type: 'history', notebook: m.notebook })));
    actions.firstElementChild.disabled = !m.cells.length;
    if (m.runs?.queued) {
      actions.children[2].classList.add('queued');
      actions.children[2].setAttribute('aria-label', 'Cancel queued save');
    }
    if (m.runs?.auto) actions.children[3].classList.add('auto-active');
    if (m.runs?.canStop) {
      const stop = tool('debug-stop', m.runs.stopping ? 'Finishing epoch…' : 'Save & Stop',
        'Finish this epoch and save a checkpoint', () => send({ type: 'stop', notebook: m.notebook }));
      stop.disabled = m.runs.stopping;
      stop.classList.add('stop');
      actions.append(stop);
    }

    top.append(title, actions, filterRow());
    if (m.cells.length > 1) top.append(jumpRow(m));
    return top;
  }

  // ---------------------------------------------------------------------------
  // Jump chips
  // ---------------------------------------------------------------------------

  function jumpRow(m) {
    const jump = h('nav', { className: 'jump', 'aria-label': 'Jump to form' });
    m.cells.forEach((cell, i) => {
      const chip = h('button', { className: `chip c${i % 8}`, title: `Go to: ${cell.title}` },
        h('span', { className: 'dot' }), h('span', { className: 'chip-text' }, cell.title));
      chip.dataset.cell = cell.uri;
      chip.onclick = () => {
        scrollToCard(cell.uri, true);
        send({ type: 'reveal', uri: cell.uri, focus: false });
      };
      jump.append(chip);
    });
    // Soft edges show there is more to scroll; a vertical wheel scrolls sideways.
    const fade = () => {
      jump.classList.toggle('fade-l', jump.scrollLeft > 2);
      jump.classList.toggle('fade-r', jump.scrollLeft + jump.clientWidth < jump.scrollWidth - 2);
    };
    jump.addEventListener('scroll', fade, { passive: true });
    jump.addEventListener('wheel', (e) => {
      if (jump.scrollWidth <= jump.clientWidth || Math.abs(e.deltaX) > Math.abs(e.deltaY)) return;
      jump.scrollLeft += e.deltaY;
      e.preventDefault();
    }, { passive: false });
    new ResizeObserver(fade).observe(jump);
    return jump;
  }

  function chipEl(uri) {
    return app.querySelector(`.jump [data-cell="${CSS.escape(uri)}"]`);
  }

  // ---------------------------------------------------------------------------
  // Cards
  // ---------------------------------------------------------------------------

  function renderCard(cell, i) {
    const card = h('section', { className: `card c${i % 8}` });
    card.dataset.cell = cell.uri;
    card.dataset.title = cell.title.toLowerCase();
    if (cell.runAuto) card.classList.add('auto');
    if (cell.titleOnly) card.classList.add('title-only');
    if (folded.has(cell.uri) && !cell.titleOnly) card.classList.add('folded');

    let fold;
    if (cell.titleOnly) {
      fold = h('span', { className: 'fold-spacer' }, icon('symbol-namespace'));
    } else {
      fold = h('button', { className: 'icon-btn fold', title: 'Fold / unfold' }, icon('chevron-down'));
      fold.onclick = () => {
        card.classList.toggle('folded');
        if (card.classList.contains('folded')) folded.add(cell.uri); else folded.delete(cell.uri);
        updateToolbar();
        saveState();
      };
    }

    // Click: go to the cell. Double-click: show / hide its code. The click waits a moment so
    // a double-click doesn't first move the focus to the notebook.
    const title = h('button', { className: 'title', title: 'Click: go to cell · Double-click: show / hide code' }, cell.title);
    title.dataset.text = cell.title;
    let clickTimer = 0;
    title.onclick = () => {
      clearTimeout(clickTimer);
      clickTimer = setTimeout(() => send({ type: 'reveal', uri: cell.uri, focus: true }), 260);
    };
    title.ondblclick = () => {
      clearTimeout(clickTimer);
      send({ type: 'toggleCode', uri: cell.uri });
    };

    const badges = h('span', { className: 'badges' });
    if (cell.runAuto) badges.append(h('span', { className: 'badge auto', title: 'run: "auto": the cell re-runs after every change' }, icon('zap'), 'auto'));
    if (cell.titleOnly) badges.append(h('span', { className: 'badge code-only', title: 'A title without fields: this cell is code only' }, 'code only'));

    const exec = h('span', { className: 'exec' });
    renderExec(exec, cell.exec, cell.runningFor);

    const eye = h('button', { className: 'icon-btn eye' });
    setEye(eye, cell.formOnly);
    eye.onclick = () => send({ type: 'toggleCode', uri: cell.uri });
    const run = h('button', { className: 'icon-btn run', title: 'Run cell' }, icon('play'));
    run.onclick = () => send({ type: 'run', uri: cell.uri });

    const head = h('div', { className: 'card-head' }, fold, title, badges, exec, eye, run);
    card.append(head);

    if (!cell.titleOnly) {
      const body = h('div', { className: 'card-body' });
      renderItems(cell, body);
      card.append(body);
    }

    card.addEventListener('focusin', () => revealFromPanel(cell.uri));
    card.addEventListener('pointerdown', (e) => {
      if (!(e.target instanceof Element && e.target.closest('button'))) revealFromPanel(cell.uri);
    });
    return card;
  }

  function renderItems(cell, body) {
    const stack = [{ level: 0, body, search: '' }];
    for (const item of cell.items) {
      if (item.kind === 'section') {
        while (stack.at(-1).level >= item.level) stack.pop();
        const parent = stack.at(-1);
        const label = h('span', { className: 'section-label' });
        label.innerHTML = item.html; // safe inline Markdown from the extension
        const content = h('div', { className: 'section-content' });
        const summary = h('summary', {}, icon('chevron-right'), label);
        const section = /** @type {HTMLDetailsElement} */ (h('details', {
          className: 'form-section', open: !foldedSections.has(item.key),
        }, summary, content));
        section.dataset.key = item.key;
        section.dataset.level = String(item.level);
        section.dataset.search = `${parent.search} ${label.textContent}`.toLowerCase();
        summary.onclick = (event) => {
          if (event.target instanceof Element && event.target.closest('a')) return;
          event.preventDefault();
          section.open = !section.open;
          if (section.open) foldedSections.delete(item.key); else foldedSections.add(item.key);
          saveState();
        };
        parent.body.append(section);
        stack.push({ level: item.level, body: content, search: section.dataset.search });
      } else if (item.kind === 'markdown') {
        const md = h('div', { className: 'md' });
        md.innerHTML = item.html; // safe Markdown and KaTeX MathML from the extension
        stack.at(-1).body.append(md);
      } else {
        stack.at(-1).body.append(renderField(cell, item));
      }
    }
  }

  /** The eye shows the current state; clicking it switches. */
  function setEye(btn, hidden) {
    const name = hidden ? 'eye-closed' : 'eye';
    if (btn.dataset.state !== name) {
      btn.dataset.state = name;
      btn.replaceChildren(icon(name));
    }
    btn.classList.toggle('off', hidden);
    btn.title = hidden ? 'Code hidden. Click to show the code' : 'Code visible. Click to hide the code (form only)';
    btn.setAttribute('aria-pressed', String(!hidden));
  }

  function revealFromPanel(uri) {
    if (!model?.settings.revealCellOnFocus || uri === lastRevealed) return;
    lastRevealed = uri;
    lastActive = uri; // don't scroll the panel back when the notebook selection follows
    send({ type: 'reveal', uri, focus: false });
  }

  // ---------------------------------------------------------------------------
  // Run status: last run, or a live timer while the cell runs
  // ---------------------------------------------------------------------------

  let ticker = 0;

  function renderExec(el, exec, runningFor) {
    el.replaceChildren();
    el.className = 'exec';
    if (exec?.order !== undefined) el.append(h('span', { className: 'order' }, `[${exec.order}]`));
    if (runningFor !== undefined) {
      // The extension sends how long it has been running; the panel keeps counting on its
      // own clock, so a remote extension host with another clock can't skew it.
      el.classList.add('running');
      el.dataset.start = String(performance.now() - runningFor);
      el.append(h('i', { className: 'codicon codicon-loading codicon-modifier-spin', 'aria-hidden': 'true' }),
        h('span', { className: 'elapsed' }, formatDuration(runningFor)));
      el.title = 'Running';
      if (!ticker) ticker = setInterval(tick, 100);
      return;
    }
    if (!exec) return;
    if (exec.success === true) { el.classList.add('ok'); el.append(icon('pass-filled')); }
    if (exec.success === false) { el.classList.add('fail'); el.append(icon('error')); }
    if (exec.duration !== undefined) el.append(h('span', {}, formatDuration(exec.duration)));
    el.title = exec.success === false ? 'Last run failed' : 'Last run';
  }

  function tick() {
    const running = app.querySelectorAll('.exec.running');
    if (!running.length) {
      clearInterval(ticker);
      ticker = 0;
      return;
    }
    const now = performance.now();
    running.forEach((el) => {
      const t = el.querySelector('.elapsed');
      if (t) t.textContent = formatDuration(now - Number(/** @type {HTMLElement} */ (el).dataset.start));
    });
  }

  function formatDuration(ms) {
    if (ms < 1000) return `${Math.max(0, Math.round(ms))} ms`;
    if (ms < 60000) return `${(ms / 1000).toFixed(1)} s`;
    if (ms < 3600000) return `${Math.floor(ms / 60000)}m ${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}s`;
    return `${Math.floor(ms / 3600000)}h ${String(Math.floor((ms % 3600000) / 60000)).padStart(2, '0')}m`;
  }

  // ---------------------------------------------------------------------------
  // Fields
  // ---------------------------------------------------------------------------

  let idSeq = 0;

  function renderField(cell, p) {
    const id = `f${++idSeq}`;
    const field = h('div', { className: `field t-${p.type}${p.widget ? ` w-${p.widget}` : ''}` });
    field.dataset.name = p.name.toLowerCase();
    field.dataset.kind = `${p.type} ${p.widget || ''}`;
    const label = h('label', { htmlFor: id, title: `${p.name} · ${p.type}\nDouble-click to show it in the code` }, p.name);
    label.dataset.text = p.name;
    const msg = h('div', { className: 'msg' });
    const control = h('div', { className: 'control' });

    const sendValue = (value) => {
      lastValue.set(p.key, value);
      send({ type: 'set', uri: cell.uri, line: p.line, name: p.name, value });
    };
    const sendText = (text) => {
      lastValue.set(p.key, text);
      send({ type: 'set', uri: cell.uri, line: p.line, name: p.name, text });
    };

    /** @type {any} */ let input;
    /** @type {(v: any) => void} */ let apply;

    if (p.expression) {
      input = textInput(id, 'mono');
      input.title = 'This value is a Python expression. Typing a value replaces it.';
      apply = (v) => { input.value = String(v); };
      input.onchange = () => sendText(input.value);
      control.append(h('span', { className: 'prefix', title: 'Python expression' }, icon('symbol-variable')), input);
    } else switch (p.type) {
      case 'boolean': {
        input = h('input', { type: 'checkbox', id, role: 'switch', 'aria-label': p.name });
        label.htmlFor = ''; // clicking the name must not flip the switch (double-click goes to the code)
        const sw = h('label', { className: 'switch', htmlFor: id }, input, h('span', { className: 'track' }, h('span', { className: 'thumb' })));
        const state = h('span', { className: 'switch-state' });
        apply = (v) => { input.checked = v === true; state.textContent = v === true ? 'True' : 'False'; };
        input.onchange = () => { state.textContent = input.checked ? 'True' : 'False'; sendValue(input.checked); };
        control.append(sw, state);
        break;
      }
      case 'dropdown': {
        if (p.allowInput) {
          const listId = `${id}-list`;
          input = textInput(id);
          input.setAttribute('list', listId);
          const dl = h('datalist', { id: listId });
          for (const o of p.options || []) dl.append(h('option', { value: o.label }));
          apply = (v) => { input.value = labelOf(v); };
          input.onchange = () => {
            const match = (p.options || []).find((o) => o.label === input.value);
            if (match) sendValue(match.value); else sendText(input.value);
          };
          control.append(input, dl, h('span', { className: 'suffix', title: 'Pick or type any value' }, icon('edit')));
        } else {
          input = h('select', { id });
          (p.options || []).forEach((o, i) => input.append(h('option', { value: String(i) }, o.label)));
          // A value that is not one of the options stays visible instead of a blank select.
          const stray = h('option', { value: 'stray', disabled: true });
          apply = (v) => {
            const i = (p.options || []).findIndex((o) => o.label === labelOf(v));
            if (i >= 0) {
              stray.remove();
              input.value = String(i);
            } else {
              stray.textContent = `${labelOf(v)}  (not an option)`;
              input.append(stray);
              input.value = 'stray';
            }
          };
          input.onchange = () => sendValue(p.options[Number(input.value)].value);
          control.append(h('div', { className: 'select' }, input, icon('chevron-down')));
        }
        break;
      }
      case 'slider': {
        const min = p.min ?? 0;
        const max = p.max ?? 100;
        const step = p.step ?? 1;
        input = h('input', { type: 'range', id, min: String(min), max: String(max), step: String(step) });
        const num = h('input', { type: 'number', className: 'num', min: String(min), max: String(max), step: String(step), 'aria-label': `${p.name} value` });
        const fill = () => input.style.setProperty('--pct', `${((Number(input.value) - min) / (max - min || 1)) * 100}%`);
        apply = (v) => { input.value = String(v); num.value = String(v); fill(); };
        input.oninput = () => { num.value = input.value; fill(); };
        input.onchange = () => sendValue(Number(input.value)); // on release: one undo step
        num.onchange = () => sendText(num.value);
        num.addEventListener('keydown', (e) => escapeReverts(e, p.key, num, apply));
        control.append(input, num);
        field.append(label, control, h('div', { className: 'scale' }, h('span', {}, String(min)), h('span', {}, String(max))), msg);
        return finishField(cell, p, field, input, apply, msg);
      }
      case 'number':
      case 'integer': {
        input = h('input', { type: 'number', id, step: p.type === 'integer' ? '1' : 'any' });
        if (p.min !== undefined) input.min = String(p.min);
        if (p.max !== undefined) input.max = String(p.max);
        apply = (v) => { input.value = String(v); };
        input.onchange = () => sendText(input.value);
        control.append(input, h('span', { className: 'suffix type' }, p.type === 'integer' ? 'int' : 'num'));
        break;
      }
      case 'date': {
        input = h('input', { type: 'date', id });
        // The native picker can't show an impossible date (2026-02-30), so show it as text.
        apply = (v) => {
          const s = String(v);
          input.type = s === '' || isRealDate(s) ? 'date' : 'text';
          input.value = s;
        };
        input.onchange = () => sendText(input.value);
        control.append(input);
        break;
      }
      case 'raw': {
        input = textInput(id, 'mono');
        apply = (v) => { input.value = String(v); };
        input.onchange = () => sendText(input.value);
        control.append(h('span', { className: 'prefix', title: 'Python expression, written as-is' }, icon('code')), input);
        break;
      }
      default: {
        // string (+ color / file / folder helpers)
        input = textInput(id);
        if (p.placeholder) input.placeholder = p.placeholder;
        apply = (v) => { input.value = String(v); };
        input.onchange = () => sendText(input.value);
        if (p.widget === 'color') {
          const swatch = h('input', { type: 'color', className: 'swatch', title: 'Pick a color' });
          const base = apply;
          apply = (v) => { base(v); const hex = toHex6(String(v)); if (hex) swatch.value = hex; };
          swatch.oninput = () => { input.value = swatch.value; };
          swatch.onchange = () => sendText(swatch.value);
          control.append(swatch, input);
        } else if (p.widget === 'file' || p.widget === 'folder') {
          const browse = h('button', { className: 'icon-btn browse', title: `Browse for a ${p.widget}` }, icon(p.widget === 'file' ? 'file' : 'folder-opened'));
          browse.onclick = () => send({ type: 'browse', uri: cell.uri, line: p.line, name: p.name, kind: p.widget });
          control.append(input, browse);
        } else {
          control.append(input);
        }
      }
    }

    if (input instanceof HTMLInputElement && input.type !== 'checkbox') {
      input.addEventListener('keydown', (e) => escapeReverts(e, p.key, input, apply));
    }
    if (p.error) {
      field.classList.add('has-error');
      field.append(label, control, h('div', { className: 'parse-error' }, icon('warning'), p.error), msg);
    } else {
      field.append(label, control, msg);
    }
    return finishField(cell, p, field, input, apply, msg);
  }

  function finishField(cell, p, field, input, apply, msg) {
    // Double-click the name (or the row around the control) to show the param in the code.
    field.addEventListener('dblclick', (e) => {
      const t = /** @type {Element} */ (e.target);
      if (t.closest('.control') || t.closest('input, select, button')) return;
      e.preventDefault();
      window.getSelection()?.removeAllRanges();
      send({ type: 'revealParam', uri: cell.uri, line: p.line, name: p.name });
    });
    controls.set(p.key, { input, apply, msg, field });
    apply(p.value);
    lastValue.set(p.key, p.value);
    return field;
  }

  function escapeReverts(e, key, input, apply) {
    if (e.key === 'Enter' && input instanceof HTMLInputElement && input.type !== 'number') input.blur();
    if (e.key === 'Escape') {
      apply(lastValue.get(key));
      showMessage(key, '', 'error');
      input.blur();
    }
  }

  function textInput(id, extra = '') {
    return h('input', { type: 'text', id, className: extra, spellcheck: false, autocomplete: 'off' });
  }

  function labelOf(v) {
    if (v === true) return 'True';
    if (v === false) return 'False';
    return String(v);
  }

  function isRealDate(s) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const d = new Date(`${s}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
  }

  function toHex6(v) {
    const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim());
    if (!m) return '';
    const hex = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
    return `#${hex.toLowerCase()}`;
  }

  function showMessage(key, message, kind) {
    const ctl = controls.get(key);
    if (!ctl) return;
    ctl.msg.textContent = message;
    ctl.msg.className = message ? `msg ${kind}` : 'msg';
    ctl.field.classList.toggle('invalid', !!message && kind === 'error');
    ctl.field.classList.toggle('warned', !!message && kind === 'warning');
  }

  // ---------------------------------------------------------------------------
  // Filter: hidden behind the search button (or "/"). Every word must match something:
  // a form title, a parameter name, its value or its kind (slider, color, file, auto,
  // hidden, warning…). Enter jumps to the first matching field.
  // ---------------------------------------------------------------------------

  function filterRow() {
    const input = h('input', {
      type: 'text', spellcheck: false, autocomplete: 'off', value: filter,
      placeholder: 'Filter: name, value, type…',
      title: 'Words match form titles, parameter names, values and kinds\n(slider, color, file, auto, hidden, warning…).\nEnter: go to the first match · Esc: clear / close',
    });
    input.addEventListener('input', () => {
      filter = input.value;
      saveState();
      applyFilter();
    });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (input.value) {
          input.value = '';
          filter = '';
          saveState();
          applyFilter();
        } else {
          closeFilter();
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        jumpToFirstMatch();
      }
    });
    const close = h('button', { className: 'icon-btn clear', title: 'Clear and close the filter' }, icon('close'));
    close.onclick = closeFilter;
    const row = h('div', { className: 'filter' }, icon('search'), input, h('span', { className: 'count' }), close);
    row.hidden = !filterOpen;
    return row;
  }

  function openFilter() {
    filterOpen = true;
    saveState();
    const row = /** @type {HTMLElement|null} */ (app.querySelector('.filter'));
    if (row) row.hidden = false;
    app.querySelector('.filter-toggle')?.classList.add('on');
    focusFilterInput();
  }

  function closeFilter() {
    filterOpen = false;
    filter = '';
    saveState();
    const row = /** @type {HTMLElement|null} */ (app.querySelector('.filter'));
    if (row) {
      row.hidden = true;
      /** @type {HTMLInputElement} */ (row.querySelector('input')).value = '';
    }
    app.querySelector('.filter-toggle')?.classList.remove('on');
    applyFilter();
  }

  function focusFilterInput() {
    const input = /** @type {HTMLInputElement|null} */ (app.querySelector('.filter input'));
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }

  function applyFilter() {
    app.querySelector('.only-notice')?.classList.toggle('filtered-out', !controlsOnly);
    const tokens = filter.toLowerCase().split(/\s+/).filter(Boolean);
    let fields = 0;
    let cards = 0;
    app.querySelectorAll('.card').forEach((el) => {
      const card = /** @type {HTMLElement} */ (el);
      const cardText = [
        card.dataset.title,
        card.classList.contains('auto') ? 'auto' : '',
        card.classList.contains('code-hidden') ? 'hidden' : '',
        card.classList.contains('title-only') ? 'code only' : '',
      ].join(' ');
      const cardHit = tokens.every((t) => cardText.includes(t));
      const sectionText = (el) => `${cardText} ${el.closest('.form-section')?.dataset.search || ''}`;
      let anyField = false;
      card.querySelectorAll('.field').forEach((f) => {
        const d = /** @type {HTMLElement} */ (f).dataset;
        const text = `${sectionText(f)} ${d.name} ${d.name?.replace(/_/g, ' ')} ${d.kind} ${d.value} ${d.flags}`;
        const hit = tokens.every((t) => text.includes(t));
        f.classList.toggle('filtered-out', !hit);
        if (hit) fields++;
        anyField ||= hit;
        highlight(f.querySelector('label'), tokens);
      });
      card.querySelectorAll('.md').forEach((md) => {
        md.classList.toggle('filtered-out', !tokens.every((t) => sectionText(md).includes(t)));
      });
      let anySection = false;
      for (const section of [...card.querySelectorAll('details.form-section')].reverse()) {
        const titleHit = tokens.every((t) => sectionText(section).includes(t));
        const childHit = section.querySelector('.field:not(.filtered-out), .form-section:not(.filtered-out)') !== null;
        const shown = titleHit || childHit;
        section.classList.toggle('filtered-out', !shown);
        section.open = !foldedSections.has(section.dataset.key) || (tokens.length > 0 && shown);
        anySection ||= shown;
      }
      const skip = controlsOnly && card.classList.contains('title-only');
      const shown = !skip && (cardHit || anyField || anySection);
      if (shown) cards++;
      card.classList.toggle('filtered-out', !shown);
      card.classList.toggle('filtering', tokens.length > 0 && !cardHit);
      highlight(card.querySelector('.title'), tokens);
      const chip = chipEl(card.dataset.cell || '');
      chip?.classList.toggle('dim', !shown);
      chip?.classList.toggle('filtered-out', skip);
    });
    const count = app.querySelector('.filter .count');
    if (count) {
      count.textContent = !tokens.length && !controlsOnly ? ''
        : cards === 0 ? 'No matches'
          : `${fields} field${fields === 1 ? '' : 's'} · ${cards} form${cards === 1 ? '' : 's'}`;
      count.classList.toggle('none', tokens.length > 0 && cards === 0);
    }
  }

  /** Wraps the matched words of an element's text in <mark>. */
  function highlight(el, tokens) {
    if (!el) return;
    if (!tokens.length && !el.firstElementChild) return;
    const text = el.dataset.text ?? el.textContent ?? '';
    el.dataset.text = text;
    const lower = text.toLowerCase();
    const marks = new Array(text.length).fill(false);
    for (const t of tokens) {
      for (let i = lower.indexOf(t); i >= 0 && t; i = lower.indexOf(t, i + t.length)) {
        for (let k = i; k < i + t.length; k++) marks[k] = true;
      }
    }
    if (!marks.includes(true)) {
      if (el.querySelector('mark')) el.textContent = text;
      return;
    }
    const parts = [];
    let start = 0;
    for (let i = 1; i <= text.length; i++) {
      if (i === text.length || marks[i] !== marks[start]) {
        const piece = text.slice(start, i);
        parts.push(marks[start] ? h('mark', {}, piece) : piece);
        start = i;
      }
    }
    el.replaceChildren(...parts);
  }

  function jumpToFirstMatch() {
    const field = /** @type {HTMLElement|null} */ (app.querySelector('.card:not(.filtered-out):not(.folded) .field:not(.filtered-out)'));
    if (field) {
      for (let section = field.closest('details.form-section'); section; section = section.parentElement?.closest('details.form-section')) {
        section.open = true;
      }
      field.scrollIntoView({ block: 'center', behavior: 'smooth' });
      /** @type {HTMLElement|null} */ (field.querySelector('.control input:not([type=color]), .control select'))?.focus({ preventScroll: true });
      field.classList.remove('flash');
      void field.offsetWidth;
      field.classList.add('flash');
      return;
    }
    const heading = app.querySelector('.card:not(.filtered-out):not(.folded) .form-section:not(.filtered-out) > summary');
    if (heading) {
      heading.scrollIntoView({ block: 'center', behavior: 'smooth' });
      heading.focus({ preventScroll: true });
      return;
    }
    const card = /** @type {HTMLElement|null} */ (app.querySelector('.card:not(.filtered-out)'));
    if (card) scrollToCard(card.dataset.cell || '', true);
  }

  // ---------------------------------------------------------------------------
  // Navigation, folding
  // ---------------------------------------------------------------------------

  function cardEl(uri) {
    return /** @type {HTMLElement|null} */ (app.querySelector(`.card[data-cell="${CSS.escape(uri)}"]`));
  }

  function scrollToCard(uri, flash) {
    const card = cardEl(uri);
    if (!card) return;
    const top = /** @type {HTMLElement|null} */ (app.querySelector('header.top'));
    const offset = top ? top.getBoundingClientRect().height : 0;
    const r = card.getBoundingClientRect();
    const visible = r.top >= offset && r.top < window.innerHeight - 40;
    chipEl(uri)?.scrollIntoView({ inline: 'nearest', block: 'nearest', behavior: 'smooth' });
    if (!visible || flash) card.scrollIntoView({ block: 'start', behavior: 'smooth' });
    if (flash) {
      card.classList.remove('flash');
      void card.offsetWidth;
      card.classList.add('flash');
    }
  }

  function runCommand(name) {
    if (name === 'foldAll' || name === 'unfoldAll') {
      app.querySelectorAll('.card:not(.title-only)').forEach((card) => {
        const uri = /** @type {HTMLElement} */ (card).dataset.cell || '';
        card.classList.toggle('folded', name === 'foldAll');
        if (name === 'foldAll') folded.add(uri); else folded.delete(uri);
      });
      updateToolbar();
      saveState();
    } else if (name === 'focusFilter') {
      openFilter();
    }
  }

  // ---------------------------------------------------------------------------
  // Tiny DOM helpers
  // ---------------------------------------------------------------------------

  function emptyState(iconName, title, text) {
    return h('div', { className: 'empty' }, h('div', { className: 'empty-icon' }, icon(iconName)), h('h3', {}, title), h('p', {}, text));
  }

  function tool(iconName, text, title, onclick) {
    return h('button', { className: text ? 'tool' : 'tool icon-only', 'aria-label': text || title, title, onclick }, icon(iconName), text ? h('span', {}, text) : '');
  }

  function icon(name) {
    return h('i', { className: `codicon codicon-${name}`, 'aria-hidden': 'true' });
  }

  /** h('div', { className: 'x', onclick }, child, 'text') */
  function h(tag, props = {}, ...children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k.startsWith('aria-') || k === 'role' || k === 'list') node.setAttribute(k, String(v));
      else /** @type {any} */ (node)[k] = v;
    }
    for (const c of children) if (c !== '' && c != null) node.append(c);
    return node;
  }
})();
