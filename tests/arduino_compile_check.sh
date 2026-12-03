#!/bin/sh
# Compiles every Arduino sketch for ATmega328P (Uno/Nano) with avr-gcc and the
# ArduinoCore-avr sources, without the Arduino IDE. Reports flash/RAM usage.
#   tests/arduino_compile_check.sh /path/to/ArduinoCore-avr
set -e
CORE=${1:?path to ArduinoCore-avr}
ROOT=$(cd "$(dirname "$0")/.." && pwd)
OUT=${TMPDIR:-/tmp}/memprog_avr
FLAGS="-mmcu=atmega328p -DF_CPU=16000000L -DARDUINO=10819 -DARDUINO_AVR_UNO -DARDUINO_ARCH_AVR -Os -ffunction-sections -fdata-sections"
INC="-I$CORE/cores/arduino -I$CORE/variants/standard -I$CORE/libraries/SPI/src"
rm -rf "$OUT"; mkdir -p "$OUT/core"
for f in "$CORE"/cores/arduino/*.c; do avr-gcc $FLAGS $INC -std=gnu11 -c "$f" -o "$OUT/core/$(basename "$f").o"; done
for f in "$CORE"/cores/arduino/*.cpp "$CORE"/libraries/SPI/src/SPI.cpp; do avr-g++ $FLAGS $INC -std=gnu++11 -fno-exceptions -fno-threadsafe-statics -c "$f" -o "$OUT/core/$(basename "$f").o"; done
for f in "$CORE"/cores/arduino/*.S; do avr-gcc $FLAGS $INC -x assembler-with-cpp -c "$f" -o "$OUT/core/$(basename "$f").o"; done
avr-gcc-ar rcs "$OUT/core.a" "$OUT"/core/*.o
for d in "$ROOT"/firmware/arduino/*/; do
  n=$(basename "$d"); o="$OUT/$n"; mkdir -p "$o"
  { echo '#include <Arduino.h>'; cat "$d/$n.ino"; } > "$o/$n.ino.cpp"
  avr-g++ $FLAGS $INC -I"$d" -std=gnu++11 -Wall -Wextra -fno-exceptions -c "$o/$n.ino.cpp" -o "$o/ino.o"
  for c in "$d"/*.c; do avr-gcc $FLAGS $INC -I"$d" -std=gnu11 -Wall -Wextra -c "$c" -o "$o/$(basename "$c").o"; done
  for c in "$d"/*.cpp; do avr-g++ $FLAGS $INC -I"$d" -std=gnu++11 -Wall -Wextra -fno-exceptions -c "$c" -o "$o/$(basename "$c").o"; done
  avr-gcc -mmcu=atmega328p -Os -Wl,--gc-sections "$o"/*.o "$OUT/core.a" -lm -o "$o/$n.elf"
  avr-size -C --mcu=atmega328p "$o/$n.elf" | grep -E "Program|Data" | sed "s/^/  $n: /"
done
