# Pitch Black

![Pitch Black: fly with your voice](logo.svg)

A browser space-flight game with a particle-built rocket, Earth, and a star-filled universe. Launch from Earth, fly toward the Moon, and dodge obstacles using your voice, hands, or keyboard.

## Run

The game runs as a static page from `index.html`. No build step or application backend is required. Serve this folder with any static web server, or publish it with a static host such as GitHub Pages.

Use HTTPS or localhost for microphone and camera access, and grant the browser permissions when prompted. An internet connection is required to load Three.js, fonts, and the optional MediaPipe body-tracking dependencies.

## Controls

| Input | Action |
| --- | --- |
| Voice | Choose Voice, hum your lowest and highest notes for 2.5 seconds each, then say START, LAUNCH, or GO. After the 3-2-1 countdown, loudness controls thrust and pitch steers up or down. Silence slows the rocket and lets it drift down. |
| Mouse + keyboard | Choose this mode to play without microphone access. Hold Space or the mouse button for thrust; use Up / Down, W / S, or vertical mouse dragging to steer during cruise. |
| T | Activate turbo during cruise when ready. |
| R | Repair the rocket and restore its hull. |
| Hands / body (optional) | The camera button is hidden for now. C still enables existing body tracking: raised hands provide thrust, hand height steers, and alternating hands triggers turbo. |
| C | Enable the camera. |
| Q | Switch rendering quality. |
| Pointer / touch | Hold on the game canvas for thrust; move vertically to steer during cruise. |

Voice mode displays the mic level, current note (or Roar for noisy sounds), and recognized speech while waiting for START. If speech recognition is unsupported, a loud sound can launch after calibration. Microphone errors return to the mode card so you can retry or choose Mouse + keyboard.

For local play, run `python3 -m http.server 8000`, then open http://localhost:8000 in Chrome. Microphone input is processed in the browser; Chrome's speech-recognition service may send speech to its provider.

## Sound effects

`sounds/` holds MP3 effects (44.1 kHz stereo) for the game's events. They are not wired into the game yet. In Voice mode, play them quietly or through headphones, because the mic runs without echo cancellation and would pick them up.

| File | Use |
| --- | --- |
| `countdown-beep.mp3` | Each 3-2-1 countdown tick |
| `ignition.mp3` | Launch: igniter crack, then a swelling rocket roar |
| `engine-loop.mp3` | Engine thrust; loops seamlessly (set `loop`, scale volume with thrust) |
| `turbo.mp3` | Turbo spool-up whoosh ending in a kick |
| `boost.mp3` | Short boost burst |
| `impact.mp3` | Asteroid hits the hull: thump and metal clang |
| `explosion.mp3` | Asteroid smashed: blast, falling rumble, debris |
| `hull-critical.mp3` | Two-tone warning for low hull |
| `repair.mp3` | Hull restored: rising bell arpeggio |
| `powerup.mp3` | Moon power collected |
| `power-missed.mp3` | Moon power missed |
| `orbit-reached.mp3` | Orbit reached: chord swell with bells |
| `systems-online.mp3` | Systems back online: power-up hum and chirp |
| `flyby.mp3` | Passing a planet or visitor (pans left to right) |
| `ui-click.mp3` | Button and card taps |
| `ui-confirm.mp3` | Mode chosen or calibration done |
