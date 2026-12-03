/*
 * MemProg_Microwire - MemProg firmware for Arduino Uno / Nano (ATmega328P)
 * Interfaces in this build: Microwire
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
 *  Microwire EEPROM (93Cxx):
 *    chip 1 CS  -> A0         chip 5 GND -> GND
 *    chip 2 CLK -> D13        chip 6 ORG -> VCC for x16, GND for x8
 *    chip 3 DI  -> D11        chip 7 NC
 *    chip 4 DO  -> D12        chip 8 VCC -> 5 V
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
