# Third-party software

The RavenOS app (this repo, RavenOS-Configurator; part of RavenOS) is GPL-3.0-or-later (see `LICENSE`). It uses the software below; each keeps its own licence and copyright.
No code from the RatOS configurator is in this repo (its code has no licence); the app doesn’t download anything from it either. Parts of our hardware library started from its data (notes below).

_The package tables are written by `node scripts/third-party.mjs` from `package-lock.json`; a test fails when they are out of date
or a licence doesn’t fit GPL-3.0._

## On the Pi

| Project | Licence | Where | How we use it |
|---|---|---|---|
| Klipper | GPL-3.0 | https://github.com/Klipper3d/klipper | installed on the Pi from upstream |
| Moonraker | GPL-3.0 | https://github.com/Arksine/moonraker | installed on the Pi from upstream |
| Mainsail | GPL-3.0 | https://github.com/mainsail-crew/mainsail | installed on the Pi from upstream; our theme on top |
| Katapult | GPL-3.0 | https://github.com/Arksine/katapult | bootloader for CAN/USB flashing |
| Klipper TMC Autotune | GPL-3.0 | https://github.com/andrewmcgr/klipper_tmc_autotune | on every printer (Q605): installed from upstream by the app’s save, linked into Klipper |
| TMC-4671 | GPL-3.0 | https://github.com/andrewmcgr/tmc-4671 | installed from upstream on the printers where a motor uses it (A4), linked into Klipper |
| crowsnest | GPL-3.0 | https://github.com/mainsail-crew/crowsnest | camera service on the Pi |
| uPlot | MIT | https://github.com/leeoniya/uPlot | charts on the Realtime Analysis page |
| KlipperScreen | AGPL-3.0 | https://github.com/KlipperScreen/KlipperScreen | touchscreen interface, installed on the Pi from upstream when picked |
| Moonraker Timelapse | GPL-3.0 | https://github.com/mainsail-crew/moonraker-timelapse | timelapse, installed on the Pi from upstream unless switched off |

Printer pictures (`library/printers/<id>/photo.png`, 17 printers; `packages/ui/src/assets/printers/voron-v01.png` is the Voron one again): taken from RatOS’s printer library, whose repository has no licence file. Kept (Q579, Q663): Rat Rig gave its printer files to the community as open source, and gave written permission for the V-Core 4/4.1 configs, names and pictures. No RatOS board picture, wiring drawing or manual is in this repo (Q210).

Board photos in `library/boards/<id>/photo.png`: the makers’ and resellers’ public product pictures, cut out; the source of each is listed in `docs/l4-pictures.md`.

BOOT pictures (`boot.png`) and wiring/pinout drawings (`wiring.*`) in `library/boards/<id>/`: from the board makers’ own public manuals, repositories and shop pages, with our marks on the BOOT pictures; the source of each is listed in `docs/l4-pictures.md`.

Our hardware library (`library/`, Q205, Q523): many boards, printers and parts were first filled in from RatOS’s data (pins, firmware settings, sizes, limits), then checked against the makers’ own documents and written in our own format by the Raven Profiler. The texts (BOOT steps, flash notes, motor and printer descriptions) are our own (Q586).

RatOS printer facts (Q109, `facts` in `library/printers/*/printer.json`): which motors run reversed, the IDEX safe distance and which end each axis homes at, per RatOS printer. These are facts about each machine, read from RatOS configurator v2.1.x’s printer templates and written down in our own format; no RatOS code or text is copied.

RatOS measured driver values (Q493, `library/steppers/*.json`, presets with `"source": "ratos"`): per motor, driver type, sense resistor, voltage and current, the measured running current and the four driver values (TBL, TOFF, HEND, HSTRT), as RatOS’s configurator lists them. Numbers only, imported by `scripts/import-ratos-presets.mjs` and kept in our own format; a maker’s published values replace them when we have them. Credit: the RatOS project (https://github.com/Rat-OS/RatOS-configurator).

Printer makers: thank you to all the printer makers and their open-source communities; their machines, configurations and shared knowledge make RavenOS possible. Printer, board and part names belong to their makers; we use them to say what works with RavenOS.

## Tools shipped with or started by the app

| Project | Licence | Where | How we use it |
|---|---|---|---|
| rpiboot (usbboot) | Apache-2.0 | https://github.com/raspberrypi/usbboot | Linux app: built from source in our CI (`apps/desktop/scripts/build-rpiboot.sh`, pinned commit) and shipped in `rpiboot/` with its LICENSE; opens a Compute Module’s eMMC as a drive (Q399) |
| mass-storage-gadget64 boot files | Raspberry Pi firmware licence (redistribution in binary form, Raspberry Pi devices only) | https://github.com/raspberrypi/usbboot | shipped unchanged next to rpiboot with `LICENSE.firmware` (Q399) |
| rpiboot_setup.exe (tool + USB driver) | Apache-2.0 + Raspberry Pi firmware licence | https://github.com/raspberrypi/usbboot/releases | Windows: not shipped; the app downloads Raspberry Pi’s official installer from GitHub and starts it once (Q398) |
| Printer cover pictures (11 printers, see `packages/ui/src/assets/printers/SOURCES.md`; the Trident’s is `library/printers/voron-trident/photo.png`) | AGPL-3.0 | https://github.com/SoftFever/OrcaSlicer | unchanged 150 px PNGs from `resources/profiles/<maker>/*_cover.png`, only to show which printer is meant (Q396) |
| Micron+ picture (`library/printers/micron-plus/photo.png`) | GPL-3.0 | https://github.com/PrintersForAnts/Micron | the page 1 render of `Documentation/Micron_R1_Manual_WIP.pdf` (commit 1bfffd8, © PrintersForAnts), cropped and scaled to 300 px, only to show which printer is meant |

## In the app (14 packages)

| Package | Version | Licence |
|---|---|---|
| asn1 | 0.2.6 | MIT |
| bcrypt-pbkdf | 1.0.2 | BSD-3-Clause |
| buildcheck | 0.0.7 | MIT |
| cpu-features | 0.0.10 | MIT |
| electron | 45.6.1 | MIT |
| nan | 2.30.0 | MIT |
| react | 19.3.1 | MIT |
| react-dom | 19.3.1 | MIT |
| safer-buffer | 2.1.2 | MIT |
| scheduler | 0.28.0 | MIT |
| ssh2 | 1.17.0 | MIT |
| tweetnacl | 0.14.5 | Unlicense |
| uplot | 1.6.32 | MIT |
| xz-decompress | 0.2.3 | MIT |

## Build and test tools only (355 packages, not shipped)

| Package | Version | Licence |
|---|---|---|
| @electron-internal/extract-zip | 1.0.11 | MIT |
| @electron/asar | 3.4.1 | MIT |
| @electron/fuses | 1.8.0 | MIT |
| @electron/get | 3.1.0 | MIT |
| @electron/get | 5.1.0 | MIT |
| @electron/notarize | 2.5.0 | MIT |
| @electron/osx-sign | 1.3.3 | BSD-2-Clause |
| @electron/rebuild | 4.2.1 | MIT |
| @electron/universal | 2.0.3 | MIT |
| @isaacs/fs-minipass | 4.0.1 | ISC |
| @jridgewell/resolve-uri | 3.1.3 | MIT |
| @jridgewell/sourcemap-codec | 1.6.0 | MIT |
| @jridgewell/trace-mapping | 0.3.31 | MIT |
| @malept/cross-spawn-promise | 2.0.0 | Apache-2.0 |
| @malept/flatpak-bundler | 0.4.0 | MIT |
| @noble/hashes | 1.8.0 | MIT |
| @noble/hashes | 1.8.2 | MIT |
| @oxc-project/types | 0.160.0 | MIT |
| @peculiar/asn1-schema | 2.11.1 | MIT |
| @peculiar/json-schema | 1.1.12 | MIT |
| @peculiar/utils | 2.0.3 | MIT |
| @peculiar/webcrypto | 1.7.2 | MIT |
| @rolldown/binding-android-arm-eabi | 1.3.4 | MIT |
| @rolldown/binding-android-arm64 | 1.3.4 | MIT |
| @rolldown/binding-darwin-arm64 | 1.3.4 | MIT |
| @rolldown/binding-darwin-x64 | 1.3.4 | MIT |
| @rolldown/binding-freebsd-x64 | 1.3.4 | MIT |
| @rolldown/binding-linux-arm-gnueabihf | 1.3.4 | MIT |
| @rolldown/binding-linux-arm64-gnu | 1.3.4 | MIT |
| @rolldown/binding-linux-arm64-musl | 1.3.4 | MIT |
| @rolldown/binding-linux-ppc64-gnu | 1.3.4 | MIT |
| @rolldown/binding-linux-s390x-gnu | 1.3.4 | MIT |
| @rolldown/binding-linux-x64-gnu | 1.3.4 | MIT |
| @rolldown/binding-linux-x64-musl | 1.3.4 | MIT |
| @rolldown/binding-openharmony-arm64 | 1.3.4 | MIT |
| @rolldown/binding-wasm32-wasi | 1.3.4 | MIT |
| @rolldown/binding-win32-arm64-msvc | 1.3.4 | MIT |
| @rolldown/binding-win32-x64-msvc | 1.3.4 | MIT |
| @rolldown/pluginutils | 1.1.1 | MIT |
| @sindresorhus/is | 4.6.0 | MIT |
| @szmarczak/http-timer | 4.0.6 | MIT |
| @types/cacheable-request | 6.0.3 | MIT |
| @types/chai | 5.2.3 | MIT |
| @types/debug | 4.1.13 | MIT |
| @types/deep-eql | 4.0.2 | MIT |
| @types/estree | 1.0.11 | MIT |
| @types/fs-extra | 9.0.13 | MIT |
| @types/http-cache-semantics | 4.2.0 | MIT |
| @types/keyv | 3.1.4 | MIT |
| @types/ms | 2.1.0 | MIT |
| @types/node | 24.19.4 | MIT |
| @types/node | 26.6.11 | MIT |
| @types/react | 19.3.3 | MIT |
| @types/react-dom | 19.3.0 | MIT |
| @types/responselike | 1.0.3 | MIT |
| @typescript/typescript-aix-ppc64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-darwin-arm64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-darwin-x64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-freebsd-arm64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-freebsd-x64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-linux-arm | 7.0.2 | Apache-2.0 |
| @typescript/typescript-linux-arm64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-linux-loong64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-linux-mips64el | 7.0.2 | Apache-2.0 |
| @typescript/typescript-linux-ppc64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-linux-riscv64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-linux-s390x | 7.0.2 | Apache-2.0 |
| @typescript/typescript-linux-x64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-netbsd-arm64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-netbsd-x64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-openbsd-arm64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-openbsd-x64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-sunos-x64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-win32-arm64 | 7.0.2 | Apache-2.0 |
| @typescript/typescript-win32-x64 | 7.0.2 | Apache-2.0 |
| @vitejs/plugin-react | 6.3.1 | MIT |
| @vitest/mocker | 5.1.2 | MIT |
| @vitest/spy | 5.1.2 | MIT |
| @xmldom/xmldom | 0.8.15 | MIT |
| abbrev | 4.0.0 | ISC |
| agent-base | 7.1.4 | MIT |
| ajv | 8.20.0 | MIT |
| ansi-regex | 5.0.1 | MIT |
| ansi-styles | 4.3.0 | MIT |
| app-builder-lib | 26.18.0 | MIT |
| argparse | 2.0.1 | Python-2.0 |
| asn1js | 3.1.0 | BSD-3-Clause |
| assertion-error | 2.0.1 | MIT |
| async | 3.2.6 | MIT |
| async-exit-hook | 2.0.1 | MIT |
| asynckit | 0.4.0 | MIT |
| at-least-node | 1.0.0 | ISC |
| aws4 | 1.13.2 | MIT |
| balanced-match | 1.0.2 | MIT |
| balanced-match | 1.0.2 | MIT |
| balanced-match | 1.0.2 | MIT |
| balanced-match | 1.0.2 | MIT |
| balanced-match | 1.0.2 | MIT |
| balanced-match | 4.0.4 | MIT |
| base64-js | 1.5.1 | MIT |
| bluebird | 3.7.2 | MIT |
| boolean | 3.2.0 | MIT |
| brace-expansion | 1.1.22 | MIT |
| brace-expansion | 1.1.22 | MIT |
| brace-expansion | 1.1.22 | MIT |
| brace-expansion | 2.1.8 | MIT |
| brace-expansion | 2.1.8 | MIT |
| brace-expansion | 5.1.4 | MIT |
| buffer-from | 1.1.2 | MIT |
| builder-util | 26.16.0 | MIT |
| builder-util-runtime | 9.7.0 | MIT |
| bytestreamjs | 2.0.1 | BSD-3-Clause |
| cacheable-lookup | 5.0.4 | MIT |
| cacheable-request | 7.0.4 | MIT |
| call-bind-apply-helpers | 1.0.2 | MIT |
| chai | 6.3.0 | MIT |
| chalk | 4.1.2 | MIT |
| chownr | 3.0.0 | BlueOak-1.0.0 |
| chromium-pickle-js | 0.2.0 | MIT |
| ci-info | 4.3.1 | MIT |
| ci-info | 4.5.0 | MIT |
| cliui | 8.0.1 | ISC |
| clone-response | 1.0.3 | MIT |
| color-convert | 2.0.1 | MIT |
| color-name | 1.1.4 | MIT |
| combined-stream | 1.0.8 | MIT |
| commander | 5.1.0 | MIT |
| compare-version | 0.1.2 | MIT |
| concat-map | 0.0.1 | MIT |
| core-util-is | 1.0.3 | MIT |
| cross-spawn | 7.1.2 | MIT |
| csstype | 3.2.4 | MIT |
| debug | 4.4.3 | MIT |
| decompress-response | 6.0.0 | MIT |
| defer-to-connect | 2.0.1 | MIT |
| define-data-property | 1.1.4 | MIT |
| define-properties | 1.2.1 | MIT |
| delayed-stream | 1.0.0 | MIT |
| detect-libc | 2.1.2 | Apache-2.0 |
| detect-node | 2.1.0 | MIT |
| dir-compare | 4.2.0 | MIT |
| dmg-builder | 26.18.0 | MIT |
| dotenv | 16.6.1 | BSD-2-Clause |
| dotenv-expand | 11.0.7 | BSD-2-Clause |
| dunder-proto | 1.0.1 | MIT |
| duplexer2 | 0.1.4 | BSD-3-Clause |
| ejs | 3.1.10 | Apache-2.0 |
| electron-builder | 26.18.0 | MIT |
| electron-publish | 26.18.0 | MIT |
| emoji-regex | 8.0.0 | MIT |
| end-of-stream | 1.4.5 | MIT |
| env-paths | 2.2.1 | MIT |
| env-paths | 2.2.1 | MIT |
| env-paths | 3.0.0 | MIT |
| err-code | 2.0.3 | MIT |
| es-define-property | 1.0.1 | MIT |
| es-errors | 1.3.0 | MIT |
| es-module-lexer | 2.3.2 | MIT |
| es-object-atoms | 1.1.2 | MIT |
| es-set-tostringtag | 2.1.0 | MIT |
| es6-error | 4.1.1 | MIT |
| escalade | 3.2.0 | MIT |
| escape-string-regexp | 4.0.0 | MIT |
| estree-walker | 3.0.3 | MIT |
| expect-type | 1.4.0 | Apache-2.0 |
| exponential-backoff | 3.1.3 | Apache-2.0 |
| fast-deep-equal | 3.1.3 | MIT |
| fast-uri | 3.1.9 | BSD-3-Clause |
| fdir | 6.5.0 | MIT |
| filelist | 1.0.6 | Apache-2.0 |
| form-data | 4.0.7 | MIT |
| fs-extra | 10.1.0 | MIT |
| fs-extra | 11.3.1 | MIT |
| fs-extra | 11.4.1 | MIT |
| fs-extra | 8.1.0 | MIT |
| fs-extra | 9.1.0 | MIT |
| fs-extra | 9.1.0 | MIT |
| fs-extra | 9.1.0 | MIT |
| fs.realpath | 1.0.0 | ISC |
| fsevents | 2.3.3 | MIT |
| function-bind | 1.1.2 | MIT |
| get-caller-file | 2.0.5 | ISC |
| get-intrinsic | 1.3.0 | MIT |
| get-proto | 1.0.1 | MIT |
| get-stream | 5.2.0 | MIT |
| glob | 7.2.3 | ISC |
| global-agent | 3.0.0 | BSD-3-Clause |
| globalthis | 1.0.4 | MIT |
| gopd | 1.2.0 | MIT |
| got | 11.8.6 | MIT |
| graceful-fs | 4.2.12 | BlueOak-1.0.0 |
| has-flag | 4.0.0 | MIT |
| has-property-descriptors | 1.0.2 | MIT |
| has-symbols | 1.1.0 | MIT |
| has-tostringtag | 1.0.2 | MIT |
| hasown | 2.0.4 | MIT |
| hosted-git-info | 4.1.0 | ISC |
| http-cache-semantics | 4.3.0 | BSD-2-Clause |
| http-proxy-agent | 7.0.2 | MIT |
| http2-wrapper | 1.0.3 | MIT |
| https-proxy-agent | 7.0.6 | MIT |
| inflight | 1.0.6 | ISC |
| inherits | 2.0.4 | ISC |
| is-fullwidth-code-point | 3.0.0 | MIT |
| isarray | 1.0.0 | MIT |
| isbinaryfile | 4.0.10 | MIT |
| isbinaryfile | 5.0.7 | MIT |
| isexe | 2.0.0 | ISC |
| isexe | 3.1.5 | BlueOak-1.0.0 |
| isexe | 4.0.0 | BlueOak-1.0.0 |
| jake | 10.9.4 | Apache-2.0 |
| jiti | 2.7.0 | MIT |
| js-yaml | 4.3.3 | MIT |
| json-buffer | 3.0.1 | MIT |
| json-schema-traverse | 1.0.0 | MIT |
| json-stringify-safe | 5.0.1 | ISC |
| json5 | 2.2.3 | MIT |
| jsonfile | 4.0.0 | MIT |
| jsonfile | 6.2.1 | MIT |
| keyv | 4.5.4 | MIT |
| lazy-val | 1.0.5 | MIT |
| lightningcss | 1.33.0 | MPL-2.0 |
| lightningcss-android-arm64 | 1.33.0 | MPL-2.0 |
| lightningcss-darwin-arm64 | 1.33.0 | MPL-2.0 |
| lightningcss-darwin-x64 | 1.33.0 | MPL-2.0 |
| lightningcss-freebsd-x64 | 1.33.0 | MPL-2.0 |
| lightningcss-linux-arm-gnueabihf | 1.33.0 | MPL-2.0 |
| lightningcss-linux-arm64-gnu | 1.33.0 | MPL-2.0 |
| lightningcss-linux-arm64-musl | 1.33.0 | MPL-2.0 |
| lightningcss-linux-x64-gnu | 1.33.0 | MPL-2.0 |
| lightningcss-linux-x64-musl | 1.33.0 | MPL-2.0 |
| lightningcss-win32-arm64-msvc | 1.33.0 | MPL-2.0 |
| lightningcss-win32-x64-msvc | 1.33.0 | MPL-2.0 |
| lodash | 4.18.1 | MIT |
| lowercase-keys | 2.0.0 | MIT |
| lru-cache | 6.0.0 | ISC |
| magic-string | 1.4.5 | MIT |
| matcher | 3.0.0 | MIT |
| math-intrinsics | 1.1.0 | MIT |
| mime | 2.6.0 | MIT |
| mime-db | 1.52.0 | MIT |
| mime-types | 2.1.35 | MIT |
| mimic-response | 1.0.1 | MIT |
| mimic-response | 3.1.0 | MIT |
| minimatch | 10.2.6 | BlueOak-1.0.0 |
| minimatch | 3.1.5 | ISC |
| minimatch | 3.1.5 | ISC |
| minimatch | 3.1.5 | ISC |
| minimatch | 5.1.9 | ISC |
| minimatch | 9.0.9 | ISC |
| minimist | 1.2.8 | MIT |
| minipass | 7.1.3 | BlueOak-1.0.0 |
| minizlib | 3.1.0 | MIT |
| ms | 2.1.3 | MIT |
| nanoid | 3.3.20 | MIT |
| napi-windows-process-start-time | 0.1.0 | MIT |
| node-abi | 4.43.0 | MIT |
| node-api-version | 0.2.1 | MIT |
| node-gyp | 12.4.0 | MIT |
| node-int64 | 0.4.0 | MIT |
| nopt | 9.0.0 | ISC |
| normalize-url | 6.1.0 | MIT |
| object-keys | 1.1.1 | MIT |
| obug | 3.0.0 | MIT |
| once | 1.4.0 | ISC |
| p-cancelable | 2.1.1 | MIT |
| p-limit | 3.1.0 | MIT |
| path-is-absolute | 1.0.1 | MIT |
| path-key | 3.1.1 | MIT |
| pe-library | 0.4.1 | MIT |
| picocolors | 1.1.1 | ISC |
| picomatch | 4.0.7 | MIT |
| pkijs | 3.4.3 | BSD-3-Clause |
| plist | 3.1.0 | MIT |
| postcss | 8.5.34 | MIT |
| proc-log | 6.1.0 | ISC |
| process-nextick-args | 2.0.1 | MIT |
| progress | 2.0.3 | MIT |
| promise-retry | 2.0.1 | MIT |
| proper-lockfile | 4.1.2 | MIT |
| pump | 3.0.4 | MIT |
| pvtsutils | 1.3.6 | MIT |
| pvutils | 1.2.0 | MIT |
| quick-lru | 5.1.1 | MIT |
| read-binary-file-arch | 1.0.6 | MIT |
| readable-stream | 2.3.8 | MIT |
| require-directory | 2.1.1 | MIT |
| require-from-string | 2.0.2 | MIT |
| resedit | 1.7.2 | MIT |
| resolve-alpn | 1.2.1 | MIT |
| responselike | 2.0.1 | MIT |
| retry | 0.12.0 | MIT |
| roarr | 2.15.4 | BSD-3-Clause |
| rolldown | 1.3.4 | MIT |
| safe-buffer | 5.1.2 | MIT |
| sanitize-filename | 1.6.5 | WTFPL OR ISC |
| sax | 1.6.1 | BlueOak-1.0.0 |
| semver | 5.7.3 | ISC |
| semver | 6.3.2 | ISC |
| semver | 7.7.4 | ISC |
| semver | 7.8.6 | ISC |
| semver-compare | 1.0.0 | MIT |
| serialize-error | 7.0.1 | MIT |
| shebang-command | 2.0.0 | MIT |
| shebang-regex | 3.0.0 | MIT |
| signal-exit | 3.0.7 | ISC |
| simple-update-notifier | 2.0.0 | MIT |
| source-map | 0.6.1 | BSD-3-Clause |
| source-map-js | 1.3.0 | BSD-3-Clause |
| source-map-support | 0.5.21 | MIT |
| sprintf-js | 1.1.3 | BSD-3-Clause |
| stat-mode | 1.0.0 | MIT |
| std-env | 4.3.0 | MIT |
| string_decoder | 1.1.1 | MIT |
| string-width | 4.2.3 | MIT |
| strip-ansi | 6.0.1 | MIT |
| sumchecker | 3.0.1 | Apache-2.0 |
| supports-color | 7.2.0 | MIT |
| tar | 7.5.24 | BlueOak-1.0.0 |
| temp-file | 3.4.0 | MIT |
| tiny-async-pool | 1.3.0 | MIT |
| tinybench | 6.2.5 | MIT |
| tinyexec | 1.4.0 | MIT |
| tinyglobby | 0.2.17 | MIT |
| tmp | 0.2.7 | MIT |
| tmp-promise | 3.0.3 | MIT |
| truncate-utf8-bytes | 1.0.2 | WTFPL |
| tslib | 2.9.1 | 0BSD |
| type-fest | 0.13.1 | (MIT OR CC0-1.0) |
| typescript | 7.0.2 | Apache-2.0 |
| undici | 6.29.2 | MIT |
| undici | 7.30.3 | MIT |
| undici-types | 7.24.6 | MIT |
| undici-types | 8.9.0 | MIT |
| universalify | 0.1.2 | MIT |
| universalify | 2.0.1 | MIT |
| unzipper | 0.12.5 | MIT |
| utf8-byte-length | 1.0.5 | (WTFPL OR MIT) |
| util-deprecate | 1.0.2 | MIT |
| vite | 8.4.1 | MIT |
| vitest | 5.1.2 | MIT |
| webcrypto-core | 1.9.2 | MIT |
| which | 2.0.2 | ISC |
| which | 5.0.0 | ISC |
| which | 6.0.1 | ISC |
| why-is-node-running | 3.2.1 | MIT |
| wrap-ansi | 7.0.0 | MIT |
| wrappy | 1.0.2 | ISC |
| xmlbuilder | 15.1.1 | MIT |
| y18n | 5.0.8 | ISC |
| yallist | 4.0.0 | ISC |
| yallist | 5.0.0 | BlueOak-1.0.0 |
| yargs | 17.7.3 | MIT |
| yargs-parser | 21.1.1 | ISC |
| yocto-queue | 0.1.0 | MIT |
