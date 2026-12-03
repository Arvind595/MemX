/*
 * MemProg - port_avr_uno.cpp : Arduino Uno / Nano / Pro Mini (ATmega328P, 16 MHz, 5 V)
 *
 *  Arduino pin   Signal                     Notes
 *  -----------   ------------------------   -------------------------------------------
 *  D0  / D1      USB serial                 host link (MP_SERIAL_BAUD)
 *  D2 .. D7      D0 .. D5  (data bus)       PORTD bits 2..7
 *  D8 / D9       D6 / D7   (data bus)       PORTB bits 0..1
 *  D10           74HC595 RCLK (latch)       all three 595s, pin 12
 *  D11 (MOSI)    595 SER  | SPI SI | MW DI  595 #1 pin 14
 *  D12 (MISO)    SPI SO   | MW DO
 *  D13 (SCK)     595 SRCLK| SPI SCK| MW CLK all three 595s, pin 11
 *  A0            SPI CS#  | MW CS (active high)
 *  A1            OE#
 *  A2            WE# / PGM#
 *  A3            VPP_EN  (10k pull-down on the transistor base!)
 *  A4 / A5       SDA / SCL  (4.7k pull-ups to the chip VCC)
 *
 *  74HC595 chain (QH' of #1 -> SER of #2 -> ...), /OE = GND, /SRCLR = VCC
 *    595 #1 Q0..Q7 = A0..A7
 *    595 #2 Q0..Q7 = A8..A15
 *    595 #3 Q0..Q3 = A16..A19, Q4 = CE#, Q5 = VCC_HI, Q6/Q7 spare
 *
 *  The board runs at 5 V: 3.3 V-only chips (W25Qxx, SST39VF ...) need a level
 *  shifter (e.g. 74LVC245 / TXS0108) - the webapp warns about this.
 */
#include <Arduino.h>
#include <SPI.h>
#include "mp_port.h"
#include "mp_protocol.h"

#ifndef MP_SERIAL_BAUD
#define MP_SERIAL_BAUD 1000000UL
#endif
#ifndef MP_SKETCH_NAME
#define MP_SKETCH_NAME "MemProg"
#endif

/* PORTC bits */
#define PC_CS   0
#define PC_OE   1
#define PC_WE   2
#define PC_VPP  3
#define PC_SDA  4
#define PC_SCL  5
/* PORTB bits */
#define PB_RCLK 2
#define PB_MOSI 3
#define PB_MISO 4
#define PB_SCK  5

#define SR_CE_BIT     20
#define SR_VCCHI_BIT  21

#if MP_ENABLE_PAR
static uint32_t sr_shadow = (1UL << SR_CE_BIT);   /* CE# high, address 0 */
#endif

/* ---- identity ----------------------------------------------------------- */
extern "C" uint8_t port_board_id(void) { return MP_BOARD_UNO_595; }
extern "C" const char *port_board_name(void) { return "Arduino Uno/Nano (" MP_SKETCH_NAME ")"; }
extern "C" uint16_t port_logic_mv(void) { return 5000; }
extern "C" uint16_t port_caps_extra(void)
{
#if MP_ENABLE_PAR
    return MP_CAP_VPP | MP_CAP_VCC_HI | MP_CAP_PROBE;
#else
    return 0;
#endif
}

/* ---- low level helpers -------------------------------------------------- */
static inline uint8_t spi_byte(uint8_t b)
{
    SPDR = b;
    while (!(SPSR & _BV(SPIF))) { }
    return SPDR;
}

#if MP_ENABLE_SPI || MP_ENABLE_PAR
static void spi_hw_on(uint16_t khz)
{
    /* master, mode 0, MSB first; pick the fastest clock <= khz */
    uint8_t spr = 0, x2 = 1;              /* fosc/2 = 8 MHz */
    if (khz < 8000) { spr = 0; x2 = 0; }  /* /4  = 4 MHz   */
    if (khz < 4000) { spr = 1; x2 = 1; }  /* /8  = 2 MHz   */
    if (khz < 2000) { spr = 1; x2 = 0; }  /* /16 = 1 MHz   */
    if (khz < 1000) { spr = 2; x2 = 1; }  /* /32 = 500 kHz */
    if (khz < 500)  { spr = 2; x2 = 0; }  /* /64 = 250 kHz */
    if (khz < 250)  { spr = 3; x2 = 0; }  /* /128          */
    DDRB |= _BV(PB_RCLK) | _BV(PB_MOSI) | _BV(PB_SCK);   /* SS as output keeps master mode */
    DDRB &= (uint8_t)~_BV(PB_MISO);
    SPCR = _BV(SPE) | _BV(MSTR) | spr;
    SPSR = x2 ? _BV(SPI2X) : 0;
}
#endif

static void spi_hw_off(void) { SPCR = 0; }

#if MP_ENABLE_PAR
static void sr_latch(void)
{
    uint8_t keep = SPCR, keep2 = SPSR;
    if (!(SPCR & _BV(SPE)) || (SPCR & 3) || !(SPSR & _BV(SPI2X))) spi_hw_on(8000);
    spi_byte((uint8_t)(sr_shadow >> 16));
    spi_byte((uint8_t)(sr_shadow >> 8));
    spi_byte((uint8_t)sr_shadow);
    PORTB |= _BV(PB_RCLK);
    PORTB &= (uint8_t)~_BV(PB_RCLK);
    if (!(keep & _BV(SPE))) spi_hw_off(); else { SPCR = keep; SPSR = keep2; }
}
#endif

/* ---- system ------------------------------------------------------------- */
extern "C" void port_init(void)
{
    /* control lines to their idle level first */
    PORTC |= _BV(PC_CS) | _BV(PC_OE) | _BV(PC_WE);
    PORTC &= (uint8_t)~_BV(PC_VPP);
    DDRC  |= _BV(PC_CS) | _BV(PC_OE) | _BV(PC_WE) | _BV(PC_VPP);
    DDRC  &= (uint8_t)~(_BV(PC_SDA) | _BV(PC_SCL));
    PORTC |= _BV(PC_SDA) | _BV(PC_SCL);                 /* weak pull-ups */
    /* data bus: inputs with pull-ups */
    DDRD &= 0x03; PORTD |= 0xFC;
    DDRB &= (uint8_t)~0x03; PORTB |= 0x03;
    /* SS (D10) must be an output for SPI master mode */
    PORTB &= (uint8_t)~_BV(PB_RCLK);
    DDRB |= _BV(PB_RCLK) | _BV(PB_MOSI) | _BV(PB_SCK);
#if MP_ENABLE_PAR
    sr_shadow = (1UL << SR_CE_BIT);
    sr_latch();                                          /* clear random 595 power-up state */
#endif
    Serial.begin(MP_SERIAL_BAUD);
}

extern "C" void port_idle(void)
{
    spi_hw_off();
    PORTC |= _BV(PC_CS) | _BV(PC_OE) | _BV(PC_WE);
    PORTC &= (uint8_t)~_BV(PC_VPP);
    DDRC  &= (uint8_t)~(_BV(PC_SDA) | _BV(PC_SCL));
    PORTC |= _BV(PC_SDA) | _BV(PC_SCL);
    DDRD &= 0x03; PORTD |= 0xFC;
    DDRB &= (uint8_t)~0x03; PORTB |= 0x03;
#if MP_ENABLE_PAR
    sr_shadow = (1UL << SR_CE_BIT);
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
extern "C" void port_delay_ns(uint16_t ns)
{
    uint16_t n = (uint16_t)((ns + 249) / 250);           /* ~6 cycles = 375 ns per loop */
    while (n--) __asm__ __volatile__("nop\n\tnop\n\t");
}
extern "C" void port_led(uint8_t on) { (void)on; }      /* D13 is SCK: no free LED pin */

/* ---- host link ---------------------------------------------------------- */
extern "C" int port_host_read(void) { return Serial.read(); }
extern "C" void port_host_write(const uint8_t *buf, uint16_t n) { Serial.write(buf, n); }
extern "C" void port_host_flush(void) { }

/* ---- SPI ---------------------------------------------------------------- */
#if MP_ENABLE_SPI
static uint16_t s_spi_khz = 4000;
extern "C" void port_spi_begin(uint16_t khz)
{
    s_spi_khz = khz;
    PORTC |= _BV(PC_CS);
    spi_hw_on(khz);
}
extern "C" void port_spi_end(void) { PORTC |= _BV(PC_CS); spi_hw_off(); }
extern "C" void port_spi_cs(uint8_t active)
{
    if (active) { if (!(SPCR & _BV(SPE))) spi_hw_on(s_spi_khz); PORTC &= (uint8_t)~_BV(PC_CS); }
    else PORTC |= _BV(PC_CS);
}
extern "C" uint8_t port_spi_xfer(uint8_t b) { return spi_byte(b); }
#endif

/* ---- Microwire ---------------------------------------------------------- */
#if MP_ENABLE_MW
extern "C" void port_mw_begin(void)
{
    spi_hw_off();
    PORTC &= (uint8_t)~_BV(PC_CS);                       /* CS is active HIGH */
    PORTB &= (uint8_t)~(_BV(PB_SCK) | _BV(PB_MOSI));
    DDRB  |= _BV(PB_SCK) | _BV(PB_MOSI);
    DDRB  &= (uint8_t)~_BV(PB_MISO);
    PORTB |= _BV(PB_MISO);                               /* pull-up on DO */
}
extern "C" void port_mw_end(void) { PORTC &= (uint8_t)~_BV(PC_CS); PORTB &= (uint8_t)~_BV(PB_MISO); }
extern "C" void port_mw_cs(uint8_t l) { if (l) PORTC |= _BV(PC_CS); else PORTC &= (uint8_t)~_BV(PC_CS); }
extern "C" void port_mw_sk(uint8_t l) { if (l) PORTB |= _BV(PB_SCK); else PORTB &= (uint8_t)~_BV(PB_SCK); }
extern "C" void port_mw_di(uint8_t l) { if (l) PORTB |= _BV(PB_MOSI); else PORTB &= (uint8_t)~_BV(PB_MOSI); }
extern "C" uint8_t port_mw_do(void) { return (PINB & _BV(PB_MISO)) ? 1 : 0; }
#endif

/* ---- I2C (open drain emulation) ---------------------------------------- */
#if MP_ENABLE_I2C
extern "C" void port_i2c_begin(void)
{
    DDRC  &= (uint8_t)~(_BV(PC_SDA) | _BV(PC_SCL));
    PORTC |= _BV(PC_SDA) | _BV(PC_SCL);
}
extern "C" void port_i2c_end(void) { port_i2c_begin(); }
extern "C" void port_i2c_sda(uint8_t l)
{
    if (l) { DDRC &= (uint8_t)~_BV(PC_SDA); PORTC |= _BV(PC_SDA); }
    else   { PORTC &= (uint8_t)~_BV(PC_SDA); DDRC |= _BV(PC_SDA); }
}
extern "C" void port_i2c_scl(uint8_t l)
{
    if (l) { DDRC &= (uint8_t)~_BV(PC_SCL); PORTC |= _BV(PC_SCL); }
    else   { PORTC &= (uint8_t)~_BV(PC_SCL); DDRC |= _BV(PC_SCL); }
}
extern "C" uint8_t port_i2c_sda_in(void) { return (PINC & _BV(PC_SDA)) ? 1 : 0; }
extern "C" uint8_t port_i2c_scl_in(void) { return (PINC & _BV(PC_SCL)) ? 1 : 0; }
#endif

/* ---- parallel ----------------------------------------------------------- */
#if MP_ENABLE_PAR
extern "C" void port_par_begin(void)
{
    spi_hw_on(8000);
    PORTC |= _BV(PC_OE) | _BV(PC_WE);
    PORTC &= (uint8_t)~_BV(PC_VPP);
    DDRD &= 0x03; PORTD |= 0xFC;
    DDRB &= (uint8_t)~0x03; PORTB |= 0x03;
    sr_shadow = (1UL << SR_CE_BIT);
    sr_latch();
}
extern "C" void port_par_end(void)
{
    PORTC |= _BV(PC_OE) | _BV(PC_WE);
    PORTC &= (uint8_t)~_BV(PC_VPP);
    DDRD &= 0x03; PORTD |= 0xFC;
    DDRB &= (uint8_t)~0x03; PORTB |= 0x03;
    sr_shadow = (1UL << SR_CE_BIT);
    sr_latch();
    spi_hw_off();
}
extern "C" void port_par_addr(uint32_t a)
{
    sr_shadow = (sr_shadow & 0xFFF00000UL) | (a & 0x000FFFFFUL);
    sr_latch();
}
extern "C" void port_par_data_dir(uint8_t out)
{
    if (out) { DDRD |= 0xFC; DDRB |= 0x03; }
    else     { DDRD &= 0x03; DDRB &= (uint8_t)~0x03; PORTD |= 0xFC; PORTB |= 0x03; }
}
extern "C" void port_par_data_write(uint8_t d)
{
    PORTD = (uint8_t)((PORTD & 0x03) | (uint8_t)(d << 2));
    PORTB = (uint8_t)((PORTB & 0xFC) | (uint8_t)(d >> 6));
}
extern "C" uint8_t port_par_data_read(void)
{
    return (uint8_t)((PIND >> 2) | (uint8_t)((PINB & 0x03) << 6));
}
extern "C" void port_par_ce(uint8_t active)
{
    if (active) sr_shadow &= ~(1UL << SR_CE_BIT); else sr_shadow |= (1UL << SR_CE_BIT);
    sr_latch();
}
extern "C" void port_par_oe(uint8_t active) { if (active) PORTC &= (uint8_t)~_BV(PC_OE); else PORTC |= _BV(PC_OE); }
extern "C" void port_par_we(uint8_t active) { if (active) PORTC &= (uint8_t)~_BV(PC_WE); else PORTC |= _BV(PC_WE); }
extern "C" void port_vpp(uint8_t on) { if (on) PORTC |= _BV(PC_VPP); else PORTC &= (uint8_t)~_BV(PC_VPP); }
extern "C" void port_vcc_hi(uint8_t on)
{
    if (on) sr_shadow |= (1UL << SR_VCCHI_BIT); else sr_shadow &= ~(1UL << SR_VCCHI_BIT);
    sr_latch();
}
#else
/* stubs so a SPI/I2C-only sketch still links if someone calls them */
#endif
