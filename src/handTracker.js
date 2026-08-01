import {
  FilesetResolver,
  HandLandmarker,
} from "@mediapipe/tasks-vision";

function dist(a, b) {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  const dz = (a.z ?? 0) - (b.z ?? 0);
  return Math.hypot(dx, dy, dz);
}

function fingerOpen(landmarks, tipIdx, pipIdx) {
  const wrist = landmarks[0];
  return dist(landmarks[tipIdx], wrist) > dist(landmarks[pipIdx], wrist) * 1.08;
}

function thumbOpen(landmarks) {
  return dist(landmarks[4], landmarks[0]) > dist(landmarks[3], landmarks[0]) * 1.05;
}

function analyzeHand(landmarks, handednessLabel = "") {
  const index = fingerOpen(landmarks, 8, 6);
  const middle = fingerOpen(landmarks, 12, 10);
  const ring = fingerOpen(landmarks, 16, 14);
  const pinky = fingerOpen(landmarks, 20, 18);
  const thumb = thumbOpen(landmarks);
  const extendedFingers = [index, middle, ring, pinky].filter(Boolean).length;

  const thumbIndexShow = thumb && index && !middle && !ring && !pinky;
  const twoFinger =
    index && middle && extendedFingers <= 3 && !(ring && pinky);
  const twoFingerLoose = index && middle && extendedFingers === 2;
  const fist = extendedFingers === 0 && !thumb;
  const switchFinger = !thumbIndexShow && extendedFingers >= 1;

  const indexTip = landmarks[8];
  const thumbTip = landmarks[4];
  const middleTip = landmarks[12];

  const holdPoint = thumbIndexShow
    ? {
        x: (thumbTip.x + indexTip.x) * 0.5,
        y: (thumbTip.y + indexTip.y) * 0.5,
        z: ((thumbTip.z ?? 0) + (indexTip.z ?? 0)) * 0.5,
      }
    : {
        x: (indexTip.x + middleTip.x) * 0.5,
        y: (indexTip.y + middleTip.y) * 0.5,
        z: ((indexTip.z ?? 0) + (middleTip.z ?? 0)) * 0.5,
      };

  return {
    side:
      handednessLabel === "Left" || handednessLabel === "Right"
        ? handednessLabel
        : "Unknown",
    landmarks,
    indexTip,
    holdPoint,
    thumbIndexShow,
    twoFinger: twoFinger || twoFingerLoose,
    fist,
    switchFinger,
    extendedFingers,
  };
}

function describeHand(h) {
  if (!h) return "—";
  if (h.thumbIndexShow) return "👍+☝️ SHOW";
  if (h.twoFinger) return "✌️";
  if (h.fist) return "fist";
  if (h.switchFinger) return `${h.extendedFingers}f (SWITCH)`;
  return `${h.extendedFingers}f`;
}

/**
 * Hand roles:
 * - LEFT hand: thumb + index → SHOW image
 * - RIGHT hand: open a finger → CHANGE image (animated swipe)
 */
export function readReelGestures(hands) {
  const right = hands.find((h) => h.side === "Right") || null;
  const left = hands.find((h) => h.side === "Left") || null;

  const show = !!(left && left.thumbIndexShow);
  const change = !!(show && right && right.switchFinger);

  let swipe = false;
  if (right && show) {
    const wrist = right.landmarks[0];
    const tip = right.indexTip;
    swipe = right.switchFinger && Math.abs(tip.x - wrist.x) > 0.12;
  }

  return {
    right,
    left,
    hold: show ? left : null,
    show,
    change: change || swipe,
    debug: `L:${describeHand(left)} | R:${describeHand(right)}`,
    handCount: hands.length,
  };
}

async function createLandmarker(delegate) {
  const vision = await FilesetResolver.forVisionTasks("/wasm");
  return HandLandmarker.createFromOptions(vision, {
    baseOptions: {
      modelAssetPath: "/models/hand_landmarker.task",
      delegate,
    },
    runningMode: "VIDEO",
    numHands: 2,
    minHandDetectionConfidence: 0.55,
    minHandPresenceConfidence: 0.5,
    minTrackingConfidence: 0.5,
  });
}

function stopStream(stream) {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      /* ignore */
    }
  }
}

export async function startCamera(video) {
  if (!navigator.mediaDevices?.getUserMedia) {
    throw new Error("This browser does not support camera access. Use Chrome or Edge.");
  }

  if (video.srcObject) {
    stopStream(video.srcObject);
    video.srcObject = null;
    await new Promise((r) => setTimeout(r, 250));
  }

  async function tryGet(constraints) {
    return navigator.mediaDevices.getUserMedia(constraints);
  }

  let stream = null;
  // Lower camera load so decode + AI don't fight the main thread
  const attempts = [
    {
      video: {
        facingMode: "user",
        width: { ideal: 480 },
        height: { ideal: 270 },
        frameRate: { ideal: 24, max: 30 },
      },
      audio: false,
    },
    { video: { facingMode: "user" }, audio: false },
    { video: true, audio: false },
  ];

  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cams = devices.filter((d) => d.kind === "videoinput" && d.deviceId);
    for (const cam of cams) {
      attempts.push({
        video: {
          deviceId: { exact: cam.deviceId },
          width: { ideal: 480 },
          height: { ideal: 270 },
        },
        audio: false,
      });
    }
  } catch {
    /* ignore */
  }

  let lastErr = null;
  for (const constraints of attempts) {
    try {
      stream = await tryGet(constraints);
      break;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  if (!stream) {
    throw lastErr || new Error("Could not open camera");
  }

  video.srcObject = stream;
  video.muted = true;
  video.playsInline = true;
  await video.play();

  await new Promise((resolve, reject) => {
    const start = performance.now();
    const check = () => {
      if (video.readyState >= 2 && video.videoWidth > 0) return resolve();
      if (performance.now() - start > 8000) {
        stopStream(stream);
        video.srcObject = null;
        return reject(new Error("Camera started but no video frames arrived."));
      }
      requestAnimationFrame(check);
    };
    check();
  });

  return stream;
}

function yieldToBrowser() {
  return new Promise((resolve) => {
    // Let the browser paint the webcam between heavy AI frames
    if (typeof scheduler !== "undefined" && scheduler.postTask) {
      scheduler.postTask(resolve, { priority: "background" });
    } else {
      setTimeout(resolve, 0);
    }
  });
}

export async function createHandTracker({ video, onResults, onError }) {
  let handLandmarker;
  try {
    handLandmarker = await createLandmarker("GPU");
  } catch (gpuErr) {
    console.warn("GPU hand model failed, trying CPU…", gpuErr);
    handLandmarker = await createLandmarker("CPU").catch((cpuErr) => {
      onError?.(cpuErr);
      throw cpuErr;
    });
  }

  // Smaller frame = faster AI = smoother hand motion
  const DETECT_W = 256;
  const DETECT_H = 144;
  const detectCanvas = document.createElement("canvas");
  detectCanvas.width = DETECT_W;
  detectCanvas.height = DETECT_H;
  const detectCtx = detectCanvas.getContext("2d", {
    alpha: false,
    desynchronized: true,
  });

  let running = false;
  let lastVideoTime = -1;
  let lastTs = 0;
  let timer = 0;
  const DETECT_EVERY_MS = 28; // ~35 fps AI targets; overlay blends at 60fps

  async function detectOnce() {
    if (!running) return;
    if (video.readyState < 2 || video.videoWidth === 0) return;
    if (video.currentTime === lastVideoTime) return;
    lastVideoTime = video.currentTime;

    try {
      detectCtx.drawImage(video, 0, 0, DETECT_W, DETECT_H);
      let ts = performance.now();
      if (ts <= lastTs) ts = lastTs + 1;
      lastTs = ts;

      const result = handLandmarker.detectForVideo(detectCanvas, ts);
      const labels = result.handednesses || [];
      const hands = (result.landmarks || []).map((lm, i) => {
        const label = labels[i]?.[0]?.categoryName || "";
        return analyzeHand(lm, label);
      });
      onResults(hands);
    } catch (err) {
      console.error("Hand detect error:", err);
      onError?.(err);
    }
  }

  async function loop() {
    while (running) {
      const start = performance.now();
      await detectOnce();
      await yieldToBrowser();
      const spent = performance.now() - start;
      const wait = Math.max(8, DETECT_EVERY_MS - spent);
      await new Promise((r) => {
        timer = setTimeout(r, wait);
      });
    }
  }

  return {
    start() {
      if (running) return;
      running = true;
      loop();
    },
    stop() {
      running = false;
      clearTimeout(timer);
      const stream = video.srcObject;
      if (stream) {
        for (const track of stream.getTracks()) track.stop();
        video.srcObject = null;
      }
    },
  };
}
