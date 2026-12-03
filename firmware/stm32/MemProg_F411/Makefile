# MemProg STM32F411 Black Pill - command line build (arm-none-eabi-gcc)
#   make            -> build/MemProg_F411.elf/.bin/.hex
#   make flash      -> st-flash (ST-Link)        make dfu -> dfu-util (USB DFU, hold BOOT0)
# The same sources build in STM32CubeIDE, see README_CUBEIDE.md
TARGET  = MemProg_F411
BUILD   = build
PREFIX ?= arm-none-eabi-
CC      = $(PREFIX)gcc
AS      = $(PREFIX)gcc -x assembler-with-cpp
CP      = $(PREFIX)objcopy
SZ      = $(PREFIX)size

C_SOURCES = \
  Core/Src/main.c Core/Src/stm32f4xx_it.c Core/Src/stm32f4xx_hal_msp.c Core/Src/system_stm32f4xx.c \
  Core/Src/mp_core.c Core/Src/drv_spi.c Core/Src/drv_i2c.c Core/Src/drv_mw.c Core/Src/drv_par.c \
  Core/Src/port_stm32f411.c Core/Src/syscalls.c \
  USB_DEVICE/App/usb_device.c USB_DEVICE/App/usbd_desc.c USB_DEVICE/App/usbd_cdc_if.c USB_DEVICE/Target/usbd_conf.c \
  $(wildcard Drivers/STM32F4xx_HAL_Driver/Src/*.c) \
  Middlewares/ST/STM32_USB_Device_Library/Core/Src/usbd_core.c \
  Middlewares/ST/STM32_USB_Device_Library/Core/Src/usbd_ctlreq.c \
  Middlewares/ST/STM32_USB_Device_Library/Core/Src/usbd_ioreq.c \
  Middlewares/ST/STM32_USB_Device_Library/Class/CDC/Src/usbd_cdc.c
ASM_SOURCES = Core/Startup/startup_stm32f411ceux.s

MCU     = -mcpu=cortex-m4 -mthumb -mfpu=fpv4-sp-d16 -mfloat-abi=hard
DEFS    = -DUSE_HAL_DRIVER -DSTM32F411xE
INCS    = -ICore/Inc -IUSB_DEVICE/App -IUSB_DEVICE/Target \
          -IDrivers/STM32F4xx_HAL_Driver/Inc -IDrivers/STM32F4xx_HAL_Driver/Inc/Legacy \
          -IDrivers/CMSIS/Device/ST/STM32F4xx/Include -IDrivers/CMSIS/Include \
          -IMiddlewares/ST/STM32_USB_Device_Library/Core/Inc -IMiddlewares/ST/STM32_USB_Device_Library/Class/CDC/Inc
CFLAGS  = $(MCU) $(DEFS) $(INCS) -Os -g -Wall -fdata-sections -ffunction-sections -std=gnu11 -MMD -MP
LDFLAGS = $(MCU) -specs=nano.specs -specs=nosys.specs -TSTM32F411CEUX_FLASH.ld -Wl,-Map=$(BUILD)/$(TARGET).map,--cref -Wl,--gc-sections -lc -lm

OBJECTS  = $(addprefix $(BUILD)/,$(notdir $(C_SOURCES:.c=.o)))
OBJECTS += $(addprefix $(BUILD)/,$(notdir $(ASM_SOURCES:.s=.o)))
vpath %.c $(sort $(dir $(C_SOURCES)))
vpath %.s $(sort $(dir $(ASM_SOURCES)))

all: $(BUILD)/$(TARGET).elf $(BUILD)/$(TARGET).bin $(BUILD)/$(TARGET).hex

$(BUILD)/%.o: %.c | $(BUILD)
	$(CC) -c $(CFLAGS) $< -o $@
$(BUILD)/%.o: %.s | $(BUILD)
	$(AS) -c $(MCU) $< -o $@
$(BUILD)/$(TARGET).elf: $(OBJECTS)
	$(CC) $(OBJECTS) $(LDFLAGS) -o $@
	$(SZ) $@
$(BUILD)/%.bin: $(BUILD)/%.elf
	$(CP) -O binary -S $< $@
$(BUILD)/%.hex: $(BUILD)/%.elf
	$(CP) -O ihex $< $@
$(BUILD):
	mkdir -p $@

flash: $(BUILD)/$(TARGET).bin
	st-flash --reset write $< 0x08000000
dfu: $(BUILD)/$(TARGET).bin
	dfu-util -a 0 -s 0x08000000:leave -D $<
clean:
	rm -rf $(BUILD)

-include $(wildcard $(BUILD)/*.d)
