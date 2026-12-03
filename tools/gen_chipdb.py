#!/usr/bin/env python3
"""
Generates webapp/chipdb.js  (window.MEMPROG_CHIPDB = {...JSON...};)
The same file is read by tools/memprog_cli.py, so the webapp and the CLI
always share one chip list.  Edit the tables below and re-run:

    python3 tools/gen_chipdb.py

Fields of a chip entry
  name, mfr, cat, bus            identity / grouping / algorithm
  size, page, sector, ab         geometry; ab = address bytes (SPI/I2C) or address bits (Microwire)
  i2c, shift, org                I2C base address, block-bit position, Microwire word size
  cmd1, cmd2                     JEDEC / SDP command addresses
  khz, acc, pulse, maxp          serial clock, parallel access ns, EPROM pulse/attempts
  flags                          MP_F_xxx names without the prefix
  id                             JEDEC ID (SPI: 3 bytes, parallel flash: mfr+dev)
  vmin, vmax, vpp, vccp          supply range, EPROM VPP and VCC during programming
  pkg                            pinout key (see PINOUTS)
  erase                          SPI NOR erase sizes the chip supports
  t                              timing typ/max: w = program page/byte (us),
                                 s = sector erase (ms), c = chip erase (ms)
"""
import json, os

MB = 1024 * 1024
K = 1024
chips = []


def add(**kw):
    chips.append(kw)


# --------------------------------------------------------------------------- SPI NOR
def nor(name, mfr, jid, size, erase=(4096, 32768, 65536), vmin=2.7, vmax=3.6, flags=(), t=None, notes="", khz=8000):
    mbytes = max(size / MB, 0.125)
    tt = t or {"w": [600, 3000], "s": [45, 400], "c": [int(2500 * mbytes) + 500, int(12500 * mbytes) + 5000]}
    add(name=name, mfr=mfr, cat="SPI Flash", bus="spi_nor", size=size, page=256, sector=min(erase),
        ab=4 if size > 16 * MB else 3, id=jid, vmin=vmin, vmax=vmax, pkg="so8_spi", erase=list(erase),
        flags=["SKIP_FF"] + list(flags), khz=khz, t=tt, notes=notes)


for n, i, s in [("W25X10", "EF3011", 128 * K), ("W25X20", "EF3012", 256 * K), ("W25X40", "EF3013", 512 * K),
                ("W25X80", "EF3014", MB), ("W25Q20", "EF4012", 256 * K), ("W25Q40", "EF4013", 512 * K),
                ("W25Q80", "EF4014", MB), ("W25Q16", "EF4015", 2 * MB), ("W25Q32", "EF4016", 4 * MB),
                ("W25Q64", "EF4017", 8 * MB), ("W25Q128", "EF4018", 16 * MB), ("W25Q256", "EF4019", 32 * MB),
                ("W25Q512JV", "EF4020", 64 * MB)]:
    nor(n, "Winbond", i, s)
nor("W25Q128JV-IM", "Winbond", "EF7018", 16 * MB)
nor("W25Q64JW (1.8 V)", "Winbond", "EF6017", 8 * MB, vmin=1.7, vmax=1.95, notes="1.8 V part: needs a 1.8 V level shifter / adapter.")
for n, i, s in [("MX25L512", "C22010", 64 * K), ("MX25L1006E", "C22011", 128 * K), ("MX25L2006E", "C22012", 256 * K),
                ("MX25L4006E", "C22013", 512 * K), ("MX25L8006E", "C22014", MB), ("MX25L1606E", "C22015", 2 * MB),
                ("MX25L3233F", "C22016", 4 * MB), ("MX25L6433F", "C22017", 8 * MB), ("MX25L12835F", "C22018", 16 * MB),
                ("MX25L25645G", "C22019", 32 * MB), ("MX25L51245G", "C2201A", 64 * MB)]:
    nor(n, "Macronix", i, s)
for n, i, s in [("GD25Q40", "C84013", 512 * K), ("GD25Q80", "C84014", MB), ("GD25Q16", "C84015", 2 * MB),
                ("GD25Q32", "C84016", 4 * MB), ("GD25Q64", "C84017", 8 * MB), ("GD25Q128", "C84018", 16 * MB),
                ("GD25Q256", "C84019", 32 * MB)]:
    nor(n, "GigaDevice", i, s)
for n, i, s in [("IS25LP032", "9D6016", 4 * MB), ("IS25LP064", "9D6017", 8 * MB), ("IS25LP128", "9D6018", 16 * MB)]:
    nor(n, "ISSI", i, s)
for n, i, s in [("S25FL116K", "014015", 2 * MB), ("S25FL132K", "014016", 4 * MB), ("S25FL164K", "014017", 8 * MB),
                ("S25FL064L", "016017", 8 * MB), ("S25FL128L", "016018", 16 * MB)]:
    nor(n, "Infineon/Spansion", i, s)
for n, i, s in [("AT25SF041", "1F8401", 512 * K), ("AT25SF081", "1F8501", MB), ("AT25SF161", "1F8601", 2 * MB),
                ("AT25SF321", "1F8701", 4 * MB), ("AT25DF321A", "1F4701", 4 * MB)]:
    nor(n, "Adesto/Renesas", i, s)
for n, i, s in [("M25P16", "202015", 2 * MB), ("M25P32", "202016", 4 * MB), ("M25P64", "202017", 8 * MB)]:
    nor(n, "Micron/ST", i, s, erase=(65536,), t={"w": [800, 5000], "s": [600, 3000], "c": [int(s / MB * 8000), int(s / MB * 40000)]},
        notes="64 KB sector erase only.")
for n, i, s in [("N25Q064", "20BA17", 8 * MB), ("N25Q128", "20BA18", 16 * MB), ("MT25QL256", "20BA19", 32 * MB)]:
    nor(n, "Micron", i, s)
for n, i, s in [("EN25Q32", "1C3016", 4 * MB), ("EN25Q64", "1C3017", 8 * MB), ("EN25QH128", "1C7018", 16 * MB)]:
    nor(n, "EON", i, s)
for n, i, s in [("P25Q16H", "856015", 2 * MB), ("P25Q32H", "856016", 4 * MB)]:
    nor(n, "Puya", i, s)
for n, i, s in [("BY25Q32", "684016", 4 * MB), ("BY25Q64", "684017", 8 * MB)]:
    nor(n, "Boya", i, s)
for n, i, s in [("SST25VF016B", "BF2541", 2 * MB), ("SST25VF032B", "BF254A", 4 * MB)]:
    nor(n, "Microchip/SST", i, s, flags=("SPI_BYTEPROG", "SPI_EWSR"),
        t={"w": [7, 10], "s": [18, 25], "c": [35, 50]}, notes="Byte-program only (slow). Use 'Unprotect' first: chips power up write-protected.")
for n, i, s in [("SST26VF016B", "BF2641", 2 * MB), ("SST26VF032B", "BF2642", 4 * MB), ("SST26VF064B", "BF2643", 8 * MB)]:
    nor(n, "Microchip/SST", i, s, flags=("SST26_ULBPR",), t={"w": [1000, 1500], "s": [18, 25], "c": [35, 50]},
        notes="Global block protection is ON after power-up: run 'Unprotect' (ULBPR 0x98) before erase/write.")


# --------------------------------------------------------------------------- SPI EEPROM / FRAM
def spiee(name, mfr, size, page, ab, flags=(), vmin=2.5, vmax=5.5, tw=(3500, 5000), cat="SPI EEPROM", notes=""):
    fram = cat == "SPI FRAM"
    add(name=name, mfr=mfr, cat=cat, bus="spi_eeprom", size=size, page=page, sector=page, ab=ab,
        vmin=vmin, vmax=vmax, pkg="so8_spi", flags=list(flags) + (["NO_POLL"] if fram else []), khz=4000,
        t={"w": [0, 1] if fram else list(tw), "s": [0, 0], "c": [0, 0]}, notes=notes)


for n, s, p, ab, f in [("25LC010A", 128, 16, 1, ()), ("25LC020A", 256, 16, 1, ()), ("25LC040A", 512, 16, 1, ("A8_IN_OPCODE",)),
                       ("25LC080A", K, 16, 2, ()), ("25LC080B", K, 32, 2, ()), ("25LC160A", 2 * K, 16, 2, ()),
                       ("25LC160B", 2 * K, 32, 2, ()), ("25LC320A", 4 * K, 32, 2, ()), ("25LC640A", 8 * K, 32, 2, ()),
                       ("25LC128", 16 * K, 64, 2, ()), ("25LC256", 32 * K, 64, 2, ()), ("25LC512", 64 * K, 128, 2, ("CHIP_ERASE",)),
                       ("25LC1024", 128 * K, 256, 3, ("CHIP_ERASE",))]:
    spiee(n + " / 25AA" + n[4:], "Microchip", s, p, ab, f, vmin=1.8)
for n, s, p, ab in [("M95080", K, 32, 2), ("M95160", 2 * K, 32, 2), ("M95320", 4 * K, 32, 2), ("M95640", 8 * K, 32, 2),
                    ("M95128", 16 * K, 64, 2), ("M95256", 32 * K, 64, 2), ("M95512", 64 * K, 128, 2),
                    ("M95M01", 128 * K, 256, 3), ("M95M02", 256 * K, 256, 3)]:
    spiee(n, "ST", s, p, ab, vmin=1.8, tw=(4000, 10000 if s >= 128 * K else 5000))
for n, s, p, ab, f in [("AT25010", 128, 8, 1, ()), ("AT25020", 256, 8, 1, ()), ("AT25040", 512, 8, 1, ("A8_IN_OPCODE",)),
                       ("AT25080", K, 32, 2, ()), ("AT25160", 2 * K, 32, 2, ()), ("AT25320", 4 * K, 32, 2, ()),
                       ("AT25640", 8 * K, 32, 2, ()), ("AT25128", 16 * K, 64, 2, ()), ("AT25256", 32 * K, 64, 2, ()),
                       ("AT25512", 64 * K, 128, 2, ()), ("AT25M01", 128 * K, 256, 3, ())]:
    spiee(n, "Microchip/Atmel", s, p, ab, f, vmin=1.8)
for n, m, s, ab, f, vmin, vmax in [("FM25L04B", "Infineon/Cypress", 512, 1, ("A8_IN_OPCODE",), 2.7, 3.6),
                                   ("FM25L16B", "Infineon/Cypress", 2 * K, 2, (), 2.7, 3.6),
                                   ("FM25CL64B", "Infineon/Cypress", 8 * K, 2, (), 2.7, 3.65),
                                   ("FM25640B", "Infineon/Cypress", 8 * K, 2, (), 4.5, 5.5),
                                   ("FM25V01A", "Infineon/Cypress", 16 * K, 2, (), 2.0, 3.6),
                                   ("FM25V02A", "Infineon/Cypress", 32 * K, 2, (), 2.0, 3.6),
                                   ("FM25W256", "Infineon/Cypress", 32 * K, 2, (), 2.7, 5.5),
                                   ("FM25V05", "Infineon/Cypress", 64 * K, 2, (), 2.0, 3.6),
                                   ("FM25V10", "Infineon/Cypress", 128 * K, 3, (), 2.0, 3.6),
                                   ("MB85RS64V", "Fujitsu", 8 * K, 2, (), 3.0, 5.5),
                                   ("MB85RS256B", "Fujitsu", 32 * K, 2, (), 2.7, 3.6),
                                   ("MB85RS2MT", "Fujitsu", 256 * K, 3, (), 1.8, 3.6)]:
    spiee(n, m, s, 256, ab, f, vmin=vmin, vmax=vmax, cat="SPI FRAM")


# --------------------------------------------------------------------------- I2C
def i2c(name, mfr, size, page, ab, shift=0, vmin=1.8, vmax=5.5, cat="I2C EEPROM", tw=(3500, 5000), notes=""):
    fram = cat == "I2C FRAM"
    add(name=name, mfr=mfr, cat=cat, bus="i2c", size=size, page=256 if fram else page, sector=page, ab=ab, i2c=0x50, shift=shift,
        vmin=vmin, vmax=vmax, pkg="so8_i2c", flags=["NO_POLL"] if fram else [], khz=100 if not fram else 400,
        t={"w": [0, 1] if fram else list(tw), "s": [0, 0], "c": [0, 0]}, notes=notes)


for n, s, p, ab in [("24C01", 128, 8, 1), ("24C02", 256, 8, 1), ("24C04", 512, 16, 1), ("24C08", K, 16, 1), ("24C16", 2 * K, 16, 1),
                    ("24C32", 4 * K, 32, 2), ("24C64", 8 * K, 32, 2), ("24C128", 16 * K, 64, 2), ("24C256", 32 * K, 64, 2),
                    ("24C512", 64 * K, 128, 2)]:
    i2c(n + " / 24LC" + n[3:] + " / AT24C" + n[3:], "Generic", s, p, ab,
        notes="A0-A2 address pins on 24C04/08/16 are block bits: tie them to GND." if ab == 1 and s > 256 else "")
i2c("24LC1025", "Microchip", 128 * K, 128, 2, shift=2, notes="A2 pin must be tied to VCC on 24LC1025.")
i2c("24LC1026 / 24M01 / AT24CM01", "Generic", 128 * K, 256, 2, shift=0)
i2c("AT24C1024B", "Microchip/Atmel", 128 * K, 256, 2, shift=0)
i2c("M24M02", "ST", 256 * K, 256, 2, shift=0, tw=(5000, 10000))
i2c("FM24C04B", "Infineon/Cypress", 512, 0, 1, vmin=4.5, cat="I2C FRAM")
i2c("FM24CL16B", "Infineon/Cypress", 2 * K, 0, 1, vmin=2.7, vmax=3.65, cat="I2C FRAM")
i2c("FM24C64B", "Infineon/Cypress", 8 * K, 0, 2, vmin=4.5, cat="I2C FRAM")
i2c("FM24V02A", "Infineon/Cypress", 32 * K, 0, 2, vmin=2.0, vmax=3.6, cat="I2C FRAM")
i2c("FM24V10", "Infineon/Cypress", 128 * K, 0, 2, shift=0, vmin=2.0, vmax=3.6, cat="I2C FRAM")
i2c("MB85RC256V", "Fujitsu", 32 * K, 0, 2, vmin=2.7, vmax=5.5, cat="I2C FRAM")

# --------------------------------------------------------------------------- Microwire
for n, s, b8, b16 in [("93C46", 128, 7, 6), ("93C56", 256, 9, 8), ("93C66", 512, 9, 8), ("93C76", K, 11, 10), ("93C86", 2 * K, 11, 10)]:
    for org, bits in [(16, b16), (8, b8)]:
        add(name=f"{n} (x{org}) / 93LC{n[3:]} / 93AA{n[3:]}", mfr="Generic", cat="Microwire", bus="microwire", size=s,
            page=2 if org == 16 else 1, sector=2 if org == 16 else 1, ab=bits, org=org, vmin=1.8, vmax=5.5,
            pkg="so8_mw", flags=[], khz=250, t={"w": [3000, 6000], "s": [0, 0], "c": [8000, 15000]},
            notes=f"ORG pin to {'VCC' if org == 16 else 'GND'} for x{org}. 'A' parts are fixed x8, 'B' parts fixed x16.")


# --------------------------------------------------------------------------- parallel EEPROM
def pee(name, mfr, size, page, pkg, c1, c2, flags=(), tw=(3000, 10000), notes="", acc=200):
    add(name=name, mfr=mfr, cat="Parallel EEPROM", bus="par_eeprom", size=size, page=page, sector=page, cmd1=c1, cmd2=c2,
        vmin=4.5, vmax=5.5, pkg=pkg, flags=list(flags), acc=acc, t={"w": list(tw), "s": [0, 0], "c": [0, 0]}, notes=notes)


pee("AT28C16 / 28C16 / X28C16", "Generic", 2 * K, 1, "dip24_28c16", 0, 0, tw=(500, 1000), notes="Byte write only, no SDP.")
pee("AT28C64B / 28C64", "Microchip/Atmel", 8 * K, 64, "dip28_28c64", 0x1555, 0x0AAA,
    notes="If writes time out the chip has Software Data Protection on: use Tools > SDP > Disable, or tick 'SDP-protected write'.")
pee("AT28C256 / 28C256", "Microchip/Atmel", 32 * K, 64, "dip28_28c256", 0x5555, 0x2AAA,
    notes="Ben Eater style EEPROM. If writes time out, SDP is enabled: Tools > SDP > Disable.")
pee("AT28C010", "Microchip/Atmel", 128 * K, 128, "dip32_flash", 0x5555, 0x2AAA)
pee("AT29C256", "Microchip/Atmel", 32 * K, 64, "dip28_28c256", 0x5555, 0x2AAA, flags=("SDP_WRITE",), tw=(5000, 10000),
    notes="Flash with 64-byte sector writes; SDP-wrapped writes are always used.")
pee("AT29C010A", "Microchip/Atmel", 128 * K, 128, "dip32_flash", 0x5555, 0x2AAA, flags=("SDP_WRITE",), tw=(5000, 10000))
pee("AT29C020", "Microchip/Atmel", 256 * K, 256, "dip32_flash", 0x5555, 0x2AAA, flags=("SDP_WRITE",), tw=(5000, 10000))
pee("AT29C040A", "Microchip/Atmel", 512 * K, 256, "dip32_flash", 0x5555, 0x2AAA, flags=("SDP_WRITE",), tw=(5000, 10000))


# --------------------------------------------------------------------------- parallel flash
def pfl(name, mfr, size, sector, jid, c1=0x5555, c2=0x2AAA, vmin=4.5, vmax=5.5, t=None, notes="", acc=120):
    add(name=name, mfr=mfr, cat="Parallel Flash", bus="par_flash", size=size, page=1, sector=sector, cmd1=c1, cmd2=c2, id=jid,
        vmin=vmin, vmax=vmax, pkg="dip32_flash", flags=[], acc=acc,
        t=t or {"w": [14, 20], "s": [18, 25], "c": [70, 100]}, notes=notes)


pfl("SST39SF010A", "Microchip/SST", 128 * K, 4096, "BFB5")
pfl("SST39SF020A", "Microchip/SST", 256 * K, 4096, "BFB6")
pfl("SST39SF040", "Microchip/SST", 512 * K, 4096, "BFB7")
pfl("SST39VF010", "Microchip/SST", 128 * K, 4096, "BFD5", vmin=2.7, vmax=3.6)
pfl("SST39VF020", "Microchip/SST", 256 * K, 4096, "BFD6", vmin=2.7, vmax=3.6)
pfl("SST39VF040", "Microchip/SST", 512 * K, 4096, "BFD7", vmin=2.7, vmax=3.6)
pfl("AM29F010B", "AMD/Spansion", 128 * K, 16384, "0120", t={"w": [7, 300], "s": [1000, 8000], "c": [2000, 16000]})
pfl("AM29F040B", "AMD/Spansion", 512 * K, 65536, "01A4", c1=0x555, c2=0x2AA, t={"w": [7, 300], "s": [1000, 8000], "c": [8000, 64000]})
pfl("MX29F040", "Macronix", 512 * K, 65536, "C2A4", c1=0x555, c2=0x2AA, t={"w": [10, 300], "s": [1000, 8000], "c": [8000, 64000]})
pfl("M29F010B", "ST", 128 * K, 16384, "2020", t={"w": [10, 200], "s": [1000, 8000], "c": [2500, 20000]})
pfl("M29F040B", "ST", 512 * K, 65536, "20E2", c1=0x555, c2=0x2AA, t={"w": [10, 200], "s": [1000, 8000], "c": [8000, 64000]})
pfl("AT49F040", "Microchip/Atmel", 512 * K, 65536, "1F13", t={"w": [30, 50], "s": [0, 0], "c": [10000, 30000]},
    notes="Chip erase only (no sector erase).")


# --------------------------------------------------------------------------- SRAM / NVSRAM / parallel FRAM
def sram(name, mfr, size, pkg, vmin=4.5, vmax=5.5, cat="SRAM", notes="", acc=150):
    add(name=name, mfr=mfr, cat=cat, bus="par_sram", size=size, page=1, sector=size, vmin=vmin, vmax=vmax, pkg=pkg,
        flags=[], acc=acc, t={"w": [0, 0], "s": [0, 0], "c": [0, 0]}, notes=notes)


sram("6116 / HM6116 (2K x 8)", "Generic", 2 * K, "dip24_6116")
sram("6264 (8K x 8)", "Generic", 8 * K, "dip28_6264", notes="CE2 (pin 26) must be tied HIGH.")
sram("62256 / HM62256 (32K x 8)", "Generic", 32 * K, "dip28_62256")
sram("628128 / AS6C1008 (128K x 8)", "Generic", 128 * K, "dip32_628128", vmin=2.7, notes="CE2 (pin 30) must be tied HIGH.")
sram("AS6C4008 (512K x 8)", "Alliance", 512 * K, "dip32_as6c4008", vmin=2.7)
sram("DS1225Y NVSRAM (8K x 8)", "Maxim", 8 * K, "dip28_fm1608", cat="NVSRAM", notes="Battery-backed: check the battery with Health Check > retention.")
sram("DS1230Y NVSRAM (32K x 8)", "Maxim", 32 * K, "dip28_62256", cat="NVSRAM")
sram("FM1608B (8K x 8 FRAM)", "Infineon/Ramtron", 8 * K, "dip28_fm1608", cat="Parallel FRAM")
sram("FM18W08 (32K x 8 FRAM)", "Infineon/Ramtron", 32 * K, "dip28_62256", vmin=2.7, cat="Parallel FRAM")


# --------------------------------------------------------------------------- EPROM
def eprom(name, size, pkg, flags=(), vpp=12.75, vccp=6.25, notes="", acc=250, readonly=False):
    add(name=name, mfr="Generic", cat="EPROM", bus="par_eprom", size=size, page=1, sector=size, vmin=4.5, vmax=5.5,
        vpp=vpp, vccp=vccp, pkg=pkg, flags=(["READONLY"] if readonly else ["VCC_HI"]) + list(flags), acc=acc, pulse=100, maxp=25,
        t={"w": [100, 2500], "s": [0, 0], "c": [0, 0]}, notes=notes)


eprom("2716 / 27C16", 2 * K, "dip24_2716", readonly=True, vpp=25, notes="Read only: programming needs 25 V.")
eprom("2732 / 27C32", 4 * K, "dip24_2732", readonly=True, vpp=21, notes="Read only: programming needs 21 V on OE/VPP.")
eprom("27C64", 8 * K, "dip28_27c64", ("PGM_ON_WE",))
eprom("27C128", 16 * K, "dip28_27c128", ("PGM_ON_WE",))
eprom("27C256", 32 * K, "dip28_27c256")
eprom("27C512", 64 * K, "dip28_27c512", ("OE_VPP",), notes="OE#/VPP shared: needs the OE/VPP adapter (docs/HARDWARE.md).")
eprom("27C010 / 27C1001", 128 * K, "dip32_27c010", ("PGM_ON_WE",))
eprom("27C020 / 27C2001", 256 * K, "dip32_27c020", ("PGM_ON_WE",))
eprom("27C040 / 27C4001", 512 * K, "dip32_27c040")
eprom("27C801", 1024 * K, "dip32_27c801", ("OE_VPP",), notes="OE#/VPP shared: needs the OE/VPP adapter (docs/HARDWARE.md).")

# --------------------------------------------------------------------------- pinouts (pin 1 first)
D = ["D0", "D1", "D2", "GND", "D3", "D4", "D5", "D6", "D7"]
PINOUTS = {
    "so8_spi": ["CS#", "SO", "WP#", "GND", "SI", "SCK", "HOLD#", "VCC"],
    "so8_i2c": ["I2C_A0", "I2C_A1", "I2C_A2", "GND", "SDA", "SCL", "WP", "VCC"],
    "so8_mw": ["MW_CS", "MW_CLK", "MW_DI", "MW_DO", "GND", "ORG", "NC", "VCC"],
    "dip24_28c16": ["A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0", "D0", "D1", "D2", "GND", "D3", "D4", "D5", "D6", "D7",
                    "CE#", "A10", "OE#", "WE#", "A9", "A8", "VCC"],
    "dip24_6116": ["A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0", "D0", "D1", "D2", "GND", "D3", "D4", "D5", "D6", "D7",
                   "CE#", "A10", "OE#", "WE#", "A9", "A8", "VCC"],
    "dip24_2716": ["A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0", "D0", "D1", "D2", "GND", "D3", "D4", "D5", "D6", "D7",
                   "CE#", "A10", "OE#", "VCC", "A9", "A8", "VCC"],
    "dip24_2732": ["A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0", "D0", "D1", "D2", "GND", "D3", "D4", "D5", "D6", "D7",
                   "CE#", "A10", "OE#", "A11", "A9", "A8", "VCC"],
    "dip28_28c64": ["NC", "A12", "A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0"] + D +
                   ["CE#", "A10", "OE#", "A11", "A9", "A8", "NC", "WE#", "VCC"],
    "dip28_28c256": ["A14", "A12", "A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0"] + D +
                    ["CE#", "A10", "OE#", "A11", "A9", "A8", "A13", "WE#", "VCC"],
    "dip28_62256": ["A14", "A12", "A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0"] + D +
                   ["CE#", "A10", "OE#", "A11", "A9", "A8", "A13", "WE#", "VCC"],
    "dip28_6264": ["NC", "A12", "A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0"] + D +
                  ["CE#", "A10", "OE#", "A11", "A9", "A8", "CE2", "WE#", "VCC"],
    "dip28_fm1608": ["NC", "A12", "A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0"] + D +
                    ["CE#", "A10", "OE#", "A11", "A9", "A8", "NC", "WE#", "VCC"],
    "dip28_27c64": ["VPP", "A12", "A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0"] + D +
                   ["CE#", "A10", "OE#", "A11", "A9", "A8", "NC", "PGM#", "VCC"],
    "dip28_27c128": ["VPP", "A12", "A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0"] + D +
                    ["CE#", "A10", "OE#", "A11", "A9", "A8", "A13", "PGM#", "VCC"],
    "dip28_27c256": ["VPP", "A12", "A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0"] + D +
                    ["CE#", "A10", "OE#", "A11", "A9", "A8", "A13", "A14", "VCC"],
    "dip28_27c512": ["A15", "A12", "A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0"] + D +
                    ["CE#", "A10", "OE#/VPP", "A11", "A9", "A8", "A13", "A14", "VCC"],
    "dip32_flash": ["A18", "A16", "A15", "A12", "A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0", "D0", "D1", "D2", "GND",
                    "D3", "D4", "D5", "D6", "D7", "CE#", "A10", "OE#", "A11", "A9", "A8", "A13", "A14", "A17", "WE#", "VCC"],
    "dip32_628128": ["NC", "A16", "A14", "A12", "A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0", "D0", "D1", "D2", "GND",
                     "D3", "D4", "D5", "D6", "D7", "CE#", "A10", "OE#", "A11", "A9", "A8", "A13", "WE#", "CE2", "A15", "VCC"],
    "dip32_as6c4008": ["A18", "A16", "A14", "A12", "A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0", "D0", "D1", "D2", "GND",
                       "D3", "D4", "D5", "D6", "D7", "CE#", "A10", "OE#", "A11", "A9", "A8", "A13", "WE#", "A17", "A15", "VCC"],
    "dip32_27c010": ["VPP", "A16", "A15", "A12", "A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0", "D0", "D1", "D2", "GND",
                     "D3", "D4", "D5", "D6", "D7", "CE#", "A10", "OE#", "A11", "A9", "A8", "A13", "A14", "NC", "PGM#", "VCC"],
    "dip32_27c020": ["VPP", "A16", "A15", "A12", "A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0", "D0", "D1", "D2", "GND",
                     "D3", "D4", "D5", "D6", "D7", "CE#", "A10", "OE#", "A11", "A9", "A8", "A13", "A14", "A17", "PGM#", "VCC"],
    "dip32_27c040": ["VPP", "A16", "A15", "A12", "A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0", "D0", "D1", "D2", "GND",
                     "D3", "D4", "D5", "D6", "D7", "CE#", "A10", "OE#", "A11", "A9", "A8", "A13", "A14", "A17", "A18", "VCC"],
    "dip32_27c801": ["A19", "A16", "A15", "A12", "A7", "A6", "A5", "A4", "A3", "A2", "A1", "A0", "D0", "D1", "D2", "GND",
                     "D3", "D4", "D5", "D6", "D7", "CE#", "A10", "OE#/VPP", "A11", "A9", "A8", "A13", "A14", "A17", "A18", "VCC"],
}

BUS_CODES = {"spi_nor": 1, "spi_eeprom": 2, "i2c": 3, "microwire": 4, "par_sram": 5, "par_eeprom": 6, "par_flash": 7, "par_eprom": 8}
FLAG_BITS = {"NO_POLL": 0x1, "CHIP_ERASE": 0x2, "A8_IN_OPCODE": 0x4, "SPI_BYTEPROG": 0x8, "SPI_EWSR": 0x10, "SDP_WRITE": 0x20,
             "PGM_ON_WE": 0x40, "OE_VPP": 0x80, "VCC_HI": 0x100, "SKIP_FF": 0x200, "TOGGLE_POLL": 0x400, "READONLY": 0x800,
             "SST26_ULBPR": 0}  # host-only flag


def main():
    for c in chips:
        assert c["pkg"] in PINOUTS, c["name"]
        for f in c.get("flags", []):
            assert f in FLAG_BITS, (c["name"], f)
        if c["bus"] in ("par_sram", "par_eeprom", "par_flash", "par_eprom"):
            pins = PINOUTS[c["pkg"]]
            nbits = (c["size"] - 1).bit_length()
            for b in range(nbits):
                assert any(p == f"A{b}" for p in pins), (c["name"], f"A{b} missing in {c['pkg']}")
    db = {"version": 1, "busCodes": BUS_CODES, "flagBits": FLAG_BITS, "pinouts": PINOUTS, "chips": chips}
    here = os.path.dirname(os.path.abspath(__file__))
    out = os.path.join(here, "..", "webapp", "chipdb.js")
    with open(out, "w") as f:
        f.write("/* MemProg chip database - generated by tools/gen_chipdb.py, edit that file instead */\n")
        f.write("window.MEMPROG_CHIPDB = ")
        json.dump(db, f, separators=(",", ":"))
        f.write(";\n")
    cats = {}
    for c in chips:
        cats[c["cat"]] = cats.get(c["cat"], 0) + 1
    print(f"{len(chips)} chips written to {os.path.normpath(out)}")
    for k, v in cats.items():
        print(f"  {k:16s} {v}")


if __name__ == "__main__":
    main()
