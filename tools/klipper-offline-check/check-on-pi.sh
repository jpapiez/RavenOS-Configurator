#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
#
# T6 step 6: load a generated RavenOS config in mainline Klipper's batch mode ON a printer's Pi, without touching
# the running Klipper. Everything happens in /tmp/t6 on the Pi (tmpfs) and is removed at the end (--keep keeps it).
#
#   check-on-pi.sh <pi host> <config.tgz> [--keep]
#
# <config.tgz> holds config/ = the top printer.cfg + RavenOS.cfg (T6 step 7, Q99) + RavenOS/ (git archive of RavenOS);
# the two files from the app. MCU dictionaries are built from our library's firmware.config files, copied along (main board
# + toolboards, see BOARDS below) and the Pi's own linux MCU. The Beacon has no Klipper-buildable firmware: a
# stand-in dictionary with the commands Beacon's module looks up is made, its firmware check (which would open
# the LIVE Beacon port) is switched off in the temp copy, and a temp copy of beacon.py skips the probe memory read.
# G-code run: RAVENOS, X/Y homing, moves and IDEX carriage switches (Z homing, probing and heating need real
# hardware and are not run).
set -euo pipefail
host="$1"; tgz="$2"; keep="${3:-}"
# main board firmware folder, toolboard firmware folder (library/boards/<id>) and the [mcu …] names
MAIN_BOARD="${MAIN_BOARD:-btt-octopus-pro-h723-11}"
TOOLBOARD="${TOOLBOARD:-ldo-orbitool-o2s}"
TOOLBOARD_MCUS="${TOOLBOARD_MCUS:-toolboard_t0 toolboard_t1}"

lib="$(cd "$(dirname "$0")/../../library/boards" && pwd)"
ssh "$host" 'mkdir -p /tmp/t6/dict /tmp/t6/boards'
for b in "$MAIN_BOARD" "$TOOLBOARD"; do
    ssh "$host" "mkdir -p /tmp/t6/boards/$b"
    scp -q "$lib/$b/firmware.config" "$host:/tmp/t6/boards/$b/"
done
scp -q "$tgz" "$host:/tmp/t6/stage.tgz"
ssh "$host" MAIN_BOARD="$MAIN_BOARD" TOOLBOARD="$TOOLBOARD" TOOLBOARD_MCUS="'$TOOLBOARD_MCUS'" KEEP="$keep" bash -s <<'REMOTE'
set -euo pipefail
cd /tmp/t6
tar xzf stage.tgz && rm stage.tgz
[ -d klipper ] || cp -a ~/klipper klipper
# save_variables points at the live config folder (Klipper creates the file on load): use a temp file instead
sed -i 's#^filename: ~/printer_data/config/ravenos-variables.cfg#filename: /tmp/t6/ravenos-variables.cfg#' config/RavenOS.cfg
bash config/RavenOS/scripts/link-klipper-modules.sh /tmp/t6/klipper

# MCU dictionaries
B=/tmp/t6/boards
build() {
    cp "$2" klipper/.config
    (cd klipper && nice -n 19 make olddefconfig >/dev/null && nice -n 19 make -j4 >"/tmp/t6/build-$1.log" 2>&1)
    cp klipper/out/klipper.dict "dict/$1.dict"
}
build mcu "$B/$MAIN_BOARD/firmware.config"
build toolboard "$B/$TOOLBOARD/firmware.config"
printf 'CONFIG_MACH_LINUX=y\n' > linux.config; build rpi linux.config

args=(-d dict/mcu.dict -d rpi=dict/rpi.dict)
for t in $TOOLBOARD_MCUS; do args+=(-d "$t=dict/toolboard.dict"); done

if grep -q '^\[beacon\]' config/RavenOS.cfg; then
    ~/klippy-env/bin/python - <<'EOF'
import json
d = json.load(open("dict/toolboard.dict"))
nid = max(list(d["commands"].values()) + list(d["responses"].values())) + 1
for c in ["beacon_stream en=%u", "beacon_set_threshold trigger=%u untrigger=%u",
          "beacon_home trsync_oid=%c trigger_reason=%c trigger_invert=%c", "beacon_stop_home",
          "beacon_nvm_read len=%c offset=%hu", "beacon_contact_home trsync_oid=%c trigger_reason=%c trigger_type=%c",
          "beacon_contact_query", "beacon_contact_stop_home", "beacon_contact_set_latency_min latency_min=%c",
          "beacon_contact_set_sensitivity sensitivity=%c", "beacon_accel_stream en=%c scale=%c"]:
    d["commands"][c] = nid; nid += 1
for r in ["beacon_nvm_data bytes=%*s offset=%hu", "beacon_contact_state triggered=%c detect_clock=%u",
          "beacon_accel_state en=%c err=%c", "beacon_accel_data start_clock=%u delta_clock=%u data=%*s",
          "beacon_contact armed_clock=%u trigger_clock=%u detect_clock=%u latency=%c error=%c",
          "beacon_data samples=%c start_clock=%u delta_clock=%u data=%*s",
          "beacon_status mcu_temp=%u supply_voltage=%u coil_temp=%u status=%u"]:
    d["responses"][r] = nid; nid += 1
d["config"].update({"BEACON_ADC_SMOOTH_COUNT": 16, "BEACON_HAS_ACCEL": 1, "BEACON_ACCEL_BITS": 16,
                    "BEACON_ACCEL_SCALE_16G": "0.00048828125", "MCU": "beacon-standin"})
d.setdefault("enumerations", {})["beacon_accel_scales"] = {"16g": 0}
json.dump(d, open("dict/beacon.dict", "w"))
EOF
    args+=(-d beacon=dict/beacon.dict)
    sed -i '/^\[beacon\]$/a skip_firmware_version_check: True  # check harness only: never open the live Beacon port' \
        config/RavenOS.cfg
    # a real file instead of the symlink to ~/beacon, so the live module stays untouched
    ex=klipper/klippy/extras/beacon.py
    # no Beacon add-on on this Pi: a temp copy from its maker, only for this check
    if [ ! -e "$ex" ]; then
        [ -d beacon ] || git clone -q --depth 1 https://github.com/beacon3d/beacon_klipper.git beacon
        cp beacon/beacon.py "$ex"
    fi
    # beacon.py needs numpy; the add-on's installer brings it, here a temp copy does
    if ! ~/klippy-env/bin/python -c 'import numpy' 2>/dev/null; then
        [ -d pylib ] || ~/klippy-env/bin/python -m pip install -q --target pylib numpy
        export PYTHONPATH=/tmp/t6/pylib
    fi
    if [ -L "$ex" ]; then cp --remove-destination "$(readlink -f "$ex")" "$ex"; fi
    ~/klippy-env/bin/python - <<'EOF'
p = "klipper/klippy/extras/beacon.py"
s = open(p).read()
old = "        nvm_data = beacon.beacon_nvm_read_cmd.send([20, 0])\n"
if "RavenOS check harness" not in s:
    assert s.count(old) == 1, "beacon.py changed: update the check harness"
    s = s.replace(old, "        if beacon._mcu.is_fileoutput():\n            return None  # RavenOS check harness: no probe memory in batch mode\n" + old)
    open(p, "w").write(s)
EOF
fi

# The moves below are written for a 400 mm bed (IDEX: 500): smaller printers get them scaled to their own X and Y.
axis_max() { awk -v sec="[stepper_$1]" '/^\[/ { on = ($1 == sec) } on && /^position_max:/ { v = $2 } END { print v }' config/RavenOS.cfg config/printer.cfg; }
full_x=400; full_y=300
if grep -q '^\[dual_carriage\]' config/RavenOS.cfg; then full_x=500; full_y=500; fi
fit() { # <gcode file>
    awk -v fx="$(axis_max x)" -v fy="$(axis_max y)" -v wx="$full_x" -v wy="$full_y" '
        BEGIN { sx = fx / wx; sy = fy / wy; if (sx > 1) sx = 1; if (sy > 1) sy = 1 }
        /^G91/ { rel = 1 } /^G90/ { rel = 0 }
        !rel && /^(G1|T[01]) / { for (i = 2; i <= NF; i++) { if ($i ~ /^X[0-9]/) $i = "X" substr($i, 2) * sx; if ($i ~ /^Y[0-9]/) $i = "Y" substr($i, 2) * sy } }
        { print }' "$1" > fit.tmp && mv fit.tmp "$1"
}

run() { # <name> <gcode file>
    if timeout 300 ~/klippy-env/bin/python klipper/klippy/klippy.py config/printer.cfg -i "$2" -o "out-$1.serial" \
        "${args[@]}" -l "run-$1.log" >"run-$1.out" 2>&1; then
        echo "PASS $1"
    else
        echo "FAIL $1"; grep -n -A20 '^Traceback' "run-$1.log" | tail -25 || true
        grep -i 'error\|out of range\|shutdown' "run-$1.log" | grep -v '^#\*#\|action_raise_error\|description' | tail -5 || true
        return 1
    fi
}
: > load.gcode
cat > moves.gcode <<'EOF'
RAVENOS
G28 X Y
SET_KINEMATIC_POSITION Z=20 SET_HOMED=Z
G90
G1 X100 Y300 F6000
G1 X400 Y20 F6000
G1 X100 Y300 F6000
EOF
if grep -q '^\[dual_carriage\]' config/RavenOS.cfg; then cat >> moves.gcode <<'EOF'
SET_DUAL_CARRIAGE CARRIAGE=1
G1 X300 Y200 F6000
G1 X205 Y20 F6000
SET_DUAL_CARRIAGE CARRIAGE=0
G1 X10 Y10 F6000
EOF
fi
rc=0
run load load.gcode || rc=1
fit moves.gcode; run moves moves.gcode || rc=1
if grep -q '^\[include RavenOS/macros/idex/\*.cfg\]' config/RavenOS.cfg; then
    # T8 IDEX macros, not printing (no heating): tool shifts, parking, copy/mirror/single
    # batch mode reads the file before the 0.5 s _RAVEN_IDEX_INIT timer fires: run its macro by hand first
    cat > idex.gcode <<'EOF'
_RAVEN_IDEX_SETUP
_RAVEN_VAOC_DONE XY=1 Z=1
_RAVEN_IDEX
G28 X Y
SET_KINEMATIC_POSITION Z=20 SET_HOMED=Z
G90
G1 X100 Y200 F6000
T1 X300 Y200
M400
GET_POSITION
G1 X350 Y100 F6000
T0 X150 Y100
M400
GET_POSITION
T1 S0
T0
PARK_TOOLHEAD
M400
GET_POSITION
IDEX_COPY
G1 X200 Y150 F6000
G1 X300 Y300 F6000
M400
GET_POSITION
IDEX_MIRROR
G1 X170 Y100 F6000
G1 X320 Y200 F6000
M400
GET_POSITION
RAVENOS
IDEX_SINGLE
G1 X200 Y200 F6000
T1
_RAVEN_IDEX
EOF
    fit idex.gcode; run idex idex.gcode || rc=1
    grep -h 'IDEX\|!!' run-idex.out run-idex.log | grep -v '^#\*#\|description' | head -20 || true
fi
if grep -q '^variable_vaoc_camera_x' config/RavenOS.cfg && [ ! -e /dev/RavenOS/vaoc-camera ]; then
    echo "SKIP vaoc: no VAOC camera on this Pi, VAOC doesn't start without one"
elif grep -q '^variable_vaoc_camera_x' config/RavenOS.cfg; then
    # T8 step C: a whole VAOC run as the page drives it (jogs as small relative moves), no heating
    cat > vaoc.gcode <<'EOF'
_RAVEN_IDEX_SETUP
G28 X Y
SET_KINEMATIC_POSITION Z=20 SET_HOMED=Z
@SWITCH@RAVEN_VAOC_START
RAVEN_VAOC_LOAD_TOOL T=0
G91
G0 X0.1 Y-0.05 F1200
G90
RAVEN_VAOC_SET_REFERENCE
RAVEN_VAOC_LOAD_TOOL T=1
G91
G0 X0.3 Y0.1 F1200
G90
RAVEN_VAOC_SAVE_OFFSET X=0.3 Y=0.1
RAVEN_VAOC_Z_FOCUS
RAVEN_VAOC_LED ON=0
RAVEN_VAOC_END
RAVEN_VAOC_START
RAVEN_VAOC_LOAD_TOOL T=1
M400
GET_POSITION
RAVEN_VAOC_END
_RAVEN_VAOC_STATE
RAVEN_VAOC_RESET_OFFSET
EOF
    # step C2: the nozzle switch module loads and answers (probing itself needs the real switch)
    if grep -q '^\[raven_nozzle_probe\]' config/RavenOS.cfg; then
        printf 'QUERY_RAVEN_NOZZLE_PROBE\n_RAVEN_VAOC_SWITCH\n' >> vaoc.gcode
    fi
    # with a VAOC switch, its centre is saved for both tools first (VAOC refuses to start without)
    if grep -q '^\[raven_nozzle_probe\]' config/RavenOS.cfg; then
        sed -i 's/^@SWITCH@/RAVEN_VAOC_GO_SWITCH T=0\nRAVEN_VAOC_SAVE_SWITCH T=0\nRAVEN_VAOC_GO_SWITCH T=1\nRAVEN_VAOC_SAVE_SWITCH T=1\n/' vaoc.gcode
    else sed -i 's/^@SWITCH@//' vaoc.gcode; fi
    run vaoc vaoc.gcode || rc=1
    grep -h 'VAOC\|Nozzle switch\|!!\|toolhead:' run-vaoc.out run-vaoc.log | grep -v '^#\*#\|description' | head -24 || true
fi
if grep -q '^\[fan_generic filter\]\|^\[output_pin chamber_light\]' config/RavenOS.cfg; then
    # Q110: chamber light and filter, with the filter's print hooks (no heating, so no bed-temp wait)
    : > chamber.gcode
    grep -q '^\[output_pin chamber_light\]' config/RavenOS.cfg && printf 'SET_PIN PIN=chamber_light VALUE=0\nSET_PIN PIN=chamber_light VALUE=1\n' >> chamber.gcode
    grep -q '^\[fan_generic filter\]' config/RavenOS.cfg && cat >> chamber.gcode <<'EOF'
CHAMBER_FILTER_ON
CHAMBER_FILTER_OFF
_RAVEN_FILTER_ON AT=before_print_start
_RAVEN_FILTER_ON AT=after_print_start
_RAVEN_FILTER_END
_RAVEN_FILTER_SET SPEED=0
EOF
    run chamber chamber.gcode || rc=1
    grep -h 'Chamber filter\|!!' run-chamber.out run-chamber.log | grep -v '^#\*#\|description' | head -10 || true
fi
if grep -q '^\[beacon\]' config/RavenOS.cfg; then
    # step C2: the temperature wrappers and the growth macros ([raven_mesh] loading is checked by "load": Klipper
    # refuses unknown sections). No touch: contact needs the real Beacon.
    printf 'M104 S0\nM109 S0\nSET_HEATER_TEMPERATURE HEATER=extruder TARGET=0\n_RAVEN_GROWTH_CHECK\n_RAVEN_NOZZLE_GROWTH\n_RAVEN_NOZZLE_GROWTH OFF=1\n' > beacon.gcode
    run beacon beacon.gcode || rc=1
    grep -h 'Beacon\|!!' run-beacon.out run-beacon.log | grep -v '^#\*#\|description\|^\s' | head -8 || true
fi
echo "live Klipper: $(systemctl is-active klipper), $(curl -s 'localhost:7125/printer/objects/query?webhooks' | grep -o '"state":"[a-z]*"')"
[ -n "$KEEP" ] || { cd /tmp && rm -r /tmp/t6; }
exit $rc
REMOTE
