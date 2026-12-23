# RavenOS

Desktop app (Linux + Windows, macOS later) that prepares a Raspberry Pi for a 3D printer: choose the OS, add your settings, write the card, pair, configure, flash boards, back up.

User guide: [raven3dtech.github.io](https://raven3dtech.github.io). Questions and help: [Discord](https://discord.gg/Udsu4x6rMU).

## What you won't find elsewhere
- **A/B upgrades over the network** *(coming soon)*: the drive holds two systems. The new version installs into the spare one while the printer keeps running. If it doesn't start, the Pi goes back to the old one by itself, with no hands on the Pi. Pi 4 and Pi 5, 32 GB+ drive.
- **CAN always built in:** move from USB to CAN or a mix later without rewriting the drive. Adapter, USB bridge or CAN HAT and the speed are set in the app.
- **Raspberry Pi 5 from day one:** boot from SD card, USB SSD or an NVMe HAT.
- **IDEX on mainline Klipper:** our own IDEX macros run on Klipper straight from the Klipper project, with no changes to Klipper's own code.
- **VAOC nozzle camera on a Pi 5** for IDEX offsets.
- **Re-flash only when needed:** a Klipper update doesn't mean flashing every board again, only when Klipper refuses one.
- **One click from Mainsail to the configurator:** "Configurator" in the printer's sidebar opens the RavenOS app on your PC with that printer and its current settings loaded, so fixing mistakes or changing hardware later is quick.
- **Your choices, no prebuilt image:** the official Raspberry Pi OS plus only the parts you pick: Mainsail, no screen or KlipperScreen, camera on or off.
- **Backup before erase:** if the drive already holds a printer setup, the app offers to back it up first.

## Layout

| Folder | What |
|---|---|
| `packages/core` | TypeScript, no UI, no Electron: Pi models, the setup rules, the printer config it writes, the Moonraker client. Unit tests. |
| `packages/ui` | React screens. Talks to the computer only through the host interface (`src/host.ts`). |
| `apps/desktop` | Electron shell: window, SSH to the Pi, writing the drive, flashing boards. Sandboxed renderer, small preload bridge. |
| `apps/pi-pages` | The pages that run on the printer (Realtime Analysis, VAOC, Flash, System), built into the RavenOS repo. |
| `library/` | Our hardware library: printers, boards, toolboards, probes, motors, drivers, hotends, MMUs. |
| `tools/` | Offline checks for the RavenOS macros and Klipper add-ons. |
| `scripts/` | Library and licence helpers. |

## Develop

Needs Node 22 (`nvm use 22`).

```sh
npm install
npm test                 # core unit tests
npm run typecheck        # all packages
npm run dev:web          # UI in the browser: http://localhost:5178  (?pi=pi3&channel=beta opens that state)
npm run desktop          # build everything and open the desktop app
```

Desktop smoke test (saves a screenshot and quits):

```sh
cd apps/desktop && R3DTECH_SCREENSHOT=/tmp/shot.png npx electron .
```

## Thank you, RatOS
RavenOS and the RavenOS Configurator owe a lot to the **RatOS** team ([Rat-OS](https://github.com/Rat-OS)). Their years of hard work on RatOS showed what a printer OS and a configurator can be, and they were the inspiration for this project.

**Everything in RavenOS is written from scratch:** the app, the RavenOS Configurator, the macros and the scripts on the Pi. No RatOS code is used. The app uses only our own hardware library. Parts of that library started from RatOS's public data (pins, firmware settings, printer facts, measured driver values); details in [THIRD-PARTY.md](THIRD-PARTY.md).

If RatOS helps you, please support the RatOS team directly: [github.com/sponsors/miklschmidt](https://github.com/sponsors/miklschmidt).

### Why a separate project
RatOS is a complete system built around Rat Rig printers and its own Klipper. RavenOS takes a different road:
- **Mainline Klipper:** Klipper updates come straight from the Klipper project, with IDEX added through add-ons instead of changes to Klipper's own code.
- **Every printer brand:** an open printer library, not only Rat Rig.
- **Plain Raspberry Pi OS:** no prebuilt image. This app writes the official Raspberry Pi OS with your choices, and the Pi installs only the parts you picked.
- **From Mainsail:** "Configurator" in the sidebar opens our desktop app on that printer; Realtime Analysis and VAOC stay in the sidebar as pages on the printer.

Klipper, Moonraker, Mainsail, KlipperScreen and crowsnest always come straight from their own projects. Thank you to all of them.
