/*
 * Live box load-in, first half. This window is transparent and sits over one monitor:
 * outside the boxes you see the real, running desktop. The boxes are filled from a live
 * capture of that monitor (this window is excluded from the capture). Once all 12 boxes
 * cover the screen and the glitch is playing, the screensaver window takes over.
 *
 * If the live capture doesn't start, or comes back blown out to white (seen on HDR
 * monitors), this monitor falls back to a screenshot so its boxes still show the desktop.
 */
(async () => {
  const api = window.saverApi;
  // listen for the start signal straight away, so a late monitor can't miss it
  let goNow = false, bt = null;
  api.onOverlayGo(() => { goNow = true; if (bt) bt.go(); });
  const info = await api.getOverlayInfo();
  const within = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(what + ' timed out')), ms))]);
  const firstFrame = (v) => new Promise((ok) => { if (v.readyState >= 2 && v.videoWidth) ok(); else v.addEventListener('loadeddata', ok, { once: true }); });

  // mean and spread of brightness on a tiny copy of the frame
  const brightness = (v) => {
    const c = document.createElement('canvas'); c.width = 32; c.height = 18;
    const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(v, 0, 0, 32, 18);
    const d = x.getImageData(0, 0, 32, 18).data;
    let sum = 0, sq = 0; const n = d.length / 4;
    for (let i = 0; i < d.length; i += 4) { const l = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255; sum += l; sq += l * l; }
    const mean = sum / n;
    return { mean, spread: Math.sqrt(Math.max(0, sq / n - mean * mean)) };
  };

  let video = null, stream = null, image = null;
  if (info && info.useSnapshot) {                  // SDR monitor: a screenshot matches it exactly
    image = await api.overlaySnapshot();
    api.overlayLog(image ? 'SDR monitor: boxes from a screenshot' : 'SDR monitor: screenshot unavailable');
  } else try {
    if (!info || !info.sourceId) throw new Error('no capture source for this monitor');
    stream = await within(navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: {
      chromeMediaSource: 'desktop', chromeMediaSourceId: info.sourceId,
      maxWidth: info.width, maxHeight: info.height, maxFrameRate: 30 } } }), 2500, 'starting the capture');
    video = document.createElement('video');
    video.muted = true; video.playsInline = true;
    Object.assign(video.style, { position: 'fixed', left: '0', top: '0', width: '2px', height: '2px', opacity: '0', pointerEvents: 'none' });
    document.body.appendChild(video);            // attached, so frames keep arriving
    video.srcObject = stream;
    video.play().catch(() => {});
    await within(firstFrame(video), 3500, 'first captured frame');
    const b = brightness(video);
    if (b.mean > 0.9 && b.spread < 0.06) throw new Error(`capture came back blank white (brightness ${b.mean.toFixed(2)})`);
    api.overlayLog(`live capture started (brightness ${b.mean.toFixed(2)})`);
  } catch (e) {
    api.overlayLog('live capture failed: ' + (e && e.message) + ' - using a screenshot instead');
    if (stream) stream.getTracks().forEach((t) => t.stop());
    if (video) video.remove();
    video = null;
    image = await api.overlaySnapshot();
    if (!image) api.overlayLog('screenshot also unavailable');
  }
  bt = new BoxTransition(document.body, {
    live: video, image, clearOutside: true, holdAtOut: true, waitForGo: true, shape: info && info.shape,
    speed: info ? info.speed : 1, correction: info ? info.correction : [1, 1],
    onFirstFrame: () => api.overlayReady(),
    onCovered: () => api.overlayCovered(),
    onOut: (layout) => api.overlayOut(layout),
  });
  if (goNow) bt.go();                              // the others already started: join in
})();
