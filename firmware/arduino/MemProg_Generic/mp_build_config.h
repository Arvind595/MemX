/*
 * MemProg build configuration for sketch MemProg_Generic
 * Enable only the interfaces you wire up; the webapp reads them back from
 * the board (INFO caps) and greys out chips this build cannot drive.
 */
#ifndef MP_BUILD_CONFIG_H
#define MP_BUILD_CONFIG_H

#define MP_ENABLE_SPI   1   /* 25xxx SPI flash / EEPROM / FRAM      */
#define MP_ENABLE_I2C   1   /* 24Cxx I2C EEPROM / FRAM              */
#define MP_ENABLE_MW    1   /* 93Cxx Microwire EEPROM               */
#define MP_ENABLE_PAR   1   /* parallel EEPROM/flash/EPROM/SRAM     */

#define MP_MAX_DATA     256 /* bytes per READ/WRITE frame (RAM!)    */
#define MP_SERIAL_BAUD  1000000UL /* must match the webapp baud setting */
#define MP_SKETCH_NAME  "MemProg_Generic"

#endif
