#!/bin/sh
# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
# Step 6 · eMMC (Q399 = 1): builds Raspberry Pi's rpiboot (github.com/raspberrypi/usbboot, Apache-2.0) for this Linux
# computer and puts it, with the mass-storage-gadget64 boot files (Raspberry Pi firmware licence), in apps/desktop/rpiboot/.
# Used by the "Desktop installers" workflow and by hand. Needs: git, make, gcc, pkg-config, libusb-1.0-0-dev.
set -eu
REF=7def881b7caade5044528a886d5d7c84b64d9ec3 # usbboot master 2026-12-11 (CM4 + CM5)
here=$(cd "$(dirname "$0")/.." && pwd)
case $(uname -m) in x86_64) arch=x64 ;; aarch64) arch=arm64 ;; *) echo "unsupported: $(uname -m)" >&2; exit 1 ;; esac
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
git -c advice.detachedHead=false clone -q --filter=blob:none https://github.com/raspberrypi/usbboot.git "$work/usbboot"
git -C "$work/usbboot" -c advice.detachedHead=false checkout -q "$REF"
make -C "$work/usbboot" -s rpiboot
out="$here/rpiboot"
rm -rf "$out/linux-$arch" "$out/mass-storage-gadget64"
mkdir -p "$out/linux-$arch" "$out/mass-storage-gadget64"
install -m 755 "$work/usbboot/rpiboot" "$out/linux-$arch/rpiboot"
# -L: the gadget folder links bootfiles.bin from ../firmware
for f in boot.img bootfiles.bin config.txt; do cp -L "$work/usbboot/mass-storage-gadget64/$f" "$out/mass-storage-gadget64/$f"; done
cp "$work/usbboot/LICENSE" "$out/LICENSE"
cp "$work/usbboot/LICENSE.firmware" "$out/LICENSE.firmware"
echo "$REF" > "$out/VERSION"
echo "rpiboot ($REF) → $out/linux-$arch"
