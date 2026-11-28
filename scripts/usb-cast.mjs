// PICO Cast listens on the headset's Wi-Fi address. Connect to that address
// on the headset itself, and carry the official receiver's HTTP traffic over USB.
import {spawn} from 'node:child_process';
import {createServer, isIPv4} from 'node:net';

const [adb, serial, ip, browser] = process.argv.slice(2);
if (!adb || !serial || !isIPv4(ip)) throw new Error('需要 ADB、USB 设备和头显的 IPv4 地址。');

const clients = new Set();
const server = createServer(client => {
  const bridge = spawn(adb, ['-s', serial, 'shell', '-T', 'toybox', 'nc', '-w', '3', ip, '3342'],
    {stdio: ['pipe', 'pipe', 'ignore']});
  clients.add(client);
  client.pipe(bridge.stdin);
  bridge.stdout.pipe(client);
  client.on('error', () => client.destroy());
  bridge.stdin.on('error', () => client.destroy());
  bridge.on('error', () => client.destroy());
  client.on('close', () => {
    clients.delete(client);
    bridge.kill();
  });
});

function stop() {
  server.close();
  for (const client of clients) client.destroy();
}

server.on('error', error => {
  console.error('USB 投屏入口启动失败：' + error.message);
  process.exitCode = 1;
});
server.listen(0, '127.0.0.1', async () => {
  const url = 'http://127.0.0.1:' + server.address().port + '/cast';
  try {
    const response = await fetch(url, {signal: AbortSignal.timeout(4500)});
    if (!response.ok || !(await response.text()).includes('PICO Cast')) throw new Error();
  } catch {
    console.error('USB 已连接，但头显投屏服务尚未就绪。请在 PICO 打开「投屏到浏览器」，然后重新运行。');
    process.exitCode = 1;
    stop();
    return;
  }
  console.log('USB 投屏地址：' + url);
  console.log('在电脑点击开始投屏，按头显提示允许。保持此命令运行，按 Ctrl+C 可关闭有线入口。');
  if (browser) {
    const opener = spawn(browser, [url], {detached: true, stdio: 'ignore'});
    opener.on('error', () => console.error('请在电脑浏览器打开上面的网址。'));
    opener.unref();
  }
});
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
