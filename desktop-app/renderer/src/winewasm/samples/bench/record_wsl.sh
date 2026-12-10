#!/bin/sh
# 在 WSL 原生執行每個變體、兩種規模，把 stdout 存進 expected/（比對基準）。計時只寫 stderr，不存。
# 規模：quick＝-d 16（回歸用），full＝-d 1（完整 64 MiB 等）。
cd "$(dirname "$0")" || exit 1
mkdir -p expected
for v in bench_static bench_dyn; do
  for s in 16 1; do
    ./$v -d $s > expected/$v.d$s.out 2> expected/$v.d$s.err || exit 1
  done
done
echo recorded
