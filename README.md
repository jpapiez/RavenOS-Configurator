<p align="center"><img src="docs/readme/banner.png" alt="RavenOS: Klipper set up in 10 steps" width="900"></p>

<p align="center">
  <a href="https://github.com/Raven3DTech/RavenOS-Configurator/releases/latest"><b>📥 Download</b></a> ·
  <a href="https://raven3dtech.github.io/"><b>📖 User guide</b></a> ·
  <a href="https://discord.gg/Udsu4x6rMU"><b>💬 Discord</b></a> ·
  <a href="https://github.com/Raven3DTech/RavenOS"><b>🖨️ RavenOS (printer side)</b></a>
</p>

# RavenOS Configurator

**A free desktop app for Windows and Linux that sets up Klipper on your 3D printer from start to finish.**

You plug your Pi's SD card or SSD into your computer and follow 10 steps. The app writes the drive, waits for the Pi to start, finds your boards, flashes them and writes a working `printer.cfg`. At the end you open Mainsail and your printer is ready to home.

No command line, no copying config snippets from forums, no guessing pin names.

## RavenOS in three parts

| Part | Where it runs | What it does |
|---|---|---|
| **RavenOS Configurator** (this repo) | Your Windows or Linux PC | Writes the Pi's drive, flashes the boards, writes the printer's config |
| **[RavenOS](https://github.com/Raven3DTech/RavenOS)** | The printer's Raspberry Pi | Our Klipper macros (print start/end, IDEX, VAOC) and extra pages in Mainsail. Updates from Mainsail |
| **[User guide](https://raven3dtech.github.io/)** | Your browser | Every step explained, with pictures |

Klipper, Moonraker and Mainsail always come straight from their own projects. RavenOS adds to them and changes none of them.

## How it works

### 1. Choose what to build
Pick your Raspberry Pi (Pi 3, Pi 4, Pi 5, CM4, CM5) and RavenOS. Then choose USB, CAN or both, your screen, camera, Wi-Fi and login.

<img src="docs/readme/step1-start.png" alt="Step 1: what do you want to do" width="800">

### 2. Write the drive
The app downloads the **official Raspberry Pi OS**, checks it against Raspberry Pi's published checksum, adds your choices and writes it. It reads everything back to verify. If the drive already holds a printer, it offers a backup first.

<img src="docs/readme/write-progress.png" alt="Step 6: building and writing the drive" width="700">

### 3. Pick your printer
Put the drive in the Pi and switch it on. The app finds it on your network. Then pick your printer from our library: Rat Rig V-Core 4.1 / 4 / 3 (standard, Hybrid and IDEX), V-Minion, Voron, VzBot, Prusa and more.

<img src="docs/readme/printer.png" alt="Choose your printer from the library" width="700">

### 4. Boards found and flashed
The app scans the Pi for controller boards and toolboards and names each one. Over USB or CAN, it builds and flashes Klipper for every board, using Katapult where it can.

<img src="docs/readme/main-controller.png" alt="Main controller found and matched" width="700">

### 5. Done
It writes a clean `printer.cfg` for your exact hardware: drivers, motors, probe, toolboards, hotend and add-ons. Then it reboots the printer and checks that Klipper is ready.

## What makes it different

| | Setting up Klipper by hand | RavenOS |
|---|---|---|
| Writing the Pi | Imager, then SSH and install scripts | One app, choices in plain words, verified write |
| Boards | `make menuconfig`, DFU, by hand for each board | Found and flashed from the app, USB or CAN |
| Config | Copy, paste, fix pin names | Written for your exact parts from the library |
| Changes later | Edit config files and hope | Open the app again: "Configurator" in Mainsail's sidebar loads that printer |
| IDEX | Forks or patched Klipper | Our own macros on **mainline Klipper** |
| Updates | Mixed | Klipper, Moonraker, Mainsail and RavenOS all update from Mainsail's update page |

### Also built in
- **Raspberry Pi 5 from day one:** boots from SD card, USB SSD or NVMe.
- **CAN always ready:** move from USB to CAN, or a mix, later without rewriting the drive.
- **Re-flash only when needed:** a Klipper update doesn't mean flashing every board again.
- **VAOC nozzle camera** for IDEX offsets, on the printer's own page in Mainsail.
- **Your choices, no prebuilt image:** official Raspberry Pi OS plus only the parts you pick.
- **Open printer library:** every brand is welcome, and the community can submit printers and boards.
- **A/B upgrades** *(coming soon)*: the new version installs beside the old one, and the Pi goes back by itself if it doesn't start.

## Download

| Your computer | File |
|---|---|
| Windows 10 / 11 | `ravenos-x.y.z-setup.exe` (signed by ECOM Extensions Pty Ltd) |
| Ubuntu, Debian, Linux Mint | `ravenos-x.y.z-amd64.deb` |
| Any other Linux | `ravenos-x.y.z-x86_64.AppImage` |

Get them from **[Releases](https://github.com/Raven3DTech/RavenOS-Configurator/releases/latest)**. Step by step: [Install the app](https://raven3dtech.github.io/start/install-the-app/). The app tells you when a new version is out.

This is a first release. It has been tested on our own Rat Rig printers, but your setup will find things we haven't. Please tell us: open an issue here or post on [Discord](https://discord.gg/Udsu4x6rMU).

---

## For developers

### Layout

| Folder | What |
|---|---|
| `packages/core` | TypeScript, no UI, no Electron: Pi models, the setup rules, the printer config it writes, the Moonraker client. Unit tests. |
| `packages/ui` | React screens. Talks to the computer only through the host interface (`src/host.ts`). |
| `apps/desktop` | Electron shell: window, SSH to the Pi, writing the drive, flashing boards. Sandboxed renderer, small preload bridge. |
| `apps/pi-pages` | The pages that run on the printer (Realtime Analysis, VAOC, Flash, System), built into the RavenOS repo. |
| `library/` | Our hardware library: printers, boards, toolboards, probes, motors, drivers, hotends, MMUs. |
| `tools/` | Offline checks for the RavenOS macros and Klipper add-ons. |
| `scripts/` | Library and licence helpers. |

### Develop

Needs Node 22 (`nvm use 22`).

```sh
npm install
npm test                 # unit tests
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

## Licence

GPL-3.0-or-later, see [LICENSE](LICENSE). Copyright (C) 2026 ECOM Extensions Pty Ltd. Rat Rig and V-Core names and pictures are used with Rat Rig's permission.
