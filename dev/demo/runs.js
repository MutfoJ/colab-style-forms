// Scripted walkthrough using the extension's real webviews and example metadata.
(async () => {
  const steps = [
    ['Save during a run', 'Click Save run while training. Keep the notebook open and let the cell finish.', 'Training a classifier', '.actions-bar button:nth-child(3)', 2.8],
    ['Leave it queued', 'The save uses your previous choices. Click Queued again to cancel.', 'Code + model + outputs', '.actions-bar button:nth-child(3)', 2.4],
    ['Browse History', 'Open a run to see its objects, parameters and plots. Give important runs a name.', 'classifier · 3 neighbors', '.heading', 2.8],
    ['Check the result', 'Preview the output and check the parameters before choosing a model.', 'neighbors = 3', '.preview', 3],
    ['Restore a model', 'Start a Python kernel. Select Restore, choose the saved objects and confirm.', 'classifier.predict([[7]])', '.actions .primary', 3.2],
    ['Share the paths', 'Choose All notebooks and click Copy paths. Paste the list into your AI chat.', '3 runs · 2 notebooks', '#paths', 2.3],
  ];
  window.demoDurations = steps.map(s => s[4]);
  window.demoDurations.push(1.4);
  const frame = document.querySelector('iframe');
  const doc = () => frame.contentDocument;
  const post = data => frame.contentWindow.postMessage(data, '*');
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
  const history = await fetch('../../src/runs/history.ts').then(r => r.text());
  const body = history.split('<body>')[1].split('<script nonce=')[0];
  const example = {
    id: 'a', notebook: 'classifier.ipynb', notebookId: 'n', title: 'Three neighbors',
    created: '2026-12-11T10:00:00Z', sourceBytes: 2700, warnings: [],
    params: [{ cell: 1, name: 'neighbors', value: '3' }],
    items: [{ name: 'classifier', kind: 'KNeighborsClassifier', group: 'Models', format: 'joblib', size: 590 }],
    outputs: [{ file: 'output-0.txt', cell: 1, mime: 'text/plain', size: 61 }],
  };
  const runs = [example,
    { ...example, id: 'b', title: 'Baseline', params: [{cell: 1, name: 'neighbors', value: '1'}] },
    { ...example, id: 'c', notebook: 'waves.ipynb', notebookId: 'w', title: 'Sine wave', items: [] }];
  const model = structuredClone(window.MODEL);
  model.notebookName = 'classifier.ipynb';
  model.cells = model.cells.filter(c => c.title.includes('Save a classifier'));
  model.cells[0].runningFor = 3200;
  model.activeUri = model.cells[0].uri;
  model.settings.fontSize = 16;
  const init = () => post({ type: 'runs', runs, notebook: example.notebook, notebookId: 'n' });
  window.addEventListener('message', e => {
    if (e.source !== frame.contentWindow) return;
    if (e.data.type === 'ready') post({ type: 'render', model });
    if (e.data.type === 'refresh') init();
    if (e.data.type === 'preview') post({ ...e.data, value: "Try this after restoring the model: classifier.predict([[7]])\n['high']" });
  });
  const stepsBar = steps.map(() => document.querySelector('nav').appendChild(document.createElement('span')));
  window.advanceDemo = async index => {
    if (index === steps.length) {
      post({ type: 'copied', count: 3 });
      await sleep(100);
      return;
    }
    const [heading, text, caption, selector] = steps[index];
    document.querySelector('h1').textContent = heading;
    document.querySelector('p').textContent = text;
    document.querySelector('code').textContent = caption;
    stepsBar.forEach((s, i) => s.classList.toggle('active', i <= index));
    if (index === 0) {
      frame.style.height = '295px';
      frame.src = 'panel-frame.html';
    }
    if (index === 1) {
      model.cells[0].runningFor = 6050;
      post({type: 'render', model: { ...model, runs: { queued: true } }});
    }
    if (index === 2) {
      frame.style.removeProperty('height');
      frame.srcdoc = `<!doctype html><link rel="stylesheet" href="vscode-dark.css">
        <link rel="stylesheet" href="../../media/history.css"><link rel="stylesheet" href="../../media/codicons/codicon.css">
        <style>html {background:#1f1f1f;color:#ddd;font:16px 'Segoe UI', sans-serif}
        header { padding-top:14px } .detail{padding:7px 0}</style>
        <body>${body}<script>window.acquireVsCodeApi=()=>({postMessage:m=>parent.postMessage(m,'*')})<\/script>
        <script src="../../media/history.js"><\/script>`;
    }
    if (index === 3 || index === 4) doc().querySelector('.heading').click();
    if (index === 5) {
      doc().querySelector('#scope').value = 'all';
      doc().querySelector('#scope').onchange();
    }
    await sleep(index === 0 || index === 2 ? 600 : 220);
    for (const n of doc().querySelectorAll('[data-spot]')) n.style.removeProperty('outline');
    const target = doc().querySelector(selector);
    target.dataset.spot = 'true';
    target.style.outline = '2px solid #69caff';
    target.style.outlineOffset = index === 2 ? '-3px' : '2px';
  };
  await window.advanceDemo(0);
  document.title = 'ready';
})();
