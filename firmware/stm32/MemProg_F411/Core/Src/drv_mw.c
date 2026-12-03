/*
 * MemProg - drv_mw.c : Microwire EEPROM driver (93C46/56/66/76/86, 93LCxx, 93AAxx)
 *
 *   mp_cfg.addrb = number of address bits for the selected organisation
 *                  93C46: x8=7 x16=6 | 93C56/66: x8=9 x16=8 | 93C76/86: x8=11 x16=10
 *   mp_cfg.org   = 8 or 16 (ORG pin: VCC = x16, GND = x8)
 * Host addresses are byte addresses. x16 words are stored high byte first
 * (the order the chip shifts them out). Addresses/lengths must be word aligned.
 */
#include "mp_core.h"
#include "mp_port.h"

#if MP_ENABLE_MW

#define MW_READ   2   /* 10 */
#define MW_WRITE  1   /* 01 */
#define MW_ERASE  3   /* 11 */
#define MW_EXT    0   /* 00 + address bits select EWEN/EWDS/ERAL/WRAL */

static uint8_t s_dly = 1;

static void clk_out(uint8_t bit)
{
    port_mw_di(bit);
    port_delay_us(s_dly);
    port_mw_sk(1);
    port_delay_us(s_dly);
    port_mw_sk(0);
}

static void send_bits(uint32_t v, uint8_t nbits)
{
    while (nbits--) clk_out((uint8_t)((v >> nbits) & 1));
}

static uint8_t clk_in(void)
{
    uint8_t b;
    port_mw_sk(1);
    port_delay_us(s_dly);
    b = port_mw_do() ? 1 : 0;
    port_mw_sk(0);
    port_delay_us(s_dly);
    return b;
}

static void deselect(void)
{
    port_mw_di(0);
    port_mw_cs(0);
    port_delay_us(2);                 /* tCSL >= 250 ns */
}

static void instr(uint8_t op, uint32_t a)
{
    port_mw_cs(1);
    port_delay_us(1);
    send_bits(1, 1);                  /* start bit */
    send_bits(op, 2);
    send_bits(a, mp_cfg.addrb);
}

static void ext_instr(uint8_t top2)   /* EWEN=11 EWDS=00 ERAL=10 WRAL=01 */
{
    instr(MW_EXT, (uint32_t)top2 << (mp_cfg.addrb - 2));
}

static uint8_t wait_ready(uint32_t addr, uint32_t tmo_ms)
{
    uint32_t t0, u0;
    deselect();
    port_mw_cs(1);                    /* DO shows RDY/BSY# while CS is high */
    port_delay_us(1);
    t0 = port_millis();
    u0 = port_micros();
    while (!port_mw_do()) {
        if (mp_elapsed_ms(t0, tmo_ms)) { deselect(); mp_err_addr = addr; mp_wait_us += port_micros() - u0; return MP_ERR_TIMEOUT; }
        mp_keepalive();
    }
    mp_wait_us += port_micros() - u0;
    deselect();
    return MP_OK;
}

static uint8_t wsize(void) { return (mp_cfg.org == 16) ? 2 : 1; }

static uint8_t mw_begin(void)
{
    uint16_t khz = mp_cfg.khz ? mp_cfg.khz : 250;
    s_dly = (uint8_t)(500 / khz);
    if (!s_dly) s_dly = 1;
    if (mp_cfg.addrb < 6) mp_cfg.addrb = 6;
    port_mw_begin();
    deselect();
    return MP_OK;
}

static void mw_end(void) { deselect(); port_mw_end(); }

static uint8_t mw_read(uint32_t addr, uint8_t *buf, uint16_t n)
{
    uint8_t ws = wsize();
    if ((addr % ws) || (n % ws)) return MP_ERR_PARAM;
    while (n) {
        uint16_t w = 0;
        uint8_t i;
        instr(MW_READ, addr / ws);
        port_mw_di(0);
        for (i = 0; i < ws * 8; i++) w = (uint16_t)((w << 1) | clk_in());
        deselect();
        if (ws == 2) { *buf++ = (uint8_t)(w >> 8); *buf++ = (uint8_t)w; }
        else *buf++ = (uint8_t)w;
        addr += ws; n -= ws;
    }
    return MP_OK;
}

static uint8_t mw_write(uint32_t addr, const uint8_t *buf, uint16_t n)
{
    uint8_t ws = wsize(), st = MP_OK;
    uint32_t tmo = mp_cfg.t_write_us / 1000 + 2;
    if ((addr % ws) || (n % ws)) return MP_ERR_PARAM;
    ext_instr(3); deselect();                         /* EWEN */
    while (n) {
        uint16_t w = (ws == 2) ? (uint16_t)((buf[0] << 8) | buf[1]) : buf[0];
        instr(MW_WRITE, addr / ws);
        send_bits(w, (uint8_t)(ws * 8));
        st = wait_ready(addr, tmo);
        if (st != MP_OK) break;
        addr += ws; buf += ws; n -= ws;
        mp_keepalive();
    }
    ext_instr(0); deselect();                         /* EWDS */
    return st;
}

static uint8_t mw_erase_chip(void)
{
    uint8_t st;
    ext_instr(3); deselect();                         /* EWEN */
    ext_instr(2);                                     /* ERAL */
    st = wait_ready(0, mp_cfg.t_chip_ms);
    ext_instr(0); deselect();                         /* EWDS */
    return st;
}

const mp_driver_t mp_drv_mw = {
    mw_begin, mw_end, mw_read, mw_write, mw_erase_chip, 0 /* fill */, 0
};

#endif /* MP_ENABLE_MW */
