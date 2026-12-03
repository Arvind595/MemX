# Builds the firmware core + virtual chips as a PC program (Linux/macOS/MSYS2)
CC ?= gcc
CFLAGS ?= -O2 -Wall -Wextra -Wno-unused-parameter -std=c99
COMMON = ../common
SRC = port_sim.c $(COMMON)/mp_core.c $(COMMON)/drv_spi.c $(COMMON)/drv_i2c.c $(COMMON)/drv_mw.c $(COMMON)/drv_par.c

memprog_sim: $(SRC) $(COMMON)/*.h mp_build_config.h
	$(CC) $(CFLAGS) -I. -I$(COMMON) -o $@ $(SRC)

clean:
	rm -f memprog_sim
