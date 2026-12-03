/*
 * MemProg - mp_core.c : frame parser, command dispatcher, generic helpers.
 * Board independent. Talks to hardware only through mp_port.h and drivers.
 */
#include <string.h>
#include "mp_core.h"
#include "mp_port.h"

mp_cfg_t mp_cfg;
uint32_t mp_err_addr;
uint32_t mp_wait_us;
uint8_t  mp_err_expect, mp_err_got;

#define BUF_SIZE (MP_MAX_DATA + 16)
static uint8_t  g_buf[BUF_SIZE];
static const mp_driver_t *g_drv;   /* driver of the configured bus            */
static uint8_t  g_active;          /* g_drv->begin() done                     */
static uint8_t  g_probe;           /* parallel pins held by BUS_PROBE         */
static uint8_t  g_seq;             /* seq of the command being executed       */
static uint8_t  g_in_cmd;
static uint32_t g_last_ka;

/* receive state machine */
static uint8_t  rx_state, rx_cmd, rx_seq;
static uint16_t rx_len, rx_pos, rx_crc, rx_rcrc;
static uint32_t rx_last;

/* ------------------------------------------------------------------------ */
static uint16_t crc16_upd(uint16_t crc, uint8_t b)
{
    uint8_t i;
    crc ^= (uint16_t)b << 8;
    for (i = 0; i < 8; i++)
        crc = (crc & 0x8000) ? (uint16_t)((crc << 1) ^ 0x1021) : (uint16_t)(crc << 1);
    return crc;
}

static const uint32_t crc32_nib[16] = {
    0x00000000UL, 0x1DB71064UL, 0x3B6E20C8UL, 0x26D930ACUL,
    0x76DC4190UL, 0x6B6B51F4UL, 0x4DB26158UL, 0x5005713CUL,
    0xEDB88320UL, 0xF00F9344UL, 0xD6D6A3E8UL, 0xCB61B38CUL,
    0x9B64C2B0UL, 0x86D3D2D4UL, 0xA00AE278UL, 0xBDBDF21CUL
};
static uint32_t crc32_upd(uint32_t crc, const uint8_t *p, uint16_t n)
{
    while (n--) {
        crc ^= *p++;
        crc = (crc >> 4) ^ crc32_nib[crc & 15];
        crc = (crc >> 4) ^ crc32_nib[crc & 15];
    }
    return crc;
}

static uint16_t rd16(const uint8_t *p) { return (uint16_t)(p[0] | ((uint16_t)p[1] << 8)); }
static uint32_t rd32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}
static void wr16(uint8_t *p, uint16_t v) { p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); }
static void wr32(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); p[2] = (uint8_t)(v >> 16); p[3] = (uint8_t)(v >> 24);
}

uint8_t mp_elapsed_ms(uint32_t t0, uint32_t ms)
{
    return (uint32_t)(port_millis() - t0) >= ms;
}

/* ------------------------------------------------------------------------ */
static void send_frame(uint8_t status, const uint8_t *pl, uint16_t n)
{
    uint8_t h[MP_HDR_LEN], c[2];
    uint16_t crc = 0xFFFF, i;
    h[0] = MP_SOF_DEV; h[1] = status; h[2] = g_seq;
    h[3] = (uint8_t)n; h[4] = (uint8_t)(n >> 8);
    for (i = 1; i < MP_HDR_LEN; i++) crc = crc16_upd(crc, h[i]);
    for (i = 0; i < n; i++) crc = crc16_upd(crc, pl[i]);
    c[0] = (uint8_t)crc; c[1] = (uint8_t)(crc >> 8);
    port_host_write(h, MP_HDR_LEN);
    if (n) port_host_write(pl, n);
    port_host_write(c, 2);
    port_host_flush();
}

static void send_status(uint8_t st)
{
    uint8_t p[6];
    if (st == MP_ERR_VERIFY) {
        wr32(p, mp_err_addr); p[4] = mp_err_expect; p[5] = mp_err_got;
        send_frame(st, p, 6);
    } else if (st == MP_ERR_TIMEOUT || st == MP_ERR_NACK) {
        wr32(p, mp_err_addr);
        send_frame(st, p, 4);
    } else {
        send_frame(st, 0, 0);
    }
}

void mp_keepalive(void)
{
    uint32_t now;
    if (!g_in_cmd) return;
    now = port_millis();
    if ((uint32_t)(now - g_last_ka) >= MP_KEEPALIVE_MS) {
        g_last_ka = now;
        port_led((uint8_t)((now / MP_KEEPALIVE_MS) & 1));
        send_frame(MP_BUSY, 0, 0);
    }
}

/* ------------------------------------------------------------------------ */
static const mp_driver_t *drv_for(uint8_t bus)
{
    switch (bus) {
#if MP_ENABLE_SPI
    case MP_BUS_SPI_NOR:
    case MP_BUS_SPI_EEPROM:  return &mp_drv_spi;
#endif
#if MP_ENABLE_I2C
    case MP_BUS_I2C_EEPROM:  return &mp_drv_i2c;
#endif
#if MP_ENABLE_MW
    case MP_BUS_MICROWIRE:   return &mp_drv_mw;
#endif
#if MP_ENABLE_PAR
    case MP_BUS_PAR_SRAM:
    case MP_BUS_PAR_EEPROM:
    case MP_BUS_PAR_FLASH:
    case MP_BUS_PAR_EPROM:   return &mp_drv_par;
#endif
    default:                 return 0;
    }
}

static void probe_release(void)
{
#if MP_ENABLE_PAR
    if (g_probe) { mp_drv_par.end(); g_probe = 0; }
#endif
}

static void drv_stop(void)
{
    if (g_active && g_drv && g_drv->end) g_drv->end();
    g_active = 0;
    probe_release();
}

static uint8_t drv_ensure(void)
{
    uint8_t st;
    if (!g_drv) return MP_ERR_NOCFG;
    probe_release();
    if (!g_active) {
        st = g_drv->begin();
        if (st != MP_OK) return st;
        g_active = 1;
    }
    return MP_OK;
}

static uint8_t range_ok(uint32_t addr, uint32_t len)
{
    if (!mp_cfg.size) return 1;
    return addr < mp_cfg.size && len <= mp_cfg.size - addr;
}

/* "Erase" for memories without an erase command: program 0xFF. */
static uint8_t fill_ff(uint32_t addr, uint32_t len)
{
    uint8_t st;
    uint16_t c;
    memset(g_buf, 0xFF, BUF_SIZE);
    while (len) {
        c = (len > MP_MAX_DATA) ? MP_MAX_DATA : (uint16_t)len;
        st = g_drv->write(addr, g_buf, c);
        if (st != MP_OK) return st;
        addr += c; len -= c;
        mp_keepalive();
    }
    return MP_OK;
}

static uint8_t erase_fallback_ok(void)
{
    return mp_cfg.bus != MP_BUS_PAR_EPROM && mp_cfg.bus != MP_BUS_SPI_NOR &&
           mp_cfg.bus != MP_BUS_PAR_FLASH;
}

/* ------------------------------------------------------------------------ */
static void cmd_info(void)
{
    const char *name = port_board_name();
    uint16_t caps = MP_CAP_CRC32 | port_caps_extra();
    uint8_t n = 0;
#if MP_ENABLE_SPI
    caps |= MP_CAP_SPI;
#endif
#if MP_ENABLE_I2C
    caps |= MP_CAP_I2C;
#endif
#if MP_ENABLE_MW
    caps |= MP_CAP_MW;
#endif
#if MP_ENABLE_PAR
    caps |= MP_CAP_PAR;
#endif
    g_buf[0] = 'M'; g_buf[1] = 'P'; g_buf[2] = 'R'; g_buf[3] = 'G';
    g_buf[4] = MP_PROTO_VERSION;
    g_buf[5] = MP_FW_MAJOR;
    g_buf[6] = MP_FW_MINOR;
    g_buf[7] = port_board_id();
    wr16(g_buf + 8, MP_MAX_DATA);
    wr16(g_buf + 10, caps);
    g_buf[12] = 20;                       /* parallel address lines */
    wr16(g_buf + 13, port_logic_mv());
    while (name[n] && n < 40) { g_buf[15 + n] = (uint8_t)name[n]; n++; }
    send_frame(MP_OK, g_buf, (uint16_t)(15 + n));
}

static uint8_t cmd_config(const uint8_t *p, uint16_t n)
{
    if (n < MP_CFG_LEN) return MP_ERR_LENGTH;
    drv_stop();
    memset(&mp_cfg, 0, sizeof(mp_cfg));
    mp_cfg.bus        = p[MP_CFG_BUS];
    mp_cfg.flags      = rd16(p + MP_CFG_FLAGS);
    mp_cfg.size       = rd32(p + MP_CFG_SIZE);
    mp_cfg.page       = rd16(p + MP_CFG_PAGE);
    mp_cfg.sector     = rd32(p + MP_CFG_SECTOR);
    mp_cfg.addrb      = p[MP_CFG_ADDRB];
    mp_cfg.i2c_addr   = p[MP_CFG_I2CADDR];
    mp_cfg.i2c_shift  = p[MP_CFG_I2CSHIFT];
    mp_cfg.org        = p[MP_CFG_ORG];
    mp_cfg.cmd1       = rd32(p + MP_CFG_CMD1);
    mp_cfg.cmd2       = rd32(p + MP_CFG_CMD2);
    mp_cfg.t_write_us = rd32(p + MP_CFG_TWRITE);
    mp_cfg.t_sect_ms  = rd32(p + MP_CFG_TSECT);
    mp_cfg.t_chip_ms  = rd32(p + MP_CFG_TCHIP);
    mp_cfg.khz        = rd16(p + MP_CFG_KHZ);
    mp_cfg.pulse_us   = rd16(p + MP_CFG_PULSE);
    mp_cfg.max_pulses = p[MP_CFG_MAXPULSE];
    mp_cfg.access_ns  = rd16(p + MP_CFG_ACCESS);

    /* sane defaults */
    if (!mp_cfg.page)       mp_cfg.page = 1;
    if (!mp_cfg.khz)        mp_cfg.khz = 1000;
    if (!mp_cfg.t_write_us) mp_cfg.t_write_us = 10000;
    if (!mp_cfg.t_sect_ms)  mp_cfg.t_sect_ms = 2000;
    if (!mp_cfg.t_chip_ms)  mp_cfg.t_chip_ms = 60000;
    if (!mp_cfg.pulse_us)   mp_cfg.pulse_us = 100;
    if (!mp_cfg.max_pulses) mp_cfg.max_pulses = 25;
    if (!mp_cfg.i2c_addr)   mp_cfg.i2c_addr = 0x50;
    if (!mp_cfg.org)        mp_cfg.org = 8;
    if (!mp_cfg.access_ns)  mp_cfg.access_ns = 250;
    if (!mp_cfg.cmd1)       mp_cfg.cmd1 = 0x5555;
    if (!mp_cfg.cmd2)       mp_cfg.cmd2 = 0x2AAA;

    g_drv = drv_for(mp_cfg.bus);
    if (!g_drv) { mp_cfg.bus = MP_BUS_NONE; return MP_ERR_UNSUP; }
    return drv_ensure();
}

static void dispatch(uint8_t cmd, uint8_t *p, uint16_t n)
{
    uint8_t st = MP_OK;
    uint32_t addr, len;
    uint16_t c;
    uint32_t t_us = port_micros(), t_ms = port_millis();

    g_in_cmd = 1;
    mp_wait_us = 0;
    g_last_ka = port_millis();
    port_led(1);

    switch (cmd) {
    case MP_CMD_INFO:
        cmd_info();
        goto done;

    case MP_CMD_CONFIG:
        st = cmd_config(p, n);
        break;

    case MP_CMD_READ:
        if (n < 6) { st = MP_ERR_LENGTH; break; }
        addr = rd32(p); c = rd16(p + 4);
        if (c > MP_MAX_DATA) { st = MP_ERR_LENGTH; break; }
        if (!range_ok(addr, c)) { st = MP_ERR_RANGE; break; }
        if ((st = drv_ensure()) != MP_OK) break;
        st = g_drv->read(addr, g_buf, c);
        if (st == MP_OK) { send_frame(MP_OK, g_buf, c); goto done; }
        break;

    case MP_CMD_WRITE:
        if (n < 5) { st = MP_ERR_LENGTH; break; }
        addr = rd32(p); c = (uint16_t)(n - 4);
        if (c > MP_MAX_DATA) { st = MP_ERR_LENGTH; break; }
        if (!range_ok(addr, c)) { st = MP_ERR_RANGE; break; }
        if (mp_cfg.flags & MP_F_READONLY) { st = MP_ERR_READONLY; break; }
        if ((st = drv_ensure()) != MP_OK) break;
        st = g_drv->write(addr, p + 4, c);
        break;

    case MP_CMD_ERASE_CHIP:
        if ((st = drv_ensure()) != MP_OK) break;
        if (mp_cfg.flags & MP_F_READONLY) { st = MP_ERR_READONLY; break; }
        st = g_drv->erase_chip ? g_drv->erase_chip() : MP_ERR_UNSUP;
        if (st == MP_ERR_UNSUP && erase_fallback_ok()) st = fill_ff(0, mp_cfg.size);
        break;

    case MP_CMD_ERASE_SECT:
        if (n < 8) { st = MP_ERR_LENGTH; break; }
        addr = rd32(p); len = rd32(p + 4);
        if (!range_ok(addr, len ? len : 1)) { st = MP_ERR_RANGE; break; }
        if ((st = drv_ensure()) != MP_OK) break;
        if (mp_cfg.flags & MP_F_READONLY) { st = MP_ERR_READONLY; break; }
        st = g_drv->erase_sector ? g_drv->erase_sector(addr, len) : MP_ERR_UNSUP;
        if (st == MP_ERR_UNSUP && erase_fallback_ok() && len) st = fill_ff(addr, len);
        break;

    case MP_CMD_READ_ID: {
        uint8_t idn = 0;
        if ((st = drv_ensure()) != MP_OK) break;
        st = g_drv->read_id ? g_drv->read_id(g_buf, &idn) : MP_ERR_UNSUP;
        if (st == MP_OK) { send_frame(MP_OK, g_buf, idn); goto done; }
        break;
    }

#if MP_ENABLE_SPI
    case MP_CMD_SPI_RAW: {
        uint16_t txn, rxn;
        if (n < 4) { st = MP_ERR_LENGTH; break; }
        txn = rd16(p); rxn = rd16(p + 2);
        if ((uint32_t)txn + 4 > n || (uint32_t)txn + rxn > MP_MAX_DATA) { st = MP_ERR_LENGTH; break; }
        if (mp_cfg.bus != MP_BUS_SPI_NOR && mp_cfg.bus != MP_BUS_SPI_EEPROM) { st = MP_ERR_UNSUP; break; }
        if ((st = drv_ensure()) != MP_OK) break;
        st = drv_spi_raw(p + 4, txn, g_buf + 4 + txn, rxn);
        if (st == MP_OK) { send_frame(MP_OK, g_buf + 4 + txn, rxn); goto done; }
        break;
    }
#endif

#if MP_ENABLE_PAR
    case MP_CMD_SDP:
        if (n < 1) { st = MP_ERR_LENGTH; break; }
        if (mp_cfg.bus != MP_BUS_PAR_EEPROM) { st = MP_ERR_UNSUP; break; }
        if ((st = drv_ensure()) != MP_OK) break;
        st = drv_par_sdp(p[0]);
        break;

    case MP_CMD_BUS_PROBE: {
        uint8_t v;
        if (n < 6) { st = MP_ERR_LENGTH; break; }
        addr = rd32(p);
        drv_stop();
        v = drv_par_probe(addr, p[4], p[5]);
        g_probe = 1;
        send_frame(MP_OK, &v, 1);
        goto done;
    }

    case MP_CMD_VPP_TEST:
        if (n < 4) { st = MP_ERR_LENGTH; break; }
        drv_stop();
        st = drv_par_vpp_test(p[0], p[1], rd16(p + 2));
        break;
#endif

    case MP_CMD_CRC32:
    case MP_CMD_BLANK: {
        uint32_t crc = 0xFFFFFFFFUL, first = 0xFFFFFFFFUL;
        uint8_t val = 0xFF;
        uint16_t i;
        if (n < 8) { st = MP_ERR_LENGTH; break; }
        addr = rd32(p); len = rd32(p + 4);
        if (!range_ok(addr, len)) { st = MP_ERR_RANGE; break; }
        if ((st = drv_ensure()) != MP_OK) break;
        while (len) {
            c = (len > MP_MAX_DATA) ? MP_MAX_DATA : (uint16_t)len;
            st = g_drv->read(addr, g_buf, c);
            if (st != MP_OK) break;
            if (cmd == MP_CMD_CRC32) {
                crc = crc32_upd(crc, g_buf, c);
            } else {
                for (i = 0; i < c; i++)
                    if (g_buf[i] != 0xFF) { first = addr + i; val = g_buf[i]; len = c; break; }
            }
            addr += c; len -= c;
            mp_keepalive();
        }
        if (st != MP_OK) break;
        if (cmd == MP_CMD_CRC32) {
            wr32(g_buf, crc ^ 0xFFFFFFFFUL);
            send_frame(MP_OK, g_buf, 4);
        } else {
            wr32(g_buf, first); g_buf[4] = val;
            send_frame(MP_OK, g_buf, 5);
        }
        goto done;
    }

#if MP_ENABLE_I2C
    case MP_CMD_I2C_SCAN: {
        uint8_t cnt;
        drv_stop();
        cnt = drv_i2c_scan(g_buf, 112);
        send_frame(MP_OK, g_buf, cnt);
        goto done;
    }
#endif

    case MP_CMD_IDLE:
        drv_stop();
        port_idle();
        break;

    default:
        st = MP_ERR_CMD;
        break;
    }
    if (st == MP_OK && (cmd == MP_CMD_WRITE || cmd == MP_CMD_ERASE_CHIP || cmd == MP_CMD_ERASE_SECT)) {
        /* OK reply carries timing for the health check:
         * u32 duration (WRITE: us, ERASE: ms) + u32 us spent busy-waiting on the chip */
        uint8_t tp[8];
        wr32(tp, cmd == MP_CMD_WRITE ? (uint32_t)(port_micros() - t_us)
                                     : (uint32_t)(port_millis() - t_ms));
        wr32(tp + 4, mp_wait_us);      /* WRITE: part spent waiting for the chip */
        send_frame(MP_OK, tp, 8);
        goto done;
    }
    send_status(st);
done:
    g_in_cmd = 0;
    port_led(0);
}

/* ------------------------------------------------------------------------ */
void mp_init(void)
{
    memset(&mp_cfg, 0, sizeof(mp_cfg));
    g_drv = 0; g_active = 0; g_probe = 0;
    rx_state = 0;
    rx_last = port_millis();
}

void mp_task(void)
{
    int c;
    while ((c = port_host_read()) >= 0) {
        uint8_t b = (uint8_t)c;
        rx_last = port_millis();
        switch (rx_state) {
        case 0:
            if (b == MP_SOF_HOST) { rx_state = 1; rx_crc = 0xFFFF; }
            break;
        case 1: rx_cmd = b; rx_crc = crc16_upd(rx_crc, b); rx_state = 2; break;
        case 2: rx_seq = b; rx_crc = crc16_upd(rx_crc, b); rx_state = 3; break;
        case 3: rx_len = b; rx_crc = crc16_upd(rx_crc, b); rx_state = 4; break;
        case 4:
            rx_len |= (uint16_t)b << 8;
            rx_crc = crc16_upd(rx_crc, b);
            if (rx_len > BUF_SIZE) {
                g_seq = rx_seq;
                send_frame(MP_ERR_LENGTH, 0, 0);
                rx_state = 0;
            } else {
                rx_pos = 0;
                rx_state = rx_len ? 5 : 6;
            }
            break;
        case 5:
            g_buf[rx_pos++] = b;
            rx_crc = crc16_upd(rx_crc, b);
            if (rx_pos == rx_len) rx_state = 6;
            break;
        case 6: rx_rcrc = b; rx_state = 7; break;
        case 7:
            rx_rcrc |= (uint16_t)b << 8;
            rx_state = 0;
            g_seq = rx_seq;
            if (rx_rcrc != rx_crc) send_frame(MP_ERR_CRC, 0, 0);
            else dispatch(rx_cmd, g_buf, rx_len);
            return;            /* one command per call keeps loop() responsive */
        }
    }
    if (rx_state && mp_elapsed_ms(rx_last, MP_RX_TIMEOUT_MS)) rx_state = 0;
}
