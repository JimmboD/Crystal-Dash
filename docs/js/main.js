/* Crystal Dash — bucle principal, escalado responsivo y controles */
(function () {
  const K = CD.K, DB = CD.DB, A = CD.Audio, UI = CD.UI;
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  const $ = id => document.getElementById(id);

  let state = 'menu'; // 'menu' | 'play' | 'pause' | 'over'
  let run = null;
  let overTimeout = null;
  let lastT = performance.now();
  let clock = 0;
  /* El estado se refleja en <body data-state> para que el CSS muestre la pausa táctil o el aviso de girar el celular */
  function setState(s) { state = s; document.body.dataset.state = s; }
  setState('menu');

  /* ---------- Calidad gráfica ----------
     ?calidad=alta | ?calidad=baja en la URL fuerza el modo (útil al proyectar en clase). */
  const qParam = new URLSearchParams(location.search).get('calidad');
  const coarse = !!(window.matchMedia && matchMedia('(pointer: coarse)').matches);
  let maxScale = coarse ? 1.5 : 2, adaptive = true;

  /* Escalado responsivo manteniendo 16:9 y resolución interna según la densidad de píxeles */
  function resize(force) {
    const scale = Math.min(window.innerWidth / K.W, window.innerHeight / K.H);
    const cssW = Math.floor(K.W * scale), cssH = Math.floor(K.H * scale);
    canvas.style.width = cssW + 'px';
    canvas.style.height = cssH + 'px';
    const dpr = window.devicePixelRatio || 1;
    const ps = Math.max(1, Math.min(maxScale, Math.round(cssW * dpr / K.W * 4) / 4));
    if (force === true || ps !== CD.Render.pixelScale) {
      canvas.width = Math.round(K.W * ps);
      canvas.height = Math.round(K.H * ps);
      CD.Render.pixelScale = ps;
    }
  }
  function applyGfx() {
    const mode = qParam === 'alta' ? 'high' : qParam === 'baja' ? 'low' : (DB.progress.gfx || 'auto');
    adaptive = mode === 'auto';
    maxScale = mode === 'low' ? 1 : mode === 'high' ? 2 : (coarse ? 1.5 : 2);
    CD.Render.setLow(ctx, mode === 'low');
    resize(true);
  }
  window.addEventListener('resize', resize);
  applyGfx();

  /* Monitor de rendimiento: si la partida va a menos de ~48 FPS, primero baja la resolución y luego los efectos */
  let perfAcc = 0, perfN = 0, slowStrikes = 0;
  function monitor(rawDt) {
    if (!adaptive || state !== 'play' || document.hidden) { perfAcc = 0; perfN = 0; return; }
    perfAcc += rawDt; perfN++;
    if (perfN < 120) return;
    const avg = perfAcc / perfN;
    perfAcc = 0; perfN = 0;
    if (avg > 1 / 48) {
      if (++slowStrikes >= 2) {
        slowStrikes = 0;
        if (CD.Render.pixelScale > 1) { maxScale = 1; resize(true); }
        else if (!CD.Render.low) CD.Render.setLow(ctx, true);
      }
    } else slowStrikes = 0;
  }

  /* ---------- Celular: pantalla completa, orientación horizontal y aviso para girar ---------- */
  const docEl = document.documentElement;
  const canFullscreen = !!(docEl.requestFullscreen || docEl.webkitRequestFullscreen);
  function enterFullscreen() {
    if (document.fullscreenElement || document.webkitFullscreenElement) return;
    const req = docEl.requestFullscreen || docEl.webkitRequestFullscreen;
    const lock = () => { try { const o = screen.orientation; if (o && o.lock) o.lock('landscape').catch(() => {}); } catch (_) {} };
    try {
      const pr = req.call(docEl, { navigationUI: 'hide' });
      if (pr && pr.then) pr.then(lock).catch(() => {}); else lock();
    } catch (_) {}
  }
  const portraitMQ = window.matchMedia ? matchMedia('(orientation: portrait) and (pointer: coarse)') : null;
  function checkOrientation() { if (portraitMQ && portraitMQ.matches && state === 'play') togglePause(); }
  if (portraitMQ) {
    if (portraitMQ.addEventListener) portraitMQ.addEventListener('change', checkOrientation);
    else if (portraitMQ.addListener) portraitMQ.addListener(checkOrientation);
  }

  function startRun() {
    A.init();
    A.stopMusic();
    A.setZoneSound(null);
    if (overTimeout) { clearTimeout(overTimeout); overTimeout = null; }
    run = new CD.Run(DB.progress.loadout);
    setState('play');
    UI.show(null);
    A.startRandomGameMusic();
    if (coarse && canFullscreen) enterFullscreen();
    setTimeout(checkOrientation, 700);
  }

  function finishRun() {
    if (!run || state !== 'play') return;
    A.stopMusic();
    A.setZoneSound(null);
    setState('over');
    const p = DB.progress;
    const score = run.score;
    const earned = Math.max(10, Math.round(score * 0.5));
    const isRecord = score > p.best;
    if (isRecord) p.best = score;
    p.credits += earned;
    p.runs++;
    DB.save();
    overTimeout = setTimeout(() => {
      overTimeout = null;
      UI.showOver(run, earned, isRecord);
      A.play(isRecord ? 'record' : 'gameover');
    }, 650);
  }

  function togglePause() {
    if (state === 'play') {
      setState('pause');
      A.stopMusic();
      UI.show('pause');
    } else if (state === 'pause') {
      setState('play');
      UI.show(null);
      A.startRandomGameMusic();
      lastT = performance.now();
    }
  }

  function goMenu() {
    if (overTimeout) { clearTimeout(overTimeout); overTimeout = null; }
    setState('menu');
    run = null;
    UI.show('menu');
    A.startMusic('menu');
  }

  /* Botones de UI */
  $('btnPlay').onclick = startRun;
  $('btnRetry').onclick = startRun;
  $('btnLab').onclick = () => { A.init(); UI.show('lab'); A.startMusic('lab'); };
  $('labMaterialsTab').onclick = () => UI.setLabTab('materials');
  $('labSoundtrackTab').onclick = () => UI.setLabTab('soundtrack');
  $('btnOverLab').onclick = () => { A.init(); setState('menu'); run = null; UI.show('lab'); A.startMusic('lab'); };
  $('labBack').onclick = goMenu;
  $('btnGuide').onclick = () => { A.init(); UI.show('guide'); A.startMusic('menu'); };
  $('guideBack').onclick = goMenu;
  $('btnSettings').onclick = () => { A.init(); UI.show('settings'); };
  $('settingsBack').onclick = () => UI.show('menu');
  for (const [id, type, outputId] of [['musicVolume', 'music', 'musicVolumeValue'], ['effectsVolume', 'effects', 'effectsVolumeValue']]) {
    const slider = $(id), output = $(outputId);
    slider.value = DB.progress[type === 'music' ? 'musicVolume' : 'effectsVolume'];
    output.value = `${slider.value}%`; output.textContent = output.value;
    slider.oninput = () => { A.setVolume(type, slider.value); output.value = `${slider.value}%`; output.textContent = output.value; };
  }
  $('btnOverMenu').onclick = goMenu;
  $('btnQR').onclick = () => UI.show('qr');
  $('qrBack').onclick = () => UI.show('menu');
  $('touchPause').onclick = () => { if (state === 'play') togglePause(); };
  if (canFullscreen) {
    $('btnFullscreen').classList.remove('hidden');
    $('btnFullscreen').onclick = () => {
      if (document.fullscreenElement || document.webkitFullscreenElement) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
      else enterFullscreen();
    };
  }
  /* Ajustes: estilo musical y calidad gráfica (controles segmentados) */
  function bindSeg(id, key, onChange) {
    const seg = $(id), buttons = [...seg.querySelectorAll('button')];
    const sync = () => buttons.forEach(b => {
      const on = b.dataset.value === DB.progress[key];
      b.classList.toggle('active', on); b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(on));
    });
    buttons.forEach(b => { b.onclick = () => { onChange(b.dataset.value); sync(); A.play('select'); }; });
    sync();
  }
  bindSeg('musicStyleSeg', 'musicStyle', v => A.setMusicStyle(v));
  bindSeg('gfxSeg', 'gfx', v => { DB.progress.gfx = v; DB.save(); applyGfx(); });
  $('btnPauseMenu').onclick = goMenu;
  $('btnResume').onclick = togglePause;

  /* Controles de teclado */
  window.addEventListener('keydown', e => {
    if (e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') {
      if (state === 'play') {
        e.preventDefault();
        if (!e.repeat) run.pressJump();
      } else if (state === 'over' && !overTimeout && e.code === 'Space') {
        e.preventDefault();
        startRun();
      }
    } else if (e.code === 'ShiftLeft' || e.code === 'ShiftRight' || e.code === 'KeyE' || e.code === 'ArrowRight') {
      if (state === 'play' && !e.repeat) { e.preventDefault(); run.switchMat(1); }
    } else if (e.code === 'KeyQ' || e.code === 'ArrowLeft') {
      if (state === 'play' && !e.repeat) { e.preventDefault(); run.switchMat(-1); }
    } else if (e.code >= 'Digit1' && e.code <= 'Digit4') {
      if (state === 'play' && !e.repeat) run.switchMat(0, Number(e.code[5]) - 1);
    } else if (e.code === 'KeyP' || e.code === 'Escape') {
      if (state === 'play' || state === 'pause') { e.preventDefault(); togglePause(); }
      else if (UI.activeOverlay === 'lab' || UI.activeOverlay === 'guide') goMenu();
      else if (UI.activeOverlay === 'settings' || UI.activeOverlay === 'qr') UI.show('menu');
    } else if (e.code === 'KeyM') {
      DB.progress.muted = !DB.progress.muted;
      DB.save();
      A.refreshVolumes();
      if (run) run.pop(DB.progress.muted ? 'SONIDO OFF' : 'SONIDO ON', '#cfe3f5');
    } else if (e.code === 'KeyR' && state === 'over' && !overTimeout) {
      startRun();
    }
  });

  window.addEventListener('keyup', e => {
    if ((e.code === 'Space' || e.code === 'ArrowUp' || e.code === 'KeyW') && state === 'play' && run) {
      run.releaseJump();
    }
  });

  /* Ratón y rueda en el canvas */
  canvas.addEventListener('contextmenu', e => e.preventDefault());

  canvas.addEventListener('mousedown', e => {
    if (state !== 'play' || !run) return;
    A.init();
    // Clic directo sobre el carrusel del HUD inferior
    const rect = canvas.getBoundingClientRect();
    const cx = (e.clientX - rect.left) * (K.W / rect.width);
    const cy = (e.clientY - rect.top) * (K.H / rect.height);
    const idx = CD.Render.slotAt(cx, cy, run.loadout.length);
    if (idx >= 0) { run.switchMat(0, idx); return; }
    if (e.button === 0) run.pressJump();
    else if (e.button === 2) run.switchMat(1);
  });

  window.addEventListener('mouseup', e => {
    if (e.button === 0 && state === 'play' && run) run.releaseJump();
  });

  canvas.addEventListener('wheel', e => {
    if (state !== 'play' || !run) return;
    e.preventDefault();
    run.switchMat(e.deltaY > 0 ? 1 : -1);
  }, { passive: false });

  /* Controles táctiles: mitad izquierda = saltar, mitad derecha = rotar material */
  let jumpTouchId = null;
  canvas.addEventListener('touchstart', e => {
    if (state !== 'play' || !run) return;
    e.preventDefault();
    A.init();
    const rect = canvas.getBoundingClientRect();
    for (const touch of e.changedTouches) {
      const cx = (touch.clientX - rect.left) * (K.W / rect.width);
      const cy = (touch.clientY - rect.top) * (K.H / rect.height);
      const idx = CD.Render.slotAt(cx, cy, run.loadout.length);
      if (idx >= 0) { run.switchMat(0, idx); continue; }
      if (cx < K.W / 2) {
        jumpTouchId = touch.identifier;
        run.pressJump();
      } else {
        run.switchMat(1);
      }
    }
  }, { passive: false });

  canvas.addEventListener('touchend', e => {
    if (state !== 'play' || !run) return;
    for (const touch of e.changedTouches) {
      if (touch.identifier === jumpTouchId) {
        jumpTouchId = null;
        run.releaseJump();
      }
    }
  });

  /* Pausa automática al cambiar de pestaña */
  document.addEventListener('pointerdown', () => {
    A.init();
    if (UI.activeOverlay === 'menu' && !A.musicPlaying()) A.startMusic(DB.progress.selectedSoundtrack);
  }, true);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && state === 'play') togglePause();
  });

  /* Bucle principal */
  function loop(now) {
    const raw = (now - lastT) / 1000;
    const dt = Math.min(0.05, Math.max(0, raw));
    lastT = now;
    clock += dt;
    monitor(raw);

    if (state === 'play' && run) {
      run.update(dt);
      if (run.dead) finishRun();
    } else if (state === 'over' && run) {
      run.updateFx(dt);
    }

    CD.Render.frame(ctx, run, clock);
    UI.tickPreview(clock);

    requestAnimationFrame(loop);
  }

  UI.show('menu');
  A.init();
  A.startMusic(DB.progress.selectedSoundtrack);
  A.warmup();
  requestAnimationFrame(loop);
})();
