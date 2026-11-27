import * as THREE from 'three';
import {OrbitControls} from '/lib/OrbitControls.js';
import {createBase} from './sandtable.mjs';
import {createXRInput} from './xr-input.mjs';
import {MAX_BYTES} from './pcd.mjs';

const el = id => document.getElementById(id);
const stage = el('stage');
let pointSize = 1;
el('size').oninput = event => { pointSize = Number(event.target.value) / 100; };
const message = text => { el('message').textContent = text; };
let renderer;
try {
  renderer = new THREE.WebGLRenderer({alpha:true, antialias:true});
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
const input = createXRInput(scene, table);
let points, surface, cloudReady = false, xrAvailable = false, pendingPlacement = true;
let loading = false, startingXR = false;
const pointMaterial = new THREE.ShaderMaterial({
  uniforms: {pixelScale: {value: 1}, heightRange: {value: .1}, pointSize: {value: 1}},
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
      gl_PointSize = clamp(pixelScale * projectionMatrix[1][1] / max(0.01, -eye.z), 1.5, 12.0) * pointSize;
      light = sqrt(brightness);
      elevation = clamp(position.y / heightRange + 0.5, 0.0, 1.0);
    }`,
  fragmentShader: `
    varying float light;
    varying float elevation;
    void main() {
      if (distance(gl_PointCoord, vec2(0.5)) > 0.5) discard;
      vec3 tint = mix(vec3(0.09,0.69,0.76), vec3(0.67,1.0,0.79), smoothstep(0.15,0.86,elevation));
      gl_FragColor = vec4(tint * (0.71 + 0.29 * light), 1.0);
    }`
});

function resetPreview() {
  table.scale.setScalar(1);
  if (surface) surface.border.material.color.setHex(0x65bcb7);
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
    for (const part of surface.base.children) {
      part.geometry.dispose();
      part.material.dispose();
    }
  }
  points = new THREE.Points(geometry, pointMaterial);
  const [width, depth, height] = cloud.extent.map(x => x * scale);
  pointMaterial.uniforms.heightRange.value = Math.max(.001,height);
  surface = createBase(width,depth,height);
  table.add(points, surface.base);
  resetPreview();
  el('name').textContent = name;
  el('stats').textContent = cloud.count.toLocaleString('en-US') + ' 个有效点 · ' + cloud.encoding + ' · Z 轴朝上';
  cloudReady = true;
}

function updateEnter() {
  el('enter').disabled = !cloudReady || !xrAvailable || loading || startingXR || renderer.xr.isPresenting;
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
    worker = new Worker('/worker.mjs', {type:'module'});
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
function positionInFront(pose) {
  const {position, orientation} = pose.transform;
  direction.set(0, 0, -1).applyQuaternion(orientation);
  direction.y = 0;
  if (direction.lengthSq() < 0.0001) direction.set(0, 0, -1);
  direction.normalize();
  table.position.set(position.x, position.y - 0.24, position.z).addScaledVector(direction, 0.82);
  table.rotation.y = Math.atan2(-direction.x, -direction.z);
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
renderer.setAnimationLoop((time, frame) => {
  if (frame) {
    if (pendingPlacement) {
      const pose = frame.getViewerPose(renderer.xr.getReferenceSpace());
      if (!pose) return;
      positionInFront(pose);
      pendingPlacement = false;
    }
    input.update(frame,renderer.xr.getReferenceSpace(),time,surface);
    pointMaterial.uniforms.pixelScale.value = 1.85 * Math.sqrt(table.scale.x);
  } else {
    controls.update();
    pointMaterial.uniforms.pixelScale.value = renderer.domElement.height * 0.00085;
  }
  pointMaterial.uniforms.pointSize.value = pointSize;
  renderer.render(scene, camera);
});

const readyTip = '放下手柄，举起双手。单手捏合拖动，双手捏合后可缩放或旋转。';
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
el('enter').onclick = async () => {
  startingXR = true;
  updateEnter();
  let session;
  try {
    session = await navigator.xr.requestSession('immersive-ar', {requiredFeatures:['local'], optionalFeatures:['hand-tracking']});
    input.attach(session, () => { pendingPlacement = true; table.scale.setScalar(1); });
    session.addEventListener('end', () => {
      controls.enabled = true;
      requestAnimationFrame(() => { resetPreview(); resize(); updateEnter(); });
    }, {once:true});
    pendingPlacement = true;
    controls.enabled = false;
    await renderer.xr.setSession(session);
    message('');
  } catch (error) {
    if (session) await session.end().catch(() => {});
    message('无法进入悬浮模式：' + error.message);
  } finally {
    startingXR = false;
    updateEnter();
  }
};
