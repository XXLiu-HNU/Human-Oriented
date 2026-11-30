import * as T from 'three';
import {TableGesture, isHandInput, readInput} from './manipulation.mjs';
import {PalmRecall, readPalmPose, readFistPose} from './palm.mjs';
import {createLesson} from './lesson.mjs';
import {createXRDock} from './xr-ui.mjs';

export function createXRInput(scene, table, onAction, fingertipCoordinates, insideCloud = () => false, sound = null) {
  const gesture = new TableGesture(table);
  const dock = createXRDock(id => {
    sound?.play('click');
    onAction?.(id);
  });
  scene.add(dock.group);
  const lesson = createLesson();
  dock.group.add(lesson.group);
  const recall = new PalmRecall(table);
  const palmCandidates = [];
  let carriedPalm = null;
  const landingRing = new T.Mesh(new T.RingGeometry(.061, .066, 48),
    new T.MeshBasicMaterial({color: 0xffd67a, side: T.DoubleSide, transparent: true,
      opacity: .85, depthWrite: false}));
  landingRing.rotation.x = -Math.PI / 2;
  landingRing.visible = false;
  scene.add(landingRing);

  // 3D spatial target beacon inside the point cloud during the fingertip probe lesson step
  const probeBeacon = new T.Group();
  const beaconCore = new T.Mesh(
    new T.SphereGeometry(0.014, 18, 14),
    new T.MeshBasicMaterial({color: 0xffd67a, transparent: true, opacity: 0.92, depthTest: false})
  );
  const beaconHalo = new T.Mesh(
    new T.RingGeometry(0.022, 0.029, 32),
    new T.MeshBasicMaterial({color: 0x6ef5d8, transparent: true, opacity: 0.82, side: T.DoubleSide, depthTest: false, depthWrite: false})
  );
  probeBeacon.add(beaconCore, beaconHalo);
  probeBeacon.renderOrder = 23;
  probeBeacon.visible = false;
  scene.add(probeBeacon);

  // High-contrast holographic palm recall progress ring (thick glowing arc + dark backing + burst)
  const palmRingMat = new T.ShaderMaterial({
    transparent: true,
    depthTest: false,
    depthWrite: false,
    side: T.DoubleSide,
    uniforms: {
      uProgress: {value: 0},
      uBurst: {value: 0},
      uTime: {value: 0}
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv * 2.0 - 1.0;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform float uProgress;
      uniform float uBurst;
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        float r = length(vUv);
        if (r > 1.0) discard;
        // Angle clockwise starting from top (+Y)
        float angle = mod(atan(vUv.x, vUv.y), 6.2831853);
        float normA = angle / 6.2831853;

        // Backing dark glass disc ring for strong contrast on bright palms
        float backing = smoothstep(0.96, 0.88, r) * smoothstep(0.42, 0.50, r);
        // Full 360 track ring
        float track = smoothstep(0.86, 0.81, r) * smoothstep(0.56, 0.61, r);
        // Active thick progress arc
        float inArc = step(normA, max(uProgress, 0.001));
        float arc = smoothstep(0.87, 0.82, r) * smoothstep(0.55, 0.60, r) * inArc;
        // Bright outer halo around active arc
        float halo = smoothstep(0.98, 0.72, r) * smoothstep(0.44, 0.72, r) * inArc;
        // Leading luminous spark dot at arc head
        float headAngle = uProgress * 6.2831853;
        vec2 headPos = vec2(sin(headAngle), cos(headAngle)) * 0.71;
        float spark = smoothstep(0.18, 0.0, length(vUv - headPos)) * step(0.02, uProgress);
        // Subtle pulsing center dot
        float pulse = 0.7 + 0.3 * sin(uTime * 10.0);
        float center = smoothstep(0.24, 0.06, r) * (0.35 + 0.45 * uProgress) * pulse;

        vec3 mint = vec3(0.35, 0.96, 0.84);
        vec3 gold = vec3(1.0, 0.84, 0.42);
        vec3 arcCol = mix(mint, gold, smoothstep(0.35, 1.0, uProgress));

        vec3 col = vec3(0.02, 0.11, 0.14) * backing;
        col = mix(col, vec3(0.32, 0.78, 0.74), track * 0.35);
        col = mix(col, arcCol, arc);
        col += arcCol * halo * 0.45;
        col += vec3(1.0, 0.98, 0.88) * (spark * 1.15 + center * 0.55);

        float alpha = backing * 0.78 + track * 0.28 + arc * 0.98 + halo * 0.38 + spark * 0.95 + center * 0.65;
        if (uBurst > 0.0) {
          float wave = smoothstep(0.98, 0.82, r) * smoothstep(0.52, 0.78, r);
          col = mix(gold, vec3(1.0, 0.97, 0.86), 0.5);
          alpha = wave * (1.0 - uBurst) * 0.95;
        }
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
      }`
  });
  const progressRing = new T.Mesh(new T.PlaneGeometry(0.115, 0.115), palmRingMat);
  progressRing.rotation.x = -Math.PI / 2;
  progressRing.renderOrder = 24;
  progressRing.visible = false;
  scene.add(progressRing);

  // Floating holographic energy seed orb shown above a closed fist when stowed & ready to bloom
  const palmSeed = new T.Group();
  const seedCore = new T.Mesh(
    new T.OctahedronGeometry(0.015, 0),
    new T.MeshBasicMaterial({color: 0xb8fff3, transparent: true, opacity: 0.95, depthTest: false})
  );
  const seedShell = new T.Mesh(
    new T.OctahedronGeometry(0.024, 0),
    new T.MeshBasicMaterial({
      color: 0x38f7dc, wireframe: true, transparent: true, opacity: 0.72,
      blending: T.AdditiveBlending, depthTest: false
    })
  );
  const seedOrbitA = new T.Mesh(
    new T.RingGeometry(0.031, 0.035, 40),
    new T.MeshBasicMaterial({
      color: 0x6efce4, side: T.DoubleSide, transparent: true, opacity: 0.85,
      blending: T.AdditiveBlending, depthTest: false, depthWrite: false
    })
  );
  const seedOrbitB = new T.Mesh(
    new T.RingGeometry(0.040, 0.0435, 40),
    new T.MeshBasicMaterial({
      color: 0xffda88, side: T.DoubleSide, transparent: true, opacity: 0.70,
      blending: T.AdditiveBlending, depthTest: false, depthWrite: false
    })
  );
  palmSeed.add(seedCore, seedShell, seedOrbitA, seedOrbitB);
  palmSeed.renderOrder = 25;
  palmSeed.visible = false;
  scene.add(palmSeed);

  let palmBurstAt = -Infinity;
  let palmImplodeAt = -Infinity;
  const palmBurstPos = new T.Vector3();
  let wasChargingPalm = false;
  let wasFistArmed = false;
  let prevGrabCount = 0;
  let wasProbeInside = false;
  let summoned = false, handGrabs = 0, grabHand = null, released = false;

  function setLesson(active) {
    landingRing.visible = false;
    if (active) {
      recall.unstowImmediate();
      recall.reset();
      lesson.start();
    } else lesson.stop();
    dock.setState({lessonActive: lesson.active});
  }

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
      palmPosition: new T.Vector3(),
      fistPosition: new T.Vector3(),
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
    carriedPalm = null;
    landingRing.visible = false;
    probeBeacon.visible = false;
    recall.reset();
    progressRing.visible = false;
    palmSeed.visible = false;
    palmBurstAt = -Infinity;
    palmImplodeAt = -Infinity;
    wasChargingPalm = false;
    wasFistArmed = false;
    prevGrabCount = 0;
    wasProbeInside = false;
    summoned = released = false;
    handGrabs = 0;
    grabHand = null;
    if (lesson.active) lesson.update({
      time: lastTime, summoned: false, grabCount: 0, released: false,
      position: table.position, scale: table.scale.x, probeInside: false
    });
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
      slot.source = slot.handSource = slot.active = null;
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
    setLesson(false);
    clear();
    recall.reset(true);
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
        recall.unstowImmediate();
        clear();
        recenter();
      }
    });
    session.addEventListener('visibilitychange', clear);
    session.addEventListener('end', () => {
      setLesson(false);
      clear();
    }, {once: true});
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
    for (const slot of slots) {
      slot.next = null;
      slot.handSource = null;
    }
    for (const source of frame.session.inputSources) {
      const side = source.handedness;
      if (side !== 'left' && side !== 'right') continue;
      const hand = isHandInput(source);
      const slot = slots[side === 'left' ? 0 : 1];
      if (source.hand) {
        slot.handSource = source;
        hasHand = true;
      }
      if (!hand && (slot.next || slot.handSource)) continue;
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
      if (!readInput(source, frame, space, state, held.has(source), viewerPose ? viewerPos : null)) {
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
    palmCandidates.length = 0;
    released = false;
    for (const slot of slots) {
      // Read palm & fist poses BEFORE checking `state`, because in a back-of-hand or sideways fist
      // the index fingertip is occluded (`emulatedPosition = true`), causing `readInput` to return false!
      let fist = null;
      if (slot.handSource && viewerPose) {
        const following = recall.carrying && recall.source === slot.handSource;
        slot.palmPosition.set(0, -99, 0);
        const position = readPalmPose(slot.handSource, frame, space, viewerPos, slot.palmPosition, following);
        fist = position ? null : readFistPose(slot.handSource, frame, space, viewerPos, slot.fistPosition);
        const hasCenter = !!fist || slot.palmPosition.y > -50;
        const center = fist || (hasCenter ? slot.palmPosition : null);
        const dropped = !position && !fist && hasCenter && (slot.palmPosition.y - viewerPos.y < -0.52);
        palmCandidates.push({source: slot.handSource, center, position, fist, dropped});
      }

      if (slot.source && slot.next !== slot.source) {
        gesture.update(null, null);
        const old = records.get(slot.source);
        if (old) old.pressed = old.tracked = false;
        slot.active = null;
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
      if (probing && slot.source.hand && !recall.stowed) measuredSource = slot.source;
      if (slot.active && slot.source.hand && !state.pressed && state.canPinch) released = true;
      const suppressForPalmStow = recall.stowed || (!!fist && recall.isStowCandidate(slot.source.handedness, time));
      slot.active = state.pressed && !dockProtected && !suppressForPalmStow ? state.filtered : null;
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
    const count = Number(!!slots[0].active) + Number(!!slots[1].active);
    if (count > 0 && prevGrabCount === 0) sound?.play('grab');
    else if (count === 0 && prevGrabCount > 0) sound?.play('release');
    prevGrabCount = count;

    const wasCarrying = recall.carrying;
    const blocked = count > 0 || slots.some(slot => slot.dockLocked || slot.wasPoking || slot.suppressGrabUntil > time);
    summoned = recall.update(time, palmCandidates, blocked, -(surface?.base?.position.y ?? 0), !lesson.active);

    carriedPalm = recall.carrying ? palmCandidates.find(entry => entry.source === recall.source)?.position : null;
    const chargingPalm = !!recall.source && !recall.carrying && recall.progress > 0;
    if (chargingPalm && !wasChargingPalm) sound?.play('palmStart');
    wasChargingPalm = chargingPalm;

    if (recall.justStowed) {
      sound?.play('stow');
      palmBurstPos.copy(recall.stowCenter);
      palmImplodeAt = time;
    } else if (recall.justUnstowed) {
      sound?.play('unstow');
      const candidate = palmCandidates.find(entry => entry.source === recall.source);
      if (candidate?.position) palmBurstPos.copy(candidate.position);
      palmBurstAt = time;
    } else if (summoned) {
      sound?.play('summon');
      const candidate = palmCandidates.find(entry => entry.source === recall.source);
      if (candidate?.position) palmBurstPos.copy(candidate.position);
      palmBurstAt = time;
    }

    const burstElapsed = time - palmBurstAt;
    const implodeElapsed = time - palmImplodeAt;
    if (chargingPalm) {
      const candidate = palmCandidates.find(entry => entry.source === recall.source);
      if (candidate?.position) {
        progressRing.visible = true;
        progressRing.position.copy(candidate.position);
        progressRing.position.y += 0.018;
        progressRing.scale.setScalar(1.0 + 0.06 * recall.progress);
        palmRingMat.uniforms.uProgress.value = recall.progress;
        palmRingMat.uniforms.uBurst.value = 0;
        palmRingMat.uniforms.uTime.value = time * 0.001;
      } else {
        progressRing.visible = false;
      }
    } else if (implodeElapsed >= 0 && implodeElapsed < 300) {
      const u = implodeElapsed / 300;
      progressRing.visible = true;
      progressRing.position.copy(recall.stowCenter);
      progressRing.position.y += 0.022 * (1 - u * 0.4);
      progressRing.scale.setScalar(Math.max(0.18, 1.48 * (1 - u * 0.84)));
      palmRingMat.uniforms.uProgress.value = 1;
      palmRingMat.uniforms.uBurst.value = u * 0.85;
      palmRingMat.uniforms.uTime.value = time * 0.001;
    } else if (burstElapsed >= 0 && burstElapsed < 400) {
      const u = burstElapsed / 400;
      progressRing.visible = true;
      progressRing.position.copy(palmBurstPos);
      progressRing.position.y += 0.018 + 0.028 * u;
      progressRing.scale.setScalar(0.95 + 0.85 * u);
      palmRingMat.uniforms.uProgress.value = 1;
      palmRingMat.uniforms.uBurst.value = u;
      palmRingMat.uniforms.uTime.value = time * 0.001;
    } else {
      progressRing.visible = false;
    }

    // Show floating holographic energy seed orb above closed fist when stowed & armed to bloom
    if (recall.fistArmed) {
      if (!wasFistArmed) sound?.play('palmStart');
      const tSec = time * 0.001;
      palmSeed.visible = true;
      palmSeed.position.copy(recall.armedFistPos);
      palmSeed.position.y += 0.046 + 0.005 * Math.sin(tSec * 4.5);
      seedCore.rotation.set(tSec * 2.1, tSec * 3.2, 0);
      seedShell.rotation.set(-tSec * 1.4, tSec * 2.0, tSec * 0.9);
      seedOrbitA.rotation.set(Math.PI * 0.36 + Math.sin(tSec * 2.2) * 0.25, tSec * 2.6, 0);
      seedOrbitB.rotation.set(-Math.PI * 0.32, -tSec * 1.9, Math.cos(tSec * 1.8) * 0.25);
      const pulse = 1.05 + 0.12 * Math.sin(tSec * 6.0);
      palmSeed.scale.setScalar(pulse);
    } else {
      palmSeed.visible = false;
    }
    wasFistArmed = recall.fistArmed;
    if (recall.carrying || wasCarrying) gesture.update(null, null);
    gesture.update(slots[0].active, slots[1].active);
    handGrabs = 0;
    grabHand = null;
    for (const slot of slots) {
      if (slot.active && slot.source.hand) {
        handGrabs++;
        grabHand = slot.source;
      }
    }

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
    if (recall.stowed) {
      tip = recall.fistArmed
        ? '全息能量核已就绪 · 翻掌张开五指即可展开沙盘'
        : '沙盘已收起 · 胸前手背/虎口朝上握拳，再翻掌张开即可唤出';
    } else if (recall.carrying) {
      tip = '掌心托举中 · 翻掌握拳收起沙盘，放低手掌固定位置';
    } else if (count === 2) tip = '双手调整中 · 拉开缩放，转动旋转';
    else if (count === 1) tip = '正在移动沙盘 · 松开手指固定位置';
    else if (bestHovered >= 0 || anyNearDock) tip = hasHand ? '食指轻点或捏合按钮 · 已防误触拖动' : '按扳机键 · 点击悬浮按钮';
    else if (hasHand) tip = '单手捏合拖动 · 双手缩放旋转 · 掌心托举握拳可收起';
    else if (hasController) tip = '侧握拖动 · 扳机点按钮或复位 · 放下手柄可用手势';

    if (surface) {
      surface.setActive(count > 0 || recall.carrying);
      const scaleText = recall.stowed ? '已收起' : table.scale.x.toFixed(2) + '×';
      if (recall.stowed || (recall.carrying && probeSource === recall.source) || !probeSource) {
        if (!recall.stowed && !recall.carrying && probing && bestHovered < 0) {
          tip = '请放下手柄，举起食指以读取 PCD 坐标';
        }
        dock.setStatus(tip, count > 0 || bestHovered >= 0 || recall.carrying || recall.fistArmed, scaleText);
      }
      dock.tick(time);
    }

    return count;
  }

  return {
    attach,
    update,
    anchorDock,
    get lessonActive() { return lesson.active; },
    get palmCarrying() { return recall.carrying; },
    get stowed() { return recall.stowed; },
    startLesson() { setLesson(true); },
    stopLesson() { setLesson(false); },
    // Called after all table transforms for this frame (including auto-rotation).
    refreshCoordinates(time) {
      if (!dock.group.visible) return;
      if (recall.stowed) {
        landingRing.visible = false;
        probeBeacon.visible = false;
        return;
      }
      const point = probeSource && probing && (!recall.carrying || probeSource !== recall.source)
        ? fingertipCoordinates(records.get(probeSource).indexTip) : null;
      const probeIn = !!point && insideCloud(point);
      if (probeIn && !wasProbeInside && handGrabs === 0) sound?.play('probe');
      wasProbeInside = probeIn;
      if (lesson.active) {
        const prevStep = lesson.step;
        const prevCue = lesson.cue;
        lesson.update({
          time, summoned, palm: carriedPalm, placed: recall.placed, palmProgress: recall.progress,
          grabCount: handGrabs, grabHand, released,
          scale: table.scale.x, position: table.position, probeInside: probeIn
        });
        landingRing.visible = lesson.cue === 'lower' && !!carriedPalm;
        if (landingRing.visible) {
          landingRing.position.set(carriedPalm.x, recall.highestY - .14, carriedPalm.z);
        }
        probeBeacon.visible = lesson.step === 'probe' && lesson.cue !== 'pass';
        if (probeBeacon.visible) {
          probeBeacon.position.copy(table.position);
          beaconHalo.lookAt(viewerPos);
          const pulse = 1 + 0.22 * Math.sin(time * 0.008);
          beaconHalo.scale.setScalar(pulse);
          beaconCore.scale.setScalar(probeIn ? 1.35 : 1);
        }
        if (lesson.step === 'complete' && prevStep !== 'complete') {
          sound?.play('complete');
        } else if (lesson.cue === 'pass' && prevCue !== 'pass') {
          sound?.play('step');
        }
        if (!lesson.active) {
          landingRing.visible = false;
          probeBeacon.visible = false;
          dock.setState({lessonActive: false});
        }
      } else {
        landingRing.visible = false;
        probeBeacon.visible = false;
      }
      if (!point || time - lastReadAt < 80) return;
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
