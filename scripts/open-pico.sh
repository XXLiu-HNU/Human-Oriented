#!/usr/bin/env bash
set -euo pipefail
project_dir=$(cd "$(dirname "$0")/.." && pwd)
port=${PORT:-8765}
if command -v adb >/dev/null; then
  adb_bin=$(command -v adb)
elif [[ -x "$project_dir/.tools/adb/adb" ]]; then
  adb_bin="$project_dir/.tools/adb/adb"
  export LD_LIBRARY_PATH="$project_dir/.tools/adb/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
else
  echo "请先安装 Android Platform Tools，让 adb 命令可以运行。" >&2
  exit 1
fi
devices=()
while read -r serial state rest; do
  [[ "$state" == device ]] || continue
  if [[ -n "${ANDROID_SERIAL:-}" && "$serial" != "$ANDROID_SERIAL" ]]; then continue; fi
  manufacturer=$("$adb_bin" -s "$serial" shell -n getprop ro.product.manufacturer | tr -d '\r')
  if [[ "${manufacturer,,}" == *pico* ]]; then devices+=("$serial"); fi
done < <("$adb_bin" devices)
if (( ${#devices[@]} != 1 )); then
  echo "需要一台已授权 USB 调试的 PICO；连接多台时请设置 ANDROID_SERIAL。" >&2
  exit 1
fi
if [[ "${1:-}" == --awake ]]; then
  echo '已开始保持 PICO 唤醒。按 Ctrl+C 结束，断开调试连接也会停止。'
  while true; do
    "$adb_bin" -s "${devices[0]}" shell -n input keyevent KEYCODE_WAKEUP || {
      echo 'PICO 调试连接已中断，保持唤醒已结束。' >&2
      exit 1
    }
    sleep 3
  done
fi
if ! curl --noproxy '*' --connect-timeout 2 -fsS "http://127.0.0.1:$port/" | grep -q '点云沙盘'; then
  echo "请先在工程目录运行 npm start，再打开头显页面。" >&2
  exit 1
fi
"$adb_bin" -s "${devices[0]}" reverse "tcp:$port" "tcp:$port"
"$adb_bin" -s "${devices[0]}" shell am start -a android.intent.action.VIEW -d "http://localhost:$port/" -p com.pico.browser
