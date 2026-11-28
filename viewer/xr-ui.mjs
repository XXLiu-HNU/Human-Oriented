import * as T from 'three';

export const DOCK_BUTTONS = [
  {id: 'probe', label: '指尖坐标', icon: 'pick'},
  {id: 'lesson', label: '练习', icon: 'lesson'},
  {id: 'sizeDown', label: '点小', icon: 'minus'},
  {id: 'sizeUp', label: '点大', icon: 'plus'},
  {id: 'palette', label: '配色', icon: 'palette'},
  {id: 'spin', label: '自转', icon: 'spin'},
  {id: 'base', label: '底座', icon: 'base'}
];

export const DOCK_LAYOUT = {
  width: 0.44,
  height: 0.068,
  padX: 0.014,
  gap: 0.008,
  hitDepth: 0.085,
  pokeDepth: 0.024,
  hitPadY: 0.016,
  guardPadX: 0.055,
  guardPadY: 0.065,
  guardDepth: 0.11
};

/**
 * Pure hit-test in dock-local coordinates (origin at dock center, +X right, +Y up, +Z toward viewer).
 * Returns button index (0..count-1) or -1 if outside.
 */
export function hitTestDockLocal(localPoint, count = DOCK_BUTTONS.length, layout = DOCK_LAYOUT) {
  if (!localPoint || count < 1) return -1;
  if (Math.abs(localPoint.z) > layout.hitDepth) return -1;
  if (Math.abs(localPoint.y) > layout.height * 0.5 + layout.hitPadY) return -1;
  const usable = layout.width - layout.padX * 2;
  const step = (usable + layout.gap) / count;
  const btnWidth = step - layout.gap;
  const relX = localPoint.x + usable * 0.5;
  if (relX < -0.008 || relX > usable + 0.008) return -1;
  const index = Math.floor(relX / step);
  if (index < 0 || index >= count) return -1;
  const within = relX - index * step;
  if (within > btnWidth + layout.gap * 0.7) return -1;
  return index;
}

/**
 * Generous 3D protection volume around the dock (including status bar and margins).
 * Pinches starting inside this volume are locked to dock interaction and never drag the sandtable.
 */
export function isInDockGuardZone(localPoint, layout = DOCK_LAYOUT) {
  if (!localPoint) return false;
  return (
    Math.abs(localPoint.x) <= layout.width * 0.5 + layout.guardPadX &&
    localPoint.y >= -(layout.height * 0.5 + layout.guardPadY) &&
    localPoint.y <= layout.height * 0.5 + layout.guardPadY + 0.04 &&
    Math.abs(localPoint.z) <= layout.guardDepth
  );
}

/**
 * Computes a fixed ergonomic world placement for the dock directly in front of the viewer,
 * independent of the sandtable's current scale or drag offset.
 */
export function computeFixedDockTransform(viewerPos, forwardDir) {
  const fx = forwardDir?.x ?? 0;
  const fz = forwardDir?.z ?? -1;
  const len = Math.hypot(fx, fz);
  const nx = len > 0.001 ? fx / len : 0;
  const nz = len > 0.001 ? fz / len : -1;
  const dist = 0.48;
  const x = viewerPos.x + nx * dist;
  const z = viewerPos.z + nz * dist;
  const y = viewerPos.y - 0.40;
  const yaw = Math.atan2(-nx, -nz);
  return {position: {x, y, z}, yaw};
}

function drawIcon(ctx, icon, cx, cy, r, color) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = 3.2;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (icon === 'pick') {
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.65, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.15, 0, Math.PI * 2);
    ctx.fill();
  } else if (icon === 'lesson') {
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.font = 'bold 32px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('?', cx, cy + 2);
  } else if (icon === 'minus') {
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.78, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.38, cy);
    ctx.lineTo(cx + r * 0.38, cy);
    ctx.stroke();
  } else if (icon === 'plus') {
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.78, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.38, cy);
    ctx.lineTo(cx + r * 0.38, cy);
    ctx.moveTo(cx, cy - r * 0.38);
    ctx.lineTo(cx, cy + r * 0.38);
    ctx.stroke();
  } else if (icon === 'palette') {
    const dots = [[-0.4, -0.18, '#38e8d4'], [0, -0.45, '#a8ffcf'], [0.42, -0.12, '#ffcf7a'], [0.05, 0.35, '#ff8e72']];
    for (const [ox, oy, fill] of dots) {
      ctx.fillStyle = fill;
      ctx.beginPath();
      ctx.arc(cx + ox * r, cy + oy * r, r * 0.25, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.82, 0, Math.PI * 2);
    ctx.stroke();
  } else if (icon === 'spin') {
    ctx.beginPath();
    ctx.ellipse(cx, cy, r * 0.85, r * 0.42, 0, 0.25, Math.PI * 1.8);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx + r * 0.68, cy - r * 0.56);
    ctx.lineTo(cx + r * 0.88, cy - r * 0.14);
    ctx.lineTo(cx + r * 0.42, cy - r * 0.14);
    ctx.stroke();
  } else if (icon === 'base') {
    ctx.beginPath();
    ctx.moveTo(cx, cy - r * 0.55);
    ctx.lineTo(cx + r * 0.85, cy - r * 0.05);
    ctx.lineTo(cx, cy + r * 0.48);
    ctx.lineTo(cx - r * 0.85, cy - r * 0.05);
    ctx.closePath();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - r * 0.65, cy + r * 0.38);
    ctx.lineTo(cx, cy + r * 0.78);
    ctx.lineTo(cx + r * 0.65, cy + r * 0.38);
    ctx.stroke();
  }
  ctx.restore();
}

export function createXRDock(onAction) {
  const group = new T.Group();
  group.visible = false;

  const W = 1320, H = 204;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;

  const panelMat = new T.MeshBasicMaterial({
    map: texture,
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide
  });
  const panel = new T.Mesh(new T.PlaneGeometry(DOCK_LAYOUT.width, DOCK_LAYOUT.height), panelMat);
  panel.renderOrder = 20;
  group.add(panel);

  // Subtle status strip floating just above the dock
  const SW = 1280, SH = 104;
  const sCanvas = document.createElement('canvas');
  sCanvas.width = SW;
  sCanvas.height = SH;
  const sCtx = sCanvas.getContext('2d');
  const sTex = new T.CanvasTexture(sCanvas);
  sTex.colorSpace = T.SRGBColorSpace;
  sTex.anisotropy = 4;
  const statusMesh = new T.Mesh(
    new T.PlaneGeometry(0.42, 0.034),
    new T.MeshBasicMaterial({map: sTex, transparent: true, depthWrite: false, side: T.DoubleSide})
  );
  statusMesh.position.set(0, DOCK_LAYOUT.height * 0.5 + 0.024, 0.002);
  statusMesh.renderOrder = 20;
  group.add(statusMesh);

  let hovered = -1;
  let flashIndex = -1;
  let flashUntil = 0;
  let lastTriggerAt = 0;
  let uiState = {paletteName: '森林青', spin: false, baseLabel: '底座', pointPct: 100};
  let dirty = true;
  let prevStatusKey = '';

  const localPt = new T.Vector3();
  const invMatrix = new T.Matrix4();
  const ray = new T.Ray();
  const plane = new T.Plane(new T.Vector3(0, 0, 1), 0);
  const hitPt = new T.Vector3();

  let confirmExitAt = null;

  function drawDock(now) {
    ctx.clearRect(0, 0, W, H);
    // Frosted dark-teal holographic glass bar
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, 'rgba(7, 30, 36, 0.90)');
    grad.addColorStop(1, 'rgba(4, 18, 24, 0.94)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(6, 6, W - 12, H - 12, 30);
    ctx.fill();

    // Outer cyan-mint rim
    ctx.strokeStyle = 'rgba(110, 244, 214, 0.72)';
    ctx.lineWidth = 3;
    ctx.stroke();

    // Inner subtle top highlight
    ctx.strokeStyle = 'rgba(195, 255, 240, 0.22)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(36, 12);
    ctx.lineTo(W - 36, 12);
    ctx.stroke();

    const count = DOCK_BUTTONS.length;
    const padX = (DOCK_LAYOUT.padX / DOCK_LAYOUT.width) * W;
    const gap = (DOCK_LAYOUT.gap / DOCK_LAYOUT.width) * W;
    const usable = W - padX * 2;
    const btnW = (usable - gap * (count - 1)) / count;
    const btnH = H - 34;
    const btnY = 17;

    DOCK_BUTTONS.forEach((btn, i) => {
      const x = padX + i * (btnW + gap);
      const isHover = i === hovered;
      const isFlash = i === flashIndex && now < flashUntil;
      const isToggleOn = (btn.id === 'spin' && uiState.spin) || (btn.id === 'probe' && uiState.probing);

      ctx.save();
      ctx.beginPath();
      ctx.roundRect(x, btnY, btnW, btnH, 20);
      if (isFlash) {
        ctx.fillStyle = 'rgba(255, 208, 122, 0.34)';
      } else if (isHover) {
        ctx.fillStyle = 'rgba(96, 240, 212, 0.24)';
      } else if (isToggleOn) {
        ctx.fillStyle = 'rgba(72, 224, 194, 0.22)';
      } else {
        ctx.fillStyle = 'rgba(18, 52, 58, 0.58)';
      }
      ctx.fill();

      ctx.strokeStyle = isFlash
        ? '#ffd98e'
        : isHover
          ? '#a6ffec'
          : isToggleOn
            ? '#6bf0d4'
            : 'rgba(104, 198, 188, 0.38)';
      ctx.lineWidth = isHover || isFlash ? 3.5 : 2;
      ctx.stroke();

      const fg = isFlash ? '#fff5dc' : isHover ? '#ffffff' : isToggleOn ? '#b5ffee' : '#d6f8f0';
      const cx = x + btnW * 0.5;
      drawIcon(ctx, btn.icon, cx, btnY + 58, 26, fg);

      let label = btn.label;
      if (btn.id === 'lesson' && uiState.lessonActive) label = confirmExitAt === null ? '退出练习' : '确认退出';
      else if (btn.id === 'palette') label = uiState.paletteName;
      else if (btn.id === 'base') label = uiState.baseLabel;
      else if (btn.id === 'spin' && uiState.spin) label = '自转中';

      ctx.fillStyle = fg;
      ctx.font = '600 32px "Noto Sans CJK SC", system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, cx, btnY + 126, btnW - 16);
      ctx.restore();
    });

    texture.needsUpdate = true;
    dirty = false;
  }

  function setStatus(text, active, scaleText) {
    const key = `${text}|${active ? 1 : 0}|${scaleText}`;
    if (key === prevStatusKey) return;
    prevStatusKey = key;

    sCtx.clearRect(0, 0, SW, SH);
    sCtx.fillStyle = 'rgba(6, 26, 32, 0.88)';
    sCtx.beginPath();
    sCtx.roundRect(6, 8, SW - 12, SH - 16, 24);
    sCtx.fill();
    sCtx.strokeStyle = active ? 'rgba(255, 214, 132, 0.88)' : 'rgba(98, 214, 198, 0.64)';
    sCtx.lineWidth = 3;
    sCtx.stroke();

    // Status dot
    sCtx.fillStyle = active ? '#ffd480' : '#65f5d8';
    sCtx.beginPath();
    sCtx.arc(46, SH * 0.5, 9, 0, Math.PI * 2);
    sCtx.fill();

    // Main hint text
    sCtx.fillStyle = active ? '#fff2cf' : '#dcfff6';
    sCtx.font = '500 38px "Noto Sans CJK SC", system-ui, sans-serif';
    sCtx.textAlign = 'left';
    sCtx.textBaseline = 'middle';
    sCtx.fillText(text, 74, SH * 0.52, SW - 280);

    // Live scale & point size telemetry pill on right
    const badge = scaleText;
    sCtx.fillStyle = 'rgba(20, 62, 68, 0.9)';
    sCtx.beginPath();
    sCtx.roundRect(SW - 200, 22, 178, SH - 44, 14);
    sCtx.fill();
    sCtx.strokeStyle = 'rgba(116, 232, 212, 0.45)';
    sCtx.lineWidth = 2;
    sCtx.stroke();
    sCtx.fillStyle = '#a4ffea';
    sCtx.font = '600 30px "IBM Plex Mono", monospace';
    sCtx.textAlign = 'center';
    sCtx.fillText(badge, SW - 111, SH * 0.52, 162);

    sTex.needsUpdate = true;
  }

  function setState(next) {
    if ('lessonActive' in next) confirmExitAt = null;
    Object.assign(uiState, next);
    dirty = true;
  }

  function probeWorldPoint(worldPoint) {
    if (!group.visible) return {index: -1, inGuard: false, poking: false};
    group.updateWorldMatrix(true, false);
    invMatrix.copy(group.matrixWorld).invert();
    localPt.copy(worldPoint).applyMatrix4(invMatrix);
    const inGuard = isInDockGuardZone(localPt);
    const index = inGuard ? hitTestDockLocal(localPt) : -1;
    const poking = index >= 0 && Math.abs(localPt.z) <= DOCK_LAYOUT.pokeDepth;
    return {index, inGuard, poking};
  }

  function hitTestWorldPoint(worldPoint) {
    return probeWorldPoint(worldPoint).index;
  }

  function hitTestWorldRay(origin, direction) {
    if (!group.visible) return {index: -1, point: null};
    group.updateWorldMatrix(true, false);
    invMatrix.copy(group.matrixWorld).invert();
    ray.origin.copy(origin).applyMatrix4(invMatrix);
    ray.direction.copy(direction).transformDirection(invMatrix).normalize();
    if (!ray.intersectPlane(plane, hitPt)) return {index: -1, point: null};
    const dist = ray.origin.distanceTo(hitPt);
    if (dist < 0.02 || dist > 3.5) return {index: -1, point: null};
    const idx = hitTestDockLocal(hitPt);
    if (idx < 0) return {index: -1, point: null};
    const worldHit = hitPt.clone().applyMatrix4(group.matrixWorld);
    return {index: idx, point: worldHit};
  }

  function trigger(index, now) {
    if (index < 0 || index >= DOCK_BUTTONS.length) return false;
    if (now - lastTriggerAt < 320) return false;
    lastTriggerAt = now;
    flashIndex = index;
    flashUntil = now + 260;
    dirty = true;
    const action = DOCK_BUTTONS[index].id;
    if (action === 'lesson' && uiState.lessonActive) {
      if (confirmExitAt === null || now - confirmExitAt > 3500) {
        confirmExitAt = now;
        return true;
      }
      if (now - confirmExitAt < 800) return true;
      confirmExitAt = null;
    }
    onAction?.(action);
    return true;
  }

  function setHovered(index) {
    if (index !== hovered) {
      hovered = index;
      dirty = true;
    }
  }

  function anchorToViewer(viewerPos, forwardDir) {
    if (!viewerPos) return;
    const t = computeFixedDockTransform(viewerPos, forwardDir);
    group.position.set(t.position.x, t.position.y, t.position.z);
    group.rotation.set(-0.34, t.yaw, 0, 'YXZ');
    group.visible = true;
  }

  function tick(now) {
    if (confirmExitAt !== null && now - confirmExitAt > 3500) {
      confirmExitAt = null;
      dirty = true;
    }
    if (flashIndex >= 0 && now >= flashUntil) {
      flashIndex = -1;
      dirty = true;
    }
    if (dirty) drawDock(now);
  }

  function hide() {
    group.visible = false;
    hovered = -1;
    flashIndex = -1;
  }

  return {
    group,
    setState,
    setStatus,
    setHovered,
    hitTestWorldPoint,
    probeWorldPoint,
    hitTestWorldRay,
    trigger,
    anchorToViewer,
    tick,
    hide
  };
}
