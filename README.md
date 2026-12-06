# Pitch Black

A browser space-flight game with a particle-built rocket, Earth, and a star-filled universe. Launch from Earth, fly toward the Moon, and dodge obstacles using your voice, hands, or keyboard.

## Run

The game runs as a static page from `index.html`. No build step or application backend is required. Serve this folder with any static web server, or publish it with a static host such as GitHub Pages.

Use HTTPS or localhost for microphone and camera access, and grant the browser permissions when prompted. An internet connection is required to load Three.js, fonts, and the optional MediaPipe body-tracking dependencies.

## Controls

| Input | Action |
| --- | --- |
| Scream, sing, or hum | Enable the mic, then use loudness for thrust and pitch to steer up or down. |
| Hands / body | Enable the camera. Raise both hands for thrust; hand height steers during cruise. Sway for thrust, or alternate your hands up and down in a “6-7” gesture for turbo. |
| Space + Up / Down arrows | Hold Space to launch and thrust; use Up / Down to steer during cruise. W / S also steer. |
| T | Activate turbo during cruise when ready. |
| R | Repair the rocket and restore its hull. |
| M | Enable the microphone. |
| C | Enable the camera. |
| Q | Switch rendering quality. |
| Pointer / touch | Hold on the game canvas for thrust; move vertically to steer during cruise. |

Choose **Play with keyboard** to play without microphone or camera access.
