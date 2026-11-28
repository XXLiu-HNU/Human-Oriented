import * as THREE from 'three';
import {OrbitControls} from '/lib/OrbitControls.js';
import {createBase} from './sandtable.mjs';
import {createXRInput} from './xr-input.mjs';
import {createSoundFX} from './audio.mjs';
import {pickCloudPoint, worldToPCD} from './manipulation.mjs';
import {MAX_BYTES} from './pcd.mjs';

const PALETTES = [
  {name: '森林青', gradient: 'linear-gradient(90deg,#17afc2,#abffca)'},
  {name: '热力图', gradient: 'linear-gradient(90deg,#1c7ed6,#49e6b8,#ffd166,#ff7b6b)'},
  {name: '高对比', gradient: 'linear-gradient(90deg,#38d9ff,#e8ffff,#ffe08a)'}
];
const BASE_LABELS = ['全底座', '极简框', '纯点云'];

const el = id => document.getElementById(id);
const stage = el('stage');
const sizeInput = el('size');
const paletteBtn = el('palette');
const spinBtn = el('spin');
const heightKeyBar = document.querySelector('.height-key b');

let pointSize = 1;
let paletteIndex = 0;
let baseStyle = 0;
let autoSpin = false;

const message = text => { el('message').textContent = text; };
let renderer;
try {
  renderer = new THREE.WebGLRenderer({alpha: true, antialias: true});
} catch (error) {
  message('无法启动 WebGL 2，请使用支持硬件加速的浏览器。');
  throw error;
}
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setClearColor(0x000000, 0);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local');
stage.appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(42, 1, 0.015, 20);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.enablePan = false;
controls.minDistance = 0.12;
controls.maxDistance = 3;

const table = new THREE.Group();
scene.add(table);

let points, surface, cloudReady = false, xrAvailable = false, pendingPlacement = true;
let loading = false, startingXR = false;
let recenterAnim = null;

const pointMaterial = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: true,
  uniforms: {
    pixelScale: {value: 1},
    heightRange: {value: 0.1},
    pointSize: {value: 1},
    palette: {value: 0},
    xrMode: {value: 0}
  },
  vertexShader: `
    attribute float brightness;
    uniform float pixelScale;
    uniform float heightRange;
    uniform float pointSize;
    varying float light;
    varying float elevation;
    void main() {
      vec4 eye = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * eye;
      gl_PointSize = clamp(pixelScale * projectionMatrix[1][1] / max(0.01, -eye.z), 1.8, 13.5) * pointSize;
      light = sqrt(brightness);
      elevation = clamp(position.y / heightRange + 0.5, 0.0, 1.0);
    }`,
  fragmentShader: `
    uniform float palette;
    uniform float xrMode;
    varying float light;
    varying float elevation;
    vec3 samplePalette(float t, float mode) {
      if (mode < 0.5) {
        vec3 low = vec3(0.08, 0.72, 0.80);
        vec3 mid = vec3(0.28, 0.92, 0.82);
        vec3 high = vec3(0.72, 1.0, 0.82);
        return t < 0.55 ? mix(low, mid, t / 0.55) : mix(mid, high, (t - 0.55) / 0.45);
      } else if (mode < 1.5) {
        vec3 c0 = vec3(0.11, 0.52, 0.86);
        vec3 c1 = vec3(0.26, 0.90, 0.72);
        vec3 c2 = vec3(1.0, 0.82, 0.38);
        vec3 c3 = vec3(1.0, 0.48, 0.40);
        if (t < 0.35) return mix(c0, c1, t / 0.35);
        if (t < 0.72) return mix(c1, c2, (t - 0.35) / 0.37);
        return mix(c2, c3, (t - 0.72) / 0.28);
      } else {
        vec3 low = vec3(0.22, 0.86, 1.0);
        vec3 mid = vec3(0.92, 1.0, 1.0);
        vec3 high = vec3(1.0, 0.88, 0.52);
        return t < 0.55 ? mix(low, mid, t / 0.55) : mix(mid, high, (t - 0.55) / 0.45);
      }
    }
    void main() {
      float d = distance(gl_PointCoord, vec2(0.5));
      if (d > 0.5) discard;
      float core = smoothstep(0.5, 0.16, d);
      float glow = smoothstep(0.5, 0.0, d);
      float e = smoothstep(0.08, 0.92, elevation);
      vec3 tint = samplePalette(e, palette);
      float lum = (0.72 + 0.28 * light) * (1.0 + 0.14 * xrMode) + 0.16 * core;
      gl_FragColor = vec4(tint * lum, mix(0.68, 1.0, glow));
    }`
});

let picking = false, sourceXYZ;
let probing = true, cloudCenter, displayScale;
const sourceBounds = new THREE.Box3();
const tipPCD = new THREE.Vector3();
function fingertipCoordinates(worldPosition) {
  return worldToPCD(points, worldPosition, cloudCenter, displayScale, tipPCD);
}
const marker = new THREE.Mesh(new THREE.SphereGeometry(.004, 16, 12),
  new THREE.MeshBasicMaterial({color: 0xffa64d, depthTest: false}));
marker.visible = false;
marker.renderOrder = 25;
table.add(marker);

function pick(ray) {
  if (!picking || !points) return;
  const index = pickCloudPoint(points, ray, .004);
  marker.visible = index >= 0;
  let pickText;
  if (marker.visible) {
    marker.position.fromBufferAttribute(points.geometry.attributes.position, index);
    const xyz = sourceXYZ.subarray(index * 3, index * 3 + 3);
    pickText = 'PCD  ' + ['X', 'Y', 'Z'].map((axis, i) => axis + ' ' + xyz[i].toFixed(3)).join('   ');
  } else pickText = '未选中点，请重新瞄准';
  el('coordinate').textContent = pickText;
}

function syncUIState() {
  sizeInput.value = String(Math.round(pointSize * 100));
  pointMaterial.uniforms.palette.value = paletteIndex;
  if (heightKeyBar) heightKeyBar.style.background = PALETTES[paletteIndex].gradient;
  if (paletteBtn) paletteBtn.textContent = '配色：' + PALETTES[paletteIndex].name;
  if (spinBtn) {
    spinBtn.textContent = autoSpin ? '停止自转' : '自动旋转';
    spinBtn.classList.toggle('active', autoSpin);
  }
  if (surface) surface.setStyle(baseStyle);
  el('pick').setAttribute('aria-pressed', String(picking));
  el('pick').textContent = picking ? '结束取点' : '取点';
  el('pick').classList.toggle('active', picking);
  renderer.domElement.style.cursor = picking ? 'crosshair' : '';
  input.setUIState({
    probing,
    paletteName: PALETTES[paletteIndex].name,
    spin: autoSpin,
    baseLabel: BASE_LABELS[baseStyle],
    pointPct: Math.round(pointSize * 100)
  });
}

function handleAction(id) {
  if (id === 'probe') {
    probing = !probing;
    syncUIState();
  } else if (id === 'pick') {
    picking = !picking;
    marker.visible = false;
    el('coordinate').textContent = picking ? '点击点云读取原始 PCD 坐标' : '';
    syncUIState();
  } else if (id === 'lesson') {
    if (input.lessonActive) input.stopLesson();
    else {
      probing = true;
      input.startLesson();
    }
    syncUIState();
  } else if (id === 'sizeDown') {
    pointSize = Math.max(0.65, Math.round((pointSize - 0.15) * 100) / 100);
    syncUIState();
  } else if (id === 'sizeUp') {
    pointSize = Math.min(1.8, Math.round((pointSize + 0.15) * 100) / 100);
    syncUIState();
  } else if (id === 'palette') {
    paletteIndex = (paletteIndex + 1) % PALETTES.length;
    syncUIState();
  } else if (id === 'spin') {
    autoSpin = !autoSpin;
    syncUIState();
  } else if (id === 'base') {
    baseStyle = (baseStyle + 1) % BASE_LABELS.length;
    syncUIState();
  }
}

const sound = createSoundFX();
const input = createXRInput(scene, table, handleAction, fingertipCoordinates, xyz => sourceBounds.containsPoint(xyz), sound);
el('pick').onclick = () => handleAction('pick');
let clickStart;
const canvas = renderer.domElement;
canvas.addEventListener('pointerdown', event => {
  clickStart = event.isPrimary && event.button === 0 ? {id: event.pointerId, x: event.clientX, y: event.clientY} : null;
});
canvas.addEventListener('pointercancel', () => { clickStart = null; });
canvas.addEventListener('pointerup', event => {
  if (!clickStart || event.pointerId !== clickStart.id) return;
  const moved = Math.hypot(event.clientX - clickStart.x, event.clientY - clickStart.y);
  clickStart = null;
  if (!picking || moved > 4 || renderer.xr.isPresenting) return;
  const rect = canvas.getBoundingClientRect();
  const cursor = new THREE.Vector2(2 * (event.clientX - rect.left) / rect.width - 1,
    1 - 2 * (event.clientY - rect.top) / rect.height);
  const caster = new THREE.Raycaster();
  caster.setFromCamera(cursor, camera);
  pick(caster.ray);
});

sizeInput.oninput = event => {
  pointSize = Number(event.target.value) / 100;
  syncUIState();
};
if (paletteBtn) paletteBtn.onclick = () => handleAction('palette');
if (spinBtn) spinBtn.onclick = () => handleAction('spin');

function resetPreview() {
  table.scale.setScalar(1);
  if (surface) surface.setActive(false);
  table.position.set(0, 0, 0);
  table.rotation.set(0, 0, 0);
  camera.position.set(0.32, 0.38, 0.65).multiplyScalar(Math.max(1, 1.25 / camera.aspect));
  controls.target.set(0, 0, 0);
  controls.update();
}
resetPreview();
el('reset').onclick = resetPreview;

function display(cloud, name) {
  const span = Math.max(...cloud.extent);
  const scale = span > 0 ? 0.6 / span : 1;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(cloud.positions, 3));
  geometry.setAttribute('brightness', new THREE.BufferAttribute(cloud.brightness, 1));
  geometry.scale(scale, scale, scale);
  if (points) {
    table.remove(points, surface.base);
    points.geometry.dispose();
    surface.dispose();
  }
  sourceXYZ = cloud.sourceXYZ;
  cloudCenter = cloud.center;
  displayScale = scale;
  sourceBounds.setFromCenterAndSize(new THREE.Vector3(...cloud.center), new THREE.Vector3(...cloud.extent));
  // Allow a fingertip-sized margin on thin or planar scans (5 mm at default table size).
  sourceBounds.expandByScalar(.005 / scale);
  marker.visible = false;
  el('coordinate').textContent = picking ? '点击点云读取原始 PCD 坐标' : '';
  points = new THREE.Points(geometry, pointMaterial);
  const [width, depth, height] = cloud.extent.map(x => x * scale);
  pointMaterial.uniforms.heightRange.value = Math.max(0.001, height);
  surface = createBase(width, depth, height, name);
  table.add(points, surface.base);
  syncUIState();
  resetPreview();
  el('name').textContent = name;
  el('stats').textContent = cloud.count.toLocaleString('en-US') + ' 个有效点 · ' + cloud.encoding + ' · Z 轴朝上';
  cloudReady = true;
}

function updateEnter() {
  const disabled = !cloudReady || !xrAvailable || loading || startingXR || renderer.xr.isPresenting;
  el('enter').disabled = disabled;
  el('learn').disabled = disabled;
}

let generation = 0, worker;
async function load(name, getBytes) {
  const id = ++generation;
  worker?.terminate();
  loading = true;
  updateEnter();
  message('正在读取 ' + name + '…');
  try {
    const data = await getBytes();
    if (id !== generation) return;
    worker = new Worker('/worker.mjs', {type: 'module'});
    const finish = error => {
      if (generation !== id) return;
      worker.terminate();
      worker = undefined;
      loading = false;
      message(error || '');
      updateEnter();
    };
    worker.onmessage = event => {
      if (generation !== id) return;
      try {
        if (event.data.error) throw Error(event.data.error);
        display(event.data.cloud, name);
        finish();
      } catch (error) { finish(error.message); }
    };
    worker.onerror = event => finish(event.message || '点云解析失败');
    worker.postMessage(data, [data]);
  } catch (error) {
    if (generation === id) {
      loading = false;
      message(error.message);
      updateEnter();
    }
  }
}

el('file').onchange = event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (file) load(file.name, () => {
    if (file.size > MAX_BYTES) throw Error('单个文件上限为 128 MiB');
    return file.arrayBuffer();
  });
};

load('field-20261127.pcd', async () => {
  const res = await fetch('/maps/field-20261127.pcd');
  if (!res.ok) throw Error('样例读取失败，可以使用「打开 PCD」选择文件');
  return res.arrayBuffer();
});

const direction = new THREE.Vector3();
function computeFrontTarget(pose) {
  const {position, orientation} = pose.transform;
  direction.set(0, 0, -1).applyQuaternion(orientation);
  direction.y = 0;
  if (direction.lengthSq() < 0.0001) direction.set(0, 0, -1);
  direction.normalize();
  const targetPos = new THREE.Vector3(position.x, position.y - 0.24, position.z).addScaledVector(direction, 0.82);
  const targetYaw = Math.atan2(-direction.x, -direction.z);
  return {targetPos, targetYaw};
}

let firstPlacement = true;
function startPlacement(pose, time) {
  input.anchorDock(pose);
  const {targetPos, targetYaw} = computeFrontTarget(pose);
  if (firstPlacement) {
    table.position.copy(targetPos);
    table.rotation.set(0, targetYaw, 0);
    table.scale.setScalar(1);
    firstPlacement = false;
    recenterAnim = null;
  } else {
    recenterAnim = {
      startTime: time,
      duration: 340,
      fromPos: table.position.clone(),
      toPos: targetPos,
      fromScale: table.scale.x,
      toScale: 1,
      fromYaw: table.rotation.y,
      toYaw: targetYaw
    };
  }
}

function resize() {
  if (renderer.xr.isPresenting) return;
  const {width, height} = stage.getBoundingClientRect();
  renderer.setSize(width, height, false);
  camera.aspect = width / Math.max(1, height);
  camera.updateProjectionMatrix();
}
new ResizeObserver(resize).observe(stage);
resize();

let prevLoopTime = 0;
renderer.setAnimationLoop((time, frame) => {
  const dt = prevLoopTime ? Math.min(0.05, Math.max(0, (time - prevLoopTime) / 1000)) : 0;
  prevLoopTime = time;
  if (surface) surface.update(time * 0.001);

  if (frame) {
    if (pendingPlacement) {
      const pose = frame.getViewerPose(renderer.xr.getReferenceSpace());
      if (!pose) return;
      startPlacement(pose, time);
      pendingPlacement = false;
    }

    if (recenterAnim) {
      const u = Math.min(1, (time - recenterAnim.startTime) / recenterAnim.duration);
      const ease = 1 - Math.pow(1 - u, 3);
      table.position.lerpVectors(recenterAnim.fromPos, recenterAnim.toPos, ease);
      table.scale.setScalar(THREE.MathUtils.lerp(recenterAnim.fromScale, recenterAnim.toScale, ease));
      let dYaw = recenterAnim.toYaw - recenterAnim.fromYaw;
      while (dYaw > Math.PI) dYaw -= Math.PI * 2;
      while (dYaw < -Math.PI) dYaw += Math.PI * 2;
      table.rotation.y = recenterAnim.fromYaw + dYaw * ease;
      if (u >= 1) recenterAnim = null;
    }

    const activeCount = input.update(frame, renderer.xr.getReferenceSpace(), time, surface);
    if (activeCount > 0 || input.palmCarrying) recenterAnim = null;
    if (autoSpin && activeCount === 0 && !input.palmCarrying && !recenterAnim) table.rotation.y += dt * 0.28;

    input.refreshCoordinates(time);
    pointMaterial.uniforms.xrMode.value = 1;
    pointMaterial.uniforms.pixelScale.value = 1.95 * Math.sqrt(table.scale.x);
  } else {
    if (autoSpin && !picking) table.rotation.y += dt * 0.28;
    controls.update();
    pointMaterial.uniforms.xrMode.value = 0;
    pointMaterial.uniforms.pixelScale.value = renderer.domElement.height * 0.00088;
  }
  pointMaterial.uniforms.pointSize.value = pointSize;
  renderer.render(scene, camera);
});

const readyTip = '张开手，掌心朝上托回地图。捏合拖动，双手拉开放大，食指伸入读取坐标。';
async function checkXR() {
  try { xrAvailable = !!await navigator.xr?.isSessionSupported('immersive-ar'); }
  catch { xrAvailable = false; }
  el('xr-info').textContent = xrAvailable ? readyTip : (isSecureContext
    ? '当前浏览器可预览点云。请在 PICO 浏览器中进入悬浮模式。'
    : '悬浮模式需要 HTTPS，或通过 USB 转发后使用 localhost。');
  updateEnter();
}
checkXR();
navigator.xr?.addEventListener('devicechange', checkXR);

async function enterXR(withLesson) {
  sound.unlock();
  startingXR = true;
  updateEnter();
  let session;
  try {
    session = await navigator.xr.requestSession('immersive-ar', {requiredFeatures: ['local'], optionalFeatures: ['hand-tracking']});
    marker.visible = false;
    input.attach(session, () => { pendingPlacement = true; });
    session.addEventListener('end', () => {
      controls.enabled = true;
      recenterAnim = null;
      firstPlacement = true;
      requestAnimationFrame(() => { resetPreview(); resize(); updateEnter(); });
    }, {once: true});
    firstPlacement = true;
    pendingPlacement = true;
    recenterAnim = null;
    controls.enabled = false;
    await renderer.xr.setSession(session);
    if (withLesson) {
      probing = true;
      input.startLesson();
    }
    syncUIState();
    message('');
  } catch (error) {
    if (session) await session.end().catch(() => {});
    message('无法进入悬浮模式：' + error.message);
  } finally {
    startingXR = false;
    updateEnter();
  }
}

el('enter').onclick = () => enterXR(false);
el('learn').onclick = () => enterXR(true);
