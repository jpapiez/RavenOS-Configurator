#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
#
# RavenOS option B (PROCESS.md "Option B in the app"): the Pi installs the pieces picked in
# Raven 3D Tech Tools on its first start. The app wrote this script, choices.json, the starter printer.cfg and
# the copy of the RavenOS folder to /boot/firmware/r3dtech/ (step 6). T9: no RatOS, no configurator fork. Grown from RavenOS/build/phase0-install.sh
# (bench-proven 2026-12-04) and the old image modules.
#
#   r3dtech-install.sh setup   (cloud-init runcmd, as root) copy to /opt/r3dtech, start the services
#   r3dtech-install.sh run     (r3dtech-install.service) install every piece not yet done
#
# Progress: /var/lib/r3dtech/pieces ("id|label" per line) + state/<id> ("wait|run|done|fail start end").
# r3dtech-status.py serves it to the app on port 7130. A failed piece stops the run; the app's Retry
# restarts the service, which skips the pieces already done.
set -Eeuo pipefail

BOOT_DIR=/boot/firmware/r3dtech
OPT=/opt/r3dtech
VAR=/var/lib/r3dtech
LOG=/var/log/r3dtech-install.log
STATUS_PORT=7130

cmd="${1:-}"

# ---- setup: runs once from cloud-init ------------------------------------------------------------
if [ "$cmd" = setup ]; then
    # Q313: the Pi's first start rewrites cmdline.txt (Wi-Fi country) and then trims the boot partition, which wipes the
    # old copy at once. Until Linux writes the new one for good (up to 30 s), a power cut leaves a cmdline.txt of zeros
    # and the Pi won't start. Write it now (cloud-init's bootcmd does the same, earlier).
    sync
    # Q671 (user 2026-12-22): cloud-init's own log holds the pi password in plain text (seen on the 500). Setup runs in
    # cloud-final, after the password was set, so the log written from here on no longer has it.
    rm -f /var/log/cloud-init.log
    # Q675 (user 2026-12-23): cloud-init re-reads the boot files and writes its log again on every boot, with the
    # password back in it. Its job is done after this first boot (hostname, user, SSH key and network are written for
    # good), so it's switched off from the next boot on; this boot carries on. Proven on the bench Pi .15 (2026-12-23):
    # no log after a restart, network, SSH, Klipper and Moonraker up, no failed services.
    touch /etc/cloud/cloud-init.disabled
    sync
    # Q675 follow-up (user 2026-12-23: "remove the passwords"): the boot partition is readable by anyone holding the
    # drive. The pi password (user-data, chpasswd) and the Wi-Fi password (network-config) were only needed for this
    # first boot: Linux keeps its own hash, the network keeps its own root-only copy, the app its own encrypted copy.
    # Only after cloud-init is off: it would otherwise rebuild the network from a network-config without the password.
    sed -i '/^    password: /d' /boot/firmware/user-data 2>/dev/null || true
    sed -i '/^          password: /d' /boot/firmware/network-config 2>/dev/null || true
    sync
    mkdir -p "$OPT" "$VAR/state"
    cp "$BOOT_DIR/r3dtech-install.sh" "$BOOT_DIR/r3dtech-status.py" "$BOOT_DIR/choices.json" "$OPT/"
    [ -f "$BOOT_DIR/printer.cfg" ] && cp "$BOOT_DIR/printer.cfg" "$OPT/"
    [ -d "$BOOT_DIR/theme" ] && cp -r "$BOOT_DIR/theme" "$OPT/"
    chmod 755 "$OPT/r3dtech-install.sh"
    cat > /etc/systemd/system/r3dtech-status.service <<EOF
[Unit]
Description=Raven 3D Tech: install progress for the app (port $STATUS_PORT)
After=network.target

[Service]
ExecStart=/usr/bin/python3 $OPT/r3dtech-status.py $STATUS_PORT
Restart=always

[Install]
WantedBy=multi-user.target
EOF
    # No After=cloud-final.service: cloud-final runs after multi-user.target, so it made an ordering cycle and
    # systemd dropped this job on every later boot (a power cut mid-install never resumed). Setup runs inside
    # cloud-final's runcmd anyway, after the deferred files are written.
    cat > /etc/systemd/system/r3dtech-install.service <<EOF
[Unit]
Description=Raven 3D Tech: install the picked pieces (first start)
Wants=network-online.target
After=network-online.target time-sync.target

[Service]
Type=oneshot
ExecStart=$OPT/r3dtech-install.sh run
TimeoutStartSec=infinity

[Install]
WantedBy=multi-user.target
EOF
    systemctl daemon-reload
    systemctl enable -q r3dtech-status r3dtech-install
    systemctl start --no-block r3dtech-status r3dtech-install
    echo "[$(date +%T)] setup: services started" >> "$LOG"
    exit 0
fi

[ "$cmd" = run ] || [ "$cmd" = piece ] || { echo "usage: $0 setup|run" >&2; exit 2; }

# ---- run: the pieces ----------------------------------------------------------------------------
exec >> "$LOG" 2>&1
CHOICES="$OPT/choices.json"
ch() {
    python3 - "$CHOICES" "$1" <<'PY'
import json, sys
v = json.load(open(sys.argv[1]))
for k in sys.argv[2].split("."):
    v = v[k]
print(str(v).lower() if isinstance(v, bool) else v)
PY
}

U="$(ch user)"
H="/home/$U"
PD="$H/printer_data"
WEBUI=mainsail  # Fluidd dropped (Q49 = 3); older choices files may still say fluidd
SCREEN="$(ch screen)"
CAMERA="$(ch camera)"
# Q296: timelapse only with the camera; choices files from before Q296 have no "timelapse" (they always installed it)
TIMELAPSE="$(ch timelapse 2>/dev/null || echo "$CAMERA")"
[ "$CAMERA" = true ] || TIMELAPSE=false
BITRATE="$(ch comms.bitrate)"
export DEBIAN_FRONTEND=noninteractive
# A/B layout (docs/design-ab-upgrades.md): the app put the system on partition 5
ROOT_DEV="$(findmnt -no SOURCE /)"
[ "$(cat "/sys/class/block/$(basename "$ROOT_DEV")/partition" 2>/dev/null)" = 5 ] && AB=true || AB=false

say() { echo "[$(date +%T)] $*"; }
# Seconds since boot: the wall clock jumps when NTP syncs right after the first boot (a 94,919 s
# "System packages" on the first real run). r3dtech-status.py reports "now" on the same clock.
mono() { cut -d. -f1 /proc/uptime; }
as_user() { runuser -u "$U" -- env HOME="$H" "$@"; }
# Every piece we install gets a Moonraker update entry, or Mainsail never offers its updates.
# update_entry <name> <path that must exist> <body lines on stdin>
update_entry() {
    local conf="$PD/config/moonraker.conf"
    [ -e "$2" ] || { say "update: $1 not installed, no update entry"; return 0; }
    grep -q "^\[update_manager $1\]" "$conf" && return 0
    { printf '\n[update_manager %s]\n' "$1"; cat; } >> "$conf"
    chown "$U:$U" "$conf"
    say "update: $1 added to Moonraker's update list"
}
apt_get() {
    # apt may still be busy with cloud-init's own jobs right after boot
    local i
    for i in $(seq 1 60); do
        if apt-get -o DPkg::Lock::Timeout=60 -q "$@"; then return 0; fi
        [ "$i" -lt 3 ] || return 1
        sleep 10
    done
}

# Piece list: only what choices.json asks for.
[ "$cmd" = piece ] || {
WEBUI_LABEL=Mainsail
{
    if [ "$AB" = true ]; then echo "drive|Two systems + data"; fi
    echo "system|System packages"
    echo "klipper|Klipper host MCU"
    echo "moonraker|Moonraker"
    echo "webui|$WEBUI_LABEL"
    echo "can|CAN software"
    echo "ravenos|RavenOS folder"
    [ "$SCREEN" = klipperscreen ] && echo "screen|KlipperScreen"
    [ "$CAMERA" = true ] && echo "camera|Camera (crowsnest)"
    [ "$TIMELAPSE" = true ] && echo "timelapse|Timelapse"
    echo "addons|RavenOS System"
    echo "finish|Start everything + check"
} > "$VAR/pieces"
}

done_already() { [ -f "$VAR/state/$1" ] && read -r s _ < "$VAR/state/$1" && [ "$s" = done ]; }
# state file: "<state> <start> <end>", seconds since boot (mono)
setstate() { printf '%s %s %s\n' "$2" "${3:-}" "${4:-}" > "$VAR/state/$1.tmp" && mv "$VAR/state/$1.tmp" "$VAR/state/$1"; }

# ---- pieces ---------------------------------------------------------------------------------
# A/B layout, only here because only the Pi knows the drive: enlarge system A (5), add system B (6) and data (7), and put
# printer_data on the data partition. Every step checks first, so a power cut in between can be continued.
piece_drive() {
    local disk id total end slot s4 s5 s6 s7 d7 pre
    disk="/dev/$(lsblk -no PKNAME "$ROOT_DEV" | head -1)"
    case "$disk" in *[0-9]) pre="${disk}p" ;; *) pre="$disk" ;; esac
    d7="${pre}7"
    if [ ! -b "$d7" ]; then
        local dump; dump="$(sfdisk -d "$disk")"
        at() { sed -n "s|^${pre}$1 : start= *\([0-9]*\), size= *\([0-9]*\).*|\\$2|p" <<< "$dump"; }
        total="$(blockdev --getsz "$disk")"
        end=$(( total < 4294967295 ? total : 4294967295 ))       # the most this partition table can hold (2 TB)
        slot=$(( total >= 110000000 ? 33554432 : 20971520 ))     # 16 GB each on 64 GB+ drives, else 10 GB
        s4="$(at 4 1)" s5="$(at 5 1)"
        s6=$(( s5 + slot + 2048 )) s7=$(( s5 + 2 * slot + 4096 ))
        [ -n "$s4" ] && [ -n "$s5" ] && [ $(( end - s7 )) -gt 4194304 ] || { say "drive: too small for two systems"; return 1; }
        sfdisk -q --force --no-reread --no-tell-kernel "$disk" <<EOF
label: dos
label-id: $(sed -n 's/^label-id: //p' <<< "$dump")
unit: sectors
${pre}1 : start=$(at 1 1), size=$(at 1 2), type=c
${pre}2 : start=$(at 2 1), size=$(at 2 2), type=c
${pre}3 : start=$(at 3 1), size=$(at 3 2), type=c
${pre}4 : start=$s4, size=$(( end - s4 )), type=f
${pre}5 : start=$s5, size=$slot, type=83
${pre}6 : start=$s6, size=$slot, type=83
${pre}7 : start=$s7, size=$(( end - s7 )), type=83
EOF
        # A freshly written drive: whatever sits where partition 7 lands (an earlier install's printer_data, HelixScreen
        # leftovers, backups) is not ours to keep. The marker survives a power cut until the new data partition is made.
        touch "$VAR/state/drive-new"
        partx -u "$disk"
        udevadm settle
        [ -b "$d7" ] || { say "drive: the data partition didn't appear"; return 1; }
    fi
    resize2fs "$ROOT_DEV"
    if [ -f "$VAR/state/drive-new" ] || [ "$(blkid -p -s TYPE -o value "$d7" || true)" != ext4 ]; then
        mountpoint -q "$PD" && umount "$PD"
        mountpoint -q /data && umount /data
        wipefs -q -a "$d7"
        mkfs.ext4 -q -F -L data "$d7"
        rm -f "$VAR/state/drive-new"
    fi
    id="$(blkid -s PTUUID -o value "$disk")"
    mkdir -p /data
    # nofail: a broken data partition must not stop the Pi from starting; before Klipper and Moonraker when it's fine
    grep -q "^PARTUUID=$id-07 " /etc/fstab || cat >> /etc/fstab <<EOF
PARTUUID=$id-07 /data ext4 defaults,noatime,nofail,x-systemd.device-timeout=30 0 2
/data/printer_data $PD none bind,nofail,x-systemd.requires-mounts-for=/data,x-systemd.before=klipper.service,x-systemd.before=moonraker.service 0 0
EOF
    systemctl daemon-reload
    mountpoint -q /data || mount /data
    install -d -o "$U" -g "$U" /data/printer_data "$PD"
    mountpoint -q "$PD" || mount "$PD"
    say "drive: $(df -h --output=size / | tail -1 | tr -d ' ') system, $(df -h --output=size /data | tail -1 | tr -d ' ') data"
}

# KlipperScreen's own apt lists (X11 backend), read from its installer so they stay in step with upstream.
# Installed in our one apt run instead of KlipperScreen's six (one apt update + one man-db pass, not six).
# Prints nothing when the installer can't be read; then KlipperScreen installs its packages itself as before.
KS_RAW=https://raw.githubusercontent.com/KlipperScreen/KlipperScreen/master/scripts/KlipperScreen-install.sh
ks_packages() {
    local src v list="" p out=""
    src="$(curl -fsSL --max-time 20 "$KS_RAW" 2>/dev/null)" || return 0
    for v in XSERVER PKGLIST PYGOBJECT MISC OPTIONAL; do
        list="$list $(printf '%s\n' "$src" | sed -n "s/^$v=\"\(.*\)\"\$/\1/p" | head -1)"
    done
    [ -e /sys/class/tty/tty7 ] && [ -c /dev/tty7 ] && list="$list kbd" # as KlipperScreen does
    # Only packages this OS has: one missing name must not stop the whole step (KlipperScreen skips them too)
    for p in $list; do
        apt-cache policy "$p" 2>/dev/null | grep -q 'Candidate: [^(]' && out="$out $p"
    done
    echo "$out"
}

piece_system() {
    # A printer never needs the manual-page index: every apt run rebuilt it (10× in run 2) and later updates
    # would too. Off for good, also in debconf so a man-db upgrade doesn't switch it back on (Q371).
    echo "man-db man-db/auto-update boolean false" | debconf-set-selections
    rm -f /var/lib/man-db/auto-update
    systemctl disable -q --now man-db.timer 2>/dev/null || true
    apt_get update
    local ks=""
    if [ "$SCREEN" = klipperscreen ]; then
        ks="$(ks_packages)"
        if [ -n "$ks" ]; then say "KlipperScreen packages go in this step:$ks"
        else say "KlipperScreen package list not readable, KlipperScreen installs its own"; fi
    fi
    # Klipper (+ board flashing in step 9), Moonraker, nginx, CAN, camera basics (T9: no Node, the fork is gone)
    # shellcheck disable=SC2086
    apt_get install -y git virtualenv python3-dev python3-venv libffi-dev build-essential libncurses-dev \
        libusb-dev libusb-1.0-0-dev pkg-config avrdude gcc-avr binutils-avr avr-libc \
        stm32flash dfu-util libnewlib-arm-none-eabi gcc-arm-none-eabi binutils-arm-none-eabi \
        libopenjp2-7 libsodium-dev zlib1g-dev libjpeg-dev packagekit wireless-tools iw curl liblmdb-dev \
        nginx unzip can-utils python3-serial $ks
    [ -n "$ks" ] && touch "$VAR/ks-packages" # piece_screen then skips KlipperScreen's own package step
    say "python $(python3 --version 2>&1 | cut -d' ' -f2)"
}


# The private RavenOS folder repo comes as a shallow .git copy from the PC (choices.json "sources"); origin stays GitHub.
unpack_repo() { # <name in sources> <target dir>
    local tgz origin branch
    tgz="$BOOT_DIR/$(ch "sources.$1.file")"
    origin="$(ch "sources.$1.origin")"
    branch="$(ch "sources.$1.branch")"
    if [ ! -d "$2/.git" ]; then
        rm -rf "$2.part"
        if [ -f "$tgz" ]; then # copied from the PC (our own builds)
            mkdir -p "$2.part"
            tar -xzf "$tgz" -C "$2.part"
        else
            as_user env GIT_TERMINAL_PROMPT=0 git clone -q --branch "$branch" "$origin" "$2.part"
        fi
        mv "$2.part" "$2"
    fi
    chown -R "$U:$U" "$2"
    as_user git -C "$2" checkout -q -f "$branch"
    as_user git -C "$2" remote set-url origin "$origin"
    say "$1: $branch @ $(as_user git -C "$2" describe --tags --always)"
}

piece_klipper() {
    # mainline Klipper straight from GitHub (Q21): full clone on its branch, so Moonraker can update it
    local origin branch
    origin="$(ch klipper.origin)"; branch="$(ch klipper.branch)"
    if [ ! -d "$H/klipper/.git" ]; then
        rm -rf "$H/klipper.part"
        as_user git clone -q --branch "$branch" "$origin" "$H/klipper.part"
        mv "$H/klipper.part" "$H/klipper"
    fi
    say "klipper: $branch @ $(as_user git -C "$H/klipper" describe --tags --always)"
    [ -d "$H/klippy-env" ] || as_user python3 -m venv "$H/klippy-env"
    as_user "$H/klippy-env/bin/pip" install -q --upgrade pip
    as_user "$H/klippy-env/bin/pip" install -q -r "$H/klipper/scripts/klippy-requirements.txt"
    as_user "$H/klippy-env/bin/python" -m compileall -q "$H/klipper/klippy" >/dev/null
    as_user "$H/klippy-env/bin/python" -c "import sys; sys.path.insert(0, '$H/klipper/klippy'); import chelper; chelper.get_ffi()"
    as_user mkdir -p "$PD"/{config,logs,gcodes,systemd,comms,database}
    # host MCU (the Pi itself as a Klipper MCU, e.g. for an ADXL345 on its SPI), RatOS's service name
    as_user bash -c "cd '$H/klipper' && printf 'CONFIG_MACH_LINUX=y\n' > .config && make olddefconfig >/dev/null && make -j\$(nproc) >/dev/null"
    install -m 755 "$H/klipper/out/klipper.elf" /usr/local/bin/klipper_mcu
    cp "$H/klipper/scripts/klipper-mcu.service" /etc/systemd/system/klipper_mcu.service
    cat > "$PD/systemd/klipper.env" <<EOF
KLIPPER_ARGS="$H/klipper/klippy/klippy.py $PD/config/printer.cfg -I $PD/comms/klippy.serial -l $PD/logs/klippy.log -a $PD/comms/klippy.sock"
EOF
    chown "$U:$U" "$PD/systemd/klipper.env"
    cat > /etc/systemd/system/klipper.service <<EOF
[Unit]
Description=Klipper 3D Printer Firmware
After=network-online.target
Wants=udev.target network-online.target

[Service]
Type=simple
User=$U
EnvironmentFile=$PD/systemd/klipper.env
ExecStart=$H/klippy-env/bin/python \$KLIPPER_ARGS
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
EOF
    systemctl daemon-reload
    systemctl enable -q klipper klipper_mcu
}

piece_moonraker() {
    if [ ! -d "$H/moonraker/.git" ]; then
        as_user git clone -q https://github.com/Arksine/moonraker.git "$H/moonraker"
    fi
    as_user git -C "$H/moonraker" fetch -q --tags
    local ref; ref="$(as_user git -C "$H/moonraker" describe --tags --abbrev=0 origin/master)"
    # the latest release, but on branch master: a bare tag checkout is a "detached HEAD" and
    # Moonraker's update manager then refuses to update itself
    as_user git -C "$H/moonraker" checkout -q -B master "$ref"
    as_user git -C "$H/moonraker" branch -q -u origin/master
    say "moonraker: $ref"
    [ -d "$H/moonraker-env" ] || as_user python3 -m venv "$H/moonraker-env"
    as_user "$H/moonraker-env/bin/pip" install -q --upgrade pip
    as_user "$H/moonraker-env/bin/pip" install -q -r "$H/moonraker/scripts/moonraker-requirements.txt"
    cat > "$PD/systemd/moonraker.env" <<EOF
MOONRAKER_ARGS="-m moonraker -d $PD"
PYTHONPATH="$H/moonraker"
EOF
    [ -f "$PD/config/moonraker.conf" ] || cat > "$PD/config/moonraker.conf" <<EOF
[server]
host: 0.0.0.0
port: 7125
klippy_uds_address: $PD/comms/klippy.sock

[authorization]
trusted_clients:
    10.0.0.0/8
    127.0.0.0/8
    169.254.0.0/16
    172.16.0.0/12
    192.168.0.0/16
cors_domains:
    *.local
    *://localhost
    *://localhost:*

[octoprint_compat]
[history]
[file_manager]
enable_object_processing: True

[machine]
provider: systemd_dbus

[update_manager]
refresh_interval: 168
EOF
    chown -R "$U:$U" "$PD"
    # Only services that are really installed: a picked-out piece here makes Moonraker look for it (Q370).
    {
        printf 'klipper\nklipper_mcu\nmoonraker\nnginx\n'
        [ "$SCREEN" = klipperscreen ] && echo KlipperScreen
        [ "$CAMERA" = true ] && echo crowsnest
    } > "$PD/moonraker.asvc"
    chown "$U:$U" "$PD/moonraker.asvc"
    cat > /etc/systemd/system/moonraker.service <<EOF
[Unit]
Description=API Server for Klipper
Requires=network-online.target
After=network-online.target

[Service]
Type=simple
User=$U
SupplementaryGroups=moonraker-admin
EnvironmentFile=$PD/systemd/moonraker.env
ExecStart=$H/moonraker-env/bin/python \$MOONRAKER_ARGS
WorkingDirectory=$H/moonraker
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
EOF
    getent group moonraker-admin >/dev/null || groupadd -f moonraker-admin
    usermod -aG moonraker-admin,tty,dialout "$U"
    as_user bash "$H/moonraker/scripts/set-policykit-rules.sh" --disable-systemctl >/dev/null 2>&1 || say "moonraker: policykit rules failed (not fatal)"
    systemctl daemon-reload
    systemctl enable -q moonraker
}

piece_webui() {
    local dir="$H/$WEBUI" url repo
    url=https://github.com/mainsail-crew/mainsail/releases/latest/download/mainsail.zip; repo=mainsail-crew/mainsail
    rm -rf "$dir" && as_user mkdir -p "$dir"
    curl -fsSL --retry 3 "$url" -o /tmp/r3dtech-webui.zip
    as_user unzip -q -o /tmp/r3dtech-webui.zip -d "$dir" && rm -f /tmp/r3dtech-webui.zip
    # Q16: our green Raven 3D Tech theme (copied from the app), never RatOS-theme.
    # Mainsail reads default.json only on its very first start, so it
    # goes in here, before nginx serves the page.
    if [ "$WEBUI" = mainsail ]; then
        if [ -d "$OPT/theme" ]; then
            as_user mkdir -p "$PD/config/.theme"
            cp "$OPT/theme/"* "$PD/config/.theme/"
            # Mainsail's sidebar (.theme/navi.json): Q42 "Configurator" → /r3dtech/open/ (opens the desktop app,
            # hidden on touch devices by custom.css); T5 "Realtime Analysis" → /r3dtech/analysis/ (our page in
            # the RavenOS folder). Merged by title, so a re-run or an older printer keeps the user's own entries.
            # VAOC is added by the Configurator only when the printer is an IDEX (hardware decides). "System safety"
            # → /r3dtech/system/ only on an A/B drive (design-ab-upgrades.md §9, Q289 = 1).
            # "Screen" → /r3dtech/screen/ only with KlipperScreen (rotation, Q297 = 3).
            R3D_AB="$AB" R3D_SCREEN="$SCREEN" python3 - "$PD/config/.theme/navi.json" <<'PY'
import json, os, sys
p = sys.argv[1]
try:
    items = json.load(open(p)) if os.path.exists(p) else []
except ValueError:
    items = []
ours = [
    {"title": "Configurator", "href": "/r3dtech/open/", "target": "", "position": 80,
     "icon": "M3,17V19H9V17H3M3,5V7H13V5H3M13,21V19H21V17H13V15H11V21H13M7,9V11H3V13H7V15H9V9H7M21,13V11H11V13H21M15,9H17V7H21V5H17V3H15V9Z"},
    {"title": "Realtime Analysis", "href": "/r3dtech/analysis/", "target": "", "position": 81,
     "icon": "M9.96,11.31C10.82,8.1 11.5,6 13,6C14.5,6 15.18,8.1 16.04,11.31C17,14.92 18.1,19 22,19V17C19.8,17 19,14.54 17.97,10.8C17.08,7.46 16.15,4 13,4C9.85,4 8.92,7.46 8.03,10.8C7.03,14.54 6.2,17 4,17V2H2V22H22V20H4V19C7.9,19 9,14.92 9.96,11.31Z"},
]
if os.environ.get("R3D_AB") == "true":
    ours.append({"title": "System safety", "href": "/r3dtech/system/", "target": "", "position": 82,
                 "icon": "M12,1L3,5V11C3,16.55 6.84,21.74 12,23C17.16,21.74 21,16.55 21,11V5L12,1M10,17L6,13L7.41,11.59L10,14.17L16.59,7.58L18,9L10,17Z"})
if os.environ.get("R3D_SCREEN") == "klipperscreen":
    ours.append({"title": "Screen", "href": "/r3dtech/screen/", "target": "", "position": 83,
                 "icon": "M7.5,21.5C4.25,19.94 1.91,16.76 1.55,13H0.05C0.56,19.16 5.71,24 12,24L12.66,23.97L8.85,20.16M14.83,21.19L2.81,9.17L9.17,2.81L21.19,14.83M10.23,1.75C9.64,1.16 8.69,1.16 8.11,1.75L1.75,8.11C1.16,8.7 1.16,9.65 1.75,10.23L13.77,22.25C14.36,22.84 15.31,22.84 15.89,22.25L22.25,15.89C22.84,15.3 22.84,14.35 22.25,13.77L10.23,1.75M16.5,2.5C19.75,4.07 22.09,7.24 22.45,11H23.95C23.44,4.84 18.29,0 12,0L11.34,0.03L15.15,3.84L16.5,2.5Z"})
for o in ours:
    items = [i for i in items if i.get("title") != o["title"]] + [o]
items.sort(key=lambda i: i.get("position", 0))
json.dump(items, open(p, "w"), indent=2)
PY
            chown -R "$U:$U" "$PD/config/.theme"
        else
            say "webui: theme missing from the app copy (not fatal)"
        fi
    fi
    grep -q "^\[update_manager $WEBUI\]" "$PD/config/moonraker.conf" || cat >> "$PD/config/moonraker.conf" <<EOF

[update_manager $WEBUI]
type: web
channel: stable
repo: $repo
path: ~/$WEBUI
EOF
    # nginx: the web page on port 80, Moonraker's API, /r3dtech/ → our pages (Q67: pages/ in the RavenOS folder,
    # updated with it), /klippysocket → Klipper's API for the accelerometer stream (T5)
    cat > /etc/nginx/sites-available/r3dtech <<EOF
upstream apiserver { server 127.0.0.1:7125; }
map \$http_upgrade \$connection_upgrade { default upgrade; '' close; }
server {
    listen 80 default_server;
    root $dir;
    index index.html;
    client_max_body_size 1024m;
    location / { try_files \$uri \$uri/ /index.html; }
    location = /index.html { add_header Cache-Control "no-store, no-cache, must-revalidate"; }
    location /websocket {
        proxy_pass http://apiserver/websocket;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$connection_upgrade;
        proxy_set_header Host \$http_host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_read_timeout 86400;
    }
    # Moonraker's bridge to Klipper's API: the Realtime Analysis page streams the accelerometer through it
    location /klippysocket {
        proxy_pass http://apiserver/klippysocket;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$connection_upgrade;
        proxy_set_header Host \$http_host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_read_timeout 86400;
    }
    location ~ ^/(printer|api|access|machine|server)/ {
        proxy_pass http://apiserver\$request_uri;
        proxy_set_header Host \$http_host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Scheme \$scheme;
    }
    # crowsnest cameras (cam 1 = :8080 … cam 4 = :8083); the VAOC page needs /webcam on this
    # origin to draw its MJPEG fallback (Q29). Unbuffered, or the MJPEG stream stalls.
    location /webcam/ { proxy_pass http://127.0.0.1:8080/; proxy_buffering off; postpone_output 0; }
    location /webcam2/ { proxy_pass http://127.0.0.1:8081/; proxy_buffering off; postpone_output 0; }
    location /webcam3/ { proxy_pass http://127.0.0.1:8082/; proxy_buffering off; postpone_output 0; }
    location /webcam4/ { proxy_pass http://127.0.0.1:8083/; proxy_buffering off; postpone_output 0; }
    location /r3dtech/ { alias $PD/config/RavenOS/pages/; index index.html; }
}
EOF
    ln -sf /etc/nginx/sites-available/r3dtech /etc/nginx/sites-enabled/r3dtech
    rm -f /etc/nginx/sites-enabled/default
    chmod o+x "$H" "$PD" "$PD/config"
    nginx -t -q
    systemctl enable -q nginx
}

piece_can() {
    # Always built in (PROCESS.md step 2): moving to CAN or Mix later needs no rebuild.
    # 25-can.network (bitrate from step 2) was written by cloud-init from the boot files.
    [ -f /etc/systemd/network/25-can.network ] || printf '[Match]\nName=can*\n\n[CAN]\nBitRate=%s\n\n[Link]\nRequiredForOnline=no\n' "$BITRATE" > /etc/systemd/network/25-can.network
    echo 'SUBSYSTEM=="net", ACTION=="change|add", KERNEL=="can*", ATTR{tx_queue_len}="1024"' > /etc/udev/rules.d/10-r3dtech-can.rules
    systemctl enable -q systemd-networkd
    systemctl mask -q systemd-networkd-wait-online.service
    say "can: $BITRATE bit/s, txqueuelen 1024"
    # Katapult on every Pi (Q191 = always): moving a board from USB to CAN later needs nothing installed by hand.
    # Its flashtool queries the bus and flashes over CAN (ravenos-flash.sh). Full clone, so Moonraker can update it.
    if [ ! -d "$H/katapult/.git" ]; then
        rm -rf "$H/katapult.part"
        as_user git clone -q https://github.com/Arksine/katapult.git "$H/katapult.part"
        mv "$H/katapult.part" "$H/katapult"
    fi
    say "katapult: $(as_user git -C "$H/katapult" describe --tags --always)"
    update_entry katapult "$H/katapult/.git" <<EOF
type: git_repo
path: $H/katapult
origin: https://github.com/Arksine/katapult.git
is_system_service: False
EOF
}

# T9 (design-t9 §2): what RatOS's install scripts did that a RavenOS printer still needs, our own way. Runs after the
# RavenOS folder and the camera: VAOC camera name, camera watchdog (with crowsnest), ModemManager off
# (scripts/ravenos-system.sh, also used by retire-ratos.sh). Add-ons the hardware needs (Beacon …) come after step 9.
piece_addons() {
    bash "$PD/config/RavenOS/scripts/ravenos-system.sh" "$U"
    # Q297 = 3: the screen rotation picked in step 4 (choices files from before it have none = normal)
    local rot
    rot="$(ch screenRotation 2>/dev/null || echo 0)"
    if [ "$SCREEN" = klipperscreen ] && [ "$rot" != 0 ] && [ -x /usr/local/sbin/ravenos-screen ]; then
        /usr/local/sbin/ravenos-screen rotate "$rot"
    fi
}

# The RavenOS config folder (T2): our macros, IDEX, VAOC and the Configurator's per-printer files
# (printer/, settings/: git-ignored). Copied from the PC while the repo is private (Q53); until it goes
# public the app's step 8 updates it from the PC (Q190 = 2), after that Mainsail through Moonraker.
piece_ravenos() {
    unpack_repo ravenos "$PD/config/RavenOS"
    # T9: the first printer.cfg (from the app: our layout, [include RavenOS/starter.cfg]) until step 9 writes the real one
    if [ ! -f "$PD/config/printer.cfg" ] && [ -f "$OPT/printer.cfg" ]; then
        install -o "$U" -g "$U" -m 644 "$OPT/printer.cfg" "$PD/config/printer.cfg"
        say "ravenos: starter printer.cfg"
    fi
    # our own Klipper modules (raven_hybrid_corexy, Q86), linked so they update with the folder. Third-party modules
    # (TMC Autotune, the TMC4671's) come from the app's save, only where they're used (Q593).
    as_user bash "$PD/config/RavenOS/scripts/link-klipper-modules.sh" "$H/klipper"
    # ...and again before every Klipper start (T6 step 7): Klipper restarts after every RavenOS update
    # (managed_services) and after every save, so a module an update adds is linked by itself. "-" = a failure
    # never stops Klipper. Runs as Klipper's own user.
    mkdir -p /etc/systemd/system/klipper.service.d
    cat > /etc/systemd/system/klipper.service.d/ravenos-modules.conf <<EOF
[Service]
ExecStartPre=-/bin/bash $PD/config/RavenOS/scripts/link-klipper-modules.sh $H/klipper
EOF
    systemctl daemon-reload
    # After a Klipper update (Q101): the hook checks whether the boards need flashing (replaces RatOS's hook, which
    # flashed by itself and skipped disableAutoFlash boards); our Moonraker part shows it under Mainsail's bell and
    # gives the Flash boards page Start/Cancel. Start runs as root through this one sudoers line.
    local R="$PD/config/RavenOS"
    as_user ln -sfn "$R/scripts/klipper-post-merge.sh" "$H/klipper/.git/hooks/post-merge"
    as_user ln -sfn "$R/moonraker/ravenos.py" "$H/moonraker/moonraker/components/ravenos.py"
    # not "untracked source" for Moonraker's updater
    grep -qxF moonraker/components/ravenos.py "$H/moonraker/.git/info/exclude" 2>/dev/null || \
        as_user bash -c "echo moonraker/components/ravenos.py >> '$H/moonraker/.git/info/exclude'"
    grep -q '^\[ravenos\]' "$PD/config/moonraker.conf" || {
        printf '\n[ravenos]\n' >> "$PD/config/moonraker.conf"
        chown "$U:$U" "$PD/config/moonraker.conf"
    }
    echo "$U ALL=(root) NOPASSWD: /usr/bin/python3 -I $R/scripts/ravenos-flash-update.py start" \
        > /etc/sudoers.d/031-ravenos-flash
    chmod 440 /etc/sudoers.d/031-ravenos-flash
    visudo -cqf /etc/sudoers.d/031-ravenos-flash || { rm -f /etc/sudoers.d/031-ravenos-flash; say "ravenos: sudoers line rejected"; return 1; }
    # Q190 = 2: only once the repo is public (GitHub answers without a login). While it's private Moonraker would mark
    # the entry invalid; the app's Updates check (step 8) sends RavenOS updates from the PC instead.
    if ! as_user env GIT_TERMINAL_PROMPT=0 GIT_ASKPASS=/bin/false timeout 30 git ls-remote -q "$(ch sources.ravenos.origin)" HEAD >/dev/null 2>&1; then
        say "ravenos: repo not public yet, updates come from the app (no Moonraker update entry)"
        return 0
    fi
    update_entry RavenOS "$PD/config/RavenOS/.git" <<EOF
type: git_repo
path: ~/printer_data/config/RavenOS
origin: $(ch sources.ravenos.origin)
primary_branch: main
is_system_service: False
managed_services: klipper
EOF
}

piece_screen() {
    # KlipperScreen is the only touch screen we install (HelixScreen removed, Q321 2026-12-12).
    if [ "$SCREEN" = klipperscreen ]; then
        [ -d "$H/KlipperScreen/.git" ] || as_user git clone -q https://github.com/KlipperScreen/KlipperScreen.git "$H/KlipperScreen"
        local ksi="$H/KlipperScreen/scripts/KlipperScreen-install.sh"
        if [ -f "$VAR/ks-packages" ] && grep -qx 'install_packages' "$ksi"; then
            # Its packages came with "System packages": run its installer without its own apt step.
            # $0 stays the real path, so the installer still finds its files next to it; nothing written to the repo.
            say "KlipperScreen: packages already installed, skipping its own package step"
            as_user env BACKEND=X SERVICE=Y NETWORK=n START=1 bash -c "$(grep -vx 'install_packages' "$ksi")" "$ksi"
        else
            as_user env BACKEND=X SERVICE=Y NETWORK=n START=1 bash "$ksi"
        fi
        # A Pi 5 has two DRM cards (v3d render + vc4 display): without this X stops with "Cannot run in
        # framebuffer mode" and KlipperScreen restarts forever (found on the 500, 2026-12-08).
        if grep -q "Raspberry Pi 5" /proc/device-tree/model 2>/dev/null; then
            mkdir -p /etc/X11/xorg.conf.d
            printf 'Section "OutputClass"\n\tIdentifier "vc4"\n\tMatchDriver "vc4"\n\tDriver "modesetting"\n\tOption "PrimaryGPU" "true"\nEndSection\n' \
                > /etc/X11/xorg.conf.d/99-vc4.conf
            systemctl restart KlipperScreen || true
        fi
        update_entry KlipperScreen "$H/KlipperScreen/.git" <<EOF
type: git_repo
path: ~/KlipperScreen
origin: https://github.com/KlipperScreen/KlipperScreen.git
virtualenv: ~/.KlipperScreen-env
requirements: scripts/KlipperScreen-requirements.txt
system_dependencies: scripts/system-dependencies.json
managed_services: KlipperScreen
EOF
    fi
}

piece_camera() {
    [ -d "$H/crowsnest/.git" ] || as_user git clone -q https://github.com/mainsail-crew/crowsnest.git "$H/crowsnest"
    (cd "$H/crowsnest" && env CROWSNEST_UNATTENDED=1 BASE_USER="$U" CROWSNEST_CONFIG_PATH="$PD/config" CROWSNEST_LOG_PATH="$PD/logs" \
        CROWSNEST_ENV_PATH="$PD/systemd" CROWSNEST_ADD_CROWSNEST_MOONRAKER=1 CROWSNEST_MOONRAKER_CONF_PATH="$PD/config/moonraker.conf" make install)
    # Q328: no backup files on a new install; crowsnest's installer keeps a dated copy of an existing crowsnest.conf
    rm -f "$PD/config/crowsnest.conf."20*
    # The cameras themselves ([cam 1] = VAOC, chamber cameras from [cam 2]) are written by cameras() in piece_finish,
    # after piece_addons gave the VAOC camera its fixed name.
}

# Timelapse (Q273 = 1, as RatOS; Q296: a switch under Camera in step 4, only with the camera on): RatOS slicer profiles call TIMELAPSE_TAKE_FRAME every layer.
# moonraker-timelapse's own installer asks questions, so the same steps by hand: ffmpeg, Moonraker's component linked in
# (like ours, hidden from Moonraker's updater), the Klipper macros linked to config/timelapse.cfg (RavenOS/ravenos.cfg
# includes it when it's there), [timelapse] with the videos under printer_data (the data partition on A/B drives).
piece_timelapse() {
    apt_get install -y ffmpeg wget
    [ -d "$H/moonraker-timelapse/.git" ] || as_user git clone -q https://github.com/mainsail-crew/moonraker-timelapse.git "$H/moonraker-timelapse"
    as_user ln -sfn "$H/moonraker-timelapse/component/timelapse.py" "$H/moonraker/moonraker/components/timelapse.py"
    grep -qxF moonraker/components/timelapse.py "$H/moonraker/.git/info/exclude" 2>/dev/null || \
        as_user bash -c "echo moonraker/components/timelapse.py >> '$H/moonraker/.git/info/exclude'"
    as_user ln -sfn "$H/moonraker-timelapse/klipper_macro/timelapse.cfg" "$PD/config/timelapse.cfg"
    as_user mkdir -p "$PD/timelapse"
    grep -q '^\[timelapse\]' "$PD/config/moonraker.conf" || {
        printf '\n[timelapse]\noutput_path: ~/printer_data/timelapse/\nframe_path: /tmp/timelapse/printer\n' >> "$PD/config/moonraker.conf"
        chown "$U:$U" "$PD/config/moonraker.conf"
    }
    update_entry timelapse "$H/moonraker-timelapse/.git" <<EOF
type: git_repo
primary_branch: main
path: ~/moonraker-timelapse
origin: https://github.com/mainsail-crew/moonraker-timelapse.git
managed_services: klipper moonraker
EOF
    say "timelapse: $(as_user git -C "$H/moonraker-timelapse" describe --tags --always)"
}

# Cameras (Q27, Q329 = 1, Q330 = 1), on a new install only: crowsnest.conf keeps crowsnest's own [crowsnest] part, the
# [cam] sections are ours (crowsnest's default [cam 1] on /dev/video0 goes).
#   [cam 1]   = VAOC camera when it's plugged in (/dev/RavenOS/vaoc-camera from ravenos-system.sh), port 8080, /webcam/;
#               never on Mainsail's Webcam page (the VAOC menu shows it). Step 9 writes it again for an IDEX.
#   [cam 2-4] = every other USB camera (chamber), ustreamer 1280x720, ports 8081-8083, fixed /dev/v4l/by-id path
#               (/dev/videoN swaps between boots), each one a Mainsail webcam (/webcamN/), which also gives Mainsail's
#               sidebar its Webcam entry.
# Q29: a Pi 5 has no hardware H264 encoder, crowsnest refuses camera-streamer there → ustreamer (VAOC page uses MJPEG).
# Needs Moonraker running.
cameras() {
    local pi5=false
    grep -q "Raspberry Pi 5" /proc/device-tree/model 2>/dev/null && pi5=true
    as_user env R3D_PI5="$pi5" python3 - "$PD/config/crowsnest.conf" <<'PY' || say "camera: setup failed (not fatal)"
import glob, json, os, re, sys, urllib.request
conf = sys.argv[1]
text = open(conf).read() if os.path.exists(conf) else "[crowsnest]\nlog_level: verbose\nno_proxy: false\n"
head = re.split(r"(?m)^\[cam ", text)[0].rstrip("\n")
vaoc = "/dev/RavenOS/vaoc-camera"
secs = []
if os.path.exists(vaoc):
    mode = "ustreamer" if os.environ.get("R3D_PI5") == "true" else "camera-streamer"
    secs.append("[cam 1]\n# VAOC camera (RavenOS IDEX nozzle alignment), keep it on port 8080\nmode: %s\nport: 8080\n"
                "device: %s\nresolution: 1920x1080\nmax_fps: 30\n" % (mode, vaoc))
    print("camera: VAOC = cam 1 on /webcam/ (%s)" % mode)
chamber = [p for p in sorted(glob.glob("/dev/v4l/by-id/*-video-index0")) if "VAOC" not in p][:3]
for n, p in enumerate(chamber, start=2):
    secs.append("[cam %d]\nmode: ustreamer\nport: %d\ndevice: %s\nresolution: 1280x720\nmax_fps: 15\n" % (n, 8079 + n, p))
open(conf, "w").write(head + "\n\n" + "\n".join(secs))
api = "http://127.0.0.1:7125/server/webcams/"
have = json.load(urllib.request.urlopen(api + "list"))["result"]["webcams"]
urls = {w.get("stream_url") for w in have}
for n, p in enumerate(chamber, start=2):
    path = "/webcam%d/" % n
    if path + "?action=stream" in urls:
        continue
    name = "Chamber" if n == 2 else "Chamber %d" % (n - 1)
    body = {"name": name, "service": "mjpegstreamer-adaptive", "target_fps": 15,
            "stream_url": path + "?action=stream", "snapshot_url": path + "?action=snapshot"}
    req = urllib.request.Request(api + "item", json.dumps(body).encode(), {"Content-Type": "application/json"})
    urllib.request.urlopen(req)
    print("camera: %s = %s on %s" % (name, os.path.basename(p), path))
PY
    systemctl restart crowsnest 2>/dev/null || true
}

# HelixScreen leftovers (Q321 removed it): its Moonraker update entry (Moonraker warns about the missing folder),
# its settings folder and its installer's moonraker.conf copy. Q328: no backup files on a new install.
helix_leftovers() {
    rm -rf "$PD/config/helixscreen" "$PD/config/moonraker.conf.bak.helixscreen"
    python3 - "$PD/config/moonraker.conf" <<'PY' || true
import re, sys
p = sys.argv[1]
t = open(p).read()
# the section plus HelixScreen's own comment lines in front of it
n = re.sub(r"(?ms)(^#[^\n]*\n)*^\[update_manager helixscreen\]\n(?:(?![\[#])[^\n]*\n?)*", "", t)
if n != t:
    open(p, "w").write(n)
    print("moonraker: HelixScreen update entry removed")
PY
}

# Q312: how the drive is split (start/boot, system A, spare B, data), in bytes, in Moonraker's database (ravenos/storage),
# so the app can show where the drive's space went. Moonraker itself only knows the disk that holds the printer files.
storage_record() {
    python3 - "/dev/$(lsblk -no PKNAME "$ROOT_DEV" | head -1)" "$AB" <<'PY' || say "storage: couldn't record the drive layout"
import json, re, subprocess, sys, urllib.request
disk, ab = sys.argv[1], sys.argv[2] == "true"
def size(dev):
    return int(subprocess.check_output(["lsblk", "-bdno", "SIZE", dev]).strip())
parts = {}
for p in subprocess.check_output(["lsblk", "-lnpo", "PATH,TYPE", disk], text=True).split("\n"):
    f = p.split()
    m = re.search(r"(\d+)$", f[0]) if len(f) == 2 and f[1] == "part" else None
    if m: parts[int(m.group(1))] = size(f[0])
if ab:
    v = {"layout": "ab", "boot": sum(parts.get(i, 0) for i in (1, 2, 3)), "system": parts[5], "spare": parts[6], "data": parts[7]}
else:
    v = {"layout": "standard", "boot": parts.get(1, 0), "system": parts[2]}
v["disk"] = size(disk)
req = urllib.request.Request("http://localhost:7125/server/database/item", method="POST", headers={"Content-Type": "application/json"},
                             data=json.dumps({"namespace": "ravenos", "key": "storage", "value": v}).encode())
urllib.request.urlopen(req, timeout=10)
print("storage: " + ", ".join("%s %d GB" % (k, round(n / 1e9)) for k, n in v.items() if k != "layout"))
PY
}

piece_finish() {
    helix_leftovers
    systemctl daemon-reload
    systemctl restart nginx
    systemctl restart klipper_mcu klipper moonraker
    # Moonraker answering is what the app waits for next (step 7 → 8)
    timeout 180 bash -c 'until curl -fs localhost:7125/server/info >/dev/null; do sleep 3; done'
    [ "$CAMERA" = true ] && cameras
    storage_record
    say "finish: klipper=$(systemctl is-active klipper) moonraker=$(systemctl is-active moonraker) nginx=$(systemctl is-active nginx)"
    # "active" services aren't enough: Klipper must have read printer.cfg (RavenOS's starter,
    # host MCU only, so no boards needed yet) and say "ready"
    local i info state=""
    for i in $(seq 1 40); do
        info="$(curl -fs localhost:7125/printer/info || true)"
        state="$(printf '%s' "$info" | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["state"])' 2>/dev/null || true)"
        [ "$state" = ready ] && { say "finish: Klipper ready"; return 0; }
        [ "$state" = error ] || [ "$state" = shutdown ] && break
        sleep 3
    done
    say "finish: Klipper not ready (${state:-no answer}): $(printf '%s' "$info" | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["state_message"].splitlines()[0])' 2>/dev/null || true)"
    return 1
}

# ---- runner ---------------------------------------------------------------------------------
# Each piece runs as its own process: inside an "if", bash ignores set -e.
if [ "$cmd" = piece ]; then "piece_$2"; exit 0; fi

# Key-only login already has passwordless sudo; with password login the add-on scripts (KlipperScreen,
# crowsnest) would stop at a sudo prompt. Allowed only while installing.
echo "$U ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/90-r3dtech-install && chmod 440 /etc/sudoers.d/90-r3dtech-install

# A5/Q303: seconds since power-on, to time the first start (the wall clock jumps when NTP syncs)
say "run: start $(mono) s after power-on (choices: webUi=$WEBUI screen=$SCREEN camera=$CAMERA timelapse=$TIMELAPSE can=$BITRATE)"
# A5 (user 2026-12-15: compare an SD card with an SSD): the drive, and where this boot spent its time
say "run: boot drive $(lsblk -dno TRAN,SIZE,MODEL "/dev/$(lsblk -no PKNAME "$ROOT_DEV" 2>/dev/null | head -1)" 2>/dev/null | tr -s ' ' || echo '?') ($ROOT_DEV)"
timeout 5 systemd-analyze blame --no-pager 2>/dev/null | head -8 | sed 's/^ */[boot] /' || true
while IFS='|' read -r id label; do
    [ -f "$VAR/state/$id" ] || setstate "$id" wait
done < "$VAR/pieces"

# Q324: only the app-made ed25519 host key; sshd-keygen.service added RSA + ECDSA after cloud-init on the first boot
if [ -f /etc/ssh/sshd_config.d/10-ravenos-hostkey.conf ] && ls /etc/ssh/ssh_host_{rsa,ecdsa}_key* >/dev/null 2>&1; then
    rm -f /etc/ssh/ssh_host_rsa_key* /etc/ssh/ssh_host_ecdsa_key*
    systemctl reload ssh || true
    say "ssh: extra RSA/ECDSA host keys removed"
fi

# Right after the first boot the clock can still be at the image date (apt then refuses its lists: "Not live until")
# and DNS may not answer yet (500, 2026-12-12: Moonraker failed on "Could not resolve host: github.com").
# A2: what it waits for goes to $VAR/waiting ("clock=yes|no internet=yes|no since=<s since boot>"), so step 7 can say
# "the Pi has no internet" instead of a silent "Starting…".
wait_since=$(mono)
for i in $(seq 1 60); do
    clk=no net=no
    [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" = yes ] && clk=yes
    getent hosts github.com >/dev/null && net=yes
    [ $clk = yes ] && [ $net = yes ] && break
    printf 'clock=%s internet=%s since=%s\n' $clk $net "$wait_since" > "$VAR/waiting.tmp" && mv "$VAR/waiting.tmp" "$VAR/waiting"
    [ "$i" = 1 ] && say "run: waiting for the clock and the internet"
    sleep 3
done
rm -f "$VAR/waiting"
[ "$i" -gt 1 ] && say "run: clock $(timedatectl show -p NTPSynchronized --value), github.com $(getent hosts github.com >/dev/null && echo found || echo NOT found) after $(( (i - 1) * 3 )) s"

while IFS='|' read -r id label; do
    if done_already "$id"; then continue; fi
    start=$(mono)
    setstate "$id" run "$start"
    say "== $label"
    # A network blip shouldn't need the Retry button: two more tries on their own (not "finish": its checks wait long already)
    ok=false
    for try in 1 2 3; do
        if "$OPT/r3dtech-install.sh" piece "$id" < /dev/null; then ok=true; break; fi
        [ "$id" = finish ] || [ "$try" = 3 ] && break
        say "== $label: failed, trying again in 20 s ($try of 2)"
        sleep 20
    done
    if [ "$ok" = true ]; then
        setstate "$id" done "$start" "$(mono)"
        say "== $label: done in $(( $(mono) - start )) s"
    else
        setstate "$id" fail "$start" "$(mono)"
        say "== $label: FAILED (Retry in the app starts again here)"
        exit 1
    fi
done < "$VAR/pieces"

say "run: all pieces done, $(mono) s after power-on"
# A/B drive: the first safety copy of the finished system (design-ab-upgrades.md §9), once this service has ended
if [ -x /usr/local/sbin/ravenos-ab ]; then
    systemd-run -q --on-active=2min --unit=ravenos-ab-first systemctl start ravenos-ab-copy.service || true
fi
cp "$LOG" "$PD/logs/r3dtech-install.log" && chown "$U:$U" "$PD/logs/r3dtech-install.log"
# Clean up (rule: printer Pis stay clean). The status page stays 15 min so the app sees "done".
systemctl disable -q r3dtech-install
rm -f /etc/sudoers.d/90-r3dtech-install
rm -rf "$BOOT_DIR"
systemd-run -q --on-active=15min --unit=r3dtech-cleanup /bin/sh -c \
    "systemctl disable --now r3dtech-status; rm -f /etc/systemd/system/r3dtech-status.service /etc/systemd/system/r3dtech-install.service; rm -rf $OPT $VAR; systemctl daemon-reload"
