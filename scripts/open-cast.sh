#!/usr/bin/env bash
set -euo pipefail

if (( $# > 1 )); then
  echo '用法：npm run cast [-- 头显投屏界面显示的网址]' >&2
  exit 2
fi

browser=
for candidate in google-chrome chromium chromium-browser xdg-open; do
  if command -v "$candidate" >/dev/null; then browser=$candidate; break; fi
done

if (( $# == 1 )) && [[ "$1" != --usb ]]; then
  case "$1" in
    http://*|https://*) url=$1 ;;
    *) echo '请提供以 http:// 或 https:// 开头的完整投屏网址。' >&2; exit 2 ;;
  esac
else
  project_dir=$(cd "$(dirname "$0")/.." && pwd)
  if command -v adb >/dev/null; then
    adb_bin=adb
  elif [[ -x "$project_dir/.tools/adb/adb" ]]; then
    adb_bin="$project_dir/.tools/adb/adb"
    export LD_LIBRARY_PATH="$project_dir/.tools/adb/lib${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
  else
    echo '自动读取头显地址需要 ADB，也可以直接传入头显显示的完整投屏网址。' >&2
    exit 1
  fi

  # A9210 是 PICO 4 Ultra 的 ADB 型号，电脑可能还连着手机。
  mapfile -t devices < <("$adb_bin" devices -l | awk -v serial="${ANDROID_SERIAL:-}" '
    $2 == "device" && (serial == "" || $1 == serial) && / model:A9210( |$)/ { print $1 }
  ')
  if [[ "${1:-}" == --usb ]]; then
    usb_devices=()
    for device in "${devices[@]}"; do
      if [[ "$("$adb_bin" -s "$device" get-devpath)" == usb:* ]]; then usb_devices+=("$device"); fi
    done
    devices=("${usb_devices[@]}")
  fi
  if (( ${#devices[@]} != 1 )); then
    echo '需要一台已授权的 PICO 4 Ultra。多台时请设置 ANDROID_SERIAL，其他型号可传入投屏网址。' >&2
    exit 1
  fi
  ip=$("$adb_bin" -s "${devices[0]}" shell ip -4 addr show wlan0 | awk '$1 == "inet" {split($2, a, "/"); print a[1]; exit}')
  if [[ -z "$ip" ]]; then
    echo '未读到头显的 Wi-Fi 地址，请在头显连接 Wi-Fi 并打开「投屏到浏览器」。' >&2
    exit 1
  fi
  if [[ "${1:-}" == --usb ]]; then
    exec node "$project_dir/scripts/usb-cast.mjs" "$adb_bin" "${devices[0]}" "$ip" "$browser"
  fi
  url="http://$ip:3342/cast"
  if ! page=$(curl --noproxy '*' --connect-timeout 3 --max-time 5 -fsS "$url") || [[ "$page" != *'PICO Cast'* ]]; then
    echo '未找到 PICO 投屏页。请在头显「快捷设置 → 投屏 → 投屏到浏览器」查看网址，再将完整网址传给本命令。' >&2
    exit 1
  fi
fi

printf '电脑投屏地址：%s\n点击「建立投屏 / Start Screencast」，如头显提示，请选择「允许」并返回沙盘。\n' "$url"
if [[ -n "$browser" ]]; then exec "$browser" "$url"; fi
echo '请在电脑 Chrome 或 Edge 浏览器中打开上述网址。' >&2
exit 1
