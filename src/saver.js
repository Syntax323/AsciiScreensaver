(async () => {
  const api = window.saverApi;
  const canvas = document.getElementById('c');
  const settings = await api.getSettings();
  await window.loadAsciiPlugins();                 // modes from the plugins folder
  // "static" = a monitor that stays plain black (Animate: main monitor only). Nothing is
  // rendered, so it costs next to nothing; the now-playing widget can still appear.
  const isStatic = new URLSearchParams(location.search).get('static') === '1';
  // Box load-in: the desktop snapshot breaks into boxes; the screensaver is held until they leave.
  const tr = settings.loadIn === 'boxes' ? await api.getTransition() : null;
  const saver = isStatic ? null : new AsciiSaver(canvas, tr ? { ...settings, skipRippleIn: true } : settings);
  if (saver) { if (tr) saver.pause(true); saver.start(); } else canvas.style.display = 'none';
  const startBoxes = (extra) => {
    const bt = new BoxTransition(document.body, {
      image: tr.image, mainCanvas: saver ? canvas : null, speed: tr.speed, correction: tr.correction,
      onFirstFrame: () => api.transitionReady(),   // the window is shown only now: no flash
      onReveal: () => { if (saver) saver.pause(false); },
      onDone: () => { if (saver) saver.afterFrame = null; },
      ...extra,
    });
    if (saver) saver.afterFrame = (drew) => bt.saverFrame(drew);
  };
  if (tr && tr.liveOut) {
    // live load-in: the overlay window does the first half over the running desktop; this
    // window takes over box-for-box (same layout) for the drop-away to the screensaver
    api.waitStartOut().then((layout) => startBoxes({ startAt: 'out', layout }));
  } else if (tr) startBoxes({});
  const nowPlaying = new NowPlaying(document.body, settings);
  api.onSettings((s) => { if (saver) saver.apply(s); nowPlaying.applySettings(s.look || s); });
  api.onMedia((m) => nowPlaying.update(m));
  // the widget follows the look of whatever is on screen (shuffle switches looks too)
  if (saver) setInterval(() => { if (saver.look) nowPlaying.applySettings({ ...saver.look }); }, 1000);

  // Exit animation (boxes): main asks for a picture of the screensaver as it is right now.
  window.__exitSnapshot = async () => {
    if (!saver) return null;
    const c = await saver.snapshot();
    return c ? c.toDataURL('image/jpeg', 0.92) : null;
  };
  let leaving = false;
  api.onSaverExiting(() => { leaving = true; document.documentElement.style.cursor = 'default'; document.body.style.cursor = 'default'; });

  // Exit on keys, clicks, wheel, or real mouse movement (ignore tiny jitter).
  const started = performance.now();
  let origin = null;
  const exit = () => { if (!leaving && performance.now() - started > 800) api.exitSaver(); };
  window.addEventListener('keydown', exit);
  window.addEventListener('mousedown', exit);
  window.addEventListener('wheel', exit);
  window.addEventListener('mousemove', (e) => {
    if (!origin) { origin = { x: e.screenX, y: e.screenY }; return; }
    if (Math.abs(e.screenX - origin.x) + Math.abs(e.screenY - origin.y) > 12) exit();
  });
})();
