(async () => {
  const api = window.saverApi;
  const $ = (id) => document.getElementById(id);
  // modes: video, then every registered procedural (built-in first, then plugins), then shuffle
  const plugins = await window.loadAsciiPlugins();
  const MODES = [
    ['video', 'Video', 'your clips in ASCII'],
    ...AsciiSaverAPI.scenes().map((d) => [d.id, d.name, d.description, d.plugin]),
    ['shuffle', 'Shuffle', 'rotate procedurals'],
  ];

  let s = await api.getSettings();

  // Collapsible sections: each heading folds everything up to the next heading.
  // The test button and its hint stay outside, always visible. Folded state is saved.
  const folded = new Set(s.collapsed || []);
  const makeFoldable = (container) => {
    let body = null;
    for (const node of [...container.children]) {
      if (node.id === 'test') break;
      if (node.tagName === 'H2') {
        const key = node.textContent.replace('//', '').split('·')[0].trim();
        node.dataset.sec = key;
        node.classList.add('fold');
        const own = body = document.createElement('div');    // this heading's own body (not the loop variable)
        own.className = 'secBody';
        node.after(own);
        const apply = () => { node.classList.toggle('closed', folded.has(key)); own.classList.toggle('closed', folded.has(key)); };
        node.onclick = () => {
          folded.has(key) ? folded.delete(key) : folded.add(key);
          apply();
          api.setSettings({ collapsed: [...folded] });
        };
        apply();
      } else if (body) body.appendChild(node);
    }
  };
  makeFoldable($('videoBox'));
  makeFoldable($('optBox'));
  makeFoldable(document.querySelector('.controls'));
  const saver = new AsciiSaver($('preview'), s);
  saver.start();

  // mode buttons
  const modesEl = $('modes');
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  for (const [key, name, desc, plugin] of MODES) {
    const b = document.createElement('button');
    b.dataset.val = key;
    b.innerHTML = `${esc(name)}${plugin ? '<span class="tag">plugin</span>' : ''}<small>${esc(desc || '')}</small>`;
    if (plugin) b.title = `From the plugins folder: ${plugin}`;
    b.onclick = () => set({ mode: key });
    modesEl.appendChild(b);
  }
  // plugins
  $('openPlugins').onclick = () => api.openPluginsFolder();
  $('reloadPlugins').onclick = () => location.reload();
  const nPlug = AsciiSaverAPI.scenes().filter((d) => d.plugin).length;
  $('pluginInfo').textContent = plugins.length
    ? `${nPlug} plugin mode${nPlug === 1 ? '' : 's'} from ${plugins.length} file${plugins.length === 1 ? '' : 's'}`
    : 'no plugins yet: the folder has a template to start from';
  if (AsciiSaverAPI.errors.length) {
    $('pluginErrors').textContent = 'Some plugins could not load:\n' + AsciiSaverAPI.errors.join('\n');
    $('pluginErrors').classList.remove('hidden');
  }
  // segmented buttons
  document.querySelectorAll('.seg').forEach((seg) => {
    seg.querySelectorAll('button[data-val]').forEach((b) => { b.onclick = () => set({ [seg.dataset.key]: ['fps', 'loadInSpeed', 'exitSpeed', 'renderScale', 'rippleSpeed', 'videoSpeed', 'startSpeed'].includes(seg.dataset.key) ? +b.dataset.val
      : ['liveBoxes', 'exitAnim'].includes(seg.dataset.key) ? b.dataset.val === 'true' : b.dataset.val }); });
  });
  // sliders / inputs
  $('fontSize').oninput = (e) => set({ fontSize: +e.target.value });
  $('fps').oninput = (e) => set({ fps: +e.target.value });
  $('contrast').oninput = (e) => set({ contrast: +e.target.value });
  $('shuffleMinutes').oninput = (e) => set({ shuffleMinutes: +e.target.value });
  $('timeoutMinutes').onchange = (e) => { const v = Math.max(0, Math.round(+e.target.value || 0)); set({ timeoutMinutes: v, enabled: v > 0 }); };
  $('openAtLogin').onchange = (e) => set({ openAtLogin: e.target.checked });
  $('hideWindows').onchange = (e) => set({ hideWindows: e.target.checked });
  $('skipFullscreen').onchange = (e) => set({ skipFullscreen: e.target.checked });
  $('showNowPlaying').onchange = (e) => set({ showNowPlaying: e.target.checked });
  $('autoUpdate').onchange = (e) => set({ autoUpdate: e.target.checked });
  // updates: what the app is doing about new versions on GitHub
  const showUpdate = (u) => {
    const pct = Math.round((u.progress || 0) * 100);
    const txt = {
      idle: `version ${u.current}`,
      checking: 'checking GitHub…',
      'up-to-date': `version ${u.current}: up to date`,
      downloading: `downloading v${u.latest}… ${pct}%`,
      ready: `v${u.latest} downloaded: installs as soon as the screensaver isn't running`,
      installing: `installing v${u.latest}: the app restarts by itself`,
      error: `version ${u.current}: couldn't update (${u.message})`,
      dev: `version ${u.current} (${u.message})`,
      available: `version ${u.current}: v${u.latest} is out, download it from GitHub`,
    }[u.state] || `version ${u.current}`;
    $('checkUpdates').textContent = u.state === 'available' ? 'Open download page' : 'Check for updates';
    $('updateStatus').textContent = txt;
    $('checkUpdates').disabled = ['checking', 'downloading', 'installing'].includes(u.state);
  };
  api.getUpdateStatus().then(showUpdate);
  api.onUpdateStatus(showUpdate);
  $('checkUpdates').onclick = () => api.checkForUpdates().then(showUpdate);
  $('lowLatencyCanvas').onchange = (e) => set({ lowLatencyCanvas: e.target.checked });
  $('test').onclick = () => api.testSaver();
  $('showLog').onclick = () => api.openLog();
  $('replayIntro').onclick = () => saver.replayIntro();
  $('hdrGain').oninput = (e) => set({ hdrGain: +e.target.value });
  $('hdrGamma').oninput = (e) => set({ hdrGamma: +e.target.value });

  $('introVideo').onchange = (e) => set({ introVideo: e.target.value || null });
  // Hiding the preview also stops it rendering; it stays paused while the fullscreen saver runs.
  let saverActive = false;
  const syncPause = () => saver.pause(saverActive || !!s.previewHidden);
  $('togglePreview').onclick = () => set({ previewHidden: !s.previewHidden });
  $('addVideo').onclick = async () => render(await api.addVideos());

  // drag and drop
  const drop = $('drop');
  ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
  ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, () => drop.classList.remove('over')));
  drop.addEventListener('drop', async (e) => {
    e.preventDefault();
    const files = [...e.dataTransfer.files].filter((f) => /^video\//.test(f.type) || /\.(mp4|webm|mov|m4v|mkv|ogv)$/i.test(f.name));
    if (files.length) { drop.textContent = 'Importing…'; render(await api.importFiles(files)); resetDrop(); }
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());
  function resetDrop() {
    drop.innerHTML = 'Drop video files here or <button id="addVideo">browse…</button>';
    $('addVideo').onclick = async () => render(await api.addVideos());
  }

  const LOOK = AsciiLook.KEYS;
  // Mirror what the main process does so the preview reacts instantly.
  function localPatch(patch) {
    const prevKey = AsciiLook.key(s), prevLook = AsciiLook.resolve(s, prevKey);
    const next = { ...s, profiles: { ...(s.profiles || {}) } };
    for (const [k, v] of Object.entries(patch)) if (!LOOK.includes(k)) next[k] = v;
    const key = AsciiLook.key(next);
    if (key !== prevKey && !next.profiles[key] && key !== 'mode:shuffle') next.profiles[key] = { ...prevLook };
    const lp = {};
    for (const k of LOOK) if (k in patch) lp[k] = patch[k];
    if (Object.keys(lp).length && key !== 'mode:shuffle') next.profiles[key] = { ...AsciiLook.resolve(next, key), ...lp };
    next.look = AsciiLook.resolve(next, key);
    next.lookKey = key;
    return next;
  }

  let pending = null;
  async function set(patch) {
    // a plugin mode picked for the first time starts from the look its plugin suggests
    if (patch.mode && patch.mode !== s.mode && !(s.profiles || {})['mode:' + patch.mode]) {
      const def = AsciiSaverAPI.scenes().find((d) => d.id === patch.mode);
      if (def && def.look) patch = { ...def.look, ...patch };
    }
    s = localPatch(patch);
    render(s, true);
    clearTimeout(pending);
    pending = setTimeout(async () => { s = await api.setSettings(patch); render(s); }, 60);
  }

  // ---- a plugin mode's own settings (the options it declares), saved per mode
  let optFor = null;
  const fmt = (o, v) => (o.step >= 1 ? String(Math.round(v)) : String(Math.round(v * 1000) / 1000));
  function renderOptions() {
    const def = AsciiSaverAPI.scenes().find((d) => d.id === s.mode);
    const opts = def && def.options && def.options.length ? def.options : null;
    $('optBox').classList.toggle('hidden', !opts);
    if (!opts) { optFor = null; return; }
    const vals = AsciiSaverAPI.optionValues(def.id, s.pluginOptions);
    const save = (key, v) => {
      const all = { ...(s.pluginOptions || {}) };
      all[def.id] = { ...vals, ...(all[def.id] || {}), [key]: v };
      set({ pluginOptions: all });
    };
    if (optFor !== def.id) {                    // build the controls once per mode; afterwards only update them
      optFor = def.id;
      $('optHint').textContent = def.squareCells
        ? `${def.name}. Cell size is "Character size" under // look.` : `${def.name}.`;
      const body = $('optBody');
      body.textContent = '';
      for (const o of opts) {
        const row = document.createElement('div');
        row.className = 'row';
        const label = document.createElement('label');
        label.textContent = o.label + ' ';
        let input;
        if (o.type === 'slider') {
          const val = document.createElement('span');
          val.className = 'optVal';
          label.appendChild(val);
          input = document.createElement('input');
          Object.assign(input, { type: 'range', min: o.min, max: o.max, step: o.step });
          input.oninput = () => { val.textContent = fmt(o, +input.value); save(o.key, +input.value); };
        } else if (o.type === 'color') {
          input = document.createElement('input');
          input.type = 'color';
          input.oninput = () => save(o.key, input.value);
        } else if (o.type === 'toggle') {
          input = document.createElement('input');
          input.type = 'checkbox';
          label.prepend(input);
          input.onchange = () => save(o.key, input.checked);
        } else {
          input = document.createElement('select');
          for (const [v, t] of o.choices) { const op = document.createElement('option'); op.value = v; op.textContent = t; input.appendChild(op); }
          input.onchange = () => save(o.key, input.value);
        }
        input.dataset.opt = o.key;
        row.appendChild(label);
        if (o.type !== 'toggle') row.appendChild(input);
        body.appendChild(row);
      }
      $('optReset').onclick = () => { const all = { ...(s.pluginOptions || {}) }; delete all[def.id]; set({ pluginOptions: all }); };
    }
    for (const o of opts) {
      const input = $('optBody').querySelector(`[data-opt="${o.key}"]`);
      if (!input || input === document.activeElement) continue;       // don't fight a slider being dragged
      const v = vals[o.key];
      if (o.type === 'toggle') input.checked = v; else input.value = v;
      if (o.type === 'slider') { const sp = input.parentElement.querySelector('.optVal'); if (sp) sp.textContent = fmt(o, v); }
    }
  }

  function render(next, local) {
    s = next;
    try { renderOptions(); } catch (e) { console.error('mode settings:', e); }
    if (!s.look) { s.lookKey = AsciiLook.key(s); s.look = AsciiLook.resolve(s, s.lookKey); }
    if (s.look.intro === undefined) s.look = { ...s.look, intro: 'ripple' };   // ripple is on unless turned off
    if (s.look.rippleSpeed === undefined) s.look = { ...s.look, rippleSpeed: 1 };
    if (s.look.startTransition === undefined) s.look = { ...s.look, startTransition: 'cut' };
    if (s.look.videoSpeed === undefined) s.look = { ...s.look, videoSpeed: 1 };
    if (s.look.startSpeed === undefined) s.look = { ...s.look, startSpeed: 1 };
    if (s.look.colorMode === 'green' || s.look.colorMode === 'amber') s.look = { ...s.look, colorMode: 'color' };
    if (s.loadInSpeed === undefined) s.loadInSpeed = 1;
    if (s.exitAnim === undefined) s.exitAnim = true;
    if (s.exitSpeed === undefined) s.exitSpeed = 1;
    if (s.hdrGain === undefined) s.hdrGain = 1;
    if (s.hdrGamma === undefined) s.hdrGamma = 1;
    if (!local) saver.apply(s); else saver.apply({ ...s, videoUrl: urlFor(s.activeVideo) });
    modesEl.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.val === s.mode));
    document.querySelectorAll('.seg').forEach((seg) =>
      seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on',
        b.dataset.val === String(LOOK.includes(seg.dataset.key) ? s.look[seg.dataset.key] : s[seg.dataset.key]))));
    $('fontSize').value = s.look.fontSize; $('fontVal').textContent = s.look.fontSize;
    const fps = Math.max(10, Math.min(60, Number(s.look.fps) || 30));
    $('fps').value = fps; $('fpsVal').textContent = fps;
    $('contrast').value = s.look.contrast; $('contrastVal').textContent = (+s.look.contrast).toFixed(2);
    // which video / mode the look controls are editing
    const shuffle = s.mode === 'shuffle';
    const activeVid = s.videos.find((v) => v.file === s.activeVideo);
    const target = s.mode === 'video' ? (activeVid ? activeVid.name : 'Mystify (until a video is added)')
      : shuffle ? 'shuffle' : (MODES.find((m) => m[0] === s.mode) || [])[1];
    $('lookTitle').innerHTML = '';
    $('lookTitle').append('// look · for ', Object.assign(document.createElement('b'), { textContent: target }));
    $('lookBox').classList.toggle('locked', shuffle);
    $('loadInSpeedRow').classList.toggle('locked', s.loadIn === 'none' && !s.look.introVideo);
    $('hdrBox').classList.toggle('hidden', s.loadIn !== 'boxes');
    // the exit plays the selected load-in (Fade or Boxes) backwards out to the desktop
    $('exitAnimRow').classList.toggle('locked', s.loadIn === 'none');
    $('exitSpeedRow').classList.toggle('locked', s.loadIn === 'none' || s.exitAnim === false);
    if (s.liveBoxes === undefined) s.liveBoxes = true;
    $('hdrSliders').classList.toggle('hidden', s.liveBoxes !== false || s.platform === 'darwin');   // sliders only matter for the screenshot version
    if (s.platform === 'darwin') {
      // macOS: these use Windows features, so they're left out there
      for (const id of ['skipFullscreen', 'hideWindows', 'showNowPlaying']) $(id).closest('.row').classList.add('hidden');
      $('liveHint').textContent = 'On macOS the boxes show your desktop only once ASCII Saver is allowed to record the screen (System Settings > Privacy & Security > Screen Recording); otherwise they start from black.';
    }
    $('liveHint').classList.toggle('hidden', s.liveBoxes === false);
    $('hdrGain').value = s.hdrGain; $('hdrGainVal').textContent = (+s.hdrGain).toFixed(2);
    $('hdrGamma').value = s.hdrGamma; $('hdrGammaVal').textContent = (+s.hdrGamma).toFixed(2);
    $('startTransitionRow').classList.toggle('locked', !s.look.introVideo);
    $('startSpeedRow').classList.toggle('locked', !s.look.introVideo);
    $('rippleSpeedRow').classList.toggle('locked', s.look.intro === 'off');
    // start animation: any converted video except the one it would lead into
    const sel = $('introVideo');
    if (document.activeElement !== sel) {
      sel.innerHTML = '';
      sel.append(new Option('None', ''));
      for (const v of s.videos) if (v.status === 'ready' && !(s.mode === 'video' && v.file === s.activeVideo)) sel.append(new Option(v.name, v.file));
      sel.value = s.look.introVideo && [...sel.options].some((o) => o.value === s.look.introVideo) ? s.look.introVideo : '';
    }
    $('shuffleLookNote').classList.toggle('hidden', !shuffle);
    $('shuffleMinutes').value = s.shuffleMinutes; $('shuffleVal').textContent = s.shuffleMinutes;
    if (document.activeElement !== $('timeoutMinutes')) $('timeoutMinutes').value = s.timeoutMinutes;
    $('openAtLogin').checked = s.openAtLogin;
    $('hideWindows').checked = s.hideWindows;
    $('skipFullscreen').checked = s.skipFullscreen;
    $('showNowPlaying').checked = s.showNowPlaying;
    $('lowLatencyCanvas').checked = !!s.lowLatencyCanvas;
    $('autoUpdate').checked = s.autoUpdate !== false;
    document.body.classList.toggle('noPreview', !!s.previewHidden);
    $('togglePreview').textContent = s.previewHidden ? 'Show preview' : 'Hide preview';
    syncPause();
    $('videoBox').classList.toggle('hidden', s.mode !== 'video');
    $('shuffleBox').classList.toggle('hidden', s.mode !== 'shuffle');

    const list = $('videos');
    list.innerHTML = '';
    if (!s.videos.length) {
      const li = document.createElement('li'); li.className = 'empty';
      li.textContent = 'No videos yet - Mystify plays until you add one.'; list.appendChild(li);
    }
    for (const v of s.videos) {
      const li = document.createElement('li');
      const ready = v.status === 'ready';
      li.classList.toggle('on', ready && v.file === s.activeVideo);
      li.classList.toggle('busy', v.status === 'converting');
      li.classList.toggle('err', v.status === 'error');
      const name = document.createElement('span');
      if (v.status === 'converting') name.textContent = `⧗ ${v.name}  converting… ${v.progress || 0}%`;
      else if (v.status === 'error') { name.textContent = `✕ ${v.name}  couldn't convert`; name.title = v.error || ''; }
      else name.textContent = (v.file === s.activeVideo ? '▶ ' : '  ') + v.name;
      const rm = document.createElement('button'); rm.textContent = '✕'; rm.title = 'Remove';
      rm.onclick = async (e) => { e.stopPropagation(); render(await api.removeVideo(v.file)); };
      if (ready) li.onclick = () => set({ activeVideo: v.file });
      li.append(name, rm);
      list.appendChild(li);
    }

    const modeName = (MODES.find((m) => m[0] === s.mode) || [])[1];
    $('previewLabel').textContent = `preview · ${modeName}${s.mode === 'video' && !urlFor(s.activeVideo) ? ' (no converted video yet, showing Mystify)' : ''}`;
    $('status').innerHTML = s.enabled
      ? `starts after <b>${s.timeoutMinutes} min</b> idle on all monitors`
      : `<b>paused</b>, won't start on its own`;
  }
  function urlFor(file) { const v = s.videos.find((x) => x.file === file && x.status === 'ready'); return v ? v.url : null; }

  api.onSettings((next) => render(next));
  api.onSaverActive((on) => { saverActive = on; syncPause(); });
  render(s);
})();
