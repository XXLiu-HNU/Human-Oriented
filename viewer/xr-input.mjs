import * as T from 'three';
import {TableGesture, isHandInput, readInput} from './manipulation.mjs';
import {createXRDock} from './xr-ui.mjs';

export function createXRInput(scene, table, onAction, fingertipCoordinates) {
  const gesture = new TableGesture(table);
  const dock = createXRDock(onAction);
  scene.add(dock.group);

  // Fingertip core + outer holographic pinch halo ring
  const tipGeometry = new T.SphereGeometry(0.0048, 16, 12);
  const ringGeometry = new T.RingGeometry(0.0095, 0.013, 32);
  let probing = true, probeSource = null, lastReadAt = -Infinity;
  const slots = ['left', 'right'].map(() => {
    const group = new T.Group();
    const coreMat = new T.MeshBasicMaterial({color: 0xa7fff3});
    const core = new T.Mesh(tipGeometry, coreMat);
    const ringMat = new T.MeshBasicMaterial({
      color: 0x6ef4d8,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      side: T.DoubleSide
    });
    const ring = new T.Mesh(ringGeometry, ringMat);
    group.add(core, ring);
    group.visible = false;
    scene.add(group);
    return {
      group,
      core,
      coreMat,
      ring,
      ringMat,
      source: null,
      active: null,
      hoveredButton: -1,
      wasPressed: false,
      wasPoking: false,
      dockLocked: false,
      suppressGrabUntil: 0
    };
  });

  // Two-hand scaling & rotation tether line + center anchor ring
  const tetherPositions = new Float32Array(6);
  const tetherGeom = new T.BufferGeometry();
  tetherGeom.setAttribute('position', new T.BufferAttribute(tetherPositions, 3));
  const tetherLine = new T.Line(
    tetherGeom,
    new T.LineBasicMaterial({color: 0xffd68a, transparent: true, opacity: 0.8, depthWrite: false})
  );
  tetherLine.visible = false;
  scene.add(tetherLine);

  const midRing = new T.Mesh(
    new T.RingGeometry(0.012, 0.016, 32),
    new T.MeshBasicMaterial({color: 0xffe4a8, transparent: true, opacity: 0.78, depthWrite: false, side: T.DoubleSide})
  );
  midRing.visible = false;
  scene.add(midRing);

  // Subtle controller laser ray + reticle when aiming at the 3D dock
  const rayPositions = new Float32Array(6);
  const rayGeom = new T.BufferGeometry();
  rayGeom.setAttribute('position', new T.BufferAttribute(rayPositions, 3));
  const rayLine = new T.Line(
    rayGeom,
    new T.LineBasicMaterial({color: 0x8efce6, transparent: true, opacity: 0.75, depthWrite: false})
  );
  rayLine.visible = false;
  scene.add(rayLine);

  const reticle = new T.Mesh(
    new T.SphereGeometry(0.004, 12, 8),
    new T.MeshBasicMaterial({color: 0xffffff})
  );
  reticle.visible = false;
  scene.add(reticle);

  let records = new WeakMap();
  let held = new WeakSet();
  let lastTime = 0;
  let rayHoveredButton = -1;
  let raySource = null;

  const viewerPos = new T.Vector3();
  const viewerQuat = new T.Quaternion();
  const viewerFwd = new T.Vector3();
  const rayOrigin = new T.Vector3();
  const rayDir = new T.Vector3();
  const rayQuat = new T.Quaternion();
  let dockAnchored = false;

  function clear() {
    records = new WeakMap();
    held = new WeakSet();
    probeSource = null;
    lastReadAt = -Infinity;
    gesture.update(null, null);
    dock.hide();
    dockAnchored = false;
    tetherLine.visible = false;
    midRing.visible = false;
    rayLine.visible = false;
    reticle.visible = false;
    rayHoveredButton = -1;
    raySource = null;
    for (const slot of slots) {
      slot.group.visible = false;
      slot.source = slot.active = null;
      slot.hoveredButton = -1;
      slot.wasPressed = false;
      slot.wasPoking = false;
      slot.dockLocked = false;
      slot.suppressGrabUntil = 0;
    }
  }

  function anchorDock(pose) {
    if (!pose) return;
    const {position, orientation} = pose.transform;
    viewerPos.set(position.x, position.y, position.z);
    viewerQuat.set(orientation.x, orientation.y, orientation.z, orientation.w);
    viewerFwd.set(0, 0, -1).applyQuaternion(viewerQuat);
    dock.anchorToViewer(viewerPos, viewerFwd);
    dockAnchored = true;
  }

  function attach(session, recenter) {
    clear();
    lastTime = 0;
    for (const [name, pressed, forHand] of [
      ['selectstart', true, true], ['selectend', false, true],
      ['squeezestart', true, false], ['squeezeend', false, false]
    ]) {
      session.addEventListener(name, ({inputSource}) => {
        if (isHandInput(inputSource) === forHand) {
          if (pressed) held.add(inputSource);
          else held.delete(inputSource);
        }
      });
    }
    session.addEventListener('select', ({inputSource}) => {
      if (!isHandInput(inputSource) && inputSource.targetRayMode === 'tracked-pointer') {
        if (raySource === inputSource && rayHoveredButton >= 0) {
          dock.trigger(rayHoveredButton, performance.now());
          return;
        }
        clear();
        recenter();
      }
    });
    session.addEventListener('visibilitychange', clear);
    session.addEventListener('end', clear, {once: true});
  }

  function update(frame, space, time, surface) {
    if (time - lastTime > 250) clear();
    const alpha = 1 - Math.exp(-Math.max(0, time - lastTime) / 24);
    lastTime = time;
    if (frame.session.visibilityState !== 'visible') return 0;

    const viewerPose = frame.getViewerPose(space);
    if (viewerPose) {
      const p = viewerPose.transform.position;
      viewerPos.set(p.x, p.y, p.z);
      if (!dockAnchored) anchorDock(viewerPose);
    }

    let hasHand = false, hasController = false;
    for (const slot of slots) slot.next = null;
    for (const source of frame.session.inputSources) {
      const side = source.handedness;
      if (side !== 'left' && side !== 'right') continue;
      const hand = isHandInput(source);
      const slot = slots[side === 'left' ? 0 : 1];
      if (!hand && slot.next) continue;
      let state = records.get(source);
      if (!state) {
        state = {
          position: new T.Vector3(),
          filtered: new T.Vector3(),
          indexTip: new T.Vector3(),
          pressed: false,
          pinchProgress: 0,
          tracked: false
        };
        records.set(source, state);
      }
      if (!readInput(source, frame, space, state, held.has(source))) {
        state.tracked = false;
        continue;
      }
      if (state.tracked && slot.source === source) state.filtered.lerp(state.position, alpha);
      else state.filtered.copy(state.position);
      state.tracked = true;
      slot.next = source;
      if (hand) hasHand = true;
      else hasController = true;
    }

    const isDraggingTable = gesture.mode !== 0;
    let bestHovered = -1;
    let anyNearDock = false;
    rayHoveredButton = -1;
    raySource = null;
    rayLine.visible = false;
    reticle.visible = false;

    let measuredSource = null;
    for (const slot of slots) {
      if (slot.source && slot.next !== slot.source) {
        gesture.update(null, null);
        const old = records.get(slot.source);
        if (old) old.pressed = old.tracked = false;
        slot.wasPressed = false;
        slot.wasPoking = false;
        slot.dockLocked = false;
      }
      slot.source = slot.next;
      const state = records.get(slot.source);
      slot.hoveredButton = -1;

      if (!state) {
        slot.active = null;
        slot.group.visible = false;
        slot.wasPressed = false;
        slot.wasPoking = false;
        slot.dockLocked = false;
        continue;
      }

      const hand = isHandInput(slot.source);
      let inGuard = false;
      let isPoking = false;

      // Release dock lock only after pinch is fully released
      if (!state.pressed) slot.dockLocked = false;

      // Check dock interaction when not actively dragging the sandtable
      if (!isDraggingTable && dock.group.visible) {
        if (hand) {
          const probePoint = slot.source.hand ? state.indexTip : state.filtered;
          const probe = dock.probeWorldPoint(probePoint);
          const pinchProbe = dock.probeWorldPoint(state.filtered);
          inGuard = probe.inGuard || pinchProbe.inGuard;
          const hitIdx = probe.index >= 0 ? probe.index : pinchProbe.index;
          isPoking = probe.poking;

          if (inGuard) anyNearDock = true;
          if (hitIdx >= 0) {
            slot.hoveredButton = hitIdx;
            bestHovered = hitIdx;
          }

          // Lock this hand to dock interaction if a pinch begins anywhere in the guard zone
          if (inGuard && state.pressed && !slot.wasPressed) {
            slot.dockLocked = true;
          }

          // Trigger on direct index-finger poke OR pinch while hovering a button
          const triggeredByPoke = isPoking && !slot.wasPoking && !state.pressed;
          const triggeredByPinch = hitIdx >= 0 && state.pressed && !slot.wasPressed;
          if ((triggeredByPoke || triggeredByPinch) && dock.trigger(hitIdx, time)) {
            slot.suppressGrabUntil = time + 280;
            if (state.pressed) slot.dockLocked = true;
          }
        } else if (slot.source.targetRaySpace) {
          const rayPose = frame.getPose(slot.source.targetRaySpace, space);
          if (rayPose) {
            const {position, orientation} = rayPose.transform;
            rayOrigin.set(position.x, position.y, position.z);
            rayQuat.set(orientation.x, orientation.y, orientation.z, orientation.w);
            rayDir.set(0, 0, -1).applyQuaternion(rayQuat);
            const hit = dock.hitTestWorldRay(rayOrigin, rayDir);
            if (hit.index >= 0) {
              slot.hoveredButton = hit.index;
              bestHovered = hit.index;
              anyNearDock = true;
              rayHoveredButton = hit.index;
              raySource = slot.source;
              rayPositions[0] = rayOrigin.x;
              rayPositions[1] = rayOrigin.y;
              rayPositions[2] = rayOrigin.z;
              rayPositions[3] = hit.point.x;
              rayPositions[4] = hit.point.y;
              rayPositions[5] = hit.point.z;
              rayGeom.attributes.position.needsUpdate = true;
              rayLine.visible = true;
              reticle.position.copy(hit.point);
              reticle.visible = true;
            }
          }
        }
      }

      // Completely block sandtable drag while hand is interacting with or locked to the dock
      const dockProtected = !isDraggingTable && (
        inGuard || slot.dockLocked || slot.hoveredButton >= 0 || time < slot.suppressGrabUntil
      );
      // Slots are visited left then right, so a tracked right fingertip takes priority.
      if (probing && slot.source.hand) measuredSource = slot.source;
      slot.active = state.pressed && !dockProtected ? state.filtered : null;
      slot.wasPressed = state.pressed;
      slot.wasPoking = isPoking;

      // Update fingertip holographic marker & pinch halo ring
      slot.group.visible = true;
      slot.group.position.copy(slot.source.hand && (probing || inGuard) ? state.indexTip : state.filtered);
      if (viewerPose) slot.ring.lookAt(viewerPos);

      const p = state.pinchProgress || 0;
      if (dockProtected) {
        slot.coreMat.color.setHex(0xffffff);
        slot.ringMat.color.setHex(isPoking ? 0xffd280 : 0xa8ffec);
        slot.ringMat.opacity = 0.9;
        slot.core.scale.setScalar(isPoking ? 1.45 : 1.25);
        slot.ring.scale.setScalar(isPoking ? 0.9 : 1.25);
      } else if (state.pressed) {
        slot.coreMat.color.setHex(0xffd280);
        slot.ringMat.color.setHex(0xffc966);
        slot.ringMat.opacity = 0.92;
        slot.core.scale.setScalar(1.55);
        slot.ring.scale.setScalar(0.85 + 0.08 * Math.sin(time * 0.012));
      } else {
        slot.coreMat.color.setHex(0xa7fff3);
        slot.ringMat.color.setHex(0x63f0d4);
        slot.ringMat.opacity = 0.35 + 0.45 * p;
        slot.core.scale.setScalar(0.95 + 0.35 * p);
        slot.ring.scale.setScalar(1.55 - 0.65 * p);
      }
    }

    if (measuredSource !== probeSource) lastReadAt = -Infinity;
    probeSource = measuredSource;
    if (probeSource) {
      const slot = slots[probeSource.handedness === 'right' ? 1 : 0];
      slot.coreMat.color.setHex(0xffbc66);
    }
    dock.setHovered(bestHovered);
    gesture.update(slots[0].active, slots[1].active);

    const count = Number(!!slots[0].active) + Number(!!slots[1].active);

    // Two-hand glowing tether & pivot ring
    if (count === 2) {
      const a = slots[0].active, b = slots[1].active;
      tetherPositions[0] = a.x; tetherPositions[1] = a.y; tetherPositions[2] = a.z;
      tetherPositions[3] = b.x; tetherPositions[4] = b.y; tetherPositions[5] = b.z;
      tetherGeom.attributes.position.needsUpdate = true;
      tetherLine.visible = true;
      midRing.position.addVectors(a, b).multiplyScalar(0.5);
      if (viewerPose) midRing.lookAt(viewerPos);
      midRing.scale.setScalar(1 + 0.12 * Math.sin(time * 0.01));
      midRing.visible = true;
    } else {
      tetherLine.visible = false;
      midRing.visible = false;
    }

    let tip = '举起双手 · 请在系统设置开启手部追踪';
    if (count === 2) tip = '双手调整中 · 拉开缩放，转动旋转';
    else if (count === 1) tip = '正在移动沙盘 · 松开手指固定位置';
    else if (bestHovered >= 0 || anyNearDock) tip = hasHand ? '食指轻点或捏合按钮 · 已防误触拖动' : '按扳机键 · 点击悬浮按钮';
    else if (hasHand) tip = '单手捏合拖动 · 双手缩放旋转 · 食指轻点下方按钮';
    else if (hasController) tip = '侧握拖动 · 扳机点按钮或复位 · 放下手柄可用手势';

    if (surface) {
      surface.setActive(count > 0);
      const scaleText = table.scale.x.toFixed(2) + '×';
      if (!probeSource) {
        if (probing && bestHovered < 0) tip = '请放下手柄，举起食指以读取 PCD 坐标';
        dock.setStatus(tip, count > 0 || bestHovered >= 0, scaleText);
      }
      dock.tick(time);
    }

    return count;
  }

  return {
    attach,
    update,
    anchorDock,
    // Called after all table transforms for this frame (including auto-rotation).
    refreshCoordinates(time) {
      if (!probeSource || !probing || !dock.group.visible || time - lastReadAt < 80) return;
      const point = fingertipCoordinates(records.get(probeSource).indexTip);
      const side = probeSource.handedness === 'right' ? '右' : '左';
      const text = side + '食指 PCD   X ' + point.x.toFixed(3) +
        '   Y ' + point.y.toFixed(3) + '   Z ' + point.z.toFixed(3);
      dock.setStatus(text, true, table.scale.x.toFixed(2) + '×');
      lastReadAt = time;
    },
    setUIState(next) {
      if ('probing' in next) probing = next.probing;
      dock.setState(next);
    }
  };
}
