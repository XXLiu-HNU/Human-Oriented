import * as T from 'three';

export function createLessonProgress() {
  // Natural VR onboarding order: easiest core gesture -> two-hand -> spatial probe -> magic palm recall.
  const chapters = ['drag', 'scale', 'probe', 'summon'];
  const origin = new T.Vector3();
  let step = 'idle', cue = 'idle', lastTime = null, elapsed = 0;
  let neutral = false, hand = null, referenceScale = null, dwell = 0, fill = 0;
  const PASS_MS = 850;
  const COMPLETE_MS = 2200;

  function show(next) {
    cue = next;
    elapsed = dwell = 0;
  }

  function chapter(next) {
    step = next;
    neutral = false;
    hand = referenceScale = null;
    fill = 0;
    show(next);
  }

  function passStep() {
    fill = 1;
    const isLast = chapters.indexOf(step) === chapters.length - 1;
    if (isLast) chapter('complete');
    else show('pass');
  }

  function trackDrag(f) {
    if (cue === 'release' && hand && f.grabCount === 0 && f.released) {
      hand = null;
      passStep();
      return;
    }
    if (f.grabCount !== 1 || !f.grabHand || !f.position) {
      hand = null;
      fill = 0;
      if (cue !== 'drag') show('drag');
      return;
    }
    if (hand !== f.grabHand) {
      hand = f.grabHand;
      origin.copy(f.position);
      fill = 0;
      show('move');
      return;
    }
    const dist = origin.distanceTo(f.position);
    fill = Math.min(1, dist / 0.06);
    if (cue === 'move' && dist >= 0.06) show('release');
  }

  function trackScale(f) {
    if (f.grabCount !== 2 || !(f.scale > 0)) {
      referenceScale = null;
      fill = 0;
      return;
    }
    if (referenceScale === null) {
      referenceScale = f.scale;
      return;
    }
    const ratio = Math.max(f.scale / referenceScale, referenceScale / f.scale);
    fill = Math.min(1, (ratio - 1) / 0.18);
    if (ratio >= 1.18) passStep();
  }

  function trackProbe(f, dt) {
    if (!f.probeInside || f.grabCount !== 0) {
      fill = 0;
      if (cue !== 'probe') show('probe');
      return;
    }
    if (cue === 'probe') show('hold');
    dwell += dt;
    fill = Math.min(1, dwell / 320);
    if (dwell >= 320) passStep();
  }

  function trackPalm(f) {
    if (cue === 'summon') {
      fill = Math.min(1, Math.max(0, f.palmProgress ?? 0));
      if (f.summoned) {
        fill = 1;
        show('lower');
      }
      return;
    }
    if (cue === 'lower') {
      if (f.placed) passStep();
      else if (!f.palm && elapsed >= 400) passStep();
    }
  }

  function update(frame) {
    if (step === 'idle') return;
    const gap = lastTime === null ? 0 : frame.time - lastTime;
    lastTime = frame.time;
    const dt = gap >= 0 && gap <= 250 ? gap : 0;
    if (gap > 250 || gap < 0) {
      hand = referenceScale = null;
      neutral = false;
      dwell = 0;
    }
    elapsed += dt;

    if (cue === 'pass') {
      if (elapsed >= PASS_MS) {
        chapter(chapters[chapters.indexOf(step) + 1] ?? 'complete');
      }
      return;
    }
    if (step === 'complete') {
      if (elapsed >= COMPLETE_MS) chapter('idle');
      return;
    }
    if (!neutral && frame.grabCount === 0) neutral = true;
    if (!neutral) return;

    if (step === 'drag') trackDrag(frame);
    else if (step === 'scale') trackScale(frame);
    else if (step === 'probe') trackProbe(frame, dt);
    else if (step === 'summon') trackPalm(frame);
  }

  return {
    start() { lastTime = null; chapter(chapters[0]); },
    stop() { chapter('idle'); },
    update,
    get active() { return step !== 'idle'; },
    get step() { return step; },
    get cue() { return cue; },
    get fill() { return fill; }
  };
}

const STEP_INDEX = {drag: 0, scale: 1, probe: 2, summon: 3, complete: 4};

const cards = {
  drag: ['单手捏合移动', '拇指食指轻轻捏合，拖动沙盘。'],
  move: ['拖动沙盘', '保持捏合，向旁边移动一小段距离。'],
  release: ['松开手指', '分开拇指和食指，把沙盘留在空中。'],
  scale: ['双手缩放', '左右手同时捏合，拉开或合拢缩放沙盘。'],
  probe: ['伸指探点', '伸出食指，触碰点云中央发光信标读取坐标。'],
  hold: ['正在读取坐标', '保持食指在点云内，下方即刻显示 X / Y / Z。'],
  summon: ['掌心召回', '张开手掌、掌心朝上抬至胸前，等光环蓄满。'],
  lower: ['放低手掌放置', '沙盘已悬在掌心！放低手掌即可留在空中。'],
  pass: ['做得好！', '即将进入下一步…'],
  complete: ['全部掌握！', '现在可以自由操控三维点云沙盘了。']
};

const mint = '#6ef5d8';
const amber = '#ffd67a';
const ice = '#ebfff9';
const handPaths = {
  palm: 'M9 104 L27 91 Q35 84 48 84 L71 84 Q82 84 88 77 Q93 71 88 68 Q84 65 78 69 L70 74 L53 74 M10 91 L27 75 Q35 66 48 65 L62 64 L91 51 Q98 48 101 53 Q102 57 96 62 L89 68',
  pinch: 'M22 106 L28 94 Q31 86 26 74 L20 62 Q17 54 23 51 Q27 49 32 54 L41 64 L33 43 Q30 35 36 32 Q42 29 46 38 L55 55 L47 32 Q45 25 51 23 Q57 21 61 29 L70 49 L63 22 Q61 14 68 13 Q73 11 77 20 L87 45 Q90 53 85 58 L77 66 Q74 70 69 67 Q66 64 68 59 L73 51 L68 46 M78 106 L78 91 Q92 79 96 67 L98 54 Q98 46 91 45 L84 47',
  finger: 'M21 107 L29 93 L21 78 Q16 68 22 65 Q26 62 32 69 L39 77 L39 29 Q39 22 45 22 Q51 22 51 29 L51 62 L53 55 Q55 49 61 51 Q65 52 65 59 L66 62 L68 56 Q70 51 75 54 Q79 55 79 61 L80 65 Q84 58 89 61 Q93 63 93 70 L92 81 Q91 89 82 98 L82 107'
};

function drawCue(ctx, step, cue, accent, motion) {
  ctx.save();
  const mx = 34, my = 34, mw = 196, mh = 196;
  const isSuccess = cue === 'pass' || step === 'complete';
  const bgGrad = ctx.createRadialGradient(mx + mw / 2, my + mh / 2, 12, mx + mw / 2, my + mh / 2, mw * 0.65);
  bgGrad.addColorStop(0, isSuccess ? 'rgba(255, 214, 122, 0.28)' : 'rgba(90, 240, 212, 0.22)');
  bgGrad.addColorStop(1, 'rgba(9, 34, 42, 0.72)');
  ctx.fillStyle = bgGrad;
  ctx.beginPath();
  ctx.roundRect(mx, my, mw, mh, 28);
  ctx.fill();
  ctx.strokeStyle = isSuccess ? 'rgba(255, 218, 134, 0.78)' : 'rgba(110, 244, 216, 0.48)';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  ctx.translate(mx + 14, my + 14);
  ctx.scale(1.42, 1.42);
  ctx.lineWidth = 3.5;
  ctx.lineCap = ctx.lineJoin = 'round';
  function path(data, color = accent, glow = true) {
    ctx.save();
    if (glow) {
      ctx.shadowColor = color;
      ctx.shadowBlur = 10;
    }
    ctx.strokeStyle = color;
    ctx.stroke(new Path2D(data));
    ctx.restore();
  }
  function hand(name, x, y, size, flip = false) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(flip ? -size : size, size);
    path(handPaths[name], ice, false);
    ctx.restore();
  }
  function terrain(x, y, size) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(size, size);
    ctx.fillStyle = '#18494a';
    ctx.fill(new Path2D('M-26 2 L-4 -9 L26 0 L4 13 Z'));
    path('M-26 2 L-4 -9 L26 0 L4 13 Z M-26 6 L4 17 L26 4', mint, false);
    path('M-14 1 Q-8 0 -5 -7 Q-1 -12 4 -5 Q8 -1 16 0 M-13 4 Q-5 2 -2 -3 Q1 -6 6 -2 Q9 1 13 2', '#b2ffe4', false);
    ctx.restore();
  }
  function arrow(x, y, dx, dy) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(Math.atan2(dy, dx));
    const len = Math.hypot(dx, dy);
    path('M0 0 H' + len + ' m-6 -5 l6 5 -6 5');
    ctx.restore();
  }

  if (isSuccess) {
    ctx.lineWidth = 6.5;
    path('M24 62 L48 86 L94 34', amber);
  } else if (step === 'drag') {
    const x = 10 + motion * 24;
    ctx.setLineDash([2, 5]);
    path('M21 40 Q52 21 89 37', accent, false);
    ctx.setLineDash([]);
    arrow(72, 34, 18, 4);
    terrain(x + 30, 38, .68);
    hand(cue === 'release' ? 'finger' : 'pinch', x - 2, 37, .67);
  } else if (step === 'scale') {
    const spread = motion;
    terrain(57, 38, .65 + spread * .52);
    hand('pinch', 13 - spread * 12, 52, .54);
    hand('pinch', 103 + spread * 12, 52, .54, true);
    arrow(36, 18, -20, 0);
    arrow(78, 18, 20, 0);
  } else if (step === 'probe') {
    ctx.save();
    ctx.shadowColor = accent;
    ctx.shadowBlur = 8;
    ctx.fillStyle = accent;
    for (let y = 0; y < 3; y++) {
      for (let x = 0; x < 7; x++) {
        ctx.beginPath();
        ctx.arc(14 + x * 12 + (y % 2) * 4, 19 + y * 8 - Math.sin(x * .8) * 6, 2.2, 0, 2 * Math.PI);
        ctx.fill();
      }
    }
    ctx.restore();
    hand('finger', 3, 14 - motion * 8, .96);
  } else if (step === 'summon') {
    const down = cue === 'lower';
    const y = down ? (motion - .5) * 18 : 0;
    if (down) {
      arrow(101, 23, 0, 36);
      path('M24 105 Q51 114 80 104', amber, false);
    } else {
      ctx.save();
      ctx.strokeStyle = amber;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(57, 56, 18 + motion * 6, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
    hand('palm', 5, y + 11, .88);
    terrain(57, 37 + y, .88);
  }
  ctx.restore();
}

function drawStepPills(ctx, currentIdx, isComplete, isPass) {
  const pillW = 54, pillH = 14, gap = 10;
  const totalW = 4 * pillW + 3 * gap;
  const startX = 1122 - totalW;
  const y = 46;
  for (let i = 0; i < 4; i++) {
    const x = startX + i * (pillW + gap);
    const done = isComplete || i < currentIdx || (isPass && i === currentIdx);
    const active = !isComplete && !isPass && i === currentIdx;
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, pillW, pillH, 7);
    if (done) {
      ctx.fillStyle = isComplete || (isPass && i === currentIdx) ? '#ffd67a' : '#58eccd';
    } else if (active) {
      ctx.fillStyle = '#ffffff';
      ctx.shadowColor = '#7cf7dc';
      ctx.shadowBlur = 10;
    } else {
      ctx.fillStyle = 'rgba(120, 200, 192, 0.22)';
    }
    ctx.fill();
    ctx.restore();
  }
}

export function createLesson() {
  const progress = createLessonProgress();
  const W = 1160, H = 264;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  const texture = new T.CanvasTexture(canvas);
  texture.colorSpace = T.SRGBColorSpace;
  texture.anisotropy = 4;
  const material = new T.MeshBasicMaterial({map: texture, transparent: true, depthTest: false, depthWrite: false});
  const group = new T.Mesh(new T.PlaneGeometry(.52, .118), material);
  group.position.set(0, .43, -.14);
  group.rotation.x = .24;
  group.renderOrder = 25;
  group.visible = false;

  const illustration = document.createElement('canvas');
  illustration.width = illustration.height = 204;
  const art = illustration.getContext('2d');
  const artTexture = new T.CanvasTexture(illustration);
  artTexture.colorSpace = T.SRGBColorSpace;
  const artPlane = new T.Mesh(new T.PlaneGeometry(.52 * 204 / W, .118 * 204 / H),
    new T.MeshBasicMaterial({map: artTexture, transparent: true, depthTest: false, depthWrite: false}));
  artPlane.position.set((132 / W - .5) * .52, 0, .0001);
  artPlane.renderOrder = group.renderOrder + 1;
  group.add(artPlane);

  let lastKey = '', lastArtTime = -Infinity;

  function animateIllustration(time, accent) {
    if (time >= lastArtTime && time - lastArtTime < 90) return;
    lastArtTime = time;
    art.setTransform(1, 0, 0, 1, -30, -30);
    art.clearRect(30, 30, 204, 204);
    const motion = (1 - Math.cos(time * Math.PI / 1200)) / 2;
    drawCue(art, progress.step, progress.cue, accent, motion);
    artTexture.needsUpdate = true;
  }

  function render(time = 0) {
    group.visible = progress.active;
    if (!group.visible) return;
    const cue = progress.cue;
    const isComplete = progress.step === 'complete';
    const isPass = cue === 'pass';
    const highlight = isComplete || isPass || ['move', 'release', 'hold', 'lower'].includes(cue);
    const accent = highlight ? amber : mint;
    const fillBucket = Math.round(progress.fill * 20);
    const key = `${progress.step}|${cue}|${fillBucket}`;

    if (lastKey !== key) lastArtTime = -Infinity;
    animateIllustration(time, accent);
    if (lastKey === key) return;
    lastKey = key;

    const [title, instruction] = cards[cue] || cards.complete;
    const idx = STEP_INDEX[progress.step] ?? 0;
    const badgeText = isComplete
      ? '引导完成'
      : isPass
        ? `第 ${idx + 1} / 4 步已完成`
        : `新手引导 · ${idx + 1} / 4`;

    ctx.clearRect(0, 0, W, H);

    // Frosted dark-teal glass card
    const grad = ctx.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, isComplete || isPass ? 'rgba(18, 44, 38, 0.94)' : 'rgba(7, 31, 39, 0.93)');
    grad.addColorStop(1, 'rgba(4, 17, 23, 0.96)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.roundRect(8, 8, W - 16, H - 16, 34);
    ctx.fill();

    // Luminous rim border
    ctx.strokeStyle = isComplete || isPass
      ? 'rgba(255, 214, 122, 0.92)'
      : highlight
        ? 'rgba(255, 214, 122, 0.78)'
        : 'rgba(110, 244, 214, 0.76)';
    ctx.lineWidth = 3.5;
    ctx.stroke();

    // Top specular highlight
    ctx.strokeStyle = 'rgba(210, 255, 244, 0.22)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(46, 15);
    ctx.lineTo(W - 46, 15);
    ctx.stroke();

    // Top-left status pill badge
    const tx = 264;
    ctx.save();
    ctx.font = '600 26px "Noto Sans CJK SC", system-ui, sans-serif';
    const badgeW = Math.min(340, ctx.measureText(badgeText).width + 40);
    ctx.fillStyle = highlight ? 'rgba(255, 208, 118, 0.18)' : 'rgba(98, 240, 212, 0.16)';
    ctx.beginPath();
    ctx.roundRect(tx, 34, badgeW, 42, 21);
    ctx.fill();
    ctx.strokeStyle = highlight ? 'rgba(255, 214, 128, 0.55)' : 'rgba(110, 244, 214, 0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = accent;
    ctx.textBaseline = 'middle';
    ctx.fillText(badgeText, tx + 20, 56);
    ctx.restore();

    // Top-right 4-step segmented progress pills
    drawStepPills(ctx, idx, isComplete, isPass);

    // Main title
    ctx.fillStyle = '#ffffff';
    ctx.font = '700 50px "Noto Sans CJK SC", system-ui, sans-serif';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(title, tx, 144, W - tx - 38);

    // Short instruction line
    ctx.fillStyle = '#d6f7ef';
    ctx.font = '400 30px "Noto Sans CJK SC", system-ui, sans-serif';
    ctx.fillText(instruction, tx, 198, W - tx - 38);

    // Real-time gesture progress bar at the bottom of the text area
    if (!isComplete) {
      const barW = W - tx - 40;
      const barY = 224;
      ctx.fillStyle = 'rgba(120, 210, 200, 0.18)';
      ctx.beginPath();
      ctx.roundRect(tx, barY, barW, 10, 5);
      ctx.fill();
      if (progress.fill > 0.01) {
        const fillGrad = ctx.createLinearGradient(tx, 0, tx + barW, 0);
        fillGrad.addColorStop(0, '#5ef5d8');
        fillGrad.addColorStop(1, '#ffd67a');
        ctx.fillStyle = fillGrad;
        ctx.beginPath();
        ctx.roundRect(tx, barY, Math.max(12, barW * progress.fill), 10, 5);
        ctx.fill();
      }
    }

    texture.needsUpdate = true;
  }

  return {
    group,
    start() { lastKey = ''; progress.start(); render(); },
    stop() { progress.stop(); render(); },
    update(frame) { progress.update(frame); render(frame.time); },
    get active() { return progress.active; },
    get cue() { return progress.cue; },
    get step() { return progress.step; }
  };
}
