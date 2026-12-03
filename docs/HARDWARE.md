# MemProg hardware guide

One programmer, many sockets. Wire only the interfaces you need; the firmware sketch you flash
reports which drivers it contains and the webapp greys out the rest. The **Wiring** tab in the
webapp draws the exact pin-to-pin map for the selected chip and board. These tables are the
reference behind it.

> Always: 100 nF ceramic capacitor across the chip's VCC/GND pins, and only **one chip** in the
> programmer at a time. The serial and parallel sockets share MCU pins. Insert or remove chips while the
> programmer is idle (the status dot is not blinking).

## 1. Arduino Uno / Nano / Pro Mini (5 V, ATmega328P) + 3× 74HC595

| Arduino | Signal | Notes |
|---|---|---|
| D0 / D1 | USB serial | host link, 1 000 000 baud |
| D2–D7 | D0–D5 (data bus) | |
| D8, D9 | D6, D7 | |
| D10 | 595 RCLK (pin 12 of all three) | latch |
| D11 (MOSI) | 595 #1 SER (pin 14) · SPI SI · Microwire DI | |
| D12 (MISO) | SPI SO · Microwire DO | |
| D13 (SCK) | 595 SRCLK (pin 11 of all three) · SPI SCK · Microwire CLK | |
| A0 | SPI CS# · Microwire CS (active high) | |
| A1 | OE# | |
| A2 | WE# / PGM# | |
| A3 | VPP_EN | **10 kΩ pull-down** to GND on the switch transistor base |
| A4 / A5 | I2C SDA / SCL | 4.7 kΩ pull-ups to the chip VCC |

74HC595 chain: #1 QH′ (pin 9) → #2 SER (pin 14), #2 QH′ → #3 SER. On all three, /OE (13) goes to GND
and /SRCLR (10) to 5 V. Pin 16 goes to 5 V, pin 8 to GND, with a 100 nF cap each.

| 595 | QA (15) | QB (1) | QC (2) | QD (3) | QE (4) | QF (5) | QG (6) | QH (7) |
|---|---|---|---|---|---|---|---|---|
| #1 | A0 | A1 | A2 | A3 | A4 | A5 | A6 | A7 |
| #2 | A8 | A9 | A10 | A11 | A12 | A13 | A14 | A15 |
| #3 | A16 | A17 | A18 | A19 | **CE#** | VCC_HI | – | – |

The Uno is a 5 V board, so 3.3 V-only chips (W25Qxx, MX25L, SST39VF, most FRAM) need a level shifter
on CS/SI/SCK and a 3.3 V supply. A TXS0108E or 74LVC245 board works for this. The webapp shows a red
warning when you select such a chip while an Uno is connected.

The `MemProg_SPI`, `MemProg_I2C` and `MemProg_Microwire` sketches need none of the 595s. They use the
same pins, so one adapter board works with every sketch.

## 2. STM32F411CEU6 "Black Pill" (3.3 V, USB-C) + 2× 74HC595

| MCU | Signal | | MCU | Signal |
|---|---|---|---|---|
| PB0 PB1 PB2 PB3 PB4 | D0 D1 D2 D3 D4 | | PA0–PA7 | A0–A7 |
| PB6 PB7 PB10 | D5 D6 D7 | | 595 #1 QA–QH | A8–A15 |
| PA8 | CE# | | 595 #2 QA–QD | A16–A19 |
| PA9 | OE# | | 595 #2 QG | VCC_HI |
| PA10 | WE# / PGM# | | PB12 | 595 RCLK |
| PA15 | SPI CS# / Microwire CS | | PB13 | SPI SCK / 595 SRCLK / MW CLK |
| PB14 | SPI SO / MW DO | | PB15 | SPI SI / 595 SER / MW DI |
| PB8 | I2C SDA | | PB9 | I2C SCL |
| PB5 | VPP_EN (10 kΩ pull-down) | | PC13 | on-board LED |

* The data bus pins are 5 V tolerant (FT). PA0 and PB5 are the only pins on this package that are **not** 5 V
  tolerant, so they are used as outputs only. Parallel 5 V chips (28C256, 27C256, 62256, SST39SF040)
  connect directly: 3.3 V outputs exceed their TTL-level V<sub>IH</sub> of 2.0–2.2 V.
* Power the two 74HC595s from **3.3 V**.
* Serial chips: run them at 3.3 V on this board. 25xx/24xx parts work from 1.8–5.5 V. W25Q flash is 3.3 V
  only.
* PB2 is BOOT1 and has a 10 kΩ pull-down on the WeAct board. Chips drive it without trouble.

## 3. Arduino Mega 2560 and other boards (`MemProg_Generic` sketch)

`port_arduino_generic.cpp` uses only `pinMode/digitalWrite/SPI` and has a **pin table** at the top:

* **Mega 2560 preset:** D0–D7 on pins 22–29, A0–A19 on pins 30–49 (no 595 needed), CE# 2, OE# 3,
  WE# 4, VPP_EN 5, VCC_HI 6, SPI on 50–53, I2C on 20/21.
* **RP2040 Pico preset:** 595 chain on SPI0. The Pico is 3.3 V, so use 3.3 V memories or level shifters.
* For any other board, edit the numbers and compile. The webapp reports the board as "Custom".

## 4. Sockets

| Chips | Package | Pin 1 → 8 |
|---|---|---|
| 25xxx SPI flash / EEPROM / FRAM | SOIC-8 / DIP-8 | CS#, SO, WP#, GND, SI, SCK, HOLD#, VCC |
| 24Cxx I2C EEPROM / FRAM | SOIC-8 / DIP-8 | A0, A1, A2, GND, SDA, SCL, WP, VCC |
| 93Cxx Microwire | SOIC-8 / DIP-8 | CS, CLK, DI, DO, GND, ORG, NC, VCC |

Tie WP#/HOLD# high, A0–A2 and WP low, and ORG to VCC (x16) or GND (x8). For SOIC chips, a cheap
SOIC-8 → DIP-8 adapter or a test clip works. When you use a clip on a soldered chip, the rest of the
board may draw power or drive the bus, so remove the chip if reads are unstable. The health check's
*Read stability* test shows this.

Parallel sockets: a 32-pin ZIF socket covers 24, 28 and 32-pin DIP chips when aligned at the **bottom**
(pin 16/14/12 = GND row). The pin functions differ between families: 27C256 pin 1 is VPP, while
28C256 pin 1 is A14. Use jumpers for pin 1, pin 22/24 (OE#/VPP) and pins 30/31, and follow the
Wiring tab for the chip.

## 5. EPROM programming: VPP and VCC_HI modules

Reading EPROMs needs nothing extra. Programming 27C64…27C801 needs **VPP = 12.75 V** (check the
datasheet; some parts need 12.5 V or 13 V). For best margin, also raise **VCC to 6.25 V** during
programming (Intel quick-pulse algorithm). Many CMOS EPROMs also program at VCC = 5 V, so the VCC_HI
module is optional: without it the VCC_HI signal simply does nothing.

### VPP switch

```
 5 V ──► MT3608 boost (trim to 12.75 V with a meter) ──┬────────────── S
                                                        │            P-MOSFET  (|VGS| max ≥ 20 V:
                                                     10 kΩ (G-S)    G           IRF9Z24N, NDP6020P)
                                                        │            │
                                                        └────────────┤
                                                                     │ collector
 VPP_EN (MCU) ──1 kΩ──► base  NPN 2N3904 / BC547                     │
                10 kΩ base→GND (keeps VPP off during reset)          │
                        emitter → GND                                D
                                                                     │
                                                     4.7 kΩ to GND ──┤ (bleeder: fast switch-off)
                                                                     │
                                                        1N5819 ──►───┼──► socket VPP pin
 5 V (chip VCC) ───────────────────────────────────────1N5819 ──►───┘     (≈4.7 V idle, ≈12.5 V on)
```

* Diode losses are about 0.25 V. Trim the boost converter so the **socket pin** reads 12.75 V, using
  Tools › *VPP / VCC module test* with **no chip inserted**.
* VPP_EN must be pulled down so the switch stays off while the MCU boots. The Uno bootloader runs
  for 1–2 s with all pins floating.

### VCC_HI (optional)

Build the same P-MOSFET switch fed from an LM317 set to 6.25 V. Diode-OR its output with the 5 V rail
into the socket VCC. The Uno drives it from 595 #3 QF and the Black Pill from 595 #2 QG.

While VCC is high, the chip's outputs swing up to about 6 V during program-verify:
* **Uno:** put 470 Ω–1 kΩ series resistors in D0–D7 so the ATmega clamp diodes see under 1 mA.
* **Black Pill:** the FT pins accept up to V<sub>DD</sub>+4 V, so no resistors are needed.

### OE#/VPP adapter (27C512, 27C801)

These chips share OE# and VPP on one pin:

```
 OE# (MCU) ──4.7 kΩ──┬──► chip OE#/VPP pin ◄──1N5819──◄── VPP switch output (no 5 V diode here)
                     └──BAT85──► +5 V   (clamps the MCU side when VPP is on)
```
The firmware raises OE# (high) before each VPP pulse and lowers it for verify (flag `OE_VPP`).

### Supported EPROM algorithms

| Chip | Program pulse on | VPP pin |
|---|---|---|
| 27C64, 27C128, 27C010, 27C020 | PGM# (= WE# signal) | pin 1 |
| 27C256, 27C040 | CE# | pin 1 |
| 27C512, 27C801 | CE# | OE#/VPP (adapter) |
| 2716, 2732 | read only (they need 25 V / 21 V) | |

The algorithm is Intel quick-pulse: 100 µs pulses, up to 25 per byte, with a verify after each pulse.
Erased bytes (0xFF) are skipped. UV-erase used chips for 15–20 min and confirm with **Blank check**.

## 6. Parts list (Uno build)

| Qty | Part |
|---|---|
| 1 | Arduino Uno or Nano (CH340 clones are fine at 1 Mbaud) |
| 3 | 74HC595 (+3× 100 nF) |
| 1 | 32-pin ZIF socket, 8-pin DIP sockets / SOIC-8 adapters |
| 2 | 4.7 kΩ (I2C pull-ups) |
| 1 | TXS0108E level shifter (only for 3.3 V chips on the Uno) |
| EPROM only | MT3608 boost, LM317, P-MOSFET ×2, 2N3904 ×2, 1N5819 ×4, resistors |

## 7. Safety checklist before the first chip

1. Flash the sketch, connect the webapp and confirm the badge shows your board.
2. Tools › **Parallel bus probe** › *Walk address lines* / *Walk data lines*: check every line with an
   LED+1 kΩ or a meter.
3. Tools › **VPP test** (EPROM builds only): measure VPP at the socket with no chip inserted.
4. Insert a chip you don't care about and run **Health check › Quick**, then **Standard**.
