// Host for shot.html: sends the showcase model to the panel iframe and sets up each still.
(function () {
  const shot = new URLSearchParams(location.search).get('shot') || 'overview';
  const panel = document.getElementById('panel');
  const model = structuredClone(window.MODEL);
  model.settings.followSelection = false;
  const find = (t) => model.cells.find((c) => c.title.includes(t));

  if (shot === 'latex') {
    model.cells = model.cells.filter(c => !c.title.includes('Save a classifier'));
    const training = find('Training');
    delete training.runningFor;
    training.exec = { order: 3, success: true, duration: 412 };
    const slow = find('Slow job');
    slow.exec = { order: 9 };
    slow.runningFor = 5300;
    model.activeUri = find('Damped').uri;
  } else {
    model.activeUri = find('Training').uri;
  }

  window.addEventListener('message', (e) => {
    if (e.source !== panel.contentWindow || e.data.type !== 'ready') return;
    panel.contentWindow.postMessage({ type: 'render', model }, '*');
    setTimeout(setup, 400);
  });

  function setup() {
    const doc = panel.contentDocument;
    const win = panel.contentWindow;
    if (shot === 'filter') {
      doc.querySelector('.filter-toggle').click();
      const input = doc.querySelector('.filter input');
      input.value = 'color';
      input.dispatchEvent(new Event('input'));
    }
    if (shot === 'latex') {
      const card = [...doc.querySelectorAll('.card')].find((c) => c.dataset.title.includes('damped'));
      const header = doc.querySelector('header.top');
      win.scrollTo({ top: card.getBoundingClientRect().top + win.scrollY - header.offsetHeight - 14, behavior: 'instant' });
    }
    document.title = 'ready';
  }
})();
