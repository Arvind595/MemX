/*
 * MemProg_I2C - MemProg firmware for Arduino Uno / Nano (ATmega328P)
 * Interfaces in this build: I2C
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
 *  I2C EEPROM / FRAM (24Cxx):
 *    chip 1,2,3 A0-A2 -> GND  chip 5 SDA -> A4 (+4.7k pull-up to VCC)
 *    chip 4 GND -> GND        chip 6 SCL -> A5 (+4.7k pull-up to VCC)
 *    chip 7 WP  -> GND        chip 8 VCC -> 5 V (or 3.3 V)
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
