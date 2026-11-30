import {createServer, request} from 'node:http';
import {createReadStream} from 'node:fs';
import {stat, open} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';

const routes = new Map(Object.entries({
  '/': 'viewer/index.html',
  '/lib/three.module.js': 'node_modules/three/build/three.module.js',
  '/lib/three.core.js': 'node_modules/three/build/three.core.js',
  '/lib/OrbitControls.js': 'node_modules/three/examples/jsm/controls/OrbitControls.js',
  '/addons/loaders/GLTFLoader.js': 'node_modules/three/examples/jsm/loaders/GLTFLoader.js',
  '/addons/utils/BufferGeometryUtils.js': 'node_modules/three/examples/jsm/utils/BufferGeometryUtils.js',
  '/models/yunque-M-lite.glb': 'viewer/models/yunque-M-lite.glb',
  '/maps/field-20261127.pcd': 'maps/field-20261127.pcd',
  '/maps/field-20261127.glb': 'maps/field-20261127.glb',
  '/maps/replay-bag.pcd': 'maps/replay-bag.pcd',
  '/maps/replay-bag.hcloud': 'maps/replay-bag.hcloud',
  '/maps/replay-bag.glb': 'maps/replay-bag.glb',
  '/maps/outdoor.pcd': 'outdoor.pcd',
  '/maps/outdoor.hcloud': 'maps/outdoor.hcloud',
  '/maps/outdoor.glb': 'maps/outdoor.glb',
  '/maps/park-rgb.pcd': 'maps/park-rgb.pcd',
  '/maps/park-rgb.hcloud': 'maps/park-rgb.hcloud',
  '/maps/park-rgb.glb': 'maps/park-rgb.glb',
  '/maps/forest-rgb.pcd': 'maps/forest-rgb.pcd',
  '/maps/forest-rgb.hcloud': 'maps/forest-rgb.hcloud',
  '/maps/forest-rgb.glb': 'maps/forest-rgb.glb',
  '/maps/indoor-rgb.pcd': 'maps/indoor-rgb.pcd',
  '/maps/indoor-rgb.hcloud': 'maps/indoor-rgb.hcloud',
  '/maps/indoor-rgb.glb': 'maps/indoor-rgb.glb'
}));
for (const path of ['main.mjs','worker.mjs','pcd.mjs','manipulation.mjs','xr-input.mjs','xr-ui.mjs','palm.mjs','lesson.mjs','audio.mjs','sandtable.mjs','holo-cloud.mjs','mesh-layer.mjs','live.mjs','replay-map.mjs','drone.mjs','style.css']) routes.set('/' + path, 'viewer/' + path);
const mime = {glb: 'model/gltf-binary', hcloud: 'application/octet-stream', html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css', json: 'application/json; charset=utf-8'};
const port = Number(process.env.PORT || 8765);
const liveDir = process.env.PICO_LIVE_DIR || join(process.env.XDG_RUNTIME_DIR || tmpdir(), 'pico-vr-' + (process.getuid?.() ?? 'user'));
async function liveSnapshot(req, res) {
  let file;
  try {
    file = await open(join(liveDir, 'map.pcd'), 'r');
    // The publisher atomically replaces the file. Stat and stream the same inode.
    const stat = await file.stat({bigint: true});
    const etag = '"' + stat.ino + '-' + stat.mtimeNs + '"';
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('ETag', etag);
    res.setHeader('X-Map-Age', Math.max(0, Date.now() - Number(stat.mtimeMs)));
    if (req.headers['if-none-match'] === etag) return res.writeHead(304).end();
    res.setHeader('Content-Length', String(stat.size));
    res.setHeader('Content-Type', 'application/octet-stream');
    if (req.method === 'HEAD' || res.destroyed) return res.end();
    const stream = file.createReadStream();
    file = null; // The stream now owns the descriptor.
    res.once('close', () => stream.destroy());
    stream.on('error', () => res.destroy()).pipe(res);
  } catch (error) {
    if (!res.headersSent) res.writeHead(error.code === 'ENOENT' ? 204 : 500, {'Cache-Control': 'no-store'});
    res.end();
  } finally {
    await file?.close();
  }
}
function replay(req, res, download) {
  const source = request({socketPath: join(liveDir, 'replay.sock'), method: req.method, path: download ? '/map.pcd' : '/', agent: false}, stream => {
    if (download && !stream.headers['content-length']) {
      stream.destroy();
      res.writeHead(503, {'Cache-Control': 'no-store'}).end();
      return;
    }
    res.writeHead(stream.statusCode, {'Cache-Control': 'no-store', 'X-Replay': 'ready',
      'Content-Type': 'application/octet-stream',
      ...(req.method === 'HEAD' && !download ? {'Content-Length': '0'} : {}),
      ...(download ? {'Content-Disposition': 'attachment; filename="accumulated-map.pcd"',
        'Content-Length': stream.headers['content-length']} : {})});
    if (req.method === 'HEAD') {
      stream.destroy();
      res.end();
      return;
    }
    stream.on('error', () => res.destroy()).pipe(res);
  });
  res.once('close', () => source.destroy());
  source.on('error', () => {
    if (res.headersSent) res.destroy();
    else if (!res.destroyed) res.writeHead(req.method === 'HEAD' ? 204 : 503, {'Cache-Control': 'no-store'}).end();
  });
  source.end();
}
const server = createServer(async (req, res) => {
  const url = req.url.split('?')[0];
  if (['/replay', '/replay/map.pcd'].includes(url) && ['GET','HEAD'].includes(req.method)) {
    return replay(req, res, url === '/replay/map.pcd');
  }
  if (url === '/live/map.pcd' && ['GET','HEAD'].includes(req.method)) return liveSnapshot(req, res);
  const path = routes.get(url);
  if (!path || !['GET','HEAD'].includes(req.method)) {
    res.writeHead(404).end();
    return;
  }
  const file = fileURLToPath(new URL(path, import.meta.url));
  try {
    const {size} = await stat(file);
    res.writeHead(200, {'Content-Type': mime[path.split('.').pop()] || 'application/octet-stream',
      'Content-Length': size, 'Cache-Control': 'no-cache'});
    if (req.method === 'HEAD') res.end();
    else {
      const stream = createReadStream(file);
      res.once('close', () => stream.destroy());
      stream.on('error', () => res.destroy()).pipe(res);
    }
  } catch {
    res.writeHead(404).end();
  }
});
server.listen(port, '127.0.0.1', () => console.log('点云沙盘  http://localhost:' + port));
