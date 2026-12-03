// Generic Arduino build: pin numbers live in port_arduino_generic.cpp (PIN TABLE).
// Presets exist for Arduino Mega 2560 (all direct, no 595) and RP2040 Pico.
/*
 * MemProg_Generic - MemProg firmware for Arduino Uno / Nano (ATmega328P)
 * Interfaces in this build: SPI, I2C, Microwire, Parallel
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
 *
 *  I2C EEPROM / FRAM (24Cxx):
 *    chip 1,2,3 A0-A2 -> GND  chip 5 SDA -> A4 (+4.7k pull-up to VCC)
 *    chip 4 GND -> GND        chip 6 SCL -> A5 (+4.7k pull-up to VCC)
 *    chip 7 WP  -> GND        chip 8 VCC -> 5 V (or 3.3 V)
 *
 *  Microwire EEPROM (93Cxx):
 *    chip 1 CS  -> A0         chip 5 GND -> GND
 *    chip 2 CLK -> D13        chip 6 ORG -> VCC for x16, GND for x8
 *    chip 3 DI  -> D11        chip 7 NC
 *    chip 4 DO  -> D12        chip 8 VCC -> 5 V
 *
 *  Parallel memories (28C / 29F / 39SF / 27C / SRAM) through 3x 74HC595:
 *    D2..D9 -> D0..D7 of the chip      A1 -> OE#     A2 -> WE# (PGM#)
 *    D10 -> 595 RCLK (pin 12, all)     D11 -> 595 #1 SER (pin 14)
 *    D13 -> 595 SRCLK (pin 11, all)    595 /OE (13) -> GND, /SRCLR (10) -> 5 V
 *    595 #1 Q0-Q7 = A0-A7, #2 = A8-A15, #3 Q0-Q3 = A16-A19, Q4 = CE#, Q5 = VCC_HI
 *    A3 -> VPP_EN (EPROM programming module, 10k pull-down)
 *    The webapp 'Wiring' tab draws the exact pin map for the selected chip.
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
