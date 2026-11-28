import {Vector3} from 'three';

const fingerTips = ['index-finger-tip', 'middle-finger-tip', 'ring-finger-tip', 'pinky-finger-tip'];
const knuckles = new Vector3(), across = new Vector3(), forward = new Vector3();
const normal = new Vector3(), fromKnuckles = new Vector3();

// A position is an eligible open palm; false is a definite lowering/turn.
// Missing tracking and closed fingers return null and cannot re-arm a recall.
export function measurePalmPose(side, joint, viewerPosition, result, carrying = false) {
  if (!viewerPosition || (side !== 'left' && side !== 'right')) return null;
  const wrist = joint('wrist');
  const index = joint('index-finger-phalanx-proximal'), pinky = joint('pinky-finger-phalanx-proximal');
  if (!wrist || !index || !pinky) return null;

  knuckles.addVectors(index, pinky).multiplyScalar(.5);
  forward.subVectors(knuckles, wrist);
  across.subVectors(index, pinky);
  // For a supinated right hand pointing forward (-Z), the index is on the +X side.
  normal.crossVectors(across, forward);
  const length = forward.length();
  if (!(length > .025 && normal.lengthSq() > 1e-7)) return null;
  const up = normal.normalize().y * (side === 'right' ? 1 : -1);
  const height = (knuckles.y + wrist.y) * .5 - viewerPosition.y;
  result?.addVectors(wrist, knuckles).multiplyScalar(.5);
  if (height < -.52 || up < .35) return false;
  // Keep following an already-open palm through the height hysteresis band
  // so a smooth lowering gesture can reach the placement threshold.
  if ((!carrying && height < -.45) || up < .7) return null;

  forward.divideScalar(length);
  const thumb = joint('thumb-tip');
  if (!thumb) return null;
  for (const name of fingerTips) {
    const tip = joint(name);
    if (!tip) return null;
    fromKnuckles.subVectors(tip, knuckles);
    if (!(fromKnuckles.dot(forward) > .30 * length)) return null;
    if (name === 'index-finger-tip' && fromKnuckles.subVectors(tip, thumb).lengthSq() < .035 ** 2) return null;
  }
  return result ?? new Vector3().addVectors(wrist, knuckles).multiplyScalar(.5);
}

export function readPalmPose(source, frame, space, viewerPosition, result, carrying = false) {
  if (!source.hand || !frame.getJointPose) return null;
  return measurePalmPose(source.handedness, name => {
    const joint = source.hand.get(name);
    const pose = joint && frame.getJointPose(joint, space);
    return pose && !pose.emulatedPosition ? pose.transform.position : null;
  }, viewerPosition, result, carrying);
}

const DWELL_MS = 600;
const MINI_SCALE = .225; // A 60 cm cloud becomes 13.5 cm wide.

export class PalmRecall {
  constructor(table) {
    this.table = table;
    this.anchor = new Vector3();
    this.target = new Vector3();
    // Key by anatomical hand so replacing an XRInputSource during tracking loss cannot re-arm it.
    this.locked = new Map();
    this.reset(true);
  }

  reset(newSession = false) {
    if (newSession) this.locked.clear();
    else if (this.carrying) this.locked.set(this.source.handedness, null);
    this.source = null;
    this.carrying = false;
    this.placed = false;
    this.progress = 0;
    this.lastTime = null;
  }

  update(time, candidates, blocked, baseOffset) {
    this.placed = false;
    const dt = this.lastTime === null ? 0 : time - this.lastTime;
    if (dt < 0 || dt > 250) this.reset();
    this.lastTime = time;

    let active = candidates.find(hand => hand.source === this.source);
    if (this.source && (blocked || !active?.position)) {
      const lowered = this.carrying && !blocked && active?.position === false &&
        active.center?.y < this.highestY - .12;
      this.reset();
      this.placed = !!lowered;
      active = null;
    }
    for (const [side, loweredAt] of this.locked) {
      const hand = candidates.find(hand => hand.source.handedness === side);
      if (hand?.position !== false) this.locked.set(side, null);
      else if (loweredAt === null) this.locked.set(side, time);
      else if (time - loweredAt >= 100) this.locked.delete(side);
    }
    if (blocked) {
      for (const hand of candidates) {
        if (hand.position) this.locked.set(hand.source.handedness, null);
      }
      return false;
    }

    if (!active) {
      active = candidates.find(hand => hand.position && !this.locked.has(hand.source.handedness));
      if (!active) return false;
      this.source = active.source;
      this.anchor.copy(active.position);
      this.startedAt = time;
    }
    const position = active.position;
    let summoned = false;
    if (!this.carrying) {
      if (position.distanceToSquared(this.anchor) > .055 ** 2) {
        this.anchor.copy(position);
        this.startedAt = time;
      }
      this.progress = Math.min(1, (time - this.startedAt) / DWELL_MS);
      if (this.progress < 1) return false;
      this.carrying = true;
      this.highestY = position.y;
      summoned = true;
    }
    for (const hand of candidates) {
      if (hand.source !== this.source && hand.position) this.locked.set(hand.source.handedness, null);
    }
    this.highestY = Math.max(this.highestY, position.y);
    if (position.y < this.highestY - .14) {
      this.reset();
      this.placed = true;
      return false;
    }
    this.target.copy(position);
    this.target.y += .025 + baseOffset * MINI_SCALE;
    const alpha = 1 - Math.exp(-Math.min(50, Math.max(0, dt)) / 85);
    this.table.position.lerp(this.target, alpha);
    this.table.scale.setScalar(this.table.scale.x + (MINI_SCALE - this.table.scale.x) * alpha);
    return summoned;
  }
}
