(() => {
  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const post = (type, id, file) => vscode.postMessage({ type, id, file });
  let runs = [], notebook, notebookId, skipped = 0, page = 30;
  const expanded = new Set();
  let feedback;

  function node(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }

  function button(action, id, icon, label, title = label) {
    const b = node('button');
    b.title = title;
    b.setAttribute('aria-label', title);
    b.append(node('i', 'codicon codicon-' + icon), label);
    b.onclick = () => post(action, id);
    return b;
  }

  function size(bytes) {
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let i = 0;
    while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++; }
    return Number(bytes.toFixed(1)) + ' ' + units[i];
  }

  const total = r => [...r.items, ...r.outputs].reduce((n, a) => n + a.size, r.sourceBytes);
  const detail = (r, label) => {
    const group = node('section', 'detail');
    group.append(node('h3', '', label));
    r.append(group);
    return group;
  };

  function showDetails(run, body) {
    if (run.items.length) {
      const group = detail(body, 'Saved objects');
      for (const a of run.items) {
        const row = node('div', 'object');
        row.append(node('code', '', a.name), node('span', '', a.kind),
          node('span', 'muted', a.format + ' · ' + size(a.size)));
        group.append(row);
      }
    }
    if (run.params.length) {
      const group = detail(body, 'Parameters');
      const list = node('div', 'params');
      for (const p of run.params) {
        const entry = node('code', '', p.name + ' = ' + p.value);
        entry.title = 'Cell ' + p.cell + ' · ' + entry.textContent;
        list.append(entry);
      }
      group.append(list);
    }
    if (run.outputs.length) {
      const group = detail(body, 'Outputs');
      const select = node('select');
      select.setAttribute('aria-label', 'Preview output');
      for (const o of run.outputs) {
        const option = node('option', '', 'Cell ' + o.cell + ' · ' + o.file + ' · ' + size(o.size));
        option.value = o.file;
        select.append(option);
      }
      const preview = node('div', 'preview');
      preview.id = 'preview-' + run.id;
      const load = () => {
        preview.dataset.file = select.value;
        const output = run.outputs[select.selectedIndex];
        if (output.size > 8 * 1024 ** 2) {
          preview.replaceChildren(node('span', 'muted', 'Open the folder to view this large output.'));
        } else {
          preview.textContent = 'Loading…';
          post('preview', run.id, output.file);
        }
      };
      select.value = (run.outputs.find(o => o.mime.startsWith('image/')) || run.outputs.find(o => o.mime === 'text/html') || run.outputs[0]).file;
      select.onchange = load;
      group.append(select, preview);
      load();
    }
    const footer = node('div', 'line footer');
    footer.append(button('folder', run.id, 'folder-opened', 'Folder'),
      button('rename', run.id, run.auto ? 'pin' : 'edit', run.auto ? 'Name & keep' : 'Rename'),
      button('delete', run.id, 'trash', '', 'Move run to trash'));
    body.append(footer);
  }

  function card(run) {
    const article = node('article');
    article.id = 'run-' + run.id;
    const toggle = node('button', 'heading');
    const text = node('div', 'title');
    text.append(node('h2', '', run.title));
    const meta = [run.notebook, size(total(run))];
    if (run.shared) meta.push('Shared with you');
    if (!/^(Auto-save|Checkpoint|Partial run|Run) · /.test(run.title)) meta.push(new Date(run.created).toLocaleString());
    text.append(node('span', 'muted', meta.join(' · ')));
    const arrow = node('i', 'codicon');
    toggle.append(node('i', 'type codicon codicon-' + (run.auto ? 'sync' : run.shared ? 'cloud-download' : 'bookmark')), text, arrow);
    const tags = node('div', 'tags');
    const models = run.items.filter(i => i.group === 'Models');
    models.slice(0, 3).forEach(i => tags.append(node('span', 'model', i.name + ' · ' + i.kind)));
    if (run.items.length > Math.min(3, models.length)) tags.append(node('span', '', run.items.length + ' objects'));
    if (run.outputs.length) tags.append(node('span', '', run.outputs.length + (run.outputs.length === 1 ? ' output' : ' outputs')));
    if (!run.items.length) tags.prepend(node('span', '', 'Notebook snapshot'));
    const actions = node('div', 'line actions');
    if (run.items.length && notebook) {
      const restore = button('restore', run.id, 'debug-restart', 'Restore', 'Choose objects to restore into ' + notebook);
      restore.className = 'primary';
      actions.append(restore);
    }
    actions.append(button('share', run.id, 'share', 'Share', 'Create a zip with the results, notebook and saved objects to send to someone'),
      button('open', run.id, 'notebook', 'Open copy', 'Open an editable notebook copy'),
      button('copy', run.id, 'copy', 'Copy path', 'Copy manifest path for an AI assistant'));
    article.append(toggle, tags);
    for (const warning of run.warnings) article.append(node('p', 'warning', warning));
    const body = node('div', 'details');
    article.append(actions, body);
    const update = () => {
      body.hidden = !expanded.has(run.id);
      arrow.className = 'codicon codicon-chevron-' + (body.hidden ? 'right' : 'down');
      toggle.setAttribute('aria-expanded', String(!body.hidden));
      body.replaceChildren();
      if (!body.hidden) showDetails(run, body);
    };
    toggle.onclick = () => {
      if (expanded.has(run.id)) expanded.delete(run.id); else expanded.add(run.id);
      update();
    };
    update();
    return article;
  }

  function render() {
    const q = $('search').value.toLowerCase().trim();
    const scope = $('scope').value;
    const filtered = runs.filter(r => (scope === 'all' || (scope === 'this' ? notebookId : scope) === r.notebookId)
      && (!q || [r.title, r.notebook, ...r.items.map(a => a.name + ' ' + a.kind),
        ...r.params.map(p => p.name + ' ' + p.value)].join(' ').toLowerCase().includes(q)));
    $('total').textContent = filtered.length + (filtered.length === 1 ? ' run' : ' runs') + ' · '
      + size(filtered.reduce((n, r) => n + total(r), 0)) + (skipped ? ' · ' + skipped + ' unreadable' : '');
    $('paths').disabled = !filtered.length;
    $('paths').onclick = () => vscode.postMessage({ type: 'paths', ids: filtered.map(r => r.id) });
    const list = $('runs');
    list.replaceChildren(...filtered.slice(0, page).map(card));
    if (filtered.length > page) {
      const more = node('button', '', 'Show more');
      more.onclick = () => { page += 30; render(); };
      list.append(more);
    }
    if (!filtered.length) {
      const empty = node('div', 'empty');
      empty.append(node('i', 'codicon codicon-history'), node('h2', '', q ? 'No matching runs' : 'Keep a result you can return to'),
        node('p', '', q ? 'Try another model or parameter.' : 'Save your code, plots and selected Python objects. Restore them here or copy the manifest path for your AI assistant.'));
      if (runs.length && $('scope').value === 'this') {
        const all = node('button', '', 'Show all notebooks');
        all.onclick = () => { $('scope').value = 'all'; render(); };
        empty.append(all);
      }
      list.append(empty);
    }
  }

  window.addEventListener('message', ({ data: m }) => {
    if (m.type === 'copied') {
      clearTimeout(feedback);
      $('paths').textContent = '✓ Copied ' + m.count;
      feedback = setTimeout(() => $('paths').replaceChildren(node('i', 'codicon codicon-copy'), 'Copy paths'), 2400);
      return;
    }
    if (m.type === 'reveal') {
      const run = runs.find(r => r.id === m.id);
      if (!run) return;
      $('search').value = '';
      if (run.notebookId !== notebookId) $('scope').value = 'all';
      page = runs.length;
      render();
      document.getElementById('run-' + run.id)?.scrollIntoView({ block: 'center' });
      return;
    }
    if (m.type === 'preview') {
      const box = $('preview-' + m.id);
      if (!box || box.dataset.file !== m.file) return;
      if (m.file.endsWith('.txt')) box.replaceChildren(node('pre', '', m.value));
      else if (m.file.endsWith('.html')) box.innerHTML = m.value; // Already reduced to a plain table
      else {
        const img = node('img');
        img.alt = 'Saved output';
        img.src = m.value;
        box.replaceChildren(img);
      }
      return;
    }
    const changed = notebook !== m.notebook || notebookId !== m.notebookId;
    notebook = m.notebook;
    notebookId = m.notebookId;
    $('notebook').textContent = notebook || 'Select a notebook to restore';
    $('save').querySelector('span').textContent = m.queued ? 'Cancel queued save' : 'Save run';
    $('save').querySelector('i').className = 'codicon codicon-' + (m.queued ? 'clock' : 'save');
    for (const id of ['save', 'auto', 'loop']) $(id).disabled = !notebook;
    $('auto').setAttribute('aria-checked', String(m.auto));
    if (!notebook) $('scope').value = 'all';
    if (m.type === 'runs') { runs = m.runs; skipped = m.skipped; }
    if (m.type === 'runs' || changed) {
      const previous = $('scope').value;
      const options = new Map();
      for (const r of runs) {
        if (r.notebookId !== notebookId && !options.has(r.notebookId)) options.set(r.notebookId, r.notebook);
      }
      $('scope').replaceChildren(new Option('This notebook', 'this'), new Option('All notebooks', 'all'));
      for (const [id, name] of options) $('scope').append(new Option(name, id));
      $('scope').value = previous === 'all' || options.has(previous) ? previous : 'this';
      render();
    }
  });
  for (const id of ['auto', 'load', 'loop', 'refresh', 'save']) $(id).onclick = () => post(id);
  $('search').oninput = $('scope').onchange = () => { page = 30; render(); };
  post('refresh');
})();
