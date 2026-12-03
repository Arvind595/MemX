/*
 * MemProg - mp_port.h
 *
 * The ONLY layer that knows about a particular MCU / board.
 * To move MemProg to another microcontroller, copy ports/port_template.c,
 * implement these functions for your pins, and keep every other file as is.
 *
 * Conventions
 *   - "active"/"asserted" arguments are logical: 1 = signal asserted.
 *     The port converts to pin levels (CE#/OE#/WE#/CS# are active LOW,
 *     Microwire CS is active HIGH, VPP_EN / VCC_HI are active HIGH).
 *   - Only the functions of the interfaces enabled in mp_build_config.h
 *     have to exist.
 */
#ifndef MP_PORT_H
#define MP_PORT_H

#include <stdint.h>
#include "mp_build_config.h"

#ifdef __cplusplus
extern "C" {
#endif

/* ---- board identity ----------------------------------------------------- */
uint8_t     port_board_id(void);       /* MP_BOARD_xxx                           */
const char *port_board_name(void);     /* shown in the webapp                    */
uint16_t    port_logic_mv(void);       /* 5000 or 3300 : I/O level of the board  */
uint16_t    port_caps_extra(void);     /* MP_CAP_VPP / VCC_HI / PROBE if wired  */

/* ---- system --------------------------------------------------------------*/
void     port_init(void);              /* clocks/pins/host link, safe idle state */
void     port_idle(void);              /* every bus released, VPP off, LEDs off  */
uint32_t port_millis(void);
uint32_t port_micros(void);            /* free running, used for health timing  */
void     port_delay_us(uint16_t us);
void     port_delay_ns(uint16_t ns);   /* >= ns, coarse is fine                  */
void     port_led(uint8_t on);

/* ---- host link (USB CDC / UART) ---------------------------------------- */
int      port_host_read(void);         /* next byte or -1                        */
void     port_host_write(const uint8_t *buf, uint16_t n);  /* may buffer        */
void     port_host_flush(void);        /* push buffered bytes out               */

#if MP_ENABLE_SPI
/* ---- SPI (mode 0, MSB first) -------------------------------------------- */
void     port_spi_begin(uint16_t khz);
void     port_spi_end(void);
void     port_spi_cs(uint8_t active);
uint8_t  port_spi_xfer(uint8_t b);
#endif

#if MP_ENABLE_MW
/* ---- Microwire (bit-banged; usually on the SPI pins) -------------------- */
void     port_mw_begin(void);
void     port_mw_end(void);
void     port_mw_cs(uint8_t level);    /* 1 = selected (pin HIGH)                */
void     port_mw_sk(uint8_t level);
void     port_mw_di(uint8_t level);    /* MCU -> chip DI                         */
uint8_t  port_mw_do(void);             /* chip DO -> MCU                         */
#endif

#if MP_ENABLE_I2C
/* ---- I2C (bit-banged open drain, external pull-ups) -------------------- */
void     port_i2c_begin(void);
void     port_i2c_end(void);
void     port_i2c_sda(uint8_t level);  /* 0 = pull low, 1 = release              */
void     port_i2c_scl(uint8_t level);
uint8_t  port_i2c_sda_in(void);
uint8_t  port_i2c_scl_in(void);
#endif

#if MP_ENABLE_PAR
/* ---- parallel bus ------------------------------------------------------- */
void     port_par_begin(void);
void     port_par_end(void);
void     port_par_addr(uint32_t a);    /* A0..A19                                */
void     port_par_data_dir(uint8_t out);  /* 1 = MCU drives D0..D7               */
void     port_par_data_write(uint8_t d);
uint8_t  port_par_data_read(void);
void     port_par_ce(uint8_t active);
void     port_par_oe(uint8_t active);
void     port_par_we(uint8_t active);  /* also PGM# on 27C64/128/010/020         */
void     port_vpp(uint8_t on);         /* external VPP switch                    */
void     port_vcc_hi(uint8_t on);      /* external 5 V -> 6.25 V socket switch   */
#endif

#ifdef __cplusplus
}
#endif
#endif /* MP_PORT_H */
