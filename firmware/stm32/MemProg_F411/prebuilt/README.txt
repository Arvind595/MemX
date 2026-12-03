Prebuilt MemProg firmware for the WeAct STM32F411CEU6 Black Pill (25 MHz crystal),
built from this folder with arm-none-eabi-gcc 13.2 (make). All interfaces enabled.

Flash without an ST-Link (USB DFU):
  1. Hold BOOT0, tap NRST, release BOOT0 -> board appears as "STM32 BOOTLOADER"
  2. STM32CubeProgrammer -> USB -> Connect -> open MemProg_F411.hex -> Download
     or: dfu-util -a 0 -s 0x08000000:leave -D MemProg_F411.bin
  3. Replug: a "MemProg Memory Programmer" COM port appears.
