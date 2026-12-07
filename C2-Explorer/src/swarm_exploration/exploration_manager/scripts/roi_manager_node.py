#!/usr/bin/env python3
"""
Interactive Human-in-the-Loop ROI Manager for C2-Explorer (Phase 2).

Features:
  - Draw priority ROI polygons in RViz with '2D Pose Estimate' (shortcut P,
    recommended - never crashes RViz) or 'Publish Point' (/clicked_point).
  - Multi-ROI sequential queue: drawing a new polygon while one is active
    queues it (blue); it auto-activates when the active ROI finishes.
  - Real-time exploration progress (%) inside each ROI computed from all drones'
    LiDAR scans; auto-marks active ROI DONE (green) and advances to next ROI
    (or resumes global exploration when queue is empty).
  - Commands on /human_roi/cmd (std_msgs/String):
      'confirm' | 'next' (or 'skip') | 'undo' | 'clear'
"""
import math
import threading
import time

import numpy as np
import rospy
from geometry_msgs.msg import (
    Point,
    Point32,
    PointStamped,
    PolygonStamped,
    PoseWithCovarianceStamped,
)
from nav_msgs.msg import Odometry
from sensor_msgs.msg import PointCloud2
from std_msgs.msg import ColorRGBA, String
from visualization_msgs.msg import Marker, MarkerArray


def points_in_polygon_2d(xs, ys, poly):
    """Vectorized ray-casting point-in-polygon for 1D arrays xs, ys."""
    inside = np.zeros(xs.shape, dtype=bool)
    n = len(poly)
    j = n - 1
    for i in range(n):
        xi, yi = poly[i]
        xj, yj = poly[j]
        cond = ((yi > ys) != (yj > ys)) & (
            xs < (xj - xi) * (ys - yi) / ((yj - yi) + 1e-12) + xi
        )
        inside ^= cond
        j = i
    return inside


class RoiItem:
    def __init__(self, roi_id, poly, grid_res):
        self.id = roi_id
        self.poly = list(poly)
        self.state = "queued"  # "active", "queued", "done"
        self.progress_pct = 0.0
        self.last_progress_cells = 0
        self.last_gain_time = time.time()
        self.activated_time = None

        # Precompute integer 2D grid cells (ix, iy) strictly inside this polygon
        xs_v = [p[0] for p in self.poly]
        ys_v = [p[1] for p in self.poly]
        ix_min = int(math.floor(min(xs_v) / grid_res))
        ix_max = int(math.ceil(max(xs_v) / grid_res))
        iy_min = int(math.floor(min(ys_v) / grid_res))
        iy_max = int(math.ceil(max(ys_v) / grid_res))

        gx = (np.arange(ix_min, ix_max + 1, dtype=np.float64) + 0.5) * grid_res
        gy = (np.arange(iy_min, iy_max + 1, dtype=np.float64) + 0.5) * grid_res
        xx, yy = np.meshgrid(gx, gy, indexing="ij")
        mask = points_in_polygon_2d(xx.ravel(), yy.ravel(), self.poly)

        ix_grid, iy_grid = np.meshgrid(
            np.arange(ix_min, ix_max + 1, dtype=np.int64),
            np.arange(iy_min, iy_max + 1, dtype=np.int64),
            indexing="ij",
        )
        ix_in = ix_grid.ravel()[mask]
        iy_in = iy_grid.ravel()[mask]
        # Pack (ix, iy) into 64-bit integer keys
        self.cell_keys = set(
            ((ix_in + 100000) << 24 | (iy_in + 100000)).tolist()
        )
        self.cx = sum(xs_v) / len(xs_v)
        self.cy = sum(ys_v) / len(ys_v)
        if not self.cell_keys:
            cix = int(math.floor(self.cx / grid_res))
            ciy = int(math.floor(self.cy / grid_res))
            self.cell_keys.add(((cix + 100000) << 24) | (ciy + 100000))
        self.total_cells = max(1, len(self.cell_keys))


class RoiManagerNode:
    def __init__(self):
        self.frame_id = rospy.get_param("~frame_id", "world")
        self.vis_z = float(rospy.get_param("~vis_z", 1.8))
        self.min_close_dist = float(rospy.get_param("~min_close_dist", 3.5))
        self.drone_num = int(rospy.get_param("~drone_num", 4))
        self.odom_prefix = rospy.get_param("~odom_prefix", "/lidar_slam/odom")
        self.grid_res = float(rospy.get_param("~grid_res", 1.0))
        self.max_ray_length = float(rospy.get_param("~max_ray_length", 20.0))
        self.completion_thresh = float(rospy.get_param("~completion_thresh", 85.0))
        self.stall_min_pct = float(rospy.get_param("~stall_min_pct", 65.0))
        self.stall_timeout = float(rospy.get_param("~stall_timeout", 10.0))
        self.label_scale = float(rospy.get_param("~label_scale", 3.0))

        self.lock = threading.Lock()
        self.draft_pts = []
        self.rois = []          # list of RoiItem (done + active + queued)
        self.next_roi_id = 1
        self.explored_cells = set()   # global explored 2D cell keys (from SDFMap)

        self.poly_pub = rospy.Publisher(
            "/human_roi/polygon", PolygonStamped, queue_size=1, latch=True
        )
        self.marker_pub = rospy.Publisher(
            "/human_roi/markers", MarkerArray, queue_size=1, latch=True
        )

        self.click_sub = rospy.Subscriber(
            "/clicked_point", PointStamped, self._click_cb, queue_size=10
        )
        self.pose_est_sub = rospy.Subscriber(
            "/initialpose", PoseWithCovarianceStamped, self._pose_est_cb, queue_size=10
        )
        self.cmd_sub = rospy.Subscriber(
            "/human_roi/cmd", String, self._cmd_cb, queue_size=10
        )

        # Subscribe directly to C2-Explorer's true 3D-occluded explored map
        # (virtual_ground = cyan explored free space, occupancy_all = magenta obstacles)
        self.map_subs = []
        for i in range(1, self.drone_num + 1):
            self.map_subs.append(
                rospy.Subscriber(
                    f"/sdf_map/virtual_ground_{i}",
                    PointCloud2,
                    self._map_cloud_cb,
                    queue_size=1,
                )
            )
            self.map_subs.append(
                rospy.Subscriber(
                    f"/sdf_map/occupancy_all_{i}",
                    PointCloud2,
                    self._map_cloud_cb,
                    queue_size=1,
                )
            )

        self.timer = rospy.Timer(rospy.Duration(0.5), self._timer_cb)
        rospy.loginfo(
            "[HumanROI] Ready (queue + true SDFMap progress)! Use RViz '2D Pose Estimate' (shortcut P) "
            "to click >=3 vertices, then click near vertex #1 to add ROI. "
            "Commands on /human_roi/cmd: confirm | next | undo | clear"
        )

    def _map_cloud_cb(self, msg):
        n_pts = msg.width * msg.height
        if n_pts == 0:
            return
        step = msg.point_step
        if step == 12:
            pts = np.frombuffer(msg.data, dtype=np.float32).reshape(n_pts, 3)
        else:
            buf = np.frombuffer(msg.data, dtype=np.uint8).reshape(n_pts, step)
            pts = buf[:, :12].copy().view(np.float32).reshape(n_pts, 3)

        finite = np.isfinite(pts[:, 0]) & np.isfinite(pts[:, 1])
        pts = pts[finite]
        if pts.shape[0] == 0:
            return

        ix = np.floor(pts[:, 0].astype(np.float64) / self.grid_res).astype(np.int64)
        iy = np.floor(pts[:, 1].astype(np.float64) / self.grid_res).astype(np.int64)
        keys = ((ix + 100000) << 24) | (iy + 100000)
        uniq_keys = np.unique(keys).tolist()

        with self.lock:
            self.explored_cells.update(uniq_keys)

    def _close_threshold(self):
        if len(self.draft_pts) < 2:
            return self.min_close_dist
        xs = [p[0] for p in self.draft_pts]
        ys = [p[1] for p in self.draft_pts]
        span = math.hypot(max(xs) - min(xs), max(ys) - min(ys))
        return max(self.min_close_dist, 0.12 * span)

    def _click_cb(self, msg):
        self._handle_point(float(msg.point.x), float(msg.point.y))

    def _pose_est_cb(self, msg):
        self._handle_point(
            float(msg.pose.pose.position.x), float(msg.pose.pose.position.y)
        )

    def _handle_point(self, x, y):
        with self.lock:
            if len(self.draft_pts) >= 3:
                d0 = math.hypot(x - self.draft_pts[0][0], y - self.draft_pts[0][1])
                if d0 <= self._close_threshold():
                    self._enqueue_draft_locked()
                    return

            self.draft_pts.append((x, y))
            rospy.loginfo(
                "[HumanROI] Draft vertex #%d at (%.1f, %.1f)%s",
                len(self.draft_pts), x, y,
                " (click near vertex #1 to close & enqueue)" if len(self.draft_pts) >= 3 else "",
            )
            self._publish_markers_locked()

    def _cmd_cb(self, msg):
        cmd = msg.data.strip().lower()
        with self.lock:
            if cmd == "confirm":
                if len(self.draft_pts) >= 3:
                    self._enqueue_draft_locked()
                else:
                    rospy.logwarn("[HumanROI] Need at least 3 vertices to confirm ROI.")
            elif cmd in ("next", "skip"):
                active = self._get_active_locked()
                if active is not None:
                    active.state = "done"
                    rospy.logwarn("[HumanROI] Skipped ROI #%d (%.1f%%)", active.id, active.progress_pct)
                    self._activate_next_locked()
                    self._publish_markers_locked()
            elif cmd == "undo":
                if self.draft_pts:
                    self.draft_pts.pop()
                    self._publish_markers_locked()
            elif cmd == "clear":
                self.draft_pts = []
                self.rois = []
                self.next_roi_id = 1
                self._publish_polygon_locked([])
                self._publish_markers_locked()
                rospy.logwarn("[HumanROI] Cleared all ROIs; drones resume global exploration.")

    def _get_active_locked(self):
        for r in self.rois:
            if r.state == "active":
                return r
        return None

    def _enqueue_draft_locked(self):
        item = RoiItem(self.next_roi_id, self.draft_pts, self.grid_res)
        self.next_roi_id += 1
        self.draft_pts = []
        self.rois.append(item)

        if self._get_active_locked() is None:
            item.state = "active"
            item.activated_time = time.time()
            item.last_gain_time = time.time()
            self._publish_polygon_locked(item.poly)
            rospy.logwarn(
                "[HumanROI] Activated ROI #%d (%d vertices, %d cells)",
                item.id, len(item.poly), item.total_cells,
            )
        else:
            rospy.logwarn(
                "[HumanROI] Queued ROI #%d (%d vertices, %d cells)",
                item.id, len(item.poly), item.total_cells,
            )
        self._publish_markers_locked()

    def _activate_next_locked(self):
        for r in self.rois:
            if r.state == "queued":
                r.state = "active"
                r.activated_time = time.time()
                r.last_gain_time = time.time()
                self._publish_polygon_locked(r.poly)
                rospy.logwarn("[HumanROI] Auto-activated next ROI #%d!", r.id)
                return
        # Queue empty -> resume global exploration
        self._publish_polygon_locked([])
        rospy.logwarn("[HumanROI] All ROIs completed! Resuming global exploration.")

    def _publish_polygon_locked(self, poly):
        poly_msg = PolygonStamped()
        poly_msg.header.stamp = rospy.Time.now()
        poly_msg.header.frame_id = self.frame_id
        for x, y in poly:
            poly_msg.polygon.points.append(Point32(x=x, y=y, z=self.vis_z))
        self.poly_pub.publish(poly_msg)

    def _timer_cb(self, _event):
        now = time.time()
        with self.lock:
            if not self.draft_pts and not self.rois:
                return

            # Update exploration progress for all non-done ROIs
            for r in self.rois:
                if r.state == "done":
                    continue
                covered = len(r.cell_keys & self.explored_cells)
                r.progress_pct = 100.0 * covered / r.total_cells
                if covered > r.last_progress_cells:
                    r.last_progress_cells = covered
                    r.last_gain_time = now

            # Check active ROI completion
            active = self._get_active_locked()
            if active is not None:
                done_by_thresh = active.progress_pct >= self.completion_thresh
                done_by_stall = (
                    active.progress_pct >= self.stall_min_pct
                    and (now - active.last_gain_time) >= self.stall_timeout
                )
                if done_by_thresh or done_by_stall:
                    active.state = "done"
                    rospy.logwarn(
                        "[HumanROI] ROI #%d COMPLETED (%.1f%%)!",
                        active.id, active.progress_pct,
                    )
                    self._activate_next_locked()

            self._publish_markers_locked()

    def _publish_markers_locked(self):
        arr = MarkerArray()
        now = rospy.Time.now()

        clear_mk = Marker()
        clear_mk.header.frame_id = self.frame_id
        clear_mk.header.stamp = now
        clear_mk.action = Marker.DELETEALL
        arr.markers.append(clear_mk)

        # 1. Draft vertices & outline (cyan, vertex #1 yellow)
        if self.draft_pts:
            pts_mk = Marker()
            pts_mk.header.frame_id = self.frame_id
            pts_mk.header.stamp = now
            pts_mk.ns = "roi_draft_pts"
            pts_mk.id = 1
            pts_mk.type = Marker.SPHERE_LIST
            pts_mk.action = Marker.ADD
            pts_mk.scale.x = pts_mk.scale.y = pts_mk.scale.z = max(0.5, self.label_scale * 0.45)
            pts_mk.pose.orientation.w = 1.0
            for idx, (x, y) in enumerate(self.draft_pts):
                pts_mk.points.append(Point(x=x, y=y, z=self.vis_z))
                if idx == 0:
                    pts_mk.colors.append(ColorRGBA(1.0, 0.9, 0.1, 1.0))
                else:
                    pts_mk.colors.append(ColorRGBA(0.0, 0.85, 1.0, 1.0))
            arr.markers.append(pts_mk)

            if len(self.draft_pts) >= 2:
                line_mk = Marker()
                line_mk.header.frame_id = self.frame_id
                line_mk.header.stamp = now
                line_mk.ns = "roi_draft_line"
                line_mk.id = 2
                line_mk.type = Marker.LINE_STRIP
                line_mk.action = Marker.ADD
                line_mk.scale.x = max(0.2, self.label_scale * 0.18)
                line_mk.color = ColorRGBA(0.0, 0.85, 1.0, 0.95)
                line_mk.pose.orientation.w = 1.0
                for x, y in self.draft_pts:
                    line_mk.points.append(Point(x=x, y=y, z=self.vis_z))
                arr.markers.append(line_mk)

        # 2. All ROIs (active=amber, queued=sky-blue, done=emerald-green)
        for r in self.rois:
            if r.state == "active":
                line_col = ColorRGBA(1.0, 0.55, 0.0, 1.0)
                fill_col = ColorRGBA(1.0, 0.65, 0.0, 0.24)
                txt_col = ColorRGBA(1.0, 0.45, 0.0, 1.0)
                text = f"ROI #{r.id} ({r.progress_pct:.0f}%)"
                line_w = max(0.25, self.label_scale * 0.28)
            elif r.state == "queued":
                line_col = ColorRGBA(0.15, 0.6, 1.0, 0.9)
                fill_col = ColorRGBA(0.15, 0.6, 1.0, 0.14)
                txt_col = ColorRGBA(0.1, 0.55, 0.95, 0.95)
                text = f"QUEUED #{r.id} ({r.progress_pct:.0f}%)"
                line_w = max(0.2, self.label_scale * 0.2)
            else:  # done
                line_col = ColorRGBA(0.15, 0.8, 0.35, 0.65)
                fill_col = ColorRGBA(0.15, 0.8, 0.35, 0.10)
                txt_col = ColorRGBA(0.1, 0.7, 0.3, 0.8)
                text = f"ROI #{r.id} DONE ({r.progress_pct:.0f}%)"
                line_w = max(0.18, self.label_scale * 0.16)

            base_id = 100 * r.id
            outline = Marker()
            outline.header.frame_id = self.frame_id
            outline.header.stamp = now
            outline.ns = "roi_outline"
            outline.id = base_id + 1
            outline.type = Marker.LINE_STRIP
            outline.action = Marker.ADD
            outline.scale.x = line_w
            outline.color = line_col
            outline.pose.orientation.w = 1.0
            for x, y in r.poly + [r.poly[0]]:
                outline.points.append(Point(x=x, y=y, z=self.vis_z))
            arr.markers.append(outline)

            fill = Marker()
            fill.header.frame_id = self.frame_id
            fill.header.stamp = now
            fill.ns = "roi_fill"
            fill.id = base_id + 2
            fill.type = Marker.TRIANGLE_LIST
            fill.action = Marker.ADD
            fill.scale.x = fill.scale.y = fill.scale.z = 1.0
            fill.color = fill_col
            fill.pose.orientation.w = 1.0
            n = len(r.poly)
            c_pt = Point(x=r.cx, y=r.cy, z=self.vis_z - 0.15)
            for i in range(n):
                p1 = r.poly[i]
                p2 = r.poly[(i + 1) % n]
                fill.points.append(c_pt)
                fill.points.append(Point(x=p1[0], y=p1[1], z=self.vis_z - 0.15))
                fill.points.append(Point(x=p2[0], y=p2[1], z=self.vis_z - 0.15))
            arr.markers.append(fill)

            label = Marker()
            label.header.frame_id = self.frame_id
            label.header.stamp = now
            label.ns = "roi_label"
            label.id = base_id + 3
            label.type = Marker.TEXT_VIEW_FACING
            label.action = Marker.ADD
            label.scale.z = self.label_scale
            label.color = txt_col
            label.pose.position = Point(x=r.cx, y=r.cy, z=self.vis_z + self.label_scale * 0.7)
            label.pose.orientation.w = 1.0
            label.text = text
            arr.markers.append(label)

        self.marker_pub.publish(arr)


def main():
    rospy.init_node("roi_manager_node")
    RoiManagerNode()
    rospy.spin()


if __name__ == "__main__":
    main()
