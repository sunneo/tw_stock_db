#!/bin/sh
# 建置 gpgpu/*.cpp → .ll 與 .wasm（需要 @yowasp/clang，見 ../tools/cxx.mjs 與 CLANG_BUNDLE）。
# 用法：sh build.sh [輸出資料夾，預設 out]
# ICD 模式的範例（opencl_icd_reduce、opencl_spirv_reduce）會在 .ll 第一行加 "; fa-opencl: icd"。
set -e
cd "$(dirname "$0")"
OUT=${1:-out}
mkdir -p "$OUT"
for src in opencl_vecadd opencl_icd_reduce opencl_spirv_reduce interop_cl_gl nbody3d nbody3d_cl fluid3d fluid3d_cl; do
  node ../tools/cxx.mjs --ll   -I ../common -o "$OUT/$src.ll"   "$src.cpp"
  node ../tools/cxx.mjs --wasm -I ../common -o "$OUT/$src.wasm" "$src.cpp"
done
for src in opencl_icd_reduce opencl_spirv_reduce; do
  { echo '; fa-opencl: icd'; cat "$OUT/$src.ll"; } > "$OUT/$src.ll.tmp" && mv "$OUT/$src.ll.tmp" "$OUT/$src.ll"
done
echo "gpgpu: 完成 → $OUT"
