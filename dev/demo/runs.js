// Scripted walkthrough using the extension's real webviews and example metadata.
(async () => {
  const steps = [
    ['Save while training', 'Run the demo classifier with three neighbors. Click Save run while the cell is running.', 'neighbors = 3', '.actions-bar button:nth-child(3)', 3],
    ['Wait for the save', 'Leave the notebook open. Once training finishes, Forms saves the detected objects and outputs.', 'Queued  →  Saved', '.actions-bar button:nth-child(3)', 2.8],
    ['Find your model', 'Open History and expand the saved run. Check the model name and its parameters.', 'classifier  ·  3 neighbors', '.heading', 2.8],
    ['Check the output', 'The classifier predicted “high” for 7. We’ll use that same input in a new kernel.', "classifier.predict([[7]])", '.preview', 3],
    ['Start fresh', 'Restart the test kernel and run an import cell. Choose Restore, select classifier and confirm.', 'import sklearn', '.actions .primary', 3.6],
    ['Predict again', 'Run only the prediction cell. The restored model gives the same answer without training again.', "Expected   ['high']\nRestored   ['high']", '.result', 3.6],
  ];
  window.demoDurations = steps.map(s => s[4]);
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
    items: [{ name: 'classifier', kind: 'KNeighborsClassifier', group: 'Models', format: 'zip', size: 2861 }],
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
    if (e.data.type === 'preview') post({ ...e.data, mime: 'text/plain', value: "Try this after restoring the model: classifier.predict([[7]])\n['high']" });
  });
  const stepsBar = steps.map(() => document.querySelector('nav').appendChild(document.createElement('span')));
  window.advanceDemo = async index => {
    document.querySelector('small').textContent = 'SAVED RUNS    /    0' + (index + 1) + ' OF 0' + steps.length;
    const [heading, text, caption, selector] = steps[index];
    document.querySelector('h1').textContent = heading;
    document.querySelector('p').textContent = text;
    document.querySelector('code').textContent = caption;
    stepsBar.forEach((s, i) => s.classList.toggle('active', i <= index));
    if (index === 0) {
      frame.style.height = '360px';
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
      frame.style.height = '355px';
      frame.srcdoc = `<!doctype html><style>
        body{background:#1f1f1f;color:#ddd;margin:28px;font:18px "Segoe UI",sans-serif}
        header{display:flex;justify-content:space-between;color:#c5c6ce}strong{color:#81d8bb}
        pre{font:22px/1.6 Consolas,monospace;margin:22px 0}section{border:1px solid #474747;
        background:#181818;border-radius:6px;padding:0 20px;margin-top:24px}
        span{color:#9cdcfe}b{color:#dcdcaa}i{color:#b5cea8;font-style:normal}.result{padding:10px 20px;border-radius:5px}
        </style><header>classifier.ipynb <strong>✓ Python kernel</strong></header>
        <section><pre><span>import</span> sklearn</pre></section>
        <section><pre><b>print</b>(<span>classifier</span>.<b>predict</b>([[<i>7</i>]]))</pre></section>
        <pre class="result">['high']</pre>`;
    }
    await sleep(index === 0 || index === 2 ? 600 : 220);
    for (const n of doc().querySelectorAll('[data-spot]')) n.style.removeProperty('outline');
    const target = doc().querySelector(selector);
    if (index === 3) target.scrollIntoView({block: 'center'});
    target.dataset.spot = 'true';
    target.style.outline = '2px solid #69caff';
    target.style.outlineOffset = index === 2 ? '-3px' : '2px';
  };
  await window.advanceDemo(0);
  document.title = 'ready';
})();
