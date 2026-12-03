/*
 * MemProg - drv_par.c : parallel memory driver
 *   MP_BUS_PAR_SRAM   : 6116, 6264, 62256, 628128, AS6C4008, parallel FRAM, NVSRAM
 *   MP_BUS_PAR_EEPROM : 28C16/64/256/010, AT29C (page write, optional SDP)
 *   MP_BUS_PAR_FLASH  : JEDEC flash 29F010/040, SST39SF010/020/040 (byte program,
 *                       sector/chip erase, software ID)
 *   MP_BUS_PAR_EPROM  : 27C64..27C801 read + Intel quick-pulse programming (VPP)
 * Uses only port_par_*(), port_vpp(), port_vcc_hi() from mp_port.h.
 */
#include "mp_core.h"
#include "mp_port.h"

#if MP_ENABLE_PAR

static uint8_t s_on;      /* port_par_begin() done   */
static uint8_t s_dir;     /* 1 = MCU drives data bus */

/* switch data direction without ever fighting the chip's outputs */
static void dir(uint8_t out)
{
    if (s_dir == out) return;
    if (out) port_par_oe(0);
    port_par_data_dir(out);
    s_dir = out;
}

static uint8_t rd(uint32_t a)
{
    uint8_t d;
    dir(0);
    port_par_addr(a);
    port_par_oe(1);
    port_delay_ns(mp_cfg.access_ns);
    d = port_par_data_read();
    port_par_oe(0);
    return d;
}

/* WE#-controlled write cycle (CE# must already be asserted) */
static void wr(uint32_t a, uint8_t d)
{
    port_par_oe(0);
    dir(1);
    port_par_addr(a);
    port_par_data_write(d);
    port_par_we(1);
    port_delay_ns(150);
    port_par_we(0);
}

static void op_end(void)
{
    port_par_we(0);
    port_par_oe(0);
    port_par_ce(0);
    dir(0);
}

static uint8_t par_begin(void)
{
    port_par_begin();
    s_on = 1;
    s_dir = 1;            /* force the first dir(0) to really switch */
    dir(0);
    port_par_we(0);
    port_par_oe(0);
    port_par_ce(0);
    port_vpp(0);
    port_vcc_hi(0);
    return MP_OK;
}

static void par_end(void)
{
    if (!s_on) return;
    port_vpp(0);
    port_vcc_hi(0);
    op_end();
    port_par_end();
    s_on = 0;
}

static uint8_t par_read(uint32_t addr, uint8_t *buf, uint16_t n)
{
    uint16_t i;
    dir(0);
    port_par_we(0);
    port_par_ce(1);
    port_par_oe(1);
    for (i = 0; i < n; i++) {
        port_par_addr(addr + i);
        port_delay_ns(mp_cfg.access_ns);
        buf[i] = port_par_data_read();
    }
    port_par_oe(0);
    port_par_ce(0);
    return MP_OK;
}

/* DQ7 data polling (or DQ6 toggle) until the location reads back d */
static uint8_t poll_inner(uint32_t a, uint8_t d, uint32_t tmo_us);
static uint8_t poll(uint32_t a, uint8_t d, uint32_t tmo_us)
{
    uint32_t u0 = port_micros();
    uint8_t st = poll_inner(a, d, tmo_us);
    mp_wait_us += port_micros() - u0;
    return st;
}
static uint8_t poll_inner(uint32_t a, uint8_t d, uint32_t tmo_us)
{
    uint32_t t0 = port_millis();
    uint32_t tmo = tmo_us / 1000 + 2;
    uint8_t r = 0, prev = rd(a);
    for (;;) {
        r = rd(a);
        if (mp_cfg.flags & MP_F_TOGGLE_POLL) {
            if (!((r ^ prev) & 0x40)) {          /* DQ6 stopped toggling */
                r = rd(a);
                if (r == d) return MP_OK;
            }
            prev = r;
        } else if (r == d) {
            return MP_OK;
        }
        if (mp_elapsed_ms(t0, tmo)) break;
        mp_keepalive();
    }
    mp_err_addr = a; mp_err_expect = d; mp_err_got = r;
    return ((r ^ d) & 0x80) ? MP_ERR_TIMEOUT : MP_ERR_VERIFY;
}

static uint8_t poll_erased(uint32_t a, uint32_t tmo_ms)
{
    uint32_t t0 = port_millis();
    uint8_t r;
    for (;;) {
        r = rd(a);
        if (r == 0xFF) return MP_OK;
        if (mp_elapsed_ms(t0, tmo_ms)) break;
        mp_keepalive();
    }
    mp_err_addr = a; mp_err_expect = 0xFF; mp_err_got = r;
    return MP_ERR_TIMEOUT;
}

static void unlock(void)
{
    wr(mp_cfg.cmd1, 0xAA);
    wr(mp_cfg.cmd2, 0x55);
}

/* ---- 28Cxx / AT29C page write ------------------------------------------ */
static uint8_t eeprom_write(uint32_t addr, const uint8_t *buf, uint16_t n)
{
    uint16_t page = mp_cfg.page ? mp_cfg.page : 1;
    uint8_t st;
    port_par_ce(1);
    while (n) {
        uint16_t chunk = (uint16_t)(page - (addr % page));
        uint16_t i;
        if (chunk > n) chunk = n;
        if (mp_cfg.flags & MP_F_SDP_WRITE) { unlock(); wr(mp_cfg.cmd1, 0xA0); }
        for (i = 0; i < chunk; i++) wr(addr + i, buf[i]);   /* within tBLC (150 us) */
        st = poll(addr + chunk - 1, buf[chunk - 1], mp_cfg.t_write_us);
        if (st != MP_OK) { op_end(); return st; }
        addr += chunk; buf += chunk; n -= chunk;
        mp_keepalive();
    }
    op_end();
    return MP_OK;
}

/* ---- JEDEC flash byte program ------------------------------------------ */
static uint8_t flash_write(uint32_t addr, const uint8_t *buf, uint16_t n)
{
    uint16_t i;
    uint8_t st;
    port_par_ce(1);
    for (i = 0; i < n; i++) {
        uint8_t d = buf[i];
        if (d == 0xFF) continue;              /* erased state: nothing to do */
        unlock();
        wr(mp_cfg.cmd1, 0xA0);
        wr(addr + i, d);
        st = poll(addr + i, d, mp_cfg.t_write_us);
        if (st != MP_OK) { op_end(); return st; }
        if ((i & 63) == 0) mp_keepalive();
    }
    op_end();
    return MP_OK;
}

/* ---- EPROM Intel quick-pulse programming -------------------------------- */
static uint8_t eprom_write(uint32_t addr, const uint8_t *buf, uint16_t n)
{
    uint8_t pgm_we = (mp_cfg.flags & MP_F_PGM_ON_WE) ? 1 : 0;
    uint8_t oevpp  = (mp_cfg.flags & MP_F_OE_VPP) ? 1 : 0;
    uint8_t st = MP_OK, r = 0;
    uint16_t i;

    if (mp_cfg.flags & MP_F_VCC_HI) port_vcc_hi(1);
    if (!oevpp) port_vpp(1);
    port_delay_us(5000);                      /* let the VPP / VCC rails settle */
    if (pgm_we) port_par_ce(1);

    for (i = 0; i < n && st == MP_OK; i++) {
        uint8_t d = buf[i], pulses = 0;
        uint32_t a = addr + i;
        if (d == 0xFF) continue;
        for (;;) {
            port_par_oe(0);
            dir(1);
            port_par_addr(a);
            port_par_data_write(d);
            if (oevpp) { port_vpp(1); port_delay_us(50); } else port_delay_us(2);
            if (pgm_we) { port_par_we(1); port_delay_us(mp_cfg.pulse_us); port_par_we(0); }
            else        { port_par_ce(1); port_delay_us(mp_cfg.pulse_us); port_par_ce(0); }
            pulses++;
            mp_wait_us += mp_cfg.pulse_us;
            if (oevpp) { port_vpp(0); port_delay_us(50); }
            /* program verify */
            dir(0);
            if (!pgm_we) port_par_ce(1);
            port_par_oe(1);
            port_delay_us(1);
            r = port_par_data_read();
            port_par_oe(0);
            if (!pgm_we) port_par_ce(0);
            if (r == d) break;
            if (pulses >= mp_cfg.max_pulses) {
                mp_err_addr = a; mp_err_expect = d; mp_err_got = r;
                st = MP_ERR_VERIFY;
                break;
            }
        }
        if ((i & 15) == 0) mp_keepalive();
    }
    port_vpp(0);
    port_vcc_hi(0);
    op_end();
    port_delay_us(2000);
    return st;
}

static uint8_t par_write(uint32_t addr, const uint8_t *buf, uint16_t n)
{
    uint16_t i;
    switch (mp_cfg.bus) {
    case MP_BUS_PAR_SRAM:
        port_par_ce(1);
        for (i = 0; i < n; i++) wr(addr + i, buf[i]);
        op_end();
        return MP_OK;
    case MP_BUS_PAR_EEPROM: return eeprom_write(addr, buf, n);
    case MP_BUS_PAR_FLASH:  return flash_write(addr, buf, n);
    case MP_BUS_PAR_EPROM:  return eprom_write(addr, buf, n);
    default:                return MP_ERR_UNSUP;
    }
}

static uint8_t par_erase_chip(void)
{
    uint8_t st;
    if (mp_cfg.bus != MP_BUS_PAR_FLASH) return MP_ERR_UNSUP;
    port_par_ce(1);
    unlock(); wr(mp_cfg.cmd1, 0x80);
    unlock(); wr(mp_cfg.cmd1, 0x10);
    st = poll_erased(0, mp_cfg.t_chip_ms);
    op_end();
    return st;
}

static uint8_t par_erase_sector(uint32_t addr, uint32_t size)
{
    uint8_t st;
    uint32_t sec = mp_cfg.sector ? mp_cfg.sector : 4096;
    (void)size;
    if (mp_cfg.bus != MP_BUS_PAR_FLASH) return MP_ERR_UNSUP;
    addr -= addr % sec;
    port_par_ce(1);
    unlock(); wr(mp_cfg.cmd1, 0x80);
    unlock(); wr(addr, 0x30);
    st = poll_erased(addr, mp_cfg.t_sect_ms);
    op_end();
    return st;
}

static uint8_t par_read_id(uint8_t *out, uint8_t *n)
{
    if (mp_cfg.bus != MP_BUS_PAR_FLASH) return MP_ERR_UNSUP;
    port_par_ce(1);
    unlock(); wr(mp_cfg.cmd1, 0x90);          /* software ID entry */
    port_delay_us(10);
    out[0] = rd(0);
    out[1] = rd(1);
    unlock(); wr(mp_cfg.cmd1, 0xF0);          /* exit (3-cycle) */
    wr(0, 0xF0);                              /* reset (1-cycle, AMD) */
    port_delay_us(10);
    op_end();
    *n = 2;
    return MP_OK;
}

/* 28Cxx software data protection: enable = AA/55/A0, disable = AA/55/80/AA/55/20 */
uint8_t drv_par_sdp(uint8_t enable)
{
    port_par_ce(1);
    unlock();
    if (enable) {
        wr(mp_cfg.cmd1, 0xA0);
    } else {
        wr(mp_cfg.cmd1, 0x80);
        unlock();
        wr(mp_cfg.cmd1, 0x20);
    }
    op_end();
    port_delay_us(10000);                     /* tWC */
    return MP_OK;
}

/* Static bus state for wiring checks; pins stay as set until the next command */
uint8_t drv_par_probe(uint32_t addr, uint8_t data, uint8_t ctl)
{
    if (!s_on) par_begin();
    port_par_we(0);
    port_par_oe(0);
    port_par_addr(addr);
    if (ctl & MP_PROBE_DRIVE) { dir(1); port_par_data_write(data); }
    else dir(0);
    port_par_ce((ctl & MP_PROBE_CE) ? 1 : 0);
    if (!(ctl & MP_PROBE_DRIVE)) port_par_oe((ctl & MP_PROBE_OE) ? 1 : 0);
    port_par_we((ctl & MP_PROBE_WE) ? 1 : 0);
    port_delay_us(5);
    return (ctl & MP_PROBE_DRIVE) ? data : port_par_data_read();
}

/* Switch VPP / VCC_HI on for a while so they can be measured with a meter */
uint8_t drv_par_vpp_test(uint8_t vpp, uint8_t vcchi, uint16_t ms)
{
    uint32_t t0;
    if (ms > 10000) ms = 10000;
    par_begin();
    port_vcc_hi(vcchi ? 1 : 0);
    port_vpp(vpp ? 1 : 0);
    t0 = port_millis();
    while (!mp_elapsed_ms(t0, ms)) mp_keepalive();
    port_vpp(0);
    port_vcc_hi(0);
    par_end();
    return MP_OK;
}

const mp_driver_t mp_drv_par = {
    par_begin, par_end, par_read, par_write, par_erase_chip, par_erase_sector, par_read_id
};

#endif /* MP_ENABLE_PAR */
