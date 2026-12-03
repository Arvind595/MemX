/*
 * MemProg build configuration - STM32F411 Black Pill
 * Turn interfaces off you do not wire up; the webapp reads the result back.
 */
#ifndef MP_BUILD_CONFIG_H
#define MP_BUILD_CONFIG_H

#define MP_ENABLE_SPI   1   /* 25xxx SPI flash / EEPROM / FRAM   */
#define MP_ENABLE_I2C   1   /* 24Cxx I2C EEPROM / FRAM           */
#define MP_ENABLE_MW    1   /* 93Cxx Microwire EEPROM            */
#define MP_ENABLE_PAR   1   /* parallel EEPROM/flash/EPROM/SRAM  */

#define MP_MAX_DATA     4096 /* bytes per READ/WRITE frame       */
#define MP_SKETCH_NAME  "MemProg_F411"

#endif
