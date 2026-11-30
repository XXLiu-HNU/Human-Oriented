import {Matrix4, Vector3, MathUtils} from 'three';

export const MIN_SCALE = 0.2;
export const MAX_SCALE = 20;
const PINCH_START_MIN_Y = -0.46; // Relative to viewer eye Y: blocks waist/lap resting hands from starting a pinch.
const PINCH_HOLD_MIN_Y = -0.62;  // Hysteresis so an active chest-level drag can move downward smoothly.

export function isHandInput(source) {
  return !!source.hand || !!source.profiles?.some(profile => /(^|-)hands?(-|$)/.test(profile));
}

// All positions use the same WebXR reference space as the table.
export function readInput(source, frame, space, state, selected = false, viewerPosition = null) {
  if (source.hand) {
    const tip = name => {
      const joint = source.hand.get(name);
      const pose = joint && frame.getJointPose?.(joint, space);
      return pose && !pose.emulatedPosition ? pose.transform.position : null;
    };
    const thumb = tip('thumb-tip'), index = tip('index-finger-tip');
    state.canPinch = !!(index && thumb);
    if (index && !thumb) {
      state.position.copy(index);
      state.indexTip?.copy(index);
      state.pressed = false;
      state.pinchProgress = 0;
      return true;
    }
    if (thumb && index) {
      state.position.addVectors(thumb, index).multiplyScalar(.5);
      if (state.indexTip) state.indexTip.copy(index);
      if (viewerPosition) {
        const relY = state.position.y - viewerPosition.y;
        const minY = state.pressed ? PINCH_HOLD_MIN_Y : PINCH_START_MIN_Y;
        if (relY < minY) {
          state.pressed = false;
          state.pinchProgress = 0;
          return true;
        }
      }
      const gap = Math.hypot(thumb.x - index.x, thumb.y - index.y, thumb.z - index.z);
      state.pressed = gap < (state.pressed ? .035 : .022);
      state.pinchProgress = state.pressed ? 1 : MathUtils.clamp(1 - (gap - .022) / .058, 0, 1);
      return true;
    }
  } else {
    const grip = source.gripSpace || source.targetRaySpace;
    const pose = grip && frame.getPose(grip, space);
    if (pose) {
      state.position.copy(pose.transform.position);
      state.pressed = isHandInput(source) ? selected :
        selected || (source.gamepad?.mapping === 'xr-standard' && !!source.gamepad.buttons[1]?.pressed);
      state.pinchProgress = state.pressed ? 1 : 0;
      return true;
    }
  }
  state.pressed = false;
  state.pinchProgress = 0;
  return false;
}

export class TableGesture {
  constructor(table) {
    this.table = table;
    this.mode = 0;
    this.center = new Vector3();
    this.startCenter = new Vector3();
    this.startPosition = new Vector3();
    this.axis = new Vector3();
  }

  update(left, right) {
    const mode = (left ? 1 : 0) | (right ? 2 : 0);
    if (!mode) {
      this.mode = 0;
      return;
    }
    const both = mode === 3;
    if (both) {
      this.center.addVectors(left, right).multiplyScalar(.5);
      this.axis.subVectors(right, left);
    } else this.center.copy(left || right);

    const span = both ? this.axis.length() : 0;
    const horizontal = Math.hypot(this.axis.x, this.axis.z);
    const angle = Math.atan2(-this.axis.z, this.axis.x);
    if (mode !== this.mode) {
      this.mode = mode;
      this.startCenter.copy(this.center);
      this.startPosition.copy(this.table.position);
      this.startScale = this.table.scale.x;
      this.startSpan = span;
      this.hasAngle = false;
    }
    this.table.position.copy(this.startPosition).add(this.center).sub(this.startCenter);
    if (!both) return;
    if (this.startSpan < .045) this.startSpan = span;
    if (this.startSpan >= .045) {
      this.table.scale.setScalar(MathUtils.clamp(this.startScale * span / this.startSpan, MIN_SCALE, MAX_SCALE));
    }
    // A vertical or coincident pair has no reliable heading.
    if (horizontal < .045) {
      this.hasAngle = false;
    } else if (!this.hasAngle) {
      this.startAngle = angle;
      this.startYaw = this.table.rotation.y;
      this.hasAngle = true;
    } else this.table.rotation.y = this.startYaw + angle - this.startAngle;
  }
}

// Geometry is centered and normalized; the index still identifies the source PCD sample.
// The sandtable uses uniform scaling. Work in its local coordinates once per click.
export function pickCloudPoint(points, worldRay, tolerance) {
  points.updateWorldMatrix(true, false);
  const ray = worldRay.clone().applyMatrix4(new Matrix4().copy(points.matrixWorld).invert());
  const radius = tolerance / points.getWorldScale(new Vector3()).x;
  const positions = points.geometry.attributes.position;
  const offset = new Vector3();
  let index = -1, nearestDepth = Infinity;
  const {start, count} = points.geometry.drawRange;
  const end = Math.min(positions.count, start + count);
  for (let i = start; i < end; i++) {
    offset.fromBufferAttribute(positions, i).sub(ray.origin);
    const depth = offset.dot(ray.direction);
    if (depth <= 0 || depth >= nearestDepth) continue;
    if (offset.lengthSq() - depth * depth <= radius * radius) {
      index = i;
      nearestDepth = depth;
    }
  }
  return index;
}

// Invert the centering, Z-up to Y-up change and normalization used for rendering.
export function worldToPCD(points, worldPosition, center, displayScale, result) {
  points.worldToLocal(result.copy(worldPosition)).divideScalar(displayScale);
  return result.set(center[0] + result.x, center[1] - result.z, center[2] + result.y);
}
