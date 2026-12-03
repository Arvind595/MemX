#!/usr/bin/env python3
"""
Copies the shared firmware sources (firmware/common + firmware/ports) into
every Arduino sketch folder and into the STM32CubeIDE project, so each one
builds on its own.  Edit files in firmware/common or firmware/ports, then run:

    python3 tools/sync_firmware.py

To add a sketch for a new interface mix, add an entry to SKETCHES.
"""
import os, shutil

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
FW = os.path.join(ROOT, "firmware")
COMMON = os.path.join(FW, "common")
PORTS = os.path.join(FW, "ports")

WIRING = {
    "spi": """ *  SPI memory (25xxx flash / EEPROM / FRAM, SOIC-8 / DIP-8):
 *    chip 1 CS#  -> A0        chip 5 SI  -> D11 (MOSI)
 *    chip 2 SO   -> D12       chip 6 SCK -> D13
 *    chip 3 WP#  -> VCC       chip 7 HOLD# -> VCC
 *    chip 4 GND  -> GND       chip 8 VCC -> 3.3 V or 5 V (see chip!)
 *    3.3 V-only chips on a 5 V Uno need a level shifter on CS/SI/SCK.""",
    "i2c": """ *  I2C EEPROM / FRAM (24Cxx):
 *    chip 1,2,3 A0-A2 -> GND  chip 5 SDA -> A4 (+4.7k pull-up to VCC)
 *    chip 4 GND -> GND        chip 6 SCL -> A5 (+4.7k pull-up to VCC)
 *    chip 7 WP  -> GND        chip 8 VCC -> 5 V (or 3.3 V)""",
    "mw": """ *  Microwire EEPROM (93Cxx):
 *    chip 1 CS  -> A0         chip 5 GND -> GND
 *    chip 2 CLK -> D13        chip 6 ORG -> VCC for x16, GND for x8
 *    chip 3 DI  -> D11        chip 7 NC
 *    chip 4 DO  -> D12        chip 8 VCC -> 5 V""",
    "par": """ *  Parallel memories (28C / 29F / 39SF / 27C / SRAM) through 3x 74HC595:
 *    D2..D9 -> D0..D7 of the chip      A1 -> OE#     A2 -> WE# (PGM#)
 *    D10 -> 595 RCLK (pin 12, all)     D11 -> 595 #1 SER (pin 14)
 *    D13 -> 595 SRCLK (pin 11, all)    595 /OE (13) -> GND, /SRCLR (10) -> 5 V
 *    595 #1 Q0-Q7 = A0-A7, #2 = A8-A15, #3 Q0-Q3 = A16-A19, Q4 = CE#, Q5 = VCC_HI
 *    A3 -> VPP_EN (EPROM programming module, 10k pull-down)
 *    The webapp 'Wiring' tab draws the exact pin map for the selected chip.""",
}

SKETCHES = {
    "MemProg_All":       dict(spi=1, i2c=1, mw=1, par=1, data=256),
    "MemProg_SPI":       dict(spi=1, i2c=0, mw=0, par=0, data=256),
    "MemProg_I2C":       dict(spi=0, i2c=1, mw=0, par=0, data=256),
    "MemProg_Microwire": dict(spi=0, i2c=0, mw=1, par=0, data=256),
    "MemProg_Parallel":  dict(spi=0, i2c=0, mw=0, par=1, data=256),
    # any Arduino-core board (Mega 2560, RP2040, ESP32 ...): pins in port_arduino_generic.cpp
    "MemProg_Generic":   dict(spi=1, i2c=1, mw=1, par=1, data=256, port="port_arduino_generic.cpp"),
}

GENERIC_NOTE = """// Generic Arduino build: pin numbers live in port_arduino_generic.cpp (PIN TABLE).
// Presets exist for Arduino Mega 2560 (all direct, no 595) and RP2040 Pico.
"""

CONFIG_TMPL = """/*
 * MemProg build configuration for sketch {name}
 * Enable only the interfaces you wire up; the webapp reads them back from
 * the board (INFO caps) and greys out chips this build cannot drive.
 */
#ifndef MP_BUILD_CONFIG_H
#define MP_BUILD_CONFIG_H

#define MP_ENABLE_SPI   {spi}   /* 25xxx SPI flash / EEPROM / FRAM      */
#define MP_ENABLE_I2C   {i2c}   /* 24Cxx I2C EEPROM / FRAM              */
#define MP_ENABLE_MW    {mw}   /* 93Cxx Microwire EEPROM               */
#define MP_ENABLE_PAR   {par}   /* parallel EEPROM/flash/EPROM/SRAM     */

#define MP_MAX_DATA     {data} /* bytes per READ/WRITE frame (RAM!)    */
#define MP_SERIAL_BAUD  1000000UL /* must match the webapp baud setting */
#define MP_SKETCH_NAME  "{name}"

#endif
"""

INO_TMPL = """/*
 * {name} - MemProg firmware for Arduino Uno / Nano (ATmega328P)
 * Interfaces in this build: {ifaces}
 *
 * Host: webapp/index.html (Web Serial or Python bridge) or tools/memprog_cli.py
 * Serial: {baud} baud (set the same value in the webapp)
 *
 * Files in this sketch
 *   mp_build_config.h  which interfaces are compiled in   <- edit me
 *   port_avr_uno.cpp   the only MCU specific code (pins)   <- port to a new MCU here
 *   drv_*.c            one driver per memory interface
 *   mp_core.c          protocol engine (shared by every build)
 *
 * Wiring
{wiring}
 */
#include "mp_core.h"
#include "mp_port.h"

void setup()
{{
    port_init();   /* pins to a safe state, 595 cleared, serial up */
    mp_init();
}}

void loop()
{{
    mp_task();     /* parse host frames, run commands */
}}
"""


def copy(src, dst_dir, name=None):
    os.makedirs(dst_dir, exist_ok=True)
    shutil.copy2(src, os.path.join(dst_dir, name or os.path.basename(src)))


def main():
    hdrs = ["mp_protocol.h", "mp_port.h", "mp_core.h"]
    drv = {"spi": "drv_spi.c", "i2c": "drv_i2c.c", "mw": "drv_mw.c", "par": "drv_par.c"}
    names = {"spi": "SPI", "i2c": "I2C", "mw": "Microwire", "par": "Parallel"}
    for name, cfg in SKETCHES.items():
        d = os.path.join(FW, "arduino", name)
        if os.path.isdir(d):
            shutil.rmtree(d)
        os.makedirs(d)
        for h in hdrs + ["mp_core.c"]:
            copy(os.path.join(COMMON, h), d)
        on = [k for k in ("spi", "i2c", "mw", "par") if cfg[k]]
        for k in on:
            copy(os.path.join(COMMON, drv[k]), d)
        copy(os.path.join(PORTS, cfg.get("port", "port_avr_uno.cpp")), d)
        with open(os.path.join(d, "mp_build_config.h"), "w") as f:
            f.write(CONFIG_TMPL.format(name=name, **{k: v for k, v in cfg.items() if k != "port"}))
        with open(os.path.join(d, name + ".ino"), "w") as f:
            f.write((GENERIC_NOTE if "port" in cfg else "") + INO_TMPL.format(name=name, ifaces=", ".join(names[k] for k in on), baud=1000000,
                                    wiring="\n *\n".join(WIRING[k] for k in on)))
        print("sketch", name, "->", ", ".join(names[k] for k in on))

    # STM32CubeIDE project (all interfaces, flip MP_ENABLE_* in Core/Inc/mp_build_config.h)
    proj = os.path.join(FW, "stm32", "MemProg_F411")
    if os.path.isdir(proj):
        for h in hdrs:
            copy(os.path.join(COMMON, h), os.path.join(proj, "Core", "Inc"))
        for c in ["mp_core.c"] + list(drv.values()):
            copy(os.path.join(COMMON, c), os.path.join(proj, "Core", "Src"))
        copy(os.path.join(PORTS, "port_stm32f411.c"), os.path.join(proj, "Core", "Src"))
        print("stm32 project synced")


if __name__ == "__main__":
    main()
