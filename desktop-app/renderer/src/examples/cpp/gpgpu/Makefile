# 在終端機：make（全部編譯）、make fluid3d（只編一個）、make clean
# 終端機的 make 看不到檔案時間：改了原始碼後先 make clean 再 make
CXX = clang++
CXXFLAGS = -O2
PROGS = fluid3d fluid3d_cl interop_cl_gl nbody3d nbody3d_cl opencl_icd_reduce opencl_spirv_reduce opencl_vecadd

all: $(PROGS)

fluid3d: fluid3d.cpp
	$(CXX) $(CXXFLAGS) $< -o $@

fluid3d_cl: fluid3d_cl.cpp
	$(CXX) $(CXXFLAGS) $< -o $@

interop_cl_gl: interop_cl_gl.cpp
	$(CXX) $(CXXFLAGS) $< -o $@

nbody3d: nbody3d.cpp
	$(CXX) $(CXXFLAGS) $< -o $@

nbody3d_cl: nbody3d_cl.cpp
	$(CXX) $(CXXFLAGS) $< -o $@

opencl_icd_reduce: opencl_icd_reduce.cpp
	$(CXX) $(CXXFLAGS) $< -o $@

opencl_spirv_reduce: opencl_spirv_reduce.cpp
	$(CXX) $(CXXFLAGS) $< -o $@

opencl_vecadd: opencl_vecadd.cpp
	$(CXX) $(CXXFLAGS) $< -o $@

clean:
	rm -f $(PROGS)

.PHONY: all clean
