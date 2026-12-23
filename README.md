<p align="center"><img src="docs/readme/banner.png" alt="RavenOS: Klipper set up in 10 steps" width="900"></p>

<p align="center">
  <a href="https://github.com/Raven3DTech/RavenOS"><b>🐦 RavenOS (main page)</b></a> ·
  <a href="https://github.com/Raven3DTech/RavenOS/releases/latest"><b>📥 Download</b></a> ·
  <a href="https://raven3dtech.github.io/"><b>📖 User guide</b></a> ·
  <a href="https://discord.gg/Udsu4x6rMU"><b>💬 Discord</b></a>
</p>

# RavenOS Configurator: part of RavenOS

**The RavenOS Configurator is one part of [RavenOS](https://github.com/Raven3DTech/RavenOS).** It's the 10-step setup inside the RavenOS app: it writes the Pi's drive, finds and flashes the boards and writes a working `printer.cfg` for your printer.

This repo holds the **source code of the RavenOS app** for Windows and Linux: the Configurator, and the other parts of the app next to it (Accessories, Flashing Tool, app updates), plus the pages RavenOS adds to Mainsail.

> **Looking for the app?** You don't need anything from this repo. Download RavenOS from the **[RavenOS releases](https://github.com/Raven3DTech/RavenOS/releases/latest)** and follow [Install the app](https://raven3dtech.github.io/start/install-the-app/). What RavenOS does, with pictures, is on the **[RavenOS main page](https://github.com/Raven3DTech/RavenOS)**.

## Where the Configurator fits in RavenOS

| Part of RavenOS | Where it runs | What it does | Where it lives |
|---|---|---|---|
| **RavenOS app**, with the **RavenOS Configurator** inside | Your Windows or Linux PC | Writes the Pi's drive, flashes the boards, writes the printer's config | this repo (source) |
| **RavenOS on the printer** | The printer's Raspberry Pi | The macros the printer runs and the extra pages in Mainsail. Updates from Mainsail | [RavenOS](https://github.com/Raven3DTech/RavenOS) |
| **User guide** | Your browser | Every step explained, with pictures | [raven3dtech.github.io](https://raven3dtech.github.io/) |

**Standalone RavenOS Configurator** *(coming soon)*: for printers without RavenOS, to flash their boards and get a `printer.cfg` to start with. It will be released here.

Today, releases, downloads and issues are all on the [RavenOS](https://github.com/Raven3DTech/RavenOS) repo. Please report problems there: [open an issue](https://github.com/Raven3DTech/RavenOS/issues).

Klipper, Moonraker and Mainsail always come straight from their own projects. RavenOS adds to them and changes none of them.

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
