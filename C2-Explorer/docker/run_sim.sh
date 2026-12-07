#!/usr/bin/env bash
set -e

MAP_NAME="${1:-open_plan_office}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
WS_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

xhost +local:docker >/dev/null 2>&1 || true

docker run --rm -it \
  --network=host \
  --gpus all \
  -e DISPLAY="${DISPLAY:-:1}" \
  -e NVIDIA_DRIVER_CAPABILITIES=all \
  -e QT_X11_NO_MITSHM=1 \
  -e HOME=/tmp \
  -e XDG_RUNTIME_DIR=/tmp/runtime-sim \
  -v /tmp/.X11-unix:/tmp/.X11-unix \
  -u "$(id -u):$(id -g)" \
  -v "${WS_DIR}:/workspace" \
  -v "${WS_DIR}/../maps:/maps" \
  -w /workspace \
  c2-explorer:noetic bash -c "
    source /opt/ros/noetic/setup.bash
    source /workspace/devel/setup.bash
    export ROS_HOME=/tmp/ros_home_sim
    mkdir -p \"\$ROS_HOME\" \"\$XDG_RUNTIME_DIR\"
    chmod 700 \"\$XDG_RUNTIME_DIR\"
    roslaunch exploration_manager ${MAP_NAME}.launch
  "
