/*
 * Exit animation (Boxes). This window is transparent and sits over one monitor, above the
 * screensaver: the 12 boxes build up over the running screensaver from a picture of it,
 * glitch, the screensaver closes behind them, and they drop away to reveal the desktop.
 */
(async () => {
  const api = window.saverApi;
  let goNow = false, bt = null;
  api.onExitGo(() => { goNow = true; if (bt) bt.go(); });   // listen first: the signal can't be missed
  const info = await api.getExitInfo();
  if (!info) return;
  // the window starts small and is then sized to the monitor: lay the boxes out at full size
  const t0 = performance.now();
  while ((innerWidth !== info.width || innerHeight !== info.height) && performance.now() - t0 < 1500)
    await new Promise((r) => setTimeout(r, 30));
  bt = new BoxTransition(document.body, {
    image: info.image, clearOutside: true, keepImage: true, waitForGo: true, shape: info.shape,
    speed: info.speed || 1,
    onFirstFrame: () => api.exitReady(),
    onCovered: () => api.exitCovered(),
    onDone: () => api.exitDone(),
  });
  if (goNow) bt.go();
})();
