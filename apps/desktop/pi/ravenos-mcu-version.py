# SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
# RavenOS: the Klipper version each USB board runs, read without Klipper (identify only, nothing is written to a board).
# The app pipes this in (~/klippy-env/bin/python - <serial paths>), so nothing stays on the Pi.
# Prints one JSON object {path: version | null}; a port Klipper holds is busy → null (Klipper reports that one itself).
import json, logging, os, sys
sys.path.insert(0, os.path.expanduser("~/klipper/klippy"))
import reactor, serialhdl, serial
logging.disable(logging.CRITICAL)
out = {}


def probe(r, dev):
    try:
        sd = serial.Serial(baudrate=250000, timeout=0, exclusive=True)
        sd.port = dev
        sd.rts = True
        sd.open()
    except Exception:
        return None
    sr = serialhdl.SerialReader(r)
    try:
        if not sr._start_session(sd):
            return None
        return sr.msgparser.get_version_info()[0]
    finally:
        sr.disconnect()


def main(e):
    for dev in sys.argv[1:]:
        try:
            out[dev] = probe(r, dev)
        except Exception:
            out[dev] = None
    r.end()


r = reactor.Reactor()
r.register_callback(main)
r.run()
print(json.dumps(out))
