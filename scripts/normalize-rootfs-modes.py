#!/usr/bin/env python3
"""Restore canonical rootfs file modes from installed .apk package metadata.

Hosts whose filesystem/fakeroot+apk chown path distorts mode bits (e.g. all
files 705 or 755 with /etc/shadow world-readable) can use this with
OPENWRT_APK_NO_FAKEROOT=1 to rebuild exact package modes (600/644/755).
"""
import os
import shutil
import stat
import subprocess
import sys
import tempfile


def installed_packages(root):
    db = os.path.join(root, 'lib/apk/db/installed')
    pkgs = []
    name = ver = None
    with open(db, 'r', encoding='utf-8', errors='replace') as f:
        for line in f:
            if line.startswith('\n'):
                if name:
                    pkgs.append((name, ver))
                name = ver = None
            elif line.startswith('P:'):
                name = line[2:].strip()
            elif line.startswith('V:'):
                ver = line[2:].strip()
    if name:
        pkgs.append((name, ver))
    return pkgs


def find_apks(bin_dir):
    by_nv, by_name = {}, {}
    for base, _dirs, files in os.walk(bin_dir):
        for fn in files:
            if not fn.endswith('.apk'):
                continue
            stem = fn[:-4]
            full = os.path.join(base, fn)
            by_name.setdefault(stem.split('-')[0], full)
            by_nv[stem] = full
    return by_nv, by_name


def main():
    root, bin_dir, apk = sys.argv[1:4]
    pkgs = installed_packages(root)
    by_nv, by_name = find_apks(bin_dir)
    modes = {}
    with tempfile.TemporaryDirectory(prefix='apkmodes-') as tmp:
        for name, ver in pkgs:
            path = by_nv.get(f'{name}-{ver}') or by_name.get(name)
            if not path:
                continue
            dest = os.path.join(tmp, 'x')
            shutil.rmtree(dest, ignore_errors=True)
            os.makedirs(dest)
            subprocess.run([apk, '--allow-untrusted', 'extract', '--no-chown',
                            '--destination', dest, path],
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                           check=False)
            for base, dirs, files in os.walk(dest):
                for fn in files:
                    p = os.path.join(base, fn)
                    try:
                        st = os.lstat(p)
                    except OSError:
                        continue
                    if not stat.S_ISREG(st.st_mode):
                        continue
                    rel = os.path.relpath(p, dest)
                    modes[rel] = stat.S_IMODE(st.st_mode)
            shutil.rmtree(dest, ignore_errors=True)

    secrets = {'etc/shadow', 'etc/ppp/chap-secrets', 'etc/ppp/pap-secrets',
               'etc/urandom.seed'}
    fixed = 0
    for base, dirs, files in os.walk(root):
        for d in dirs:
            p = os.path.join(base, d)
            try:
                st = os.lstat(p)
                if stat.S_ISDIR(st.st_mode):
                    os.chmod(p, 0o700 if os.path.relpath(p, root) == 'root' else 0o755)
            except OSError:
                pass
        for fn in files:
            p = os.path.join(base, fn)
            try:
                st = os.lstat(p)
            except OSError:
                continue
            if not stat.S_ISREG(st.st_mode):
                continue
            rel = os.path.relpath(p, root)
            want = modes.get(rel)
            if want is None:
                cur = stat.S_IMODE(st.st_mode)
                if cur & 0o400 and (cur & 0o050) == 0:
                    want = cur | 0o044
                elif (cur & 0o111) == 0o101:
                    want = cur | 0o050
                else:
                    continue
            # ubusd_acl_load() rejects any ACL file with S_IWOTH|S_IWGRP|S_IXOTH
            # or non-root owner, so 0755/0705 makes ubusd skip all ACLs and every
            # non-root service (pppd/odhcpd/dnsmasq) fails ubus calls with Not found.
            if (rel.startswith('usr/share/acl.d/') or
                    rel.startswith('usr/share/rpcd/acl.d/')) and rel.endswith('.json'):
                want = 0o644
            elif rel in secrets or rel.startswith('etc/dropbear/') or (
                    rel.startswith('etc/ssh/') and '_key' in rel):
                want = 0o600
            if stat.S_IMODE(st.st_mode) != want:
                os.chmod(p, want)
                fixed += 1
    print(f'normalize-rootfs-modes: {len(pkgs)} packages, {len(modes)} mode entries, {fixed} files fixed')


if __name__ == '__main__':
    main()
