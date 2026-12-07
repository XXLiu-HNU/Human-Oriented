# PICO 点云沙盘

在 PICO 4 Ultra 的自带浏览器里用视频透视查看本地 PCD。默认打开 `maps/field-20261127.pcd`。低处呈青蓝色，高处渐变为浅薄荷绿，点的亮度随 intensity 变化。预览页的「点大小」也会影响悬浮模式。选中的个人文件直接在浏览器内解析。

## 打开

电脑需安装 Node.js 18 或以上版本。在工程目录执行：

```sh
npm ci
npm start
```

电脑浏览器可访问 <http://localhost:8765/>，拖动旋转，滚轮缩放。服务只监听电脑的回环地址。

1. 用数据线连接 PICO。在头显设置的「通用 → 关于本机」中连续点击软件版本，进入开发者设置并开启 USB 调试，确认头显上的电脑授权。
2. 保持服务运行，在电脑的另一个终端、同一工程目录执行 `npm run pico`。脚本会选择已授权的 PICO，转发端口，并用头显浏览器打开页面。本机已准备 ADB；换到其他电脑请安装 Android Platform Tools。若有多台 PICO，使用 `ANDROID_SERIAL=设备序列号 npm run pico`。
3. 页面会显示样例。要查看自己的数据，先把 PCD 放入头显的 Download 目录，点击「打开 PCD」并选取文件。电脑预览时，选择的是电脑上的文件。
4. 点击「新手练习」开始四步引导，或点「直接进入」自由操作，按系统提示允许进入沉浸体验。沙盘最长边约 60 厘米，初始中心在视线水平朝向前方约 82 厘米、眼睛下方约 24 厘米。绕行可从侧面或背面查看。
5. 从头显系统菜单退出沉浸体验可回到文件选择页。重新连接 USB 后再运行一次 `npm run pico`。

## 在头显观察 FAST-LIO 探索地图

数据路径是 **机载 FAST-LIO → 局域网 ROS1 → 地面电脑 → USB 转发 → PICO 浏览器**。电脑和头显可同时查看地图。在这份 `dls_ws` 中，`/cloud_registered` 是已经配准到 `world` 的单帧 `sensor_msgs/PointCloud2`。连接无人机时，地面端累积扫描，每秒最多向每个观看端提供一幅新地图。观察端同时支持同一坐标系的无人机里程计。

**用已有记录回放**。电脑需有 ROS Noetic、系统 Python 3 和 NumPy。在仓库根目录运行 `npm start`，另开终端运行：

```bash
source /opt/ros/noetic/setup.bash
npm run live -- --bag /home/xingxun/2026-11-28-22-08-21.bag --odom-topic /ekf_quat/ekf_odom
```

保持该终端运行。打开电脑预览页，点击「播放飞行记录」才开始按记录时间从第一帧播放。每个观看端单独计时，中途或结束后点「从头重播」即可重新观看；「停止回放」保留眼前的地图。接好头显后运行 `npm run pico`，在头显页面选「播放飞行记录」，再点「直接进入」。进入沉浸模式时会从第一帧开始。低头看悬浮工具栏，下一排的「从头重播」会重新播放整段记录，「停止回放」会留住当前地图。用食指轻点，或用手柄瞄准后按扳机即可。回放无需 ROS master。电脑也可以直接打开 <http://localhost:8765/?replay=1>，打开时从头播放。

回放服务在启动时预读记录，确定覆盖范围并缓存每次扫描新加入的体素。播放时按扫描到达的时间间隔逐帧发出新增点。若录制时系统时钟切换导致时间戳跨越一天或以上，则优先用相邻扫描自身的时间差衔接。回放按相对距离检查扫描。首帧以坐标中位数为中心，后续以最近一次有效扫描的中心为准，保留一公里内的点，并按每秒 100 米为扫描间的移动留余量。整帧无可用点时跳过该帧，在片尾显示跳过数量。原始 bag 保留所有数据。整段回放共用同一块底座、坐标原点和比例，地图扩展时会保留你摆好的位置、朝向和大小。

**在地图上查看无人机**。录制 FAST-LIO 已配准的点云和机体里程计，在机载 ROS 环境中运行：

```bash
rosbag record /cloud_registered /Odometry
```

回放或连接实时 ROS 时，默认读取 `/Odometry`（`nav_msgs/Odometry`）。话题名不同时，给 `npm run live --` 的参数添加 `--odom-topic /实际话题`。里程计的 `header.frame_id` 需要与点云的固定坐标系一致，时间戳使用同一时钟。每次显示扫描时采用扫描时刻或之前最近的位姿，最多相差半秒。没有匹配位姿时，页面继续显示累计地图。实时 ROS 模式随地图快照更新，约每秒一次。

云雀 M 模型来自 GCS 的 `frontend/public/models/yunque-M-lite.glb`。金色环标出机体位置，模型随里程计姿态旋转。约 250 mm 轴距的机体与点云使用相同比例。全图视角下可通过「无人机」标签定位，放大沙盘可看清机体。模型中心和页面 XYZ 读数都对应原始米制坐标。下载的累计 PCD 只包含扫描点。

**接正在建图的无人机**。在地面电脑另一个 Bash 终端载入 ROS 环境。下面两个 IP 需替换为机载 ROS master 和地面电脑互相可达的局域网地址：

```bash
source /opt/ros/noetic/setup.bash
export ROS_MASTER_URI=http://机载电脑IP:11311
export ROS_IP=地面电脑IP
rostopic hz /cloud_registered
# 看到频率后按 Ctrl+C，再启动观察端
npm run live
```

电脑必须能连接 ROS 节点通告的主机名和 TCPROS 端口。页面显示「FAST-LIO 实时探索」后即可进入沙盘。「暂停接收」会留住当前地图，重新点击可追到最新快照。超过 5 秒没有更新时，预览页和头显工具栏都会显示数据已停更多久。

**坐标与地图大小**。接实时点云时，以收到的首幅地图确定沙盘原点和比例。地图随后向外生长，已有区域和手动摆好的沙盘保持原位，指尖读数仍是 FAST-LIO 的 `world` 坐标（米）。默认从 0.12 米体素开始累积。超过 10 万点时将相邻体素合并，保留每个较大体素中最早观测到的原始点。回放从第一帧就使用整段记录所需的体素大小，已出现的点一直保留到片尾。网页上的「下载累计 PCD」提供整段记录生成的二进制地图，含原始坐标和强度。例如 `npm run live -- --voxel 0.20 --limit 150000`。可用 `--topic` 和 `--frame` 指定另一条已配准的点云；每次重开建图、改变世界原点时也应重启观察进程。单机建图各自的 `world` 原点可能不同，多机叠加需要先提供到共同地图坐标系的变换。

服务与观察进程默认用同一用户的运行时目录交换二进制快照；跨容器时可给两者设置相同的 `PICO_LIVE_DIR` 并挂载同一目录。已有地图可供晚加入的观看端直接读取。

### 摘下头显调试

接好已授权的 USB 线，在电脑另开终端运行 `npm run pico:awake`。把 PICO 放在桌上，就可以在电脑投屏窗口观察和调试。命令每 3 秒发送一次系统唤醒键，按 Ctrl+C 或断开连接即可结束，随后头显按原来的超时设置休眠。使用 PICO Developer Center 时，也可以在首页「系统设置」打开「设备常亮」。[PICO 官方说明](https://developer-cn.picoxr.com/document/pico-unity-quickstart/renderdoc-for-pico/)

### 在空中操作

在 PICO 系统设置中开启「手部追踪」（部分系统位于「实验室」），放下手柄，把手举到头显能看见的位置。出现薄荷色指尖光点即可操作；捏合时光点和沙盘边缘会变为琥珀色。

| 动作 | 沙盘反应 |
| --- | --- |
| 将一只手举到胸前，五指张开、掌心朝上，稳住约 0.6 秒 | 进度环填满后，点云最长边缩到约 13.5 厘米，底座悬在掌心上方约 2.5 厘米。缓慢平移手掌可以托着走，放下手或用另一只手捏合即可放置或拿走 |
| 在掌心托举沙盘时翻掌握拳（手背或虎口朝上合拢成拳） | 避开 PICO 系统菜单手势，沙盘向拳心坍缩并收起隐藏 |
| 沙盘收起状态下，胸前手背/虎口朝上握拳，再翻掌张开五指（掌心朝上） | 拳心浮现全息能量核，翻掌张开瞬间在掌心上方重新展开沙盘并进入托举跟随 |
| 一只手的拇指与食指捏住，再移动手 | 沙盘跟随移动，松开后停在原处 |
| 两只手分别捏住，拉开或靠近 | 沙盘放大或缩小到初始大小的 0.2 至 20 倍 |
| 双手捏住，水平转动两手连线 | 沙盘绕竖直轴转动 |
| 手柄侧握键 | 按住拖动，两只手柄可一起缩放和旋转 |
| 手柄扳机 | 对准工具栏时点按钮，指向空处时把沙盘恢复到面前 |

在胸前做动作即可，无需碰到点云。追踪暂时中断时，沙盘停在最后的位置。若只看到手柄提示，确认系统已切换到手部追踪，再退出并重新进入悬浮模式。

Windows 或没有 Bash 的环境，可在服务运行时使用以下等价命令，将 SERIAL 替换为 `adb devices` 中 PICO 的序列号：

```sh
adb -s SERIAL reverse tcp:8765 tcp:8765
adb -s SERIAL shell am start -a android.intent.action.VIEW -d http://localhost:8765/ -p com.pico.browser
```

## 新手练习

教程卡片会演示当前手势和移动方向。先托着沙盘向一侧移动一掌宽、移回来、抬高手掌，再向下方的金色圆环放置。随后用单手捏住并拖动约 10 厘米，松开后再搬一次。第三课双手拉开、收拢，各停约一秒后松手。最后将带橙色光点的食指伸入点云约 1.5 秒，观察坐标。

每课完成后有 6 秒自由练习，时间到且放下沙盘、松开手后自动换课。若中途要离开，轻点工具栏的「退出练习」，再点「确认退出」。换人后点「练习」可从头开始。

手势与练习设计参考 [PICO 官方手部追踪文档](https://developer.picoxr.com/zh/document/unity/hand-tracking/) 和 [PICO 官方交互示例](https://github.com/picoxr/FeaturesDemo)。

## 在电脑上观看佩戴者的画面

1. 让电脑和头显连接同一局域网。在头显打开「快捷设置 → 投屏 → 投屏到浏览器」。
2. 电脑浏览器打开头显显示的网址。USB 已连接时也可以在项目目录运行 `npm run cast`，由脚本自动读取这台 PICO 4 Ultra 的 Wi-Fi 地址并打开浏览器。
3. 在电脑点击「建立投屏 / Start Screencast」，按头显提示允许，然后返回点云沙盘。旁观者观看的是头显的系统投屏。结束时可在头显投屏面板停止共享。

**有线旁观**。演示时可以保持头显 Wi-Fi 开启，接好已授权的 USB 线，执行 `npm run cast:usb`。电脑会打开一个本机投屏地址；点击开始并在头显允许后，视频和投屏控制都走 USB。终端需要保持运行。如果拔线或头显休眠后投屏结束，重新连接并唤醒头显，在接收页刷新并点开始。头显 Wi-Fi 地址变化时重新运行命令。

**无线旁观**。使用 `npm run cast` 时，视频走局域网。出现卡顿，可以将鼠标移到电脑投屏窗口的画质菜单，选择「细腻 / Fine」增加播放缓冲，画面会稍晚一些。按上文通过 USB 打开沙盘时，保留数据线以便重新读取网页和样例。[PICO 官方投屏演示](https://www.youtube.com/watch?v=JpOeWsIMrhg)

## 点云约定

支持 ASCII、binary 和 PCL 的 binary_compressed。需要 x、y、z 坐标，intensity 及打包 `rgb`/`rgba`（或独立 `r`/`g`/`b`）颜色字段可选。包含 RGB 的点云会自动启用真彩实景着色；预览页与悬浮工具栏支持在「三维网格」「全息点云 / 实景融合」与「原始点云」间切换，离线也可通过 `python3 scripts/pcd-to-mesh.py 输入.pcd -o 输出.glb` 预生成泊松重建网格。默认将 PCD 的 Z 轴作为高度。按高度配色时，跨越零高度的地图将完整色带分配给原始 Z 从 0 米到可见顶部的区间，负高度点保留在色带低端。剖切仍按整张地图的高度范围计算。每个文件最多 200 万点、128 MiB，压缩数据解包后也需在 128 MiB 以内。读取时跳过非有限坐标，优先使用 POINTS，兼容样例中 WIDTH 和 HEIGHT 为零的情况。缺少强度值时使用固定亮度。读取失败时保留当前地图。

`npm test` 可验证样例、坐标换轴、字段顺序、压缩布局和截断文件处理。

[PICO 4 Ultra WebXR 支持说明](https://developer.picoxr.com/pico4-ultra/)


## 查看指尖的 PCD 坐标

在头显里双手放大沙盘，把食指伸到想测量的位置。默认开启的「指尖坐标」会在工具栏实时显示食指尖对应的原始 PCD X、Y、Z，单位沿用文件。两点之间的空隙也可以测量。双手可见时读右手，只看到左手时读左手，橙色光点标出当前测量的指尖。轻点「指尖坐标」可切换显示。坐标换算包含当前沙盘的缩放、旋转和平移。

电脑预览的「取点」可以用鼠标查看已有采样点的 PCD 坐标。

## 多机自主探索与人机交互 ROI 引导（C2-Explorer）

`C2-Explorer/` 集成了基于 MARSIM Mid-360 激光雷达的多无人机去中心化自主探索框架，并扩展了**人机交互 ROI（感兴趣区域）优先探索**能力。所有地图资源统一存放在仓库根目录 `maps/`（由 `C2-Explorer/src/MARSIM/map_generator/resource` 软链共享）。

### 1. 首次构建与启动（Docker）

本机无需安装 ROS1 Noetic，直接通过 `C2-Explorer/docker/` 内的脚本在容器中运行（已随 `Explore_BYQ` 分支自带 `maps/forest_rescue_large.pcd`）：

```bash
cd C2-Explorer

# 1. 构建 ROS Noetic 镜像（仅首次）
docker build -t c2-explorer:noetic -f docker/Dockerfile .

# 2. 编译探索工作空间（仅首次或修改 C++ 代码后）
docker run --rm -u "$(id -u):$(id -g)" -e HOME=/tmp \
  -v "$PWD:/workspace" -w /workspace c2-explorer:noetic \
  bash -c 'source /opt/ros/noetic/setup.bash && catkin_make -j$(nproc)'
```

在两个终端中分别启动 RViz 与仿真（除 `forest_rescue_large` 外，还支持 `outdoor`、`open_plan_office`、`cubicle_office`、`octa_maze`、`lab_room`）：

```bash
# 终端 1：启动 RViz
cd C2-Explorer && ./docker/run_rviz.sh

# 终端 2：启动森林大地图探索
cd C2-Explorer && ./docker/run_sim.sh forest_rescue_large
```

### 2. RViz 探索与 ROI 交互方式

- **触发起飞**：等待终端 2 就绪后，在 RViz 按快捷键 **`G`**（顶部工具栏 `2D Nav Goal`）并在地图上点击一下，4 架无人机即开始自主探索。
- **圈选优先探索区域（ROI）**：在起飞前或飞行途中随时按快捷键 **`P`**（`2D Pose Estimate`，采用平面求交避免 Docker 下 `Publish Point` 触发 GPU 拾取闪退）：
  1. 在地图上依次轻点 ≥ 3 个顶点（青色折线，第 1 个点为黄色）；
  2. 再按 `P` 点击**第 1 个黄色顶点附近**自动闭合生成多边形。
- **多区域队列与进度反馈**（RViz 左侧 `HumanROI` 图层）：
  - **琥珀色 `ROI #1 (xx%)`**：当前优先探索区域，进度基于 C2 真实 3D 遮挡后的已探索地图（`/sdf_map/virtual_ground_*` 与 `/sdf_map/occupancy_all_*`）实时计算；
  - **蓝色 `QUEUED #2 (xx%)`**：已有活跃 ROI 时继续圈画的新区域自动进入顺序队列；
  - **绿色 `ROI #1 DONE (xx%)`**：覆盖率达到 `85%`（或 `≥ 65%` 且 10 秒无新增覆盖）后自动标记完成并切换到下一个排队 ROI；全部 ROI 完成后无人机自动无缝恢复全局探索。
- **命令行控制**：可通过 `/human_roi/cmd` 发送快捷指令：
  ```bash
  rostopic pub -1 /human_roi/cmd std_msgs/String "next"   # 跳过当前 ROI，切到下一个
  rostopic pub -1 /human_roi/cmd std_msgs/String "undo"   # 撤销上一个草稿顶点
  rostopic pub -1 /human_roi/cmd std_msgs/String "clear"  # 清空所有 ROI，恢复全局探索
  ```

### 3. 通过 PICO 4 Ultra 点云沙盘交互的对接建议

探索算法端已经与前端输入完全解耦，后续将 PICO WebXR 沙盘与 `C2-Explorer` 打通时，建议按以下架构对接：

1. **统一 ROS 通信接口（无需改探索端 C++ 代码）**
   - **下发 ROI**：向 `/human_roi/polygon`（`geometry_msgs/PolygonStamped`，`header.frame_id = "world"`）发布有序 2D 多边形顶点即可立即触发全队重规划；发布空点集即清除 ROI 回归全局探索。
   - **快捷指令**：向 `/human_roi/cmd`（`std_msgs/String`）发送 `next` / `clear` 控制队列切换或取消。
   - **状态回显**：桥接节点订阅 `/human_roi/markers`（或各机里程计 `/lidar_slam/odom_*` 与探索地图 `/sdf_map/occupancy_all_*`），将实时点云、无人机位姿及 ROI 进度推送给 `serve.mjs` → PICO 浏览器。
2. **PICO 沙盘端手势设计建议**
   - **空间圈选**：直接复用 `viewer/` 中已有的「指尖原始 `world` 坐标换算」（已包含沙盘缩放、旋转、平移的逆变换）。在悬浮工具栏新增「圈选区域」开关，开启后用右手食指在悬浮点云上方点选顶点或连续画圈，将轨迹投影到水平 XY 平面并做道格拉斯-普克抽稀为 4～12 个多边形顶点。
   - **确认与取消**：双指捏合（或点击工具栏「确认派遣」）经 `serve.mjs` → `scripts/live-cloud.py` 发布到 `/human_roi/polygon`；点击「清除 ROI」或「下一区域」对应发送 `/human_roi/cmd`。
   - **MR 视觉反馈**：在沙盘点云上叠加半透明发光围栏（琥珀色表示探索中、蓝色表示排队、绿色表示完成）及悬浮百分比标签，实现「空中圈画 → 多机协同转向优先探索 → 沙盘实时观看点云生长与进度完成」的完整闭环。

