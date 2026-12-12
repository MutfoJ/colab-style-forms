// Demo scene driver. ?step=N replays the first N actions, then settles, so a headless
// browser can screenshot each frame. ?list=1 prints the frame durations (seconds) as JSON.
(function () {
  const params = new URLSearchParams(location.search);
  const step = Number(params.get('step') || 0);
  const stages = [
    [0, 'Drag the amplitude slider to update the code and plot'],
    [16, 'Change the frequency, then choose a square wave'],
    [19, 'Search across cells for a field or value'],
    [25, 'Hide the code and keep the controls in view'],
  ];

  // ------------------------------------------------------------------ script
  const frames = []; // { act, dur }
  const add = (act, dur) => frames.push({ act, dur });
  add(null, 1.5);
  for (let a = 11; a <= 25; a++) add(() => slider('amplitude', a / 10), a === 25 ? 0.9 : 0.08);
  add(() => slider('frequency', 3), 0.65);
  add(() => slider('frequency', 4), 0.9);
  add(() => select('wave', 'square'), 1.6);
  add(() => filter(''), 0.7);
  for (const t of ['c', 'co', 'col', 'colo', 'color']) add(() => filter(t), t === 'color' ? 1.8 : 0.14);
  add(() => closeFilter(), 0.6);
  add(() => eye(), 2.4);

  if (params.has('list')) {
    document.body.innerHTML = `<pre id="frames">${JSON.stringify(frames.map((f) => f.dur))}</pre>`;
    return;
  }

  // ------------------------------------------------------------------ state
  const model = structuredClone(window.MODEL);
  const live = model.cells.find((c) => c.title.includes('Live wave'));
  for (const c of model.cells) delete c.runningFor;
  model.activeUri = live.uri;
  const state = {
    amplitude: 1.0, frequency: 2, phase: 0.0, noise: 0.1, wave: 'sine', line_color: '#6366f1', show_grid: true,
    hidden: false, order: 4, edited: '',
  };

  const panel = /** @type {HTMLIFrameElement} */ (document.getElementById('panel'));
  const doc = () => panel.contentDocument;
  const card = () => doc().querySelector(`.card[data-cell="${CSS.escape(live.uri)}"]`);
  const field = (name) => card().querySelector(`.field[data-name="${name}"]`);

  function sendModel() {
    live.formOnly = state.hidden;
    live.exec = { order: state.order, success: true, duration: 310 + (state.order % 5) * 37 };
    for (const item of live.items) if (item.kind === 'param' && item.name in state) item.value = state[item.name];
    panel.contentWindow.postMessage({ type: 'render', model: structuredClone(model) }, '*');
  }

  window.addEventListener('message', (e) => {
    if (e.source !== panel.contentWindow) return;
    const m = e.data;
    if (m.type === 'ready') sendModel();
    if (m.type === 'set' && m.name in state) {
      const v = m.value !== undefined ? m.value : m.text;
      state[m.name] = typeof state[m.name] === 'number' ? Number(v) : v;
      state.edited = m.name;
      state.order++; // run: "auto" re-runs the cell
      sendModel();
      drawNotebook();
    }
    if (m.type === 'toggleCode') {
      state.hidden = !state.hidden;
      state.edited = '';
      sendModel();
      drawNotebook();
    }
  });

  // ------------------------------------------------------------------ actions
  function slider(name, v) {
    const range = field(name).querySelector('input[type=range]');
    range.value = String(v);
    range.dispatchEvent(new Event('input'));
    range.dispatchEvent(new Event('change'));
  }

  function select(name, label) {
    const sel = field(name).querySelector('select');
    sel.value = [...sel.options].find((o) => o.textContent === label).value;
    sel.dispatchEvent(new Event('change'));
  }

  function filter(text) {
    const d = doc();
    if (d.querySelector('.filter').hidden) d.querySelector('.filter-toggle').click();
    const input = d.querySelector('.filter input');
    input.value = text;
    input.dispatchEvent(new Event('input'));
  }

  function closeFilter() {
    const input = doc().querySelector('.filter input');
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    input.blur();
  }

  function eye() {
    card().querySelector('.eye').click();
  }

  /** Keeps the Live wave card right under the panel's sticky header. */
  function pin() {
    const header = doc().querySelector('header.top');
    const top = card().getBoundingClientRect().top + panel.contentWindow.scrollY - header.offsetHeight - 14;
    panel.contentWindow.scrollTo({ top, behavior: 'instant' });
  }

  // ------------------------------------------------------------------ notebook (left)
  const py = (name) => {
    const v = state[name];
    if (typeof v === 'boolean') return v ? 'True' : 'False';
    if (typeof v === 'string') return `"${v}"`;
    if (name === 'frequency' || name === 'noise') return String(v);
    return Number(v).toFixed(1); // Python floats keep their ".0"
  };

  function codeLines() {
    return [
      '# @title 🌊 Live wave explorer { run: "auto" }',
      '# @markdown Drag a slider: the cell **re-runs by itself** and the plot updates.',
      ['amplitude', `amplitude = ${py('amplitude')}  # @param {type:"slider", min:0.1, max:3, step:0.1}`],
      ['frequency', `frequency = ${py('frequency')}  # @param {type:"slider", min:1, max:10, step:1}`],
      ['phase', `phase = ${py('phase')}  # @param {type:"slider", min:0, max:6.2, step:0.2}`],
      ['noise', `noise = ${py('noise')}  # @param {type:"slider", min:0, max:1, step:0.05}`],
      ['wave', `wave = ${py('wave')}  # @param ["sine", "square", "sawtooth", "triangle"]`],
      ['line_color', `line_color = ${py('line_color')}  # @param {type:"string"}`],
      ['show_grid', `show_grid = ${py('show_grid')}  # @param {type:"boolean"}`],
      '',
      'import numpy as np',
      'import matplotlib.pyplot as plt',
    ];
  }

  function drawNotebook() {
    const nb = document.getElementById('notebook');
    const lines = codeLines()
      .map((l) => {
        const [name, text] = Array.isArray(l) ? l : ['', l];
        return `<span class="ln${name && name === state.edited ? ' edited' : ''}">${highlight(text) || ' '}</span>`;
      })
      .join('');
    const plot = `plots/${state.wave}_a${state.amplitude.toFixed(1)}_f${state.frequency}.png`;
    const chips = ['amplitude', 'frequency', 'wave']
      .map((n) => `<span class="chip">${n}: ${String(state[n])}</span>`).join('');
    const input = state.hidden
      ? '<div class="collapsed-code">⋯</div>'
      : `<div class="code">${lines}<span class="ln muted-more">…</span></div>`;
    const bar = state.hidden
      ? `<span><i class="codicon codicon-symbol-parameter"></i> 🌊 Live wave explorer</span>${chips}<span>+4 more</span>
         <span class="right"><i class="codicon codicon-eye-closed"></i> Show code</span>`
      : `<span><i class="codicon codicon-symbol-parameter"></i> 🌊 Live wave explorer · 7 params</span>
         <span class="right"><i class="codicon codicon-eye"></i> Hide code &nbsp; <i class="codicon codicon-check ok"></i> 0.4s</span>`;
    nb.innerHTML = `
      <div class="cell selected">
        <div class="gutter">[${state.order}]</div>
        <div class="body">${input}<div class="cellbar">${bar}</div><div class="output"><img src="${plot}" alt=""></div></div>
      </div>`;
  }

  function esc(s) {
    return s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);
  }

  function highlight(line) {
    // Split code / comment at the first # outside a string.
    let q = '';
    let cut = line.length;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === q) q = ''; } else if (ch === '"' || ch === "'") q = ch; else if (ch === '#') { cut = i; break; }
    }
    const code = line.slice(0, cut);
    const com = line.slice(cut);
    const kw = /^(import|as|from|for|in|if|else|def|return|True|False|None)$/;
    const html = code.replace(/("[^"]*"|'[^']*'|\b\d+(?:\.\d+)?\b|[A-Za-z_][A-Za-z0-9_]*|[^"'A-Za-z0-9_]+)/g, (t, _x, off) => {
      if (/^["']/.test(t)) return `<span class="tok-str">${esc(t)}</span>`;
      if (/^\d/.test(t)) return `<span class="tok-num">${t}</span>`;
      if (kw.test(t)) return `<span class="tok-kw">${t}</span>`;
      if (/^[A-Za-z_]/.test(t) && off === 0 && /^\s*=/.test(code.slice(t.length))) return `<span class="tok-name">${t}</span>`;
      return esc(t);
    });
    return html + (com ? `<span class="tok-com">${esc(com)}</span>` : '');
  }

  // ------------------------------------------------------------------ run
  drawNotebook();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  window.demoDurations = frames.map(f => f.dur);
  window.advanceDemo = async i => {
    if (i) frames[i].act();
    await sleep(110);
    pin();
    document.getElementById('hint').textContent = stages.filter(([index]) => i >= index).at(-1)[1];
    doc().querySelectorAll('.demo-highlight').forEach(el => {
      el.classList.remove('demo-highlight');
      el.style.removeProperty('outline');
    });
    const focus = i < 16 ? field('amplitude') : i < 18 ? field('frequency') :
      i === 18 ? field('wave') : i < 25 ? doc().querySelector('.filter') : card().querySelector('.eye');
    focus.classList.add('demo-highlight');
    focus.style.outline = '2px solid #67ccff';
    focus.style.outlineOffset = '3px';
    await document.querySelector('.output img').decode();
  };
  panel.addEventListener('load', async () => {
    await sleep(700);
    for (let i = 0; i <= Math.min(step, frames.length - 1); i++) await window.advanceDemo(i);
    document.title = 'ready';
  });
})();
