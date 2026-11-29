import * as THREE from 'three';
import {OrbitControls} from '/lib/OrbitControls.js';
import {createBase} from './sandtable.mjs';
import {createXRInput} from './xr-input.mjs';
import {createSoundFX} from './audio.mjs';
import {pickCloudPoint, worldToPCD} from './manipulation.mjs';
import {playRecording, recordingAvailable, watchLiveMap} from './live.mjs';
import {createDrone} from './drone.mjs';
import {createReplayMap} from './replay-map.mjs';
import {MAX_BYTES} from './pcd.mjs';

const PALETTES = [
  {name: 'RViz彩虹', gradient: 'linear-gradient(90deg,#4f46e5,#0ea5e9,#22c55e,#eab308,#ef4444)'},
  {name: '反射强度', gradient: 'linear-gradient(90deg,#2e94f2,#96d6e0,#fff5b8)'},
  {name: '建筑结构', gradient: 'linear-gradient(90deg,#1a617a,#6ef0e4,#e8fff7)'},
  {name: '森林青', gradient: 'linear-gradient(90deg,#17afc2,#abffca)'}
];
const SLICE_MODES = [
  {label: '完整', max: 1.05},
  {label: '掀顶75%', max: 0.72},
  {label: '剖面50%', max: 0.50},
  {label: '底层30%', max: 0.30}
];
const BASE_LABELS = ['全底座', '极简框', '纯点云'];

const el = id => document.getElementById(id);
const stage = el('stage');
const sizeInput = el('size');
const sliceBtn = el('slice');
const paletteBtn = el('palette');
const spinBtn = el('spin');
const heightKeyBar = document.querySelector('.height-key b');

let pointSize = 1;
let paletteIndex = 0;
let sliceIndex = 0;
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
// Studio + rim lighting matching /home/xingxun/gcs so the physical UAV model reads cleanly
scene.add(new THREE.HemisphereLight(0xdbeafe, 0x263b5e, 1.45));
scene.add(new THREE.AmbientLight(0xe2e8f0, 1.05));
const keyDirLight = new THREE.DirectionalLight(0xffffff, 1.9);
keyDirLight.position.set(18, 32, 16);
scene.add(keyDirLight);
const fillDirLight = new THREE.DirectionalLight(0x7ee0d0, 1.05);
fillDirLight.position.set(-18, 14, -16);
scene.add(fillDirLight);
const rimDirLight = new THREE.DirectionalLight(0xa78bfa, 0.85);
rimDirLight.position.set(0, 12, -24);
scene.add(rimDirLight);
const camera = new THREE.PerspectiveCamera(42, 1, 0.015, 20);
const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.enablePan = false;
controls.minDistance = 0.12;
controls.maxDistance = 3;

const table = new THREE.Group();
scene.add(table);
const updateDrone = createDrone(table);

let points, surface, cloudReady = false, xrAvailable = false, pendingPlacement = true;
let loading = false, startingXR = false;
let recenterAnim = null;

const pointMaterial = new THREE.ShaderMaterial({
  transparent: false,
  depthWrite: true,
  depthTest: true,
  uniforms: {
    pixelScale: {value: 1},
    heightRange: {value: 0.1},
    heightCenter: {value: 0},
    heightColorBounds: {value: new THREE.Vector2(0, 1)},
    pointSize: {value: 1},
    palette: {value: 0},
    sliceMax: {value: 1.05},
    xrMode: {value: 0}
  },
  vertexShader: `
    attribute float brightness;
    attribute vec3 surfaceNormal;
    uniform float pixelScale;
    uniform float heightRange;
    uniform float heightCenter;
    uniform float pointSize;
    varying float vIntensity;
    varying float vElevation;
    varying vec3 vNormal;
    varying float vHasNormal;
    void main() {
      vec4 eye = modelViewMatrix * vec4(position, 1.0);
      gl_Position = projectionMatrix * eye;
      // Generous crisp splat size so neighboring wall points merge into solid architectural surfaces in XR
      gl_PointSize = clamp(pixelScale * projectionMatrix[1][1] / max(0.01, -eye.z), 2.4, 18.0) * pointSize;
      vIntensity = brightness;
      vElevation = clamp((position.y - heightCenter) / heightRange + 0.5, 0.0, 1.0);
      float nLen = length(surfaceNormal);
      vHasNormal = step(0.1, nLen);
      vNormal = nLen > 0.1 ? surfaceNormal / nLen : vec3(0.0, 1.0, 0.0);
    }`,
  fragmentShader: `
    uniform float palette;
    uniform float sliceMax;
    uniform vec2 heightColorBounds;
    uniform float xrMode;
    varying float vIntensity;
    varying float vElevation;
    varying vec3 vNormal;
    varying float vHasNormal;

    // Exact GCS RViz HSL rainbow: h = (1 - t) * 0.72 (indigo -> blue -> cyan -> green -> yellow -> coral-red)
    vec3 hslToRgb(float h, float s, float l) {
      vec3 rgb = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
      return l + s * (rgb - 0.5) * (1.0 - abs(2.0 * l - 1.0));
    }

    vec3 gcsIntensity(float v) {
      return vec3(
        mix(0.18, 1.0, pow(v, 0.85)),
        mix(0.58, 0.96, v),
        mix(0.95, 0.72, v)
      );
    }

    vec3 samplePalette(float t, float mode, float vertical, float intensity) {
      if (mode < 0.5) {
        return hslToRgb((1.0 - t) * 0.72, 0.90, 0.56);
      } else if (mode < 1.5) {
        return gcsIntensity(clamp(intensity, 0.0, 1.0));
      } else if (mode < 2.5) {
        vec3 floorCol = mix(vec3(0.11, 0.36, 0.48), vec3(0.26, 0.62, 0.72), t);
        vec3 wallCol = mix(vec3(0.32, 0.86, 0.88), vec3(0.86, 1.0, 0.96), smoothstep(0.15, 0.90, t));
        float mixWall = mix(smoothstep(0.12, 0.85, t), smoothstep(0.18, 0.78, vertical), vHasNormal);
        return mix(floorCol, wallCol, mixWall);
      } else {
        vec3 low = vec3(0.08, 0.72, 0.80);
        vec3 mid = vec3(0.28, 0.92, 0.82);
        vec3 high = vec3(0.72, 1.0, 0.82);
        return t < 0.55 ? mix(low, mid, t / 0.55) : mix(mid, high, (t - 0.55) / 0.45);
      }
    }

    void main() {
      if (vElevation > sliceMax) discard;

      vec3 n = normalize(vNormal);
      float vertical = 1.0 - abs(n.y);

      // Slicing uses the full scan. Only the height palette starts at the source Z floor.
      float visibleTop = min(1.0, sliceMax);
      float colorSpan = min(visibleTop, heightColorBounds.y) - heightColorBounds.x;
      float localElev = colorSpan > 0.0
        ? clamp((vElevation - heightColorBounds.x) / colorSpan, 0.0, 1.0) : 0.0;
      float e = smoothstep(0.02, 0.98, localElev);

      // Subtle directional & edge shading so solid opaque walls show crisp 3D depth separation
      float keyLight = abs(dot(n, normalize(vec3(0.68, 0.58, 0.44))));
      float shade = mix(0.95, 0.76 + 0.28 * keyLight, vHasNormal);
      float matLight = 0.84 + 0.24 * sqrt(clamp(vIntensity, 0.0, 1.0));

      vec3 baseCol = samplePalette(e, palette, vertical, vIntensity);
      vec3 col = baseCol * shade * matLight * (1.0 + 0.16 * xrMode);

      if (sliceMax < 1.0) {
        float cutBand = smoothstep(0.035 * visibleTop, 0.0, sliceMax - vElevation);
        col = mix(col, vec3(1.0, 0.96, 0.78), cutBand * 0.85);
      }

      gl_FragColor = vec4(col, 1.0);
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
  pointMaterial.uniforms.sliceMax.value = SLICE_MODES[sliceIndex].max;
  if (heightKeyBar) heightKeyBar.style.background = PALETTES[paletteIndex].gradient;
  if (sliceBtn) {
    sliceBtn.textContent = '剖切：' + SLICE_MODES[sliceIndex].label;
    sliceBtn.classList.toggle('active', sliceIndex > 0);
  }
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
    sliceLabel: SLICE_MODES[sliceIndex].label,
    sliceActive: sliceIndex > 0,
    paletteName: PALETTES[paletteIndex].name,
    spin: autoSpin,
    baseLabel: BASE_LABELS[baseStyle],
    pointPct: Math.round(pointSize * 100)
  });
}

function handleAction(id) {
  if (id === 'replay' && (hasRecording || playingRecording)) {
    startSource(true);
  } else if (id === 'stopReplay' && playingRecording) {
    stopSource();
  } else if (id === 'probe') {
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
  } else if (id === 'slice') {
    sliceIndex = (sliceIndex + 1) % SLICE_MODES.length;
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
if (sliceBtn) sliceBtn.onclick = () => handleAction('slice');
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

let stopWatching = null, liveSession = null;
function display(cloud, name, live = false) {
  const span = Math.max(...cloud.extent);
  const continuing = live && liveSession === cloud.live.session;
  const referenceSpan = live ? Math.max(5, span) : span;
  let scale = cloud.scale ?? (referenceSpan > 0 ? .6 / referenceSpan : 1);
  if (continuing) scale = displayScale;
  const center = continuing ? cloudCenter : cloud.center;
  const shift = new THREE.Vector3(cloud.center[0] - center[0], cloud.center[2] - center[2], center[1] - cloud.center[1]);
  const geometry = cloud.geometry ?? new THREE.BufferGeometry();
  if (!cloud.geometry) {
    geometry.setAttribute('position', new THREE.BufferAttribute(cloud.positions, 3));
    geometry.setAttribute('brightness', new THREE.BufferAttribute(cloud.brightness, 1));
    if (cloud.normals) geometry.setAttribute('surfaceNormal', new THREE.BufferAttribute(cloud.normals, 3));
    if (continuing) geometry.translate(shift.x, shift.y, shift.z);
    geometry.scale(scale, scale, scale);
  }
  shift.multiplyScalar(scale);
  if (points) {
    table.remove(points);
    points.geometry.dispose();
    if (!continuing) { table.remove(surface.base); surface.dispose(); }
  }
  sourceXYZ = cloud.sourceXYZ;
  cloudCenter = center;
  displayScale = scale;
  sourceBounds.setFromCenterAndSize(new THREE.Vector3(...cloud.center), new THREE.Vector3(...cloud.extent));
  // Allow a fingertip-sized margin on thin or planar scans (5 mm at default table size).
  sourceBounds.expandByScalar(.005 / scale);
  if (!continuing) {
    marker.visible = false;
    el('coordinate').textContent = picking ? '点击点云读取原始 PCD 坐标' : '';
  }
  points = new THREE.Points(geometry, pointMaterial);
  const [width, depth, height] = cloud.extent.map(x => x * scale);
  const heightRange = Math.max(0.001, height);
  pointMaterial.uniforms.heightRange.value = heightRange;
  const minZ = cloud.center[2] - cloud.extent[2] / 2;
  const maxZ = cloud.center[2] + cloud.extent[2] / 2;
  const colorBounds = pointMaterial.uniforms.heightColorBounds.value;
  if (maxZ <= 0) colorBounds.set(1, 1);
  else if (minZ >= 0) colorBounds.set(0, 1);
  else {
    // Map original Z=0 and the actual top into the same normalized units as vElevation.
    colorBounds.set(.5 - cloud.center[2] * scale / heightRange, .5 + .5 * height / heightRange);
  }
  pointMaterial.uniforms.heightCenter.value = shift.y;
  if (!continuing) {
    surface = live ? createBase(.6, .6, 0, name) : createBase(width, depth, height, name);
    table.add(surface.base);
    syncUIState();
    if (!renderer.xr.isPresenting && !cloud.geometry) resetPreview();
  }
  if (live) {
    // Extend the base under new scans. The world origin and table pose stay fixed.
    surface.base.scale.set(Math.max(.16, width + .06) / .66, 1, Math.max(.16, depth + .06) / .66);
    surface.base.position.set(shift.x, shift.y - height / 2 - .01, shift.z);
    liveSession = cloud.live.session;
  }
  table.add(points);
  el('name').textContent = name;
  showPointCount(cloud.count ?? geometry.drawRange.count, live ? cloud.live.frame : cloud.encoding);
  cloudReady = true;
}

let lastDronePose = null;
function showDrone(pose, missingText = '') {
  lastDronePose = pose || null;
  updateDrone(lastDronePose, cloudCenter, displayScale, surface?.base?.position.y ?? -0.1, performance.now());
  const info = el('drone-info');
  const text = pose ? '位置 · ' + pose.slice(0, 3).map((v, i) => 'XYZ'[i] + ' ' + v.toFixed(2)).join('   ') + ' m' : missingText;
  if (info.textContent !== text) info.textContent = text;
  info.hidden = !text;
}

function showPointCount(count, frame) {
  const label = count.toLocaleString('en-US') + ' 个有效点 · ' + frame + ' · Z 轴朝上';
  if (el('stats').textContent !== label) el('stats').textContent = label;
}

function updateEnter() {
  const disabled = !cloudReady || (!!stopWatching && !liveSession) || !xrAvailable || loading || startingXR || renderer.xr.isPresenting;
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
        showDrone(null);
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

let hasRecording = false, playingRecording = false;
function updateSourceButton() {
  el('live').textContent = playingRecording ? '从头重播' : stopWatching ? '暂停接收' :
    hasRecording ? '播放飞行记录' : '实时点云';
  el('live').setAttribute('aria-pressed', String(!!stopWatching));
  el('stop-replay').hidden = !playingRecording;
  el('download-map').hidden = !hasRecording;
  input.setUIState({replayAvailable: hasRecording || playingRecording, playingRecording});
}

async function discoverRecording() {
  try { hasRecording = await recordingAvailable(); }
  catch { hasRecording = false; }
  updateSourceButton();
}

function endLive() {
  stopWatching?.();
  stopWatching = liveSession = null;
  playingRecording = false;
  updateSourceButton();
  input.setUIState({liveStatus: ''});
  updateEnter();
}

function startSource(recording) {
  endLive();
  ++generation;
  worker?.terminate();
  loading = false;
  playingRecording = recording;
  message(recording ? '正在读取第一帧…' : '等待无人机点云，当前预览会在收到地图后替换。');
  showDrone(null);
  let lastDockUpdate = -Infinity;
  function statusChanged(status, stale = false) {
    if (stale) showDrone(null, '等待新的里程计与点云');
    message(status);
    const now = performance.now();
    if (!recording || now - lastDockUpdate >= 500 || !status.startsWith('飞行记录回放')) {
      input.setUIState({liveStatus: status});
      lastDockUpdate = now;
    }
  }
  if (recording) {
    let map;
    stopWatching = playRecording((meta, rows, pose) => {
      if (!map) {
        map = createReplayMap(meta);
        map.append(rows);
        display({...map, encoding: meta.frame}, 'FAST-LIO 探索回放');
        liveSession = meta;
        updateEnter();
      } else {
        map.append(rows);
        showPointCount(map.geometry.drawRange.count, meta.frame);
      }
      showDrone(pose, meta.version === 3 ? '当前扫描无同步里程计' : '此记录没有可用的同坐标系里程计');
    }, statusChanged);
  } else {
    stopWatching = watchLiveMap(cloud => {
      display(cloud, 'FAST-LIO 实时探索', true);
      showDrone(cloud.live.pose, '当前扫描无同步里程计');
      updateEnter();
    }, statusChanged);
  }
  updateSourceButton();
  updateEnter();
}

function stopSource() {
  const hint = playingRecording ? '已停止回放' : '已暂停接收';
  endLive();
  message(cloudReady ? hint + '，保留当前地图。' : '');
  input.setUIState({liveStatus: hint});
  if (!cloudReady) loadSample();
}

el('live').onclick = async () => {
  if (stopWatching && !playingRecording) return stopSource();
  if (playingRecording) return startSource(true);
  const id = generation;
  await discoverRecording();
  if (id === generation) startSource(hasRecording);
};
el('stop-replay').onclick = stopSource;
discoverRecording();
window.addEventListener('focus', discoverRecording);

el('file').onchange = event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  endLive();
  load(file.name, () => {
    if (file.size > MAX_BYTES) throw Error('单个文件上限为 128 MiB');
    return file.arrayBuffer();
  });
};

function loadSample() {
  load('field-20261127.pcd', async () => {
    const res = await fetch('/maps/field-20261127.pcd');
    if (!res.ok) throw Error('样例读取失败，可以使用「打开 PCD」选择文件');
    return res.arrayBuffer();
  });
}
if (new URLSearchParams(location.search).get('replay') === '1') startSource(true);
else loadSample();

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
  if (lastDronePose) updateDrone(lastDronePose, cloudCenter, displayScale, surface?.base?.position.y ?? -0.1, time);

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
    pointMaterial.uniforms.pixelScale.value = 2.6 * Math.pow(table.scale.x, 0.78);
  } else {
    if (autoSpin && !picking) table.rotation.y += dt * 0.28;
    controls.update();
    pointMaterial.uniforms.xrMode.value = 0;
    pointMaterial.uniforms.pixelScale.value = renderer.domElement.height * 0.00105;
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
    if (playingRecording) startSource(true);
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
