#!/usr/bin/env python3
"""Convert a PCD point cloud (RGB or intensity/XYZ) into a compact glTF 2.0 binary mesh (.glb).

Pipeline:
  1. Fast binary/ASCII PCD loader (supports packed rgb/rgba & intensity).
  2. Hybrid KNN PCA normal estimation + subfloor-filled 3D occupancy gradient (-grad occ)
     so floors face +Z and double-sided room walls / building facades face outward into air.
  3. Open3D Screened Poisson surface reconstruction.
  4. Exact KDTree distance-to-cloud trimming (removes Poisson extrapolation bubbles cleanly)
     + tiny floating component removal + quadric decimation for 72-90 Hz WebXR stereo.
  5. Sharp k=3 inverse-distance color & laser-intensity transfer + smooth 3D AO baking.
  6. Exports standard glTF 2.0 `.glb` (Y-up, centered at PCD center) with metadata in `asset.extras`.
"""
import argparse
import json
import struct
import time
from pathlib import Path

import numpy as np
import open3d as o3d
from scipy.ndimage import uniform_filter
from scipy.spatial import cKDTree


def load_pcd(pcd_path: Path):
    raw_bytes = pcd_path.read_bytes()
    marker = b'\nDATA '
    idx = raw_bytes.find(marker)
    if idx >= 0:
        line_end = raw_bytes.find(b'\n', idx + 1)
        header_text = raw_bytes[:line_end].decode('ascii', errors='ignore')
        body = raw_bytes[line_end + 1:]
        meta = {}
        for line in header_text.splitlines():
            parts = line.strip().split()
            if parts and not parts[0].startswith('#'):
                meta[parts[0].upper()] = parts[1:]
        fields = [f.lower() for f in meta.get('FIELDS', meta.get('FIELD', []))]
        sizes = [int(x) for x in meta.get('SIZE', [])]
        counts = [int(x) for x in meta.get('COUNT', ['1'] * len(fields))]
        data_type = meta.get('DATA', [''])[0].lower()
        n_pts = int(meta.get('POINTS', ['0'])[0])

        if data_type == 'binary' and all(s == 4 and c == 1 for s, c in zip(sizes, counts)):
            stride = len(fields)
            total_rows = len(body) // (stride * 4)
            if n_pts > 0:
                total_rows = min(total_rows, n_pts)
            body = body[: total_rows * stride * 4]
            f32 = np.frombuffer(body, dtype='<f4').reshape(-1, stride)
            u32 = np.frombuffer(body, dtype='<u4').reshape(-1, stride)
            ix, iy, iz = fields.index('x'), fields.index('y'), fields.index('z')
            pts = f32[:, [ix, iy, iz]].astype(np.float64)
            finite = np.isfinite(pts).all(axis=1)
            pts = pts[finite]

            rgb = None
            rgb_field = 'rgb' if 'rgb' in fields else ('rgba' if 'rgba' in fields else None)
            if rgb_field is not None:
                packed = u32[finite, fields.index(rgb_field)]
                r = ((packed >> 16) & 0xFF).astype(np.float32) / 255.0
                g = ((packed >> 8) & 0xFF).astype(np.float32) / 255.0
                b = (packed & 0xFF).astype(np.float32) / 255.0
                rgb = np.stack([r, g, b], axis=1)

            if 'intensity' in fields:
                inten = np.nan_to_num(f32[finite, fields.index('intensity')].astype(np.float32), nan=0.5)
            elif rgb is not None:
                inten = (0.2126 * rgb[:, 0] + 0.7152 * rgb[:, 1] + 0.0722 * rgb[:, 2]).astype(np.float32)
            else:
                inten = None
            return pts, rgb, inten

    pcd = o3d.io.read_point_cloud(str(pcd_path))
    pts = np.asarray(pcd.points, dtype=np.float64)
    finite = np.isfinite(pts).all(axis=1)
    pts = pts[finite]
    rgb = np.asarray(pcd.colors, dtype=np.float32)[finite] if pcd.has_colors() else None
    return pts, rgb, None


def hsl_rainbow_palette(t: np.ndarray, inten=None) -> np.ndarray:
    """Rich architectural/terrain height + intensity palette for uncolored LiDAR scans."""
    # Smooth cyan-teal -> emerald -> warm sunlit crest
    low = np.array([0.10, 0.56, 0.68], dtype=np.float32)
    mid = np.array([0.24, 0.84, 0.76], dtype=np.float32)
    high = np.array([0.86, 0.96, 0.78], dtype=np.float32)
    t_c = np.clip(t, 0.0, 1.0)[:, None]
    col = np.where(
        t_c < 0.55,
        low + (mid - low) * (t_c / 0.55),
        mid + (high - mid) * ((t_c - 0.55) / 0.45),
    )
    if inten is not None and inten.max() > inten.min() + 1e-5:
        lo, hi = np.percentile(inten, [3, 97])
        if hi > lo:
            iv = np.clip((inten - lo) / (hi - lo), 0.0, 1.0)
            col = col * (0.78 + 0.34 * np.sqrt(iv)[:, None])
    return np.clip(col, 0.0, 1.0).astype(np.float32)


def write_glb(
    out_path: Path,
    positions_yup: np.ndarray,
    normals_yup: np.ndarray,
    colors_rgba_u8: np.ndarray,
    indices_u32: np.ndarray,
    extras: dict,
):
    """Write standard binary glTF 2.0 (.glb) with POSITION, NORMAL, COLOR_0 (RGBA u8), and indices."""
    pos_b = np.ascontiguousarray(positions_yup, dtype='<f4').tobytes()
    nrm_b = np.ascontiguousarray(normals_yup, dtype='<f4').tobytes()
    col_b = np.ascontiguousarray(colors_rgba_u8, dtype=np.uint8).tobytes()
    idx_b = np.ascontiguousarray(indices_u32, dtype='<u4').tobytes()

    def pad4(b: bytes) -> bytes:
        return b + b'\x00' * ((-len(b)) % 4)

    pos_b_p = pad4(pos_b)
    nrm_b_p = pad4(nrm_b)
    col_b_p = pad4(col_b)
    idx_b_p = pad4(idx_b)

    off_pos = 0
    off_nrm = off_pos + len(pos_b_p)
    off_col = off_nrm + len(nrm_b_p)
    off_idx = off_col + len(col_b_p)
    bin_blob = pos_b_p + nrm_b_p + col_b_p + idx_b_p

    v_count = len(positions_yup)
    i_count = indices_u32.size
    p_min = positions_yup.min(axis=0).tolist()
    p_max = positions_yup.max(axis=0).tolist()

    gltf = {
        'asset': {'version': '2.0', 'generator': 'pico-vr pcd-to-mesh', 'extras': extras},
        'scene': 0,
        'scenes': [{'nodes': [0]}],
        'nodes': [{'name': 'PCDReconstructedMesh', 'mesh': 0}],
        'materials': [
            {
                'name': 'VertexColorSurface',
                'doubleSided': True,
                'pbrMetallicRoughness': {
                    'baseColorFactor': [1.0, 1.0, 1.0, 1.0],
                    'metallicFactor': 0.04,
                    'roughnessFactor': 0.84,
                },
            }
        ],
        'meshes': [
            {
                'name': 'SurfaceMesh',
                'primitives': [
                    {
                        'attributes': {'POSITION': 0, 'NORMAL': 1, 'COLOR_0': 2},
                        'indices': 3,
                        'material': 0,
                        'mode': 4,
                    }
                ],
            }
        ],
        'buffers': [{'byteLength': len(bin_blob)}],
        'bufferViews': [
            {'buffer': 0, 'byteOffset': off_pos, 'byteLength': len(pos_b), 'target': 34962},
            {'buffer': 0, 'byteOffset': off_nrm, 'byteLength': len(nrm_b), 'target': 34962},
            {'buffer': 0, 'byteOffset': off_col, 'byteLength': len(col_b), 'target': 34962},
            {'buffer': 0, 'byteOffset': off_idx, 'byteLength': len(idx_b), 'target': 34963},
        ],
        'accessors': [
            {
                'bufferView': 0,
                'componentType': 5126,
                'count': v_count,
                'type': 'VEC3',
                'min': p_min,
                'max': p_max,
            },
            {'bufferView': 1, 'componentType': 5126, 'count': v_count, 'type': 'VEC3'},
            {
                'bufferView': 2,
                'componentType': 5121,
                'normalized': True,
                'count': v_count,
                'type': 'VEC4',
            },
            {'bufferView': 3, 'componentType': 5125, 'count': i_count, 'type': 'SCALAR'},
        ],
    }

    json_bytes = json.dumps(gltf, separators=(',', ':')).encode('utf-8')
    json_bytes += b' ' * ((-len(json_bytes)) % 4)

    total_len = 12 + 8 + len(json_bytes) + 8 + len(bin_blob)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with open(out_path, 'wb') as f:
        f.write(b'glTF')
        f.write(struct.pack('<II', 2, total_len))
        f.write(struct.pack('<I4s', len(json_bytes), b'JSON'))
        f.write(json_bytes)
        f.write(struct.pack('<I4s', len(bin_blob), b'BIN\x00'))
        f.write(bin_blob)


def convert_pcd_to_mesh(
    pcd_path: Path,
    out_path: Path,
    depth: int = 9,
    target_tris: int = 200000,
    trim_mult: float = 2.6,
    max_input_points: int = 380000,
):
    t0 = time.perf_counter()
    pts, rgb, inten = load_pcd(pcd_path)
    raw_count = len(pts)

    # Full PCD bounding box center (matches viewer/pcd.mjs center & extent exactly!)
    full_min = pts.min(axis=0)
    full_max = pts.max(axis=0)
    pcd_center = 0.5 * (full_min + full_max)
    pcd_extent = full_max - full_min

    #Robust bounds (p0.5..p99.5) to clip extreme LiDAR flyers before Poisson octree allocation
    p_lo = np.percentile(pts, 0.5, axis=0)
    p_hi = np.percentile(pts, 99.5, axis=0)
    span_vec = p_hi - p_lo
    pad = np.maximum(0.5, span_vec * 0.06)
    in_box = np.all((pts >= p_lo - pad) & (pts <= p_hi + pad), axis=1)
    if in_box.sum() > 1000 and in_box.sum() < len(pts):
        pts = pts[in_box]
        if rgb is not None:
            rgb = rgb[in_box]
        if inten is not None:
            inten = inten[in_box]

    # Uniform voxel downsample if very large (e.g. 916k outdoor.pcd)
    if len(pts) > max_input_points:
        span = float(np.max(p_hi - p_lo))
        vox_ds = span / 850.0
        for _ in range(4):
            keys = np.floor((pts - p_lo) / vox_ds).astype(np.int64)
            h = (keys[:, 0] * 73856093) ^ (keys[:, 1] * 19349663) ^ (keys[:, 2] * 83492791)
            _, first_idx, inv = np.unique(h, return_index=True, return_inverse=True)
            if len(first_idx) <= max_input_points:
                break
            vox_ds *= (len(first_idx) / max_input_points) ** 0.42
        counts = np.bincount(inv).astype(np.float64)
        ds_pts = np.column_stack([np.bincount(inv, weights=pts[:, c]) / counts for c in range(3)])
        if rgb is not None:
            ds_rgb = np.column_stack(
                [np.clip(np.bincount(inv, weights=rgb[:, c].astype(np.float64)) / counts, 0, 1) for c in range(3)]
            ).astype(np.float32)
        else:
            ds_rgb = None
        if inten is not None:
            ds_int = (np.bincount(inv, weights=inten.astype(np.float64)) / counts).astype(np.float32)
        else:
            ds_int = None
        pts, rgb, inten = ds_pts, ds_rgb, ds_int

    tree = cKDTree(pts)
    rng = np.random.default_rng(42)
    s_idx = rng.choice(len(pts), min(25000, len(pts)), replace=False)
    dists, _ = tree.query(pts[s_idx], k=min(6, len(pts)), workers=-1)
    med_nn = float(np.median(dists[:, 1:]))

    # Strip isolated single-point laser dust before meshing
    d_all, _ = tree.query(pts, k=min(4, len(pts)), workers=-1)
    inlier = np.median(d_all[:, 1:], axis=1) <= med_nn * 3.0
    if inlier.sum() > 500 and inlier.sum() < len(pts):
        pts = pts[inlier]
        if rgb is not None:
            rgb = rgb[inlier]
        if inten is not None:
            inten = inten[inlier]
        tree = cKDTree(pts)

    pcd = o3d.geometry.PointCloud()
    pcd.points = o3d.utility.Vector3dVector(pts)
    pcd.estimate_normals(o3d.geometry.KDTreeSearchParamHybrid(radius=med_nn * 3.6, max_nn=28))
    nrms = np.asarray(pcd.normals, dtype=np.float64)

    # Subfloor-filled 3D occupancy gradient (-grad occ) -> robust outward/air-facing normal orientation
    g_min = pts.min(0) - med_nn * 4.0
    g_max = pts.max(0) + med_nn * 4.0
    g_span = np.maximum(g_max - g_min, 1e-3)
    vox = float(np.max(g_span) / 176.0)
    dims = np.ceil(g_span / vox).astype(int) + 3
    ijk = np.clip(np.floor((pts - g_min) / vox).astype(int), 1, dims - 2)

    occ = np.zeros(dims, dtype=np.float32)
    occ[ijk[:, 0], ijk[:, 1], ijk[:, 2]] = 1.0

    col_min_z = np.full((dims[0], dims[1]), dims[2], dtype=np.int32)
    np.minimum.at(col_min_z, (ijk[:, 0], ijk[:, 1]), ijk[:, 2])
    zz = np.arange(dims[2])[None, None, :]
    subfloor = (col_min_z < dims[2])[:, :, None] & (zz < col_min_z[:, :, None])
    occ[subfloor] = 1.0

    smooth = uniform_filter(occ, size=5)
    gx, gy, gz = np.gradient(smooth)
    out_vec = -np.column_stack(
        [gx[ijk[:, 0], ijk[:, 1], ijk[:, 2]], gy[ijk[:, 0], ijk[:, 1], ijk[:, 2]], gz[ijk[:, 0], ijk[:, 1], ijk[:, 2]]]
    )
    out_len = np.linalg.norm(out_vec, axis=1)
    dot = np.einsum('ij,ij->i', nrms, out_vec)
    flip = np.where(out_len > 1e-3, dot < 0, nrms[:, 2] < 0)
    nrms[flip] *= -1.0
    pcd.normals = o3d.utility.Vector3dVector(nrms)

    mesh, densities = o3d.geometry.TriangleMesh.create_from_point_cloud_poisson(
        pcd, depth=depth, scale=1.08, linear_fit=True
    )
    dens = np.asarray(densities)
    mv = np.asarray(mesh.vertices)
    vd, _ = tree.query(mv, k=1, workers=-1)
    rm = (vd > med_nn * trim_mult) | (dens < np.quantile(dens, 0.015))
    mesh.remove_vertices_by_mask(rm)
    mesh.remove_degenerate_triangles()
    mesh.remove_unreferenced_vertices()

    if len(mesh.triangles) > 50:
        tri_clusters, cluster_n_tris, _ = mesh.cluster_connected_triangles()
        tri_clusters = np.asarray(tri_clusters)
        cluster_n_tris = np.asarray(cluster_n_tris)
        mesh.remove_triangles_by_mask(cluster_n_tris[tri_clusters] < 20)
        mesh.remove_unreferenced_vertices()

    if len(mesh.triangles) > target_tris:
        mesh = mesh.simplify_quadric_decimation(target_number_of_triangles=target_tris)
        mesh.remove_degenerate_triangles()
        mesh.remove_unreferenced_vertices()

    mesh.compute_vertex_normals()
    mv = np.asarray(mesh.vertices, dtype=np.float64)
    mn = np.asarray(mesh.vertex_normals, dtype=np.float32)
    tris = np.asarray(mesh.triangles, dtype=np.uint32)

    # Sharp k=3 IDW vertex color & intensity transfer from input points
    kd, ki = tree.query(mv, k=min(3, len(pts)), workers=-1)
    if kd.ndim == 1:
        kd = kd[:, None]
        ki = ki[:, None]
    w = 1.0 / np.maximum(kd, med_nn * 0.15) ** 2
    w /= w.sum(axis=1, keepdims=True)

    has_rgb = rgb is not None
    if has_rgb:
        vcol = np.einsum('ij,ijk->ik', w, rgb[ki]).astype(np.float32)
    else:
        z_lo, z_hi = np.percentile(mv[:, 2], [2, 98])
        zt = (mv[:, 2] - z_lo) / max(1e-3, z_hi - z_lo)
        v_int = np.einsum('ij,ij->i', w, inten[ki]).astype(np.float32) if inten is not None else None
        vcol = hsl_rainbow_palette(zt, v_int)

    # Subtle 3D crevice AO stored in alpha channel (and gently multiplied into RGB for standard viewers)
    m_ijk = np.clip(np.floor((mv - g_min) / vox).astype(int), 0, dims - 1)
    local_occ = smooth[m_ijk[:, 0], m_ijk[:, 1], m_ijk[:, 2]]
    ao = np.clip(1.10 - 0.42 * local_occ, 0.62, 1.0).astype(np.float32)
    vcol_baked = np.clip(vcol * (0.86 + 0.18 * ao[:, None]), 0.0, 1.0)

    rgba_u8 = np.empty((len(mv), 4), dtype=np.uint8)
    rgba_u8[:, 0:3] = np.round(vcol_baked * 255.0).astype(np.uint8)
    rgba_u8[:, 3] = np.round(ao * 255.0).astype(np.uint8)

    # Convert PCD Z-up centered at pcd_center -> Three.js Y-up (x - cx, z - cz, cy - y)
    # Note: chirality of (x, z, -y) is det = +1 (proper right-handed rotation around X by -90 deg!),
    # so triangle winding order (v0, v1, v2) is preserved!
    cx, cy, cz = pcd_center
    pos_yup = np.empty((len(mv), 3), dtype=np.float32)
    pos_yup[:, 0] = mv[:, 0] - cx
    pos_yup[:, 1] = mv[:, 2] - cz
    pos_yup[:, 2] = cy - mv[:, 1]

    nrm_yup = np.empty((len(mn), 3), dtype=np.float32)
    nrm_yup[:, 0] = mn[:, 0]
    nrm_yup[:, 1] = mn[:, 2]
    nrm_yup[:, 2] = -mn[:, 1]

    dt_ms = (time.perf_counter() - t0) * 1000.0
    b_min = mv.min(axis=0)
    b_max = mv.max(axis=0)
    extras = {
        'version': 1,
        'source': pcd_path.name,
        'hasRGB': bool(has_rgb),
        'rawPoints': int(raw_count),
        'vertices': int(len(mv)),
        'triangles': int(len(tris)),
        'pcdCenter': [round(float(x), 4) for x in pcd_center],
        'pcdExtent': [round(float(x), 4) for x in pcd_extent],
        'boundsMin': [round(float(x), 4) for x in b_min],
        'boundsMax': [round(float(x), 4) for x in b_max],
        'buildMs': round(dt_ms, 1),
    }
    write_glb(out_path, pos_yup, nrm_yup, rgba_u8, tris, extras)
    mb = out_path.stat().st_size / (1024 * 1024)
    print(
        f"[{pcd_path.name}] {dt_ms:6.0f} ms | {raw_count:,} pts -> {len(mv):,} verts, {len(tris):,} tris "
        f"| {mb:.2f} MB -> {out_path}"
    )


def main():
    parser = argparse.ArgumentParser(description='Reconstruct 3D glTF binary mesh (.glb) from a PCD point cloud.')
    parser.add_argument('input', type=Path)
    parser.add_argument('-o', '--output', type=Path, required=True)
    parser.add_argument('--depth', type=int, default=9)
    parser.add_argument('--target-tris', type=int, default=200000)
    parser.add_argument('--trim-mult', type=float, default=2.6)
    args = parser.parse_args()
    convert_pcd_to_mesh(
        args.input,
        args.output,
        depth=args.depth,
        target_tris=args.target_tris,
        trim_mult=args.trim_mult,
    )


if __name__ == '__main__':
    main()
