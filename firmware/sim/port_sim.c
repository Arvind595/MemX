/*
 * MemProg - port_sim.c : runs the real firmware core on a PC.
 * Host link = stdin/stdout (binary). Virtual chips are modelled at the
 * same level the drivers drive them: SPI transactions, I2C and Microwire
 * pin edges, parallel bus cycles. Delays advance a virtual clock, so the
 * simulator is fast but every timeout path still works.
 *
 * Environment:
 *   MP_SIM_SDP=1      28C model starts with software data protection enabled
 *   MP_SIM_NOCHIP=1   nothing in the socket (reads float, I2C NACKs)
 */
#define _POSIX_C_SOURCE 200809L
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <fcntl.h>
#include <time.h>
#include <sys/select.h>
#include "mp_core.h"
#include "mp_port.h"

/* ------------------------------------------------------------------------ */
static uint64_t g_virt_us;           /* time added by delays */
static uint64_t now_us(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000000ULL + (uint64_t)ts.tv_nsec / 1000ULL + g_virt_us;
}
static int g_nochip;

uint8_t     port_board_id(void)   { return MP_BOARD_HOST_SIM; }
const char *port_board_name(void) { return "Host simulator (C firmware core)"; }
uint16_t    port_logic_mv(void)   { return 3300; }
uint16_t    port_caps_extra(void) { return MP_CAP_VPP | MP_CAP_VCC_HI | MP_CAP_PROBE; }

uint32_t port_millis(void) { return (uint32_t)(now_us() / 1000ULL); }
uint32_t port_micros(void) { return (uint32_t)now_us(); }
void port_delay_us(uint16_t us) { g_virt_us += us; }
void port_delay_ns(uint16_t ns) { (void)ns; }
void port_led(uint8_t on) { (void)on; }

/* ---- host link ---------------------------------------------------------- */
static uint8_t rxb[65536];
static int rx_head, rx_tail;
static uint8_t txb[MP_MAX_DATA + 64];
static int tx_n;

int sim_fill_rx(int wait_ms)
{
    fd_set fs;
    struct timeval tv;
    ssize_t r;
    if (rx_head != rx_tail) return 1;
    FD_ZERO(&fs); FD_SET(0, &fs);
    tv.tv_sec = 0; tv.tv_usec = wait_ms * 1000;
    if (select(1, &fs, 0, 0, &tv) <= 0) return 0;
    r = read(0, rxb, sizeof(rxb));
    if (r <= 0) exit(0);                       /* host closed the pipe */
    rx_head = (int)r; rx_tail = 0;
    return 1;
}
int port_host_read(void)
{
    if (rx_tail == rx_head && !sim_fill_rx(0)) return -1;
    return rxb[rx_tail++];
}
void port_host_write(const uint8_t *b, uint16_t n)
{
    if (tx_n + n > (int)sizeof(txb)) port_host_flush();
    memcpy(txb + tx_n, b, n); tx_n += n;
}
void port_host_flush(void)
{
    int off = 0;
    while (off < tx_n) { ssize_t w = write(1, txb + off, (size_t)(tx_n - off)); if (w <= 0) exit(0); off += (int)w; }
    tx_n = 0;
}

/* ---- memory store per bus type ------------------------------------------ */
static uint8_t *mem[MP_BUS_COUNT];
static uint32_t memsz[MP_BUS_COUNT];
static uint8_t *M(void)
{
    uint8_t b = mp_cfg.bus;
    uint32_t need = mp_cfg.size ? mp_cfg.size : 65536;
    if (memsz[b] < need) {
        mem[b] = (uint8_t *)realloc(mem[b], need);
        memset(mem[b] + memsz[b], b == MP_BUS_PAR_SRAM ? 0x00 : 0xFF, need - memsz[b]);
        memsz[b] = need;
    }
    return mem[b];
}
static uint32_t SZ(void) { M(); return mp_cfg.size ? mp_cfg.size : 65536; }

void port_init(void)
{
    g_nochip = getenv("MP_SIM_NOCHIP") != 0;
    fcntl(0, F_SETFL, fcntl(0, F_GETFL) & ~O_NONBLOCK);
}
void port_idle(void) {}

/* =========================== SPI model =================================== */
static struct {
    int sel, idx, busy, wel;
    uint8_t op, sr;
    uint32_t addr;
    uint8_t nab;
    uint8_t pend[4096]; int pn;      /* page program data */
    int erase; uint32_t esz;
} S;

void port_spi_begin(uint16_t khz) { (void)khz; }
void port_spi_end(void) {}
void port_spi_cs(uint8_t active)
{
    if (active) { S.sel = 1; S.idx = 0; S.pn = 0; S.erase = 0; S.addr = 0; return; }
    if (!S.sel) return;
    S.sel = 0;
    if (S.busy) return;
    if ((S.op == 0x02 || S.op == 0x12) && S.wel && S.pn) {
        uint32_t page = mp_cfg.page ? mp_cfg.page : 1, base, i, sz = SZ();
        uint8_t *m = M();
        if (mp_cfg.flags & MP_F_SPI_BYTEPROG) page = 1;
        if (mp_cfg.bus == MP_BUS_SPI_EEPROM && (mp_cfg.flags & MP_F_NO_POLL)) page = 0x7FFFFFFF;
        base = S.addr - (S.addr % page);
        for (i = 0; i < (uint32_t)S.pn; i++) {
            uint32_t a = (base + ((S.addr - base + i) % page)) % sz;
            if (mp_cfg.bus == MP_BUS_SPI_NOR) m[a] &= S.pend[i]; else m[a] = S.pend[i];
        }
        S.wel = 0; S.busy = (mp_cfg.flags & MP_F_NO_POLL) ? 0 : 3;
    } else if (S.erase && S.wel && S.idx >= 1 + S.nab) {
        uint32_t sz = SZ(), base = S.addr & ~(S.esz - 1);
        memset(M() + base, 0xFF, (S.esz < sz - base) ? S.esz : sz - base);
        S.wel = 0; S.busy = 4;
    } else if ((S.op == 0xC7 || S.op == 0x60) && S.wel) {
        memset(M(), 0xFF, SZ()); S.wel = 0; S.busy = 8;
    } else if (S.op == 0x01 && S.wel && S.idx >= 2) {
        S.wel = 0; S.busy = 2;
    }
}
uint8_t port_spi_xfer(uint8_t b)
{
    uint8_t op, out = 0xFF;
    int i = S.idx++;
    if (g_nochip) return 0xFF;
    if (i == 0) {
        S.op = b; S.erase = 0;
        S.nab = mp_cfg.addrb ? mp_cfg.addrb : 3;
        if (S.op == 0x13 || S.op == 0x12 || S.op == 0x21 || S.op == 0x5C || S.op == 0xDC) S.nab = 4;
        if (S.busy && b != 0x05) { S.op = 0; return 0xFF; }  /* ignored while busy */
        if (b == 0x06) S.wel = 1;
        if (b == 0x04) S.wel = 0;
        if (mp_cfg.flags & MP_F_A8_IN_OPCODE) {
            if ((b & 0xF7) == 0x03 || (b & 0xF7) == 0x02) { S.addr = (uint32_t)((b >> 3) & 1) << 8; S.op = b & 0xF7; }
        }
        if (S.op == 0x20 || S.op == 0x21) { S.erase = 1; S.esz = 4096; }
        if (S.op == 0x52 || S.op == 0x5C) { S.erase = 1; S.esz = 32768; }
        if (S.op == 0xD8 || S.op == 0xDC) { S.erase = 1; S.esz = 65536; }
        return 0xFF;
    }
    op = S.op;
    switch (op) {
    case 0x05:
        out = (uint8_t)((S.busy ? 1 : 0) | (S.wel ? 2 : 0));
        if (S.busy) S.busy--;
        break;
    case 0x9F:
        if (mp_cfg.bus == MP_BUS_SPI_NOR) {   /* Winbond style: capacity code = log2(size) */
            uint8_t cap = 0; uint32_t z = SZ(); while (z > 1) { z >>= 1; cap++; }
            if (i == 1) out = 0xEF; else if (i == 2) out = 0x40; else if (i == 3) out = cap;
        }
        break;
    case 0x03: case 0x13: case 0x02: case 0x12:
    case 0x20: case 0x21: case 0x52: case 0x5C: case 0xD8: case 0xDC:
        if (i <= S.nab) { S.addr |= (uint32_t)b << (8 * (S.nab - i)); break; }
        if (op == 0x03 || op == 0x13) { out = M()[S.addr % SZ()]; S.addr++; }
        else if ((op == 0x02 || op == 0x12) && S.pn < (int)sizeof(S.pend)) S.pend[S.pn++] = b;
        break;
    default: break;
    }
    return out;
}

/* =========================== I2C model =================================== */
enum { I_IDLE, I_ADDR, I_ACKA, I_WADDR, I_ACKW, I_DATAW, I_ACKDW, I_DATAR, I_ACKR };
static struct {
    uint8_t sda_m, scl_m, sda_s;
    int st, bit, rw, ab_got, rbit, busy, mack;
    uint8_t sh, dev, cur;
    uint32_t ptr, wstart;
    uint8_t pend[512]; int pn;
} I;

static uint8_t sda_line(void) { return (uint8_t)(I.sda_m & I.sda_s); }
static uint32_t i2c_nblk(void) { uint32_t n = SZ() >> (8 * (mp_cfg.addrb ? mp_cfg.addrb : 1)); return n ? n : 1; }

static void i2c_commit(void)
{
    uint32_t page = mp_cfg.page ? mp_cfg.page : 1, base = I.wstart - (I.wstart % page), i, sz = SZ();
    if (!I.pn) return;
    for (i = 0; i < (uint32_t)I.pn; i++) M()[(base + ((I.wstart - base + i) % page)) % sz] = I.pend[i];
    I.pn = 0;
    I.busy = (mp_cfg.flags & MP_F_NO_POLL) ? 0 : 3;
}
static void i2c_lines(uint8_t sda_m, uint8_t scl_m)
{
    uint8_t osda = sda_line(), oscl = I.scl_m, nsda, nscl;
    I.sda_m = sda_m; I.scl_m = scl_m;
    nsda = sda_line(); nscl = I.scl_m;
    if (g_nochip) { I.sda_s = 1; return; }
    if (oscl && nscl && osda != nsda) {                    /* START / STOP */
        if (!nsda) { I.st = I_ADDR; I.bit = 0; I.sh = 0; }
        else { if (I.st == I_DATAW || I.st == I_ACKDW) i2c_commit(); I.st = I_IDLE; I.sda_s = 1; }
        return;
    }
    if (!oscl && nscl) {                                   /* rising: sample */
        if (I.st == I_ADDR || I.st == I_WADDR || I.st == I_DATAW) { I.sh = (uint8_t)((I.sh << 1) | nsda); I.bit++; }
        else if (I.st == I_ACKR) I.mack = !nsda;
        return;
    }
    if (oscl && !nscl) {                                   /* falling: drive */
        uint8_t ab = mp_cfg.addrb ? mp_cfg.addrb : 1;
        switch (I.st) {
        case I_ADDR:
            if (I.bit == 8) {
                uint8_t d7 = I.sh >> 1, mask = (uint8_t)((i2c_nblk() - 1) << mp_cfg.i2c_shift);
                I.rw = I.sh & 1;
                if ((d7 & (uint8_t)~mask) == mp_cfg.i2c_addr && !I.busy) {
                    I.dev = d7; I.sda_s = 0; I.st = I_ACKA;
                } else { if (I.busy) I.busy--; I.st = I_IDLE; }
            }
            break;
        case I_ACKA:
            I.sda_s = 1;
            if (I.rw) {
                I.cur = M()[I.ptr % SZ()];
                I.sda_s = (I.cur >> 7) & 1; I.rbit = 1; I.st = I_DATAR;
            } else {
                uint32_t blk = (uint32_t)((I.dev >> mp_cfg.i2c_shift) & (i2c_nblk() - 1));
                I.ptr = blk << (8 * ab); I.ab_got = 0; I.bit = 0; I.sh = 0; I.st = I_WADDR;
            }
            break;
        case I_WADDR:
            if (I.bit == 8) { I.ptr |= (uint32_t)I.sh << (8 * (ab - 1 - I.ab_got)); I.sda_s = 0; I.st = I_ACKW; }
            break;
        case I_ACKW:
            I.sda_s = 1; I.ab_got++; I.bit = 0; I.sh = 0;
            if (I.ab_got < ab) I.st = I_WADDR; else { I.st = I_DATAW; I.wstart = I.ptr; I.pn = 0; }
            break;
        case I_DATAW:
            if (I.bit == 8) { if (I.pn < (int)sizeof(I.pend)) I.pend[I.pn++] = I.sh; I.sda_s = 0; I.st = I_ACKDW; }
            break;
        case I_ACKDW:
            I.sda_s = 1; I.bit = 0; I.sh = 0; I.st = I_DATAW;
            break;
        case I_DATAR:
            if (I.rbit < 8) { I.sda_s = (I.cur >> (7 - I.rbit)) & 1; I.rbit++; }
            else { I.sda_s = 1; I.st = I_ACKR; }
            break;
        case I_ACKR:
            if (I.mack) { I.ptr++; I.cur = M()[I.ptr % SZ()]; I.sda_s = (I.cur >> 7) & 1; I.rbit = 1; I.st = I_DATAR; }
            else { I.sda_s = 1; I.st = I_IDLE; }
            break;
        default: break;
        }
    }
}
void port_i2c_begin(void) { I.sda_s = 1; I.sda_m = 1; I.scl_m = 1; I.sda_s = 1; I.st = I_IDLE; }
void port_i2c_end(void) {}
void port_i2c_sda(uint8_t l) { i2c_lines(l ? 1 : 0, I.scl_m); }
void port_i2c_scl(uint8_t l) { i2c_lines(I.sda_m, l ? 1 : 0); }
uint8_t port_i2c_sda_in(void) { return sda_line(); }
uint8_t port_i2c_scl_in(void) { return I.scl_m; }

/* ========================= Microwire model =============================== */
enum { W_START, W_OP, W_ADDR, W_READ, W_DATA, W_DONE };
static struct {
    uint8_t cs, sk, di, dout, ewen;
    int st, n, obit, busy;
    uint8_t op;
    uint32_t a, data, word;
    int pend;              /* 1 write 2 erase 3 eral 4 wral */
} W;
static int wbits(void) { return mp_cfg.org == 16 ? 16 : 8; }
static uint32_t mw_get(uint32_t wa)
{
    uint8_t *m = M(); uint32_t sz = SZ();
    if (wbits() == 16) return ((uint32_t)m[(wa * 2) % sz] << 8) | m[(wa * 2 + 1) % sz];
    return m[wa % sz];
}
static void mw_put(uint32_t wa, uint32_t v)
{
    uint8_t *m = M(); uint32_t sz = SZ();
    if (wbits() == 16) { m[(wa * 2) % sz] = (uint8_t)(v >> 8); m[(wa * 2 + 1) % sz] = (uint8_t)v; }
    else m[wa % sz] = (uint8_t)v;
}
void port_mw_begin(void) { memset(&W, 0, sizeof(W)); }
void port_mw_end(void) {}
void port_mw_cs(uint8_t l)
{
    if (l && !W.cs) { W.st = W_START; W.n = 0; }
    if (!l && W.cs) {
        if (W.pend && W.ewen) {
            uint32_t i, words = SZ() / (uint32_t)(wbits() / 8);
            if (W.pend == 1) mw_put(W.a, W.data);
            if (W.pend == 2) mw_put(W.a, 0xFFFF);
            if (W.pend == 3) for (i = 0; i < words; i++) mw_put(i, 0xFFFF);
            if (W.pend == 4) for (i = 0; i < words; i++) mw_put(i, W.data);
            W.busy = 3;
        }
        W.pend = 0;
    }
    W.cs = l;
}
void port_mw_sk(uint8_t l)
{
    int ab = mp_cfg.addrb;
    if (l && !W.sk && W.cs && !g_nochip) {
        switch (W.st) {
        case W_START: if (W.di) { W.st = W_OP; W.n = 0; W.op = 0; } break;
        case W_OP:
            W.op = (uint8_t)((W.op << 1) | W.di);
            if (++W.n == 2) { W.st = W_ADDR; W.n = 0; W.a = 0; }
            break;
        case W_ADDR:
            W.a = (W.a << 1) | W.di;
            if (++W.n == ab) {
                uint32_t top = W.a >> (ab - 2);
                W.n = 0; W.st = W_DONE;
                if (W.op == 2) { W.word = mw_get(W.a); W.obit = wbits(); W.dout = 0; W.st = W_READ; }
                else if (W.op == 1) { W.st = W_DATA; W.data = 0; }
                else if (W.op == 3) W.pend = 2;
                else if (top == 3) W.ewen = 1;
                else if (top == 0) W.ewen = 0;
                else if (top == 2) W.pend = 3;
                else if (top == 1) { W.st = W_DATA; W.data = 0; W.op = 0xF; }
            }
            break;
        case W_READ:
            if (W.obit == 0) { W.a++; W.word = mw_get(W.a); W.obit = wbits(); }
            W.obit--; W.dout = (uint8_t)((W.word >> W.obit) & 1);
            break;
        case W_DATA:
            W.data = (W.data << 1) | W.di;
            if (++W.n == wbits()) { W.pend = (W.op == 0xF) ? 4 : 1; W.st = W_DONE; }
            break;
        default: break;
        }
    }
    W.sk = l;
}
void port_mw_di(uint8_t l) { W.di = l ? 1 : 0; }
uint8_t port_mw_do(void)
{
    if (g_nochip || !W.cs) return 0;
    if (W.st == W_READ) return W.dout;
    if (W.st == W_START) { if (W.busy) { W.busy--; return 0; } return 1; }
    return 1;
}

/* ========================= parallel model ================================ */
static struct {
    uint32_t addr; uint8_t dout, dir, ce, oe, we, vpp, vcchi;
    int fstate, idmode, sdp, unlocked, s28;
    uint32_t pollA; int pollN; uint8_t pollD;
    uint8_t pulses[1 << 20];
} P;

static void par_cycle(uint32_t a, uint8_t d)   /* WE# rising with CE# low */
{
    uint8_t *m = M();
    uint32_t sz = SZ(), c1 = mp_cfg.cmd1, c2 = mp_cfg.cmd2;
    switch (mp_cfg.bus) {
    case MP_BUS_PAR_SRAM: m[a % sz] = d; break;
    case MP_BUS_PAR_EEPROM:
        /* SDP command decoder; with SDP off the bytes are also ordinary writes */
        {
            int cmd = 0;
            if (P.s28 == 0 && a == c1 && d == 0xAA) { P.s28 = 1; cmd = 1; }
            else if (P.s28 == 1 && a == c2 && d == 0x55) { P.s28 = 2; cmd = 1; }
            else if (P.s28 == 2 && a == c1 && d == 0xA0) { P.sdp = 1; P.unlocked = 1; P.s28 = 0; return; }
            else if (P.s28 == 2 && a == c1 && d == 0x80) { P.s28 = 3; cmd = 1; }
            else if (P.s28 == 3 && a == c1 && d == 0xAA) { P.s28 = 4; cmd = 1; }
            else if (P.s28 == 4 && a == c2 && d == 0x55) { P.s28 = 5; cmd = 1; }
            else if (P.s28 == 5 && a == c1 && d == 0x20) { P.sdp = 0; P.s28 = 0; return; }
            else P.s28 = (a == c1 && d == 0xAA) ? 1 : 0;
            if (cmd && P.sdp) return;                  /* protected: command bytes are not data */
        }
        if (P.sdp && !P.unlocked) return;              /* write ignored */
        m[a % sz] = d; P.pollA = a; P.pollD = d; P.pollN = 2;
        break;
    case MP_BUS_PAR_FLASH:
        if (d == 0xF0 && P.fstate != 3) { P.fstate = 0; P.idmode = 0; return; }
        switch (P.fstate) {
        case 0: if (a == c1 && d == 0xAA) P.fstate = 1; break;
        case 1: P.fstate = (a == c2 && d == 0x55) ? 2 : 0; break;
        case 2:
            P.fstate = 0;
            if (a == c1 && d == 0xA0) P.fstate = 3;
            else if (a == c1 && d == 0x80) P.fstate = 4;
            else if (a == c1 && d == 0x90) P.idmode = 1;
            break;
        case 3: m[a % sz] &= d; P.pollA = a; P.pollD = d; P.pollN = 2; P.fstate = 0; break;
        case 4: P.fstate = (a == c1 && d == 0xAA) ? 5 : 0; break;
        case 5: P.fstate = (a == c2 && d == 0x55) ? 6 : 0; break;
        case 6:
            P.fstate = 0;
            if (a == c1 && d == 0x10) { memset(m, 0xFF, sz); P.pollA = 0; P.pollD = 0xFF; P.pollN = 5; }
            else if (d == 0x30) {
                uint32_t s = mp_cfg.sector ? mp_cfg.sector : 4096, base = a - a % s;
                memset(m + base, 0xFF, s); P.pollA = base; P.pollD = 0xFF; P.pollN = 3;
            }
            break;
        }
        break;
    default: break;
    }
}
static void eprom_pulse(void)
{
    uint32_t a = P.addr % SZ();
    if (!P.vpp || !P.dir || P.oe) return;
    if (a < sizeof(P.pulses) && ++P.pulses[a] >= 1 + (a % 3)) { M()[a] &= P.dout; P.pulses[a] = 0; }
}

void port_par_begin(void) { if (getenv("MP_SIM_SDP") && !P.sdp) P.sdp = 1; }
void port_par_end(void) {}
void port_par_addr(uint32_t a) { P.addr = a; }
void port_par_data_dir(uint8_t out) { P.dir = out; }
void port_par_data_write(uint8_t d) { P.dout = d; }
uint8_t port_par_data_read(void)
{
    uint32_t a;
    uint8_t v;
    if (P.dir) return P.dout;
    if (!P.ce || !P.oe || g_nochip) return 0xFF;
    a = P.addr % SZ();
    if (mp_cfg.bus == MP_BUS_PAR_FLASH && P.idmode && a < 2)      /* SST39SF010/020/040 */
        return a == 0 ? 0xBF : (SZ() <= 131072 ? 0xB5 : SZ() <= 262144 ? 0xB6 : 0xB7);
    if (mp_cfg.bus == MP_BUS_PAR_EEPROM) P.unlocked = 0;
    v = M()[a];
    if (P.pollN && a == P.pollA % SZ()) { P.pollN--; return (uint8_t)((~P.pollD & 0x80) | (v & 0x7F)); }
    return v;
}
void port_par_ce(uint8_t on)
{
    if (!on) P.unlocked = 0;            /* SDP unlock only covers this page load */
    if (P.ce && !on && mp_cfg.bus == MP_BUS_PAR_EPROM && !(mp_cfg.flags & MP_F_PGM_ON_WE)) eprom_pulse();
    P.ce = on;
}
void port_par_oe(uint8_t on) { P.oe = on; }
void port_par_we(uint8_t on)
{
    if (P.we && !on && P.ce) {
        if (mp_cfg.bus == MP_BUS_PAR_EPROM) { if (mp_cfg.flags & MP_F_PGM_ON_WE) eprom_pulse(); }
        else if (P.dir) par_cycle(P.addr, P.dout);
    }
    P.we = on;
}
void port_vpp(uint8_t on) { P.vpp = on; }
void port_vcc_hi(uint8_t on) { P.vcchi = on; }

/* ------------------------------------------------------------------------ */
int main(void)
{
    port_init();
    mp_init();
    for (;;) {
        mp_task();
        sim_fill_rx(20);
    }
    return 0;
}
