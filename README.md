# MemProg: universal memory programmer (Arduino / STM32 + local webapp)

Read, write, erase, verify and **health-check** serial and parallel memory chips. A browser app runs
locally and talks to a small Arduino or STM32 board over USB.

```
webapp/index.html ──Web Serial──┐                ┌── SPI ──── 25xxx flash / EEPROM / FRAM
       (Chrome/Edge)            ├── USB ──► MCU ─┼── I2C ──── 24Cxx EEPROM / FRAM
 any browser ──WebSocket──► bridge/memprog_bridge.py ┘ ├── µWire ── 93Cxx EEPROM
 scripts ──► tools/memprog_cli.py ─────────────────┘   └── parallel (3×74HC595) ── 28C, 29F/39SF,
                                                            27C EPROM, SRAM, NVSRAM, parallel FRAM
```

## Quick start

1. **Try it with no hardware.** Open `webapp/index.html` in Chrome or Edge, pick **Simulator**,
   press Connect, and try Read, the viewer, Health check and Export. To see a failure report, set a
   fault in Tools › Simulator.
2. **Arduino Uno/Nano.** Open `firmware/arduino/MemProg_All/MemProg_All.ino`, select board *Arduino
   Uno*, upload, and wire it as in `docs/HARDWARE.md`. In the webapp choose **Web Serial**, set 1000000
   baud and Connect.
3. **STM32F411 Black Pill.** Follow `firmware/stm32/MemProg_F411/README_CUBEIDE.md` (STM32CubeIDE or
   `make`). It enumerates as a USB COM port; the baud setting doesn't matter.
4. **Firefox / Safari / phone on your LAN.** Run `pip install pyserial websockets`, then
   `python3 bridge/memprog_bridge.py --open` (add `--lan` for other devices), and choose **Python bridge**.

## Firmware: one sketch per interface, or all in one

| Sketch / project | Interfaces | Board | Flash / RAM |
|---|---|---|---|
| `arduino/MemProg_All` | SPI, I2C, Microwire, Parallel | Uno / Nano | 14.3 KB / 713 B |
| `arduino/MemProg_SPI` | SPI flash, EEPROM, FRAM | Uno / Nano | 7.6 KB |
| `arduino/MemProg_I2C` | I2C EEPROM, FRAM | Uno / Nano | 7.4 KB |
| `arduino/MemProg_Microwire` | 93Cxx | Uno / Nano | 7.4 KB |
| `arduino/MemProg_Parallel` | 28C / 29F / 39SF / 27C / SRAM | Uno / Nano + 3×595 | 9.5 KB |
| `arduino/MemProg_Generic` | all | **any Arduino-core MCU**: Mega 2560, Pico, ESP32… (edit the pin table) | 15.4 KB |
| `stm32/MemProg_F411` | all (toggle in `mp_build_config.h`) | STM32F411 Black Pill, HAL / CubeIDE | 24 KB |

Every build speaks the same protocol. The webapp reads the board's capabilities and greys out chips
the flashed sketch cannot drive. Each sketch contains:

* `mp_build_config.h`: which interfaces are compiled in.
* `port_*.cpp`: the **only MCU-specific file** (pins, timing, USB/UART). To change MCU you replace
  this file; see `docs/PORTING.md` and `firmware/ports/port_template.c`.
* `drv_spi.c`, `drv_i2c.c`, `drv_mw.c`, `drv_par.c`: one driver per memory interface.
* `mp_core.c`: the protocol engine.

The canonical sources live in `firmware/common` and `firmware/ports`. After editing them, run
`python3 tools/sync_firmware.py` to refresh all sketches and the STM32 project.

## Chip support (178 parts in `webapp/chipdb.js`)

| Family | Examples | Operations |
|---|---|---|
| SPI NOR flash | W25X/W25Q (to 512 Mbit, 4-byte addressing), MX25L, GD25Q, IS25LP, S25FL, AT25SF, M25P, N25Q/MT25Q, EN25Q, P25Q, BY25Q, SST25VF, SST26VF | JEDEC ID, SFDP, read, page program, 4K/32K/64K/chip erase, status registers, unprotect |
| SPI EEPROM | 25LC/25AA010…1024, M95080…M95M02, AT25010…AT25M01 | read, page write, erase (C7h or 0xFF fill) |
| SPI FRAM | FM25L04B…FM25V10, MB85RS | read, write (no polling) |
| I2C EEPROM | 24C01…24C512, 24LC1025, 24M01, AT24C1024, M24M02 | scan, read, page write with ACK polling, block bits |
| I2C FRAM | FM24C04B…FM24V10, MB85RC256V | read, write |
| Microwire | 93C46/56/66/76/86, x8 and x16 | read, write, ERAL |
| Parallel EEPROM | AT28C16/64B/256/010, AT29C256/010A/020/040A | page write, DQ7 polling, SDP enable/disable/protected write |
| Parallel flash | SST39SF010A/020A/040, SST39VF, AM29F010B/040B, MX29F040, M29F, AT49F040 | software ID, byte program, sector/chip erase |
| EPROM | 2716/2732 (read), 27C64…27C801 | read, blank check, quick-pulse program with VPP |
| SRAM / NVSRAM / FRAM | 6116, 6264, 62256, 628128, AS6C4008, DS1225/DS1230, FM1608, FM18W08 | read, write, March C- test |

You can add your own chips with **Custom chip…** in the webapp (stored in the browser), or permanently
in `tools/gen_chipdb.py` (then run it).

## Webapp features

* **Connection:** Web Serial (Chrome/Edge/Opera), the Python bridge (any browser, LAN), or the
  built-in simulator with injectable faults.
* **Viewer:**
  * Display as hex, binary, octal, decimal (signed or unsigned) or ASCII.
  * Group by 4-bit, 1, 2, 4 or 8 bytes, little or big endian.
  * 8–64 bytes per row; addresses as hex, decimal or **row:column**.
  * Virtual scrolling handles 64 MB images.
  * Inline editing, undo/redo, selection, copy/paste.
  * Edited bytes are highlighted, as are bytes that differ from the last device read.
  * Data inspector (u8…u64, float, double, bits you can click to toggle), bookmarks, fill/patterns.
* **Find:** hex with `??` and nibble `4?` wildcards, ASCII or UTF-16 text (optionally ignoring case),
  decimal byte lists, 8/16/32/64-bit integers (LE/BE), bit patterns (`1010xxxx`) and regex. It offers
  next/previous (F3), find all with a jump list and highlights, a limit to the selection, and alignment.
  Pattern tools find **runs** (fill areas) and extract **strings**.
* **Device operations:** read, write (with erase-before, verify-after, skipping blank blocks, writing
  only changed blocks, and read-modify-write for partial flash sectors), verify, erase (chip or range),
  blank check, auto-detect (JEDEC + SFDP, I2C scan, parallel software ID).
* **Memory map:** a tile per sector or block (blank / zero / data density / edited / ≠ device), with
  tooltips, click-to-jump and a byte-value heat strip.
* **Health check:**
  * *Quick* writes nothing. It covers ID/ACK, read stability (flaky contacts, weak cells), data-line
    activity, address-line aliasing and status registers.
  * *Standard* backs up a sector, runs pattern tests (55/AA/00/FF/walking 1s/walking 0s/address) and a
    write-based address-line test, compares program and erase times with the datasheet, then restores
    the sector.
  * *Full* runs whole-chip erase/pattern/inverse tests and a March C- test for SRAM, with backup and
    restore.
  * The result is a PASS/CHECK/FAIL verdict with a score, a per-data-line error map, timing bars and a
    bad-address list, exportable as HTML and JSON.
* **Export:** the whole chip, a selection or a range as **Excel .xlsx** (dump, sector map and info
  sheets), **CSV** (Excel-safe), **text** or **PDF**, in the format and grouping you choose. Images
  save as .bin, Intel HEX or S-record; .bin/.hex/.s19/.s28/.s37 load by drag-and-drop.
* **Wiring:** a drawn pinout for the selected chip and board (Uno+595, Black Pill, Mega) with a
  per-pin table, voltage warnings and printing.
* **Compare:** buffer vs last read, a file, or a fresh chip read, as a list of difference ranges with
  CSV export.
* **Tools:**
  * Checksums (CRC32/CRC16/sums/SHA-256, compared with the device CRC).
  * SPI status register editor and unprotect, SPI command console, SFDP reader.
  * 28C SDP control, I2C scanner.
  * Parallel bus probe with address/data line walking, VPP module test.
  * **Production mode** for programming many chips with pass/fail sounds.
  * Even/odd split, interleave and byte swap.

Keyboard: Ctrl+F find · F3 / Shift+F3 next/previous · Ctrl+L go to · Ctrl+Z/Y undo/redo · Ctrl+O open ·
Ctrl+S save image · Ctrl+E export · Ctrl+B bookmark · Alt+R/W/V/E/B/H read/write/verify/erase/blank/health ·
Esc cancels a running operation · Tab switches hex↔ASCII · Enter edits a value in the current format.

## Command line

```
pip install pyserial
python3 tools/memprog_cli.py ports
python3 tools/memprog_cli.py -p COM5 -c W25Q64 detect
python3 tools/memprog_cli.py -p /dev/ttyUSB0 -c AT28C256 write rom.bin --verify
python3 tools/memprog_cli.py -p /dev/ttyACM0 -c 24C256 read dump.bin
```

## Tests

| Test | What it covers |
|---|---|
| `make -C firmware/sim && python3 tests/test_sim.py` | the real C firmware core against virtual chips modelled at pin level (SPI, I2C bit-bang, Microwire, 28C SDP, JEDEC flash, EPROM quick-pulse): 51 checks |
| `python3 tests/webapp_e2e.py` | headless Chrome over the whole webapp with the built-in simulator: formats, find, write/verify, SDP, health check with injected faults, xlsx/csv/txt/pdf export: 40 checks |
| `python3 tests/bridge_e2e.py` | browser → WebSocket bridge → C firmware core, write+verify+health for 8 chip families |
| `tests/arduino_compile_check.sh <ArduinoCore-avr>` | compiles every sketch with avr-gcc |
| `make -C firmware/stm32/MemProg_F411` | builds the STM32 firmware |

## Layout

```
webapp/            index.html (built), chipdb.js, src/ (edit these, then tools/build_webapp.py)
firmware/common/   protocol core + interface drivers (shared)
firmware/ports/    port_avr_uno.cpp, port_stm32f411.c, port_arduino_generic.cpp, port_template.c
firmware/arduino/  ready-to-open sketches (generated by tools/sync_firmware.py)
firmware/stm32/    STM32CubeIDE / make project for the Black Pill
firmware/sim/      PC build of the firmware with virtual chips
bridge/            WebSocket ↔ serial bridge + HTTP server
tools/             CLI, chip database generator, firmware sync, webapp builder
docs/              HARDWARE.md (wiring, VPP module), PROTOCOL.md, PORTING.md
```

The STM32 HAL, CMSIS and USB device library are © STMicroelectronics / Arm, under the licenses
included in their folders.
