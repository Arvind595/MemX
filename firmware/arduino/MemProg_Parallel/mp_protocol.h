/*
 * MemProg - universal memory programmer
 * mp_protocol.h : wire protocol shared by every firmware build, the webapp,
 *                 the Python bridge/CLI and the simulators.
 *
 * Frame (host -> device):  A5 | cmd | seq | lenL lenH | payload[len] | crcL crcH
 * Frame (device -> host):  5A | status | seq | lenL lenH | payload[len] | crcL crcH
 * CRC = CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) over cmd/status..payload.
 * All multi-byte fields are little endian.
 */
#ifndef MP_PROTOCOL_H
#define MP_PROTOCOL_H

#define MP_PROTO_VERSION   1
#define MP_FW_MAJOR        1
#define MP_FW_MINOR        0

#define MP_SOF_HOST        0xA5
#define MP_SOF_DEV         0x5A
#define MP_HDR_LEN         5        /* sof + cmd + seq + len16          */
#define MP_FRAME_OVERHEAD  7        /* header + crc16                    */
#define MP_RX_TIMEOUT_MS   250      /* inter-byte timeout -> resync      */
#define MP_KEEPALIVE_MS    250      /* BUSY frame period during long ops */

/* ---- commands ---------------------------------------------------------- */
#define MP_CMD_INFO        0x01  /* -> info block                                  */
#define MP_CMD_CONFIG      0x02  /* chip descriptor (MP_CFG_LEN bytes)             */
#define MP_CMD_READ        0x03  /* addr32 len16 -> data                           */
#define MP_CMD_WRITE       0x04  /* addr32 data[]                                  */
#define MP_CMD_ERASE_CHIP  0x05  /*                                                */
#define MP_CMD_ERASE_SECT  0x06  /* addr32 size32                                  */
#define MP_CMD_READ_ID     0x07  /* -> id bytes                                    */
#define MP_CMD_SPI_RAW     0x08  /* txlen16 rxlen16 tx[] -> rx[]                   */
#define MP_CMD_SDP         0x09  /* mode8 (0 = disable, 1 = enable) 28Cxx          */
#define MP_CMD_CRC32       0x0A  /* addr32 len32 -> crc32                          */
#define MP_CMD_BLANK       0x0B  /* addr32 len32 -> first_non_ff32 value8          */
#define MP_CMD_I2C_SCAN    0x0C  /* -> list of 7-bit addresses that ACK           */
#define MP_CMD_BUS_PROBE   0x0D  /* addr32 data8 ctl8 -> data8 (pins stay set)     */
#define MP_CMD_VPP_TEST    0x0E  /* vpp8 vcchi8 ms16 (auto off after ms)           */
#define MP_CMD_IDLE        0x0F  /* release every pin, VPP off                     */

/* BUS_PROBE ctl bits */
#define MP_PROBE_DRIVE     0x01  /* drive data8 onto D0..D7 */
#define MP_PROBE_CE        0x02  /* assert CE#  */
#define MP_PROBE_OE        0x04  /* assert OE#  */
#define MP_PROBE_WE        0x08  /* assert WE#  */

/* ---- status codes ------------------------------------------------------ */
#define MP_OK              0x00
#define MP_BUSY            0x01  /* keepalive, payload: done32 total32 (optional) */
#define MP_ERR_CRC         0x10
#define MP_ERR_CMD         0x11  /* unknown command                          */
#define MP_ERR_PARAM       0x12
#define MP_ERR_NOCFG       0x13  /* CONFIG not sent yet                       */
#define MP_ERR_TIMEOUT     0x14  /* chip never reported ready                 */
#define MP_ERR_VERIFY      0x15  /* payload: addr32 expected8 got8            */
#define MP_ERR_NACK        0x16  /* I2C device did not acknowledge            */
#define MP_ERR_UNSUP       0x17  /* not supported by this chip / build        */
#define MP_ERR_LENGTH      0x18
#define MP_ERR_RANGE       0x19  /* address outside chip                      */
#define MP_ERR_READONLY    0x1A

/* ---- bus / algorithm types --------------------------------------------- */
#define MP_BUS_NONE        0
#define MP_BUS_SPI_NOR     1   /* 25-series serial NOR flash               */
#define MP_BUS_SPI_EEPROM  2   /* 25xxx EEPROM, FM25 FRAM (F_NO_POLL)       */
#define MP_BUS_I2C_EEPROM  3   /* 24Cxx EEPROM, FM24 FRAM                   */
#define MP_BUS_MICROWIRE   4   /* 93Cxx                                     */
#define MP_BUS_PAR_SRAM    5   /* 6116/62256/628128, parallel FRAM, NVSRAM  */
#define MP_BUS_PAR_EEPROM  6   /* 28Cxx, AT29Cxxx (page write + SDP)        */
#define MP_BUS_PAR_FLASH   7   /* JEDEC 29F/39SF (byte program, sector erase)*/
#define MP_BUS_PAR_EPROM   8   /* 27Cxxx UV EPROM (quick-pulse, needs VPP)  */
#define MP_BUS_COUNT       9

/* ---- descriptor flags --------------------------------------------------- */
#define MP_F_NO_POLL       0x0001  /* FRAM: no busy polling after write          */
#define MP_F_CHIP_ERASE    0x0002  /* SPI EEPROM has 0xC7 chip erase              */
#define MP_F_A8_IN_OPCODE  0x0004  /* 25xx040: address bit 8 in opcode bit 3     */
#define MP_F_SPI_BYTEPROG  0x0008  /* SST25VF: program one byte at a time         */
#define MP_F_SPI_EWSR      0x0010  /* SST25VF: 0x50 before WRSR (host side)       */
#define MP_F_SDP_WRITE     0x0020  /* 28C/29C: prefix every page with AA/55/A0    */
#define MP_F_PGM_ON_WE     0x0040  /* EPROM: program pulse on PGM# (= WE# signal) */
#define MP_F_OE_VPP        0x0080  /* EPROM: shared OE#/VPP pin, VPP per pulse    */
#define MP_F_VCC_HI        0x0100  /* EPROM: socket VCC 6.25 V while programming  */
#define MP_F_SKIP_FF       0x0200  /* do not program 0xFF bytes/pages             */
#define MP_F_TOGGLE_POLL   0x0400  /* use DQ6 toggle instead of DQ7 data polling  */
#define MP_F_READONLY      0x0800  /* refuse writes (e.g. 2716 needs 25 V)        */

/* ---- capability bits (INFO) --------------------------------------------- */
#define MP_CAP_SPI         0x0001
#define MP_CAP_I2C         0x0002
#define MP_CAP_MW          0x0004
#define MP_CAP_PAR         0x0008
#define MP_CAP_VPP         0x0010
#define MP_CAP_VCC_HI      0x0020
#define MP_CAP_CRC32       0x0040
#define MP_CAP_PROBE       0x0080

/* ---- board ids ---------------------------------------------------------- */
#define MP_BOARD_UNO_595   1   /* Arduino Uno / Nano + 3x 74HC595          */
#define MP_BOARD_F411      2   /* STM32F411 "Black Pill" + 2x 74HC595      */
#define MP_BOARD_CUSTOM    3   /* your own port                            */
#define MP_BOARD_JS_SIM    0x7E
#define MP_BOARD_HOST_SIM  0x7F

/* ---- CONFIG descriptor layout (offsets, little endian) ------------------ */
#define MP_CFG_BUS          0   /* u8  */
#define MP_CFG_FLAGS        1   /* u16 */
#define MP_CFG_SIZE         3   /* u32 bytes                                      */
#define MP_CFG_PAGE         7   /* u16 program page (1 = byte mode)               */
#define MP_CFG_SECTOR       9   /* u32 smallest erase unit                        */
#define MP_CFG_ADDRB       13   /* u8  address bytes (SPI/I2C) or bits (Microwire)*/
#define MP_CFG_I2CADDR     14   /* u8  7-bit base address (0x50)                  */
#define MP_CFG_I2CSHIFT    15   /* u8  bit position of block bits in dev address  */
#define MP_CFG_ORG         16   /* u8  Microwire organisation: 8 or 16            */
#define MP_CFG_CMD1        17   /* u32 JEDEC/SDP command address 1 (0x5555)       */
#define MP_CFG_CMD2        21   /* u32 JEDEC/SDP command address 2 (0x2AAA)       */
#define MP_CFG_TWRITE      25   /* u32 program/page timeout, microseconds         */
#define MP_CFG_TSECT       29   /* u32 sector erase timeout, ms                   */
#define MP_CFG_TCHIP       33   /* u32 chip erase timeout, ms                     */
#define MP_CFG_KHZ         37   /* u16 serial clock kHz                           */
#define MP_CFG_PULSE       39   /* u16 EPROM program pulse, microseconds          */
#define MP_CFG_MAXPULSE    41   /* u8  EPROM max pulses per byte                  */
#define MP_CFG_ACCESS      42   /* u16 parallel access time, ns                   */
#define MP_CFG_LEN         44

#endif /* MP_PROTOCOL_H */
