# 與 build.sh 相同：make 會產生 out/<名稱>.ll 與 out/<名稱>.wasm
CXX_TOOL = node ../tools/cxx.mjs
OUT = out
SRCS = opencl_vecadd opencl_icd_reduce opencl_spirv_reduce
ICD = opencl_icd_reduce opencl_spirv_reduce
all: $(foreach s,$(SRCS),$(OUT)/$(s).ll $(OUT)/$(s).wasm)
$(OUT)/%.ll: %.cpp ../common/opencl_min.h ../common/spirv_reduce_il.h
	@mkdir -p $(OUT)
	$(CXX_TOOL) --ll -I ../common -o $@ $<
	@if echo "$(ICD)" | grep -qw "$*"; then { echo '; fa-opencl: icd'; cat $@; } > $@.tmp && mv $@.tmp $@; fi
$(OUT)/%.wasm: %.cpp ../common/opencl_min.h ../common/spirv_reduce_il.h
	@mkdir -p $(OUT)
	$(CXX_TOOL) --wasm -I ../common -o $@ $<
clean:
	rm -rf $(OUT)
.PHONY: all clean
