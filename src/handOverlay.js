// MediaPipe-style hand skeleton
// Thumb red · Index yellow · Middle green · Ring blue · Pinky magenta

const EDGE_GROUPS = [
  { color: "#FF0000", edges: [[0, 1], [1, 2], [2, 3], [3, 4]] },
  { color: "#FFFF00", edges: [[0, 5], [5, 6], [6, 7], [7, 8]] },
  { color: "#00FF00", edges: [[0, 9], [9, 10], [10, 11], [11, 12]] },
  { color: "#0000FF", edges: [[0, 13], [13, 14], [14, 15], [15, 16]] },
  { color: "#FF00FF", edges: [[0, 17], [17, 18], [18, 19], [19, 20]] },
  { color: "#C0C0C0", edges: [[5, 9], [9, 13], [13, 17]] },
];

function copyLm(src, dst) {
  dst.x = src.x;
  dst.y = src.y;
  dst.z = src.z ?? 0;
}

function makeLmBuf() {
  return Array.from({ length: 21 }, () => ({ x: 0, y: 0, z: 0 }));
}

/**
 * Smooth 60fps overlay: AI sets targets, we predict + ease every frame.
 */
export function createHandOverlay(canvas, video) {
  const ctx = canvas.getContext("2d", { alpha: true, desynchronized: true });
  let cw = 0;
  let ch = 0;
  const scale = 0.55;

  const slots = {
    Left: {
      live: makeLmBuf(),
      target: makeLmBuf(),
      vel: makeLmBuf(),
      active: false,
      updatedAt: 0,
    },
    Right: {
      live: makeLmBuf(),
      target: makeLmBuf(),
      vel: makeLmBuf(),
      active: false,
      updatedAt: 0,
    },
  };

  function resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const tw = Math.max(1, (w * scale) | 0);
    const th = Math.max(1, (h * scale) | 0);
    if (canvas.width !== tw || canvas.height !== th) {
      canvas.width = tw;
      canvas.height = th;
      canvas.style.width = `${w}px`;
      canvas.style.height = `${h}px`;
    }
    cw = tw;
    ch = th;
  }

  resize();
  window.addEventListener("resize", resize);

  function point(lm) {
    const vw = video?.videoWidth || 640;
    const vh = video?.videoHeight || 360;
    const videoAspect = vw / Math.max(vh, 1);
    const canvasAspect = cw / Math.max(ch, 1);
    let u = lm.x;
    let v = lm.y;
    if (videoAspect > canvasAspect) {
      const visible = canvasAspect / videoAspect;
      u = (lm.x - (1 - visible) / 2) / visible;
    } else {
      const visible = videoAspect / canvasAspect;
      v = (lm.y - (1 - visible) / 2) / visible;
    }
    return { x: (1 - u) * cw, y: v * ch };
  }

  function setHands(hands) {
    const now = performance.now();

    if (!hands?.length) {
      for (const side of Object.keys(slots)) {
        if (now - slots[side].updatedAt > 180) slots[side].active = false;
      }
      return;
    }

    const seen = { Left: false, Right: false };

    for (const hand of hands) {
      const side = hand.side === "Left" || hand.side === "Right" ? hand.side : null;
      if (!side || !hand.landmarks?.length) continue;
      seen[side] = true;
      const slot = slots[side];
      const wasInactive = !slot.active;
      const dtSec = Math.max(1 / 120, (now - (slot.updatedAt || now)) / 1000);

      for (let i = 0; i < 21; i++) {
        const next = hand.landmarks[i];
        const prev = slot.target[i];
        if (!wasInactive) {
          // EMA velocity (units/sec) — stable prediction between AI frames
          const vx = (next.x - prev.x) / dtSec;
          const vy = (next.y - prev.y) / dtSec;
          const vz = ((next.z ?? 0) - prev.z) / dtSec;
          const a = 0.55;
          slot.vel[i].x = slot.vel[i].x * (1 - a) + vx * a;
          slot.vel[i].y = slot.vel[i].y * (1 - a) + vy * a;
          slot.vel[i].z = slot.vel[i].z * (1 - a) + vz * a;
        } else {
          slot.vel[i].x = 0;
          slot.vel[i].y = 0;
          slot.vel[i].z = 0;
          copyLm(next, slot.live[i]);
        }
        copyLm(next, slot.target[i]);
      }
      slot.active = true;
      slot.updatedAt = now;
    }

    for (const side of Object.keys(slots)) {
      if (!seen[side] && now - slots[side].updatedAt > 180) {
        slots[side].active = false;
      }
    }
  }

  function paint() {
    ctx.clearRect(0, 0, cw, ch);
    const lineW = Math.max(1, cw * 0.0016);
    const jointR = Math.max(2.2, cw * 0.0038);
    const outline = Math.max(0.9, jointR * 0.3);

    for (const side of Object.keys(slots)) {
      const slot = slots[side];
      if (!slot.active) continue;
      const lms = slot.live;

      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      ctx.lineWidth = lineW;

      // Batch strokes by color (cheaper than one path per bone)
      for (let g = 0; g < EDGE_GROUPS.length; g++) {
        const group = EDGE_GROUPS[g];
        ctx.strokeStyle = group.color;
        ctx.beginPath();
        for (let i = 0; i < group.edges.length; i++) {
          const [ia, ib] = group.edges[i];
          const a = point(lms[ia]);
          const b = point(lms[ib]);
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
        }
        ctx.stroke();
      }

      ctx.fillStyle = "#FF2020";
      ctx.strokeStyle = "#000000";
      ctx.lineWidth = outline;
      for (let i = 0; i < 21; i++) {
        const p = point(lms[i]);
        ctx.beginPath();
        ctx.arc(p.x, p.y, jointR, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  function tick(dt = 1 / 60) {
    const now = performance.now();
    let any = false;
    // Fast ease toward predicted pose — smooth, stays on the hand
    const follow = 1 - Math.exp(-dt * 36);

    for (const side of Object.keys(slots)) {
      const slot = slots[side];
      if (!slot.active) continue;
      any = true;

      const lag = Math.min(0.05, Math.max(0, (now - slot.updatedAt) / 1000));
      for (let i = 0; i < 21; i++) {
        const T = slot.target[i];
        const V = slot.vel[i];
        const L = slot.live[i];
        // Predict slightly ahead so motion doesn't feel late
        const px = T.x + V.x * lag;
        const py = T.y + V.y * lag;
        const pz = T.z + V.z * lag;
        L.x += (px - L.x) * follow;
        L.y += (py - L.y) * follow;
        L.z += (pz - L.z) * follow;
      }
    }

    if (any) paint();
    else ctx.clearRect(0, 0, cw, ch);
  }

  return {
    setHands,
    tick,
    resize,
    clear() {
      for (const side of Object.keys(slots)) slots[side].active = false;
      ctx.clearRect(0, 0, cw, ch);
    },
  };
}
