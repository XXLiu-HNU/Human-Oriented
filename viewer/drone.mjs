import * as T from 'three';
import {GLTFLoader} from 'three/addons/loaders/GLTFLoader.js';

const rosToScene = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), -Math.PI / 2);
// Same neutral heading as the GCS model. The asset is Z-up, with its nose along -Y.
const meshToBody = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), Math.PI / 2);

export function placeDrone(group, pose, center, scale) {
  const [x, y, z, qx, qy, qz, qw] = pose;
  group.position.set((x - center[0]) * scale, (z - center[2]) * scale, (center[1] - y) * scale);
  group.quaternion.set(qx, qy, qz, qw).normalize().premultiply(rosToScene).multiply(meshToBody);
  // The GCS mesh is already in meters for the 250 mm wheelbase airframe.
  group.scale.setScalar(scale);
}

function createGlowTexture() {
  const size = 128, half = size / 2;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d');
  const grad = ctx.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, 'rgba(255, 255, 255, 1)');
  grad.addColorStop(0.18, 'rgba(255, 255, 255, 0.82)');
  grad.addColorStop(0.45, 'rgba(255, 255, 255, 0.25)');
  grad.addColorStop(0.75, 'rgba(255, 255, 255, 0.05)');
  grad.addColorStop(1, 'rgba(255, 255, 255, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  return new T.CanvasTexture(canvas);
}

export function createDrone(table) {
  const anchor = new T.Group();
  anchor.name = '里程计 · 云雀 M';
  anchor.visible = false;
  table.add(anchor);

  // GCS-style compact luminous LED beacon (white core + additive sky-blue shell + radial glow halo)
  const beaconColor = 0x7dd3fc;
  const beaconGroup = new T.Group();
  const core = new T.Mesh(
    new T.SphereGeometry(0.0038, 16, 16),
    new T.MeshBasicMaterial({color: 0xffffff})
  );
  const shell = new T.Mesh(
    new T.SphereGeometry(0.0065, 16, 16),
    new T.MeshBasicMaterial({
      color: beaconColor, transparent: true, opacity: 0.78, blending: T.AdditiveBlending, depthWrite: false
    })
  );
  const halo = new T.Sprite(new T.SpriteMaterial({
    map: createGlowTexture(),
    color: beaconColor,
    transparent: true,
    opacity: 0.82,
    blending: T.AdditiveBlending,
    depthWrite: false
  }));
  halo.scale.set(0.032, 0.032, 1);
  beaconGroup.add(core, shell, halo);
  beaconGroup.visible = false;
  table.add(beaconGroup);

  // GCS-style luminous sky-blue flight trajectory line
  const MAX_TRAIL = 4096;
  const trailPositions = new Float32Array(MAX_TRAIL * 3);
  const trailGeom = new T.BufferGeometry();
  trailGeom.setAttribute('position', new T.BufferAttribute(trailPositions, 3));
  trailGeom.setDrawRange(0, 0);
  const trailLine = new T.Line(
    trailGeom,
    new T.LineBasicMaterial({color: beaconColor, transparent: true, opacity: 0.85, depthWrite: false})
  );
  trailLine.renderOrder = 5;
  trailLine.frustumCulled = false;
  trailLine.visible = false;
  table.add(trailLine);
  let trailCount = 0;
  const lastTrailPos = new T.Vector3();

  const target = {position: new T.Vector3(), quaternion: new T.Quaternion(), scale: new T.Vector3()};
  let hasSmoothPose = false;
  let lastTimeMs = 0;
  let requested = false;

  return function update(pose, center, scale, baseY = -0.1, timeMs = 0) {
    anchor.visible = beaconGroup.visible = !!pose;
    if (!pose) {
      hasSmoothPose = false;
      trailCount = 0;
      trailGeom.setDrawRange(0, 0);
      trailLine.visible = false;
      return;
    }
    placeDrone(target, pose, center, scale);
    const visualScale = Math.max(scale * 3.8, 0.042);
    anchor.scale.setScalar(visualScale);

    const dt = lastTimeMs ? Math.min(80, Math.max(0, timeMs - lastTimeMs)) : 16;
    lastTimeMs = timeMs;

    const jumped = !hasSmoothPose || anchor.position.distanceToSquared(target.position) > 0.15 * 0.15;
    if (jumped) {
      anchor.position.copy(target.position);
      anchor.quaternion.copy(target.quaternion);
      hasSmoothPose = true;
      trailPositions[0] = anchor.position.x;
      trailPositions[1] = anchor.position.y;
      trailPositions[2] = anchor.position.z;
      trailCount = 1;
      lastTrailPos.copy(anchor.position);
      trailGeom.setDrawRange(0, 1);
      trailGeom.attributes.position.needsUpdate = true;
      trailLine.visible = true;
    } else {
      const posAlpha = 1 - Math.exp(-dt / 95);
      const rotAlpha = 1 - Math.exp(-dt / 125);
      anchor.position.lerp(target.position, posAlpha);
      anchor.quaternion.slerp(target.quaternion, rotAlpha);
      if (trailCount < MAX_TRAIL && anchor.position.distanceToSquared(lastTrailPos) >= 0.004 * 0.004) {
        const idx = trailCount * 3;
        trailPositions[idx] = anchor.position.x;
        trailPositions[idx + 1] = anchor.position.y;
        trailPositions[idx + 2] = anchor.position.z;
        trailCount++;
        lastTrailPos.copy(anchor.position);
        trailGeom.setDrawRange(0, trailCount);
        trailGeom.attributes.position.needsUpdate = true;
        trailLine.visible = true;
      }
    }

    // Position the subtle LED beacon right above the airframe center
    beaconGroup.position.copy(anchor.position);
    beaconGroup.position.y += 0.004;
    const pulse = 1 + 0.08 * Math.sin(timeMs * 0.004);
    halo.scale.set(0.032 * pulse, 0.032 * pulse, 1);

    if (requested) return;
    requested = true;
    new GLTFLoader().load('/models/yunque-M-lite.glb', ({scene}) => {
      scene.traverse(child => {
        if (!child.isMesh || !child.material) return;
        // Lift dark carbon-fiber PBR materials exactly like GCS Drone3DView.vue
        const lift = m => {
          const cloned = m.clone();
          if (cloned.color) {
            const hsl = {};
            cloned.color.getHSL(hsl);
            if (hsl.l < 0.35) cloned.color.setHSL(hsl.h, Math.min(hsl.s, 0.25), 0.45);
          }
          if (cloned.emissive) {
            cloned.emissive.setHex(0x284b7a);
            cloned.emissiveIntensity = 0.32;
          }
          if (typeof cloned.roughness === 'number') cloned.roughness = Math.min(cloned.roughness, 0.55);
          if (typeof cloned.metalness === 'number') cloned.metalness = Math.min(cloned.metalness, 0.35);
          return cloned;
        };
        child.material = Array.isArray(child.material) ? child.material.map(lift) : lift(child.material);
      });
      anchor.add(scene);
    }, undefined, error => console.warn('无人机模型加载失败，保留定位光点', error));
  };
}
