// SPDX-License-Identifier: GPL-3.0-or-later · Copyright (C) 2026 ECOM Extensions Pty Ltd
// What a Pi's USB and CAN scan answers in the browser preview and the tests (our own mock-up's case).

/** A Klipper board nobody can name, as in the mock-up. */
export const SAMPLE_UNKNOWN = ['/dev/serial/by-id/usb-Klipper_stm32h723xx_2A0019001851333034393935-if00'];

/**
 * Toolboard scan for the preview and tests (Moonraker /machine/peripherals/serial and /canbus shapes):
 * the mock-up's case, one EBB36 v1.2 named for T0 on USB, plus one unnamed node on CAN.
 */
export const SAMPLE_SERIAL = {
  serial_devices: [
    { device_type: 'usb', device_path: '/dev/ttyACM0', path_by_id: '/dev/serial/by-id/usb-Klipper_stm32h723xx_btt-octopus-pro-h723-11-if00' },
    { device_type: 'usb', device_path: '/dev/ttyACM1', path_by_id: '/dev/serial/by-id/usb-Klipper_stm32g0b1xx_btt-ebb36-12-t0-if00' },
    { device_type: 'hardware_uart', device_path: '/dev/ttyAMA10', path_by_id: null },
  ],
};
export const SAMPLE_CAN = { can_uuids: [{ uuid: '81d04be6a2c3', application: 'Klipper' }] };
