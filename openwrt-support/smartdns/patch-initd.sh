#!/bin/sh
# ui=1 但插件不存在时不得写出 plugin 指令（保留旧配置升级到无插件固件会崩）
# 用法: patch-initd.sh /path/to/init.d/smartdns  幂等，已打过补丁则跳过
f="$1"
[ -f "$f" ] || { echo "patch-initd: $f not found"; exit 1; }
grep -q 'smartdns_ui.so ] && {' "$f" && exit 0
sed -i 's|\[ "\$ui" = "1" \] && {|[ "$ui" = "1" ] \&\& [ -f /usr/lib/smartdns_ui.so ] \&\& {|' "$f"
grep -q 'smartdns_ui.so ] && {' "$f" || { echo "patch-initd: pattern not applied to $f"; exit 1; }
