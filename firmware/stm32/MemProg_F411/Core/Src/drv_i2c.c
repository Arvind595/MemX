/*
 * MemProg - drv_i2c.c : I2C EEPROM / FRAM driver (24Cxx, 24LCxxx, AT24, M24, FM24, MB85RC)
 * Bit-banged so page sizes above 32 bytes work on every MCU (no Wire buffer limit).
 *
 * Addressing:
 *   word address = mp_cfg.addrb bytes (1 or 2)
 *   high address bits above the word address go into the device address:
 *     dev7 = i2c_addr | (addr >> (8*addrb)) << i2c_shift
 *   (24C04/08/16: shift 0, AT24C1024/M24M02: shift 0, 24LC1025: shift 2)
 */
#include "mp_core.h"
#include "mp_port.h"

#if MP_ENABLE_I2C

static uint8_t s_half_us = 5;

static void dly(void) { port_delay_us(s_half_us); }

static void scl_high(void)
{
    uint16_t t = 2000;                      /* allow clock stretching ~2 ms */
    port_i2c_scl(1);
    while (!port_i2c_scl_in() && --t) port_delay_us(1);
}

static void i2c_start(void)
{
    port_i2c_sda(1);
    scl_high(); dly();
    port_i2c_sda(0); dly();
    port_i2c_scl(0); dly();
}

static void i2c_stop(void)
{
    port_i2c_sda(0); dly();
    scl_high(); dly();
    port_i2c_sda(1); dly();
}

/* returns 1 when the slave ACKed */
static uint8_t i2c_wr(uint8_t b)
{
    uint8_t i, ack;
    for (i = 0; i < 8; i++) {
        port_i2c_sda((uint8_t)((b & 0x80) ? 1 : 0));
        b <<= 1;
        dly();
        scl_high(); dly();
        port_i2c_scl(0);
    }
    port_i2c_sda(1);                        /* release for ACK */
    dly();
    scl_high(); dly();
    ack = (uint8_t)!port_i2c_sda_in();
    port_i2c_scl(0); dly();
    return ack;
}

static uint8_t i2c_rd(uint8_t ack)
{
    uint8_t i, b = 0;
    port_i2c_sda(1);
    for (i = 0; i < 8; i++) {
        dly();
        scl_high(); dly();
        b = (uint8_t)((b << 1) | (port_i2c_sda_in() ? 1 : 0));
        port_i2c_scl(0);
    }
    port_i2c_sda((uint8_t)(ack ? 0 : 1));
    dly();
    scl_high(); dly();
    port_i2c_scl(0);
    port_i2c_sda(1);
    dly();
    return b;
}

static void bus_recover(void)
{
    uint8_t i;
    port_i2c_sda(1);
    for (i = 0; i < 9; i++) { port_i2c_scl(0); dly(); scl_high(); dly(); }
    i2c_stop();
}

static uint8_t dev7(uint32_t addr)
{
    uint8_t ab = mp_cfg.addrb ? mp_cfg.addrb : 1;
    uint32_t blk = addr >> (8 * ab);
    return (uint8_t)(mp_cfg.i2c_addr | (uint8_t)(blk << mp_cfg.i2c_shift));
}

static uint32_t block_size(void)
{
    return (mp_cfg.addrb >= 2) ? 0x10000UL : 0x100UL;
}

/* START + device(write) + word address; returns 1 on ACK */
static uint8_t addr_phase(uint32_t addr)
{
    uint8_t d = dev7(addr);
    i2c_start();
    if (!i2c_wr((uint8_t)(d << 1))) return 0;
    if (mp_cfg.addrb >= 2) { if (!i2c_wr((uint8_t)(addr >> 8))) return 0; }
    return i2c_wr((uint8_t)addr);
}

static uint8_t i2c_begin(void)
{
    uint16_t khz = mp_cfg.khz ? mp_cfg.khz : 100;
    if (khz > 400) khz = 400;
    s_half_us = (uint8_t)(500 / khz);
    if (!s_half_us) s_half_us = 1;
    port_i2c_begin();
    bus_recover();
    return MP_OK;
}

static void i2c_end(void) { port_i2c_end(); }

static uint8_t i2c_read(uint32_t addr, uint8_t *buf, uint16_t n)
{
    while (n) {
        uint32_t room = block_size() - (addr % block_size());
        uint16_t chunk = (room < n) ? (uint16_t)room : n;
        uint16_t i;
        if (!addr_phase(addr)) { i2c_stop(); mp_err_addr = addr; return MP_ERR_NACK; }
        i2c_start();                                    /* repeated start */
        if (!i2c_wr((uint8_t)((dev7(addr) << 1) | 1))) { i2c_stop(); mp_err_addr = addr; return MP_ERR_NACK; }
        for (i = 0; i < chunk; i++) buf[i] = i2c_rd((uint8_t)(i + 1 < chunk));
        i2c_stop();
        addr += chunk; buf += chunk; n -= chunk;
    }
    return MP_OK;
}

/* ACK polling: the device NACKs its address while the write cycle runs */
static uint8_t ack_poll(uint32_t addr)
{
    uint32_t t0 = port_millis(), u0 = port_micros();
    uint32_t tmo = mp_cfg.t_write_us / 1000 + 2;
    uint8_t st = MP_OK;
    for (;;) {
        uint8_t ack;
        i2c_start();
        ack = i2c_wr((uint8_t)(dev7(addr) << 1));
        i2c_stop();
        if (ack) break;
        if (mp_elapsed_ms(t0, tmo)) { mp_err_addr = addr; st = MP_ERR_TIMEOUT; break; }
    }
    mp_wait_us += port_micros() - u0;
    return st;
}

static uint8_t i2c_write(uint32_t addr, const uint8_t *buf, uint16_t n)
{
    uint16_t page = mp_cfg.page ? mp_cfg.page : 1;
    while (n) {
        uint16_t chunk = (uint16_t)(page - (addr % page));
        uint16_t i;
        uint8_t st;
        if (chunk > n) chunk = n;
        if (!addr_phase(addr)) { i2c_stop(); mp_err_addr = addr; return MP_ERR_NACK; }
        for (i = 0; i < chunk; i++) {
            if (!i2c_wr(buf[i])) { i2c_stop(); mp_err_addr = addr + i; return MP_ERR_NACK; }
        }
        i2c_stop();
        if (!(mp_cfg.flags & MP_F_NO_POLL)) {
            st = ack_poll(addr);
            if (st != MP_OK) return st;
        }
        addr += chunk; buf += chunk; n -= chunk;
        mp_keepalive();
    }
    return MP_OK;
}

/* Scan 0x08..0x77; used before a chip is chosen */
uint8_t drv_i2c_scan(uint8_t *out, uint8_t max)
{
    uint8_t a, n = 0;
    s_half_us = 5;
    port_i2c_begin();
    bus_recover();
    for (a = 0x08; a <= 0x77 && n < max; a++) {
        uint8_t ack;
        i2c_start();
        ack = i2c_wr((uint8_t)(a << 1));
        i2c_stop();
        if (ack) out[n++] = a;
    }
    port_i2c_end();
    return n;
}

const mp_driver_t mp_drv_i2c = {
    i2c_begin, i2c_end, i2c_read, i2c_write, 0 /* fill */, 0 /* fill */, 0
};

#endif /* MP_ENABLE_I2C */
