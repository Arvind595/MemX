/*
 * MemProg - port_template.c : starting point for a new microcontroller
 * (bare metal / vendor SDK: PIC, AVR without Arduino, ESP-IDF, nRF, GD32, CH32 ...)
 *
 *  1. Copy this file to port_<yourmcu>.c and fill in every TODO.
 *  2. Add mp_core.c, the drv_*.c you need, mp_*.h and your mp_build_config.h.
 *  3. In main():  port_init(); mp_init(); for (;;) mp_task();
 *  4. Run the webapp > Tools > Bus probe to check every pin before using chips.
 *
 * Rules the drivers rely on
 *  - port_host_read() must never block; return -1 when nothing is waiting.
 *  - port_delay_us()/port_delay_ns() may be longer than asked, never shorter.
 *  - Active-low signals (CE#/OE#/WE#/CS#) take a logical "active" argument.
 *  - port_par_data_dir(1) is only called after OE# is deasserted.
 *  - Keep VPP_EN low (and pulled down in hardware) from reset onwards.
 */
#include "mp_port.h"
#include "mp_protocol.h"

uint8_t     port_board_id(void)   { return MP_BOARD_CUSTOM; }
const char *port_board_name(void) { return "My board (MemProg)"; }
uint16_t    port_logic_mv(void)   { return 3300; }                 /* TODO */
uint16_t    port_caps_extra(void) { return MP_CAP_VPP | MP_CAP_VCC_HI | MP_CAP_PROBE; }

void     port_init(void)         { /* TODO clocks, host UART/USB, all pins idle */ }
void     port_idle(void)         { /* TODO CS#/CE#/OE#/WE# high, VPP off, data bus input */ }
uint32_t port_millis(void)       { return 0; /* TODO */ }
uint32_t port_micros(void)       { return 0; /* TODO */ }
void     port_delay_us(uint16_t us) { (void)us; /* TODO busy wait */ }
void     port_delay_ns(uint16_t ns) { (void)ns; /* TODO, can round up to 1 us */ }
void     port_led(uint8_t on)    { (void)on; }

int      port_host_read(void)    { return -1; /* TODO next received byte or -1 */ }
void     port_host_write(const uint8_t *b, uint16_t n) { (void)b; (void)n; /* TODO */ }
void     port_host_flush(void)   { }

#if MP_ENABLE_SPI
void     port_spi_begin(uint16_t khz) { (void)khz; }
void     port_spi_end(void)       { }
void     port_spi_cs(uint8_t a)   { (void)a; }
uint8_t  port_spi_xfer(uint8_t b) { return b; }
#endif
#if MP_ENABLE_MW
void     port_mw_begin(void)      { }
void     port_mw_end(void)        { }
void     port_mw_cs(uint8_t l)    { (void)l; }
void     port_mw_sk(uint8_t l)    { (void)l; }
void     port_mw_di(uint8_t l)    { (void)l; }
uint8_t  port_mw_do(void)         { return 1; }
#endif
#if MP_ENABLE_I2C
void     port_i2c_begin(void)     { }
void     port_i2c_end(void)       { }
void     port_i2c_sda(uint8_t l)  { (void)l; }
void     port_i2c_scl(uint8_t l)  { (void)l; }
uint8_t  port_i2c_sda_in(void)    { return 1; }
uint8_t  port_i2c_scl_in(void)    { return 1; }
#endif
#if MP_ENABLE_PAR
void     port_par_begin(void)     { }
void     port_par_end(void)       { }
void     port_par_addr(uint32_t a) { (void)a; }
void     port_par_data_dir(uint8_t out) { (void)out; }
void     port_par_data_write(uint8_t d) { (void)d; }
uint8_t  port_par_data_read(void) { return 0xFF; }
void     port_par_ce(uint8_t a)   { (void)a; }
void     port_par_oe(uint8_t a)   { (void)a; }
void     port_par_we(uint8_t a)   { (void)a; }
void     port_vpp(uint8_t on)     { (void)on; }
void     port_vcc_hi(uint8_t on)  { (void)on; }
#endif
