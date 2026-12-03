/*
 * MemProg - drv_spi.c : SPI interface driver
 *   MP_BUS_SPI_NOR    : 25-series serial NOR flash (W25Q, MX25L, GD25Q, AT25SF, SST25/26 ...)
 *   MP_BUS_SPI_EEPROM : 25xxx EEPROM (25LC, M95, AT25) and FM25/MB85RS FRAM (MP_F_NO_POLL)
 * Uses only port_spi_*() from mp_port.h.
 */
#include "mp_core.h"
#include "mp_port.h"

#if MP_ENABLE_SPI

#define OP_WRSR   0x01
#define OP_PP     0x02
#define OP_READ   0x03
#define OP_WRDI   0x04
#define OP_RDSR   0x05
#define OP_WREN   0x06
#define OP_PP4    0x12
#define OP_READ4  0x13
#define OP_SE4K   0x20
#define OP_SE4K_4 0x21
#define OP_BE32   0x52
#define OP_BE32_4 0x5C
#define OP_RDID   0x9F
#define OP_RDP    0xAB   /* release from deep power-down */
#define OP_CE     0xC7
#define OP_BE64   0xD8
#define OP_BE64_4 0xDC

static uint8_t is_nor(void) { return mp_cfg.bus == MP_BUS_SPI_NOR; }

static void cmd1(uint8_t op)
{
    port_spi_cs(1);
    port_spi_xfer(op);
    port_spi_cs(0);
}

/* opcode + address, CS left asserted */
static void op_addr(uint8_t op, uint32_t a)
{
    uint8_t nb = mp_cfg.addrb ? mp_cfg.addrb : 3;
    if ((mp_cfg.flags & MP_F_A8_IN_OPCODE) && nb == 1)
        op |= (uint8_t)(((a >> 8) & 1) << 3);
    if (is_nor() && nb == 4) {               /* dedicated 4-byte-address opcodes */
        if (op == OP_READ) op = OP_READ4;
        else if (op == OP_PP) op = OP_PP4;
    }
    port_spi_cs(1);
    port_spi_xfer(op);
    if (nb >= 4) port_spi_xfer((uint8_t)(a >> 24));
    if (nb >= 3) port_spi_xfer((uint8_t)(a >> 16));
    if (nb >= 2) port_spi_xfer((uint8_t)(a >> 8));
    port_spi_xfer((uint8_t)a);
}

static uint8_t rdsr(void)
{
    uint8_t sr;
    port_spi_cs(1);
    port_spi_xfer(OP_RDSR);
    sr = port_spi_xfer(0xFF);
    port_spi_cs(0);
    return sr;
}

static uint8_t wait_ready(uint32_t timeout_ms, uint32_t addr)
{
    uint32_t t0 = port_millis(), u0 = port_micros();
    uint8_t st = MP_OK;
    for (;;) {
        if (!(rdsr() & 0x01)) break;                  /* WIP / RDY# bit */
        if (mp_elapsed_ms(t0, timeout_ms)) { mp_err_addr = addr; st = MP_ERR_TIMEOUT; break; }
        mp_keepalive();
    }
    mp_wait_us += port_micros() - u0;
    return st;
}

static uint8_t spi_begin(void)
{
    port_spi_begin(mp_cfg.khz);
    if (is_nor()) {               /* wake chips left in deep power-down */
        cmd1(OP_RDP);
        port_delay_us(50);
    }
    return MP_OK;
}

static void spi_end(void) { port_spi_end(); }

static uint8_t spi_read(uint32_t addr, uint8_t *buf, uint16_t n)
{
    op_addr(OP_READ, addr);
    while (n--) *buf++ = port_spi_xfer(0xFF);
    port_spi_cs(0);
    return MP_OK;
}

static uint8_t all_ff(const uint8_t *b, uint16_t n)
{
    while (n--) if (*b++ != 0xFF) return 0;
    return 1;
}

static uint8_t spi_write(uint32_t addr, const uint8_t *buf, uint16_t n)
{
    uint16_t page = mp_cfg.page ? mp_cfg.page : 1;
    uint32_t tmo = mp_cfg.t_write_us / 1000 + 2;
    uint8_t st;

    if (mp_cfg.flags & MP_F_SPI_BYTEPROG) page = 1;
    while (n) {
        uint16_t chunk = (uint16_t)(page - (addr % page));
        uint16_t i;
        if (chunk > n) chunk = n;
        if (is_nor() && (mp_cfg.flags & MP_F_SKIP_FF) && all_ff(buf, chunk)) {
            addr += chunk; buf += chunk; n -= chunk;
            continue;
        }
        cmd1(OP_WREN);
        op_addr(OP_PP, addr);
        for (i = 0; i < chunk; i++) port_spi_xfer(buf[i]);
        port_spi_cs(0);
        if (!(mp_cfg.flags & MP_F_NO_POLL)) {
            st = wait_ready(tmo, addr);
            if (st != MP_OK) return st;
        }
        addr += chunk; buf += chunk; n -= chunk;
        mp_keepalive();
    }
    return MP_OK;
}

static uint8_t spi_erase_chip(void)
{
    if (!is_nor() && !(mp_cfg.flags & MP_F_CHIP_ERASE)) return MP_ERR_UNSUP;
    cmd1(OP_WREN);
    cmd1(OP_CE);
    return wait_ready(mp_cfg.t_chip_ms, 0);
}

static uint8_t spi_erase_sector(uint32_t addr, uint32_t size)
{
    uint8_t op, a4 = (mp_cfg.addrb == 4);
    if (!is_nor()) return MP_ERR_UNSUP;
    if (!size) size = mp_cfg.sector;
    if (size == 4096)       op = a4 ? OP_SE4K_4 : OP_SE4K;
    else if (size == 32768) op = a4 ? OP_BE32_4 : OP_BE32;
    else if (size == 65536) op = a4 ? OP_BE64_4 : OP_BE64;
    else return MP_ERR_PARAM;
    addr &= ~(size - 1);
    cmd1(OP_WREN);
    port_spi_cs(1);
    port_spi_xfer(op);
    if (a4) port_spi_xfer((uint8_t)(addr >> 24));
    port_spi_xfer((uint8_t)(addr >> 16));
    port_spi_xfer((uint8_t)(addr >> 8));
    port_spi_xfer((uint8_t)addr);
    port_spi_cs(0);
    return wait_ready(mp_cfg.t_sect_ms, addr);
}

static uint8_t spi_read_id(uint8_t *out, uint8_t *n)
{
    port_spi_cs(1);
    port_spi_xfer(OP_RDID);
    out[0] = port_spi_xfer(0xFF);
    out[1] = port_spi_xfer(0xFF);
    out[2] = port_spi_xfer(0xFF);
    port_spi_cs(0);
    *n = 3;
    return MP_OK;
}

/* Raw transaction used by the webapp for status registers, SFDP, unlock... */
uint8_t drv_spi_raw(const uint8_t *tx, uint16_t txn, uint8_t *rx, uint16_t rxn)
{
    port_spi_cs(1);
    while (txn--) port_spi_xfer(*tx++);
    while (rxn--) *rx++ = port_spi_xfer(0xFF);
    port_spi_cs(0);
    return MP_OK;
}

const mp_driver_t mp_drv_spi = {
    spi_begin, spi_end, spi_read, spi_write, spi_erase_chip, spi_erase_sector, spi_read_id
};

#endif /* MP_ENABLE_SPI */
