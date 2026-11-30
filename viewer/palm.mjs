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

const fistCenter = new Vector3();

// Detects a closed 4-finger fist at chest/interaction height in ANY wrist roll
// (including back-of-hand up or thumb-up, which completely avoids PICO's palm-up system menu gesture).
// Returns the palm center Vector3 when clenched, or null otherwise.
export function measureFistPose(side, joint, viewerPosition, result) {
  if (!viewerPosition || (side !== 'left' && side !== 'right')) return null;
  const wrist = joint('wrist');
  const index = joint('index-finger-phalanx-proximal');
  const pinky = joint('pinky-finger-phalanx-proximal');
  if (!wrist || !index || !pinky) return null;

  knuckles.addVectors(index, pinky).multiplyScalar(.5);
  forward.subVectors(knuckles, wrist);
  const length = forward.length();
  if (!(length > .025)) return null;

  const center = (result ?? fistCenter).addVectors(wrist, knuckles).multiplyScalar(.5);
  const height = center.y - viewerPosition.y;
  const horizSq = (center.x - viewerPosition.x) ** 2 + (center.z - viewerPosition.z) ** 2;
  // Ignore resting hands down by the waist/hips. Allow any palm roll (palm-down, sideways, or palm-up).
  if (height < -.55 || height > .45 || horizSq > .95 ** 2) return null;

  forward.divideScalar(length);
  const maxWristDistSq = (1.52 * length) ** 2;
  let dotSum = 0;
  for (const name of fingerTips) {
    const tip = joint(name);
    if (!tip) return null;
    fromKnuckles.subVectors(tip, knuckles);
    const proj = fromKnuckles.dot(forward);
    // Open fingers project ~0.65..1.05 * length past MCP and sit ~1.7..2.1 * length from wrist.
    // Even in a relaxed hollow fist, all 4 fingers stay within 0.52 * length and 1.52 * length of wrist.
    if (proj > .52 * length) return null;
    const dx = tip.x - wrist.x, dy = tip.y - wrist.y, dz = tip.z - wrist.z;
    if (dx * dx + dy * dy + dz * dz > maxWristDistSq) return null;
    dotSum += proj;
  }
  if (dotSum / 4 > .38 * length) return null;
  return result ?? center.clone();
}

export function readFistPose(source, frame, space, viewerPosition, result) {
  if (!source.hand || !frame.getJointPose) return null;
  // Allow skeletal solver positions (emulatedPosition = true) because curled joints
  // in a back-of-hand or sideways fist are occluded from the headset cameras.
  return measureFistPose(source.handedness, name => {
    const joint = source.hand.get(name);
    const pose = joint && frame.getJointPose(joint, space);
    return pose ? pose.transform.position : null;
  }, viewerPosition, result);
}

const DWELL_MS = 600;
const MINI_SCALE = .225; // A 60 cm cloud becomes 13.5 cm wide.
const STOW_CURL_WINDOW_MS = 650;
const STOW_CONFIRM_MS = 35;
const STOW_ANIM_MS = 260;
const UNSTOW_ARM_WINDOW_MS = 1500;

export class PalmRecall {
  constructor(table) {
    this.table = table;
    this.anchor = new Vector3();
    this.target = new Vector3();
    this.stowCenter = new Vector3();
    this.stowFromPos = new Vector3();
    this.armedFistPos = new Vector3();
    // Key by anatomical hand so replacing an XRInputSource during tracking loss cannot re-arm it.
    this.locked = new Map();
    this.stowed = false;
    this.stowedAt = -Infinity;
    this.unstowedAt = -Infinity;
    this.stowFromScale = MINI_SCALE;
    this.stowFromYaw = 0;
    this.fistReleasedAfterStow = false;
    this.armedFistSide = null;
    this.armedFistAt = -Infinity;
    this.recentCarry = null;
    this.fistHoldStart = null;
    this.justStowed = false;
    this.justUnstowed = false;
    this.reset(true);
  }

  reset(newSession = false) {
    if (newSession) {
      this.locked.clear();
      this.stowed = false;
      this.stowedAt = -Infinity;
      this.unstowedAt = -Infinity;
      this.fistReleasedAfterStow = false;
      this.armedFistSide = null;
      this.armedFistAt = -Infinity;
      this.recentCarry = null;
      this.fistHoldStart = null;
      if (this.table) this.table.visible = true;
    } else if (this.carrying) {
      this.locked.set(this.source.handedness, null);
    }
    this.source = null;
    this.carrying = false;
    this.placed = false;
    this.justStowed = false;
    this.justUnstowed = false;
    this.progress = 0;
    this.lastTime = null;
  }

  unstowImmediate() {
    if (!this.stowed) return;
    this.stowed = false;
    this.armedFistSide = null;
    this.recentCarry = null;
    this.fistHoldStart = null;
    this.table.rotation.y = this.stowFromYaw;
    this.table.visible = true;
  }

  isStowCandidate(side, time) {
    return (this.carrying && this.source?.handedness === side) ||
      (!!this.recentCarry && this.recentCarry.side === side && time - this.recentCarry.time <= STOW_CURL_WINDOW_MS);
  }

  get fistArmed() {
    return this.stowed && this.armedFistSide !== null;
  }

  _beginStow(time, fistPos) {
    this.carrying = false;
    this.source = null;
    this.progress = 0;
    this.recentCarry = null;
    this.fistHoldStart = null;
    this.stowed = true;
    this.justStowed = true;
    this.stowedAt = time;
    this.stowCenter.copy(fistPos);
    this.stowFromPos.copy(this.table.position);
    this.stowFromScale = Math.max(0.04, this.table.scale.x);
    this.stowFromYaw = this.table.rotation.y;
    this.fistReleasedAfterStow = false;
    this.armedFistSide = null;
  }

  update(time, candidates, blocked, baseOffset, allowStow = true) {
    this.placed = false;
    this.justStowed = false;
    this.justUnstowed = false;
    const dt = this.lastTime === null ? 0 : time - this.lastTime;
    if (dt < 0 || dt > 250) {
      this.recentCarry = null;
      this.fistHoldStart = null;
      this.reset();
    }
    this.lastTime = time;

    // Handle stowed state: animate collapse into fist, then watch for fist -> open palm to bloom back out.
    if (this.stowed) {
      const collapseElapsed = time - this.stowedAt;
      const anyFist = candidates.find(hand => hand.fist);
      if (!anyFist) this.fistReleasedAfterStow = true;

      if (collapseElapsed >= 0 && collapseElapsed < STOW_ANIM_MS) {
        if (anyFist) this.stowCenter.lerp(anyFist.fist, 0.35);
        const u = Math.min(1, collapseElapsed / STOW_ANIM_MS);
        const pull = 1 - Math.pow(1 - u, 2.4);
        this.table.position.lerpVectors(this.stowFromPos, this.stowCenter, pull);
        this.table.scale.setScalar(Math.max(0.006, this.stowFromScale * Math.pow(1 - u, 2.2)));
        this.table.rotation.y = this.stowFromYaw + 0.55 * pull;
        this.table.visible = u < 0.96;
      } else {
        this.table.visible = false;
      }

      if (blocked || !allowStow) {
        this.armedFistSide = null;
        return false;
      }

      const canArm = this.fistReleasedAfterStow || collapseElapsed >= 340;
      if (this.armedFistSide) {
        const sameHand = candidates.find(hand => hand.source.handedness === this.armedFistSide);
        if (sameHand?.center && !sameHand.dropped) {
          this.armedFistPos.lerp(sameHand.fist || sameHand.center, 0.45);
        }
        // Keep armed during wrist flip (where position === false due to palm roll); only expire on drop or timeout.
        if (sameHand?.dropped || time - this.armedFistAt > UNSTOW_ARM_WINDOW_MS) {
          this.armedFistSide = null;
        } else if (sameHand?.position) {
          // Fist transitioned cleanly into a chest-level open palm -> bloom map onto palm!
          this.stowed = false;
          this.justUnstowed = true;
          this.unstowedAt = time;
          this.armedFistSide = null;
          this.locked.delete(sameHand.source.handedness);
          this.source = sameHand.source;
          this.carrying = true;
          this.progress = 1;
          this.highestY = sameHand.position.y;
          this.recentCarry = {side: sameHand.source.handedness, time};
          this.table.rotation.y = this.stowFromYaw;
          this.target.copy(sameHand.position);
          this.target.y += .025 + baseOffset * MINI_SCALE;
          this.table.position.copy(this.target);
          this.table.scale.setScalar(0.022);
          this.table.visible = true;
          return true;
        }
      }
      if (canArm && anyFist) {
        this.armedFistSide = anyFist.source.handedness;
        this.armedFistAt = time;
        this.armedFistPos.copy(anyFist.fist);
      }
      return false;
    }

    let active = candidates.find(hand => hand.source === this.source);
    // Direct clench on the carrying hand while holding the mini sandtable
    if (this.carrying && !blocked && allowStow && active?.fist) {
      this._beginStow(time, active.fist);
      return false;
    }

    if (this.source && (blocked || !active?.position)) {
      const lowered = this.carrying && !blocked && active?.position === false &&
        active.center?.y < this.highestY - .12;
      if (lowered || blocked || !active) this.recentCarry = null;
      this.reset();
      this.placed = !!lowered;
      active = null;
    }

    // Smooth finger-curl / wrist-flip transition: carrying open palm -> sideways/downward fist
    if (!this.carrying && !blocked && allowStow && this.recentCarry) {
      if (time - this.recentCarry.time > STOW_CURL_WINDOW_MS) {
        this.recentCarry = null;
        this.fistHoldStart = null;
      } else {
        const sameSide = candidates.find(hand => hand.source.handedness === this.recentCarry.side);
        const actuallyLowered = sameSide && (sameSide.dropped ||
          (sameSide.position === false && sameSide.center && sameSide.center.y < this.highestY - .12));
        if (actuallyLowered) {
          this.recentCarry = null;
          this.fistHoldStart = null;
        } else if (sameSide?.fist) {
          if (this.fistHoldStart === null) this.fistHoldStart = time;
          if (time - this.fistHoldStart >= STOW_CONFIRM_MS) {
            this._beginStow(time, sameSide.fist);
            return false;
          }
        } else {
          this.fistHoldStart = null;
        }
      }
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
      this.recentCarry = null;
      this.reset();
      this.placed = true;
      return false;
    }
    if (allowStow) {
      this.recentCarry = {side: this.source.handedness, time};
    }
    this.target.copy(position);
    this.target.y += .025 + baseOffset * MINI_SCALE;
    const alpha = 1 - Math.exp(-Math.min(50, Math.max(0, dt)) / 85);
    this.table.position.lerp(this.target, alpha);
    this.table.scale.setScalar(this.table.scale.x + (MINI_SCALE - this.table.scale.x) * alpha);
    return summoned;
  }
}
