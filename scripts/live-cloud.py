#!/usr/bin/env python3
"""Accumulate registered FAST-LIO scans for the local PICO preview server."""
import argparse
from bisect import bisect_right
from collections import deque
import fcntl
import json
import math
import os
from pathlib import Path
import re
import sys
import tempfile
import socketserver
import struct
from http.server import BaseHTTPRequestHandler
import threading
import time
import uuid

import numpy as np


def scan_points(msg):
    """Read XYZ and optional intensity, including PCL padding and organized rows."""
    types = {1: 'i1', 2: 'u1', 3: 'i2', 4: 'u2', 5: 'i4', 6: 'u4', 7: 'f4', 8: 'f8'}
    fields = {f.name: f for f in msg.fields}
    names = ['x', 'y', 'z'] + (['intensity'] if 'intensity' in fields else [])
    formats, offsets = [], []
    for name in names:
        f = fields.get(name)
        if not f or f.count != 1 or f.datatype not in types:
            raise ValueError('无效的 PointCloud2 字段 ' + name)
        formats.append(('>' if msg.is_bigendian else '<') + types[f.datatype])
        offsets.append(f.offset)
    if msg.row_step < msg.width * msg.point_step or len(msg.data) < msg.height * msg.row_step:
        raise ValueError('PointCloud2 行数据不完整')
    dtype = np.dtype(dict(names=names, formats=formats, offsets=offsets, itemsize=msg.point_step))
    data = np.ndarray((msg.height, msg.width), dtype=dtype, buffer=msg.data,
                      strides=(msg.row_step, msg.point_step))
    values = np.empty((data.size, 4), dtype='<f4')
    values[:, 3] = 0
    for column, name in enumerate(names):
        values[:, column] = data[name].ravel()
    return values[np.isfinite(values[:, :3]).all(axis=1)]


def odometry_sample(msg, frame):
    if msg._type != 'nav_msgs/Odometry' or msg.header.frame_id.lstrip('/') != frame:
        return None
    t = msg.header.stamp.to_sec()
    p, q = msg.pose.pose.position, msg.pose.pose.orientation
    values = (p.x, p.y, p.z, q.x, q.y, q.z, q.w)
    if t <= 0 or not all(map(math.isfinite, (t,) + values)):
        return None
    norm = math.hypot(*values[3:])
    if norm < 1e-8 or not math.isfinite(norm):
        return None
    return t, values[:3] + tuple(v / norm for v in values[3:])


def scan_pose(samples, stamps, scan_time):
    # Sample and hold only from the past, in the sensor clock domain.
    index = bisect_right(stamps, scan_time) - 1
    if index >= 0 and scan_time - stamps[index] <= .5:
        return samples[index][1]
    return None


class MapSnapshot:
    def __init__(self, directory, frame, mode, voxel, limit):
        self.directory, self.frame, self.voxel, self.limit = directory, frame, voxel, limit
        self.mode = mode
        self.session = uuid.uuid4().hex
        self.scans = self.saved = 0
        self.cells = {}
        # All grid changes merge whole child cells. offset is in base-voxel units.
        self.offset = np.zeros(3)
        self.factor = 1
        self.lock = threading.Lock()
        self.last_scan_time = 0.
        self.odometry = deque(maxlen=512)

    def read(self, msg):
        if msg.header.frame_id.lstrip('/') != self.frame:
            raise ValueError('需要坐标系 %s，收到 %s' % (self.frame, msg.header.frame_id))
        return scan_points(msg)

    def add(self, msg):
        self.add_points(self.read(msg), msg.header.stamp.to_sec())

    def add_odometry(self, msg):
        sample = odometry_sample(msg, self.frame)
        if sample:
            with self.lock:
                self.odometry.append(sample)

    def add_points(self, points, stamp=0.):
        if not len(points):
            return
        fine_keys = np.floor(points[:, :3].astype(np.float64) / self.voxel)
        with self.lock:
            self.last_scan_time = stamp
            self.scans += 1
            keys = (fine_keys - self.offset) // self.factor
            unique, indices = np.unique(keys, axis=0, return_index=True)
            for key, row in zip(unique, points[indices]):
                cell = tuple(key)
                if cell not in self.cells:
                    self.cells[cell] = (self.scans, row.tobytes())
            while len(self.cells) > self.limit:
                self.merge_cells()

    def merge_cells(self):
        # Anchor the parent lattice at the occupied minimum. Even two samples
        # straddling world zero can merge when the budget is one point.
        keys = np.array(list(self.cells))
        minimum = keys.min(axis=0)
        parents = (keys - minimum) // 2
        merged = {}
        for key, sample in zip(parents, self.cells.values()):
            merged.setdefault(tuple(key), sample)
        self.cells = merged
        self.offset += minimum * self.factor
        self.factor *= 2

    def snapshot(self, finished=False):
        with self.lock:
            scans, count = self.scans, len(self.cells)
            data = b''.join(row for _, row in self.cells.values())
            samples = sorted(self.odometry, key=lambda v: v[0])
            pose = scan_pose(samples, [v[0] for v in samples], self.last_scan_time)
        pose_line = '# PICO_POSE ' + ' '.join(map(str, pose)) + '\n' if pose else ''
        header = ('# PICO_LIVE %s %s %s %d%s\n%sVERSION .7\nFIELDS x y z intensity\n'
                  'SIZE 4 4 4 4\nTYPE F F F F\nCOUNT 1 1 1 1\nWIDTH %d\nHEIGHT 1\n'
                  'POINTS %d\nDATA binary\n' % (self.session, self.mode, self.frame, scans, ' done' if finished else '', pose_line, count, count))
        return scans, header.encode('ascii') + data

    def save(self, finished=False):
        if self.saved == self.scans and not finished:
            return
        scans, data = self.snapshot(finished)
        tmp = self.directory / 'next.pcd'
        with tmp.open('wb') as out:
            out.write(data)
        tmp.replace(self.directory / 'map.pcd')
        self.saved = scans


def scan_interval(record_delta, sensor_delta, previous):
    # A ROS clock can switch between uptime and Unix time during recording.
    if 0 <= record_delta < 86400:
        return record_delta
    if 0 < sensor_delta < 86400:
        return sensor_delta
    return previous


def prepare_recording(args, frame, cache, pcd=None):
    import rosbag
    cloud = MapSnapshot(None, frame, 'bag', args.voxel, args.limit)
    times, scan_stamps, odometry = [], [], []
    previous = first_valid = last_center = None
    last_valid_time = 0.
    skipped = 0
    elapsed, interval = 0., .05
    with rosbag.Bag(args.bag) as bag:
        for topic, msg, stamp in bag.read_messages(topics=[args.topic, args.odom_topic]):
            if topic == args.odom_topic:
                sample = odometry_sample(msg, frame)
                if sample:
                    odometry.append(sample)
                continue
            if msg._type != 'sensor_msgs/PointCloud2':
                raise ValueError('所选话题类型必须是 sensor_msgs/PointCloud2')
            stamps = stamp.to_sec(), msg.header.stamp.to_sec()
            if previous is not None:
                interval = scan_interval(stamps[0] - previous[0], stamps[1] - previous[1], interval)
                elapsed += interval
            previous = stamps
            points = cloud.read(msg)
            if len(points):
                xyz = points[:, :3].astype(np.float64)
                center = np.median(xyz, axis=0) if last_center is None else last_center
                # Registered UAV scans cover a local scene. Allow a kilometre of
                # range plus 100 m/s of travel since the last accepted scan.
                reach = 1000. + 100. * (elapsed - last_valid_time)
                points = points[np.linalg.norm(xyz - center, axis=1) <= reach]
            if not len(points):
                skipped += 1
                continue
            if first_valid is None:
                first_valid = elapsed
            last_center = np.median(points[:, :3].astype(np.float64), axis=0)
            last_valid_time = elapsed
            cloud.add_points(points)
            times.append(elapsed - first_valid)
            scan_stamps.append(stamps[1])
    if not times:
        raise ValueError('记录中没有可用的指定话题点云')
    # Merges kept the first observation of each final voxel in insertion order.
    # Group those representatives by first sighting for a strictly growing replay.
    counts = np.bincount([scan for scan, _ in cloud.cells.values()], minlength=len(times) + 1)
    data = b''.join(row for _, row in cloud.cells.values())
    rows = np.frombuffer(data, dtype='<f4').reshape(-1, 4)
    index = []
    offset = 0
    odometry.sort(key=lambda v: v[0])
    odom_stamps = [sample[0] for sample in odometry]
    for scan, elapsed in enumerate(times, 1):
        size = int(counts[scan]) * 16
        pose_bytes = b''
        if odometry:
            pose = scan_pose(odometry, odom_stamps, scan_stamps[scan - 1])
            pose_bytes = struct.pack('<I7d', 1, *pose) if pose else struct.pack('<I', 0)
        index.append((elapsed, cache.tell(), 8 + len(pose_bytes) + size))
        cache.write(struct.pack('<II', size + 4 + len(pose_bytes), scan))
        cache.write(pose_bytes)
        cache.write(memoryview(data)[offset:offset + size])
        offset += size
    cache.flush()
    if pcd is not None:
        pcd.write(cloud.snapshot(finished=True)[1])
    intensity = rows[:, 3]
    finite = intensity[np.isfinite(intensity)]
    if finite.size >= 20:
        p2, p98 = np.percentile(finite, [2, 98])
        intensity_range = [float(p2), float(p98)] if p98 > p2 else [float(finite.min()), float(finite.max())]
    elif finite.size:
        intensity_range = [float(finite.min()), float(finite.max())]
    else:
        intensity_range = [0, 0]
    header = json.dumps(dict(version=3 if odometry else 2, frame=frame, scans=cloud.scans, skipped=skipped, capacity=len(rows),
                             voxel=cloud.voxel * cloud.factor, min=rows[:, :3].min(axis=0).tolist(),
                             max=rows[:, :3].max(axis=0).tolist(),
                             intensity=intensity_range),
                        allow_nan=False).encode()
    return struct.pack('<I', len(header)) + header, index


def serve_recording(args, directory, frame, cache):
    from io import BytesIO
    output = BytesIO()
    header, index = prepare_recording(args, frame, cache, output)
    final_pcd = output.getvalue()

    class Player(BaseHTTPRequestHandler):
        def do_HEAD(self):
            self.send_response(200)
            if self.path == '/map.pcd':
                self.send_header('Content-Length', str(len(final_pcd)))
                self.send_header('Content-Type', 'application/octet-stream')
            self.end_headers()

        def do_GET(self):
            if self.path == '/map.pcd':
                self.do_HEAD()
                try:
                    self.wfile.write(final_pcd)
                except (BrokenPipeError, ConnectionResetError):
                    pass
                return
            self.send_response(200)
            self.send_header('Content-Type', 'application/octet-stream')
            self.end_headers()
            try:
                self.wfile.write(header)
                start = time.monotonic()
                for elapsed, offset, size in index:
                    time.sleep(max(0, start + elapsed - time.monotonic()))
                    self.wfile.write(os.pread(cache.fileno(), size, offset))
            except (BrokenPipeError, ConnectionResetError):
                pass

        def log_message(self, *unused):
            pass

    class Players(socketserver.ThreadingUnixStreamServer):
        daemon_threads = True

    # bridge.lock gives this process exclusive ownership of this socket name.
    path = directory / 'replay.sock'
    path.unlink(missing_ok=True)
    try:
        with Players(str(path), Player) as server:
            print('飞行记录已就绪。请在观看页面点「播放飞行记录」。', flush=True)
            server.serve_forever()
    finally:
        path.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--topic', default='/cloud_registered')
    parser.add_argument('--odom-topic', default='/Odometry', help='同一固定坐标系的 nav_msgs/Odometry 话题')
    parser.add_argument('--frame', default='world')
    parser.add_argument('--bag', help='按记录时间回放指定话题，无需 ROS master')
    parser.add_argument('--voxel', type=float, default=0.06, help='体素边长，单位米（默认 6 厘米，更清晰还原建筑结构）')
    parser.add_argument('--limit', type=int, default=300000, help='保留的体素数，默认三十万')
    args = parser.parse_args()
    if args.topic == args.odom_topic:
        parser.error('点云与里程计须使用不同的话题')
    frame = args.frame.lstrip('/')
    if not re.fullmatch(r'[A-Za-z0-9_/-]{1,100}', frame):
        parser.error('无效的固定坐标系')
    if not math.isfinite(args.voxel) or args.voxel < .001 or not 1 <= args.limit <= 1000000:
        parser.error('voxel 须至少 0.001 米，limit 须在 1 到 1000000 之间')
    runtime = os.environ.get('XDG_RUNTIME_DIR') or tempfile.gettempdir()
    directory = Path(os.environ.get('PICO_LIVE_DIR') or Path(runtime) / ('pico-vr-%d' % os.getuid()))
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (directory / 'bridge.lock').open('a') as lockfile:
        try:
            fcntl.flock(lockfile, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            parser.exit(1, '已有点云接收进程在运行。\n')
        print('%s · %s → %s' % (args.topic, frame, directory), flush=True)
        if args.bag:
            with tempfile.TemporaryFile() as cache:
                serve_recording(args, directory, frame, cache)
        else:
            cloud = MapSnapshot(directory, frame, 'ros', args.voxel, args.limit)
            import rospy
            from sensor_msgs.msg import PointCloud2
            from nav_msgs.msg import Odometry
            rospy.init_node('pico_cloud_observer', anonymous=True)
            def receive(msg):
                try:
                    cloud.add(msg)
                except ValueError as error:
                    rospy.logwarn_throttle(5, str(error))
            rospy.Subscriber(args.odom_topic, Odometry, cloud.add_odometry, queue_size=10)
            rospy.Subscriber(args.topic, PointCloud2, receive, queue_size=1, buff_size=8 * 1024 * 1024)
            while not rospy.is_shutdown():
                cloud.save()
                time.sleep(1)
            cloud.save()


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        pass
    except (ImportError, OSError, ValueError) as error:
        sys.exit(str(error))
