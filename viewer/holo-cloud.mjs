import * as T from 'three';

export const HOLO_PRESETS = {
  real: {name: '真彩实景', id: 3},
  cyber: {name: '星际全息青', id: 0},
  tactical: {name: '战术金蓝HUD', id: 1},
  lidar: {name: '暗夜激光雷达', id: 2}
};
export const HOLO_PRESET_ORDER = ['real', 'cyber', 'tactical', 'lidar'];
const XR_POINT_LIMIT = 120_000;

/**
 * Parse binary `.hcloud` file produced by `scripts/prepare-holo-cloud.py`.
 * Layout: 4B magic 'HCLD' | uint32 hdrLen | JSON header | Float32[count * 10]
 * Interleaved floats: [x, y, z, nx, ny, nz, ao, intensity, scatter, radius]
 */
export function parseHoloCloud(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  if (arrayBuffer.byteLength < 12) throw new Error('Invalid .hcloud buffer');
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== 'HCLD') throw new Error('Unexpected .hcloud magic: ' + magic);
  const hdrLen = view.getUint32(4, true);
  const hdrText = new TextDecoder().decode(new Uint8Array(arrayBuffer, 8, hdrLen));
  const meta = JSON.parse(hdrText);
  const payloadOffset = 8 + hdrLen;
  const floats = new Float32Array(arrayBuffer, payloadOffset);
  const count = meta.count;
  const stride = meta.strideFloats || 10;
  if (floats.length < count * stride) throw new Error('Truncated .hcloud payload');
  return {meta, floats, count, stride};
}

/**
 * Build a Sci-Fi Luminous Holographic Point Cloud layer using:
 * - Paraboloid Depth-Offset Splats (gl_FragDepth) for seamless, z-fighting-free point fusion
 * - Precomputed PCA normals + Point-Level Ambient Occlusion (AO) + geometric scatter + real laser reflectance
 * - Adaptive per-point spacing (KNN radius) + elevation contour rings + toggleable radar scan wave
 * - 3 curated sci-fi holographic presets: cyber, tactical, lidar
 */
export function createHoloCloudLayer(parent, initialPreset = 'cyber') {
  const root = new T.Group();
  root.name = 'SciFiHoloCloudRoot';
  root.visible = false;
  parent.add(root);

  let pointsObj = null;
  let meta = null;
  let hasRGB = false;
  let visible = false;
  let presetKey = HOLO_PRESETS[initialPreset] ? initialPreset : 'cyber';
  let sliceNorm = 1.05;
  let scanEnabled = true;
  let boundsY = [-1, 1];
  let scaleFactor = 1;

  const uniforms = {
    uTime: {value: 0},
    uPreset: {value: HOLO_PRESETS[presetKey].id},
    uScanEnabled: {value: 1.0},
    uSliceMax: {value: 1e6},
    uYMin: {value: -1.0},
    uYMax: {value: 1.0},
    uSceneSpan: {value: 50.0},
    uContourStep: {value: 2.0},
    uPointScale: {value: 1.0},
    uViewportHeight: {value: 720.0},
    uXrMode: {value: 0.0},
    uHasClip: {value: 0.0},
    uClipMin: {value: new T.Vector3(-1e6, -1e6, -1e6)},
    uClipMax: {value: new T.Vector3(1e6, 1e6, 1e6)}
  };

  function applySlice() {
    if (!pointsObj) return;
    if (sliceNorm >= 1.0) {
      uniforms.uSliceMax.value = 1e6;
    } else {
      const [y0, y1] = boundsY;
      uniforms.uSliceMax.value = y0 + Math.max(0.05, sliceNorm) * Math.max(0.5, y1 - y0);
    }
  }

  function clearCurrent() {
    if (pointsObj) {
      root.remove(pointsObj);
      pointsObj.geometry.dispose();
      pointsObj.material.dispose();
      pointsObj = null;
    }
    meta = null;
    hasRGB = false;
    root.visible = false;
  }

  function mountBuffers(positions, normals, attrs, colors, count, yMin, yMax, sceneSpan, scale, nextMeta) {
    meta = nextMeta;
    hasRGB = !!colors;
    scaleFactor = scale;
    if (hasRGB && initialPreset === 'cyber' && presetKey === 'cyber') {
      // Auto-select photorealistic true-color mode when opening an RGB point cloud,
      // while switching back to cyber hologram when opening an uncolored LiDAR scan.
    }
    if (!hasRGB && presetKey === 'real') {
      presetKey = 'cyber';
      uniforms.uPreset.value = HOLO_PRESETS.cyber.id;
    }

    // PICO can drop the cloud in one eye when drawing a large GL_POINTS array.
    // Instance a single point so both eyes use the same samples and splat shader.
    const geo = new T.InstancedBufferGeometry();
    const centers = new T.InstancedBufferAttribute(positions, 3);
    geo.setAttribute('position', new T.Float32BufferAttribute([0, 0, 0], 3));
    geo.setAttribute('aCenter', centers);
    geo.setAttribute('aNormal', new T.InstancedBufferAttribute(normals, 3));
    geo.setAttribute('aGeom', new T.InstancedBufferAttribute(attrs, 4));
    if (colors) {
      geo.setAttribute('aColor', new T.InstancedBufferAttribute(colors, 3, true));
    } else {
      geo.setAttribute('aColor', new T.Float32BufferAttribute([1, 1, 1], 3));
    }
    geo.instanceCount = count;
    geo.boundingBox = new T.Box3().setFromBufferAttribute(centers);
    geo.boundingSphere = geo.boundingBox.getBoundingSphere(new T.Sphere());

    boundsY = [yMin, yMax];
    const ySpan = Math.max(1.0, yMax - yMin);
    uniforms.uYMin.value = yMin;
    uniforms.uYMax.value = yMax;
    uniforms.uSceneSpan.value = Math.max(5.0, sceneSpan);
    uniforms.uContourStep.value = Math.max(0.8, Math.min(4.0, ySpan / 9.0));

    const mat = new T.ShaderMaterial({
      glslVersion: T.GLSL3,
      transparent: false,
      depthWrite: true,
      depthTest: true,
      uniforms,
      vertexShader: /* glsl */ `
          in vec3 aCenter;
          in vec3 aNormal;
          in vec4 aGeom; // x: ao, y: intensity, z: scatter, w: local spacing radius (m)
          in vec3 aColor;

          uniform float uPreset;
          uniform float uPointScale;
          uniform float uViewportHeight;
          uniform float uXrMode;
          uniform float uHasClip;
          uniform vec3 uClipMin;
          uniform vec3 uClipMax;

          out vec3 vLocalPos;
          out vec3 vWorldPos;
          out vec3 vViewPos;
          out vec3 vWorldNormal;
          out vec3 vLocalNormal;
          out vec4 vGeom;
          out vec3 vColor;
          out float vSplatRadiusEye;
          out vec2 vProjDepth;
          out float vEdgeFade;

          void main() {
            vLocalPos = aCenter + position;
            vColor = aColor;
            vEdgeFade = 1.0;
            if (uHasClip > 0.5) {
              vec3 span = max(vec3(0.2), uClipMax - uClipMin);
              vec3 normBox = (vLocalPos - uClipMin) / span;
              if (any(lessThan(normBox, vec3(0.0))) || any(greaterThan(normBox, vec3(1.0)))) {
                gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
                gl_PointSize = 0.0;
                vEdgeFade = 0.0;
                return;
              }
              vec2 horizMargin = min(normBox.xz, 1.0 - normBox.xz);
              float minMargin = min(horizMargin.x, horizMargin.y);
              vEdgeFade = smoothstep(0.0, 0.045, minMargin) * smoothstep(0.0, 0.02, normBox.y);
            }

            vLocalNormal = normalize(aNormal + vec3(0.0, 1e-4, 0.0));
            vGeom = aGeom;
            vProjDepth = vec2(projectionMatrix[2][2], projectionMatrix[3][2]);

            vec4 wp = modelMatrix * vec4(vLocalPos, 1.0);
            vWorldPos = wp.xyz;
            vWorldNormal = normalize(mat3(modelMatrix) * vLocalNormal);

            vec4 mv = viewMatrix * wp;
            vViewPos = mv.xyz;
            gl_Position = projectionMatrix * mv;

            // Photorealistic RGB mode uses slightly fuller splats so surfaces fuse seamlessly without pinholes
            float isReal = step(2.5, uPreset);
            float modelScale = length(vec3(modelMatrix[0][0], modelMatrix[0][1], modelMatrix[0][2]));
            float radiusMult = mix(0.76, 1.18, isReal);
            float worldR = aGeom.w * modelScale * radiusMult * uPointScale;
            vSplatRadiusEye = worldR;

            float eyeDist = max(0.03, -mv.z);
            float projPx = (worldR * projectionMatrix[1][1] * uViewportHeight) / eyeDist;
            float minPx = mix(mix(1.8, 2.1, uXrMode), mix(2.3, 2.8, uXrMode), isReal);
            float maxPx = mix(mix(5.6, 6.8, uXrMode), mix(9.5, 12.0, uXrMode), isReal);
            gl_PointSize = clamp(projPx, minPx, maxPx) * (0.45 + 0.55 * vEdgeFade);
          }
        `,
        fragmentShader: /* glsl */ `
          uniform float uTime;
          uniform float uPreset;
          uniform float uScanEnabled;
          uniform float uSliceMax;
          uniform float uYMin;
          uniform float uYMax;
          uniform float uSceneSpan;
          uniform float uContourStep;

          in vec3 vLocalPos;
          in vec3 vWorldPos;
          in vec3 vViewPos;
          in vec3 vWorldNormal;
          in vec3 vLocalNormal;
          in vec4 vGeom;
          in vec3 vColor;
          in float vSplatRadiusEye;
          in vec2 vProjDepth;
          in float vEdgeFade;

          out vec4 outColor;

          void main() {
            if (vEdgeFade <= 0.01 || vLocalPos.y > uSliceMax) discard;

            // Soft circular Gaussian-paraboloid splat mask
            vec2 uv = (gl_PointCoord - 0.5) * 2.0;
            float r2 = dot(uv, uv);
            if (r2 > 1.0) discard;

            // Subtle paraboloid depth offset -> clean fusion without bubbly self-shadowing
            float dome = 1.0 - r2;
            float zEye = vViewPos.z + dome * vSplatRadiusEye * 0.28;
            float ndcDepth = (vProjDepth.x * zEye + vProjDepth.y) / max(1e-4, -zEye);
            gl_FragDepth = clamp(ndcDepth * 0.5 + 0.5, 0.0, 1.0);

            // Unpack precomputed per-point attributes
            float ao = vGeom.x;
            float inten = vGeom.y;
            float scatter = vGeom.z;

            vec3 N = normalize(vWorldNormal);
            vec3 V = normalize(cameraPosition - vWorldPos);
            if (dot(N, V) < 0.0) N = -N;

            // Preset 3: 真彩实景 (Photorealistic True-Color RGB + Surface Relief + Ambient Occlusion)
            if (uPreset > 2.5) {
              vec3 sunDir = normalize(vec3(0.52, 0.82, 0.44));
              float sunDiff = max(dot(N, sunDir), 0.0);
              float skyHemi = 0.5 + 0.5 * clamp(vLocalNormal.y, -1.0, 1.0);
              float relief = (0.76 + 0.22 * sunDiff + 0.07 * skyHemi) * mix(0.60, 1.06, ao);
              vec3 realCol = vColor * relief * (0.95 + 0.09 * exp(-r2 * 2.4));

              // Warm architectural cutaway highlight when roof-slicing is active
              if (uSliceMax < 1e5) {
                float cutRim = smoothstep(uSliceMax - 0.30, uSliceMax, vLocalPos.y);
                realCol = mix(realCol, vec3(1.0, 0.92, 0.72), cutRim * 0.65);
              }

              float rPeak = max(realCol.r, max(realCol.g, realCol.b));
              if (rPeak > 0.90) {
                float rolled = 0.90 + 0.10 * (1.0 - exp(-(rPeak - 0.90) * 2.5));
                realCol *= rolled / rPeak;
              }
              outColor = vec4(realCol, 1.0);
              return;
            }

            // Normalized elevation & surface-type weights (100% general, zero indoor assumptions)
            float hNorm = clamp((vLocalPos.y - uYMin) / max(0.5, uYMax - uYMin), 0.0, 1.0);
            float upness = smoothstep(0.55, 0.88, abs(vLocalNormal.y));      // roads, roofs, terrain
            float vertness = 1.0 - upness;                                   // facades, poles, trunks
            float foliage = smoothstep(0.20, 0.58, scatter) * (1.0 - upness * 0.65);

            // Luminous holographic shading: preserves volumetric AO while staying airy & dimensional
            vec3 keyDir = normalize(vec3(0.55, 0.80, 0.42));
            vec3 fillDir = normalize(vec3(-0.60, 0.35, -0.52));
            float keyDiff = max(dot(N, keyDir), 0.0);
            float fillDiff = max(dot(N, fillDir), 0.0);
            float shade = (0.46 + 0.38 * keyDiff + 0.16 * fillDiff) * mix(0.48, 1.10, ao);
            float fresnel = pow(1.0 - clamp(abs(dot(N, V)), 0.0, 1.0), 2.2);

            vec3 baseCol;
            if (uPreset < 0.5) {
              // 0: 星际全息青 — Bioluminescent Aqua-Mint Forest & Architecture (matching visual reference)
              vec3 groundCol = mix(vec3(0.03, 0.34, 0.40), vec3(0.09, 0.68, 0.68), smoothstep(0.0, 0.52, hNorm));
              vec3 structCol = mix(vec3(0.11, 0.82, 0.84), vec3(0.50, 0.98, 0.92), smoothstep(0.06, 0.85, hNorm));
              vec3 treeCol   = mix(vec3(0.08, 0.80, 0.66), vec3(0.46, 1.00, 0.84), smoothstep(0.06, 0.82, hNorm));

              baseCol = mix(groundCol, structCol, vertness * 0.84 + smoothstep(0.20, 0.72, hNorm) * 0.48);
              baseCol = mix(baseCol, treeCol, foliage * 0.74);
              // Balanced laser reflectance so bright walls retain rich cyan-emerald hue without blowing out
              baseCol *= (0.74 + 0.44 * inten) * shade;
              baseCol += vec3(0.18, 0.94, 0.88) * (fresnel * 0.36 + vertness * 0.13) * ao;
              baseCol += vec3(0.66, 1.00, 0.94) * smoothstep(0.78, 1.0, inten) * 0.26;
            } else if (uPreset < 1.5) {
              // 1: 战术金蓝HUD (Iron Man Tactical Luminous Gold-Cyan)
              vec3 groundCol = mix(vec3(0.04, 0.26, 0.42), vec3(0.10, 0.54, 0.74), smoothstep(0.0, 0.55, hNorm));
              vec3 structCol = mix(vec3(0.12, 0.72, 0.94), vec3(0.52, 0.94, 0.98), smoothstep(0.04, 0.58, hNorm));
              vec3 goldCol   = mix(vec3(0.98, 0.68, 0.18), vec3(1.00, 0.92, 0.62), smoothstep(0.28, 0.90, hNorm));

              float goldMask = clamp(smoothstep(0.32, 0.78, hNorm) * 0.88 + smoothstep(0.70, 0.96, inten) * 0.65, 0.0, 1.0);
              baseCol = mix(groundCol, structCol, vertness * 0.82 + foliage * 0.45);
              baseCol = mix(baseCol, goldCol, goldMask);
              baseCol *= (0.75 + 0.46 * inten) * shade;
              baseCol += mix(vec3(0.18, 0.86, 0.98), vec3(1.00, 0.82, 0.36), goldMask) * (fresnel * 0.38 + vertness * 0.13) * ao;
            } else {
              // 2: 暗夜激光雷达 (Cyberpunk Electric Silver-Cyan Reflectance)
              vec3 darkBlue  = vec3(0.05, 0.22, 0.36);
              vec3 electric  = vec3(0.32, 0.86, 0.98);
              vec3 iceMint   = vec3(0.86, 1.00, 0.98);
              vec3 refCol = inten < 0.60
                ? mix(darkBlue, electric, inten / 0.60)
                : mix(electric, iceMint, (inten - 0.60) / 0.40);
              baseCol = refCol * shade * 1.12;
              baseCol += vec3(0.18, 0.88, 0.98) * (fresnel * 0.40 + vertness * 0.16 + hNorm * 0.14) * ao;
            }

            // Fine holographic elevation contour bands on ground & building heights
            float cPhase = abs(fract(vLocalPos.y / max(0.4, uContourStep) + 0.5) - 0.5);
            float cLine = smoothstep(0.026, 0.0, cPhase) * (upness * 0.78 + vertness * 0.24);
            vec3 contourTint = uPreset > 0.5 && uPreset < 1.5 ? vec3(0.44, 0.94, 0.98) : vec3(0.48, 0.98, 0.90);
            baseCol = mix(baseCol, contourTint, cLine * 0.30);

            // Sleek LiDAR holographic radar scan wave (sharp front, soft trailing wake, zero whiteout)
            if (uScanEnabled > 0.5) {
              float radialDist = length(vLocalPos.xz);
              float maxR = max(12.0, uSceneSpan * 0.65);
              float waveR = mod(uTime * (maxR * 0.20), maxR);
              float signedD = waveR - radialDist;
              float lead = exp(-pow(max(0.0, -signedD) / max(0.45, maxR * 0.012), 2.0));
              float wake = exp(-max(0.0, signedD) / max(1.1, maxR * 0.036));
              float wave = min(lead, 1.0) * step(signedD, 0.0) + wake * step(0.0, signedD);
              vec3 waveTint = uPreset > 0.5 && uPreset < 1.5 ? vec3(1.0, 0.84, 0.40) : vec3(0.36, 0.98, 0.90);
              baseCol += waveTint * wave * 0.30;
            }

            // Cutaway slice glowing rim
            float sliceRim = smoothstep(uSliceMax - 0.35, uSliceMax, vLocalPos.y);
            baseCol += vec3(0.58, 0.99, 0.94) * sliceRim * 0.46;

            // Luminous holographic energy core (bright sparkling center, silky soft falloff)
            float coreGlow = (0.84 + 0.30 * exp(-r2 * 2.4)) * (0.65 + 0.35 * vEdgeFade);
            vec3 finalCol = baseCol * coreGlow;

            // Hue-preserving soft-shoulder tone mapping: prevents harsh chalky white clipping in direct WebXR
            float peak = max(finalCol.r, max(finalCol.g, finalCol.b));
            if (peak > 0.76) {
              float rolled = 0.76 + 0.22 * (1.0 - exp(-(peak - 0.76) * 1.95));
              finalCol *= rolled / peak;
              finalCol = mix(finalCol, vec3(0.80, 1.00, 0.95), smoothstep(1.18, 2.25, peak) * 0.30);
            }

            outColor = vec4(finalCol, 1.0);
          }
        `
      });

    pointsObj = new T.Points(geo, mat);
    pointsObj.name = 'SciFiHoloCloudPoints';
    pointsObj.scale.setScalar(scale);
    root.add(pointsObj);
    applySlice();
    root.visible = visible;
    return true;
  }

  return {
    get hasModel() { return !!pointsObj; },
    get hasRGB() { return hasRGB; },
    get preset() { return presetKey; },
    get presetName() { return HOLO_PRESETS[presetKey].name; },
    get scanEnabled() { return scanEnabled; },
    get meta() { return meta; },
    clear: clearCurrent,
    setModel(parsed, center, scale) {
      clearCurrent();
      const {meta: m, floats, count, stride} = parsed;
      if (!count) return false;
      const cx = center[0] || 0, cy = center[1] || 0, cz = center[2] || 0;
      const modelHasRGB = !!(m?.hasRGB && stride >= 13);
      const positions = new Float32Array(count * 3);
      const normals = new Float32Array(count * 3);
      const attrs = new Float32Array(count * 4);
      const colors = modelHasRGB ? new Uint8Array(count * 3) : null;

      const xrCount = Math.min(count, XR_POINT_LIMIT);
      let sampleIndex = 0, detailIndex = xrCount;
      for (let i = 0; i < count; i++) {
        const s = i * stride;
        const sampled = i === Math.floor(sampleIndex * count / xrCount);
        const dst = sampled ? sampleIndex++ : detailIndex++;
        const p3 = dst * 3;
        const p4 = dst * 4;
        // PCD Z-up -> Three.js Y-up
        positions[p3]     = floats[s]     - cx;
        positions[p3 + 1] = floats[s + 2] - cz;
        positions[p3 + 2] = cy - floats[s + 1];

        normals[p3]     = floats[s + 3];
        normals[p3 + 1] = floats[s + 5];
        normals[p3 + 2] = -floats[s + 4];

        attrs[p4]     = floats[s + 6]; // ao
        attrs[p4 + 1] = floats[s + 7]; // intensity
        attrs[p4 + 2] = floats[s + 8]; // scatter
        attrs[p4 + 3] = floats[s + 9]; // adaptive radius (m)

        if (colors) {
          colors[p3]     = Math.min(255, Math.max(0, Math.round(floats[s + 10] * 255)));
          colors[p3 + 1] = Math.min(255, Math.max(0, Math.round(floats[s + 11] * 255)));
          colors[p3 + 2] = Math.min(255, Math.max(0, Math.round(floats[s + 12] * 255)));
        }
      }

      const bMin = m.boundsMin || [cx - 10, cy - 10, cz - 2];
      const bMax = m.boundsMax || [cx + 10, cy + 10, cz + 10];
      const yMin = bMin[2] - cz;
      const yMax = bMax[2] - cz;
      const sceneSpan = Math.max(bMax[0] - bMin[0], bMax[1] - bMin[1]);
      if (m.boundsMin && m.boundsMax) {
        const spanX = Math.max(0.5, bMax[0] - bMin[0]);
        const spanD = Math.max(0.5, bMax[1] - bMin[1]);
        const spanY = Math.max(0.4, bMax[2] - bMin[2]);
        const padX = spanX * 0.04;
        const padZ = spanD * 0.04;
        uniforms.uClipMin.value.set((bMin[0] - cx) - padX, yMin - spanY * 0.02, (cy - bMax[1]) - padZ);
        uniforms.uClipMax.value.set((bMax[0] - cx) + padX, yMax + spanY * 0.28, (cy - bMin[1]) + padZ);
        uniforms.uHasClip.value = 1.0;
      } else {
        uniforms.uHasClip.value = 0.0;
      }
      if (modelHasRGB) {
        presetKey = 'real';
        uniforms.uPreset.value = HOLO_PRESETS.real.id;
      }
      return mountBuffers(positions, normals, attrs, colors, count, yMin, yMax, sceneSpan, scale, m);
    },
    setFromCloud(cloud, scale) {
      clearCurrent();
      uniforms.uHasClip.value = 0.0;
      const count = cloud?.count || 0;
      if (!count || !cloud.positions) return false;
      const srcPos = cloud.positions;
      const srcNrm = cloud.normals;
      const srcGeom = cloud.holoGeom;
      const srcBright = cloud.brightness;
      const srcCol = cloud.colors?.length === count * 3 ? cloud.colors : null;
      const span = Math.max(...(cloud.extent || [10, 10, 4]));
      const fallbackR = Math.max(0.05, span / 320);

      const positions = new Float32Array(count * 3);
      const normals = new Float32Array(count * 3);
      const attrs = new Float32Array(count * 4);
      const colors = srcCol ? new Uint8Array(count * 3) : null;

      const xrCount = Math.min(count, XR_POINT_LIMIT);
      let sampleIndex = 0, detailIndex = xrCount;
      let yMin = Infinity, yMax = -Infinity;
      for (let i = 0; i < count; i++) {
        const sampled = i === Math.floor(sampleIndex * count / xrCount);
        const dst = sampled ? sampleIndex++ : detailIndex++;
        const s3 = i * 3, d3 = dst * 3;
        const s4 = i * 4, d4 = dst * 4;
        const y = srcPos[s3 + 1];
        if (y < yMin) yMin = y;
        if (y > yMax) yMax = y;

        positions[d3]     = srcPos[s3];
        positions[d3 + 1] = y;
        positions[d3 + 2] = srcPos[s3 + 2];

        if (srcNrm) {
          normals[d3]     = srcNrm[s3];
          normals[d3 + 1] = srcNrm[s3 + 1];
          normals[d3 + 2] = srcNrm[s3 + 2];
        } else {
          normals[d3 + 1] = 1;
        }

        if (srcGeom) {
          attrs[d4]     = srcGeom[s4];
          attrs[d4 + 1] = srcGeom[s4 + 1];
          attrs[d4 + 2] = srcGeom[s4 + 2];
          attrs[d4 + 3] = srcGeom[s4 + 3];
        } else {
          attrs[d4]     = 0.85;
          attrs[d4 + 1] = srcBright ? srcBright[i] : 0.7;
          attrs[d4 + 2] = 0.15;
          attrs[d4 + 3] = fallbackR;
        }

        if (colors) {
          colors[d3]     = srcCol[s3];
          colors[d3 + 1] = srcCol[s3 + 1];
          colors[d3 + 2] = srcCol[s3 + 2];
        }
      }

      if (colors) {
        presetKey = 'real';
        uniforms.uPreset.value = HOLO_PRESETS.real.id;
      }
      const sceneSpan = Math.max(cloud.extent?.[0] || 10, cloud.extent?.[1] || 10);
      return mountBuffers(positions, normals, attrs, colors, count, yMin, yMax, sceneSpan, scale, {count, source: 'pcd', hasRGB: !!colors});
    },
    setVisible(v) {
      visible = !!v;
      root.visible = visible && !!pointsObj;
    },
    setPreset(key) {
      if (!HOLO_PRESETS[key]) return;
      if (key === 'real' && !hasRGB) return;
      presetKey = key;
      uniforms.uPreset.value = HOLO_PRESETS[key].id;
    },
    setSliceMax(normMax) {
      sliceNorm = normMax;
      applySlice();
    },
    setScanEnabled(enabled) {
      scanEnabled = !!enabled;
      uniforms.uScanEnabled.value = scanEnabled ? 1.0 : 0.0;
    },
    setPointScale(s) {
      uniforms.uPointScale.value = s;
    },
    update(isXR, dt, viewportHeight) {
      if (!pointsObj || !root.visible) return;
      const geometry = pointsObj.geometry;
      const count = geometry.attributes.aCenter.count;
      geometry.instanceCount = isXR ? Math.min(count, XR_POINT_LIMIT) : count;
      uniforms.uTime.value += dt;
      uniforms.uXrMode.value = isXR ? 1.0 : 0.0;
      if (viewportHeight > 0) uniforms.uViewportHeight.value = viewportHeight;
    }
  };
}

/**
 * Lightweight 1-pass Screen-Space Eye-Dome Lighting (EDL) + Selective Sci-Fi Bloom compositor
 * for desktop WebGL rendering. Gives point clouds razor-sharp 3D silhouette relief and
 * subtle luminous holographic glow with zero external postprocessing dependencies.
 */
export function createEDLCompositor(renderer) {
  let target = null;
  let width = 1, height = 1;

  const postScene = new T.Scene();
  const postCam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const uniforms = {
    tColor: {value: null},
    tDepth: {value: null},
    uResolution: {value: new T.Vector2(1, 1)},
    uNear: {value: 0.015},
    uFar: {value: 20.0},
    uEdlStrength: {value: 0.72},
    uEdlRadius: {value: 1.25},
    uBloomStrength: {value: 0.78}
  };

  const quadMat = new T.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    transparent: true,
    uniforms,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D tColor;
      uniform sampler2D tDepth;
      uniform vec2 uResolution;
      uniform float uNear;
      uniform float uFar;
      uniform float uEdlStrength;
      uniform float uEdlRadius;
      uniform float uBloomStrength;
      varying vec2 vUv;

      float linearizeDepth(float d) {
        float z = d * 2.0 - 1.0;
        return (2.0 * uNear * uFar) / max(1e-5, (uFar + uNear - z * (uFar - uNear)));
      }

      void main() {
        vec4 base = texture2D(tColor, vUv);
        float dCenter = texture2D(tDepth, vUv).r;
        vec2 texel = 1.0 / uResolution;

        // 1. Eye-Dome Lighting (8-direction log-depth gradient) on foreground pixels
        float shade = 1.0;
        if (dCenter < 0.9999 && uEdlStrength > 0.01) {
          float logC = log2(max(1e-4, linearizeDepth(dCenter)));
          float sum = 0.0;
          vec2 dirs[8];
          dirs[0] = vec2( 1.0,  0.0);
          dirs[1] = vec2(-1.0,  0.0);
          dirs[2] = vec2( 0.0,  1.0);
          dirs[3] = vec2( 0.0, -1.0);
          dirs[4] = vec2( 0.707,  0.707);
          dirs[5] = vec2(-0.707,  0.707);
          dirs[6] = vec2( 0.707, -0.707);
          dirs[7] = vec2(-0.707, -0.707);

          for (int i = 0; i < 8; i++) {
            float dn = texture2D(tDepth, vUv + dirs[i] * texel * uEdlRadius).r;
            if (dn < 0.9999) {
              float logN = log2(max(1e-4, linearizeDepth(dn)));
              sum += max(0.0, logC - logN);
            }
          }
          float response = sum / 8.0;
          shade = exp(-response * 115.0 * uEdlStrength);
          shade = clamp(shade, 0.52, 1.0);
        }

        // 2. Dual-ring selective sci-fi luminous holographic bloom
        vec3 bloom = vec3(0.0);
        if (uBloomStrength > 0.01) {
          vec2 bOffsets[12];
          bOffsets[0]  = vec2( 2.0,  0.0);
          bOffsets[1]  = vec2(-2.0,  0.0);
          bOffsets[2]  = vec2( 0.0,  2.0);
          bOffsets[3]  = vec2( 0.0, -2.0);
          bOffsets[4]  = vec2( 3.8,  3.8);
          bOffsets[5]  = vec2(-3.8,  3.8);
          bOffsets[6]  = vec2( 3.8, -3.8);
          bOffsets[7]  = vec2(-3.8, -3.8);
          bOffsets[8]  = vec2( 6.5,  0.0);
          bOffsets[9]  = vec2(-6.5,  0.0);
          bOffsets[10] = vec2( 0.0,  6.5);
          bOffsets[11] = vec2( 0.0, -6.5);
          for (int i = 0; i < 12; i++) {
            vec3 c = texture2D(tColor, vUv + bOffsets[i] * texel).rgb;
            float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
            bloom += c * smoothstep(0.28, 0.92, luma);
          }
          bloom *= (uBloomStrength / 12.0);
        }

        vec3 col = base.rgb * shade + bloom;
        // Clean luminous tone roll-off
        col = col / (vec3(1.0) + col * 0.16);
        gl_FragColor = vec4(col, max(base.a, min(1.0, length(bloom) * 2.4)));
      }
    `
  });

  const quad = new T.Mesh(new T.PlaneGeometry(2, 2), quadMat);
  postScene.add(quad);

  function ensureTarget(w, h) {
    const rw = Math.max(1, Math.floor(w));
    const rh = Math.max(1, Math.floor(h));
    if (target && rw === width && rh === height) return;
    if (target) {
      target.depthTexture?.dispose();
      target.dispose();
    }
    width = rw;
    height = rh;
    const depthTex = new T.DepthTexture(width, height);
    depthTex.type = T.UnsignedIntType;
    target = new T.WebGLRenderTarget(width, height, {
      minFilter: T.LinearFilter,
      magFilter: T.LinearFilter,
      format: T.RGBAFormat,
      depthTexture: depthTex,
      depthBuffer: true
    });
    uniforms.tColor.value = target.texture;
    uniforms.tDepth.value = depthTex;
    uniforms.uResolution.value.set(width, height);
  }

  return {
    setPhotorealistic(isReal) {
      uniforms.uEdlStrength.value = isReal ? 0.80 : 0.72;
      uniforms.uBloomStrength.value = isReal ? 0.10 : 0.78;
    },
    render(scene, camera) {
      const size = renderer.getDrawingBufferSize(new T.Vector2());
      ensureTarget(size.x, size.y);
      uniforms.uNear.value = camera.near;
      uniforms.uFar.value = camera.far;

      // Unbind previous post-pass textures so WebGL never sees a framebuffer feedback loop
      const gl = renderer.getContext();
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, null);
      renderer.state.reset();

      renderer.setRenderTarget(target);
      renderer.clear();
      renderer.render(scene, camera);

      renderer.setRenderTarget(null);
      renderer.render(postScene, postCam);
    },
    dispose() {
      if (target) {
        target.depthTexture?.dispose();
        target.dispose();
      }
      quad.geometry.dispose();
      quadMat.dispose();
    }
  };
}
