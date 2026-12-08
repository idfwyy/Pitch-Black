'use strict';

// Execute the real control code with synthetic audio, speech, and deterministic
// timers. Browser/device integration is checked separately.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.resolve(__dirname, '..');
const HTML = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function sliceAfter(startMarker, endMarker) {
  const start = HTML.indexOf(startMarker);
  assert.ok(start >= 0, `index.html is missing marker: ${startMarker}`);
  const end = HTML.indexOf(endMarker, start + startMarker.length);
  assert.ok(end > start, `index.html is missing marker: ${endMarker}`);
  return HTML.slice(start + startMarker.length, end);
}

const MIC_SRC = sliceAfter(
  '/* ---------- microphone: calibrated pitch + loudness ---------- */',
  '/* ---------- camera:',
);
const INPUT_SRC = sliceAfter(
  '/* ---------- input ---------- */',
  '/* ---------- feedback ---------- */',
);
const FRAME_SRC = sliceAfter(
  '/* input → thrust, steering, turbo */',
  'vel.set(Math.cos(st.phi)',
);
const POSE_SRC = sliceAfter('/* rocket pose */', 'rocket.position.set(gravity.shakeX*.25,st.y+gravity.pull+gravity.shakeY*.35,0);');
const REPAIR_SRC = 'function repair(src)' + sliceAfter('function repair(src)', 'function damageRocket');

const PRELUDE = [
  'let hiQ=false, PR=1;',
  'const st=globalThis.__st;',
  'const $=globalThis.__getEl;',
  'const toast=globalThis.__toast;',
  'const navigator=globalThis.__navigator;',
  'const window=globalThis.__window;',
  'const canvas=globalThis.__canvas;',
  'const document=globalThis.__document;',
  'const addEventListener=globalThis.__addEventListener;',
  'const THREE=globalThis.__THREE;',
  'const renderer={setPixelRatio(){}};',
  'const common={uPR:{value:1},uTime:{value:10}};',
  'const RN=2, rocketGeo={attributes:{aDmg:{array:[1,0]},aRep:{array:[20,20],needsUpdate:false}}};',
  'const vision=null;',
  'const onResize=()=>{};',
  'const enableCam=globalThis.__enableCam;',
  'const devicePixelRatio=1;',
  'const innerWidth=800, innerHeight=600;',
  'const viewHalf=()=>[10,globalThis.__halfHeight];',
  'const title={uniforms:{uX:{value:0}}};',
  'const performance={now:globalThis.__now};',
  'const sfx={ensure(){},toggle(){},tick(){},beep(){},ignition(){},impact(){},smash(){},nearMiss(){},boost(){},chime(){},alarm(){},blip(){},setMode(){},launch(){},setSlow(){},gravity(){},setCalibrating(){},active:()=>globalThis.__sfxLoud};',
  'const gravity={shakeX:0,shakeY:0,pull:0,tilt:0};',
  '',
].join('\n');

const EXPORTS_HEAD = `
globalThis.__api = {
  median, detectPitch, readMic, enableMic, startListening, stopListening, countdown, engineFlame,
  get mic(){return mic;},
  setMic(v){mic=v;},
  holdVoice(v,th){mic.v=v;mic.th=th;readMic=()=>{};},
  get pendingMic(){return pendingMic;},
  get micSession(){return micSession;},
  beginGame, cancelCountdown,
  get recog(){return recog;},
  get counting(){return counting;},
  get holdT(){return holdT;},
  get loudLaunch(){return loudLaunch;},
  setLoudLaunch(v){loudLaunch=v;},
  get playMode(){return playMode;},
  setPlayMode(v){playMode=v;},
  get started(){return started;},
  setStarted(v){started=v;},
  get ptr(){return ptr;},
  setPtr(v){ptr=v;},
  get keys(){return keys;},
  step(dt,t){
    const wdt=dt;
`;

const EXPORTS_TAIL = `
    return {thrust, steer, boost, turbo, fast, flame:engineFlame(fast)};
  }
};
`;

const WRAPPER = '(function(){\n' + PRELUDE + MIC_SRC + REPAIR_SRC + INPUT_SRC +
  EXPORTS_HEAD + FRAME_SRC + POSE_SRC + EXPORTS_TAIL + '})()';

function makeClock() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms = 0) {
      const id = nextId++;
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    async advance(ms) {
      const target = now + ms;
      for (;;) {
        let pick = null;
        for (const [id, timer] of timers) {
          if (timer.at > target) continue;
          if (!pick || timer.at < pick.timer.at ||
              (timer.at === pick.timer.at && id < pick.id)) {
            pick = { id, timer };
          }
        }
        if (!pick) break;
        timers.delete(pick.id);
        now = pick.timer.at;
        pick.timer.fn();
        await flush();
      }
      now = target;
      await flush();
    },
  };
}

async function flush() {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve();
    await new Promise(resolve => setImmediate(resolve));
  }
}

function makeStream() {
  return {
    tracks: [{ stopped: 0, stop() { this.stopped++; } }],
    getTracks() { return this.tracks; },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function makeHarness(options = {}) {
  const clock = options.clock || makeClock();
  const elements = new Map();

  function getEl(id) {
    let el = elements.get(id);
    if (!el) {
      el = {
        id,
        textContent: '',
        hidden: false,
        disabled: false,
        onclick: null,
        style: {},
        classList: { toggle() {} },
        setAttribute(name, value) { el[name] = value; },
        addEventListener() {},
      };
      elements.set(id, el);
    }
    return el;
  }

  const st = Object.assign({
    heat: 0, turbo: 0, turboCd: 0, turboReq: false, critical: false,
    lastHit: -9, cineShown: -1, phase: 'pad', speed: 0,
    phi: Math.PI / 2, alt: 0, travel: 0, hull: 100, y: 0, ty: 0,
    thrust: 0, spawn: 1.5, nextId: 1, launchedAt: 0, armed: false,
    boostUntil: 0, pitchBoostAt: null, orbitAt: null,
  }, options.st || {});

  const toasts = [];
  const toast = text => { toasts.push({ at: clock.now(), text }); };

  const enableCam = () => {};

  const listeners = {};
  const addEventListener = (type, fn) => {
    (listeners[type] || (listeners[type] = [])).push(fn);
  };
  const canvasListeners = {};
  const canvas = {
    addEventListener(type, fn) { (canvasListeners[type] ||= []).push(fn); },
    setPointerCapture() {},
  };
  const document = {
    getElementById: getEl,
    body: { classList: { toggle() {} } },
  };

  const sampleRate = options.sampleRate || 44100;
  const signal = {};
  const spectrum = [];

  function fillTime(out) {
    const amp = signal.amp || 0;
    if (!amp) {
      out.fill(0);
      return;
    }
    if (signal.noise && !signal.partials) {
      let state = 123456789;
      for (let i = 0; i < out.length; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        out[i] = ((state / 4294967296) * 2 - 1) * amp;
      }
      return;
    }
    const partials = signal.partials || [{ f: signal.freq || 440, a: 1 }];
    let noiseState = 123456789;
    for (let i = 0; i < out.length; i++) {
      let value = 0;
      for (const partial of partials) {
        value += partial.a * Math.sin(2 * Math.PI * partial.f * i / sampleRate);
      }
      if (signal.noise) {
        noiseState = (Math.imul(noiseState, 1664525) + 1013904223) >>> 0;
        value += ((noiseState / 4294967296) * 2 - 1) * 1.5;
      }
      out[i] = amp * value;
    }
  }

  function fillSpectrum(out) {
    out.fill(-Infinity);
    for (const point of spectrum) out[point.bin] = point.db;
  }

  const audioInstances = [];
  class FakeAudioContext {
    constructor() {
      this.sampleRate = sampleRate;
      this.resumeCount = 0;
      this.closeCount = 0;
      audioInstances.push(this);
    }
    async resume() {
      this.resumeCount++;
      if (options.resume) return options.resume(this);
    }
    async close() { this.closeCount++; }
    createAnalyser() {
      return {
        fftSize: 2048,
        frequencyBinCount: 1024,
        getFloatTimeDomainData(out) { fillTime(out); },
        getFloatFrequencyData(out) { fillSpectrum(out); },
      };
    }
    createMediaStreamSource() {
      return { connect() {} };
    }
  }

  const windowObject = {
    AudioContext: FakeAudioContext,
    webkitAudioContext: undefined,
    SpeechRecognition: options.SpeechRecognition,
    webkitSpeechRecognition: undefined,
  };

  const streams = [];
  let gumCalls = 0;
  const getUserMedia = options.getUserMedia
    ? (...args) => { gumCalls++; return options.getUserMedia(...args); }
    : () => {
      gumCalls++;
      const stream = makeStream();
      streams.push(stream);
      return Promise.resolve(stream);
    };

  const navigatorObject = { mediaDevices: { getUserMedia } };

  const THREE = {
    MathUtils: {
      clamp: (value, min, max) => Math.max(min, Math.min(max, value)),
      smoothstep(value, min, max) {
        if (value <= min) return 0;
        if (value >= max) return 1;
        const x = (value - min) / (max - min);
        return x * x * (3 - 2 * x);
      },
    },
  };

  const sandbox = {
    console,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    navigator: navigatorObject,
    document,
    window: windowObject,
    canvas,
    __st: st,
    __getEl: getEl,
    __toast: toast,
    __navigator: navigatorObject,
    __window: windowObject,
    __canvas: canvas,
    __document: document,
    __addEventListener: addEventListener,
    __THREE: THREE,
    __enableCam: enableCam,
    innerWidth: 800,
    innerHeight: 600,
    devicePixelRatio: 1,
    __sfxLoud: false,
  };

  sandbox.__now = clock.now;
  sandbox.__halfHeight = options.halfHeight || 10;
  vm.createContext(sandbox);
  vm.runInContext(WRAPPER, sandbox, { filename: 'index-voice-harness.js' });

  const api = sandbox.__api;
  assert.ok(api, 'voice harness failed to export its API');

  api.clock = clock;
  api.st = st;
  api.getEl = getEl;
  api.toasts = toasts;
  api.signal = signal;
  api.audioInstances = audioInstances;
  api.streams = streams;
  api.getUserMediaCalls = () => gumCalls;
  api.setSignal = next => {
    for (const key of Object.keys(signal)) delete signal[key];
    Object.assign(signal, next);
  };
  api.setSpectrum = points => { spectrum.length = 0;spectrum.push(...points); };
  api.makeMic = (micOptions = {}) => {
    const analyser = {
      fftSize: 2048,
      frequencyBinCount: 1024,
      getFloatTimeDomainData(out) { fillTime(out); },
      getFloatFrequencyData(out) { fillSpectrum(out); },
    };
    const mic = {
      an: analyser,
      buf: new Float32Array(2048),
      fr: new Float32Array(1024),
      diff: new Float32Array(1025),
      history: (micOptions.history || []).slice(),
      sorted: [],
      pending: null,
      low: micOptions.low === undefined ? 110 : micOptions.low,
      high: micOptions.high === undefined ? 880 : micOptions.high,
      v: micOptions.v === undefined ? 0.5 : micOptions.v,
      th: 0,
      note: '—',
      samples: null,
      ctx: { sampleRate },
      stream: null,
    };
    api.setMic(mic);
    return mic;
  };
  api.dispatchKey = code => {
    const handlers = listeners.keydown || [];
    const handler = handlers[handlers.length - 1];
    if (handler) handler({ code, preventDefault() {} });
  };
  api.dispatchKeyUp = code => {
    const handlers = listeners.keyup || [];
    const handler = handlers[handlers.length - 1];
    if (handler) handler({ code });
  };
  api.clickKeyBtn = () => getEl('keybtn').onclick();
  api.setSfxLoud = v => { sandbox.__sfxLoud = !!v; };
  api.dispatchPointer = (type, y = 150) => {
    for (const fn of [...(canvasListeners[type] || []), ...(listeners[type] || [])]) {
      fn({ clientY: y, pointerId: 1 });
    }
  };

  return api;
}

function sineBuffer(freq, { sr = 44100, length = 2048, amp = 0.5 } = {}) {
  const buffer = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    buffer[i] = amp * Math.sin(2 * Math.PI * freq * i / sr);
  }
  return buffer;
}

function near(actual, expected, eps, label) {
  assert.ok(
    Math.abs(actual - expected) <= eps,
    `${label || 'value'}: expected ${expected} ± ${eps}, got ${actual}`,
  );
}

function medianOf(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  return n % 2 ? sorted[(n - 1) >> 1] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
}

function hzForLogPosition(v, low = 110, high = 880) {
  return low * Math.pow(2, v * Math.log2(high / low));
}

async function runCalibration(harness, lowSignal, highSignal) {
  const finished = harness.enableMic();
  await flush();
  assert.ok(harness.mic, 'microphone should be open during calibration');

  await harness.clock.advance(1500);
  assert.equal(harness.mic.samples.length, 0, 'quiet engine step precedes the hum steps');

  for (let i = 0; i < 24; i++) {
    harness.setSignal(lowSignal(i));
    await harness.clock.advance(100);
    harness.readMic();
  }

  harness.setSignal(highSignal(0));
  await harness.clock.advance(100);
  harness.readMic();

  for (let i = 1; i < 24; i++) {
    harness.setSignal(highSignal(i));
    await harness.clock.advance(100);
    harness.readMic();
  }

  await harness.clock.advance(200);
  await finished;
  await flush();
  return harness.mic;
}

function makeSilence() { return { amp: 0 }; }

/* ------------------------------------------------------------------ */
/* Pitch detection                                                     */
/* ------------------------------------------------------------------ */

test('pitch detection: 80 and 110 Hz low hum', () => {
  const h = makeHarness();
  for (const sr of [44100, 48000]) for (const freq of [80, 110]) {
    const detected = h.detectPitch(
      sineBuffer(freq, { sr }), sr, new Float32Array(1025),
    );
    assert.ok(detected > 0, `${freq} Hz was not detected`);
    near(detected, freq, Math.max(1.5, freq * 0.02), `${freq} Hz hum`);
  }
});

test('pitch detection: 220, 440 and 880 Hz singing', () => {
  const h = makeHarness();
  for (const sr of [44100, 48000]) for (const freq of [220, 440, 880]) {
    const detected = h.detectPitch(
      sineBuffer(freq, { sr }), sr, new Float32Array(1025),
    );
    assert.ok(detected > 0, `${freq} Hz was not detected`);
    near(detected, freq, Math.max(1.5, freq * 0.02), `${freq} Hz singing`);
  }
});

test('pitch detection: 1600 Hz high pitch', () => {
  const h = makeHarness();
  for (const sr of [44100, 48000]) {
    const detected = h.detectPitch(
      sineBuffer(1600, { sr }), sr, new Float32Array(1025),
    );
    assert.ok(detected > 0, '1600 Hz was not detected');
    near(detected, 1600, 32, '1600 Hz');
  }
});

/* ------------------------------------------------------------------ */
/* Calibration                                                         */
/* ------------------------------------------------------------------ */

test('calibration medians ignore silence and pitch outliers', async () => {
  const h = makeHarness();
  const mic = await runCalibration(
    h,
    i => {
      if (i === 5) return makeSilence();
      if (i === 12) return { freq: 1600, amp: 0.3 };
      return { freq: 110, amp: 0.3 };
    },
    i => {
      if (i === 7) return makeSilence();
      if (i === 13) return { freq: 200, amp: 0.3 };
      return { freq: 880, amp: 0.3 };
    },
  );
  near(mic.low, 110, 1, 'calibrated low');
  near(mic.high, 880, 2, 'calibrated high');
  assert.equal(mic.floorSpec.length, 1024, 'engine spectrum is stored per FFT bin');
  assert.ok(Number.isFinite(mic.floorDb), 'engine loudness floor is stored');
  assert.equal(mic.samples, null);
  assert.equal(h.started, true, 'calibration should begin the game');
});

test('silent calibration falls back to 110-880 Hz', async () => {
  const h = makeHarness();
  const mic = await runCalibration(h, makeSilence, makeSilence);
  assert.equal(mic.low, 110);
  assert.equal(mic.high, 880);
});

test('inverted calibration range falls back to 110-880 Hz', async () => {
  const h = makeHarness();
  const mic = await runCalibration(
    h,
    () => ({ freq: 880, amp: 0.3 }),
    () => ({ freq: 110, amp: 0.3 }),
  );
  assert.equal(mic.low, 110);
  assert.equal(mic.high, 880);
});

/* ------------------------------------------------------------------ */
/* Steering / readMic                                                  */
/* ------------------------------------------------------------------ */

test('log steering maps 110/220/440/880 Hz to 0/1/3/2/3/1', () => {
  const h = makeHarness();
  const cases = [[110, 0], [220, 1 / 3], [440, 2 / 3], [880, 1]];
  for (const [freq, expectedV] of cases) {
    h.makeMic({ v: expectedV });
    h.setSignal({ freq, amp: 0.4 });
    h.readMic();
    const mic = h.mic;
    assert.equal(mic.history.length, 1, `${freq} Hz should fill one frame`);
    near(mic.history[0], expectedV, 0.002, `${freq} Hz steering`);
  }
});

test('five accepted pitches feed the original median and fast easing', () => {
  const h = makeHarness();
  const mic = h.makeMic();
  const targets = [0.2, 0.3, 0.4, 0.5, 0.6];
  let expected = 0.5;
  const window = [];
  for (const target of targets) {
    h.setSignal({ freq: hzForLogPosition(target), amp: 0.1 });
    h.readMic();
    window.push(mic.history[mic.history.length - 1]);
    expected += (medianOf(window) - expected) * 0.35;
  }
  assert.equal(mic.history.length, 5);
  near(medianOf(mic.history), 0.4, 0.002);
  near(mic.v, expected, 1e-6);
  h.setSignal({ freq: hzForLogPosition(0.5), amp: 0.1 });h.readMic();
  near(mic.v, expected + (0.5 - expected) * 0.35, 0.001, 'rolling median');
});

test('a jump over 40% is rejected once, then accepted immediately if repeated', () => {
  const h = makeHarness();
  const mic = h.makeMic({ history: [0.2], v: 0.2 });
  h.setSignal({ freq: hzForLogPosition(0.9), amp: 0.1 });
  h.readMic();
  near(mic.v, 0.2, 1e-6);
  h.readMic();
  near(mic.v, 0.2 + (0.55 - 0.2) * 0.35, 0.001, 'no timed confirmation delay');
});

test('game noise floor: +6 dB is sound, centroid steering needs +10 dB', () => {
  const h = makeHarness();
  const mic = h.makeMic({ history: [0.4], v: 0.4 });
  mic.floorDb = -20;
  h.setSignal({ freq: 440, amp: 0.14 });
  h.readMic();
  assert.equal(mic.th, 0, 'loudness below +6 dB is ignored');
  assert.equal(mic.v, 0.4, 'steering is held');
  assert.deepEqual(mic.history, []);

  mic.floorDb = -28;
  mic.history = [0.4];
  h.setSignal({ noise: true, amp: 0.14 });
  h.setSpectrum([{ bin: 10, db: -20 }, { bin: 20, db: -20 }]);
  h.readMic();
  assert.equal(mic.note, 'Roar');
  assert.ok(mic.th > 0, '+8 dB still counts as sound');
  assert.deepEqual(mic.history, [0.4], 'centroid fallback below +10 dB does not steer');

  h.setSignal({ freq: 440, amp: 0.14 });
  h.readMic();
  assert.equal(mic.history.length, 2, 'clear pitched sounds steer at +8 dB');
  assert.ok(mic.v > 0.4);
});

test('game spectrum is subtracted before the centroid', () => {
  const h = makeHarness();
  const mic = h.makeMic({ history: [0.4], v: 0.4 });
  mic.floorDb = -60;
  mic.floorSpec = new Float32Array(1024).fill(0.02);
  h.setSignal({ amp: 0.3, noise: true, partials: [{ f: 131, a: 1 }, { f: 239, a: 1 }, { f: 421, a: 1 }] });
  h.setSpectrum([{ bin: 10, db: -40 }, { bin: 20, db: -40 }]);
  h.readMic();
  assert.equal(mic.note, 'Roar');
  assert.deepEqual(mic.history, [0.4], 'floor-only bins leave no centroid to steer with');
  assert.equal(mic.v, 0.4);
});

test('missing both pitch and spectral energy holds the last value', () => {
  const h = makeHarness();
  const mic = h.makeMic({ history: [0.3, 0.4, 0.5], v: 0.4 });
  h.setSignal({ noise: true, amp: 0.3 });h.readMic();
  assert.equal(mic.note, 'Roar');
  assert.ok(mic.th > 0.5);
  assert.equal(mic.v, 0.4);
  assert.deepEqual(mic.history, [0.3, 0.4, 0.5]);
});

test('silence reports no level and produces no thrust', () => {
  const h = makeHarness();
  const mic = h.makeMic();
  h.setSignal(makeSilence());
  h.readMic();
  assert.equal(mic.th, 0);
  assert.equal(mic.note, '—');
  assert.equal(mic.history.length, 0);

  h.setPlayMode('keyboard');
  h.setStarted(true);
  h.st.armed = true;
  const result = h.step(0.1, 1);
  assert.equal(result.thrust, 0);
  assert.equal(h.st.phase, 'pad');
  assert.equal(h.st.speed, 0);
});

/* ------------------------------------------------------------------ */
/* Microphone permission and teardown                                  */
/* ------------------------------------------------------------------ */

test('microphone permission error keeps the exact name and message', async () => {
  const h = makeHarness({
    getUserMedia: () => {
      const error = new Error('Permission denied');
      error.name = 'NotAllowedError';
      return Promise.reject(error);
    },
  });
  await h.enableMic();

  const message = 'Mic error: NotAllowedError · Permission denied';
  assert.equal(h.getEl('modestatus').textContent, message);
  assert.equal(h.getEl('micst').textContent, 'Mic off · choose a play mode');
  assert.ok(h.toasts.some(entry => entry.text === message));
  assert.equal(h.playMode, null);
  assert.equal(h.started, false);
  assert.equal(h.st.armed, false);
  assert.equal(h.mic, null);
  assert.equal(h.getEl('micbtn').disabled, false);
  assert.equal(h.getEl('start').style.display, 'flex');
  assert.equal(h.getUserMediaCalls(), 1);
});

test('keyboard choice while the mic request is pending stops the stream', async () => {
  const pending = deferred();
  const h = makeHarness({ getUserMedia: () => pending.promise });
  const request = h.enableMic();
  assert.equal(h.playMode, 'voice');

  h.clickKeyBtn();
  assert.equal(h.playMode, 'keyboard');

  const stream = makeStream();
  pending.resolve(stream);
  await request;
  await flush();

  assert.equal(stream.tracks[0].stopped, 1);
  assert.equal(h.mic, null);
  assert.equal(h.audioInstances.length, 0);
  assert.equal(h.playMode, 'keyboard');
  assert.equal(h.started, true);
  assert.equal(h.st.armed, true);
});

test('keyboard choice during calibration stops tracks and audio context', async () => {
  const h = makeHarness();
  const request = h.enableMic();
  await flush();
  assert.ok(h.mic, 'calibration should be in progress');

  const stream = h.streams[0];
  const context = h.audioInstances[0];
  h.setSignal({ freq: 110, amp: 0.3 });
  await h.clock.advance(100);
  h.readMic();

  h.clickKeyBtn();
  assert.equal(stream.tracks[0].stopped, 1);
  assert.equal(context.closeCount, 1);
  assert.equal(h.mic, null);
  assert.equal(h.getEl('miclevel').hidden, true);

  await h.clock.advance(5000);
  await request;
  await flush();

  assert.equal(h.playMode, 'keyboard');
  assert.equal(h.started, true);
  assert.equal(h.st.armed, true);
  assert.equal(h.audioInstances.length, 1, 'no second audio context');
  assert.equal(h.recog, null, 'calibration must not start speech recognition');
});

test('keyboard choice closes a pending stream before AudioContext.resume settles', async () => {
  const resumeGate = deferred();
  const h = makeHarness({ resume: () => resumeGate.promise });
  const request = h.enableMic();
  await flush();

  assert.ok(h.pendingMic, 'stream/context are registered before resume settles');
  assert.equal(h.mic, null);
  const stream = h.streams[0];
  const context = h.audioInstances[0];
  assert.equal(stream.tracks[0].stopped, 0);
  assert.equal(context.closeCount, 0);

  h.clickKeyBtn();

  assert.equal(stream.tracks[0].stopped, 1, 'tracks stop immediately');
  assert.equal(context.closeCount, 1, 'context closes immediately');
  assert.equal(h.pendingMic, null);
  assert.equal(h.mic, null);
  assert.equal(h.playMode, 'keyboard');
  assert.equal(h.started, true);
  assert.equal(h.st.armed, true);

  resumeGate.resolve();
  await request;
  await flush();

  assert.equal(h.playMode, 'keyboard');
  assert.equal(h.st.armed, true);
  assert.equal(h.started, true);
  assert.equal(h.audioInstances.length, 1, 'stale session creates no new context');
  assert.equal(h.getEl('modestatus').textContent, 'Allow microphone access');
  assert.equal(h.getUserMediaCalls(), 1);
});

test('stale getUserMedia rejection after keyboard choice keeps keyboard play alive', async () => {
  const gate = deferred();
  const h = makeHarness({ getUserMedia: () => gate.promise });
  const request = h.enableMic();
  h.clickKeyBtn();

  const failure = new Error('Permission denied');
  failure.name = 'NotAllowedError';
  gate.reject(failure);
  await request;
  await flush();

  assert.equal(h.playMode, 'keyboard');
  assert.equal(h.started, true);
  assert.equal(h.st.armed, true);
  assert.equal(h.mic, null);
  assert.equal(h.getEl('modestatus').textContent, 'Allow microphone access');
  assert.equal(h.getEl('start').style.display, 'none');
  assert.equal(h.getUserMediaCalls(), 1);
});

test('keyboard choice never requests the microphone', () => {
  const h = makeHarness();
  h.clickKeyBtn();
  assert.equal(h.getUserMediaCalls(), 0);
  assert.equal(h.mic, null);
  assert.equal(h.playMode, 'keyboard');
  assert.equal(h.started, true);
  assert.equal(h.st.armed, true);
  assert.equal(h.getEl('micst').textContent, 'Mic off · mouse + keyboard mode');
});

/* ------------------------------------------------------------------ */
/* Speech recognition                                                  */
/* ------------------------------------------------------------------ */

function makeSpeech(options = {}) {
  const instances = [];
  class FakeSpeechRecognition {
    constructor() {
      this.continuous = false;
      this.interimResults = false;
      this.lang = '';
      this.startCalls = 0;
      this.abortCalls = 0;
      this.throwOnStart = options.throwOnStart || null;
      instances.push(this);
    }
    start() {
      this.startCalls++;
      if (this.throwOnStart) throw this.throwOnStart;
    }
    abort() { this.abortCalls++; }
  }
  return { FakeSpeechRecognition, instances };
}

function beginListening(h) {
  h.setPlayMode('voice');
  h.setStarted(true);
  h.st.armed = false;
  h.startListening();
  return h.recog;
}

function speak(recognition, text) {
  recognition.onresult({
    resultIndex: 0,
    results: [{ 0: { transcript: text } }],
  });
}

test('speech recognition is continuous/interim en-US and writes the transcript', () => {
  const speech = makeSpeech();
  const h = makeHarness({ SpeechRecognition: speech.FakeSpeechRecognition });
  const recognition = beginListening(h);

  assert.ok(recognition instanceof speech.FakeSpeechRecognition);
  assert.equal(recognition.continuous, true);
  assert.equal(recognition.interimResults, true);
  assert.equal(recognition.lang, 'en-US');
  assert.equal(recognition.startCalls, 1);
  assert.equal(h.getEl('micst').textContent, 'Say START');
  assert.equal(h.getEl('heard').hidden, false);
  assert.equal(h.getEl('heard').textContent, 'Heard: …');

  speak(recognition, 'hello world');
  assert.equal(h.getEl('heard').textContent, 'Heard: hello world');
  assert.equal(h.counting, false, 'ordinary speech must not launch');
});

for (const word of ['start', 'launch', 'go']) {
  test(`"${word}" runs a 3-2-1 countdown then arms a two-second hold`, async () => {
    const speech = makeSpeech();
    const h = makeHarness({ SpeechRecognition: speech.FakeSpeechRecognition });
    const recognition = beginListening(h);

    speak(recognition, word);
    assert.equal(h.counting, true);

    const launchToasts = h.toasts.filter(entry => entry.text !== 'Say START');
    assert.deepEqual(launchToasts.map(entry => entry.text), ['3']);
    assert.equal(launchToasts[0].at, 0);

    await h.clock.advance(1000);
    await h.clock.advance(1000);
    await h.clock.advance(1000);

    assert.deepEqual(
      h.toasts.filter(entry => entry.text !== 'Say START')
        .map(entry => entry.text),
      ['3', '2', '1', 'Ignition'],
    );
    assert.equal(h.st.armed, true);
    assert.equal(h.holdT, 2);
    assert.equal(h.recog, recognition, 'recognition stays live at ignition');
    assert.equal(recognition.abortCalls, 0);
    assert.equal(h.getEl('micst').textContent, 'Mic on · scream, sing or hum');
    assert.equal(h.getEl('heard').hidden, false);

    const held = h.step(1, 0);
    assert.equal(held.thrust, 1, 'hold thrusts without voice input');
    near(h.holdT, 1, 1e-9);
    assert.equal(h.st.phase, 'launch');
    assert.equal(h.recog, recognition, 'hold still running at 1 s');

    h.step(1, 0);
    assert.equal(h.holdT, 0, 'hold ends after two seconds');
    assert.equal(h.recog, null, 'recognition stops when the hold expires');
    assert.equal(recognition.abortCalls, 1);
    assert.equal(h.getEl('heard').hidden, true);
  });
}

test('unsupported SpeechRecognition arms loud-launch', () => {
  const h = makeHarness();
  h.setPlayMode('voice');
  h.setStarted(false);
  h.beginGame();
  assert.equal(h.started, true);
  assert.equal(h.st.armed, false);
  h.startListening();

  assert.equal(h.loudLaunch, true);
  assert.equal(h.st.armed, true);
  assert.match(h.getEl('micst').textContent, /SpeechRecognition unsupported/);

  h.beginGame();
  h.beginGame();
  assert.equal(h.started, true);
  assert.equal(h.st.armed, true, 'repeated beginGame preserves loud-launch arming');
  assert.equal(h.loudLaunch, true);

  h.makeMic();
  h.st.phase = 'pad';
  h.st.armed = true;
  h.st.speed = 0;
  h.setSignal({ freq: 220, amp: 0.0566 });
  let result = h.step(0.016, 1);
  assert.equal(result.thrust, 0, 'quiet room must not launch');
  assert.equal(h.st.phase, 'pad');

  h.setSignal({ freq: 220, amp: 0.5 });
  result = h.step(0.016, 1);
  assert.ok(result.thrust > 0, 'loud sound should launch');
  assert.equal(h.st.phase, 'launch');
  assert.ok(h.st.speed > 0);
});

test('not-allowed stops retries and stays unarmed', async () => {
  const speech = makeSpeech();
  const h = makeHarness({ SpeechRecognition: speech.FakeSpeechRecognition });
  const recognition = beginListening(h);

  recognition.onerror({ error: 'not-allowed' });

  assert.equal(h.recog, null);
  assert.equal(recognition.abortCalls, 1);
  assert.equal(h.playMode, null);
  assert.equal(h.started, false);
  assert.equal(h.st.armed, false);
  assert.equal(h.getEl('modestatus').textContent, 'Voice error: not-allowed');
  assert.equal(h.getEl('heard').hidden, true);
  assert.equal(h.getEl('start').style.display, 'flex');

  await h.clock.advance(5000);
  await flush();
  assert.equal(recognition.startCalls, 1, 'no retry after not-allowed');
  assert.equal(speech.instances.length, 1);
  assert.equal(h.st.armed, false);
});

test('hard recognition errors after arming stop listening without resetting flight', async () => {
  for (const error of ['not-allowed', 'service-not-allowed', 'audio-capture']) {
    const speech = makeSpeech();
    const h = makeHarness({ SpeechRecognition: speech.FakeSpeechRecognition });
    const recognition = beginListening(h);
    speak(recognition, 'start');
    await h.clock.advance(3000);
    assert.equal(h.st.armed, true);
    assert.equal(h.holdT, 2);

    recognition.onerror({ error });

    assert.equal(h.recog, null);
    assert.equal(recognition.abortCalls, 1);
    assert.equal(h.playMode, 'voice', 'armed flight mode is preserved');
    assert.equal(h.started, true, 'game keeps running after an armed error');
    assert.equal(h.st.armed, true);
    assert.equal(h.holdT, 2, 'hold is not cancelled by a late recognition error');
    assert.notEqual(h.getEl('start').style.display, 'flex');
    assert.notEqual(h.getEl('modestatus').textContent, `Voice error: ${error}`);
    assert.ok(h.toasts.some(entry => entry.text === `Voice error: ${error}`));

    await h.clock.advance(1000);
    await flush();
    assert.equal(recognition.startCalls, 1, 'no retry after an armed error');
  }
});

test('recognition start failure keeps the exact error name and resets the mic flow', () => {
  const failure = new Error('blocked');
  failure.name = 'NotAllowedError';
  const speech = makeSpeech({ throwOnStart: failure });
  const h = makeHarness({ SpeechRecognition: speech.FakeSpeechRecognition });
  h.setPlayMode('voice');
  h.setStarted(true);
  h.startListening();

  assert.equal(h.recog, null);
  assert.equal(speech.instances[0].abortCalls, 1);
  assert.equal(h.playMode, null);
  assert.equal(h.started, false);
  assert.equal(h.st.armed, false);
  assert.equal(h.loudLaunch, false);
  assert.equal(h.getEl('modestatus').textContent, 'Voice error: NotAllowedError');
  assert.equal(h.getEl('start').style.display, 'flex');
});

test('silent recognition end retries, but never during the countdown', async () => {
  const speech = makeSpeech();
  const h = makeHarness({ SpeechRecognition: speech.FakeSpeechRecognition });
  const recognition = beginListening(h);

  recognition.onend();
  await h.clock.advance(249);
  assert.equal(recognition.startCalls, 1);
  await h.clock.advance(1);
  assert.equal(recognition.startCalls, 2, 'silence should restart listening');

  const second = makeSpeech();
  const h2 = makeHarness({ SpeechRecognition: second.FakeSpeechRecognition });
  const recognition2 = beginListening(h2);
  speak(recognition2, 'start');
  assert.equal(h2.counting, true);
  recognition2.onend();
  await h2.clock.advance(300);
  assert.equal(recognition2.startCalls, 1, 'no retry while counting down');
  await h2.clock.advance(2700);
  assert.equal(h2.recog, recognition2, 'countdown no longer aborts recognition');
  assert.equal(recognition2.abortCalls, 0);
  h2.step(1, 0);
  h2.step(1, 0);
  assert.equal(h2.recog, null);
  assert.equal(recognition2.abortCalls, 1);
});

test('a recognition failure during the countdown never arms the rocket', async () => {
  const speech = makeSpeech();
  const h = makeHarness({ SpeechRecognition: speech.FakeSpeechRecognition });
  const recognition = beginListening(h);
  speak(recognition, 'start');
  assert.equal(h.counting, true);

  recognition.onerror({ error: 'not-allowed' });
  assert.equal(h.counting, false, 'countdown is cancelled immediately');
  assert.equal(h.holdT, 0);
  assert.equal(h.recog, null);
  assert.equal(recognition.abortCalls, 1);
  assert.equal(h.playMode, null);
  assert.equal(h.started, false);
  assert.equal(h.st.armed, false, 'failure leaves it unarmed');
  assert.equal(h.getEl('start').style.display, 'flex');

  await h.clock.advance(4000);
  await flush();
  assert.equal(h.st.armed, false, 'a paused countdown must not arm later');
  assert.equal(h.holdT, 0);
  assert.equal(
    h.toasts.some(entry => entry.text === 'Ignition'),
    false,
    'cancelled timers never toast ignition',
  );
  assert.notEqual(
    h.getEl('micst').textContent,
    'Mic on · scream, sing or hum',
  );

  h.clickKeyBtn();
  assert.equal(h.playMode, 'keyboard');
  assert.equal(h.started, true);
  assert.equal(h.st.armed, true, 'restored card can start keyboard flight');
  assert.equal(h.getUserMediaCalls(), 0);
  h.keys.Space = true;
  h.step(0.05, 1);
  assert.equal(h.st.phase, 'launch');
});

/* ------------------------------------------------------------------ */
/* Frame input, steering and flight                                    */
/* ------------------------------------------------------------------ */

test('no play mode: loudness, Space and pointer cannot launch', () => {
  const h = makeHarness();
  h.makeMic();
  h.setSignal({ freq: 220, amp: 0.5 });
  h.setStarted(false);
  h.keys.Space = true;
  h.setPtr({ y: 100 });

  const result = h.step(0.05, 1);
  assert.equal(result.thrust, 0);
  assert.equal(h.st.phase, 'pad');
  assert.equal(h.st.speed, 0);
});

test('voice loudness and Space/pointer cannot bypass START', () => {
  const h = makeHarness();
  h.setPlayMode('voice');
  h.setStarted(true);
  h.st.armed = false;
  h.makeMic();

  h.setSignal({ freq: 220, amp: 0.5 });
  let result = h.step(0.05, 1);
  assert.equal(result.thrust, 0, 'loudness needs the START arm');
  assert.equal(h.st.phase, 'pad');
  assert.equal(h.st.speed, 0);

  h.setLoudLaunch(true);
  h.setSignal({ freq: 220, amp: 0.0566 });
  result = h.step(0.05, 1);
  assert.equal(result.thrust, 0, 'quiet room stays on the pad');

  h.setSignal({ freq: 220, amp: 0.5 });
  result = h.step(0.05, 1);
  assert.equal(result.thrust, 0, 'even loud sound stays unarmed');

  h.setLoudLaunch(false);
  h.keys.Space = true;
  h.setPtr({ y: 100 });
  result = h.step(0.05, 1);
  assert.equal(result.thrust, 0, 'Space/pointer cannot bypass START in voice mode');
  assert.equal(h.st.phase, 'pad');
});

test('keyboard Space and pointer launch', () => {
  const keyboard = makeHarness();
  keyboard.setPlayMode('keyboard');
  keyboard.setStarted(true);
  keyboard.st.armed = true;
  keyboard.keys.Space = true;
  let result = keyboard.step(0.05, 1);
  assert.equal(result.thrust, 1);
  assert.equal(keyboard.st.phase, 'launch');
  assert.ok(keyboard.st.speed > 0);

  const pointer = makeHarness();
  pointer.setPlayMode('keyboard');
  pointer.setStarted(true);
  pointer.st.armed = true;
  pointer.setPtr({ y: 100 });
  result = pointer.step(0.05, 1);
  assert.equal(result.thrust, 1);
  assert.equal(pointer.st.phase, 'launch');
  assert.ok(pointer.st.speed > 0);
});

test('arrows, W/S and pointer steer during cruise', () => {
  const h = makeHarness();
  h.setPlayMode('keyboard');
  h.setStarted(true);
  const st = h.st;
  st.armed = true;
  st.phase = 'cruise';
  st.speed = 20;
  st.turbo = 0;
  st.turboCd = 0;

  const stepSteer = (setup, expected, label) => {
    h.keys.ArrowUp = false;
    h.keys.ArrowDown = false;
    h.keys.KeyW = false;
    h.keys.KeyS = false;
    h.setPtr(null);
    st.ty = 0;
    st.thrust = 0;
    setup();
    h.step(0.1, 1);
    near(st.ty, expected, 1e-6, label);
  };

  stepSteer(() => { h.keys.ArrowUp = true; }, 2.6, 'ArrowUp');
  stepSteer(() => { h.keys.KeyW = true; }, 2.6, 'KeyW');
  stepSteer(() => { h.keys.ArrowDown = true; }, -2.6, 'ArrowDown');
  stepSteer(() => { h.keys.KeyS = true; }, -2.6, 'KeyS');
  stepSteer(() => { h.setPtr({ y: 150 }); }, 3.6, 'pointer');
});

test('T triggers turbo and R repairs', () => {
  const h = makeHarness();
  h.setPlayMode('keyboard');
  h.setStarted(true);
  const st = h.st;
  st.armed = true;
  st.phase = 'cruise';
  st.speed = 10;
  st.turbo = 0;
  st.turboCd = 0;

  h.dispatchKey('KeyT');
  assert.equal(st.turboReq, true);
  const result = h.step(0.016, 1);
  assert.ok(st.turbo > 2.9, 'turbo timer starts');
  assert.equal(st.turboReq, false);
  assert.ok(st.speed > 10, 'turbo accelerates in cruise');
  assert.ok(result.thrust >= 1);

  st.hull = 25;
  st.critical = true;
  h.dispatchKey('KeyR');
  assert.equal(st.hull, 100);
  assert.equal(st.critical, false);
  assert.ok(h.toasts.some(entry => entry.text === 'Repair crew · hull restored'));
});

test('voice silence eases into downward drift and never stalls cruise', () => {
  const h = makeHarness();
  h.setPlayMode('voice');
  h.makeMic();
  h.setSignal(makeSilence());
  h.setStarted(true);
  Object.assign(h.st, { armed: true, phase: 'cruise', speed: 50, y: 2, ty: 2 });
  const result = h.step(0.05, 1);
  assert.equal(result.thrust, 0);
  assert.ok(h.st.speed < 50 && h.st.speed >= 14);
  near(h.st.ty, 1.875, 1e-6, 'silence drifts the target down');
  near(h.st.y, 1.975, 1e-6, 'rocket keeps the original dt*4 easing');
  h.step(0.05, 1);
  near(h.st.y, 1.93, 1e-6, 'no sudden drop');
  const pad = makeHarness();
  pad.clickKeyBtn();pad.st.speed = 4;
  pad.step(0.1, 1);
  near(pad.st.speed, 3.5, 1e-9, 'pre-orbit coast remains unchanged');
});

test('shouting and mixed voices steer via the calibrated spectral centroid', () => {
  const h = makeHarness();
  const mic = h.makeMic({ v: 0.6 });
  h.setSignal({
    amp: 0.15, noise: true,
    partials: [{ f: 131, a: 1 }, { f: 239, a: 1 }, { f: 421, a: 1 }],
  });
  const spectrum = [{ bin: 6, db: -20 }, { bin: 11, db: -22 }, { bin: 20, db: -25 }];
  h.setSpectrum(spectrum);h.readMic();
  const power = point => 10 ** (point.db / 10);
  const centroid = spectrum.reduce((sum, point) => sum + point.bin * 44100 / 2048 * power(point), 0) /
    spectrum.reduce((sum, point) => sum + power(point), 0);
  const target = Math.log2(centroid / 110) / Math.log2(880 / 110);
  assert.equal(mic.note, 'Roar');
  assert.ok(mic.th > 0.5);
  near(mic.v, 0.6 + (target - 0.6) * 0.35, 0.002);
});

function voiceCruise(v = 0.5, amp = 0.1) {
  const h = makeHarness({ halfHeight: 1000 });
  h.setPlayMode('voice');h.setStarted(true);
  Object.assign(h.st, { armed: true, phase: 'cruise', speed: 40, orbitAt: -3000 });
  h.makeMic({ v, history: Array(5).fill(v) });
  h.setSignal({ freq: hzForLogPosition(v), amp });
  return h;
}

test('voice immediately chooses an absolute height target and eases the rocket at dt*4', () => {
  const lim = 1000 * 0.72;
  for (const v of [0, 0.25, 0.5, 0.75, 1]) {
    const h = voiceCruise(v);
    const target = (v * 2 - 1) * lim;
    h.step(0.05, 1);
    near(h.st.ty, target, 1e-6, `pitch ${v} position target`);
    near(h.st.y, target * 0.2, 1e-6, 'first frame moves without a spring or delay');
    h.step(0.05, 1);
    near(h.st.y, target * 0.36, 1e-6, 'only the original easing remains');
  }
});

test('3% full-range hysteresis ignores small target changes but accepts real moves instantly', () => {
  const lim = 1000 * 0.72;
  for (const fraction of [-0.06, -0.04, 0.04, 0.06]) {
    const h = voiceCruise();
    h.st.y = h.st.ty = fraction * lim;
    h.step(0.05, 1);
    near(h.st.ty, fraction * lim, 1e-6, 'changes at or below the threshold stay put');
    near(h.st.y, fraction * lim, 1e-6);
  }
  for (const fraction of [-0.0601, 0.0601]) {
    const h = voiceCruise();
    h.st.y = h.st.ty = fraction * lim;
    h.step(0.05, 1);
    assert.equal(h.st.ty, 0, 'larger moves update the target in the same frame');
    near(h.st.y, fraction * lim * 0.8, 1e-6);
  }
});

test('target hysteresis follows the current height, not a center hover deadzone', () => {
  const h = voiceCruise(0.6);
  const lim = 1000 * 0.72;
  h.st.y = h.st.ty = 0;
  h.step(0.05, 1);
  near(h.st.ty, 0.2 * lim, 1e-6, 'a note within the former hover band still moves');
});

test('cruise speed is 40 for quiet or loud voice, Space, and pointer thrust', () => {
  for (const amp of [0.02, 0.05, 0.1, 0.18]) {
    const h = voiceCruise(0.5, amp);
    h.st.speed = 39;
    h.step(0.05, 1);
    near(h.st.speed, 39.04, 1e-6, 'volume-independent acceleration');
    h.st.speed = 40;
    for (let i = 0; i < 10; i++) h.step(0.05, 1);
    assert.equal(h.st.speed, 40);
  }
  for (const pointer of [false, true]) {
    const h = makeHarness();
    h.clickKeyBtn();h.st.phase = 'cruise';h.st.speed = 40;
    if (pointer) h.dispatchPointer('pointerdown');else h.keys.Space = true;
    h.step(0.05, 1);
    assert.equal(h.st.speed, 40);
  }
});

test('unpowered orbit eases toward 14 and can never go below it', () => {
  for (const mode of ['voice', 'keyboard']) {
    const h = makeHarness();
    h.setPlayMode(mode);h.setStarted(true);
    Object.assign(h.st, { armed: true, phase: 'cruise', speed: 40, critical: true });
    if (mode === 'voice') { h.makeMic();h.setSignal(makeSilence()); }
    for (let i = 0; i < 1000; i++) {
      h.step(0.05, 1);
      assert.ok(h.st.speed >= 14 && h.st.speed < 40);
    }
    near(h.st.speed, 14, 0.001);
  }
  const h = makeHarness();
  h.clickKeyBtn();Object.assign(h.st, { phase: 'launch', alt: 30, speed: 2 });
  h.step(0.05, 1);
  assert.equal(h.st.phase, 'cruise');
  assert.equal(h.st.speed, 14);
});

test('pitch boost needs 600 ms at 0.93 or above and retains the existing one-second tail', async () => {
  const h = voiceCruise(0.93);
  h.holdVoice(0.93, 0.4);
  assert.equal(h.step(0.05, 1).boost, false);
  await h.clock.advance(599);
  assert.equal(h.step(0.05, 1).boost, false);
  await h.clock.advance(1);
  let result = h.step(0.05, 1);
  assert.equal(result.boost, true);
  assert.equal(result.fast, true);
  assert.equal(result.turbo, false);
  h.st.speed = 70;h.step(0.05, 1);
  assert.equal(h.st.speed, 70);
  for (let i = 0; i < 10; i++) {
    await h.clock.advance(100);assert.equal(h.step(0.05, 1).boost, true);
  }
  assert.equal(h.toasts.filter(entry => entry.text === 'Boost').length, 1);
  h.holdVoice(0.93, 0);
  await h.clock.advance(999);
  result = h.step(0.05, 1);
  assert.equal(result.boost, true);
  await h.clock.advance(1);
  assert.equal(h.step(0.05, 1).boost, false);
  assert.ok(h.st.speed < 70 && h.st.speed >= 14);
});

test('orbit entry caps speed at 40 and suppresses pitch boost for three seconds', async () => {
  const h = voiceCruise(0.95);
  h.holdVoice(0.95, 0.5);
  Object.assign(h.st, { phase: 'launch', alt: 30, speed: 120, orbitAt: null });
  h.step(0.05, 1);
  assert.equal(h.st.phase, 'cruise');
  assert.equal(h.st.speed, 40);
  assert.equal(h.step(0.05, 1).boost, false);
  await h.clock.advance(2999);
  assert.equal(h.step(0.05, 1).boost, false);
  await h.clock.advance(1);
  assert.equal(h.step(0.05, 1).boost, false, 'grace-period pitch does not pre-charge boost');
  await h.clock.advance(599);
  assert.equal(h.step(0.05, 1).boost, false);
  await h.clock.advance(1);
  assert.equal(h.step(0.05, 1).boost, true);
});

test('loudness alone cannot boost even well after reaching orbit', async () => {
  const h = voiceCruise();
  h.setSignal({ noise: true, amp: 0.5 });
  h.setSpectrum([{ bin: 20, db: -20 }]);
  for (let i = 0; i < 10; i++) {
    await h.clock.advance(200);
    assert.equal(h.step(0.05, 1).boost, false);
    assert.ok(h.mic.th > 1);
    assert.ok(h.mic.v < 0.93);
  }
  assert.equal(h.toasts.filter(entry => entry.text === 'Boost').length, 0);
});

test('loud SFX freezes voice steering and blocks boost until released', async () => {
  const h = voiceCruise(0.9);
  h.st.y = h.st.ty = 0;
  h.holdVoice(0.2, 0.4);
  h.setSfxLoud(true);
  h.step(0.05, 1);
  assert.equal(h.st.ty, 0, 'pitch cannot steer while a loud effect is gated');
  assert.equal(h.st.pitchBoostAt, null);
  h.holdVoice(0.95, 0.5);
  for (let i = 0; i < 16; i++) { await h.clock.advance(50); h.step(0.05, 1); }
  assert.equal(h.st.pitchBoostAt, null, 'gated loudness cannot pre-charge boost');
  assert.equal(h.st.boostUntil, 0);
  h.setSfxLoud(false);
  for (let i = 0; i < 13; i++) { await h.clock.advance(50); h.step(0.05, 1); }
  assert.ok(h.st.pitchBoostAt !== null, 'steering resumes after the gate');
  assert.ok(h.st.boostUntil > 0, 'boost resumes after the gate');
});

test('dropping below 0.93 or going silent resets the pitch-boost hold', async () => {
  for (const [v, th] of [[0.9299, 1.3], [0.95, 0]]) {
    const h = voiceCruise(0.95);
    h.holdVoice(0.95, 0.5);h.step(0.05, 1);
    await h.clock.advance(500);
    h.holdVoice(v, th);assert.equal(h.step(0.05, 1).boost, false);
    await h.clock.advance(200);
    assert.equal(h.step(0.05, 1).boost, false);
    h.holdVoice(0.95, 0.5);h.step(0.05, 1);
    await h.clock.advance(599);
    assert.equal(h.step(0.05, 1).boost, false);
    await h.clock.advance(1);
    assert.equal(h.step(0.05, 1).boost, true);
  }
});

test('keyboard and voice keep idle flames; Space and canvas presses burn at full thrust', () => {
  const h = makeHarness();
  h.clickKeyBtn();assert.equal(h.engineFlame(false), 0, 'no flame before launch');
  for (const phase of ['launch', 'cruise']) {
    h.st.phase = phase;h.st.thrust = 0;
    assert.equal(h.engineFlame(false), 0.55);
    h.keys.Space = true;
    assert.equal(h.engineFlame(false), 1);
    h.keys.Space = false;h.dispatchPointer('pointerdown');
    assert.equal(h.step(0.05, 1).flame, 1);
    h.dispatchPointer('pointerup');h.st.thrust = 0;
    assert.equal(h.engineFlame(false), 0.55);
  }
  const voice = voiceCruise();
  voice.setSignal(makeSilence());
  assert.equal(voice.step(0.05, 1).flame, 0.25);
  near(voice.engineFlame(true), 0.25 * 1.7, 1e-6, 'boost/turbo lengthens the flame');
});

test('cancelled or lost canvas pointers stop thrust instead of sticking', () => {
  for (const type of ['pointercancel', 'lostpointercapture']) {
    const h = makeHarness();
    h.clickKeyBtn();h.dispatchPointer('pointerdown');
    assert.equal(h.step(0.05, 1).thrust, 1);
    h.dispatchPointer(type);
    assert.equal(h.step(0.05, 1).thrust, 0);
  }
});

test('held keyboard steering still overrides the microphone without target resets', () => {
  for (const [key, direction] of [['ArrowUp', 1], ['KeyW', 1], ['ArrowDown', -1], ['KeyS', -1]]) {
    const h = voiceCruise();
    h.dispatchKey(key);
    for (let i = 0; i < 40; i++) h.step(0.05, 1);
    near(h.st.ty, direction * 26 * 0.05 * 40, 1e-6, key);
  }
});
