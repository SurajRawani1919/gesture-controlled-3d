# Gesture Controlled 3D

Real-time interactive hand-tracking visuals in the browser — control a 3D scene with your webcam and hand gestures.

## Features

- Dual-hand gesture controls
- Live MediaPipe-style hand landmark overlay
- Three.js wireframe cube with swipeable visual modes (flower, dragon, butterfly, tree)
- Webcam-driven interaction (no install)

## Gestures

| Hand | Gesture | Action |
|------|---------|--------|
| Left | Thumb + index | Show / move the object |
| Right | Open finger / swipe | Change visual mode |

## Tech stack

- **MediaPipe Tasks Vision** — hand landmarks
- **Three.js** — WebGL scene & shaders
- **Vite** — dev server (HTTPS for camera)
- **JavaScript (ES modules)** — gesture + render loop
- **HTML5 Canvas / Webcam API** — overlay & camera

## Setup

```bash
npm install
npm run dev
```

Open the HTTPS URL in **Chrome** or **Edge**, allow camera access, then use the gestures above.

## Scripts

- `npm run dev` — start local HTTPS server
- `npm run build` — production build
- `npm run preview` — preview production build
