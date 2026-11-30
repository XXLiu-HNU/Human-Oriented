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

export function createBase(width, depth, height, title = '') {
  const base = new T.Group();
  // Compact 6%-8% margin around the actual building footprint so architecture is the visual hero
  const marginX = Math.max(0.022, width * 0.07);
  const marginZ = Math.max(0.022, depth * 0.07);
  const w = Math.max(0.14, width + marginX * 2);
  const d = Math.max(0.14, depth + marginZ * 2);
  const x = w / 2, z = d / 2;
  const cut = Math.min(0.018, x / 4.5, z / 4.5);
  const rim = makeChamferLoop(x, z, cut);

  const line = (coords, color, opacity) => {
    const geom = new T.BufferGeometry();
    geom.setAttribute('position', new T.Float32BufferAttribute(coords, 3));
    return new T.LineSegments(geom, new T.LineBasicMaterial({color, transparent: true, opacity, depthWrite: false}));
  };

  // Holographic base plate with radial vignette, subtle edge glow & active highlight
  const plateMat = new T.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    uniforms: {
      uHalfSize: {value: new T.Vector2(x, z)},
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
      uniform float uTime;
      uniform float uActive;
      uniform float uOpacity;
      varying vec2 vLocal;
      void main() {
        vec2 n = abs(vLocal) / max(uHalfSize, vec2(0.001));
        float edge = max(n.x, n.y);
        float radial = length(n);
        float rimGlow = smoothstep(0.76, 1.0, edge);
        float sweep = 0.5 + 0.5 * sin(vLocal.y * 28.0 - uTime * 2.2);
        vec3 baseCol = vec3(0.012, 0.045, 0.068);
        vec3 edgeIdle = vec3(0.18, 0.88, 0.82);
        vec3 edgeActive = vec3(1.0, 0.78, 0.42);
        vec3 edgeCol = mix(edgeIdle, edgeActive, uActive);
        vec3 col = mix(baseCol, edgeCol, rimGlow * (0.42 + 0.25 * uActive));
        col += edgeCol * sweep * 0.022 * (1.0 - radial * 0.5);
        float alpha = clamp((0.88 + 0.08 * rimGlow + 0.04 * uActive) * uOpacity, 0.0, 0.96);
        gl_FragColor = vec4(col, alpha);
      }`
  });

  const plate = new T.Mesh(new T.ShapeGeometry(makeShapeFromLoop(rim)), plateMat);
  plate.rotation.x = -Math.PI / 2;
  plate.position.y = -0.0015;
  plate.renderOrder = -3;

  // Slim, understated border ribbon so the architecture is the clear visual hero
  const rimThick = 0.0018;
  const innerRim = makeChamferLoop(Math.max(0.02, x - rimThick), Math.max(0.02, z - rimThick), Math.max(0.004, cut - rimThick * 0.4));
  const borderMat = new T.MeshBasicMaterial({
    color: 0x4dbcb8,
    transparent: true,
    opacity: 0.52,
    depthWrite: false,
    side: T.DoubleSide
  });
  const border = new T.Mesh(makeRibbonGeometry(rim, innerRim), borderMat);
  border.rotation.x = -Math.PI / 2;
  border.position.y = 0.0005;
  border.renderOrder = -1;

  // Minimal outer halo
  const haloExpand = 0.0035;
  const outerHalo = makeChamferLoop(x + haloExpand, z + haloExpand, cut + haloExpand * 0.4);
  const haloMat = new T.MeshBasicMaterial({
    color: 0x3ba8a6,
    transparent: true,
    opacity: 0.09,
    depthWrite: false,
    side: T.DoubleSide
  });
  const halo = new T.Mesh(makeRibbonGeometry(outerHalo, rim), haloMat);
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = -0.0005;
  halo.renderOrder = -2;

  // Lower floating holographic under-rim
  const underScale = 0.975;
  const underRim = makeChamferLoop(x * underScale, z * underScale, cut * underScale);
  const underCoords = [];
  underRim.forEach(([u, v], i) => {
    const [a, b] = underRim[(i + 1) % underRim.length];
    underCoords.push(u, -0.008, v, a, -0.008, b);
    const [ru, rv] = rim[i];
    underCoords.push(ru, 0, rv, u, -0.008, v);
  });
  const underFrame = line(underCoords, 0x3b8f94, 0.18);
  underFrame.renderOrder = -2;

  // Very quiet sparse architectural base grid (clearly distinct from the building's floor)
  const grid = [];
  const step = Math.max(0.06, Math.min(w, d) / 6);
  for (let u = step; u < x - cut * 0.8; u += step) {
    for (const sign of [-1, 1]) grid.push(sign * u, 0, -z + 0.005, sign * u, 0, z - 0.005);
  }
  for (let v = step; v < z - cut * 0.8; v += step) {
    for (const sign of [-1, 1]) grid.push(-x + 0.005, 0, sign * v, x - 0.005, 0, sign * v);
  }
  grid.push(-x + 0.005, 0, 0, x - 0.005, 0, 0, 0, 0, -z + 0.005, 0, 0, z - 0.005);
  const gridLines = line(grid, 0x3a7a82, 0.10);
  gridLines.renderOrder = -2;

  // Crisp bright chamfer accents
  const corners = [];
  rim.forEach(([u, v], i) => {
    const [a, b] = rim[(i + 1) % rim.length];
    if (i % 2) corners.push(u, 0.0018, v, a, 0.0018, b);
  });
  const accents = line(corners, 0xc2ffe4, 0.98);
  accents.renderOrder = 0;

  base.add(plate, halo, gridLines, underFrame, border, accents);
  base.position.y = -height / 2 - 0.01;

  let styleMode = 0; // 0: Full Holo, 1: Minimal Frame, 2: Hidden
  const radius = Math.hypot(x, z);

  function setActive(active) {
    plateMat.uniforms.uActive.value = active ? 1 : 0;
    borderMat.color.setHex(active ? 0xffcf80 : 0x5fe6d6);
    haloMat.color.setHex(active ? 0xffb85c : 0x45d4c8);
    haloMat.opacity = styleMode === 2 ? 0 : (active ? 0.5 : 0.34);
    accents.material.color.setHex(active ? 0xfff0c8 : 0xc2ffe4);
  }

  function setStyle(mode) {
    styleMode = mode % 3;
    plate.visible = styleMode === 0;
    gridLines.visible = styleMode === 0;
    underFrame.visible = styleMode === 0;
    border.visible = styleMode !== 2;
    halo.visible = styleMode !== 2;
    accents.visible = styleMode !== 2;
  }

  function update(timeSec) {
    plateMat.uniforms.uTime.value = timeSec;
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
