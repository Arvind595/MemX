# Porting MemProg to another microcontroller

The firmware is split so that **one file** knows about the MCU:

```
mp_core.c          protocol engine            ┐
drv_spi.c          SPI flash/EEPROM/FRAM      │ identical in every build:
drv_i2c.c          I2C EEPROM/FRAM            │ never needs editing for a new MCU
drv_mw.c           Microwire 93Cxx            │
drv_par.c          parallel SRAM/EEPROM/flash/EPROM ┘
mp_port.h          the contract (≈35 small functions)
port_<board>.c     YOUR file: pins, delays, host link
mp_build_config.h  which drivers to compile, frame size
```

## Option 1: any board with an Arduino core (easiest)

Use the **`MemProg_Generic`** sketch. Open `port_arduino_generic.cpp` and edit the *PIN TABLE*. It
already has presets for the Arduino Mega 2560 and the RP2040 Pico. Address lines can be direct GPIOs
(`ADDR_MODE_595 0`) or a 74HC595 chain on the hardware SPI pins (`ADDR_MODE_595 1`).

The generic port uses `digitalWrite`, which is slower than register access. The firmware only rewrites
the address bits that changed, which keeps 28Cxx page loads within their 150 µs byte-load window.

## Option 2: bare metal / vendor SDK

1. Copy `firmware/ports/port_template.c` to `port_mychip.c` and implement every function.
   * `port_host_read()` must not block. Return -1 when there is no byte.
   * Delays may run long but never short.
   * Active-low signals take a *logical* argument: `port_par_oe(1)` means OE# goes **low**.
   * Keep VPP_EN low from reset onwards, with a hardware pull-down as well.
2. Add `mp_core.c`, the `drv_*.c` files you want, the headers, and a `mp_build_config.h` with
   `MP_ENABLE_*` and `MP_MAX_DATA`. Size the frame to your RAM: buffer = `MP_MAX_DATA` + 16 bytes.
3. In `main()`, call `port_init(); mp_init();` and then `mp_task()` in your loop.
4. Test without chips:
   * The webapp should connect and show your board name (`port_board_name()`).
   * Tools › **Parallel bus probe** › walk address and data lines.
   * Tools › **I2C scanner** with a 24Cxx on the bus.
   * Health check › Quick, then Standard.

You can also test the core logic on a PC: `make -C firmware/sim && python3 tests/test_sim.py` runs
the same drivers against virtual chips modelled at pin level.

## Adding a chip

Add a line to `tools/gen_chipdb.py`, run it, and reload the webapp. If the chip's algorithm already
exists (most do), that is all. If you only need it locally, use **Custom chip…** in the webapp; it
is stored in the browser.

## Adding an algorithm

Add a bus code to `mp_protocol.h`. Then either add a case to an existing driver or write a new
`drv_xxx.c` that fills an `mp_driver_t`. Register it in `drv_for()` in `mp_core.c` and in
`BUS_CODES` in `gen_chipdb.py`.

## Keeping copies in sync

The sketch folders and the STM32 project hold copies of the shared files so that each one builds
standalone. Edit `firmware/common` / `firmware/ports`, then run `python3 tools/sync_firmware.py`.
