/*
 * Loads the plugins from the plugins folder (see plugin-template/README.md). Each plugin is
 * a script that calls window.AsciiSaverAPI.registerScene(...) to add a mode. A plugin that
 * throws or registers badly is skipped; the rest still load.
 */
window.loadAsciiPlugins = async () => {
  const api = window.saverApi, A = window.AsciiSaverAPI;
  if (!api || !api.getPlugins || !A) return [];
  let list = [];
  try { list = await api.getPlugins(); } catch (e) { console.error('ASCII Saver: could not list plugins:', e && e.message); }
  const onError = (ev) => {
    if (A._loading && ev.filename && ev.filename === A._loading.url) A.errors.push(`${A._loading.name}: ${ev.message}`);
  };
  window.addEventListener('error', onError);
  for (const p of list) {
    A._loading = p;
    await new Promise((done) => {
      const s = document.createElement('script');
      s.src = p.url;
      s.onload = done;
      s.onerror = () => { A.errors.push(`${p.name}: could not be read`); done(); };
      document.head.appendChild(s);
    });
    A._loading = null;
  }
  window.removeEventListener('error', onError);
  return list;
};
