// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
/**
 * The (?) help boxes (Q187, 2026-12-09): ONE place for the "what it does / how it works / where it comes from" text, so the
 * app and the online docs later (Q125–Q128) read the same words. Printer terms, no "RatOS" wording. Add an entry here, then
 * `<Help id="…" />` next to the field's label.
 */
export interface HelpEntry {
  title: string;
  /** What it does, in printer terms. */
  what: string;
  /** How it works / what the app does with it. */
  how?: string[];
  /** Where the behaviour or the values come from. */
  source?: { text: string; link?: string };
}

const AUTOTUNE = { text: 'Klipper TMC Autotune (andrewmcgr/klipper_tmc_autotune)', link: 'https://github.com/andrewmcgr/klipper_tmc_autotune' };

export const HELP: Record<string, HelpEntry> = {
  'emmc.carrier': {
    title: 'Carrier board',
    what: 'The board your Compute Module sits on. Each board has its own boot switch, so the steps above follow the board you pick.',
    how: [
      'Picked board: the switches, the USB port and the power exactly as the maker’s manual says, and which switches go back afterwards.',
      'Not listed: the general steps. Look for a switch or jumper called “BOOT”, “RPIBOOT”, “nRPIBOOT” or “Disable eMMC boot” on your board.',
      'Your board missing? Send it in on our Discord (#printer-submissions) with its manual, and we add it to the library.',
    ],
    source: { text: 'Our library (library/carriers), from each maker’s user manual' },
  },
  'pi.storage': {
    title: 'Storage',
    what: 'Where the space on the Pi’s drive goes.',
    how: [
      'Drive makers count 1 GB as 1,000,000,000 bytes; so does this app. A “128 GB” drive is 128 GB here too (your computer may say 119 GB, the same size counted in 1,073,741,824-byte steps).',
      'Start + boot: the small parts the Pi starts from.',
      'System A: RavenOS with Debian, Klipper, Moonraker and the web page; the printer runs on it.',
      'Spare B: a second system, used for safe system upgrades. The upgrade goes onto the spare side, and if the new system doesn’t work, the Pi goes back to the old one by itself.',
      'Your files: config, G-code, logs, timelapses and print history. Both systems share it. The file system itself takes a few GB of it, so “free” starts a little below the size.',
      'Without the A/B layout there is no spare and no separate part for your files: they sit on the system.',
    ],
    source: { text: 'The partition sizes the app’s first-start install recorded on the Pi (Moonraker database, ravenos/storage)' },
  },
  'ab.system': {
    title: 'System upgrade (A/B)',
    what: 'Upgrades the Pi’s system packages (Debian and the Linux kernel) without risking a Pi that doesn’t start.',
    how: [
      'The drive holds two complete systems, A and B. The printer runs on one, the other is the spare.',
      'Upgrade system copies the running system onto the spare side and upgrades the copy. The running system isn’t touched, and the Pi carries on if this app is closed. A print stops the preparation.',
      'Restart into it starts the new system once, on trial. The Pi checks it for up to 5 minutes (network, Moonraker, Mainsail, Klipper). All good: it stays. Anything wrong: the Pi goes back to the old system by itself.',
      'Go back starts the previous system again, as long as the spare side still holds it.',
      'Your config, G-code files and print history are on a shared part of the drive, so both systems see the same ones.',
      'Klipper, Moonraker, Mainsail and RavenOS keep updating in the list above.',
    ],
    source: { text: 'Raspberry Pi’s own A/B start (autoboot.txt and tryboot)', link: 'https://www.raspberrypi.com/documentation/computers/config_txt.html' },
  },
  'endstop.xy': {
    title: 'X / Y Endstop',
    what: 'How the printer finds the end of the axis when it homes.',
    how: [
      'Physical Endstop: a switch at the end of the axis. Works without tuning.',
      'Sensorless Homing: no switch, the motor driver feels when the axis reaches its end. It needs a TMC2209, 2130, 2240 or 5160 whose DIAG pin reaches the board.',
      'For sensorless homing the app writes a low homing current, a starting sensitivity and 50 mm/s. You tune current and sensitivity in printer.cfg before the first print.',
      'Not possible: X on an IDEX, or a driver or slot that can’t do it. The list then shows the reason.',
    ],
    source: { text: 'Klipper: sensorless homing', link: 'https://www.klipper3d.org/TMC_Drivers.html#sensorless-homing' },
  },
  'motor.slot': {
    title: 'Motor slot',
    what: 'The motor port on the board that this motor is plugged into.',
    how: [
      'Each slot gives Klipper the step, direction and enable pins and the driver’s UART/SPI pin, taken from the board’s profile.',
      'Every motor needs its own slot; a slot used twice stops the save.',
      'The tag in the field shows which board the slot is on.',
    ],
    source: { text: 'The board’s pinout in our board library (maker’s defaults).' },
  },
  'motor.driver': {
    title: 'Driver',
    what: 'The stepper driver chip or stick that powers this motor.',
    how: [
      'It decides the highest current you can set, the voltages you can pick, and whether TMC Autotune can tune it.',
      'Drivers built into a board (or the toolhead board) are fixed and can’t be changed here.',
    ],
    source: { text: 'Driver data (maximum current, voltages, sense resistor) from our driver library.' },
  },
  'motor.model': {
    title: 'Motor model',
    what: 'The exact stepper motor fitted on this axis.',
    how: [
      'Picking a motor from our library fills in its default running current for this driver and voltage. You can still type your own value.',
      'Fixed values for its driver come from our motor library (see Driver tuning). The “Autotune” tag means TMC Autotune’s list knows the motor, so you can pick TMC Autotune under Driver tuning.',
      'Not listed? Ask for it on our Discord or GitHub. Once it’s in our library it appears here after the next app update.',
    ],
    source: { text: 'Maker data sheets (our motor library) and TMC Autotune’s motor list.', link: AUTOTUNE.link },
  },
  'motor.voltage': {
    title: 'Voltage',
    what: 'The supply voltage the driver runs this motor on.',
    how: [
      'Higher voltage keeps more torque at high speed. It must be a voltage both the board and the driver support, so the list only shows those.',
      'TMC Autotune uses it to work out the driver settings, so it must match the power supply really wired to the driver.',
    ],
  },
  'motor.current': {
    title: 'Current (A RMS)',
    what: 'How much current the driver sends through the motor while it moves.',
    how: [
      'Picking a motor fills in a default: its “Normal” value for this driver and voltage, or 70 % of the motor’s rating.',
      'You can type any value. Over the motor’s rating (peak ÷ 1.41) shows a warning: it will run hot, but you can save.',
      'Over the driver’s maximum is an error and stops the save.',
      'More current = more torque and more heat. Lower it if the motor gets too hot to touch.',
      'This current flows the whole time the motor is on, also standing still. Drivers and motors get warm even when the printer isn’t moving.',
    ],
  },
  'motor.tuning': {
    title: 'Driver tuning',
    what: 'How the driver is set up for this motor: Fixed values (recommended) or TMC Autotune.',
    how: [
      'Fixed values: measured driver values (TBL, TOFF, HEND, HSTRT) for exactly this motor, driver, voltage and current, from our motor library. Performance mode switches them together with the current.',
      'No values for this motor at this current: Klipper’s defaults are used, and the box below says so. Values can be added in the Hardware profiler.',
      'TMC Autotune: works the driver values out from the motor’s data each time Klipper starts. It’s only applied when there are no fixed values for the motor, the same way on X, Y, Z and extruders. For users who want it and can check the result: watch the motor temperature and look for skipped steps.',
      'If TMC Autotune can’t tune this driver type or doesn’t know this motor, Klipper’s defaults are used, and the box below says so.',
    ],
    source: { text: 'Fixed values: the motor maker’s data where we have it, otherwise the measured values from the RatOS project (credited in THIRD-PARTY.md).' },
  },
  'motion.performance': {
    title: 'Performance mode',
    what: 'One switch for the whole motor set: the printer maker’s normal values or its performance values.',
    how: [
      'Changes the motor current, the speed and acceleration limits (also Z, square corner velocity and the macros’ travel speed) and the fixed driver values that belong to each current.',
      'Only motors still on the printer’s defaults switch current; motors you changed keep your values.',
      'The higher current flows the whole time the motors are on, also standing still: the drivers need active cooling (MCU cooling fan).',
      'Stealthchop beats it: with Stealthchop on, the limits stay capped at 135 mm/s.',
      'Only printers whose maker gives two sets of values have it.',
    ],
  },
  'motor.goal': {
    title: 'Tuning goal',
    what: 'What TMC Autotune tunes this driver for: smooth and strong (Performance) or quiet (Silent).',
    how: [
      'The mode is set ONCE when Klipper starts. It never switches back and forth while printing, so there is no speed or quality lost to switching.',
      'Performance (recommended) = SpreadCycle at every speed: full torque at high speed, a bit louder.',
      'Silent = StealthChop at every speed: very quiet, less torque at high speed.',
      'Performance is used unless you pick Silent, on every motor alike: the same motor on the same driver is tuned the same on X, Y and Z.',
      'Think twice about Silent on Z or a fast axis: with less torque a motor can lose steps on fast moves.',
    ],
    source: AUTOTUNE,
  },
  'motor.setall': {
    title: 'Set all X / Y / Z motors',
    what: 'Changes the driver or the motor model of every X, Y and Z motor in one go.',
    how: ['Extruders and drivers built into a board stay as they are.', 'Picking a motor here also fills each motor’s default current.'],
  },
  'motor.driver.builtin': {
    title: 'Driver (built into the board)',
    what: 'This motor’s slot is on a board with its own driver chip, for example the TMC4671 on the Ouroboros. It can’t be changed here.',
    how: [
      'The chip runs the motor in closed loop with the motor’s encoder, so there is no voltage, current or TMC Autotune setting.',
      'It needs a Klipper add-on. The save installs it by itself, there is nothing to add.',
      'The config gets the short form: the board’s and the motor’s profile from the add-on, plus its two self-tune switches.',
    ],
    source: { text: 'Our driver library, from the board maker’s plugin reference.', link: 'https://docs.isiks.tech/ouroboros/plugin-reference/' },
  },
  'motor.model.linked': {
    title: 'Motor model (closed loop)',
    what: 'The motor fitted to this axis. Only motors the driver has a motor profile for are listed.',
    how: [
      'The motor profile holds the encoder resolution and the current, so you don’t type a current here.',
      'A motor not listed needs a motor profile in the driver add-on first, then we link it in our library.',
    ],
    source: { text: 'The driver add-on’s motor profiles, linked in our driver library.' },
  },
  'motor.afterstart': {
    title: 'Self-tune at first start',
    what: 'A one-time step after the first start with this driver.',
    how: [
      'When Klipper starts, the driver measures the motor and works out its own current and motion settings. The motors buzz briefly.',
      'Run SAVE_CONFIG once in the console so the results are kept in the config.',
    ],
    source: { text: 'The driver add-on’s tune switches (tune_current_pid, tune_motion_pid).', link: 'https://github.com/andrewmcgr/tmc-4671' },
  },
  'addon.macro-folder': {
    title: 'Folder name on the printer',
    what: 'The folder in the printer’s config folder that your macro files are copied to. It starts as the name of the folder you picked on this PC.',
    how: [
      'Change it to any name you like: letters, digits, - _ and . (no spaces or /).',
      'printer.cfg gets one line for it: [include <name>/*.cfg].',
      'Names RavenOS or an add-on use (RavenOS, mmu, …) can’t be picked.',
      'Renamed after a save? The old include line is removed on the next save; the old folder stays on the printer, untouched, so you can delete it in Mainsail when you no longer need it.',
    ],
    source: { text: 'Your choice (Q326); Klipper’s [include] with a wildcard.' },
  },
  'addon.mainsail-ui': {
    title: 'Mainsail UI restore',
    what: 'Brings back how Mainsail looked on this printer before: dashboard layout, macro button groups, temperature presets, printer name, colours, jog steps and cameras. It holds only Mainsail’s look and buttons, never printer settings.',
    how: [
      'Make the file in Mainsail first: Settings → General → Backup. It downloads as backup-mainsail.json.',
      'Pick it here. Each part has a switch; all are on.',
      'It’s written at the end of the last step, once the printer is finished and checked. Reload Mainsail afterwards (Ctrl+Shift+R).',
      'Buttons for macros this printer doesn’t have are taken out of their groups. The printer name in the file is used.',
      'The VAOC camera is never added to Mainsail’s camera list (the VAOC menu shows it). Print history and timelapse settings are not brought back.',
    ],
    source: { text: 'Mainsail’s own Backup/Restore format; Moonraker’s database and webcam API.', link: 'https://moonraker.readthedocs.io/en/latest/web_api/#database-apis' },
  },
  'addon.macros': {
    title: 'Macros',
    what: 'Which load, unload and tool-change macros the unit runs: our RavenOS MMU macros (BETA) or the maker’s own, as they ship them.',
    how: [
      'RavenOS MMU macros (BETA): load and unload by sensor, never by a fixed length; the buffer feeds while loading and is switched off and parked when unloading; unload cuts first and only pulls once the cut is confirmed; purges in full moves.',
      'The maker’s own macros: exactly as the maker ships them in its config folder.',
      'Our macro files aren’t released yet: until they are, saving installs the maker’s macros either way. Your pick is kept and used once ours are out.',
    ],
  },
  'addon.units': {
    title: 'Units',
    what: 'How many of this unit the printer has: 0 = this printer has none, 1–4 = that many units. Each unit is an MMU with its own buffer: the MMU can’t be controlled without it, so 2 units means 2 MMUs and 2 buffers.',
    how: [
      'The slots per unit come from the unit’s profile in our library (the ViViD has 4).',
      'Units count from 1 across the whole group, as the maker names them (ViViD: vivid, vivid_2); tools and slots count from 0 in that order (unit 1 = T0–T3, unit 2 = T4–T7, …). The slot → tool map can be changed any time in Mainsail.',
      'Each unit’s boards are flashed with the others on this page.',
    ],
  },
  'addon.unit': {
    title: 'MMU/MCU unit',
    what: 'A filament changer or other unit with its own boards. It can be added to any printer; it isn’t part of a printer’s profile. Everything about it comes from its profile in our library, set to the maker’s defaults.',
    how: [
      'Flash its boards right here on its card.',
      'On save, the app installs the maker’s Klipper plugin as the maker ships it, copies the maker’s config folder (only when it isn’t there yet, so your settings are never overwritten), fills in the boards’ USB names and adds its include line to printer.cfg.',
      'You set up the rest in that config folder afterwards, as with the maker’s own installer: cutter, purge, brush and macros.',
      'Removing the unit here removes the plugin and the include line; your config folder stays on the printer.',
    ],
    source: { text: 'The unit’s profile in our library, from the maker’s documents.' },
  },
  'addon.ravenos-mmu-macros': {
    title: 'RavenOS MMU macros (BETA)',
    what: 'Our own load, unload and tool-change macros for units running BTT’s MMS plugin (the ViViD), an alternative to BTT’s. Optional: the app never installs them for you.',
    how: [
      'Load and unload by sensor, never by a fixed length; the buffer feeds while loading and is switched off and parked when unloading.',
      'Unload cuts first and only pulls once the cut is confirmed; purges are done in full moves.',
      'BETA: they work on our printers but may still change. Add them to bigtreetech-mms yourself, in place of BTT’s macros.',
    ],
  },
  'screen.timelapse': {
    title: 'Timelapse',
    what: 'Turns every print into a short video, filmed by the printer’s camera.',
    how: [
      'The camera takes one picture per layer. When the print ends, the Pi joins them into a video, which you watch or download in Mainsail’s Timelapse page.',
      'The slicer asks for each picture: its layer-change G-code needs TIMELAPSE_TAKE_FRAME. Many ready-made Klipper slicer profiles already have it; otherwise add that one line.',
      'Mainsail → Settings → Timelapse holds the settings: one picture per layer or every few seconds (hyperlapse), park the head out of the way for each picture, frame rate and video length.',
      'Only with the camera on: without a camera there is nothing to film, so it isn’t installed.',
      'The videos are stored on the Pi under printer_data/timelapse.',
    ],
    source: { text: 'Moonraker Timelapse (mainsail-crew/moonraker-timelapse)', link: 'https://github.com/mainsail-crew/moonraker-timelapse' },
  },
  'screen.rotation': {
    title: 'Screen rotation',
    what: 'Turns the KlipperScreen picture and the touch input together, for a screen mounted sideways or upside down.',
    how: [
      'Pick how the screen is mounted on the printer: turned left, turned right or upside down. The small tab on each picture is the screen’s own bottom edge, usually where its cable is.',
      'The picture in each button shows what you’ll see: the content upright on the turned screen.',
      'The touch input turns with the picture, so a touch lands where you press. This works for any touchscreen.',
      'You can change it later on the printer: Mainsail’s sidebar → Screen. The screen restarts for a few seconds, no reboot.',
      'Small SPI screens (3.5″ and similar) turn a different way and aren’t covered yet.',
    ],
    source: { text: 'KlipperScreen docs: Screen rotation and Touch rotation', link: 'https://klipperscreen.github.io/KlipperScreen/Troubleshooting/Rotation/' },
  },
  'addon.beta': {
    title: 'BETA add-on',
    what: 'Its makers call this add-on beta: it works, but how it is set up may still change.',
    how: ['Updates come from the makers through the printer’s update page, like every other add-on.'],
  },
};
