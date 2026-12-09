
(function () {
  'use strict';
  const version = '__APP_REVISION__';
  const panel = document.getElementById('offline-install');
  const label = document.getElementById('offline-state');
  const hint = document.getElementById('offline-help');
  const again = document.getElementById('offline-retry');
  const standalone = navigator.standalone === true || matchMedia('(display-mode: standalone)').matches;
  let timer;
  let generation = 0;
  let verified = false;
  let notice;
  function show(title, detail, action) {
    label.textContent = title;
    hint.textContent = detail;
    again.hidden = !action;
    again.textContent = action === 'reload' ? 'Open updated app' : 'Check again';
    notice = action;
  }
  function failed() {
    if (verified) return;
    show('Offline copy pending', 'You can scan now. To save the app for offline use, reopen this link online in Safari.', 'retry');
  }
  function inspect(worker, repair = false) {
    if (!worker || worker !== navigator.serviceWorker.controller) return;
    const serial = generation;
    const channel = new MessageChannel();
    const closeTimer = setTimeout(() => channel.port1.close(), repair ? 30000 : 4000);
    channel.port1.onmessage = event => {
      clearTimeout(closeTimer);
      channel.port1.close();
      if (serial !== generation || worker !== navigator.serviceWorker.controller ||
          event.data?.type !== 'CJ_OFFLINE_CHECK') return;
      if (!event.data.complete) { failed(); return; }
      if (event.data.revision !== version) {
        verified = false;
        panel.dataset.ready = 'false';
        clearTimeout(timer);
        show('App update available', 'Finish your current scan, then open the updated app.', 'reload');
        return;
      }
      verified = true;
      clearTimeout(timer);
      panel.dataset.ready = 'true';
      if (standalone) {
        show('Ready offline', 'This icon can reopen the scanner without internet.');
      } else {
        show('Offline copy ready in this tab', 'For a Home Screen icon, use Safari’s Share menu and choose Add to Home Screen. Open the icon once while online.');
      }
    };
    try { worker.postMessage({type: repair ? 'CJ_OFFLINE_REPAIR' : 'CJ_OFFLINE_CHECK'}, [channel.port2]); }
    catch { clearTimeout(closeTimer); channel.port1.close(); }
  }
  function watch(worker) {
    if (!worker) return;
    const changed = () => {
      if (worker.state === 'activated') inspect(navigator.serviceWorker.controller);
      if (worker.state === 'redundant') failed();
    };
    worker.addEventListener('statechange', changed);
    changed();
  }
  async function start(repair = false) {
    generation++;
    verified = false;
    panel.dataset.ready = 'false';
    show('Saving offline copy…', 'You can choose your screenshots now.');
    clearTimeout(timer);
    timer = setTimeout(failed, 30000);
    inspect(navigator.serviceWorker.controller, repair);
    try {
      const reg = await navigator.serviceWorker.register('./sw.js', {scope: './', updateViaCache: 'none'});
      watch(reg.installing);
      watch(reg.waiting);
      reg.addEventListener('updatefound', () => watch(reg.installing));
      if (reg.active) inspect(navigator.serviceWorker.controller);
    } catch { if (!navigator.serviceWorker.controller) failed(); }
  }
  again.addEventListener('click', () => notice === 'reload' ? location.reload() : start(true));
  if (!window.isSecureContext || !('serviceWorker' in navigator)) {
    show('Online scanner', 'To save an offline copy, open this link in Safari.');
    return;
  }
  navigator.serviceWorker.addEventListener('controllerchange', () => inspect(navigator.serviceWorker.controller));
  window.addEventListener('online', () => { if (!verified) start(true); });
  start();
})();

