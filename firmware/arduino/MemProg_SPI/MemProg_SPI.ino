/*
 * MemProg_SPI - MemProg firmware for Arduino Uno / Nano (ATmega328P)
 * Interfaces in this build: SPI
 *
 * Host: webapp/index.html (Web Serial or Python bridge) or tools/memprog_cli.py
 * Serial: 1000000 baud (set the same value in the webapp)
 *
 * Files in this sketch
 *   mp_build_config.h  which interfaces are compiled in   <- edit me
 *   port_avr_uno.cpp   the only MCU specific code (pins)   <- port to a new MCU here
 *   drv_*.c            one driver per memory interface
 *   mp_core.c          protocol engine (shared by every build)
 *
 * Wiring
 *  SPI memory (25xxx flash / EEPROM / FRAM, SOIC-8 / DIP-8):
 *    chip 1 CS#  -> A0        chip 5 SI  -> D11 (MOSI)
 *    chip 2 SO   -> D12       chip 6 SCK -> D13
 *    chip 3 WP#  -> VCC       chip 7 HOLD# -> VCC
 *    chip 4 GND  -> GND       chip 8 VCC -> 3.3 V or 5 V (see chip!)
 *    3.3 V-only chips on a 5 V Uno need a level shifter on CS/SI/SCK.
 */
#include "mp_core.h"
#include "mp_port.h"

void setup()
{
    port_init();   /* pins to a safe state, 595 cleared, serial up */
    mp_init();
}

void loop()
{
    mp_task();     /* parse host frames, run commands */
}
