import {parsePCD} from './pcd.mjs';
self.onmessage = ({data}) => {
  try {
    const cloud = parsePCD(data);
    const prefix = new TextDecoder().decode(new Uint8Array(data, 0, Math.min(512, data.byteLength)));
    const live = /^# PICO_LIVE ([0-9a-f]{32}) (bag|ros) ([\w/-]+) (\d+)( done)?\n/.exec(prefix);
    if (live) cloud.live = {session: live[1], mode: live[2], frame: live[3], scans: Number(live[4]), finished: !!live[5]};
    const pose = /^# PICO_POSE (.+)$/m.exec(prefix);
    if (cloud.live && pose) {
      const values = pose[1].trim().split(/\s+/).map(Number);
      if (values.length === 7 && values.every(Number.isFinite)) cloud.live.pose = values;
    }
    const transfer = [
      cloud.positions.buffer,
      cloud.normals.buffer,
      cloud.holoGeom.buffer,
      cloud.sourceXYZ.buffer,
      cloud.brightness.buffer
    ];
    if (cloud.colors) transfer.push(cloud.colors.buffer);
    self.postMessage({cloud}, transfer);
  } catch (error) {
    self.postMessage({error: error.message});
  }
};
