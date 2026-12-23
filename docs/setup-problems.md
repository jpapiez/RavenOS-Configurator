# Setup problems and what to do

Everything that went wrong, or looked wrong, while setting up a printer from scratch. Each entry says what you see, what it means and what to do. Notes for us are at the bottom.

First written on 19 December 2026, during the full run on the 300 Hybrid (BTT Octopus Pro 429, LDO Orbitool O2S, Beacon).

**Golden rule:** if a flash fails on a board that worked before, don't open the printer and don't fit a jumper yet. Switch the whole printer off and on first.

## Writing the drive

### "Read-back check failed"

- **Means:** the app could not read the drive back to check it. On Ubuntu 26.04 this came from the app, not the drive.
- **Do:** install the newest version of the app and write the drive again. If it still fails, try another USB port, then another drive.

## First start of the Pi

### It seems stuck, or very slow

- **Means:** the Pi is downloading and installing everything. On the 300 this took about 16 minutes.
- **Do:** leave it on. Don't pull the power.

### "Moonraker disconnected"

- **Means:** normal during the installation. Moonraker only starts near the end.
- **Do:** wait until the installation is finished.

### The drive runs slowly

- **Means:** the USB drive is in a slow (USB 2) port, often a black one.
- **Do:** shut the Pi down, switch the printer off and move the drive to a blue port.

## Flashing the boards

### The toolboard is in the list too (for example the Orbitool O2S)

- **Means:** this is correct. A toolboard has its own chip and runs Klipper, just like the main board.
- **Do:** only flash a board that says **Update needed** or **Not flashed yet**. **✓ Up to date** means it already has the right Klipper: leave it. **Flash again** is only there if you want to.

### The app offers to flash a board that was up to date before

- **Means:** the app couldn't read the board's version this time. It doesn't mean the board needs flashing.
- **Do:** go to another step and back to **Board preparation**, so the app reads the versions again. Flashing it anyway does no harm, but isn't needed.

### The flash failed, and now the board isn't found or the app asks for DFU mode

- **Means:** the board is probably waiting in its bootloader (Katapult, called CanBoot in older versions). It is not broken. The app doesn't recognise a board in this state yet, so it calls it a "New board".
- **Do:**
  1. Press **Cancel** on the DFU screen. Don't fit a jumper.
  2. Shut down the Pi in Mainsail, then switch the whole printer off for 10 seconds.
  3. Switch it on and wait until the Pi is back.
  4. In **Setup progress**, on the right, click **Main controller**, then **Scan again**.
  5. The board should show as **Exact match**. Go to **Board preparation** and flash it with **Automatic · USB**.
- **If it still isn't found:** only then use DFU mode.

This works when the failed flash wrote nothing to the board, so its old Klipper is still there.

### The same board is listed twice

One entry says "Added by you", the other "Exact match".

- **Means:** you added the board from the library, and the scan found it later. It is one board.
- **Do:** before you flash anything:
  1. In **Setup progress**, on the right, click **Main controller**.
  2. On the entry marked **Added by you**, press **Remove**.
  3. Check that the entry marked **Exact match** is set to **Main board**.
- **Why it matters:** otherwise your real board can be flashed as an extra board, with the wrong name.

### How do I go back a step?

Use the **Setup progress** list on the **right**, or the **←** button at the bottom of the page. The numbered list on the left is for the big steps of the app.

### The log shows "dfu-util: can't detach" or "Error running dfu-util"

- **Means:** harmless if the log then says "Flashing successful" and "The board came back at its path". Some boards restart before the flash tool has finished talking to them.
- **Do:** nothing.

## Notes for us

| Problem | Cause | Status |
|---|---|---|
| Read-back check failed | Ubuntu 26.04's `dd` can't do direct reads on these drives | Fixed, 8b1dd50 |
| First Octopus flash failed | Klipper's flash tool looked for the bootloader too early, then tried DFU; nothing was written | Fixed in RavenOS b8f5ca8. Not yet proven on a board that is really waiting in its bootloader: the 300 was power-cycled first, then flashed normally |
| Waiting board shown as "New board", DFU asked | The scan only knows names starting with `usb-Klipper_`, `usb-katapult_` and `usb-Beacon_`, not `usb-CanBoot_` | **Open.** Show it as "waiting in its bootloader" and offer USB flashing |
| Board listed twice | `mergeRows` kept the added row next to the found one, and the added one stayed main board | Fixed in the code on 19 December 2026 (toolboards too), in the next installer. A setup saved with both rows still needs Remove by hand |
| O2S offered for flashing although up to date | Its version was missing on the second visit. Most likely cause: the app could start several version reads at once, and they block each other on the USB port | Fixed in the code on 19 December 2026, in the next installer: one read at a time, a silent board is asked again, read again on every visit, and no green Flash button when the version is unknown. Not yet seen on a printer |
| Octopus flashed although up to date | It said "Up to date" with a "Flash again" button before the first try (seen in the recording) | Nothing to fix; the guide now says to leave such boards alone |
| Drive at 480 Mbit/s on the 300 | Drive in a USB 2 port | **Open.** Move it to a blue port, check for 5000 |
| "Permission denied: /dev/vcio" in Moonraker's log | Not looked into yet | **Open** |

Result on the 300: Octopus flashed at 19:32, O2S at 19:33, both on Klipper v0.14.0-17, Klipper ready.
