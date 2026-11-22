/* Crystal Dash — motor de audio sintetizado (Web Audio API)
   Música en dos estilos, seleccionables en Ajustes:
   · 'enhanced' (por defecto): estéreo, envolventes ADSR, osciladores con anti-aliasing (PolyBLEP),
     batería sintetizada, eco ping-pong, compresión rítmica (sidechain) y reverberación de sala.
   · 'classic': el renderizador original de 8 bits, idéntico bit a bit al script de NumPy / sounddevice.
   Los efectos de sonido y los ambientes de zona usan capas, filtros y LFO para sonar más físicos. */
(function () {
  let ctx = null, master = null, effectsBus = null, musicBus = null, limiter = null;
  let musicDry = null, musicVerbSend = null, fxVerbSend = null, reverb = null, noiseBuf = null;
  let zoneSound = null, zoneSoundGain = null;
  let currentSource = null, currentGain = null, currentTrack = null;
  let previewTimer = null, previewActive = false, musicRequest = 0;

  const A = {};
  A.muted = () => !!(CD.DB && CD.DB.progress && CD.DB.progress.muted);
  const musicStyle = () => (CD.DB && CD.DB.progress && CD.DB.progress.musicStyle === 'classic') ? 'classic' : 'enhanced';
  A.musicStyle = musicStyle;

  /* Respuesta al impulso sintética: ruido con caída exponencial y reflexiones tempranas (sala de laboratorio). */
  function makeImpulse(seconds, decay) {
    const rate = ctx.sampleRate, len = Math.floor(rate * seconds);
    const ir = ctx.createBuffer(2, len, rate);
    const early = [0.011, 0.019, 0.027, 0.041, 0.053];
    for (let ch = 0; ch < 2; ch++) {
      const d = ir.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const x = i / len;
        // El filtro paso bajo se cierra con el tiempo: la cola suena más oscura, como una sala real.
        const k = 0.55 - 0.45 * x;
        lp += k * ((Math.random() * 2 - 1) - lp);
        d[i] = lp * Math.pow(1 - x, decay);
      }
      for (const e of early) {
        const idx = Math.floor((e + ch * 0.0037) * rate);
        if (idx < len) d[idx] += 0.55 * (1 - e * 8);
      }
    }
    return ir;
  }

  A.init = function () {
    if (ctx) {
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    ctx = new AC();

    master = ctx.createGain();
    master.gain.value = 1.0;

    /* Limitador transparente de picos (-0.5 dB) para evitar distorsión digital entre SFX y música */
    limiter = ctx.createDynamicsCompressor();
    limiter.threshold.setValueAtTime(-0.5, ctx.currentTime);
    limiter.knee.setValueAtTime(0, ctx.currentTime);
    limiter.ratio.setValueAtTime(20, ctx.currentTime);
    limiter.attack.setValueAtTime(0.001, ctx.currentTime);
    limiter.release.setValueAtTime(0.05, ctx.currentTime);

    master.connect(limiter);
    limiter.connect(ctx.destination);

    effectsBus = ctx.createGain();
    musicBus = ctx.createGain();
    effectsBus.connect(master);

    /* Música: señal directa + envío a reverberación */
    musicDry = ctx.createGain();
    musicBus.connect(musicDry);
    musicDry.connect(master);
    try {
      reverb = ctx.createConvolver();
      reverb.buffer = makeImpulse(1.9, 2.8);
      const verbOut = ctx.createGain();
      verbOut.gain.value = 0.9;
      reverb.connect(verbOut);
      verbOut.connect(master);
      musicVerbSend = ctx.createGain();
      fxVerbSend = ctx.createGain();
      musicBus.connect(musicVerbSend);
      effectsBus.connect(fxVerbSend);
      musicVerbSend.connect(reverb);
      fxVerbSend.connect(reverb);
    } catch (_) { reverb = null; }

    /* Búfer de ruido blanco compartido (evita crear uno nuevo en cada efecto) */
    const n = ctx.sampleRate * 2;
    noiseBuf = ctx.createBuffer(1, n, ctx.sampleRate);
    const nd = noiseBuf.getChannelData(0);
    for (let i = 0; i < n; i++) nd[i] = Math.random() * 2 - 1;

    A.refreshVolumes();
  };

  A.refreshVolumes = function () {
    if (!ctx) return;
    const p = CD.DB ? CD.DB.progress : { muted: false, effectsVolume: 75, musicVolume: 70 };
    const muted = p.muted ? 0 : 1;
    const now = ctx.currentTime;
    effectsBus.gain.setTargetAtTime(muted * (p.effectsVolume / 100) * 0.75, now, 0.035);
    /* Nivel de música ajustado a la mitad (50%) para una escucha equilibrada y cómoda */
    musicBus.gain.setTargetAtTime(muted * (p.musicVolume / 100) * 0.50, now, 0.035);
    const enhanced = musicStyle() === 'enhanced';
    if (musicVerbSend) musicVerbSend.gain.setTargetAtTime(enhanced ? 0.22 : 0, now, 0.05);
    if (fxVerbSend) fxVerbSend.gain.setTargetAtTime(0.14, now, 0.05);
  };

  A.setVolume = function (type, value) {
    if (!CD.DB || !CD.DB.progress) return;
    const p = CD.DB.progress;
    const key = type === 'music' ? 'musicVolume' : 'effectsVolume';
    p[key] = Math.max(0, Math.min(100, Math.round(Number(value) || 0)));
    CD.DB.save();
    A.refreshVolumes();
  };

  /* =========================================================================
     Estilo CLÁSICO: síntesis idéntica al renderizador analítico (NumPy / sounddevice)
     ========================================================================= */

  function extractVoices(track) {
    const preferred = ['melody', 'harmony', 'bass'];
    const voices = [];
    for (let i = 0; i < preferred.length; i++) {
      const k = preferred[i];
      if (Array.isArray(track[k]) && track[k].length > 0) voices.push(track[k]);
    }
    const keys = Object.keys(track);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!preferred.includes(k) && Array.isArray(track[k]) && track[k].length > 0 && typeof track[k][0] === 'number') {
        voices.push(track[k]);
      }
    }
    return voices;
  }

  function renderTrackAudioBuffer(audioCtx, track, minSeconds = 0) {
    if (!audioCtx || !track) return null;
    const voices = extractVoices(track);
    if (!voices.length) return null;

    const sr = audioCtx.sampleRate;
    const intervalMs = Number(track.interval_ms || track.interval) || 120.0;
    const stepSec = intervalMs / 1000.0;
    const waveType = (track.wave || 'sawtooth').toLowerCase().trim();
    const nSamplesStep = Math.max(1, Math.round(sr * stepSec));

    const maxLen = Math.max(...voices.map(v => v.length));
    const singleCycleSec = maxLen * stepSec;
    const loops = minSeconds > 0 ? Math.max(1, Math.ceil(minSeconds / singleCycleSec)) : 1;
    const totalSteps = maxLen * loops;
    const totalSamples = totalSteps * nSamplesStep;

    const buffer = audioCtx.createBuffer(1, totalSamples, sr);
    const data = buffer.getChannelData(0);

    /* Base de tiempo idéntica a np.linspace(0.0, stepSec, nSamplesStep, endpoint=False) */
    const dt = stepSec / nSamplesStep;
    const t = new Float64Array(nSamplesStep);
    for (let i = 0; i < nSamplesStep; i++) t[i] = i * dt;

    /* Envolvente de borde de 6 ms idéntica al script Python */
    const env = new Float32Array(nSamplesStep);
    env.fill(1.0);
    const fadeLen = Math.min(Math.floor(0.006 * sr), Math.floor(nSamplesStep / 4));
    if (fadeLen > 1) {
      const denom = fadeLen - 1;
      for (let k = 0; k < fadeLen; k++) {
        const ramp = k / denom;
        env[k] = ramp;
        env[nSamplesStep - 1 - k] = ramp;
      }
    }

    const voiceGain = 0.75 / voices.length;
    const stepMix = new Float32Array(nSamplesStep);
    const PI2 = 2.0 * Math.PI;

    for (let step = 0; step < totalSteps; step++) {
      stepMix.fill(0.0);

      for (let v = 0; v < voices.length; v++) {
        const arr = voices[v];
        const freq = arr[step % arr.length];
        if (freq <= 0 || isNaN(freq)) continue;

        if (waveType === 'sawtooth') {
          for (let i = 0; i < nSamplesStep; i++) {
            const ft = freq * t[i];
            const raw = 2.0 * (ft - Math.floor(0.5 + ft));
            stepMix[i] += voiceGain * raw * env[i];
          }
        } else if (waveType === 'square') {
          for (let i = 0; i < nSamplesStep; i++) {
            const s = Math.sin(PI2 * freq * t[i]);
            const raw = s > 0 ? 1.0 : (s < 0 ? -1.0 : 0.0);
            stepMix[i] += voiceGain * raw * env[i];
          }
        } else if (waveType === 'triangle') {
          for (let i = 0; i < nSamplesStep; i++) {
            const ft = freq * t[i];
            const raw = 2.0 * Math.abs(2.0 * (ft - Math.floor(ft + 0.5))) - 1.0;
            stepMix[i] += voiceGain * raw * env[i];
          }
        } else {
          /* sine */
          for (let i = 0; i < nSamplesStep; i++) {
            const raw = Math.sin(PI2 * freq * t[i]);
            stepMix[i] += voiceGain * raw * env[i];
          }
        }
      }

      /* Saturación suave mediante tanh idéntica a np.tanh(mix) */
      const offset = step * nSamplesStep;
      for (let i = 0; i < nSamplesStep; i++) {
        data[offset + i] = Math.tanh(stepMix[i]);
      }
    }

    return buffer;
  }

  function getTrackBuffer(track, minSeconds = 0) {
    if (!ctx || !track) return null;
    if (track._cachedBuffer && (!minSeconds || track._cachedBuffer.duration >= minSeconds * 0.95)) {
      return track._cachedBuffer;
    }
    const buf = renderTrackAudioBuffer(ctx, track, minSeconds);
    if (!minSeconds || (buf && buf.duration >= minSeconds * 0.95)) {
      track._cachedBuffer = buf;
    }
    return buf;
  }

  /* =========================================================================
     Estilo MEJORADO: misma partitura, interpretada con instrumentos y mezcla.
     Todo el sintetizador vive en musicKernel() para poder ejecutarse en un Web Worker
     (sin congelar el juego mientras se genera la pista) o, si no hay Worker, en el hilo principal.
     ========================================================================= */

  function musicKernel() {
    const TAU = Math.PI * 2;

    /* PolyBLEP: suaviza los saltos de las ondas diente de sierra / pulso y elimina el aliasing metálico. */
    function blep(t, dt) {
      if (t < dt) { t /= dt; return t + t - t * t - 1; }
      if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
      return 0;
    }
    /* Generador pseudoaleatorio con semilla: la batería suena idéntica en cada render. */
    function rng(seed) {
      let a = seed >>> 0;
      return () => {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }
    function panGains(pan) { const a = (pan + 1) * Math.PI / 4; return [Math.cos(a), Math.sin(a)]; }
    /* tanh rápida (aproximación de Padé), exacta en el rango usado por la masterización */
    function softclip(x) { if (x > 3) return 1; if (x < -3) return -1; const x2 = x * x; return x * (27 + x2) / (27 + 9 * x2); }

    /* Instrumentos: oscilador, envolvente ADSR, filtro, vibrato y paneo */
    function instruments(wave) {
      const saw = wave === 'sawtooth';
      return {
        melody: { osc: saw ? 'saw' : 'pulse', duty: 0.25, attack: 0.006, decay: 0.16, sustain: 0.55, release: 0.13, hold: 1,
          cutoff: saw ? 3600 : 5200, vib: 0.0045, vibRate: 5.6, vibDelay: 0.11, gain: saw ? 0.30 : 0.24, pan: 0.12, send: 0.55 },
        harmony: { osc: 'pulse', duty: 0.5, attack: 0.004, decay: 0.09, sustain: 0.35, release: 0.07, hold: 0,
          cutoff: 2100, vib: 0, gain: 0.15, pan: -0.38, send: 0.18 },
        bass: { osc: 'bass', attack: 0.003, decay: 0.14, sustain: 0.62, release: 0.06, hold: 1,
          cutoff: 1100, vib: 0, gain: 0.34, pan: 0, send: 0, duck: true },
        extra: { osc: 'triangle', attack: 0.01, decay: 0.2, sustain: 0.5, release: 0.15, hold: 1,
          cutoff: 3000, vib: 0.003, vibRate: 4.8, vibDelay: 0.15, gain: 0.14, pan: 0.36, send: 0.3 },
      };
    }
    /* Patrones de batería según el tipo de pista */
    function drumProfile(track, trackId) {
      if (track.mode === 'game') return { kick: [[0, 8], [0, 7, 10]], snare: [4, 12], hat: 1, hatVel: [1, .45, .7, .45], openHat: true, fills: true, crash: true, level: 1, duck: 0.34 };
      if (track.mode === 'system' || trackId === 'lab') return { kick: [[0], [0, 10]], snare: [12], rim: true, hat: 2, hatVel: [.55, .3], openHat: false, fills: false, crash: false, level: 0.5, duck: 0.18 };
      return { kick: [[0, 8], [0, 8, 11]], snare: [4, 12], hat: 2, hatVel: [.75, .5], openHat: true, fills: true, crash: true, level: 0.8, duck: 0.28 };
    }

    function render(track, trackId, sr) {
      const voices = {};
      for (const k of Object.keys(track)) {
        if (Array.isArray(track[k]) && track[k].length && typeof track[k][0] === 'number') voices[k] = track[k];
      }
      const names = Object.keys(voices);
      if (!names.length) return null;

      const stepSec = (Number(track.interval_ms || track.interval) || 120) / 1000;
      const nStep = Math.max(1, Math.round(sr * stepSec));
      const maxLen = Math.max(...names.map(k => voices[k].length));
      const N = maxLen * nStep;
      const L = new Float32Array(N), R = new Float32Array(N);
      const send = new Float32Array(N);                         // envío al eco ping-pong
      const inst = instruments((track.wave || 'square').toLowerCase());
      const drums = drumProfile(track, trackId);
      const rand = rng(maxLen * 7919 + nStep);

      /* --- Compases con música (la batería calla en los silencios) y posición de cada bombo --- */
      const bars = Math.ceil(maxLen / 16);
      const barActive = [];
      for (let b = 0; b < bars; b++) {
        let notes = 0;
        for (let s = b * 16; s < Math.min(maxLen, b * 16 + 16); s++) {
          for (const k of names) if (voices[k][s] > 0) { notes++; break; }
        }
        barActive.push(notes >= 4);
      }
      const kickSteps = new Set();
      for (let b = 0; b < bars; b++) {
        if (!barActive[b]) continue;
        for (const s of drums.kick[b % 2]) if (b * 16 + s < maxLen) kickSteps.add(b * 16 + s);
      }
      /* Sidechain: el bajo "respira" con cada bombo (tabla precalculada, sin exp() por muestra) */
      const lastKick = new Int32Array(maxLen).fill(-1);
      let lk = -1;
      for (let s = 0; s < maxLen; s++) { if (kickSteps.has(s)) lk = s * nStep; lastKick[s] = lk; }
      const duckLen = Math.round(0.6 * sr), duckTable = new Float32Array(duckLen);
      for (let j = 0; j < duckLen; j++) duckTable[j] = 1 - drums.duck * Math.exp(-j / (0.11 * sr));

      /* --- Una nota: envolvente ADSR, filtro paso bajo y vibrato; la cola se envuelve al inicio (bucle sin cortes) --- */
      function addNote(start, len, freq, I, gl, gr) {
        const rel = Math.round(I.release * sr), total = len + rel;
        const a = Math.max(1, Math.round(I.attack * sr)), d = Math.max(1, Math.round(I.decay * sr));
        const dt0 = freq / sr, lpk = 1 - Math.exp(-TAU * I.cutoff / sr);
        const vibStart = Math.round((I.vibDelay || 0) * sr);
        const vc = Math.cos(TAU * (I.vibRate || 0) / sr), vs = Math.sin(TAU * (I.vibRate || 0) / sr);
        let ph = 0, ph2 = 0, lp = 0, envRel = 0, vx = 1, vy = 0;   // (vx, vy): fasor del vibrato
        const isSaw = I.osc === 'saw', isPulse = I.osc === 'pulse', isBass = I.osc === 'bass';
        for (let i = 0; i < total; i++) {
          let env;
          if (i < len) { env = i < a ? i / a : (i < a + d ? 1 - (1 - I.sustain) * (i - a) / d : I.sustain); envRel = env; }
          else { const r = 1 - (i - len) / rel; env = envRel * r * r; }
          let dt = dt0;
          if (I.vib && i > vibStart) { const nx = vx * vc - vy * vs; vy = vy * vc + vx * vs; vx = nx; dt = dt0 * (1 + I.vib * vy); }
          ph += dt; if (ph >= 1) ph -= 1;
          let s;
          if (isSaw) s = 2 * ph - 1 - blep(ph, dt);
          else if (isPulse) {
            let p2 = ph - I.duty; if (p2 < 0) p2 += 1;
            s = (ph < I.duty ? 1 : -1) + blep(ph, dt) - blep(p2, dt) - (2 * I.duty - 1);   // sin componente DC
          } else if (isBass) {
            // Triángulo + pulso: el pulso aporta armónicos para que el bajo se oiga en bocinas de celular.
            ph2 += dt; if (ph2 >= 1) ph2 -= 1;
            let p2 = ph2 - 0.5; if (p2 < 0) p2 += 1;
            const pulse = (ph2 < 0.5 ? 1 : -1) + blep(ph2, dt) - blep(p2, dt);
            s = 0.75 * (4 * Math.abs(ph - 0.5) - 1) + 0.32 * pulse;
          } else s = 4 * Math.abs(ph - 0.5) - 1;
          lp += lpk * (s - lp);
          let v = lp * env * I.gain;
          let idx = start + i;
          if (idx >= N) idx -= N;
          if (I.duck) {
            const k = lastKick[(idx / nStep) | 0];
            if (k >= 0 && idx - k < duckLen) v *= duckTable[idx - k];
          }
          L[idx] += v * gl; R[idx] += v * gr;
          if (I.send) send[idx] += v * I.send;
        }
      }

      for (const k of names) {
        const arr = voices[k];
        const I = inst[k] || inst.extra;
        const [gl, gr] = panGains(I.pan);
        for (let s = 0; s < arr.length; s++) {
          const f = arr[s];
          if (!(f > 0)) continue;
          let hold = 0;
          while (hold < I.hold && s + hold + 1 < arr.length && !(arr[s + hold + 1] > 0)) hold++;
          addNote(s * nStep, (1 + hold) * nStep - Math.round(0.004 * sr), f, I, gl, gr);
        }
      }

      /* --- Batería sintetizada --- */
      function hit(start, len, gen, gain, pan) {
        const [gl, gr] = panGains(pan);
        for (let i = 0; i < len; i++) {
          const v = gen(i / sr) * gain;
          let idx = start + i; if (idx >= N) idx -= N;
          L[idx] += v * gl; R[idx] += v * gr;
        }
      }
      const lv = drums.level;
      const kick = st => {
        let ph = 0;
        hit(st, Math.round(0.32 * sr), t => {
          const f = 48 + 120 * Math.exp(-t / 0.032);
          ph += f / sr;
          const body = Math.sin(TAU * ph) * Math.exp(-t / 0.16);
          const knock = t < 0.012 ? (rand() * 2 - 1) * (1 - t / 0.012) * 0.45 : 0;   // "clic" audible en bocinas pequeñas
          return body + knock;
        }, 0.56 * lv, 0);
      };
      const snare = (st, vel, rim) => {
        let hp = 0, prev = 0, ph = 0;
        hit(st, Math.round((rim ? 0.08 : 0.24) * sr), t => {
          const n = rand() * 2 - 1;
          hp = 0.82 * (hp + n - prev); prev = n;                    // paso alto: chasquido brillante
          ph += (rim ? 820 : 190) / sr;
          const tone = Math.sin(TAU * ph) * Math.exp(-t / (rim ? 0.012 : 0.045));
          return hp * Math.exp(-t / (rim ? 0.018 : 0.085)) * (rim ? 0.4 : 0.85) + tone * 0.55;
        }, 0.3 * lv * vel, -0.12);
      };
      const hat = (st, vel, open) => {
        let hp = 0, prev = 0;
        hit(st, Math.round((open ? 0.3 : 0.06) * sr), t => {
          const n = rand() * 2 - 1;
          hp = 0.55 * (hp + n - prev); prev = n;
          return hp * Math.exp(-t / (open ? 0.11 : 0.02));
        }, (open ? 0.09 : 0.12) * lv * vel, 0.28);
      };
      const crash = st => {
        let hpL = 0, pL = 0, hpR = 0, pR = 0;
        const len = Math.round(1.5 * sr);
        for (let i = 0; i < len; i++) {
          const t = i / sr, e = Math.exp(-t / 0.5) * 0.075 * lv;
          const nl = rand() * 2 - 1, nr = rand() * 2 - 1;
          hpL = 0.6 * (hpL + nl - pL); pL = nl; hpR = 0.6 * (hpR + nr - pR); pR = nr;
          let idx = st + i; if (idx >= N) idx -= N;
          L[idx] += hpL * e; R[idx] += hpR * e;
        }
      };
      for (let b = 0; b < bars; b++) {
        if (!barActive[b]) continue;
        const fill = drums.fills && b % 8 === 7;
        if (drums.crash && b % 8 === 0) crash(b * 16 * nStep);
        for (let s = 0; s < 16; s++) {
          const step = b * 16 + s;
          if (step >= maxLen) break;
          const st = step * nStep;
          if (kickSteps.has(step)) kick(st);
          if (fill && s >= 12) snare(st, 0.45 + (s - 12) * 0.18, false);
          else if (drums.snare.includes(s)) snare(st, 1, !!drums.rim);
          if (s % drums.hat === 0 && !(fill && s >= 12)) {
            const vel = drums.hatVel[(s / drums.hat) % drums.hatVel.length];
            hat(st, vel, drums.openHat && s === 14 && b % 2 === 1);
          }
        }
      }

      /* --- Eco ping-pong (3 pasos de retardo) con filtro en la realimentación --- */
      const D = Math.max(1, 3 * nStep), fb = 0.34, wet = 0.3, ek = 1 - Math.exp(-TAU * 2600 / sr);
      const ringL = new Float32Array(D), ringR = new Float32Array(D);
      let lpL = 0, lpR = 0;
      const tail = N + Math.round(1.6 * sr);
      for (let i = 0; i < tail; i++) {
        const k = i % D, src = i - D;
        const inp = src >= 0 && src < N ? send[src] : 0;
        lpR += ek * (ringR[k] - lpR);
        lpL += ek * (ringL[k] - lpL);
        const nl = inp + fb * lpR, nr = fb * lpL;
        ringL[k] = nl; ringR[k] = nr;
        const idx = i % N;
        L[idx] += nl * wet; R[idx] += nr * wet;
      }

      /* --- Masterización: filtro anti-DC (~20 Hz), normalización por pico y saturación suave --- */
      const dcR = 1 - TAU * 20 / sr;
      let xl = 0, yl = 0, xr = 0, yr = 0;
      for (let i = 0; i < N; i++) {
        const l = L[i], r = R[i];
        yl = l - xl + dcR * yl; xl = l; L[i] = yl;
        yr = r - xr + dcR * yr; xr = r; R[i] = yr;
      }
      let peak = 0;
      for (let i = 0; i < N; i++) { const a = Math.abs(L[i]), b = Math.abs(R[i]); if (a > peak) peak = a; if (b > peak) peak = b; }
      const drive = peak > 0 ? 1.5 / peak : 1;
      const norm = 0.92 / softclip(1.5);
      for (let i = 0; i < N; i++) { L[i] = softclip(L[i] * drive) * norm; R[i] = softclip(R[i] * drive) * norm; }
      return { L, R, sr };
    }

    return { render };
  }

  /* ---------- Web Worker en línea (Blob): genera la música sin trabar la animación ---------- */
  let worker = null, jobSeq = 0, kernelLocal = null;
  const jobs = new Map();
  const localKernel = () => kernelLocal || (kernelLocal = musicKernel());

  function runLocal(job) {
    setTimeout(() => { try { job.resolve(localKernel().render(job.track, job.id, job.sr)); } catch (e) { job.reject(e); } }, 0);
  }
  function getWorker() {
    if (worker !== null) return worker || null;
    try {
      const src = 'const K=(' + musicKernel.toString() + ')();' +
        'onmessage=function(e){var d=e.data;try{var r=K.render(d.track,d.id,d.sr);' +
        'postMessage({job:d.job,L:r.L,R:r.R,sr:r.sr},[r.L.buffer,r.R.buffer]);}catch(err){postMessage({job:d.job,error:String(err)});}};';
      worker = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
      worker.onmessage = e => {
        const job = jobs.get(e.data.job);
        if (!job) return;
        jobs.delete(e.data.job);
        if (e.data.error) runLocal(job); else job.resolve(e.data);
      };
      worker.onerror = () => {               // Si el Worker falla, se termina el trabajo en el hilo principal.
        try { worker.terminate(); } catch (_) {}
        worker = false;
        const pending = [...jobs.values()];
        jobs.clear();
        pending.forEach(runLocal);
      };
    } catch (_) { worker = false; }
    return worker || null;
  }
  function cleanTrack(track) {                // Copia sin búferes de audio (no se pueden clonar hacia el Worker)
    const out = {};
    for (const k of Object.keys(track)) {
      const v = track[k];
      if (Array.isArray(v) || typeof v === 'string' || typeof v === 'number') out[k] = v;
    }
    return out;
  }
  function renderAsync(track, id) {
    return new Promise((resolve, reject) => {
      const job = { job: ++jobSeq, track: cleanTrack(track), id, sr: Math.min(ctx.sampleRate, 32000), resolve, reject };
      const w = getWorker();
      if (!w) { runLocal(job); return; }
      jobs.set(job.job, job);
      try { w.postMessage({ job: job.job, track: job.track, id, sr: job.sr }); }
      catch (_) { jobs.delete(job.job); runLocal(job); }
    });
  }

  const tracks = window.CD_SOUNDTRACKS || {};

  /* Caché LRU: como máximo 4 pistas mejoradas en memoria (importante en celulares) */
  const MAX_CACHE = 4, lru = [];
  function touch(id) {
    const i = lru.indexOf(id);
    if (i >= 0) lru.splice(i, 1);
    lru.push(id);
    while (lru.length > MAX_CACHE) {
      const old = lru.find(x => x !== currentTrack && x !== id);
      if (!old) break;
      lru.splice(lru.indexOf(old), 1);
      if (tracks[old]) tracks[old]._enhancedBuffer = null;
    }
  }
  function requestEnhanced(id) {
    const track = tracks[id];
    if (!track) return Promise.reject(new Error('pista inexistente'));
    if (track._enhancedBuffer) { touch(id); return Promise.resolve(track._enhancedBuffer); }
    if (track._enhancedPromise) return track._enhancedPromise;
    const p = renderAsync(track, id).then(r => {
      if (!r) throw new Error('pista vacía');
      const buf = ctx.createBuffer(2, r.L.length, r.sr);
      buf.getChannelData(0).set(r.L);
      buf.getChannelData(1).set(r.R);
      track._enhancedBuffer = buf;
      track._enhancedPromise = null;
      touch(id);
      return buf;
    }, err => { track._enhancedPromise = null; throw err; });
    track._enhancedPromise = p;
    return p;
  }

  let playToken = 0, pendingTrack = null, nextGameTrack = null;

  function fadeOutCurrent(fade) {
    if (currentGain && currentSource && ctx) {
      const oldGain = currentGain, oldSource = currentSource;
      const now = ctx.currentTime;
      try {
        oldGain.gain.cancelScheduledValues(now);
        oldGain.gain.setValueAtTime(oldGain.gain.value, now);
        oldGain.gain.linearRampToValueAtTime(0, now + fade);
      } catch (_) {}
      setTimeout(() => {
        try { oldSource.stop(); oldSource.disconnect(); } catch (_) {}
        try { oldGain.disconnect(); } catch (_) {}
      }, fade * 1000 + 50);
    }
    currentGain = null;
    currentSource = null;
  }

  function playBuffer(buffer, isGameTrack, token) {
    if (!buffer || token !== playToken) return;
    pendingTrack = null;
    const source = ctx.createBufferSource();
    source.buffer = buffer;

    /* En menú o preview se reproduce en bucle continuo */
    if (!isGameTrack) {
      source.loop = true;
    } else {
      source.loop = false;
      source.onended = () => {
        if (source === currentSource && !A.muted()) {
          A.startRandomGameMusic();
        }
      };
    }

    const gain = ctx.createGain();
    const now = ctx.currentTime;
    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(1.0, now + 0.35);

    source.connect(gain);
    gain.connect(musicBus);
    source.start(now);

    currentSource = source;
    currentGain = gain;
  }

  function startMusicNow(trackId, options = {}) {
    if (!ctx) return;
    const realId = tracks[trackId] ? trackId : 'menu';
    const track = tracks[realId];
    if (!track) return;

    const preview = !!options.preview;
    if (!preview) {
      clearTimeout(previewTimer);
      previewTimer = null;
      previewActive = false;
    }

    if (currentTrack === trackId && (currentSource || pendingTrack === realId) && !options.force) return;

    /* Transición y desvanecimiento suave de la pista previa */
    fadeOutCurrent(0.35);
    currentTrack = trackId;
    const token = ++playToken;

    /* Para pistas cortas in-game, se extienden a ~50s para rotación musical coherente */
    const isGameTrack = track.mode === 'game' && !preview;
    const classic = () => getTrackBuffer(track, isGameTrack ? 50 : 0);
    if (musicStyle() === 'classic') { playBuffer(classic(), isGameTrack, token); return; }
    if (track._enhancedBuffer) { touch(realId); playBuffer(track._enhancedBuffer, isGameTrack, token); return; }

    pendingTrack = realId;
    requestEnhanced(realId).then(
      buf => playBuffer(buf, isGameTrack, token),
      () => { if (token === playToken) playBuffer(classic(), isGameTrack, token); }   // respaldo: estilo clásico
    );
  }

  A.startMusic = function (trackId = 'menu', options = {}) {
    A.init();
    const track = tracks[trackId];
    const preview = !!options.preview;
    if (!ctx || !track) return;
    if (!preview && track.mode !== 'system' && CD.DB && CD.DB.progress && CD.DB.progress.soundtrackOwned) {
      if (!CD.DB.progress.soundtrackOwned.includes(trackId)) return;
    }

    if (ctx.state === 'suspended') {
      const request = ++musicRequest;
      ctx.resume().then(() => {
        if (request === musicRequest && ctx.state === 'running') startMusicNow(trackId, options);
      }).catch(() => {});
      return;
    }

    startMusicNow(trackId, options);
  };

  A.previewMusic = function (trackId, returnTrack = 'lab') {
    clearTimeout(previewTimer);
    previewTimer = null;
    previewActive = true;
    A.startMusic(trackId, { preview: true, force: true });
    const previewId = trackId;
    previewTimer = setTimeout(() => {
      if (!previewActive || currentTrack !== previewId) return;
      previewTimer = null;
      previewActive = false;
      A.startMusic(returnTrack, { force: true });
      if (window.CD && CD.UI && typeof CD.UI.renderSoundtracks === 'function') {
        CD.UI.renderSoundtracks();
      }
    }, 10000);
  };

  function gamePool() {
    const gameTracks = Object.keys(tracks).filter(id => tracks[id] && tracks[id].mode === 'game');
    const owned = (CD.DB && CD.DB.progress && CD.DB.progress.soundtrackOwned)
      ? gameTracks.filter(id => CD.DB.progress.soundtrackOwned.includes(id))
      : gameTracks;
    return owned.length ? owned : gameTracks;
  }
  /* Elige con anticipación la siguiente pista de partida y la prepara en segundo plano */
  function queueNextGameTrack(exclude) {
    const pool = gamePool().filter(id => id !== exclude);
    if (!pool.length) return;
    nextGameTrack = pool[Math.floor(Math.random() * pool.length)];
    if (ctx && musicStyle() === 'enhanced') requestEnhanced(nextGameTrack).catch(() => {});
  }

  A.startRandomGameMusic = function () {
    const pool = gamePool();
    if (!pool.length) {
      if (tracks.menu) A.startMusic('menu');
      return;
    }
    let chosen = nextGameTrack && pool.includes(nextGameTrack) && nextGameTrack !== currentTrack ? nextGameTrack : null;
    if (!chosen) {
      const nextPool = pool.filter(id => id !== currentTrack);
      chosen = nextPool.length ? nextPool[Math.floor(Math.random() * nextPool.length)] : pool[0];
    }
    A.startMusic(chosen, { force: true });
    queueNextGameTrack(chosen);
  };

  A.stopMusic = function (fade = 0.45, preservePreview = false) {
    musicRequest++;
    playToken++;
    pendingTrack = null;
    setZoneSound(null);
    if (!preservePreview) {
      clearTimeout(previewTimer);
      previewTimer = null;
      previewActive = false;
    }
    fadeOutCurrent(fade);
    currentTrack = null;
  };

  A.musicPlaying = () => !!currentSource || !!pendingTrack;
  A.currentMusic = () => currentTrack;

  /* Cambia entre música mejorada y clásica; reinicia la pista actual con el nuevo estilo. */
  A.setMusicStyle = function (style) {
    if (!CD.DB || !CD.DB.progress) return;
    CD.DB.progress.musicStyle = style === 'classic' ? 'classic' : 'enhanced';
    CD.DB.save();
    A.refreshVolumes();
    if (currentTrack && (currentSource || pendingTrack)) startMusicNow(currentTrack, { force: true });
    A.warmup();
  };

  /* Pre-genera en segundo plano la pista del laboratorio y la primera pista de partida. */
  A.warmup = function () {
    if (!ctx || musicStyle() !== 'enhanced') return;
    setTimeout(() => {
      if (tracks.lab) requestEnhanced('lab').catch(() => {});
      if (!nextGameTrack) queueNextGameTrack(null);
      else requestEnhanced(nextGameTrack).catch(() => {});
    }, 700);
  };

  /* =========================================================================
     Efectos de sonido (SFX) y Ambientación de Zonas
     ========================================================================= */

  function destination(pan) {
    if (!pan || !ctx.createStereoPanner) return effectsBus;
    const p = ctx.createStereoPanner();
    p.pan.value = pan;
    p.connect(effectsBus);
    return p;
  }

  /* Tono con barrido de frecuencia, ataque suave y filtro opcional */
  function tone(f0, f1, dur, type = 'square', vol = 0.5, delay = 0, opt = {}) {
    if (!ctx || A.muted()) return;
    const t = ctx.currentTime + delay;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t + dur);
    if (opt.detune) o.detune.value = opt.detune;
    const atk = opt.attack || 0.004;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + atk);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    let node = o;
    if (opt.lp) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = opt.lp; o.connect(f); node = f; }
    node.connect(g);
    g.connect(destination(opt.pan));
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  /* Ráfaga de ruido filtrado (con barrido opcional del filtro) */
  function noise(dur, vol = 0.4, hp = 800, opt = {}) {
    if (!ctx || A.muted() || !noiseBuf) return;
    const t = ctx.currentTime + (opt.delay || 0);
    const s = ctx.createBufferSource(), g = ctx.createGain(), f = ctx.createBiquadFilter();
    f.type = opt.type || 'highpass';
    f.frequency.setValueAtTime(hp, t);
    if (opt.to) f.frequency.exponentialRampToValueAtTime(Math.max(30, opt.to), t + dur);
    if (opt.q) f.Q.value = opt.q;
    s.buffer = noiseBuf;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f);
    f.connect(g);
    g.connect(destination(opt.pan));
    s.start(t, Math.random() * 1.5, dur + 0.05);
  }

  /* Escala pentatónica: el combo de fracturas sube de tono con cada bloque */
  const PENTA = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 26, 28];
  const semi = n => Math.pow(2, n / 12);

  function makeLoop(seconds, fill) {
    const len = Math.floor(ctx.sampleRate * seconds), b = ctx.createBuffer(1, len, ctx.sampleRate), d = b.getChannelData(0);
    fill(d, len, ctx.sampleRate);
    const s = ctx.createBufferSource();
    s.buffer = b;
    s.loop = true;
    return s;
  }

  function lfo(rate, depth, param, type = 'sine') {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.value = rate;
    g.gain.value = depth;
    o.connect(g);
    g.connect(param);
    o.start();
    return o;
  }

  function setZoneSound(kind) {
    if (!ctx) return;
    if (A.muted()) kind = null;
    if (zoneSoundGain) {
      const oldGain = zoneSoundGain, oldSounds = zoneSound;
      const now = ctx.currentTime;
      const fadeDur = kind ? 0.45 : 0.12;
      try {
        oldGain.gain.cancelScheduledValues(now);
        oldGain.gain.setValueAtTime(oldGain.gain.value, now);
        oldGain.gain.linearRampToValueAtTime(0, now + fadeDur);
      } catch (_) {}
      setTimeout(() => {
        if (oldSounds) {
          for (let i = 0; i < oldSounds.length; i++) {
            try { oldSounds[i].stop(); oldSounds[i].disconnect(); } catch (_) {}
          }
        }
        try { oldGain.disconnect(); } catch (_) {}
      }, Math.round(fadeDur * 1000 + 40));
    }
    zoneSound = null;
    zoneSoundGain = null;
    if (!kind) return;

    const gain = ctx.createGain(), sounds = [];
    let volume;
    if (kind === 'hot') {
      /* Horno: rugido de ruido marrón que "respira", chasquidos de material y un zumbido grave */
      volume = 0.26;
      const roar = makeLoop(2.5, (d, n) => { let last = 0; for (let i = 0; i < n; i++) { last = (last + 0.035 * (Math.random() * 2 - 1)) / 1.035; d[i] = last * 3.2; } });
      const lpf = ctx.createBiquadFilter(); lpf.type = 'lowpass'; lpf.frequency.value = 480; lpf.Q.value = 0.9;
      const rg = ctx.createGain(); rg.gain.value = 0.9;
      roar.connect(lpf); lpf.connect(rg); rg.connect(gain); roar.start();
      sounds.push(roar, lfo(0.23, 190, lpf.frequency));
      const crackle = makeLoop(2.1, (d, n, sr) => {
        for (let k = 0; k < 26; k++) {
          const at = Math.floor(Math.random() * (n - sr * 0.01)), amp = 0.3 + Math.random() * 0.7;
          for (let i = 0; i < sr * 0.006; i++) d[at + i] += (Math.random() * 2 - 1) * amp * (1 - i / (sr * 0.006));
        }
      });
      const hpf = ctx.createBiquadFilter(); hpf.type = 'highpass'; hpf.frequency.value = 1400;
      const cg = ctx.createGain(); cg.gain.value = 0.32;
      crackle.connect(hpf); hpf.connect(cg); cg.connect(gain); crackle.start();
      sounds.push(crackle);
      const hum = ctx.createOscillator(); hum.type = 'sine'; hum.frequency.value = 52;
      const hg = ctx.createGain(); hg.gain.value = 0.22;
      hum.connect(hg); hg.connect(gain); hum.start();
      sounds.push(hum, lfo(3.1, 0.08, hg.gain));
    } else if (kind === 'cryo') {
      /* Criogenia: viento helado filtrado y armónicos cristalinos que brillan lentamente */
      volume = 0.2;
      const wind = ctx.createBufferSource(); wind.buffer = noiseBuf; wind.loop = true;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 3200; bp.Q.value = 0.6;
      const wg = ctx.createGain(); wg.gain.value = 0.5;
      wind.connect(bp); bp.connect(wg); wg.connect(gain); wind.start();
      sounds.push(wind, lfo(0.17, 950, bp.frequency));
      for (const [f, r] of [[1318.5, 0.31], [1975.5, 0.43], [2637, 0.27]]) {
        const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
        const og = ctx.createGain(); og.gain.value = 0.05;
        o.connect(og); og.connect(gain); o.start();
        sounds.push(o, lfo(r, 0.045, og.gain));
      }
    } else {
      /* Electroimán: zumbido de red eléctrica (60/120 Hz) con trémolo y "buzz" de bobina */
      volume = 0.14;
      const mains = ctx.createOscillator(); mains.type = 'sawtooth'; mains.frequency.value = 60;
      const lpf = ctx.createBiquadFilter(); lpf.type = 'lowpass'; lpf.frequency.value = 560;
      const mg = ctx.createGain(); mg.gain.value = 0.55;
      mains.connect(lpf); lpf.connect(mg); mg.connect(gain); mains.start();
      const h2 = ctx.createOscillator(); h2.type = 'sine'; h2.frequency.value = 120;
      const h2g = ctx.createGain(); h2g.gain.value = 0.35;
      h2.connect(h2g); h2g.connect(gain); h2.start();
      const buzz = ctx.createBufferSource(); buzz.buffer = noiseBuf; buzz.loop = true;
      const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 1150; bp.Q.value = 9;
      const bg = ctx.createGain(); bg.gain.value = 0.22;
      buzz.connect(bp); bp.connect(bg); bg.connect(gain); buzz.start();
      sounds.push(mains, h2, buzz, lfo(7, 0.12, mg.gain), lfo(0.5, 300, bp.frequency));
    }

    gain.gain.setValueAtTime(0, ctx.currentTime);
    gain.gain.linearRampToValueAtTime(volume, ctx.currentTime + 0.45);
    gain.connect(effectsBus);
    zoneSound = sounds;
    zoneSoundGain = gain;
  }

  const S = {
    jump: () => { tone(300, 640, 0.12, 'square', 0.2, 0, { lp: 3800 }); tone(600, 1280, 0.09, 'sine', 0.08, 0.01); noise(0.06, 0.06, 3000); },
    select: () => { tone(720, 1040, 0.075, 'sine', 0.16); tone(1440, 1500, 0.04, 'triangle', 0.05, 0.02); },
    switch: () => { tone(880, 1320, 0.05, 'triangle', 0.26); tone(1320, 1760, 0.05, 'triangle', 0.16, 0.035); noise(0.05, 0.05, 5000); },
    smash: combo => {
      noise(0.28, 0.5, 2400, { type: 'bandpass', to: 380, q: 0.8 });
      tone(150, 42, 0.22, 'sine', 0.55);
      tone(180, 60, 0.18, 'sawtooth', 0.18, 0, { lp: 1200 });
      if (combo) {
        const f = 523.25 * semi(PENTA[Math.min(PENTA.length - 1, combo - 1)]);
        tone(f, f, 0.22, 'square', 0.1, 0.03, { lp: 4200 });
        tone(f * 2, f * 2, 0.16, 'sine', 0.07, 0.05);
      }
    },
    zap: () => {
      for (let i = 0; i < 4; i++) noise(0.035, 0.22, 2600 + Math.random() * 2000, { delay: i * 0.035 + Math.random() * 0.02 });
      tone(1400, 260, 0.18, 'sawtooth', 0.16, 0, { lp: 5000 });
    },
    absorb: () => {
      tone(440, 660, 0.34, 'sine', 0.32);
      tone(554, 831, 0.38, 'sine', 0.28, 0.08);
      tone(659, 988, 0.46, 'triangle', 0.25, 0.16);
      tone(1320, 1760, 0.22, 'sine', 0.12, 0.24);
    },
    shield: () => { tone(1600, 1150, 0.45, 'sine', 0.3); tone(2400, 800, 0.3, 'triangle', 0.18); noise(0.2, 0.08, 6000); },
    chip: () => { noise(0.12, 0.45, 3000); tone(2400, 900, 0.1, 'square', 0.16, 0, { lp: 6000 }); tone(3200, 3000, 0.05, 'sine', 0.08, 0.01); },
    die: () => {
      noise(0.9, 0.55, 3200, { type: 'lowpass', to: 160 });
      tone(300, 40, 0.7, 'sawtooth', 0.3, 0, { lp: 1800 });
      tone(90, 28, 0.8, 'sine', 0.5);
    },
    meissner: () => { tone(500, 1000, 0.45, 'sine', 0.26); tone(750, 1500, 0.45, 'sine', 0.18, 0.05); tone(1000, 2000, 0.5, 'triangle', 0.1, 0.1); },
    flush: () => { noise(0.5, 0.3, 1500, { to: 6000 }); tone(1500, 3000, 0.3, 'sine', 0.2); },
    phase: () => { tone(600, 150, 0.5, 'triangle', 0.32); tone(606, 152, 0.5, 'triangle', 0.18, 0.02); },
    fastfall: () => { tone(500, 120, 0.12, 'square', 0.16, 0, { lp: 2500 }); noise(0.14, 0.12, 2000, { type: 'bandpass', to: 400, q: 1.2 }); },
    magnet: () => { tone(90, 140, 0.25, 'sawtooth', 0.18, 0, { lp: 900 }); tone(2200, 1800, 0.06, 'square', 0.06); },
    land: h => {
      const k = Math.min(1, (h || 80) / 260);
      tone(150, 55, 0.1, 'sine', 0.18 + 0.3 * k);
      noise(0.08, 0.05 + 0.12 * k, 900, { type: 'lowpass' });
    },
    gameover: () => {
      [659.25, 523.25, 440, 329.63].forEach((f, i) => tone(f, f * 0.985, 0.26, 'square', 0.1, 0.12 + i * 0.16, { lp: 2600 }));
    },
    record: () => {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => tone(f, f, 0.22, 'square', 0.11, 0.1 + i * 0.11, { lp: 4200 }));
      tone(1046.5, 1046.5, 0.6, 'triangle', 0.12, 0.56);
      tone(1318.5, 1318.5, 0.6, 'sine', 0.08, 0.56);
    },
    furnace: () => { noise(0.22, 0.2, 650); tone(170, 92, 0.3, 'sawtooth', 0.16); tone(260, 110, 0.22, 'sine', 0.1, 0.08); },
    ice: () => { noise(0.14, 0.24, 1800); tone(1800, 420, 0.2, 'triangle', 0.2); tone(880, 220, 0.16, 'sine', 0.1, 0.08); },
    field: () => { noise(0.1, 0.14, 2200); tone(520, 140, 0.27, 'sawtooth', 0.12); tone(110, 440, 0.24, 'triangle', 0.12, 0.06); },
  };

  A.play = (name, arg) => { try { S[name] && S[name](arg); } catch (e) { /* ignore */ } };
  A.setZoneSound = kind => { try { setZoneSound(kind); } catch (e) { /* ignore */ } };

  /* Exportado para pruebas fuera del navegador */
  A._kernel = musicKernel;
  A._renderClassic = renderTrackAudioBuffer;

  window.CD = window.CD || {};
  CD.Audio = A;
})();
