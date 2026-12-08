'use strict';

// Execute the real asteroid trajectory, spawn, and scheduling code.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const DEG = Math.PI / 180;

const SOURCE = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8');

function extractFunction(name) {
  const match = new RegExp('function\\s+' + name + '\\s*\\(').exec(SOURCE);
  assert.ok(match, `source is missing function ${name}`);
  const start = match.index;
  let depth = 0;
  let i = SOURCE.indexOf('{', start);
  assert.ok(i > start, `function ${name} has no body`);
  for (; i < SOURCE.length; i++) {
    if (SOURCE[i] === '{') depth++;
    else if (SOURCE[i] === '}' && --depth === 0) return SOURCE.slice(start, i + 1);
  }
  assert.fail(`function ${name} has unbalanced braces`);
}

const TRAJECTORY_SRC = extractFunction('asteroidTrajectory');
const SPAWN_SRC = extractFunction('spawnAsteroid');

// Actual extracted source, no reimplementation.
const asteroidTrajectory = new Function('Math', `${TRAJECTORY_SRC}\nreturn asteroidTrajectory;`)(Math);

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seededMath(rng) {
  const m = Object.create(Math);
  m.random = rng;
  return m;
}

function makePool() {
  const pool = [];
  for (let i = 0; i < 12; i++) {
    const g = {
      visible: false,
      position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
      scale: { v: 1, setScalar(v) { this.v = v; } },
      rotation: { x: 0, y: 0, z: 0 },
    };
    pool.push({
      g,
      p: {},
      o: { visible: false },
      m: { uniforms: { uExp: { value: 0 } } },
      vel: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
      spin: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
      s: 1,
      alive: false,
      exp: false,
      t: 0,
      id: 0,
      aimed: false,
    });
  }
  return pool;
}

function buildSpawn(asteroids, viewHalf, st, rnd, MathImpl) {
  return new Function(
    'asteroids', 'viewHalf', 'st', 'rnd', 'Math', 'camera',
    `${TRAJECTORY_SRC}\n${SPAWN_SRC}\nreturn { asteroidTrajectory, spawnAsteroid };`,
  )(asteroids, viewHalf, st, rnd, MathImpl, { position: { z: 34 } });
}

function clearanceFor(size) {
  return 5 + size * 1.05 + 0.75;
}

function crossingY(tr) {
  return tr.y + (tr.vy / Math.abs(tr.vx)) * tr.x;
}

function assertTrajectory(tr, hw, hh, y, size, aimed) {
  const clearance = clearanceFor(size);
  assert.equal(Number.isFinite(tr.x) && Number.isFinite(tr.y) && Number.isFinite(tr.z), true, 'finite start');
  assert.equal(Number.isFinite(tr.vx) && Number.isFinite(tr.vy), true, 'finite velocity');
  assert.equal(tr.vz, 0, 'no depth velocity');
  assert.equal(tr.aimed, aimed, 'aimed flag is preserved');

  assert.ok(tr.vx < 0, 'always travels left');
  assert.ok(Math.abs(tr.vx) > 1, 'never a vertical path');
  assert.ok(tr.x >= Math.max(hw + 4, clearance + 8) - 1e-9, 'starts right of the screen and clearance');

  // Only the three allowed families: shallow right, top-right, bottom-right.
  const slope = tr.vy / Math.abs(tr.vx);
  const angle = Math.abs(Math.atan(slope)) / DEG;
  assert.ok(angle <= 10 + 1e-9 || (angle >= 40 - 1e-9 && angle <= 50 + 1e-9), `unexpected angle ${angle}`);
  if (angle > 10) {
    if (tr.vy < 0) assert.ok(tr.y >= hh + 4 - 1e-9, 'top-right spawns above the screen');
    else assert.ok(tr.y <= -hh - 4 + 1e-9, 'bottom-right spawns below the screen');
  }

  assert.ok(Math.abs(crossingY(tr) - y) <= 3 + 1e-9, 'crosses the rocket lane within +/-3');

  const toClearance = (tr.x - clearance) / Math.abs(tr.vx);
  assert.ok(toClearance >= 1.35 - 1e-9, `warning ${toClearance}s is below 1.35s`);
  assert.ok(Math.abs(tr.warning - toClearance) < 1e-9, 'warning reports time to clearance');
  assert.ok((tr.x + tr.vx * 0.05 - clearance) / Math.abs(tr.vx) >= 1.3 - 1e-9, 'still >=1.3s after the spawn frame');

  if (aimed) assert.ok(Math.abs(tr.z) <= 0.3 + 1e-12, 'aimed rocks stay near the rocket plane');
  else assert.ok(tr.z <= -12 + 1e-12 && tr.z >= -24 - 1e-12, 'extra rocks stay deeply z-separated');
}

test('seeded trajectories only use the allowed right-hand families and stay safe for 1.35s', () => {
  const hhs = [4, 10, 14.08, 25];
  const aspects = [0.5, 1, 4 / 3, 16 / 9, 21 / 9];
  const sizes = [0.8, 1.45, 2.1];
  const speeds = [14, 40, 62, 70];
  const yFactors = [-0.72, 0, 0.72];
  const seen = { horizontalLeft: false, horizontalRight: false, topRight: false, bottomRight: false };

  for (const hh of hhs) {
    for (const aspect of aspects) {
      const hw = hh * aspect;
      for (const yFactor of yFactors) {
        const y = hh * yFactor;
        for (const size of sizes) {
          for (const speed of speeds) {
            for (let seed = 1; seed <= 6; seed++) {
              const rng = mulberry32(seed * 2654435761 + Math.round(hh * 97 + aspect * 31 + size * 13 + speed));
              for (const aimed of [true, false]) {
                const tr = asteroidTrajectory(hw, hh, y, size, speed, aimed, rng);
                assertTrajectory(tr, hw, hh, y, size, aimed);

                const slope = tr.vy / Math.abs(tr.vx);
                if (Math.abs(Math.atan(slope)) / DEG <= 10 + 1e-9) {
                  if (slope < 0) seen.horizontalLeft = true;
                  else seen.horizontalRight = true;
                } else if (slope < 0) seen.topRight = true;
                else seen.bottomRight = true;
              }
            }
          }
        }
      }
    }
  }

  assert.ok(seen.horizontalLeft && seen.horizontalRight, 'covers both shallow horizontal slopes');
  assert.ok(seen.topRight && seen.bottomRight, 'covers both diagonal families');
});

test('warning time reaches both the 1.35s cap and a long slack extreme', () => {
  const sequence = values => {
    let i = 0;
    return () => values[i++ % values.length];
  };
  const HORIZONTAL = [0.1, 0.5, 0.5, 0.5, 0.5];

  const capped = asteroidTrajectory(10, 8, 0, 2.1, 70, true, sequence(HORIZONTAL));
  const cappedClearance = clearanceFor(2.1);
  const cappedTime = (capped.x - cappedClearance) / Math.abs(capped.vx);
  assert.ok(Math.abs(cappedTime - 1.35) < 1e-9, `expected the 1.35s cap, got ${cappedTime}`);
  assert.ok(Math.abs(capped.warning - 1.35) < 1e-9);
  assert.ok((capped.x + capped.vx * 0.05 - cappedClearance) / Math.abs(capped.vx) >= 1.3 - 1e-9);

  const slack = asteroidTrajectory(100, 20, 0, 0.8, 14, true, sequence(HORIZONTAL));
  const slackClearance = clearanceFor(0.8);
  const slackTime = (slack.x - slackClearance) / Math.abs(slack.vx);
  assert.ok(slackTime > 3, `expected a long warning, got ${slackTime}`);
  assert.ok(Math.abs(slack.warning - slackTime) < 1e-9);
});

function assertFreshSpawn(a, hw, hh, y) {
  const clearance = clearanceFor(a.s);
  const tr = {
    x: a.g.position.x,
    y: a.g.position.y,
    z: a.g.position.z,
    vx: a.vel.x,
    vy: a.vel.y,
    vz: a.vel.z,
    aimed: a.aimed,
    warning: (a.g.position.x - clearance) / Math.abs(a.vel.x),
  };
  assertTrajectory(tr, hw, hh, y, a.s, a.aimed);
  assert.equal(a.m.uniforms.uExp.value, -1, 'explosion timer reset');
  assert.equal(a.o.visible, true, 'occluder restored');
  assert.equal(a.alive, true, 'alive restored');
  assert.equal(a.exp, false, 'not exploding');
  assert.equal(a.g.visible, true, 'visible');
  assert.equal(a.g.scale.v, a.s, 'group scale matches collision size');
  assert.ok(a.id >= 1, 'gets an id');
  assert.ok(a.spin.x >= -1 && a.spin.x <= 1 && a.spin.y >= -1 && a.spin.y <= 1 && a.spin.z >= -1 && a.spin.z <= 1, 'spin bounded');
}

test('real spawnAsteroid caps visible aimed rocks at two and keeps every extra at safe depth', () => {
  const hw = 32;
  const hh = 14;
  const pool = makePool();
  const rng = mulberry32(0xa5701d);
  const st = { y: 2.5, speed: 40, nextId: 1 };
  const { spawnAsteroid } = buildSpawn(pool, () => [hw, hh], st, (a = 0, b = 1) => a + rng() * (b - a), seededMath(rng));

  const visible = () => pool.filter(a => a.g.visible);
  const visibleAimed = () => pool.filter(a => a.g.visible && a.alive && a.aimed).length;
  const seenIds = new Set();

  function spawnNew() {
    const before = visible();
    spawnAsteroid();
    const fresh = pool.filter(a => a.g.visible && !before.includes(a));
    assert.equal(fresh.length, 1, 'one unused pooled rock is activated');
    assert.ok(!seenIds.has(fresh[0].id), 'pooled object gets a fresh id');
    seenIds.add(fresh[0].id);
    return fresh[0];
  }

  for (let i = 0; i < 12; i++) {
    const a = spawnNew();
    assertFreshSpawn(a, hw, hh, st.y);
    assert.ok(visibleAimed() <= 2, `at most two aimed rocks after spawn ${i + 1}`);
  }

  assert.equal(visible().length, 12, 'pool is full');
  assert.equal(visibleAimed(), 2, 'exactly two aimed rocks in a full pool');
  const extras = pool.filter(a => a.g.visible && !a.aimed);
  assert.equal(extras.length, 10);
  for (const a of extras) {
    assert.ok(a.g.position.z <= -12 + 1e-12 && a.g.position.z >= -24 - 1e-12, 'extra rock is deeply z-separated');
  }

  assert.equal(spawnAsteroid(), undefined, 'pool exhaustion returns without touching anything');
  assert.equal(visible().length, 12);

  // Recycle one aimed rock: the replacement must take the free aimed slot.
  const aimed = pool.filter(a => a.g.visible && a.aimed);
  aimed[0].g.visible = false;
  aimed[0].alive = false;
  const aimedReplacement = spawnNew();
  assert.equal(aimedReplacement.aimed, true, 'freed aimed slot is refilled');
  assert.equal(visibleAimed(), 2);

  // Recycle a safe extra: the replacement stays safe while two aimed are live.
  const extra = pool.filter(a => a.g.visible && a.alive && !a.aimed)[0];
  extra.g.visible = false;
  extra.alive = false;
  const extraReplacement = spawnNew();
  assert.equal(extraReplacement.aimed, false, 'third simultaneous rock must be safe-depth');
  assertFreshSpawn(extraReplacement, hw, hh, st.y);
  assert.equal(visibleAimed(), 2);

  // With no aimed rocks alive, the next two spawns are both aimed.
  for (const a of pool.filter(a => a.g.visible && a.alive && a.aimed)) {
    a.g.visible = false;
    a.alive = false;
  }
  const first = spawnNew();
  const second = spawnNew();
  assert.equal(first.aimed, true);
  assert.equal(second.aimed, true);
  assert.equal(visibleAimed(), 2);
});

test('actual spawn scheduling produces about 35% fewer asteroids', () => {
  const start = SOURCE.indexOf("if(st.phase==='cruise'&&!gravitySlowing()){st.spawn-=");
  const end = SOURCE.indexOf('let ti=', start);
  assert.ok(start >= 0 && end > start);
  const schedule = new Function('st', 'dt', 'close', 'spawnAsteroid', 'rnd', 'gravitySlowing', SOURCE.slice(start, end));
  const current = { phase: 'cruise', speed: 40, spawn: 1.45 };
  let fresh = 0, old = 0, oldTimer = 1.45;
  const spawn = () => { fresh++; };
  for (let i = 0; i < 10000; i++) {
    schedule(current, 0.01, 0, spawn, () => 1.45, () => false);
    oldTimer -= 0.01 * (0.7 + 40 / 30);
    if (oldTimer <= 0) { old++;oldTimer = 1.45; }
  }
  assert.ok(fresh / old >= 0.64 && fresh / old <= 0.66, `${fresh} spawns versus ${old} before`);
});

test('safe-depth rocks start beyond the right edge at their actual depth', () => {
  for (const cameraZ of [28, 34]) for (const aspect of [0.5, 16 / 9, 21 / 9]) {
    const hh = 14, hw = hh * aspect;
    for (let seed = 1; seed <= 100; seed++) {
      const tr = asteroidTrajectory(hw, hh, -8, 2.1, 70, false, mulberry32(seed), cameraZ);
      const depthScale = (cameraZ - tr.z) / cameraZ;
      assert.ok(tr.x >= hw * depthScale + 4 - 1e-9, 'no mid-screen materialization');
      assertTrajectory(tr, hw, hh, -8, 2.1, false);
    }
  }
});
