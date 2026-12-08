# 與 build.sh 相同：make 會產生 out/<名稱>.ll 與 out/<名稱>.wasm
CXX_TOOL = node ../tools/cxx.mjs
OUT = out
SRCS = opencl_vecadd opencl_icd_reduce opencl_spirv_reduce interop_cl_gl nbody3d nbody3d_cl fluid3d fluid3d_cl
ICD = opencl_icd_reduce opencl_spirv_reduce
all: $(foreach s,$(SRCS),$(OUT)/$(s).ll $(OUT)/$(s).wasm)
$(OUT)/%.ll: %.cpp ../common/opencl_min.h ../common/spirv_reduce_il.h ../common/gl_min.h ../common/sdl2_min.h ../common/nbody3d_core.h ../common/fluid3d_core.h ../common/font7x13.h
	@mkdir -p $(OUT)
	$(CXX_TOOL) --ll -I ../common -o $@ $<
	@if echo "$(ICD)" | grep -qw "$*"; then { echo '; fa-opencl: icd'; cat $@; } > $@.tmp && mv $@.tmp $@; fi
$(OUT)/%.wasm: %.cpp ../common/opencl_min.h ../common/spirv_reduce_il.h ../common/gl_min.h ../common/sdl2_min.h ../common/nbody3d_core.h ../common/fluid3d_core.h ../common/font7x13.h
	@mkdir -p $(OUT)
	$(CXX_TOOL) --wasm -I ../common -o $@ $<
clean:
	rm -rf $(OUT)
.PHONY: all clean
