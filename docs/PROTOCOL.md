# MemProg wire protocol (v1)

All firmware builds use the same binary request/response protocol over USB CDC or UART: every
Arduino sketch, the STM32 project and the simulators. The webapp, `bridge/memprog_bridge.py` and
`tools/memprog_cli.py` all speak it. The source of truth is `firmware/common/mp_protocol.h`.

## Framing

```
host → device:  A5 | cmd | seq | len_lo len_hi | payload[len] | crc_lo crc_hi
device → host:  5A | status | seq | len_lo len_hi | payload[len] | crc_lo crc_hi
```
* CRC-16/CCITT-FALSE (poly 0x1021, init 0xFFFF) over the bytes from cmd/status through the end of
  the payload.
* All integers are little endian.
* Exactly one request is outstanding at a time, and the reply echoes `seq`.
* During long operations (erase, polling, VPP test) the device sends a **BUSY** frame (status 0x01,
  same seq) every 250 ms. Hosts restart their timeout on each one.
* The device drops a partial frame after 250 ms of silence.
* `INFO.max_data` sets the data limit per READ/WRITE frame: 256 on the Uno, 4096 on the Black Pill.

## Commands

| cmd | name | request payload | OK reply payload |
|---|---|---|---|
| 01 | INFO | – | `"MPRG"` proto fw_major fw_minor board_id max_data16 caps16 addr_lines8 logic_mv16 name… |
| 02 | CONFIG | 44-byte chip descriptor (below) | – |
| 03 | READ | addr32 len16 | data[len] |
| 04 | WRITE | addr32 data[] | total_us32 wait_us32 |
| 05 | ERASE_CHIP | – | total_ms32 wait_us32 |
| 06 | ERASE_SECT | addr32 size32 | total_ms32 wait_us32 |
| 07 | READ_ID | – | id bytes (SPI: 3 bytes JEDEC; parallel flash: mfr dev) |
| 08 | SPI_RAW | txlen16 rxlen16 tx[] | rx[rxlen] (CS# held for the whole transaction) |
| 09 | SDP | mode8 (0 disable / 1 enable) | – (28Cxx only) |
| 0A | CRC32 | addr32 len32 | crc32 (IEEE, same as zlib) |
| 0B | BLANK | addr32 len32 | first_non_ff32 value8 (0xFFFFFFFF = blank) |
| 0C | I2C_SCAN | – | list of 7-bit addresses that ACK |
| 0D | BUS_PROBE | addr32 data8 ctl8 | data8 read (ctl: 1 drive, 2 CE#, 4 OE#, 8 WE#; pins stay set) |
| 0E | VPP_TEST | vpp8 vcchi8 ms16 | – (auto-off, max 10 s) |
| 0F | IDLE | – | – (all buses released, VPP off) |

`wait_us` is the time the firmware spent busy-polling the chip (data/ACK/RDY polling, EPROM pulses).
The health check compares it with the datasheet program time.

## Status codes

`00` OK · `01` BUSY · `10` CRC · `11` unknown command · `12` bad parameter · `13` no CONFIG ·
`14` timeout (payload addr32) · `15` verify (addr32 expected8 got8) · `16` I2C NACK (addr32) ·
`17` unsupported · `18` bad length · `19` out of range · `1A` read-only.

## CONFIG descriptor (44 bytes)

| off | type | field |
|---|---|---|
| 0 | u8 | bus: 1 SPI NOR, 2 SPI EEPROM/FRAM, 3 I2C, 4 Microwire, 5 par SRAM, 6 par EEPROM, 7 par flash, 8 EPROM |
| 1 | u16 | flags (below) |
| 3 | u32 | size in bytes |
| 7 | u16 | program page (1 = byte) |
| 9 | u32 | sector / smallest erase |
| 13 | u8 | address bytes (SPI/I2C) or address bits (Microwire) |
| 14 | u8 | I2C 7-bit base address |
| 15 | u8 | I2C block-bit shift (24LC1025 = 2) |
| 16 | u8 | Microwire organisation 8/16 |
| 17 | u32 | JEDEC/SDP command address 1 (0x5555, 0x555, 0x1555) |
| 21 | u32 | command address 2 (0x2AAA, 0x2AA, 0x0AAA) |
| 25 | u32 | program timeout µs |
| 29 | u32 | sector-erase timeout ms |
| 33 | u32 | chip-erase timeout ms |
| 37 | u16 | serial clock kHz |
| 39 | u16 | EPROM pulse µs |
| 41 | u8 | EPROM max pulses |
| 42 | u16 | parallel access time ns |

Flags: `0001` NO_POLL (FRAM) · `0002` CHIP_ERASE (25xx C7h) · `0004` A8_IN_OPCODE (25xx040) ·
`0008` SPI_BYTEPROG (SST25) · `0010` SPI_EWSR · `0020` SDP_WRITE · `0040` PGM_ON_WE · `0080` OE_VPP ·
`0100` VCC_HI · `0200` SKIP_FF · `0400` TOGGLE_POLL (DQ6) · `0800` READONLY.

Capabilities (INFO): `0001` SPI · `0002` I2C · `0004` Microwire · `0008` parallel · `0010` VPP ·
`0020` VCC_HI · `0040` CRC32 · `0080` bus probe.

Board ids: 1 Uno/Nano + 595 · 2 STM32F411 Black Pill · 3 custom/generic · 0x7E JS simulator ·
0x7F host simulator.
