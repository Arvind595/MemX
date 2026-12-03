/*
 * MemProg - port_stm32f411.c : STM32F411CEU6 "Black Pill" (WeAct), STM32CubeIDE / HAL
 * Host link: USB FS CDC (virtual COM port), 3.3 V logic, 5 V tolerant data inputs.
 *
 *  MCU pin      Signal                       Notes
 *  ----------   --------------------------   ------------------------------------------
 *  PB0..PB4     D0..D4   (data bus)          all FT (5 V tolerant)
 *  PB6, PB7     D5, D6                       PB5 is NOT 5 V tolerant -> used as output
 *  PB10         D7
 *  PA0..PA7     A0..A7   (direct)            outputs only
 *  PA8          CE#
 *  PA9          OE#
 *  PA10         WE# / PGM#
 *  PA15         SPI CS#  | Microwire CS (active high)
 *  PB13         SPI2 SCK | 595 SRCLK (pin 11) | MW CLK
 *  PB14         SPI2 MISO (SO)               | MW DO
 *  PB15         SPI2 MOSI (SI) | 595 SER (pin 14) | MW DI
 *  PB12         595 RCLK (pin 12)
 *  PB8 / PB9    SDA / SCL  (open drain, 4.7k pull-ups to chip VCC)
 *  PB5          VPP_EN (10k pull-down on the switch transistor base)
 *  PC13         on-board LED (active low)
 *  PA11/PA12    USB (do not use)   PA13/PA14 SWD
 *
 *  2x 74HC595 powered from 3.3 V (outputs drive 5 V TTL-level inputs fine):
 *    595 #1 Q0..Q7 = A8..A15, #2 Q0..Q3 = A16..A19, Q6 = VCC_HI, others spare
 *  /OE -> GND, /SRCLR -> 3.3 V
 *
 *  Integrate with CubeMX-generated code (see README_CUBEIDE.md):
 *    main.c          : port_init(); mp_init();  and  mp_task();  in the while(1)
 *    usbd_cdc_if.c   : port_usb_rx(Buf, *Len); at the top of CDC_Receive_FS()
 */
#include "main.h"
#include "usbd_cdc_if.h"
#include "mp_port.h"
#include "mp_protocol.h"
#include <string.h>

#ifndef MP_SKETCH_NAME
#define MP_SKETCH_NAME "MemProg_F411"
#endif

/* ---- pin helpers --------------------------------------------------------- */
#define DBUS_MASK    0x04DFu                  /* PB0-4, PB6, PB7, PB10 */
#define ABUS_MASK    0x00FFu                  /* PA0-7 */
#define PIN_CE       GPIO_PIN_8               /* GPIOA */
#define PIN_OE       GPIO_PIN_9
#define PIN_WE       GPIO_PIN_10
#define PIN_CS       GPIO_PIN_15
#define PIN_RCLK     GPIO_PIN_12              /* GPIOB */
#define PIN_SCK      GPIO_PIN_13
#define PIN_MISO     GPIO_PIN_14
#define PIN_MOSI     GPIO_PIN_15
#define PIN_SDA      GPIO_PIN_8
#define PIN_SCL      GPIO_PIN_9
#define PIN_VPP      GPIO_PIN_5
#define PIN_LED      GPIO_PIN_13              /* GPIOC */

#define SR_VCCHI_BIT 14

#define SET_A(p)   (GPIOA->BSRR = (p))
#define CLR_A(p)   (GPIOA->BSRR = (uint32_t)(p) << 16)
#define SET_B(p)   (GPIOB->BSRR = (p))
#define CLR_B(p)   (GPIOB->BSRR = (uint32_t)(p) << 16)

static uint32_t s_moder_mask, s_moder_out;   /* data bus MODER bits */
static uint16_t sr_shadow = 0xFFFF;          /* force first latch */
static uint16_t sr_value;
static uint32_t s_cyc_per_us = 96;

/* ---- identity ---------------------------------------------------------- */
uint8_t     port_board_id(void)   { return MP_BOARD_F411; }
const char *port_board_name(void) { return "STM32F411 Black Pill (" MP_SKETCH_NAME ")"; }
uint16_t    port_logic_mv(void)   { return 3300; }
uint16_t    port_caps_extra(void)
{
#if MP_ENABLE_PAR
    return MP_CAP_VPP | MP_CAP_VCC_HI | MP_CAP_PROBE;
#else
    return 0;
#endif
}

/* ---- timing (DWT cycle counter) ---------------------------------------- */
static void dwt_init(void)
{
    CoreDebug->DEMCR |= CoreDebug_DEMCR_TRCENA_Msk;
    DWT->CYCCNT = 0;
    DWT->CTRL |= DWT_CTRL_CYCCNTENA_Msk;
    s_cyc_per_us = SystemCoreClock / 1000000u;
    if (!s_cyc_per_us) s_cyc_per_us = 16;
}
uint32_t port_millis(void) { return HAL_GetTick(); }
uint32_t port_micros(void)
{
    static uint32_t last;
    static uint64_t total;
    uint32_t c = DWT->CYCCNT;
    total += (uint32_t)(c - last);
    last = c;
    return (uint32_t)(total / s_cyc_per_us);
}
void port_delay_us(uint16_t us)
{
    uint32_t start = DWT->CYCCNT, n = (uint32_t)us * s_cyc_per_us;
    while ((uint32_t)(DWT->CYCCNT - start) < n) { }
}
void port_delay_ns(uint16_t ns)
{
    uint32_t start = DWT->CYCCNT, n = ((uint32_t)ns * s_cyc_per_us + 999u) / 1000u;
    while ((uint32_t)(DWT->CYCCNT - start) < n) { }
}
void port_led(uint8_t on) { HAL_GPIO_WritePin(GPIOC, PIN_LED, on ? GPIO_PIN_RESET : GPIO_PIN_SET); }

/* ---- USB CDC host link -------------------------------------------------- */
#define RXRING 8192u                          /* power of two */
static volatile uint8_t  rx_ring[RXRING];
static volatile uint32_t rx_head, rx_tail;
static uint8_t  tx_buf[2][MP_MAX_DATA + 32];  /* double buffer: one may be on the wire */
static uint16_t tx_n;
static uint8_t  tx_sel;

/* called from CDC_Receive_FS() (USB interrupt) */
void port_usb_rx(const uint8_t *buf, uint32_t len)
{
    while (len--) {
        uint32_t next = (rx_head + 1u) & (RXRING - 1u);
        if (next == rx_tail) break;           /* overflow: host violated request/response */
        rx_ring[rx_head] = *buf++;
        rx_head = next;
    }
}

int port_host_read(void)
{
    uint8_t b;
    if (rx_tail == rx_head) return -1;
    b = rx_ring[rx_tail];
    rx_tail = (rx_tail + 1u) & (RXRING - 1u);
    return b;
}

void port_host_flush(void)
{
    uint32_t t0;
    if (!tx_n) return;
    t0 = HAL_GetTick();
    /* USBD_BUSY means the other buffer is still being sent */
    while (CDC_Transmit_FS(tx_buf[tx_sel], tx_n) == USBD_BUSY) {
        if (HAL_GetTick() - t0 > 200) break;  /* port not open: drop */
    }
    tx_sel ^= 1;
    tx_n = 0;
}

void port_host_write(const uint8_t *b, uint16_t n)
{
    while (n) {
        uint16_t room = (uint16_t)(sizeof(tx_buf[0]) - tx_n), c = n < room ? n : room;
        memcpy(&tx_buf[tx_sel][tx_n], b, c);
        tx_n += c; b += c; n -= c;
        if (tx_n == sizeof(tx_buf[0])) port_host_flush();
    }
}

/* ---- SPI2 (registers, shared by 595 chain and SPI memories) ------------- */
static void spi2_pins_af(void)
{
    GPIO_InitTypeDef g = {0};
    g.Pin = PIN_SCK | PIN_MOSI | PIN_MISO;
    g.Mode = GPIO_MODE_AF_PP;
    g.Pull = GPIO_NOPULL;
    g.Speed = GPIO_SPEED_FREQ_VERY_HIGH;
    g.Alternate = GPIO_AF5_SPI2;
    HAL_GPIO_Init(GPIOB, &g);
}

static void spi2_set(uint32_t khz)
{
    /* APB1 = 48 MHz: BR=0 -> /2 (24 MHz) ... BR=7 -> /256 */
    uint32_t pclk = HAL_RCC_GetPCLK1Freq() / 1000u, br = 0;
    while (br < 7 && (pclk >> (br + 1)) > khz) br++;
    while (SPI2->SR & SPI_SR_BSY) { }
    SPI2->CR1 = 0;
    SPI2->CR1 = SPI_CR1_MSTR | SPI_CR1_SSM | SPI_CR1_SSI | (br << SPI_CR1_BR_Pos);
    SPI2->CR1 |= SPI_CR1_SPE;
}

static inline uint8_t spi2_xfer(uint8_t b)
{
    while (!(SPI2->SR & SPI_SR_TXE)) { }
    *(volatile uint8_t *)&SPI2->DR = b;
    while (!(SPI2->SR & SPI_SR_RXNE)) { }
    return *(volatile uint8_t *)&SPI2->DR;
}

static uint32_t s_spi_khz = 12000;
static uint8_t  s_spi_mode_595;              /* SPI2 currently clocked for the 595s */

static void sr_latch(uint16_t v)
{
    if (v == sr_shadow) return;
    if (!s_spi_mode_595) { spi2_set(12000); s_spi_mode_595 = 1; }
    spi2_xfer((uint8_t)(v >> 8));
    spi2_xfer((uint8_t)v);
    while (SPI2->SR & SPI_SR_BSY) { }
    SET_B(PIN_RCLK);
    __NOP(); __NOP(); __NOP(); __NOP();
    CLR_B(PIN_RCLK);
    sr_shadow = v;
}

/* ---- system ------------------------------------------------------------- */
void port_init(void)
{
    GPIO_InitTypeDef g = {0};
    uint32_t i;
    __HAL_RCC_GPIOA_CLK_ENABLE();
    __HAL_RCC_GPIOB_CLK_ENABLE();
    __HAL_RCC_GPIOC_CLK_ENABLE();
    __HAL_RCC_SPI2_CLK_ENABLE();
    dwt_init();

    /* idle levels before switching pins to outputs */
    GPIOA->BSRR = PIN_CE | PIN_OE | PIN_WE | PIN_CS | ((uint32_t)ABUS_MASK << 16);
    GPIOB->BSRR = ((uint32_t)(PIN_VPP | PIN_RCLK) << 16) | PIN_SDA | PIN_SCL;
    GPIOC->BSRR = PIN_LED;

    g.Mode = GPIO_MODE_OUTPUT_PP; g.Pull = GPIO_NOPULL; g.Speed = GPIO_SPEED_FREQ_VERY_HIGH;
    g.Pin = ABUS_MASK | PIN_CE | PIN_OE | PIN_WE | PIN_CS;
    HAL_GPIO_Init(GPIOA, &g);
    g.Pin = PIN_VPP | PIN_RCLK;
    HAL_GPIO_Init(GPIOB, &g);
    g.Pin = PIN_LED; g.Speed = GPIO_SPEED_FREQ_LOW;
    HAL_GPIO_Init(GPIOC, &g);

    g.Mode = GPIO_MODE_OUTPUT_OD; g.Pull = GPIO_PULLUP; g.Speed = GPIO_SPEED_FREQ_HIGH;
    g.Pin = PIN_SDA | PIN_SCL;
    HAL_GPIO_Init(GPIOB, &g);

    g.Mode = GPIO_MODE_INPUT; g.Pull = GPIO_NOPULL; g.Speed = GPIO_SPEED_FREQ_VERY_HIGH;
    g.Pin = DBUS_MASK;
    HAL_GPIO_Init(GPIOB, &g);

    s_moder_mask = 0; s_moder_out = 0;
    for (i = 0; i < 16; i++) {
        if (DBUS_MASK & (1u << i)) {
            s_moder_mask |= 3u << (2 * i);
            s_moder_out  |= 1u << (2 * i);
        }
    }

    spi2_pins_af();
    s_spi_mode_595 = 0;
    sr_shadow = 0xFFFF;
    sr_value = 0;
    sr_latch(0);                               /* 595 power-up state is random */
}

void port_idle(void)
{
    GPIOA->BSRR = PIN_CE | PIN_OE | PIN_WE | PIN_CS | ((uint32_t)ABUS_MASK << 16);
    CLR_B(PIN_VPP);
    SET_B(PIN_SDA | PIN_SCL);
    GPIOB->MODER &= ~s_moder_mask;             /* data bus -> input */
    spi2_pins_af();
    sr_value = 0;
    sr_latch(0);
    port_led(0);
}

/* ---- SPI ---------------------------------------------------------------- */
#if MP_ENABLE_SPI
void port_spi_begin(uint16_t khz)
{
    SET_A(PIN_CS);
    spi2_pins_af();
    s_spi_khz = khz ? khz : 1000;
    spi2_set(s_spi_khz);
    s_spi_mode_595 = 0;
}
void port_spi_end(void) { SET_A(PIN_CS); }
void port_spi_cs(uint8_t active)
{
    if (active) {
        if (s_spi_mode_595) { spi2_set(s_spi_khz); s_spi_mode_595 = 0; }
        CLR_A(PIN_CS);
    } else {
        while (SPI2->SR & SPI_SR_BSY) { }
        SET_A(PIN_CS);
    }
}
uint8_t port_spi_xfer(uint8_t b) { return spi2_xfer(b); }
#endif

/* ---- Microwire ------------------------------------------------------------ */
#if MP_ENABLE_MW
void port_mw_begin(void)
{
    GPIO_InitTypeDef g = {0};
    while (SPI2->SR & SPI_SR_BSY) { }
    SPI2->CR1 &= ~SPI_CR1_SPE;
    s_spi_mode_595 = 0;
    CLR_A(PIN_CS);                             /* CS active HIGH: deselect */
    CLR_B(PIN_SCK | PIN_MOSI);
    g.Mode = GPIO_MODE_OUTPUT_PP; g.Pull = GPIO_NOPULL; g.Speed = GPIO_SPEED_FREQ_HIGH;
    g.Pin = PIN_SCK | PIN_MOSI;
    HAL_GPIO_Init(GPIOB, &g);
    g.Mode = GPIO_MODE_INPUT; g.Pull = GPIO_PULLDOWN;
    g.Pin = PIN_MISO;
    HAL_GPIO_Init(GPIOB, &g);
}
void port_mw_end(void) { CLR_A(PIN_CS); spi2_pins_af(); }
void port_mw_cs(uint8_t l) { if (l) SET_A(PIN_CS); else CLR_A(PIN_CS); }
void port_mw_sk(uint8_t l) { if (l) SET_B(PIN_SCK); else CLR_B(PIN_SCK); }
void port_mw_di(uint8_t l) { if (l) SET_B(PIN_MOSI); else CLR_B(PIN_MOSI); }
uint8_t port_mw_do(void) { return (GPIOB->IDR & PIN_MISO) ? 1 : 0; }
#endif

/* ---- I2C ----------------------------------------------------------------- */
#if MP_ENABLE_I2C
void port_i2c_begin(void) { SET_B(PIN_SDA | PIN_SCL); }
void port_i2c_end(void)   { SET_B(PIN_SDA | PIN_SCL); }
void port_i2c_sda(uint8_t l) { if (l) SET_B(PIN_SDA); else CLR_B(PIN_SDA); }
void port_i2c_scl(uint8_t l) { if (l) SET_B(PIN_SCL); else CLR_B(PIN_SCL); }
uint8_t port_i2c_sda_in(void) { return (GPIOB->IDR & PIN_SDA) ? 1 : 0; }
uint8_t port_i2c_scl_in(void) { return (GPIOB->IDR & PIN_SCL) ? 1 : 0; }
#endif

/* ---- parallel ------------------------------------------------------------- */
#if MP_ENABLE_PAR
void port_par_begin(void)
{
    GPIOA->BSRR = PIN_CE | PIN_OE | PIN_WE;
    CLR_B(PIN_VPP);
    GPIOB->MODER &= ~s_moder_mask;
    spi2_pins_af();
    s_spi_mode_595 = 0;
    sr_value = 0;
    sr_shadow = 0xFFFF;
    sr_latch(0);
}
void port_par_end(void)
{
    GPIOA->BSRR = PIN_CE | PIN_OE | PIN_WE | ((uint32_t)ABUS_MASK << 16);
    CLR_B(PIN_VPP);
    GPIOB->MODER &= ~s_moder_mask;
    sr_value = 0;
    sr_latch(0);
}
void port_par_addr(uint32_t a)
{
    GPIOA->BSRR = (a & ABUS_MASK) | ((~a & ABUS_MASK) << 16);
    sr_value = (uint16_t)((sr_value & 0xF000u) | ((a >> 8) & 0x0FFFu));
    sr_latch(sr_value);                        /* only shifts when A8+ changed */
}
void port_par_data_dir(uint8_t out)
{
    uint32_t m = GPIOB->MODER & ~s_moder_mask;
    GPIOB->MODER = out ? (m | s_moder_out) : m;
}
void port_par_data_write(uint8_t d)
{
    uint32_t v = (uint32_t)(d & 0x1Fu) | ((uint32_t)(d & 0x60u) << 1) | ((uint32_t)(d & 0x80u) << 3);
    GPIOB->BSRR = v | ((~v & DBUS_MASK) << 16);
}
uint8_t port_par_data_read(void)
{
    uint32_t r = GPIOB->IDR;
    return (uint8_t)((r & 0x1Fu) | ((r >> 1) & 0x60u) | ((r >> 3) & 0x80u));
}
void port_par_ce(uint8_t a) { if (a) CLR_A(PIN_CE); else SET_A(PIN_CE); }
void port_par_oe(uint8_t a) { if (a) CLR_A(PIN_OE); else SET_A(PIN_OE); }
void port_par_we(uint8_t a) { if (a) CLR_A(PIN_WE); else SET_A(PIN_WE); }
void port_vpp(uint8_t on)   { if (on) SET_B(PIN_VPP); else CLR_B(PIN_VPP); }
void port_vcc_hi(uint8_t on)
{
    if (on) sr_value |= (uint16_t)(1u << SR_VCCHI_BIT); else sr_value &= (uint16_t)~(1u << SR_VCCHI_BIT);
    sr_latch(sr_value);
}
#endif
