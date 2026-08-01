import { createHandTracker, readReelGestures, startCamera } from "./handTracker.js";
import { createHandOverlay } from "./handOverlay.js";
import { createVisualScene } from "./scene.js";

const video = document.getElementById("webcam");
const canvas = document.getElementById("scene");
const handsCanvas = document.getElementById("hands");
const modeLabel = document.getElementById("modeLabel");
const modeDots = document.getElementById("modeDots");
const statusEl = document.getElementById("status");
const hint = document.getElementById("hint");
const startBtn = document.getElementById("startBtn");
const startOverlay = document.getElementById("startOverlay");
const startHelp = document.getElementById("startHelp");
const openUrl = document.getElementById("openUrl");

openUrl.textContent = window.location.href;

const visual = createVisualScene(canvas, video);
const overlay = createHandOverlay(handsCanvas, video);

for (const [i, mode] of visual.MODES.entries()) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.textContent = mode.emoji;
  btn.title = mode.label;
  btn.addEventListener("click", () => {
    const m = visual.setMode(i);
    modeLabel.textContent = m.label;
    syncDots();
  });
  modeDots.appendChild(btn);
}

function syncDots() {
  [...modeDots.children].forEach((btn, i) => {
    btn.classList.toggle("active", visual.MODES[i].id === visual.getMode().id);
  });
}
syncDots();
modeLabel.textContent = visual.getMode().label;

let lastChange = false;
let changeCooldown = 0;
let handsSeen = false;
let starting = false;
let lastStatus = "";
let lastStatusAt = 0;

function setStatus(text, force = false) {
  if (!force && text === lastStatus) return;
  const now = performance.now();
  // Throttle live tracking text — DOM writes every detect were a lag source
  if (!force && now - lastStatusAt < 150) return;
  lastStatusAt = now;
  lastStatus = text;
  statusEl.textContent = text;
}

let lastFrame = performance.now();
function loop(now) {
  const dt = Math.min(0.05, (now - lastFrame) / 1000);
  lastFrame = now;
  // Overlay paints every frame from smoothed landmarks (AI updates targets separately)
  overlay.tick(dt);
  visual.render(now);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);

function isLikelyEmbeddedBrowser() {
  const ua = navigator.userAgent || "";
  const noMedia = !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia;
  return noMedia || /Electron/i.test(ua);
}

function showError(message) {
  setStatus(message);
  hint.classList.remove("hidden");
  hint.innerHTML = `<p>${message}</p><p class="muted">Copy the URL below into Chrome or Edge.</p>`;
  startHelp.textContent = message;
  startOverlay.classList.remove("hidden");
  startBtn.disabled = false;
  startBtn.textContent = "Try again";
}

async function boot() {
  if (starting) return;
  starting = true;
  startBtn.disabled = true;
  startBtn.textContent = "Starting…";
  startHelp.textContent = "Waiting for camera permission…";

  try {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw Object.assign(
        new Error("This preview cannot access the webcam. Open this URL in Chrome or Edge."),
        { name: "NotSupportedError" }
      );
    }

    setStatus("requesting camera…", true);
    await startCamera(video);
    setStatus("camera live — loading hand model…", true);
    startHelp.textContent = "Loading hand tracking…";
    startOverlay.classList.add("hidden");

    const tracker = await createHandTracker({
      video,
      onError(err) {
        console.error(err);
        showError(err?.message || "Hand tracking failed to load");
      },
      onResults(hands) {
        const g = readReelGestures(hands);
        visual.updateFromHold(g.hold, g.show);
        overlay.setHands(hands);

        const now = performance.now();

        // Other hand opens a finger → change picture (rising edge)
        if (g.change && !lastChange && now > changeCooldown) {
          const m = visual.nextMode();
          modeLabel.textContent = m.label;
          syncDots();
          changeCooldown = now + 600;
          setStatus(`changed → ${m.label}`, true);
        }
        lastChange = g.change;

        if (hands.length && !handsSeen) {
          handsSeen = true;
          hint.classList.add("hidden");
        }

        if (!hands.length) {
          setStatus("no hands — show LEFT and RIGHT to camera");
        } else if (g.show && g.change) {
          setStatus(`${g.debug} · swiping…`);
        } else if (g.show) {
          setStatus(`${g.debug} · right finger = change`);
        } else {
          setStatus(`${g.debug} · left thumb+index to show`);
        }
      },
    });

    tracker.start();
    setStatus("ready — LEFT thumb+index show · RIGHT change", true);
    if (hint.querySelector("p")) {
      hint.querySelector("p").textContent = "LEFT thumb+index show · RIGHT finger change";
    }
  } catch (err) {
    console.error(err);
    const name = err?.name || "";
    let msg = err?.message || "Could not start camera";
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      msg = "Camera blocked. Allow camera in site settings, then retry.";
    } else if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      msg = "No camera found — plug in a webcam and try again.";
    } else if (name === "NotReadableError" || name === "TrackStartError") {
      msg =
        "Camera busy. Close other localhost tabs + Zoom/Teams/Camera app, then click Try again.";
    } else if (name === "NotSupportedError" || isLikelyEmbeddedBrowser()) {
      msg = "Cursor’s built-in browser cannot use the webcam. Open this URL in Chrome or Edge.";
    }
    showError(msg);
    startHelp.innerHTML =
      "1) Close other <strong>https://localhost:5173</strong> tabs<br/>2) Close Zoom/Teams/Camera<br/>3) Click <strong>Try again</strong>";
  } finally {
    starting = false;
  }
}

if (isLikelyEmbeddedBrowser()) {
  startHelp.innerHTML =
    "Cursor preview <strong>cannot</strong> use your webcam.<br/>Open this URL in Chrome/Edge, then click Enable Camera.";
  setStatus("open in Chrome/Edge first");
}

startBtn.addEventListener("click", (e) => {
  e.preventDefault();
  e.stopPropagation();
  boot();
});

startOverlay.addEventListener("click", (e) => {
  if (e.target === openUrl) return;
  boot();
});

startOverlay.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    boot();
  }
});

setStatus(
  isLikelyEmbeddedBrowser()
    ? "open in Chrome/Edge first"
    : "click the orange Enable Camera button"
);

if (!isLikelyEmbeddedBrowser()) {
  setTimeout(() => {
    if (!video.srcObject && !starting) boot();
  }, 300);
}
