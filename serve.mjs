import {createServer} from 'node:http';
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';

const routes = new Map(Object.entries({
  '/': 'viewer/index.html',
  '/lib/three.module.js': 'node_modules/three/build/three.module.js',
  '/lib/three.core.js': 'node_modules/three/build/three.core.js',
  '/lib/OrbitControls.js': 'node_modules/three/examples/jsm/controls/OrbitControls.js',
  '/maps/field-20261127.pcd': 'maps/field-20261127.pcd'
}));
for (const path of ['main.mjs','worker.mjs','pcd.mjs','manipulation.mjs','xr-input.mjs','xr-ui.mjs','palm.mjs','lesson.mjs','audio.mjs','sandtable.mjs','style.css']) routes.set('/' + path, 'viewer/' + path);
const mime = {html: 'text/html; charset=utf-8', js: 'text/javascript', mjs: 'text/javascript', css: 'text/css'};
const port = Number(process.env.PORT || 8765);
const server = createServer(async (req, res) => {
  const path = routes.get(req.url.split('?')[0]);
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
    else createReadStream(file).on('error', () => res.destroy()).pipe(res);
  } catch {
    res.writeHead(404).end();
  }
});
server.listen(port, '127.0.0.1', () => console.log('点云沙盘  http://localhost:' + port));
