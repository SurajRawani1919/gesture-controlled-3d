import * as THREE from "three";

const MODES = [
  { id: "flower", label: "💮 flower", emoji: "💮", file: "/assets/flower.png", scale: 1, brightness: 1, keyLimit: 0.1 },
  { id: "dragon", label: "🐉 dragon", emoji: "🐉", file: "/assets/dragon.png", scale: 1.35, brightness: 1.55, keyLimit: 0.035 },
  { id: "butterfly", label: "🦋 butterfly", emoji: "🦋", file: "/assets/butterfly.png", scale: 1, brightness: 1, keyLimit: 0.1 },
  { id: "tree", label: "🌳 tree", emoji: "🌳", file: "/assets/tree.png", scale: 1.05, brightness: 1.05, keyLimit: 0.08 },
];

const loader = new THREE.TextureLoader();

function makeCutoutMaterial(map, mode) {
  return new THREE.ShaderMaterial({
    uniforms: {
      map: { value: map },
      opacity: { value: 1 },
      keyLimit: { value: mode.keyLimit ?? 0.1 },
      brightness: { value: mode.brightness ?? 1 },
    },
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D map;
      uniform float opacity;
      uniform float keyLimit;
      uniform float brightness;
      varying vec2 vUv;
      void main() {
        vec4 c = texture2D(map, vUv);
        float a = c.a;
        float mx = max(c.r, max(c.g, c.b));
        float mn = min(c.r, min(c.g, c.b));
        float sat = mx - mn;

        // Only remove flat black plate — keep dark colored scales (dragon)
        if (a < 0.02) discard;
        if (mx < keyLimit && sat < 0.04) discard;
        if (mx < keyLimit + 0.05 && sat < 0.05) {
          a *= smoothstep(keyLimit, keyLimit + 0.05, mx);
        }
        if (a < 0.04) discard;

        vec3 rgb = c.rgb * brightness;
        // Soft lift in shadows so dark red stays visible on webcam
        rgb = rgb + (1.0 - rgb) * 0.08 * max(0.0, brightness - 1.0);
        rgb = clamp(rgb, 0.0, 1.0);
        gl_FragColor = vec4(rgb, a * opacity);
      }
    `,
  });
}

function makeWireCube() {
  const group = new THREE.Group();
  group.add(
    new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(1.15, 1.15, 1.15)),
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95 })
    )
  );
  const cornerPos = new Float32Array([
    -0.575, -0.575, -0.575, -0.575, -0.575, 0.575, -0.575, 0.575, -0.575, -0.575, 0.575, 0.575,
    0.575, -0.575, -0.575, 0.575, -0.575, 0.575, 0.575, 0.575, -0.575, 0.575, 0.575, 0.575,
  ]);
  const cGeo = new THREE.BufferGeometry();
  cGeo.setAttribute("position", new THREE.BufferAttribute(cornerPos, 3));
  group.add(
    new THREE.Points(
      cGeo,
      new THREE.PointsMaterial({ color: 0xffffff, size: 0.1, sizeAttenuation: true })
    )
  );
  return group;
}

function loadModeCard(mode, anisotropy) {
  return new Promise((resolve) => {
    loader.load(
      mode.file,
      (tex) => {
        tex.colorSpace = THREE.SRGBColorSpace;
        tex.anisotropy = 1;
        tex.minFilter = THREE.LinearFilter;
        tex.magFilter = THREE.LinearFilter;
        tex.generateMipmaps = false;
        tex.needsUpdate = true;

        const img = tex.image;
        const aspect = (img?.width || 1) / Math.max(img?.height || 1, 1);
        const scale = mode.scale ?? 1;
        const h = 1.0 * scale;
        const w = Math.min(1.15 * scale, h * aspect);

        const mat = makeCutoutMaterial(tex, mode);
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h, 1, 1), mat);
        const group = new THREE.Group();
        group.add(mesh);
        group.userData.mesh = mesh;
        group.userData.baseX = 0;
        group.visible = false;
        group.position.x = 0;
        resolve(group);
      },
      undefined,
      () => resolve(new THREE.Group())
    );
  });
}

function easeOutCubic(t) {
  return 1 - (1 - t) ** 3;
}

export function createVisualScene(canvas, video) {
  const renderer = new THREE.WebGLRenderer({
    canvas,
    alpha: true,
    antialias: false,
    powerPreference: "high-performance",
  });
  renderer.setPixelRatio(1);
  renderer.setClearColor(0x000000, 0);
  renderer.outputColorSpace = THREE.SRGBColorSpace;

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 50);
  camera.position.z = 2.85;

  const root = new THREE.Group();
  scene.add(root);
  root.add(makeWireCube());

  const content = new THREE.Group();
  root.add(content);

  const cards = {};
  let modeIndex = 0;
  let ready = false;

  const target = { x: 0, y: 0.05, z: 0, scale: 1 };
  const current = { x: 0, y: 0.05, z: 0, scale: 1 };
  let burst = 0;
  let last = performance.now();
  let hasHold = false;
  let visible = 0;
  let visibleTarget = 0;

  // Swipe transition state (like reel morph between objects)
  let swipeT = 1; // 1 = idle/done
  let swipeFrom = 0;
  let swipeTo = 0;
  let swipeDir = 1;

  root.visible = false;

  Promise.all(MODES.map((m) => loadModeCard(m, 1))).then((groups) => {
    groups.forEach((g, i) => {
      cards[MODES[i].id] = g;
      content.add(g);
    });
    cards[MODES[0].id].visible = true;
    ready = true;
  });

  function resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    // Cap internal resolution — CSS stretches canvas, big FPS win on retina
    const maxW = 960;
    const scale = Math.min(1, maxW / Math.max(w, 1));
    renderer.setSize((w * scale) | 0, (h * scale) | 0, false);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  resize();
  window.addEventListener("resize", resize);

  function applyModeVisibility(activeIndex, fromIndex, t) {
    if (!ready) return;
    for (let i = 0; i < MODES.length; i++) {
      const card = cards[MODES[i].id];
      if (!card) continue;
      const isTo = i === activeIndex;
      const isFrom = i === fromIndex && t < 1 && fromIndex !== activeIndex;
      card.visible = isTo || isFrom;

      if (isFrom) {
        const p = easeOutCubic(t);
        card.position.x = -swipeDir * p * 1.15;
        card.scale.setScalar(1 - p * 0.25);
        if (card.userData.mesh) {
          card.userData.mesh.material.uniforms.opacity.value = (1 - p) * visible;
        }
      } else if (isTo) {
        const p = easeOutCubic(t);
        card.position.x = swipeDir * (1 - p) * 1.15;
        card.scale.setScalar(0.75 + p * 0.25);
        if (card.userData.mesh) {
          card.userData.mesh.material.uniforms.opacity.value = p * visible;
        }
      } else {
        card.position.x = 0;
      }
    }
  }

  function setMode(index, animate = false) {
    const next = ((index % MODES.length) + MODES.length) % MODES.length;
    if (next === modeIndex && swipeT >= 1) return MODES[modeIndex];

    if (animate && ready) {
      swipeFrom = modeIndex;
      swipeTo = next;
      swipeDir = next > modeIndex || (modeIndex === MODES.length - 1 && next === 0) ? 1 : -1;
      if (modeIndex === 0 && next === MODES.length - 1) swipeDir = -1;
      swipeT = 0;
      modeIndex = next;
    } else {
      modeIndex = next;
      swipeT = 1;
      if (ready) {
        for (const mode of MODES) {
          const card = cards[mode.id];
          if (!card) continue;
          card.visible = mode.id === MODES[modeIndex].id;
          card.position.x = 0;
          card.scale.setScalar(1);
        }
      }
    }
    return MODES[modeIndex];
  }

  function coverUV(lm) {
    const vw = video?.videoWidth || 640;
    const vh = video?.videoHeight || 360;
    const cw = window.innerWidth;
    const ch = window.innerHeight;
    const videoAspect = vw / Math.max(vh, 1);
    const canvasAspect = cw / Math.max(ch, 1);
    let u = lm.x;
    let v = lm.y;
    if (videoAspect > canvasAspect) {
      const vis = canvasAspect / videoAspect;
      u = (lm.x - (1 - vis) / 2) / vis;
    } else {
      const vis = videoAspect / canvasAspect;
      v = (lm.y - (1 - vis) / 2) / vis;
    }
    return { u, v, z: lm.z ?? 0 };
  }

  function worldFromLandmark(lm) {
    const { u, v, z } = coverUV(lm);
    const viewH = 2.05;
    const viewW = viewH * (camera.aspect || 1);
    return {
      x: (u - 0.5) * viewW,
      y: (0.5 - v) * viewH,
      z: z * -0.9,
    };
  }

  function updateFromHold(holdHand, show) {
    visibleTarget = show ? 1 : 0;
    if (!holdHand || !show) {
      hasHold = false;
      return;
    }
    hasHold = true;
    const p = worldFromLandmark(holdHand.holdPoint);
    target.x = p.x;
    target.y = p.y;
    target.z = p.z;
    target.scale = 1;
  }

  let cleared = false;

  function render(now = performance.now()) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;

    visible += ((visibleTarget ? 1 : 0) - visible) * Math.min(1, dt * 10);
    root.visible = visible > 0.02;

    if (!root.visible && swipeT >= 1) {
      if (!cleared) {
        renderer.clear();
        cleared = true;
      }
      return;
    }
    cleared = false;

    const t = now * 0.001;
    const fade = visible;

    if (swipeT < 1) {
      swipeT = Math.min(1, swipeT + dt * 2.8);
      applyModeVisibility(swipeTo, swipeFrom, swipeT);
    } else if (ready) {
      applyModeVisibility(modeIndex, modeIndex, 1);
      const card = cards[MODES[modeIndex].id];
      if (card?.userData?.mesh) {
        card.userData.mesh.material.uniforms.opacity.value = fade;
      }
    }

    const follow = hasHold ? 40 : 8;
    const k = 1 - Math.exp(-dt * follow);
    current.x += (target.x - current.x) * k;
    current.y += (target.y - current.y) * k;
    current.z += (target.z - current.z) * k;
    current.scale += (target.scale - current.scale) * k;

    root.position.set(current.x, current.y, current.z);
    root.scale.setScalar(current.scale * (0.88 + 0.12 * fade) * (1 + burst * 0.1));
    root.rotation.y = Math.sin(t * 0.5) * 0.1;
    root.rotation.x = Math.sin(t * 0.35) * 0.05;
    content.position.y = Math.sin(t * 1.4) * 0.02;

    if (ready) {
      const card = cards[MODES[modeIndex].id];
      if (card && swipeT >= 1) {
        if (MODES[modeIndex].id === "butterfly") card.rotation.y = Math.sin(t * 7) * 0.35;
        else card.rotation.y = Math.sin(t * 0.8) * 0.08;
      }
    }

    burst = Math.max(0, burst - dt * 1.2);
    renderer.render(scene, camera);
  }

  return {
    MODES,
    getMode: () => MODES[modeIndex],
    setMode: (i) => setMode(i, true),
    nextMode: () => setMode(modeIndex + 1, true),
    updateFromHold,
    render,
    triggerBurst() {
      burst = 1.0;
    },
  };
}
