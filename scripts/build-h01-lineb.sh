#!/usr/bin/env bash
set -euo pipefail
TOPDIR="${GITHUB_WORKSPACE:-/home/build/immortalwrt}"
cd "$TOPDIR"
export PATH="$HOME/.cargo/bin:$PATH"
export CCACHE_DIR="$TOPDIR/.ccache"
export CCACHE_COMPILERCHECK=content
export CCACHE_SLOPPINESS=file_macro,locale,time_macros
export CCACHE_MAXSIZE=2G
export LAN_IP=10.1.1.1
export BUILD_VERSION="${BUILD_VERSION:-20261228}"
export RTL9617C_CARGO="$HOME/.cargo/bin/cargo"
export RTL9617C_USE_HOST_RUST=0

echo "=== [1] feeds update + patch + install + DDNS IPFILE 同步补丁 ==="
# feeds update aborts and leaves a feed on its old commit when its working tree
# still carries uncommitted patch-feeds edits; reset every feed repo first.
for d in feeds/*/; do
  [ -d "$d/.git" ] || continue
  git -C "$d" reset --hard -q
  git -C "$d" clean -fdq
done
./scripts/feeds update -a
rm -rf feeds/immortalwrt_luci feeds/immortalwrt_luci.index package/feeds/immortalwrt_luci
python3 scripts/patch-feeds.py --strict
./scripts/feeds install -a
cp "$TOPDIR/openwrt-support/smartdns/Makefile" feeds/packages/net/smartdns/Makefile
cp -a "$TOPDIR/openwrt-support/luci-app-smartdns/." feeds/luci/applications/luci-app-smartdns/
# cp -a keeps old mtimes; bump them and rebuild the feed indexes so defconfig
# sees the overlaid smartdns-ui / INCLUDE_WebUI symbols instead of stale cache
find feeds/packages/net/smartdns feeds/luci/applications/luci-app-smartdns -type f -exec touch {} +
./scripts/feeds update -i
rm -f tmp/.packageinfo tmp/.config-package.in
for p in feeds/packages/lang/rust/Makefile package/lang/rust/Makefile; do [ -f "$p" ] && sed -i 's/download-ci-llvm=true/download-ci-llvm=if-unchanged/g' "$p"; done || true
DDNS_PATCH=patches/ddns-scripts/0001-dynamic_dns_updater-sync-ipfile.patch
if ! grep -q 'sync registered IP' feeds/packages/net/ddns-scripts/files/usr/lib/ddns/dynamic_dns_updater.sh; then
  git -C feeds/packages apply "$TOPDIR/$DDNS_PATCH"
fi
grep -q 'sync registered IP' feeds/packages/net/ddns-scripts/files/usr/lib/ddns/dynamic_dns_updater.sh

echo "=== [2] bump sing-box to latest stable ==="
python3 - <<'PYEOF'
import hashlib, json, re, urllib.request
rels = json.load(urllib.request.urlopen(
    urllib.request.Request('https://api.github.com/repos/SagerNet/sing-box/releases?per_page=30',
                           headers={'User-Agent': 'hermes'}), timeout=40))
stable = next(r for r in rels if not r['prerelease'] and not r['draft'])
ver = stable['tag_name'].lstrip('v')
url = 'https://codeload.github.com/SagerNet/sing-box/tar.gz/v' + ver
data = urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'hermes'}), timeout=180).read()
h = hashlib.sha256(data).hexdigest()
p = 'feeds/packages/net/sing-box/Makefile'
s = open(p).read()
s = re.sub(r'^PKG_VERSION:=.*$', 'PKG_VERSION:=' + ver, s, count=1, flags=re.M)
s = re.sub(r'^PKG_HASH:=.*$', 'PKG_HASH:=' + h, s, count=1, flags=re.M)
open(p, 'w').write(s)
print('sing-box latest stable:', ver, h)
PYEOF
grep -E '^PKG_VERSION|^PKG_HASH' feeds/packages/net/sing-box/Makefile

echo "=== [3] default LAN IP (OpenONU 7.4 defaults to 10.1.1.1) ==="
CFG=package/base-files/files/bin/config_generate
grep -q "lan) ipad=\${ipaddr:-\"${LAN_IP}\"}" "$CFG"
grep -n 'lan) ipad=' "$CFG"

echo "=== [4] firmware version (fwupdate revision) ==="
if [ "$(git rev-parse --is-shallow-repository)" = "true" ]; then
  echo "shallow clone detected; fetching full history so REV is not r1"
  git fetch --unshallow --quiet origin || { echo "FAILED to unshallow repo; refusing to build r1"; exit 1; }
fi
REV="r$(git rev-list --count HEAD)-$(git rev-parse --short=10 HEAD)"
printf '%s\n' "$REV" > version
printf '\nVERSION_NUMBER:=%s\nVERSION_CODE:=%s\n' "$BUILD_VERSION" "$BUILD_VERSION" >> include/version.mk
echo "REV=$REV"

echo "=== [5] configure (H01 only) ==="
./scripts/kconfig.pl + configs/h01.config configs/release.config > .config
make defconfig || make defconfig
if grep -q 'CONFIG_SING_BOX_BUILD_NAIVE_OUTBOUND' .config; then
  sed -i 's/^CONFIG_SING_BOX_BUILD_NAIVE_OUTBOUND=y$/# CONFIG_SING_BOX_BUILD_NAIVE_OUTBOUND is not set/' .config
  grep -qx '# CONFIG_SING_BOX_BUILD_NAIVE_OUTBOUND is not set' .config
fi
sed -i 's/^CONFIG_PACKAGE_libcronet=y$/# CONFIG_PACKAGE_libcronet is not set/' .config
! grep -qx 'CONFIG_PACKAGE_libcronet=y' .config

echo "=== [6] verify config ==="
missing=0
for sym in \
  CONFIG_TARGET_rtl9617c=y CONFIG_TARGET_rtl9617c_generic=y \
  CONFIG_TARGET_DEVICE_rtl9617c_generic_DEVICE_youhua_pt1500_h01_2p5g=y \
  CONFIG_TARGET_ROOTFS_SQUASHFS=y CONFIG_TARGET_ROOTFS_INITRAMFS=y \
  CONFIG_PACKAGE_luci=y CONFIG_PACKAGE_luci-i18n-base-zh-cn=y   CONFIG_PACKAGE_smartdns=y CONFIG_PACKAGE_luci-app-smartdns=y CONFIG_PACKAGE_smartdns-ui=y CONFIG_PACKAGE_luci-app-smartdns_INCLUDE_WebUI=y \
  CONFIG_PACKAGE_momo=y CONFIG_PACKAGE_luci-app-momo=y \
  CONFIG_PACKAGE_luci-i18n-momo-zh-cn=y CONFIG_PACKAGE_sing-box=y \
  CONFIG_PACKAGE_kmod-inet-diag=y CONFIG_PACKAGE_kmod-netlink-diag=y \
  CONFIG_PACKAGE_luci-app-rtl9617c-qos-v2_WITH_DPI=y \
  CONFIG_PACKAGE_kmod-nft-tproxy=y CONFIG_PACKAGE_kmod-tun=y \
  CONFIG_PACKAGE_luci-app-rtl9617c-pon=y CONFIG_PACKAGE_luci-app-rtl9617c-pe=y \
  CONFIG_PACKAGE_luci-app-rtl9617c-qos-v2=y CONFIG_PACKAGE_luci-app-rtl9617c-iptv-v2=y \
  CONFIG_PACKAGE_luci-app-rtl9617c-iptv-v2_WITH_OMCPROXY=y \
  CONFIG_PACKAGE_luci-app-rtl9617c-iptv-v2_WITH_RTP2HTTPD=y \
  CONFIG_PACKAGE_luci-app-rtl9617c-iptv-v2_WITH_MSD_LITE=y \
  CONFIG_PACKAGE_luci-app-rtl9617c-iptv-v2_WITH_UDPXY=y \
  CONFIG_PACKAGE_rtp2httpd=y CONFIG_PACKAGE_msd_lite=y CONFIG_PACKAGE_udpxy=y CONFIG_PACKAGE_omcproxy=y \
  CONFIG_PACKAGE_luci-proto-ppp=y CONFIG_PACKAGE_ppp-mod-pppoe=y CONFIG_PACKAGE_kmod-pppoe=y \
  CONFIG_PACKAGE_luci-app-rtl9617c-multiwan=y CONFIG_PACKAGE_luci-app-rtl9617c-status-temp=y \
  CONFIG_PACKAGE_luci-app-ddns=y CONFIG_PACKAGE_ddns-scripts=y \
  CONFIG_PACKAGE_ddns-scripts-cloudflare=y CONFIG_PACKAGE_ddns-scripts-services=y \
  CONFIG_PACKAGE_openssh-sftp-server=y CONFIG_PACKAGE_fwupdate=y \
  CONFIG_PACKAGE_luci-app-fwupdate=y CONFIG_PACKAGE_luci-i18n-fwupdate-zh-cn=y \
  CONFIG_PACKAGE_ucode-mod-math=y CONFIG_PACKAGE_ucode-mod-socket=y \
  CONFIG_PACKAGE_ethtool=y CONFIG_PACKAGE_kmod-nft-bridge=y \
  CONFIG_PACKAGE_kmod-nft-queue=y CONFIG_PACKAGE_kmod-nfnetlink-queue=y \
  CONFIG_PACKAGE_6rd=y CONFIG_PACKAGE_ds-lite=y CONFIG_PACKAGE_kmod-sit=y \
  CONFIG_PACKAGE_kmod-leds-gpio=y \
  CONFIG_PACKAGE_luci-app-upnp=y CONFIG_PACKAGE_wireguard-tools=y \
  CONFIG_DEVEL=y
do
  if ! grep -qx "$sym" .config; then echo "MISSING CONFIG: $sym"; missing=1; fi
done
for sym in \
  CONFIG_SING_BOX_BUILD_NAIVE_OUTBOUND CONFIG_PACKAGE_libcronet \
  CONFIG_PACKAGE_luci-app-openclash CONFIG_PACKAGE_luci-app-homeproxy \
  CONFIG_PACKAGE_clashoo CONFIG_PACKAGE_luci-app-clashoo \
  CONFIG_PACKAGE_dae CONFIG_PACKAGE_honk CONFIG_PACKAGE_xray-core CONFIG_PACKAGE_tailscale \
  CONFIG_PACKAGE_luci-app-samba4 CONFIG_PACKAGE_samba4-server \
  CONFIG_PACKAGE_luci-app-hd-idle CONFIG_PACKAGE_luci-app-fttr \
  CONFIG_PACKAGE_block-mount CONFIG_PACKAGE_blkid CONFIG_PACKAGE_kmod-usb3 \
  CONFIG_PACKAGE_kmod-usb-storage CONFIG_PACKAGE_usbutils CONFIG_PACKAGE_e2fsprogs \
  CONFIG_PACKAGE_mount-utils CONFIG_PACKAGE_zram-swap \
  CONFIG_PACKAGE_luci-app-rtl9617c-fxs \
  CONFIG_PACKAGE_luci-theme-argon \
  CONFIG_PACKAGE_luci-app-sqm CONFIG_PACKAGE_sqm-scripts CONFIG_PACKAGE_kmod-ifb CONFIG_PACKAGE_kmod-sched-cake
do
  if grep -qx "$sym=y" .config; then echo "UNWANTED CONFIG: $sym"; missing=1; fi
done
echo "enabled H01 profiles:"; grep '^CONFIG_TARGET_DEVICE_rtl9617c_generic_DEVICE_.*=y$' .config
[ "$missing" -eq 0 ]
echo "All key symbols verified in .config"

echo "=== [7] download sources ==="
make download -j8

echo "=== [8] build (strict -j8, quilt prebuilt -j1) ==="
make -j1 tools/quilt/compile
make -j8

echo "=== [9] verify manifest + rootfs ==="
manifest=$(ls -1 bin/targets/rtl9617c/generic/*.manifest | head -n 1)
echo "Manifest: $manifest"
for pkg in luci-theme-openonu smartdns luci-app-smartdns luci-i18n-smartdns-zh-cn sing-box momo luci-app-momo luci-i18n-momo-zh-cn luci-app-ddns ddns-scripts ddns-scripts-cloudflare ddns-scripts-services openssh-sftp-server fwupdate luci-app-fwupdate luci-i18n-fwupdate-zh-cn ucode-mod-math ucode-mod-socket luci-app-upnp wireguard-tools luci-app-rtl9617c-pon luci-app-rtl9617c-pe luci-app-rtl9617c-qos-v2 luci-app-rtl9617c-iptv-v2 rtl9617c-iptv-msd rtl9617c-iptv-m2u-joiner rtp2httpd msd_lite udpxy omcproxy luci-app-rtl9617c-multiwan luci-app-rtl9617c-status-temp luci-proto-ppp ppp-mod-pppoe kmod-pppoe ppp kmod-inet-diag kmod-netlink-diag kmod-rtl9617c-dpi ethtool kmod-nft-bridge kmod-nft-queue kmod-nfnetlink-queue 6rd ds-lite kmod-sit kmod-ip6-tunnel kmod-iptunnel kmod-iptunnel4 kmod-iptunnel6 kmod-leds-gpio; do
  if ! grep -q "^$pkg " "$manifest"; then echo "MISSING PACKAGE: $pkg"; exit 1; fi
done
for pkg in luci-app-openclash luci-app-homeproxy clashoo luci-app-clashoo dae honk vmlinux-btf xray-core tailscale luci-app-samba4 samba4-server luci-app-hd-idle hd-idle block-mount blkid kmod-usb3 kmod-usb-storage usbutils e2fsprogs mount-utils zram-swap luci-app-fttr luci-app-rtl9617c-fxs libcronet sing-box-tiny luci-theme-argon luci-app-sqm sqm-scripts kmod-ifb kmod-sched-cake; do
  if grep -q "^$pkg " "$manifest"; then echo "UNWANTED PACKAGE: $pkg"; exit 1; fi
done
binpath=$(find build_dir -maxdepth 8 -path '*/usr/bin/sing-box' -type f | head -n 1)
[ -n "$binpath" ] || { echo "NO sing-box binary in rootfs"; exit 1; }
rootfs=${binpath%/usr/bin/sing-box}
echo "rootfs: $rootfs"
[ -x "$binpath" ]
bad=$(find "$rootfs" \( -name 'mihomo' -o -name 'mihomo-stable' -o -name 'mihomo-alpha' -o -name 'clash-meta' -o -name '*clashoo*' -o -path '*/clashoo/*' -o -name '*homeproxy*' -o -path '*/homeproxy/*' \) -print)
[ -z "$bad" ] || { echo "BAD FILES: $bad"; exit 1; }
for f in etc/config/momo etc/init.d/momo etc/uci-defaults/99_init_momo usr/share/luci/menu.d/zz-menu-order.json etc/uci-defaults/99_luci-theme-openonu etc/config/fwupdate usr/lib/ddns/dynamic_dns_updater.sh usr/lib/smartdns_ui.so usr/share/smartdns/wwwroot/index.html etc/uci-defaults/99-smartdns-dashboard www/luci-static/resources/view/smartdns/smartdns.js usr/bin/rtp2httpd etc/init.d/rtp2httpd usr/bin/msd_lite usr/bin/udpxy usr/sbin/omcproxy lib/netifd/ppp-up lib/netifd/proto/ppp.sh lib/netifd/netifd-proto.sh www/luci-static/resources/view/network/interfaces.js www/luci-static/resources/protocol/pppoe.js www/luci-static/resources/network.js etc/hotplug.d/iface/00-netstate usr/libexec/luci-peeraddr; do
  [ -f "$rootfs/$f" ] || { echo "MISSING ROOTFS FILE: /$f"; exit 1; }
done
grep -q "option repo 'zggnh12345/OpenONU'" "$rootfs/etc/config/fwupdate" || { echo "BAD fwupdate repo"; exit 1; }
grep -q 'sync registered IP' "$rootfs/usr/lib/ddns/dynamic_dns_updater.sh" || { echo "DDNS IPFILE patch missing"; exit 1; }
grep -q "DISTRIB_REVISION='$REV'" "$rootfs/etc/openwrt_release" || { echo "BAD DISTRIB_REVISION"; exit 1; }
python3 - "$rootfs" <<'PYEOF'
import json,glob,sys
R=sys.argv[1]; tree={}
for f in sorted(glob.glob(R+"/usr/share/luci/menu.d/*.json")):
    for k,spec in json.load(open(f)).items():
        if k.startswith("admin/services/") and isinstance(spec,dict):
            tree.setdefault(k,{}).update(spec)
rows=sorted((v.get("order",9999),k) for k,v in tree.items() if k.count("/")==2)
print("effective services order:",rows)
expect=[(10,"admin/services/momo"),(20,"admin/services/smartdns"),(30,"admin/services/ddns"),(99,"admin/services/upnp")]
assert rows==expect, (rows,expect)
PYEOF
grep -q '^smartdns-ui ' "$manifest" || { echo "MISSING PACKAGE: smartdns-ui"; exit 1; }
grep -q '^libstd-rust' "$manifest" || { echo "MISSING PACKAGE: libstd-rust"; exit 1; }
grep -q '^luci-app-smartdns - 1.2025.47.2' "$manifest" || { echo "BAD luci-app-smartdns version"; exit 1; }
grep -q 'isSmartdnsUiAvailable' "$rootfs/www/luci-static/resources/view/smartdns/smartdns.js" || { echo "BAD WebUI button code"; exit 1; }
grep -q 'Open the WebUI' "$rootfs/www/luci-static/resources/view/smartdns/smartdns.js" || { echo "BAD WebUI button label"; exit 1; }
if grep -A4 'li\[unselectable\]' "$rootfs/www/luci-static/openonu/cascade.css" | grep -q 'pointer-events: none'; then echo "BAD custom input pointer-events"; exit 1; fi
echo "OPENONU 7.4 FULL VERIFIED OK"
echo "manifest packages: $(grep -c . "$manifest")"
ls -lh bin/targets/rtl9617c/generic/*.itb
mkdir -p "$TOPDIR/release_out"
rm -f "$TOPDIR/release_out/"*.itb "$TOPDIR/release_out/sha256sums"
cp -v bin/targets/rtl9617c/generic/*-initramfs-recovery.itb "$TOPDIR/release_out"/
sysimg=$(ls -1 bin/targets/rtl9617c/generic/*youhua_pt1500_h01_2p5g-squashfs-sysupgrade.itb | head -n 1)
cp -v "$sysimg" "$TOPDIR/release_out/openonu-youhua_pt1500_h01_2p5g-${REV}-squashfs-sysupgrade.itb"
(cd "$TOPDIR/release_out" && sha256sum *.itb > sha256sums)
echo "OUTPUT_COPIED"
