# 在終端機：make（全部編譯）、make sdl2_piano（只編一個）、make clean
# 終端機的 make 看不到檔案時間：改了原始碼後先 make clean 再 make
CXX = clang++
CXXFLAGS = -O2
PROGS = sdl2_piano sdl2_pong

all: $(PROGS)

sdl2_piano: sdl2_piano.cpp
	$(CXX) $(CXXFLAGS) $< -o $@

sdl2_pong: sdl2_pong.cpp
	$(CXX) $(CXXFLAGS) $< -o $@

clean:
	rm -f $(PROGS)

.PHONY: all clean
