# ====================================================================
# CodeCraft C Backend Execution Engine - Makefile
# ====================================================================

CC ?= gcc
CFLAGS ?= -O2 -Wall -Wextra -std=c11 -I.
AR ?= ar
ARFLAGS ?= rcs

TARGET_WRAPPER = compiler_wrapper.exe
LIB_TRACER = libtracer.a

SRC_WRAPPER = compiler_wrapper.c json_serializer.c
SRC_TRACER = memory_tracer.c json_serializer.c
OBJ_TRACER = memory_tracer.o json_serializer.o

all: $(TARGET_WRAPPER) $(LIB_TRACER)

$(TARGET_WRAPPER): $(SRC_WRAPPER)
	$(CC) $(CFLAGS) -o $@ $(SRC_WRAPPER)

$(LIB_TRACER): $(OBJ_TRACER)
	$(AR) $(ARFLAGS) $@ $^

%.o: %.c
	$(CC) $(CFLAGS) -c $< -o $@

test: $(TARGET_WRAPPER) test_sample.c
	@echo "Running verification test on test_sample.c..."
	./$(TARGET_WRAPPER) --run test_sample.c

clean:
	rm -f *.o *.a *.exe *.inst.c
