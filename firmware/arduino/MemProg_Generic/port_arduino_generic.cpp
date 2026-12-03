/*
 * MemProg - port_arduino_generic.cpp : portable port using only the Arduino API
 * (pinMode / digitalWrite / digitalRead / SPI library).  Runs on any board with
 * an Arduino core: Mega 2560, Leonardo, Due, ESP32, ESP8266, RP2040 (Pico),
 * STM32duino, Teensy ...  Slower than the hand-tuned ports, but every pin is
 * a number in the table below - change the MCU by editing this table only.
 *
 * Address lines can be driven
 *   ADDR_MODE_595 = 1 : through 3x 74HC595 on the hardware SPI pins (MOSI/SCK) + latch pin
 *   ADDR_MODE_595 = 0 : directly from 20 GPIOs (e.g. Arduino Mega 2560)
 * Only changed address bits are written, so sequential access stays fast.
 *
 * IMPORTANT: 3.3 V boards (ESP32, RP2040, Due) must not see 5 V on their inputs:
 * use 3.3 V memories, or level shifters on D0..D7 / MISO / SDA / DO.
 */
#include <Arduino.h>
#include <SPI.h>
#include "mp_port.h"
#include "mp_protocol.h"

#ifndef MP_SERIAL_BAUD
#define MP_SERIAL_BAUD 1000000UL
#endif
#ifndef MP_SKETCH_NAME
#define MP_SKETCH_NAME "MemProg_Generic"
#endif
#define NOPIN 255

/* ======================== PIN TABLE : EDIT HERE ============================ */
#if defined(ARDUINO_AVR_MEGA2560)
  /* Arduino Mega 2560: everything direct, no 595 needed */
  #define BOARD_LABEL   "Arduino Mega 2560"
  #define LOGIC_MV      5000
  #define ADDR_MODE_595 0
  static const uint8_t DATA_PINS[8]  = {22, 23, 24, 25, 26, 27, 28, 29};
  static const uint8_t ADDR_PINS[20] = {30, 31, 32, 33, 34, 35, 36, 37, 38, 39,
                                        40, 41, 42, 43, 44, 45, 46, 47, 48, 49};
  #define PIN_CE        2
  #define PIN_OE        3
  #define PIN_WE        4
  #define PIN_VPP       5
  #define PIN_VCCHI     6
  #define PIN_SPI_CS    53      /* SPI: MOSI 51, MISO 50, SCK 52 */
  #define PIN_MOSI      51
  #define PIN_MISO      50
  #define PIN_SCK       52
  #define PIN_SDA       20
  #define PIN_SCL       21
  #define PIN_LED       13
#elif defined(ARDUINO_ARCH_RP2040)
  /* Raspberry Pi Pico (3.3 V): 595 chain on SPI0 */
  #define BOARD_LABEL   "RP2040 Pico"
  #define LOGIC_MV      3300
  #define ADDR_MODE_595 1
  static const uint8_t DATA_PINS[8]  = {2, 3, 4, 5, 6, 7, 8, 9};
  static const uint8_t ADDR_PINS[20] = {0};
  #define PIN_SR_LATCH  17
  #define PIN_CE        NOPIN   /* NOPIN = 595 bit 20 */
  #define PIN_OE        10
  #define PIN_WE        11
  #define PIN_VPP       12
  #define PIN_VCCHI     NOPIN   /* 595 bit 21 */
  #define PIN_SPI_CS    13
  #define PIN_MOSI      19
  #define PIN_MISO      16
  #define PIN_SCK       18
  #define PIN_SDA       14
  #define PIN_SCL       15
  #define PIN_LED       25
#else
  /* Default: Uno / Nano pin map (same as port_avr_uno.cpp) */
  #define BOARD_LABEL   "Arduino (generic)"
  #define LOGIC_MV      5000
  #define ADDR_MODE_595 1
  static const uint8_t DATA_PINS[8]  = {2, 3, 4, 5, 6, 7, 8, 9};
  static const uint8_t ADDR_PINS[20] = {0};
  #define PIN_SR_LATCH  10
  #define PIN_CE        NOPIN
  #define PIN_OE        A1
  #define PIN_WE        A2
  #define PIN_VPP       A3
  #define PIN_VCCHI     NOPIN
  #define PIN_SPI_CS    A0
  #define PIN_MOSI      11
  #define PIN_MISO      12
  #define PIN_SCK       13
  #define PIN_SDA       A4
  #define PIN_SCL       A5
  #define PIN_LED       NOPIN
#endif
/* ========================================================================== */

#define SR_CE_BIT    20
#define SR_VCCHI_BIT 21

static uint32_t s_addr = 0xFFFFFFFFUL;   /* last address written */
#if ADDR_MODE_595
static uint32_t s_sr = (1UL << SR_CE_BIT);
#endif
static uint8_t  s_dir_out;
static uint32_t s_spi_hz = 4000000UL;

static inline void pin_out(uint8_t p, uint8_t v) { if (p != NOPIN) digitalWrite(p, v ? HIGH : LOW); }

extern "C" uint8_t port_board_id(void) { return MP_BOARD_CUSTOM; }
extern "C" const char *port_board_name(void) { return BOARD_LABEL " (" MP_SKETCH_NAME ")"; }
extern "C" uint16_t port_logic_mv(void) { return LOGIC_MV; }
extern "C" uint16_t port_caps_extra(void)
{
#if MP_ENABLE_PAR
    return MP_CAP_VPP | MP_CAP_VCC_HI | MP_CAP_PROBE;
#else
    return 0;
#endif
}

#if ADDR_MODE_595 && MP_ENABLE_PAR
static void sr_latch(void)
{
    SPI.beginTransaction(SPISettings(8000000UL, MSBFIRST, SPI_MODE0));
    SPI.transfer((uint8_t)(s_sr >> 16));
    SPI.transfer((uint8_t)(s_sr >> 8));
    SPI.transfer((uint8_t)s_sr);
    SPI.endTransaction();
    digitalWrite(PIN_SR_LATCH, HIGH);
    digitalWrite(PIN_SR_LATCH, LOW);
}
#endif

extern "C" void port_init(void)
{
    uint8_t i;
    pin_out(PIN_OE, 1); pin_out(PIN_WE, 1); pin_out(PIN_CE, 1); pin_out(PIN_VPP, 0); pin_out(PIN_VCCHI, 0);
    pin_out(PIN_SPI_CS, 1);
    if (PIN_OE != NOPIN) pinMode(PIN_OE, OUTPUT);
    if (PIN_WE != NOPIN) pinMode(PIN_WE, OUTPUT);
    if (PIN_CE != NOPIN) pinMode(PIN_CE, OUTPUT);
    if (PIN_VPP != NOPIN) pinMode(PIN_VPP, OUTPUT);
    if (PIN_VCCHI != NOPIN) pinMode(PIN_VCCHI, OUTPUT);
    pinMode(PIN_SPI_CS, OUTPUT);
    for (i = 0; i < 8; i++) pinMode(DATA_PINS[i], INPUT_PULLUP);
#if !ADDR_MODE_595
    for (i = 0; i < 20; i++) { pinMode(ADDR_PINS[i], OUTPUT); digitalWrite(ADDR_PINS[i], LOW); }
#endif
    pinMode(PIN_SDA, INPUT_PULLUP);
    pinMode(PIN_SCL, INPUT_PULLUP);
    if (PIN_LED != NOPIN) pinMode(PIN_LED, OUTPUT);
#if ADDR_MODE_595 && MP_ENABLE_PAR
    pinMode(PIN_SR_LATCH, OUTPUT);
    digitalWrite(PIN_SR_LATCH, LOW);
    SPI.begin();
    s_sr = (1UL << SR_CE_BIT);
    sr_latch();
#endif
    Serial.begin(MP_SERIAL_BAUD);
}

extern "C" void port_idle(void)
{
    uint8_t i;
    pin_out(PIN_OE, 1); pin_out(PIN_WE, 1); pin_out(PIN_CE, 1); pin_out(PIN_VPP, 0); pin_out(PIN_VCCHI, 0);
    pin_out(PIN_SPI_CS, 1);
    for (i = 0; i < 8; i++) pinMode(DATA_PINS[i], INPUT_PULLUP);
    s_dir_out = 0;
    pinMode(PIN_SDA, INPUT_PULLUP);
    pinMode(PIN_SCL, INPUT_PULLUP);
#if ADDR_MODE_595 && MP_ENABLE_PAR
    s_sr = (1UL << SR_CE_BIT);
    sr_latch();
#endif
}

extern "C" uint32_t port_millis(void) { return millis(); }
extern "C" uint32_t port_micros(void) { return micros(); }
extern "C" void port_delay_us(uint16_t us)
{
    while (us > 10000) { delayMicroseconds(10000); us -= 10000; }
    delayMicroseconds(us);
}
extern "C" void port_delay_ns(uint16_t ns) { if (ns >= 1000) delayMicroseconds(ns / 1000 + 1); else delayMicroseconds(1); }
extern "C" void port_led(uint8_t on) { pin_out(PIN_LED, on); }

extern "C" int port_host_read(void) { return Serial.read(); }
extern "C" void port_host_write(const uint8_t *b, uint16_t n) { Serial.write(b, n); }
extern "C" void port_host_flush(void) { Serial.flush(); }

#if MP_ENABLE_SPI
extern "C" void port_spi_begin(uint16_t khz)
{
    s_spi_hz = (uint32_t)khz * 1000UL;
    digitalWrite(PIN_SPI_CS, HIGH);
    SPI.begin();
}
extern "C" void port_spi_end(void) { digitalWrite(PIN_SPI_CS, HIGH); SPI.end(); }
extern "C" void port_spi_cs(uint8_t active)
{
    if (active) { SPI.beginTransaction(SPISettings(s_spi_hz, MSBFIRST, SPI_MODE0)); digitalWrite(PIN_SPI_CS, LOW); }
    else { digitalWrite(PIN_SPI_CS, HIGH); SPI.endTransaction(); }
}
extern "C" uint8_t port_spi_xfer(uint8_t b) { return SPI.transfer(b); }
#endif

#if MP_ENABLE_MW
extern "C" void port_mw_begin(void)
{
    SPI.end();
    digitalWrite(PIN_SPI_CS, LOW);
    pinMode(PIN_SCK, OUTPUT); digitalWrite(PIN_SCK, LOW);
    pinMode(PIN_MOSI, OUTPUT); digitalWrite(PIN_MOSI, LOW);
    pinMode(PIN_MISO, INPUT);
}
extern "C" void port_mw_end(void) { digitalWrite(PIN_SPI_CS, LOW); }
extern "C" void port_mw_cs(uint8_t l) { digitalWrite(PIN_SPI_CS, l ? HIGH : LOW); }
extern "C" void port_mw_sk(uint8_t l) { digitalWrite(PIN_SCK, l ? HIGH : LOW); }
extern "C" void port_mw_di(uint8_t l) { digitalWrite(PIN_MOSI, l ? HIGH : LOW); }
extern "C" uint8_t port_mw_do(void) { return digitalRead(PIN_MISO) ? 1 : 0; }
#endif

#if MP_ENABLE_I2C
extern "C" void port_i2c_begin(void) { pinMode(PIN_SDA, INPUT_PULLUP); pinMode(PIN_SCL, INPUT_PULLUP); }
extern "C" void port_i2c_end(void) { port_i2c_begin(); }
extern "C" void port_i2c_sda(uint8_t l)
{
    if (l) pinMode(PIN_SDA, INPUT_PULLUP);
    else { digitalWrite(PIN_SDA, LOW); pinMode(PIN_SDA, OUTPUT); }
}
extern "C" void port_i2c_scl(uint8_t l)
{
    if (l) pinMode(PIN_SCL, INPUT_PULLUP);
    else { digitalWrite(PIN_SCL, LOW); pinMode(PIN_SCL, OUTPUT); }
}
extern "C" uint8_t port_i2c_sda_in(void) { return digitalRead(PIN_SDA) ? 1 : 0; }
extern "C" uint8_t port_i2c_scl_in(void) { return digitalRead(PIN_SCL) ? 1 : 0; }
#endif

#if MP_ENABLE_PAR
extern "C" void port_par_begin(void)
{
#if ADDR_MODE_595
    SPI.begin();
    s_sr = (1UL << SR_CE_BIT);
    sr_latch();
#endif
    s_addr = 0xFFFFFFFFUL;
    port_par_data_dir(0);
}
extern "C" void port_par_end(void)
{
    port_par_data_dir(0);
    pin_out(PIN_OE, 1); pin_out(PIN_WE, 1); pin_out(PIN_CE, 1); pin_out(PIN_VPP, 0); pin_out(PIN_VCCHI, 0);
#if ADDR_MODE_595
    s_sr = (1UL << SR_CE_BIT);
    sr_latch();
#endif
}
extern "C" void port_par_addr(uint32_t a)
{
#if ADDR_MODE_595
    uint32_t v = (s_sr & 0xFFF00000UL) | (a & 0x000FFFFFUL);
    if (v != s_sr || s_addr == 0xFFFFFFFFUL) { s_sr = v; sr_latch(); }
    s_addr = a;
#else
    uint32_t diff = (s_addr == 0xFFFFFFFFUL) ? 0xFFFFFUL : ((a ^ s_addr) & 0xFFFFFUL);
    uint8_t i;
    for (i = 0; i < 20; i++) if (diff & (1UL << i)) digitalWrite(ADDR_PINS[i], (a >> i) & 1 ? HIGH : LOW);
    s_addr = a;
#endif
}
extern "C" void port_par_data_dir(uint8_t out)
{
    uint8_t i;
    s_dir_out = out;
    for (i = 0; i < 8; i++) pinMode(DATA_PINS[i], out ? OUTPUT : INPUT_PULLUP);
}
extern "C" void port_par_data_write(uint8_t d)
{
    uint8_t i;
    for (i = 0; i < 8; i++) digitalWrite(DATA_PINS[i], (d >> i) & 1 ? HIGH : LOW);
}
extern "C" uint8_t port_par_data_read(void)
{
    uint8_t i, d = 0;
    for (i = 0; i < 8; i++) if (digitalRead(DATA_PINS[i])) d |= (uint8_t)(1 << i);
    return d;
}
extern "C" void port_par_ce(uint8_t a)
{
#if ADDR_MODE_595
    if (PIN_CE == NOPIN) {
        if (a) s_sr &= ~(1UL << SR_CE_BIT); else s_sr |= (1UL << SR_CE_BIT);
        sr_latch();
        return;
    }
#endif
    pin_out(PIN_CE, !a);
}
extern "C" void port_par_oe(uint8_t a) { pin_out(PIN_OE, !a); }
extern "C" void port_par_we(uint8_t a) { pin_out(PIN_WE, !a); }
extern "C" void port_vpp(uint8_t on) { pin_out(PIN_VPP, on); }
extern "C" void port_vcc_hi(uint8_t on)
{
#if ADDR_MODE_595
    if (PIN_VCCHI == NOPIN) {
        if (on) s_sr |= (1UL << SR_VCCHI_BIT); else s_sr &= ~(1UL << SR_VCCHI_BIT);
        sr_latch();
        return;
    }
#endif
    pin_out(PIN_VCCHI, on);
}
#endif
