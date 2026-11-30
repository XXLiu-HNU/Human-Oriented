#!/usr/bin/env python3
"""Precompute rich per-point geometric & perceptual attributes for Sci-Fi Holographic Point Cloud rendering.

Reads any binary/ASCII PCD (e.g. outdoor.pcd with 916k pts) and outputs a compact binary `.hcloud` file
containing uniform-density points with:
  - position (x, y, z in PCD Z-up)
  - smooth PCA surface normal (nx, ny, nz)
  - point-level ambient occlusion (ao in 0..1)
  - normalized laser reflectance (intensity in 0..1)
  - local geometric scatter / foliage-ness (scatter in 0..1)
  - adaptive local point spacing (radius in meters)

Binary `.hcloud` layout (little-endian):
  - 4 bytes magic: b'HCLD'
  - uint32 header_json_len
  - UTF-8 JSON header (padded to 4-byte alignment)
  - interleaved Float32 payload: 10 floats per point
    [x, y, z, nx, ny, nz, ao, intensity, scatter, radius]
"""
import argparse
import json
import struct
import time
from pathlib import Path

import numpy as np
import open3d as o3d
from scipy.spatial import cKDTree


def read_pcd_with_intensity(pcd_path: Path):
    """Fast reader preserving x, y, z, optional intensity, and optional packed rgb/rgba from binary/ASCII PCD."""
    raw_bytes = pcd_path.read_bytes()
    marker = b'\nDATA '
    idx = raw_bytes.find(marker)
    if idx < 0:
        raise ValueError('Invalid PCD header')
    line_end = raw_bytes.find(b'\n', idx + 1)
    header_text = raw_bytes[:line_end].decode('ascii', errors='ignore')
    body = raw_bytes[line_end + 1:]

    meta = {}
    for line in header_text.splitlines():
        parts = line.strip().split()
        if not parts or parts[0].startswith('#'):
            continue
        meta[parts[0].upper()] = parts[1:]

    fields = [f.lower() for f in meta.get('FIELDS', meta.get('FIELD', []))]
    sizes = [int(x) for x in meta.get('SIZE', [])]
    types = [t.upper() for t in meta.get('TYPE', [])]
    counts = [int(x) for x in meta.get('COUNT', ['1'] * len(fields))]
    data_type = meta.get('DATA', [''])[0].lower()

    if data_type == 'binary' and all(s == 4 and c == 1 for s, c in zip(sizes, counts)):
        stride = len(fields)
        f32 = np.frombuffer(body, dtype='<f4').reshape(-1, stride)
        u32 = np.frombuffer(body, dtype='<u4').reshape(-1, stride)
        ix, iy, iz = fields.index('x'), fields.index('y'), fields.index('z')
        pts = f32[:, [ix, iy, iz]].astype(np.float64)
        finite = np.isfinite(pts).all(axis=1)
        pts = pts[finite]

        rgb = None
        rgb_field = 'rgb' if 'rgb' in fields else ('rgba' if 'rgba' in fields else None)
        if rgb_field is not None:
            packed_c = u32[finite, fields.index(rgb_field)]
            r = ((packed_c >> 16) & 0xFF).astype(np.float32) / 255.0
            g = ((packed_c >> 8) & 0xFF).astype(np.float32) / 255.0
            b = (packed_c & 0xFF).astype(np.float32) / 255.0
            rgb = np.stack([r, g, b], axis=1)

        if 'intensity' in fields:
            inten = np.nan_to_num(f32[finite, fields.index('intensity')].astype(np.float32), nan=0.5)
        elif rgb is not None:
            inten = (0.2126 * rgb[:, 0] + 0.7152 * rgb[:, 1] + 0.0722 * rgb[:, 2]).astype(np.float32)
        else:
            inten = np.full(len(pts), 0.5, dtype=np.float32)
        return pts, inten, rgb

    # Fallback via Open3D for any other PCD layout
    pcd = o3d.io.read_point_cloud(str(pcd_path))
    pts = np.asarray(pcd.points, dtype=np.float64)
    finite = np.isfinite(pts).all(axis=1)
    pts = pts[finite]
    rgb = np.asarray(pcd.colors, dtype=np.float32)[finite] if pcd.has_colors() else None
    if rgb is not None:
        inten = (0.2126 * rgb[:, 0] + 0.7152 * rgb[:, 1] + 0.0722 * rgb[:, 2]).astype(np.float32)
    else:
        inten = np.full(len(pts), 0.5, dtype=np.float32)
    return pts, inten, rgb


def build_holo_cloud(pcd_path: Path, out_path: Path, target_points: int = 260000):
    t0 = time.perf_counter()
    pts, inten, rgb = read_pcd_with_intensity(pcd_path)
    raw_count = len(pts)

    # Robust bounds (p0.5..p99.5) to compute scale-adaptive voxel resolution
    p_lo = np.percentile(pts, 0.5, axis=0)
    p_hi = np.percentile(pts, 99.5, axis=0)
    span = float(np.max(p_hi - p_lo))

    # Voxel-grid average (preserving intensity & RGB accurately) so density is uniform and PICO-friendly
    voxel = max(0.005, span / 950.0)
    if raw_count > target_points:
        for _ in range(5):
            keys = np.floor((pts - p_lo) / voxel).astype(np.int64)
            h = (keys[:, 0] * 73856093) ^ (keys[:, 1] * 19349663) ^ (keys[:, 2] * 83492791)
            _, first_idx, inv = np.unique(h, return_index=True, return_inverse=True)
            n_vox = len(first_idx)
            if abs(n_vox - target_points) / target_points < 0.18 or n_vox <= target_points:
                break
            voxel *= (n_vox / target_points) ** 0.42
        counts = np.bincount(inv).astype(np.float64)
        ds_pts = np.empty((len(counts), 3), dtype=np.float64)
        for c in range(3):
            ds_pts[:, c] = np.bincount(inv, weights=pts[:, c]) / counts
        ds_int = (np.bincount(inv, weights=inten.astype(np.float64)) / counts).astype(np.float32)
        if rgb is not None:
            ds_rgb = np.empty((len(counts), 3), dtype=np.float32)
            for c in range(3):
                ds_rgb[:, c] = np.clip(np.bincount(inv, weights=rgb[:, c].astype(np.float64)) / counts, 0.0, 1.0)
        else:
            ds_rgb = None
    else:
        ds_pts = pts
        ds_int = inten
        ds_rgb = rgb

    n = len(ds_pts)
    # Normalize intensity using robust p2..p98 percentile + subtle sqrt lift for dark asphalt detail
    if ds_int.max() > ds_int.min() + 1e-5:
        i_lo, i_hi = np.percentile(ds_int, [2, 98])
        if i_hi > i_lo:
            norm_int = np.clip((ds_int - i_lo) / (i_hi - i_lo), 0.0, 1.0)
            norm_int = np.power(norm_int, 0.72).astype(np.float32)
        else:
            norm_int = np.full(n, 0.65, dtype=np.float32)
    else:
        norm_int = np.full(n, 0.65, dtype=np.float32)

    # Fast vectorized KNN (k=14) for PCA normals, geometric scatter, adaptive radius, and local sky-AO
    tree = cKDTree(ds_pts)
    k = min(14, n)
    dists, idxs = tree.query(ds_pts, k=k, workers=-1)

    # Adaptive local spacing = median of 2nd..6th nearest neighbors
    radius = np.median(dists[:, 1:min(6, k)], axis=1).astype(np.float32)
    rad_med = float(np.median(radius))

    # Remove isolated stray floating outlier points (prevents ugly floating bubbles in mid-air)
    inlier_mask = radius <= rad_med * 2.6
    if inlier_mask.sum() > 1000 and inlier_mask.sum() < n:
        ds_pts = ds_pts[inlier_mask]
        norm_int = norm_int[inlier_mask]
        if ds_rgb is not None:
            ds_rgb = ds_rgb[inlier_mask]
        n = len(ds_pts)
        tree = cKDTree(ds_pts)
        dists, idxs = tree.query(ds_pts, k=min(14, n), workers=-1)
        radius = np.median(dists[:, 1:min(6, k)], axis=1).astype(np.float32)
        rad_med = float(np.median(radius))

    radius = np.clip(radius, rad_med * 0.72, rad_med * 1.28)

    # Batched covariance -> normals + scatter + local hemisphere AO
    normals = np.empty((n, 3), dtype=np.float32)
    scatter = np.empty(n, dtype=np.float32)
    ao_local = np.empty(n, dtype=np.float32)

    batch = 32768
    for s in range(0, n, batch):
        e = min(n, s + batch)
        nb = ds_pts[idxs[s:e]]  # (B, k, 3)
        center = nb.mean(axis=1, keepdims=True)
        diff = nb - center  # (B, k, 3)
        cov = np.einsum('bki,bkj->bij', diff, diff) / k
        evals, evecs = np.linalg.eigh(cov)  # ascending eigenvalues: l0 <= l1 <= l2
        evals = np.maximum(evals, 1e-10)
        nrm = evecs[:, :, 0]  # smallest eigenvector = surface normal
        # Orient upward when largely horizontal, else consistent outward bias
        flip = (nrm[:, 2] < 0) & (np.abs(nrm[:, 2]) >= 0.25)
        nrm[flip] *= -1.0
        normals[s:e] = nrm.astype(np.float32)

        # Scatter / isotropy = 3 * l0 / (l0 + l1 + l2): ~0 for planar walls/roads, ~0.4-1.0 for trees/foliage
        sc = (3.0 * evals[:, 0]) / (evals[:, 0] + evals[:, 1] + evals[:, 2])
        scatter[s:e] = np.clip(sc, 0.0, 1.0).astype(np.float32)

        # Local AO: fraction of neighbors significantly above the point along +Z (crevices/under-canopies darken)
        rel = nb[:, 1:, :] - ds_pts[s:e, None, :]
        rel_len = np.maximum(np.linalg.norm(rel, axis=2), 1e-5)
        up_cos = rel[:, :, 2] / rel_len  # +1 if neighbor is directly overhead
        occl = np.clip(up_cos, 0.0, 1.0).mean(axis=1)
        ao_local[s:e] = np.clip(1.0 - occl * 1.15, 0.22, 1.0).astype(np.float32)

    #Macro sky-visibility AO cell adaptive to scene scale
    cell = max(0.06, span / 240.0)
    gx = np.floor((ds_pts[:, 0] - p_lo[0]) / cell).astype(np.int32)
    gy = np.floor((ds_pts[:, 1] - p_lo[1]) / cell).astype(np.int32)
    gx = np.maximum(0, gx)
    gy = np.maximum(0, gy)
    nx_g = int(gx.max()) + 1
    ny_g = int(gy.max()) + 1
    g_idx = gx * ny_g + gy
    col_max_z = np.full(nx_g * ny_g, -1e9, dtype=np.float64)
    np.maximum.at(col_max_z, g_idx, ds_pts[:, 2])
    above_delta = np.maximum(0.0, col_max_z[g_idx] - ds_pts[:, 2])
    ao_macro = np.exp(-above_delta / max(0.35, (p_hi[2] - p_lo[2]) * 0.28)).astype(np.float32)
    ao_macro = np.clip(0.42 + 0.58 * ao_macro, 0.35, 1.0)

    ao = np.clip(0.55 * ao_local + 0.45 * ao_macro, 0.24, 1.0).astype(np.float32)

    has_rgb = ds_rgb is not None
    stride_floats = 13 if has_rgb else 10
    packed = np.empty((n, stride_floats), dtype=np.float32)
    packed[:, 0:3] = ds_pts.astype(np.float32)
    packed[:, 3:6] = normals
    packed[:, 6] = ao
    packed[:, 7] = norm_int
    packed[:, 8] = scatter
    packed[:, 9] = radius
    if has_rgb:
        packed[:, 10:13] = ds_rgb

    raw_min = ds_pts.min(axis=0)
    raw_max = ds_pts.max(axis=0)
    center = 0.5 * (raw_min + raw_max)
    extent = raw_max - raw_min

    dt_ms = (time.perf_counter() - t0) * 1000.0
    header = {
        'version': 1,
        'coordSystem': 'pcd-z-up',
        'source': pcd_path.name,
        'rawPoints': int(raw_count),
        'count': int(n),
        'strideFloats': stride_floats,
        'hasRGB': has_rgb,
        'voxelSize': round(float(voxel), 4),
        'medianSpacing': round(rad_med, 4),
        'center': [round(float(x), 4) for x in center],
        'extent': [round(float(x), 4) for x in extent],
        'boundsMin': [round(float(x), 4) for x in p_lo],
        'boundsMax': [round(float(x), 4) for x in p_hi],
        'buildMs': round(dt_ms, 1),
    }
    hdr_bytes = json.dumps(header, separators=(',', ':')).encode('utf-8')
    pad = (-len(hdr_bytes)) % 4
    hdr_bytes += b' ' * pad

    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, 'wb') as f:
        f.write(b'HCLD')
        f.write(struct.pack('<I', len(hdr_bytes)))
        f.write(hdr_bytes)
        f.write(np.ascontiguousarray(packed, dtype='<f4').tobytes())

    mb = out_path.stat().st_size / (1024 * 1024)
    print(
        f"[{pcd_path.name}] {dt_ms:6.0f} ms | {raw_count:,} -> {n:,} pts (voxel={voxel:.3f}m, med_nn={rad_med:.3f}m) "
        f"| {mb:.2f} MB -> {out_path}"
    )


def main():
    parser = argparse.ArgumentParser(description='Preprocess PCD into Sci-Fi Holographic Point Cloud (.hcloud).')
    parser.add_argument('input', type=Path)
    parser.add_argument('-o', '--output', type=Path, required=True)
    parser.add_argument('--target-points', type=int, default=260000)
    args = parser.parse_args()
    build_holo_cloud(args.input, args.output, target_points=args.target_points)


if __name__ == '__main__':
    main()
