# PICO 点云沙盘开发指南

本项目在 PICO 4 Ultra 浏览器中以 WebXR 透视模式展示已有的本地 PCD。桌面预览和头显共用 Three.js 场景。用户选择的文件在浏览器内解析。`reference/悬浮三维森林地图.png`是视觉参考，实际展示的数据来自 PCD。

## 运行和验证

在仓库根目录使用 Node.js 18 或更高版本。

| 命令 | 用途 |
| --- | --- |
| `npm ci` | 按锁文件安装依赖 |
| `npm test` | 运行 PCD 解析和手势变换的回归测试 |
| `npm start` | 在电脑上启动预览，默认地址为 `http://localhost:8765/` |
| `npm run cast:usb` | 通过 USB 在电脑上观看 PICO 官方投屏，终端保持运行 |
| `npm run cast` | 在同一局域网的电脑上打开 PICO 投屏接收页 |
| `npm run live` | 在地面端订阅已配准的 ROS 点云；加 `-- --bag 文件.bag` 可离线回放 |
| `npm run pico:awake` | 调试时让摘下的头显保持唤醒，Ctrl+C 结束 |
| `npm run pico` | 在服务运行时通过 USB 转发端口，并在已授权的 PICO 上打开页面 |

使用自定义端口时，给启动服务和连接头显的命令传入相同的 `PORT`。连接多台 PICO 时用 `ANDROID_SERIAL` 指定目标。新检出的工程需要系统提供 ADB；本机已有的 ADB 也可放在 `.tools/adb/`。设备设置和完整操作步骤见 [README](README.md)。

## 修改入口

| 相关文件 | 职责 |
| --- | --- |
| `viewer/pcd.mjs`、`viewer/worker.mjs` | 解析 PCD、处理坐标和强度，在工作线程中向主线程传回数组 |
| `scripts/live-cloud.py`、`viewer/live.mjs`、`viewer/replay-map.mjs` | 单机 ROS / rosbag 观察端、实时地图快照、逐扫描回放与定长点云缓冲区 |
| `viewer/main.mjs` | 加载和替换点云、点材质、桌面相机和 WebXR 会话 |
| `viewer/manipulation.mjs`、`viewer/xr-input.mjs` | 前者处理捏合判定与沙盘变换，后者读取每帧输入并更新指尖与状态提示 |
| `viewer/palm.mjs`、`viewer/lesson.mjs` | 掌心识别与跟随、四步交互练习 |
| `viewer/sandtable.mjs` | 三维底板、边框和悬浮提示 |
| `viewer/index.html`、`viewer/style.css` | 浏览器预览界面 |
| `serve.mjs` | 提供允许访问的资源。添加浏览器模块时，在这里注册路径并重启服务 |

## 回归检查

- 改动解析器后，用 `maps/field-20261127.pcd` 核对 **35,488 个有效点**。这份样例的 WIDTH 和 HEIGHT 都是零，以 POINTS 为准。PCD 的 Z 轴向上，渲染坐标使用 Y 轴向上。
- 改动文件加载后，在桌面打开另一份 PCD，再打开一份损坏文件。有效文件应替换地图，解析失败应提示原因并保留上一份地图。
- 改动手势后，先运行单元测试，再用头显检查单手拖动、第二只手加入时的位置连续性、双手缩放和旋转，以及松手后的固定效果。确认徒手捏合不会触发手柄扳机的复位动作。
- 改动材质或提示后，在透视模式中检查点云与背景的对比度、指尖反馈和文字可读性。报告验证结果时，说明哪些操作已在真机上佩戴验证，哪些只运行了自动化测试。
