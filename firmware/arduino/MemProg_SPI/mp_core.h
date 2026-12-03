/*
 * MemProg - mp_core.h : protocol engine + driver interface.
 */
#ifndef MP_CORE_H
#define MP_CORE_H

#include <stdint.h>
#include "mp_build_config.h"
#include "mp_protocol.h"

#ifndef MP_ENABLE_SPI
#define MP_ENABLE_SPI 0
#endif
#ifndef MP_ENABLE_I2C
#define MP_ENABLE_I2C 0
#endif
#ifndef MP_ENABLE_MW
#define MP_ENABLE_MW 0
#endif
#ifndef MP_ENABLE_PAR
#define MP_ENABLE_PAR 0
#endif
#ifndef MP_MAX_DATA
#define MP_MAX_DATA 256
#endif

#ifdef __cplusplus
extern "C" {
#endif

/* Decoded CONFIG descriptor */
typedef struct {
    uint8_t  bus;
    uint16_t flags;
    uint32_t size;
    uint16_t page;
    uint32_t sector;
    uint8_t  addrb;      /* address bytes (SPI/I2C) or address bits (Microwire) */
    uint8_t  i2c_addr;
    uint8_t  i2c_shift;
    uint8_t  org;
    uint32_t cmd1, cmd2;
    uint32_t t_write_us;
    uint32_t t_sect_ms;
    uint32_t t_chip_ms;
    uint16_t khz;
    uint16_t pulse_us;
    uint8_t  max_pulses;
    uint16_t access_ns;
} mp_cfg_t;

/* Every interface driver fills one of these (see drv_*.c).
 * Functions return MP_OK or an MP_ERR_xxx code.
 * Returning MP_ERR_UNSUP from erase_* makes the core fall back to
 * writing 0xFF over the area (EEPROM / SRAM style "erase"). */
typedef struct {
    uint8_t (*begin)(void);
    void    (*end)(void);
    uint8_t (*read)(uint32_t addr, uint8_t *buf, uint16_t n);
    uint8_t (*write)(uint32_t addr, const uint8_t *buf, uint16_t n);
    uint8_t (*erase_chip)(void);
    uint8_t (*erase_sector)(uint32_t addr, uint32_t size);
    uint8_t (*read_id)(uint8_t *out, uint8_t *n);
} mp_driver_t;

extern mp_cfg_t mp_cfg;
extern uint32_t mp_err_addr;      /* set by drivers on VERIFY/TIMEOUT errors */
extern uint32_t mp_wait_us;       /* time drivers spent waiting for the chip (busy polling) */
extern uint8_t  mp_err_expect, mp_err_got;

void    mp_init(void);            /* call once after port_init()           */
void    mp_task(void);            /* call as often as possible from loop() */
void    mp_keepalive(void);       /* drivers call this while waiting       */
uint8_t mp_elapsed_ms(uint32_t t0, uint32_t ms); /* 1 when ms have passed  */

/* driver tables (defined in drv_*.c when enabled) */
#if MP_ENABLE_SPI
extern const mp_driver_t mp_drv_spi;
uint8_t drv_spi_raw(const uint8_t *tx, uint16_t txn, uint8_t *rx, uint16_t rxn);
#endif
#if MP_ENABLE_I2C
extern const mp_driver_t mp_drv_i2c;
uint8_t drv_i2c_scan(uint8_t *out, uint8_t max);
#endif
#if MP_ENABLE_MW
extern const mp_driver_t mp_drv_mw;
#endif
#if MP_ENABLE_PAR
extern const mp_driver_t mp_drv_par;
uint8_t drv_par_sdp(uint8_t enable);
uint8_t drv_par_probe(uint32_t addr, uint8_t data, uint8_t ctl);
uint8_t drv_par_vpp_test(uint8_t vpp, uint8_t vcchi, uint16_t ms);
#endif

#ifdef __cplusplus
}
#endif
#endif /* MP_CORE_H */
