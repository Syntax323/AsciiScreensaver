(async () => {
  const api = window.saverApi;
  const canvas = document.getElementById('c');
  const settings = await api.getSettings();
  // "static" = a monitor that stays plain black (Animate: main monitor only). Nothing is
  // rendered, so it costs next to nothing; the now-playing widget can still appear.
  const isStatic = new URLSearchParams(location.search).get('static') === '1';
  const saver = isStatic ? null : new AsciiSaver(canvas, settings);
  if (saver) saver.start(); else canvas.style.display = 'none';
  const nowPlaying = new NowPlaying(document.body, settings);
  api.onSettings((s) => { if (saver) saver.apply(s); nowPlaying.applySettings(s.look || s); });
  api.onMedia((m) => nowPlaying.update(m));
  // the widget follows the look of whatever is on screen (shuffle switches looks too)
  if (saver) setInterval(() => { if (saver.look) nowPlaying.applySettings({ ...saver.look }); }, 1000);

  // Exit on keys, clicks, wheel, or real mouse movement (ignore tiny jitter).
  const started = performance.now();
  let origin = null;
  const exit = () => { if (performance.now() - started > 800) api.exitSaver(); };
  window.addEventListener('keydown', exit);
  window.addEventListener('mousedown', exit);
  window.addEventListener('wheel', exit);
  window.addEventListener('mousemove', (e) => {
    if (!origin) { origin = { x: e.screenX, y: e.screenY }; return; }
    if (Math.abs(e.screenX - origin.x) + Math.abs(e.screenY - origin.y) > 12) exit();
  });
})();
