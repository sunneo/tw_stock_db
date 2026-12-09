# 在終端機：make（全部編譯）、make gtk3_widgets（只編一個）、make clean
# 終端機的 make 看不到檔案時間：改了原始碼後先 make clean 再 make
CXX = clang++
CXXFLAGS = -O2
PROGS = gtk3_widgets midi_player music_player sdl2_gl_triangle

all: $(PROGS)

gtk3_widgets: gtk3_widgets.cpp
	$(CXX) $(CXXFLAGS) $< -o $@

midi_player: midi_player.cpp
	$(CXX) $(CXXFLAGS) $< -o $@

music_player: music_player.cpp
	$(CXX) $(CXXFLAGS) $< -o $@

sdl2_gl_triangle: sdl2_gl_triangle.cpp
	$(CXX) $(CXXFLAGS) $< -o $@

clean:
	rm -f $(PROGS)

.PHONY: all clean
