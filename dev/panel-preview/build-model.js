// Builds a panel model from a notebook with the compiled core (the same code the extension
// uses), so dev/panel-preview/index.html shows what VS Code would show.
//   npm run preview:model   then serve the folder and open /dev/panel-preview/index.html
const fs = require('fs');
const path = require('path');
const [root, notebookPath, outFile] = process.argv.slice(2);
const core = (m) => require(path.resolve(root, 'out', 'core', m));
const { parseForm, hasForm } = core('parser');
const { buildFormContent } = core('formModel');
const { renderMath } = core('math');

const nb = JSON.parse(fs.readFileSync(notebookPath, 'utf8'));
const source = (c) => (Array.isArray(c.source) ? c.source.join('') : c.source);
const cells = [];
nb.cells.forEach((c, index) => {
  if (c.cell_type !== 'code') return;
  const spec = parseForm(source(c));
  if (!hasForm(spec)) return;
  const uri = `cell:${index}`;
  const content = buildFormContent(spec, uri, { math: renderMath });
  // Fake run states so every look can be checked: done, failed, and one still running.
  const order = c.execution_count ?? undefined;
  const failed = /Validation/.test(content.title || '');
  const running = /Training hyperparameters/.test(content.title || '');
  cells.push({
    uri,
    index,
    title: content.title || `Cell ${index + 1}`,
    hasTitle: content.hasTitle,
    runAuto: content.runAuto,
    titleOnly: content.titleOnly,
    items: content.items,
    formOnly: (c.metadata || {}).cellView === 'form',
    exec: running ? { order: 7 } : order !== undefined ? { order, success: !failed, duration: failed ? 12 : 40 + index * 137 } : undefined,
    runningFor: running ? 83400 : undefined,
  });
});

const model = {
  notebook: 'file:///' + path.basename(notebookPath),
  notebookName: path.basename(notebookPath),
  cells,
  activeUri: cells[2] && cells[2].uri,
  settings: {
    followSelection: true, revealCellOnFocus: true, density: process.env.DENSITY || 'comfortable',
    titleSize: 'medium', fontSize: 0, layout: 'auto', accentColor: '', cardColors: true,
  },
};
fs.writeFileSync(outFile, 'window.MODEL = ' + JSON.stringify(model, null, 1) + ';\n');
console.log('cells:', cells.length);
