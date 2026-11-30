import * as T from 'three';

function makeChamferLoop(x, z, cut) {
  return [
    [-x + cut, -z], [x - cut, -z],
    [x, -z + cut], [x, z - cut],
    [x - cut, z], [-x + cut, z],
    [-x, z - cut], [-x, -z + cut]
  ];
}

function makeShapeFromLoop(pts) {
  const shape = new T.Shape();
  pts.forEach(([u, v], i) => (i ? shape.lineTo(u, -v) : shape.moveTo(u, -v)));
  shape.closePath();
  return shape;
}

function makeRibbonGeometry(outerPts, innerPts) {
  const shape = makeShapeFromLoop(outerPts);
  const hole = new T.Path();
  innerPts.forEach(([u, v], i) => (i ? hole.lineTo(u, -v) : hole.moveTo(u, -v)));
  hole.closePath();
  shape.holes.push(hole);
  return new T.ShapeGeometry(shape);
}

function makeCurtainGeometry(loop, wallHeight) {
  const positions = [];
  const uvs = [];
  for (let i = 0; i < loop.length; i++) {
    const [x0, z0] = loop[i];
    const [x1, z1] = loop[(i + 1) % loop.length];
    positions.push(
      x0, 0, z0,
      x1, 0, z1,
      x1, wallHeight, z1,
      x0, 0, z0,
      x1, wallHeight, z1,
      x0, wallHeight, z0
    );
    uvs.push(
      0, 0,
      1, 0,
      1, 1,
      0, 0,
      1, 1,
      0, 1
    );
  }
  const geom = new T.BufferGeometry();
  geom.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  geom.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  return geom;
}

function createFrontLegend(w, z) {
  if (typeof document === 'undefined') return null;
  const W = 1440, H = 96;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const tex = new T.CanvasTexture(canvas);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;

  function draw(active) {
    ctx.clearRect(0, 0, W, H);
    // Trapezoidal-inspired sleek translucent HUD strip
    const grad = ctx.createLinearGradient(0, 0, W, 0);
    grad.addColorStop(0, 'rgba(6, 30, 36, 0.35)');
    grad.addColorStop(0.15, 'rgba(7, 36, 42, 0.72)');
    grad.addColorStop(0.85, 'rgba(7, 36, 42, 0.72)');
    grad.addColorStop(1, 'rgba(6, 30, 36, 0.35)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(8, 8, W - 16, H - 16, 22);
    ctx.fill();

    ctx.strokeStyle = active ? 'rgba(255, 212, 126, 0.78)' : 'rgba(92, 242, 218, 0.58)';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    ctx.font = '500 30px "Noto Sans CJK SC", "DM Sans", system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    const cy = H * 0.52;

    // Left legend chip: detected cloud
    ctx.fillStyle = '#4ef7dd';
    ctx.beginPath();
    ctx.roundRect(48, cy - 12, 24, 24, 6);
    ctx.fill();
    ctx.fillStyle = '#dffef7';
    ctx.textAlign = 'left';
    ctx.fillText('已探测全息点云', 84, cy);

    // Divider 1
    ctx.strokeStyle = 'rgba(130, 236, 218, 0.32)';
    ctx.beginPath();
    ctx.moveTo(338, 24);
    ctx.lineTo(338, H - 24);
    ctx.stroke();

    // Gesture quick hints matching reference style
    ctx.fillStyle = active ? '#fff0c9' : '#c6f9ee';
    ctx.textAlign = 'center';
    ctx.fillText('捏合平移   ·   双手拉开缩放 / 旋转   ·   掌心托举 / 握拳收放', 880, cy, 980);
    tex.needsUpdate = true;
  }

  draw(false);
  const stripW = Math.min(0.46, Math.max(0.22, w * 0.78));
  const stripH = stripW * (H / W);
  const mesh = new T.Mesh(
    new T.PlaneGeometry(stripW, stripH),
    new T.MeshBasicMaterial({map: tex, transparent: true, depthWrite: false, side: T.DoubleSide})
  );
  // Slanted holographic front apron just in front of the +Z lip
  mesh.position.set(0, -0.011, z + 0.016);
  mesh.rotation.x = -0.58;
  mesh.renderOrder = 6;
  let wasActive = false;
  return {
    mesh,
    setActive(active) {
      if (active === wasActive) return;
      wasActive = active;
      draw(active);
    }
  };
}

export function createBase(width, depth, height, title = '') {
  const base = new T.Group();
  const marginX = Math.max(0.024, width * 0.075);
  const marginZ = Math.max(0.024, depth * 0.075);
  const w = Math.max(0.15, width + marginX * 2);
  const d = Math.max(0.15, depth + marginZ * 2);
  const x = w / 2, z = d / 2;
  const cut = Math.min(0.020, x / 4.2, z / 4.2);
  const rim = makeChamferLoop(x, z, cut);

  const line = (coords, color, opacity, additive = false) => {
    const geom = new T.BufferGeometry();
    geom.setAttribute('position', new T.Float32BufferAttribute(coords, 3));
    return new T.LineSegments(geom, new T.LineBasicMaterial({
      color,
      transparent: true,
      opacity,
      blending: additive ? T.AdditiveBlending : T.NormalBlending,
      depthWrite: false
    }));
  };

  // Airy, genuinely translucent holographic light-field plate (lets passthrough room shine through)
  const plateMat = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    uniforms: {
      uHalfSize: {value: new T.Vector2(x, z)},
      uGridStep: {value: Math.max(0.048, Math.min(w, d) / 7)},
      uTime: {value: 0},
      uActive: {value: 0},
      uOpacity: {value: 1}
    },
    vertexShader: `
      varying vec2 vLocal;
      void main() {
        vLocal = position.xy;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec2 uHalfSize;
      uniform float uGridStep;
      uniform float uTime;
      uniform float uActive;
      uniform float uOpacity;
      varying vec2 vLocal;
      void main() {
        vec2 n = abs(vLocal) / max(uHalfSize, vec2(0.001));
        float edge = max(n.x, n.y);
        float radial = length(n);

        // Soft luminous rim ramp + airy translucent center
        float rimBand = smoothstep(0.70, 1.0, edge);
        float innerRim = smoothstep(0.92, 1.0, edge);

        // Crisp procedural holographic micro-grid & range rings
        vec2 gPhase = abs(fract(vLocal / uGridStep + 0.5) - 0.5);
        float gLine = smoothstep(0.032, 0.006, min(gPhase.x, gPhase.y)) * (1.0 - smoothstep(0.85, 0.99, edge));
        float ringDist = abs(radial - 0.58);
        float rRing = smoothstep(0.018, 0.003, ringDist);

        // Gentle radar sheen sweeping across the glass surface
        float sweep = 0.5 + 0.5 * sin((vLocal.x * 0.6 + vLocal.y) * 22.0 - uTime * 2.1);

        vec3 glassTint = vec3(0.015, 0.085, 0.105);
        vec3 edgeIdle = vec3(0.18, 0.96, 0.86);
        vec3 edgeActive = vec3(1.0, 0.80, 0.40);
        vec3 accent = mix(edgeIdle, edgeActive, uActive);

        vec3 col = mix(glassTint, accent * 0.68, rimBand * (0.48 + 0.24 * uActive));
        col += accent * (gLine * 0.22 + rRing * 0.18 + innerRim * 0.45);
        col += accent * sweep * 0.045 * (0.35 + 0.65 * rimBand);

        // Airy center (~0.18 alpha) rising smoothly to luminous border (~0.62 alpha)
        float baseAlpha = 0.17 + 0.34 * rimBand + 0.16 * innerRim + 0.08 * gLine + 0.06 * uActive;
        float alpha = clamp(baseAlpha * uOpacity, 0.0, 0.78);
        gl_FragColor = vec4(col, alpha);
      }`
  });

  const plate = new T.Mesh(new T.ShapeGeometry(makeShapeFromLoop(rim)), plateMat);
  plate.rotation.x = -Math.PI / 2;
  plate.position.y = -0.0012;
  plate.renderOrder = -3;

  // Upward subtle volumetric holographic light curtain around the perimeter
  const curtainHeight = Math.min(0.022, Math.max(0.012, height * 0.14));
  const curtainMat = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    blending: T.AdditiveBlending,
    uniforms: {
      uColor: {value: new T.Color(0x3cf2dc)},
      uTime: {value: 0},
      uStrength: {value: 0.16}
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uTime;
      uniform float uStrength;
      varying vec2 vUv;
      void main() {
        float fadeY = pow(1.0 - clamp(vUv.y, 0.0, 1.0), 2.3);
        float shimmer = 0.82 + 0.18 * sin(vUv.x * 18.8495 - uTime * 2.6);
        gl_FragColor = vec4(uColor * shimmer, fadeY * uStrength);
      }`
  });
  const curtain = new T.Mesh(makeCurtainGeometry(rim, curtainHeight), curtainMat);
  curtain.renderOrder = -1;

  // Crisp luminous chamfered border ribbon
  const rimThick = 0.0022;
  const innerRim = makeChamferLoop(Math.max(0.02, x - rimThick), Math.max(0.02, z - rimThick), Math.max(0.004, cut - rimThick * 0.4));
  const borderMat = new T.MeshBasicMaterial({
    color: 0x62f7e4,
    transparent: true,
    opacity: 0.82,
    depthWrite: false,
    side: T.DoubleSide
  });
  const border = new T.Mesh(makeRibbonGeometry(rim, innerRim), borderMat);
  border.rotation.x = -Math.PI / 2;
  border.position.y = 0.0005;
  border.renderOrder = 1;

  // Additive soft outer holographic aura
  const haloExpand = 0.0075;
  const outerHalo = makeChamferLoop(x + haloExpand, z + haloExpand, cut + haloExpand * 0.5);
  const haloMat = new T.MeshBasicMaterial({
    color: 0x2de8d4,
    transparent: true,
    opacity: 0.24,
    blending: T.AdditiveBlending,
    depthWrite: false,
    side: T.DoubleSide
  });
  const halo = new T.Mesh(makeRibbonGeometry(outerHalo, rim), haloMat);
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = -0.0004;
  halo.renderOrder = 0;

  // Lower floating holographic under-chassis frame
  const underScale = 0.968;
  const underRim = makeChamferLoop(x * underScale, z * underScale, cut * underScale);
  const underCoords = [];
  underRim.forEach(([u, v], i) => {
    const [a, b] = underRim[(i + 1) % underRim.length];
    underCoords.push(u, -0.0075, v, a, -0.0075, b);
    const [ru, rv] = rim[i];
    underCoords.push(ru, 0, rv, u, -0.0075, v);
  });
  const underFrame = line(underCoords, 0x45cfc2, 0.28, true);
  underFrame.renderOrder = -2;

  // Crisp bright chamfer corner brackets + side optical ticks
  const corners = [];
  rim.forEach(([u, v], i) => {
    const [a, b] = rim[(i + 1) % rim.length];
    if (i % 2) corners.push(u, 0.0016, v, a, 0.0016, b);
  });
  // Side pinch chevron ticks on left (-X) and right (+X) midpoints, echoing reference << and >>
  const chev = Math.min(0.010, z * 0.14);
  for (const s of [-1, 1]) {
    const cx = s * (x + 0.009);
    corners.push(
      cx + s * 0.004, 0.0016, -chev, cx, 0.0016, 0,
      cx, 0.0016, 0, cx + s * 0.004, 0.0016, chev
    );
  }
  const accents = line(corners, 0xd4fff0, 0.96, true);
  accents.renderOrder = 2;

  const frontLegend = createFrontLegend(w, z);

  base.add(plate, halo, curtain, underFrame, border, accents);
  if (frontLegend) base.add(frontLegend.mesh);
  base.position.y = -height / 2 - 0.01;

  let styleMode = 0; // 0: Full Holo, 1: Minimal Frame, 2: Hidden
  let currentScale = 1;
  const radius = Math.hypot(x, z);

  function syncHudVisibility() {
    const compactPalm = currentScale < 0.38;
    if (frontLegend) frontLegend.mesh.visible = styleMode === 0 && !compactPalm;
    curtain.visible = styleMode === 0;
  }

  function setActive(active) {
    plateMat.uniforms.uActive.value = active ? 1 : 0;
    borderMat.color.setHex(active ? 0xffd480 : 0x62f7e4);
    haloMat.color.setHex(active ? 0xffb85c : 0x2de8d4);
    haloMat.opacity = styleMode === 2 ? 0 : (active ? 0.38 : 0.24);
    curtainMat.uniforms.uColor.value.setHex(active ? 0xffca6b : 0x3cf2dc);
    curtainMat.uniforms.uStrength.value = active ? 0.22 : 0.16;
    accents.material.color.setHex(active ? 0xfff2cf : 0xd4fff0);
    frontLegend?.setActive(active);
  }

  function setStyle(mode) {
    styleMode = mode % 3;
    plate.visible = styleMode === 0;
    underFrame.visible = styleMode === 0;
    border.visible = styleMode !== 2;
    halo.visible = styleMode !== 2;
    accents.visible = styleMode !== 2;
    syncHudVisibility();
  }

  function update(timeSec, tableScale = 1) {
    plateMat.uniforms.uTime.value = timeSec;
    curtainMat.uniforms.uTime.value = timeSec;
    if (Math.abs(tableScale - currentScale) > 0.02) {
      currentScale = tableScale;
      syncHudVisibility();
    }
  }

  return {
    base,
    front: z,
    radius,
    border,
    setActive,
    setStyle,
    update,
    dispose() {
      base.traverse(obj => {
        obj.geometry?.dispose?.();
        if (obj.material) {
          obj.material.map?.dispose?.();
          obj.material.dispose?.();
        }
      });
    }
  };
}

// Kept for backward compatibility if anything imports createStatus directly.
export function createStatus() {
  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  const sprite = new T.Sprite(new T.SpriteMaterial({map: texture, depthWrite: false}));
  sprite.scale.set(0.40, 0.05, 1);
  sprite.visible = false;
  let previous = '';
  function set(text, active) {
    if (text === previous) return;
    previous = text;
    ctx.clearRect(0, 0, 1024, 128);
    ctx.fillStyle = 'rgba(7,27,32,0.92)';
    ctx.beginPath();
    ctx.roundRect(6, 10, 1012, 108, 26);
    ctx.fill();
    ctx.strokeStyle = active ? '#ffe1a2' : '#64b9ad';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.font = '500 45px sans-serif';
    ctx.fillStyle = active ? '#fff2ce' : '#d9fff4';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, 512, 65, 958);
    texture.needsUpdate = true;
  }
  return {sprite, set};
}
