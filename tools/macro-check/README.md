# macro-check

Offline check for the RavenOS macros (RavenOS-Pi `macros/`): renders and runs them the way Klipper does, on a small
printer model that raises Klipper's errors. A model, not Klipper: the real parse check is Klipper's batch mode on a Pi.

```
python3 -m venv /tmp/macro-venv && /tmp/macro-venv/bin/pip install Jinja2==2.11.3 markupsafe==1.1.1
/tmp/macro-venv/bin/python tools/macro-check/test_macros.py            # macros from ../RavenOS/macros
/tmp/macro-venv/bin/python tools/macro-check/test_macros.py <macros dir>
```

Jinja2 2.11.3 / MarkupSafe 1.1.1 are the versions Klipper pins (scripts/klippy-requirements.txt).
