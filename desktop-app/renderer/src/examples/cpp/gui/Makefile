# 與 build.sh 相同：make 會產生 out/<名稱>.ll 與 out/<名稱>.wasm
CXX_TOOL = node ../tools/cxx.mjs
SRCS = gtk3_widgets sdl2_gl_triangle music_player midi_player
OUT = out
all: $(foreach s,$(SRCS),$(OUT)/$(s).ll $(OUT)/$(s).wasm)
$(OUT)/%.ll: %.cpp ../common/gtk_min.h ../common/sdl2_min.h ../common/gl_min.h
	@mkdir -p $(OUT)
	$(CXX_TOOL) --ll -I ../common -o $@ $<
$(OUT)/%.wasm: %.cpp ../common/gtk_min.h ../common/sdl2_min.h ../common/gl_min.h
	@mkdir -p $(OUT)
	$(CXX_TOOL) --wasm -I ../common -o $@ $<
clean:
	rm -rf $(OUT)
.PHONY: all clean
