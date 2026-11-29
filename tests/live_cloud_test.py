"""Run with /usr/bin/python3 tests/live_cloud_test.py (requires NumPy)."""
import importlib.util
from contextlib import nullcontext
from io import BytesIO
from pathlib import Path
import json
import struct
import sys
from unittest.mock import patch
import tempfile
import unittest
from types import SimpleNamespace as Record

path = Path(__file__).resolve().parents[1] / 'scripts' / 'live-cloud.py'
spec = importlib.util.spec_from_file_location('live_cloud', path)
bridge = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bridge)


def scan(xs, frame='world'):
    fields = [Record(name=name, datatype=7, offset=i * 4, count=1)
              for i, name in enumerate(['z', 'x', 'intensity', 'y'])]
    rows = [struct.pack('>ffff', 1, x, 35, -2) + b'row pad!' for x in xs]
    return Record(header=Record(frame_id=frame, stamp=Record(to_sec=lambda: 1.)), height=len(xs), width=1, point_step=16,
                  row_step=24, is_bigendian=True, fields=fields, data=b''.join(rows))


class LiveMapTest(unittest.TestCase):
    def test_organized_endian_padding_and_invalid_points(self):
        points = bridge.scan_points(scan([3., float('nan'), -4.]))
        self.assertEqual(points.tolist(), [[3., -2., 1., 35.], [-4., -2., 1., 35.]])

    def test_divergent_scans_cannot_shrink_valid_map_or_evict_valid_points(self):
        # A large world offset is legitimate. Only relative jumps are suspect.
        origin = 500000
        frames = [[origin, origin + 1, origin + 2, 1e9], [1e9, 1e9], [origin + 3], [-1e9]]
        messages = []
        for i, xs in enumerate(frames):
            msg = scan(xs)
            stamp = Record(to_sec=lambda i=i: i * .05)
            msg.header.stamp = stamp
            msg._type = 'sensor_msgs/PointCloud2'
            messages.append(('/cloud', msg, stamp))
        bag = Record(read_messages=lambda topics: iter(messages))
        args = Record(voxel=.1, limit=4, topic='/cloud', odom_topic='/Odometry', bag='test')
        with patch.dict(sys.modules, rosbag=Record(Bag=lambda _: nullcontext(bag))), tempfile.TemporaryFile() as cache:
            header, index = bridge.prepare_recording(args, 'world', cache)
            meta = json.loads(header[4:])
            self.assertEqual(meta['scans'], 2)
            self.assertEqual(meta['skipped'], 2)
            self.assertEqual(meta['capacity'], 4)
            self.assertEqual(meta['min'][0], origin)
            self.assertEqual(meta['max'][0], origin + 3)
            self.assertAlmostEqual(index[-1][0], .1)

    def test_replay_compaction_sends_each_final_sample_on_first_sighting(self):
        frames = [[-20], [1, 2, 3, 4], [-20], [20]]
        messages = []
        for i, xs in enumerate(frames):
            msg = scan(xs)
            msg._type = 'sensor_msgs/PointCloud2'
            msg.header.stamp = Record(to_sec=lambda i=i: i * .05)
            messages.append(('/cloud', msg, msg.header.stamp))
        bag = Record(read_messages=lambda topics: iter(messages))
        args = Record(voxel=1, limit=3, topic='/cloud', odom_topic='/Odometry', bag='test')
        cache, exported = BytesIO(), BytesIO()
        with patch.dict(sys.modules, rosbag=Record(Bag=lambda _: nullcontext(bag))):
            header, index = bridge.prepare_recording(args, 'world', cache, exported)
        self.assertEqual(json.loads(header[4:])['capacity'], 3)
        combined = bytearray()
        for i, (_, offset, length) in enumerate(index):
            packet = cache.getvalue()[offset:offset + length]
            self.assertEqual(struct.unpack_from('<II', packet), (length - 4, i + 1))
            samples = packet[8:]
            self.assertEqual([r[0] for r in struct.iter_unpack('<ffff', samples)],
                             [[-20], [1], [], [20]][i])
            combined.extend(samples)
        self.assertEqual(combined, exported.getvalue().split(b'DATA binary\n')[1])

    def test_odometry_uses_sensor_stamp_and_matching_world_frame(self):
        msg = Record(_type='nav_msgs/Odometry', header=Record(frame_id='/world', stamp=Record(to_sec=lambda: 1.)),
                     pose=Record(pose=Record(position=Record(x=1, y=2, z=3), orientation=Record(x=0, y=0, z=0, w=2))))
        expected = (1, 2, 3, 0, 0, 0, 1)
        sample = bridge.odometry_sample(msg, 'world')
        self.assertEqual(sample, (1., expected))
        self.assertIsNone(bridge.scan_pose([sample], [1.], .99))
        self.assertEqual(bridge.scan_pose([sample], [1.], 1.2), expected)
        self.assertIsNone(bridge.scan_pose([sample], [1.], 1.51))
        cloud = bridge.MapSnapshot(None, 'world', 'ros', .1, 10)
        cloud.add(scan([0, 1]))
        cloud.add_odometry(msg)
        self.assertIn(b'# PICO_POSE 1 2 3 0.0 0.0 0.0 1.0', cloud.snapshot()[1])
        self.assertIsNone(bridge.odometry_sample(msg, 'map'))
        msg.pose.pose.orientation.w = 0
        self.assertIsNone(bridge.odometry_sample(msg, 'world'))

    def test_clock_switch_keeps_next_scan_playable(self):
        self.assertEqual(bridge.scan_interval(1789098510, .05, .04), .05)
        self.assertEqual(bridge.scan_interval(-1000, -1000, .04), .04)
        self.assertEqual(bridge.scan_interval(.07, 1789098510, .04), .07)
        self.assertEqual(bridge.scan_interval(4, 4, .05), 4)

    def test_budget_merges_neighbors_and_keeps_old_areas(self):
        cloud = bridge.MapSnapshot(None, 'world', 'ros', 1, 3)
        for xs in ([-10], [1, 2], [3, 4, 5, 6], [4, 6, 6]):
            cloud.add(scan(xs))
            self.assertLessEqual(len(cloud.cells), 3)
            self.assertEqual(next(iter(cloud.cells.values()))[0], 1)
        data = cloud.snapshot()[1].split(b'DATA binary\n')[1]
        occupied = [row[0] for row in struct.iter_unpack('<ffff', data)]
        self.assertIn(-10, occupied)
        self.assertTrue(any(x > 0 for x in occupied))

    def test_one_cell_budget_converges_across_world_zero(self):
        cloud = bridge.MapSnapshot(None, 'world', 'ros', .1, 1)
        cloud.add(scan([-.2]))
        cloud.add(scan([.2, 500]))
        self.assertEqual(len(cloud.cells), 1)
        self.assertEqual(next(iter(cloud.cells.values()))[0], 1)

    def test_accumulation_and_replacement(self):
        with tempfile.TemporaryDirectory() as directory:
            folder = Path(directory)
            cloud = bridge.MapSnapshot(folder, 'world', 'bag', 1, 3)
            cloud.add(scan([-.2, -.4, .3]))
            cloud.save()
            with (folder / 'map.pcd').open('rb') as first:
                cloud.add(scan([1.1, 2.1]))
                cloud.save()
                self.assertIn(b'POINTS 2\n', first.read())
            header, binary = (folder / 'map.pcd').read_bytes().split(b'DATA binary\n')
            self.assertIn(b'bag world 2\n', header)
            self.assertIn(b'POINTS 2\n', header)
            self.assertEqual([round(row[0], 1) for row in struct.iter_unpack('<ffff', binary)], [-.2, 1.1])
            with self.assertRaises(ValueError):
                cloud.add(scan([9.], 'body'))
            self.assertEqual(cloud.scans, 2)
            cloud.save(finished=True)
            self.assertIn(b'bag world 2 done\n', (folder / 'map.pcd').read_bytes()[:120])


if __name__ == '__main__':
    unittest.main()
