# 與 build.sh 相同：make 會產生 out/<名稱>.ll 與 out/<名稱>.wasm
CXX_TOOL = node ../tools/cxx.mjs
SRCS = opencl_vecadd.cpp
OUT = out
all: $(foreach s,$(basename $(SRCS)),$(OUT)/$(s).ll $(OUT)/$(s).wasm)
$(OUT)/%.ll: %.cpp ../common/opencl_min.h
	@mkdir -p $(OUT)
	$(CXX_TOOL) --ll -I ../common -o $@ $<
$(OUT)/%.wasm: %.cpp ../common/opencl_min.h
	@mkdir -p $(OUT)
	$(CXX_TOOL) --wasm -I ../common -o $@ $<
clean:
	rm -rf $(OUT)
.PHONY: all clean
