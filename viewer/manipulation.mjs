import {Vector3, MathUtils} from 'three';

export function isHandInput(source) {
  return !!source.hand || !!source.profiles?.some(profile => /(^|-)hands?(-|$)/.test(profile));
}

// All positions use the same WebXR reference space as the table.
export function readInput(source, frame, space, state, selected = false) {
  if (source.hand) {
    const tip = name => {
      const joint = source.hand.get(name);
      return joint && frame.getJointPose?.(joint, space)?.transform.position;
    };
    const thumb = tip('thumb-tip'), index = tip('index-finger-tip');
    if (thumb && index) {
      state.position.addVectors(thumb, index).multiplyScalar(.5);
      const gap = Math.hypot(thumb.x-index.x, thumb.y-index.y, thumb.z-index.z);
      state.pressed = gap < (state.pressed ? .035 : .022);
      return true;
    }
  } else {
    const grip = source.gripSpace || source.targetRaySpace;
    const pose = grip && frame.getPose(grip, space);
    if (pose) {
      state.position.copy(pose.transform.position);
      state.pressed = isHandInput(source) ? selected :
        selected || (source.gamepad?.mapping === 'xr-standard' && !!source.gamepad.buttons[1]?.pressed);
      return true;
    }
  }
  state.pressed = false;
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
      this.table.scale.setScalar(MathUtils.clamp(this.startScale * span / this.startSpan, .4, 3));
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
