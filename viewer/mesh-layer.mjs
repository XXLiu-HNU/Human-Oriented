import * as T from 'three';

export const MESH_PRESETS = {
  real: {name: '真彩实景面', id: 0},
  elevation: {name: '高程赋色面', id: 1},
  cyber: {name: '全息实体面', id: 2},
  contour: {name: '等高网格面', id: 3}
};
export const MESH_PRESET_ORDER = ['real', 'elevation', 'cyber', 'contour'];

/**
 * Synchronous, zero-dependency parser for binary glTF 2.0 (.glb) meshes generated
 * by `scripts/pcd-to-mesh.py` (or standard single-primitive triangle GLBs).
 */
export function parseGLBMesh(arrayBuffer) {
  const view = new DataView(arrayBuffer);
  if (arrayBuffer.byteLength < 20) throw new Error('Invalid .glb buffer');
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== 'glTF') throw new Error('Unexpected .glb magic: ' + magic);
  const version = view.getUint32(4, true);
  if (version !== 2) throw new Error('Unsupported glTF version: ' + version);

  let offset = 12;
  let gltf = null;
  let binOffset = 0;
  let binLength = 0;

  while (offset + 8 <= arrayBuffer.byteLength) {
    const chunkLen = view.getUint32(offset, true);
    const chunkType = view.getUint32(offset + 4, true);
    const dataStart = offset + 8;
    if (chunkType === 0x4E4F534A) { // 'JSON'
      const jsonText = new TextDecoder().decode(new Uint8Array(arrayBuffer, dataStart, chunkLen));
      gltf = JSON.parse(jsonText);
    } else if (chunkType === 0x004E4942) { // 'BIN\0'
      binOffset = dataStart;
      binLength = chunkLen;
    }
    offset = dataStart + chunkLen;
  }

  if (!gltf || !binOffset || !gltf.meshes?.length) throw new Error('Incomplete .glb mesh');
  const prim = gltf.meshes[0].primitives?.[0];
  if (!prim) throw new Error('No primitive in .glb mesh');

  function readAccessor(accIdx) {
    if (accIdx === undefined || accIdx === null) return null;
    const acc = gltf.accessors[accIdx];
    const bv = gltf.bufferViews[acc.bufferView];
    const byteOff = binOffset + (bv.byteOffset || 0) + (acc.byteOffset || 0);
    const comps = {SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4}[acc.type] || 1;
    const len = acc.count * comps;
    if (byteOff - binOffset > binLength) throw new Error('Accessor out of bounds');
    if (acc.componentType === 5126) return new Float32Array(arrayBuffer, byteOff, len);
    if (acc.componentType === 5125) return new Uint32Array(arrayBuffer, byteOff, len);
    if (acc.componentType === 5123) return new Uint16Array(arrayBuffer, byteOff, len);
    if (acc.componentType === 5121) return new Uint8Array(arrayBuffer, byteOff, len);
    throw new Error('Unsupported accessor componentType: ' + acc.componentType);
  }

  const positions = readAccessor(prim.attributes.POSITION);
  const normals = readAccessor(prim.attributes.NORMAL);
  const colors = readAccessor(prim.attributes.COLOR_0);
  const indices = readAccessor(prim.indices);
  const colorComponents = prim.attributes.COLOR_0 !== undefined
    ? ({VEC3: 3, VEC4: 4}[gltf.accessors[prim.attributes.COLOR_0].type] || 4)
    : 0;
  const meta = gltf.asset?.extras || {};

  return {
    positions,
    normals,
    colors,
    colorComponents,
    indices,
    vertexCount: positions ? positions.length / 3 : 0,
    triangleCount: indices ? indices.length / 3 : (positions ? positions.length / 9 : 0),
    meta
  };
}

/**
 * Fast in-browser 3D Surface-Net / Multi-Plane Tangent Mesher for arbitrary local `.pcd` files
 * opened via「打开 PCD」that do not have an offline prebaked `.glb`.
 */
export function buildSurfaceMeshFromCloud(cloud, gridRes = 116) {
  const count = cloud?.count || 0;
  if (count < 3 || !cloud.positions) return null;
  const pos = cloud.positions;
  const nrm = cloud.normals;
  const bright = cloud.brightness;
  const col = cloud.colors?.length === count * 3 ? cloud.colors : null;

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < count * 3; i += 3) {
    const x = pos[i], y = pos[i + 1], z = pos[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const span = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 1e-3);
  const vox = span / gridRes;
  const invVox = 1 / vox;
  const nx = Math.min(256, Math.ceil((maxX - minX) * invVox) + 2);
  const ny = Math.min(256, Math.ceil((maxY - minY) * invVox) + 2);
  const nz = Math.min(256, Math.ceil((maxZ - minZ) * invVox) + 2);
  const strideY = nz;
  const strideX = ny * nz;

  const cellMap = new Map();
  const sumPos = [];
  const sumNrm = [];
  const sumCol = [];
  const counts = [];

  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    const x = pos[i3], y = pos[i3 + 1], z = pos[i3 + 2];
    const ix = Math.max(0, Math.min(nx - 1, Math.floor((x - minX) * invVox)));
    const iy = Math.max(0, Math.min(ny - 1, Math.floor((y - minY) * invVox)));
    const iz = Math.max(0, Math.min(nz - 1, Math.floor((z - minZ) * invVox)));
    const key = ix * strideX + iy * strideY + iz;

    let vid = cellMap.get(key);
    if (vid === undefined) {
      vid = counts.length;
      cellMap.set(key, vid);
      counts.push(0);
      sumPos.push(0, 0, 0);
      sumNrm.push(0, 0, 0);
      sumCol.push(0, 0, 0);
    }
    counts[vid]++;
    const v3 = vid * 3;
    sumPos[v3] += x; sumPos[v3 + 1] += y; sumPos[v3 + 2] += z;
    if (nrm) {
      sumNrm[v3] += nrm[i3]; sumNrm[v3 + 1] += nrm[i3 + 1]; sumNrm[v3 + 2] += nrm[i3 + 2];
    } else {
      sumNrm[v3 + 1] += 1;
    }
    if (col) {
      sumCol[v3] += col[i3]; sumCol[v3 + 1] += col[i3 + 1]; sumCol[v3 + 2] += col[i3 + 2];
    } else {
      const b = bright ? bright[i] : 0.7;
      const t = Math.max(0, Math.min(1, (y - minY) / Math.max(1e-3, maxY - minY)));
      const r = (26 + 190 * t) * (0.78 + 0.3 * b);
      const g = (145 + 98 * t) * (0.78 + 0.3 * b);
      const bl = (175 + 45 * t) * (0.78 + 0.3 * b);
      sumCol[v3] += r; sumCol[v3 + 1] += g; sumCol[v3 + 2] += bl;
    }
  }

  const vCount = counts.length;
  const outPos = new Float32Array(vCount * 3);
  const outNrm = new Float32Array(vCount * 3);
  const outCol = new Uint8Array(vCount * 4);

  for (let v = 0; v < vCount; v++) {
    const inv = 1 / counts[v];
    const v3 = v * 3, v4 = v * 4;
    outPos[v3] = sumPos[v3] * inv;
    outPos[v3 + 1] = sumPos[v3 + 1] * inv;
    outPos[v3 + 2] = sumPos[v3 + 2] * inv;

    let gx = sumNrm[v3], gy = sumNrm[v3 + 1], gz = sumNrm[v3 + 2];
    const glen = Math.hypot(gx, gy, gz);
    if (glen > 1e-4) { gx /= glen; gy /= glen; gz /= glen; }
    else { gx = 0; gy = 1; gz = 0; }
    outNrm[v3] = gx; outNrm[v3 + 1] = gy; outNrm[v3 + 2] = gz;

    outCol[v4] = Math.min(255, Math.max(0, Math.round(sumCol[v3] * inv)));
    outCol[v4 + 1] = Math.min(255, Math.max(0, Math.round(sumCol[v3 + 1] * inv)));
    outCol[v4 + 2] = Math.min(255, Math.max(0, Math.round(sumCol[v3 + 2] * inv)));
    outCol[v4 + 3] = 235;
  }

  const maxEdgeSq = (vox * 2.55) * (vox * 2.55);
  const tris = [];

  function distSq(a, b) {
    const a3 = a * 3, b3 = b * 3;
    const dx = outPos[a3] - outPos[b3];
    const dy = outPos[a3 + 1] - outPos[b3 + 1];
    const dz = outPos[a3 + 2] - outPos[b3 + 2];
    return dx * dx + dy * dy + dz * dz;
  }

  function emitQuad(v00, v10, v11, v01) {
    if (v00 === undefined || v10 === undefined || v11 === undefined || v01 === undefined) return;
    if (distSq(v00, v10) > maxEdgeSq || distSq(v10, v11) > maxEdgeSq ||
        distSq(v11, v01) > maxEdgeSq || distSq(v01, v00) > maxEdgeSq) return;
    tris.push(v00, v01, v11, v00, v11, v10);
  }

  function findNear(ix, iy, iz, axis) {
    if (ix < 0 || ix >= nx || iy < 0 || iy >= ny || iz < 0 || iz >= nz) return undefined;
    const base = ix * strideX + iy * strideY + iz;
    const exact = cellMap.get(base);
    if (exact !== undefined) return exact;
    if (axis === 1) {
      if (iy + 1 < ny) { const u = cellMap.get(base + strideY); if (u !== undefined) return u; }
      if (iy > 0) { const d = cellMap.get(base - strideY); if (d !== undefined) return d; }
    } else if (axis === 2) {
      if (iz + 1 < nz) { const u = cellMap.get(base + 1); if (u !== undefined) return u; }
      if (iz > 0) { const d = cellMap.get(base - 1); if (d !== undefined) return d; }
    } else {
      if (ix + 1 < nx) { const u = cellMap.get(base + strideX); if (u !== undefined) return u; }
      if (ix > 0) { const d = cellMap.get(base - strideX); if (d !== undefined) return d; }
    }
    return undefined;
  }

  for (const [key, vid] of cellMap.entries()) {
    const ix = Math.floor(key / strideX);
    const rem = key - ix * strideX;
    const iy = Math.floor(rem / strideY);
    const iz = rem - iy * strideY;
    const ax = Math.abs(outNrm[vid * 3]);
    const ay = Math.abs(outNrm[vid * 3 + 1]);
    const az = Math.abs(outNrm[vid * 3 + 2]);

    // Connect along dominant tangent plane(s)
    if (ay >= 0.38) {
      // XZ horizontal/sloped sheet (avoid duplicate quads if iy-1 also occupied)
      if (iy === 0 || !cellMap.has(key - strideY)) {
        emitQuad(vid, findNear(ix + 1, iy, iz, 1), findNear(ix + 1, iy, iz + 1, 1), findNear(ix, iy, iz + 1, 1));
      }
    }
    if (az >= 0.42) {
      if (iz === 0 || !cellMap.has(key - 1)) {
        emitQuad(vid, findNear(ix + 1, iy, iz, 2), findNear(ix + 1, iy + 1, iz, 2), findNear(ix, iy + 1, iz, 2));
      }
    }
    if (ax >= 0.42) {
      if (ix === 0 || !cellMap.has(key - strideX)) {
        emitQuad(vid, findNear(ix, iy + 1, iz, 0), findNear(ix, iy + 1, iz + 1, 0), findNear(ix, iy, iz + 1, 0));
      }
    }
  }

  if (tris.length < 3) return null;
  const indices = new Uint32Array(tris);

  // Recompute smooth vertex normals from generated triangles
  const smoothNrm = new Float32Array(vCount * 3);
  for (let t = 0; t < indices.length; t += 3) {
    const i0 = indices[t] * 3, i1 = indices[t + 1] * 3, i2 = indices[t + 2] * 3;
    const e1x = outPos[i1] - outPos[i0], e1y = outPos[i1 + 1] - outPos[i0 + 1], e1z = outPos[i1 + 2] - outPos[i0 + 2];
    const e2x = outPos[i2] - outPos[i0], e2y = outPos[i2 + 1] - outPos[i0 + 1], e2z = outPos[i2 + 2] - outPos[i0 + 2];
    const fnx = e1y * e2z - e1z * e2y;
    const fny = e1z * e2x - e1x * e2z;
    const fnz = e1x * e2y - e1y * e2x;
    smoothNrm[i0] += fnx; smoothNrm[i0 + 1] += fny; smoothNrm[i0 + 2] += fnz;
    smoothNrm[i1] += fnx; smoothNrm[i1 + 1] += fny; smoothNrm[i1 + 2] += fnz;
    smoothNrm[i2] += fnx; smoothNrm[i2 + 1] += fny; smoothNrm[i2 + 2] += fnz;
  }
  for (let v = 0; v < vCount * 3; v += 3) {
    const len = Math.hypot(smoothNrm[v], smoothNrm[v + 1], smoothNrm[v + 2]);
    if (len > 1e-6) {
      outNrm[v] = smoothNrm[v] / len;
      outNrm[v + 1] = smoothNrm[v + 1] / len;
      outNrm[v + 2] = smoothNrm[v + 2] / len;
    }
  }

  return {
    positions: outPos,
    normals: outNrm,
    colors: outCol,
    colorComponents: 4,
    indices,
    vertexCount: vCount,
    triangleCount: indices.length / 3,
    meta: {hasRGB: !!col, source: 'browser-surface-net', minY, maxY}
  };
}

/**
 * Three.js layer for rendering reconstructed 3D surface meshes in both desktop preview
 * and PICO 4 Ultra WebXR stereo, supporting true-color PBR-like relief shading,
 * elevation rainbow, sci-fi holographic surface styles, and live height slicing.
 */
export function createMeshLayer(parent, initialPreset = 'real') {
  const root = new T.Group();
  root.name = 'ReconstructedMeshRoot';
  root.visible = false;
  parent.add(root);

  let meshObj = null;
  let meta = null;
  let hasRGB = false;
  let visible = false;
  let presetKey = MESH_PRESETS[initialPreset] ? initialPreset : 'real';
  let sliceNorm = 1.05;
  let boundsY = [-1, 1];

  const uniforms = {
    uTime: {value: 0},
    uPreset: {value: MESH_PRESETS[presetKey].id},
    uSliceMax: {value: 1e6},
    uYMin: {value: -1.0},
    uYMax: {value: 1.0},
    uContourStep: {value: 1.5},
    uXrMode: {value: 0.0}
  };

  function applySlice() {
    if (!meshObj) return;
    if (sliceNorm >= 1.0) {
      uniforms.uSliceMax.value = 1e6;
    } else {
      const [y0, y1] = boundsY;
      uniforms.uSliceMax.value = y0 + Math.max(0.05, sliceNorm) * Math.max(0.2, y1 - y0);
    }
  }

  function clearCurrent() {
    if (meshObj) {
      root.remove(meshObj);
      meshObj.geometry.dispose();
      meshObj.material.dispose();
      meshObj = null;
    }
    meta = null;
    hasRGB = false;
    root.visible = false;
  }

  function mountMesh(parsed, scale) {
    clearCurrent();
    if (!parsed || !parsed.vertexCount) return false;
    meta = parsed.meta || {};
    hasRGB = !!meta.hasRGB;

    if (hasRGB) {
      presetKey = 'real';
    } else if (presetKey === 'real') {
      presetKey = 'elevation';
    }
    uniforms.uPreset.value = MESH_PRESETS[presetKey].id;

    const geo = new T.BufferGeometry();
    const posAttr = new T.BufferAttribute(parsed.positions, 3);
    geo.setAttribute('position', posAttr);
    if (parsed.normals) {
      geo.setAttribute('normal', new T.BufferAttribute(parsed.normals, 3));
    } else {
      geo.computeVertexNormals();
    }
    if (parsed.colors) {
      geo.setAttribute('aColor', new T.BufferAttribute(parsed.colors, parsed.colorComponents || 4, true));
    } else {
      const fallback = new Uint8Array(parsed.vertexCount * 4);
      fallback.fill(220);
      geo.setAttribute('aColor', new T.BufferAttribute(fallback, 4, true));
    }
    if (parsed.indices) {
      geo.setIndex(new T.BufferAttribute(parsed.indices, 1));
    }
    geo.computeBoundingBox();
    geo.computeBoundingSphere();

    const yMin = geo.boundingBox.min.y;
    const yMax = geo.boundingBox.max.y;
    boundsY = [yMin, yMax];
    const ySpan = Math.max(0.5, yMax - yMin);
    uniforms.uYMin.value = yMin;
    uniforms.uYMax.value = yMax;
    uniforms.uContourStep.value = Math.max(0.4, Math.min(4.0, ySpan / 10.0));

    const mat = new T.ShaderMaterial({
      glslVersion: T.GLSL3,
      side: T.DoubleSide,
      transparent: false,
      depthWrite: true,
      depthTest: true,
      uniforms,
      vertexShader: /* glsl */ `
        in vec4 aColor;
        out vec3 vLocalPos;
        out vec3 vWorldPos;
        out vec3 vWorldNormal;
        out vec3 vLocalNormal;
        out vec4 vColor;

        void main() {
          vLocalPos = position;
          vLocalNormal = normalize(normal + vec3(0.0, 1e-5, 0.0));
          vColor = aColor;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * vLocalNormal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uPreset;
        uniform float uSliceMax;
        uniform float uYMin;
        uniform float uYMax;
        uniform float uContourStep;
        uniform float uXrMode;

        in vec3 vLocalPos;
        in vec3 vWorldPos;
        in vec3 vWorldNormal;
        in vec3 vLocalNormal;
        in vec4 vColor;

        out vec4 outColor;

        vec3 hslToRgb(float h, float s, float l) {
          vec3 rgb = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
          return l + s * (rgb - 0.5) * (1.0 - abs(2.0 * l - 1.0));
        }

        void main() {
          if (vLocalPos.y > uSliceMax) discard;

          vec3 N = normalize(vWorldNormal);
          vec3 V = normalize(cameraPosition - vWorldPos);
          if (!gl_FrontFacing) N = -N;

          float ao = clamp(vColor.a, 0.45, 1.0);
          float elev = clamp((vLocalPos.y - uYMin) / max(0.2, uYMax - uYMin), 0.0, 1.0);

          // Natural studio + sunlight 3-point lighting so surfaces read clearly from every angle
          vec3 sunDir = normalize(vec3(0.54, 0.80, 0.42));
          vec3 fillDir = normalize(vec3(-0.62, 0.45, -0.52));
          float keyDiff = max(dot(N, sunDir), 0.0);
          float fillDiff = max(dot(N, fillDir), 0.0);
          float skyHemi = 0.5 + 0.5 * clamp(N.y, -1.0, 1.0);
          float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.0);

          vec3 col;
          if (uPreset < 0.5) {
            // 0: 真彩实景面 (True-Color lit architectural/terrain surface)
            float shade = (0.64 + 0.30 * keyDiff + 0.11 * fillDiff + 0.08 * skyHemi) * mix(0.72, 1.04, ao);
            vec3 H = normalize(sunDir + V);
            float spec = pow(max(dot(N, H), 0.0), 28.0) * 0.06;
            col = vColor.rgb * shade + vec3(spec);
            col *= (1.0 + 0.05 * uXrMode);
          } else if (uPreset < 1.5) {
            // 1: 高程赋色面 (Elevation rainbow + relief shading)
            vec3 base = hslToRgb((1.0 - elev) * 0.68, 0.82, 0.52);
            float shade = (0.58 + 0.36 * keyDiff + 0.14 * fillDiff + 0.10 * skyHemi) * mix(0.66, 1.05, ao);
            col = base * shade + vec3(0.18, 0.42, 0.46) * fresnel * 0.22;
          } else if (uPreset < 2.5) {
            // 2: 全息实体面 (Sci-Fi dark-teal solid hologram + rim + contours)
            vec3 low = vec3(0.05, 0.30, 0.42);
            vec3 mid = vec3(0.12, 0.66, 0.72);
            vec3 high = vec3(0.56, 0.96, 0.88);
            vec3 base = elev < 0.55 ? mix(low, mid, elev / 0.55) : mix(mid, high, (elev - 0.55) / 0.45);
            float shade = (0.52 + 0.38 * keyDiff + 0.14 * skyHemi) * mix(0.65, 1.04, ao);
            float cPhase = fract(vLocalPos.y / uContourStep);
            float cLine = smoothstep(0.06, 0.0, min(cPhase, 1.0 - cPhase));
            col = base * shade + vec3(0.32, 0.96, 0.88) * (fresnel * 0.42 + cLine * 0.24);
          } else {
            // 3: 等高网格面 (True/base color + crisp metric contour & grid lines)
            vec3 base = mix(vColor.rgb, hslToRgb((1.0 - elev) * 0.64, 0.75, 0.52), 0.18);
            float shade = (0.62 + 0.32 * keyDiff + 0.10 * fillDiff + 0.08 * skyHemi) * mix(0.70, 1.04, ao);
            float cPhase = fract(vLocalPos.y / uContourStep);
            float cLine = smoothstep(0.045, 0.0, min(cPhase, 1.0 - cPhase));
            col = mix(base * shade, vec3(0.52, 0.99, 0.90), cLine * 0.48);
          }

          // Glowing cutaway cross-section rim when height slice is active
          if (uSliceMax < 1e5) {
            float cutRim = smoothstep(uSliceMax - (uYMax - uYMin) * 0.025, uSliceMax, vLocalPos.y);
            col = mix(col, vec3(0.98, 0.92, 0.68), cutRim * 0.82);
          }

          // Gentle highlight rolloff for WebXR comfort
          float peak = max(col.r, max(col.g, col.b));
          if (peak > 0.86) {
            float rolled = 0.86 + 0.13 * (1.0 - exp(-(peak - 0.86) * 2.2));
            col *= rolled / peak;
          }

          outColor = vec4(col, 1.0);
        }
      `
    });

    meshObj = new T.Mesh(geo, mat);
    meshObj.name = 'ReconstructedSurfaceMesh';
    meshObj.scale.setScalar(scale);
    root.add(meshObj);
    applySlice();
    root.visible = visible;
    return true;
  }

  return {
    get hasModel() { return !!meshObj; },
    get hasRGB() { return hasRGB; },
    get preset() { return presetKey; },
    get presetName() { return MESH_PRESETS[presetKey].name; },
    get meta() { return meta; },
    get triangleCount() { return meshObj ? (meshObj.geometry.index ? meshObj.geometry.index.count / 3 : 0) : 0; },
    clear: clearCurrent,
    setFromGLB(parsed, center, scale) {
      // Shift if GLB pcdCenter differs slightly from runtime PCD center
      if (parsed?.meta?.pcdCenter && center && parsed.positions) {
        const dx = (parsed.meta.pcdCenter[0] || 0) - (center[0] || 0);
        const dy = (parsed.meta.pcdCenter[2] || 0) - (center[2] || 0);
        const dz = (center[1] || 0) - (parsed.meta.pcdCenter[1] || 0);
        if (Math.hypot(dx, dy, dz) > 1e-4) {
          const shifted = new Float32Array(parsed.positions.length);
          for (let i = 0; i < shifted.length; i += 3) {
            shifted[i] = parsed.positions[i] + dx;
            shifted[i + 1] = parsed.positions[i + 1] + dy;
            shifted[i + 2] = parsed.positions[i + 2] + dz;
          }
          parsed = {...parsed, positions: shifted};
        }
      }
      return mountMesh(parsed, scale);
    },
    setFromCloud(cloud, scale) {
      const built = buildSurfaceMeshFromCloud(cloud);
      if (!built) {
        clearCurrent();
        return false;
      }
      return mountMesh(built, scale);
    },
    setVisible(v) {
      visible = !!v;
      root.visible = visible && !!meshObj;
    },
    setPreset(key) {
      if (!MESH_PRESETS[key]) return;
      if (key === 'real' && !hasRGB) return;
      presetKey = key;
      uniforms.uPreset.value = MESH_PRESETS[key].id;
    },
    setSliceMax(normMax) {
      sliceNorm = normMax;
      applySlice();
    },
    update(isXR, dt) {
      if (!meshObj || !root.visible) return;
      uniforms.uTime.value += dt;
      uniforms.uXrMode.value = isXR ? 1.0 : 0.0;
    }
  };
}
