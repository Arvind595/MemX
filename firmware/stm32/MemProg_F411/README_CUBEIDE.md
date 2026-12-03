# MemProg on STM32F411 "Black Pill" — STM32CubeIDE

This folder is a complete, buildable project in the STM32CubeMX layout. The MemProg sources are:

| File | What it is |
|---|---|
| `Core/Inc/mp_build_config.h` | which interfaces are compiled in (SPI / I2C / Microwire / Parallel) |
| `Core/Src/port_stm32f411.c` | **the only board-specific file**: pins, USB CDC link, SPI2, 74HC595 chain |
| `Core/Src/drv_spi.c` `drv_i2c.c` `drv_mw.c` `drv_par.c` | one driver per memory interface |
| `Core/Src/mp_core.c` + `Core/Inc/mp_*.h` | protocol engine, identical to the Arduino builds |
| `Core/Src/main.c` | calls `port_init(); mp_init();` and `mp_task();` inside `USER CODE` blocks |
| `USB_DEVICE/App/usbd_cdc_if.c` | calls `port_usb_rx()` inside `USER CODE BEGIN 6` |

## Option A — STM32CubeIDE (recommended)

1. **File → New → STM32 Project from an Existing STM32CubeMX Configuration File (.ioc)** and pick
   `MemProg_F411.ioc`. Choose an empty location (e.g. `MemProg_F411_ide`). CubeIDE generates the
   HAL/USB code.
2. Copy into the new project, replacing the generated ones:
   * `Core/Inc/mp_build_config.h`, `Core/Inc/mp_protocol.h`, `Core/Inc/mp_port.h`, `Core/Inc/mp_core.h`
   * `Core/Src/mp_core.c`, `Core/Src/drv_*.c`, `Core/Src/port_stm32f411.c`
   * `Core/Src/main.c`
   * `USB_DEVICE/App/usbd_cdc_if.c`
3. Build (hammer), then **Run → Debug** with an ST-Link on the SWD header.

Because all MemProg code in `main.c` / `usbd_cdc_if.c` is inside `USER CODE` blocks, you can re-open
the `.ioc`, change things and **Generate Code** again without losing it.

If CubeMX refuses the `.ioc` (very old or very new CubeMX), create the project by hand:
board **STM32F411CEUx** →
* *RCC*: HSE = Crystal/Ceramic Resonator
* *SYS*: Debug = Serial Wire, Timebase = SysTick
* *USB_OTG_FS*: Mode = Device_Only
* *USB_DEVICE*: Class For FS IP = Communication Device Class (Virtual Port Com)
* *Clock Configuration*: input 25 MHz, PLL source HSE, /M = 25, ×N = 192, /P = 2, /Q = 4 →
  SYSCLK 96 MHz, 48 MHz USB clock, APB1 prescaler /2
then do steps 2 and 3 above. Leave every MemProg pin unconfigured in CubeMX: `port_init()` sets them.

## Option B — command line (`make`)

```
make            # needs arm-none-eabi-gcc; output in build/
make flash      # ST-Link via st-flash
make dfu        # USB DFU: hold BOOT0, tap NRST, release BOOT0, then run this
```
The Black Pill also has a ROM DFU bootloader, so `STM32CubeProgrammer` over USB works without an ST-Link.

## Using it

Plug the Black Pill in over USB-C: it shows up as a COM port ("MemProg Memory Programmer", VID 0483
PID 5740). In the webapp choose **Web Serial** (any baud rate — USB CDC ignores it) and Connect.

## Pin map

| MCU pin | Signal | | MCU pin | Signal |
|---|---|---|---|---|
| PB0 PB1 PB2 PB3 PB4 | D0 D1 D2 D3 D4 | | PA0..PA7 | A0..A7 |
| PB6 PB7 PB10 | D5 D6 D7 | | 595 #1 Q0..Q7 | A8..A15 |
| PA8 | CE# | | 595 #2 Q0..Q3 | A16..A19 |
| PA9 | OE# | | 595 #2 Q6 | VCC_HI (6.25 V switch) |
| PA10 | WE# / PGM# | | PB12 | 595 RCLK (pin 12) |
| PA15 | SPI CS# / Microwire CS | | PB13 | SPI SCK / 595 SRCLK / MW CLK |
| PB14 | SPI SO / MW DO | | PB15 | SPI SI / 595 SER / MW DI |
| PB8 | I2C SDA (4.7 k pull-up) | | PB9 | I2C SCL (4.7 k pull-up) |
| PB5 | VPP_EN (10 k pull-down) | | PC13 | LED (busy) |

PA0 and PB5 are the only pins on this chip that are **not** 5 V tolerant, which is why they are used
as outputs only. Power the 74HC595s from 3.3 V. The data bus reads 5 V chips directly.
