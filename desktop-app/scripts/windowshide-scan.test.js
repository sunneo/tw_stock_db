'use strict';
// windowsHide 棘輪測試：啟動外部程式的呼叫必須在同一個呼叫的選項裡寫 windowsHide: true（見 scripts/windowshide-scan.js）。
// 既有的違規記在 BASELINE（每個檔案的數量）：可以減少，不能增加；新檔案或增加的數量都會失敗，並列出那幾行。
// 清掉一處違規後，請把 BASELINE 對應的數字減少（或刪掉該檔）。
// 執行：node scripts/windowshide-scan.test.js
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ROOT, listSourceFiles, findViolations } = require('./windowshide-scan.js');

// 基準（2026-12-02 掃描）：檔案 → 違規數。主行程 main.js／main-ext.js 與多數測試、dev 腳本尚未修。
const BASELINE = {
  "computer-use-linux.js": 2,
  "judge-runner.js": 1,
  "lora-train/gen/gen_code_split.js": 1,
  "main-ext.js": 3,
  "main.js": 2,
  "renderer/src/algo/matrix_adaptive_huffman.test.js": 1,
  "renderer/src/algo/matrix_blocks.test.js": 1,
  "renderer/src/algo/matrix_bytes.test.js": 1,
  "renderer/src/algo/matrix_checksum.test.js": 1,
  "renderer/src/algo/matrix_dyn.test.js": 1,
  "renderer/src/algo/matrix_edit.test.js": 1,
  "renderer/src/algo/matrix_fgk.test.js": 1,
  "renderer/src/algo/matrix_image.test.js": 1,
  "renderer/src/algo/matrix_jpeg_entropy.test.js": 1,
  "renderer/src/algo/matrix_list.test.js": 1,
  "renderer/src/algo/matrix_lzma.test.js": 2,
  "renderer/src/algo/matrix_petri.test.js": 1,
  "renderer/src/algo/matrix_range.test.js": 1,
  "renderer/src/algo/matrix_regex.test.js": 1,
  "renderer/src/algo/matrix_sketch.test.js": 1,
  "renderer/src/algo/matrix_spec.test.js": 1,
  "renderer/src/algo/matrix_structure.test.js": 2,
  "renderer/src/algo/matrix_text.test.js": 1,
  "renderer/src/algo/matrix_vm_blocks.test.js": 2,
  "renderer/src/algo/matrix_vm_ops.test.js": 4,
  "renderer/src/algo/matrix_wire.test.js": 2,
  "renderer/src/behavior/tests/samples/sample.js": 1,
  "renderer/src/catalog/extract_py.test.js": 4,
  "renderer/src/catalog/probe_core.test.js": 2,
  "renderer/src/catalog/stub_to_types.test.js": 2,
  "renderer/src/deck/rpg_plan.js": 2,
  "renderer/src/game/game_sim.js": 3,
  "renderer/src/gpgpu/core/cl_backend_py.test.js": 3,
  "renderer/src/gpgpu/core/cl_real_layer.test.js": 2,
  "renderer/src/gpgpu/opencl/clc_js_test.js": 3,
  "renderer/src/gpgpu/tests/run.js": 1,
  "renderer/src/guitpl/guitpl_ai.test.js": 1,
  "renderer/src/guitpl/yaml_core.test.js": 1,
  "renderer/src/ir/fa_struct.test.js": 5,
  "renderer/src/ir/ir.test.js": 3,
  "renderer/src/ir/ir_behavior.test.js": 2,
  "renderer/src/ir/ir_blocks.test.js": 1,
  "renderer/src/ir/ir_cpp_ops.test.js": 5,
  "renderer/src/ir/ir_design.test.js": 1,
  "renderer/src/ir/ir_design_edit.test.js": 1,
  "renderer/src/ir/ir_in_brace.test.js": 2,
  "renderer/src/ir/ir_in_brace_idioms.test.js": 2,
  "renderer/src/ir/ir_in_csharp_idioms.test.js": 2,
  "renderer/src/ir/ir_in_perl.test.js": 2,
  "renderer/src/ir/ir_in_perl_idioms.test.js": 2,
  "renderer/src/ir/ir_in_ruby.test.js": 2,
  "renderer/src/ir/ir_in_ruby_idioms.test.js": 2,
  "renderer/src/ir/ir_in_typed.test.js": 2,
  "renderer/src/ir/ir_out_more.test.js": 4,
  "renderer/src/ir/ir_out_opencl.test.js": 2,
  "renderer/src/ir/ir_overflow.test.js": 1,
  "renderer/src/ir/ir_perl_bool.test.js": 3,
  "renderer/src/ir/ir_types.test.js": 4,
  "renderer/src/ir/ir_wire.test.js": 2,
  "renderer/src/ir/ir_wire2.test.js": 2,
  "renderer/src/ir/json_struct.test.js": 6,
  "renderer/src/musiclib/musiclib_chip_spc_mp3_test.js": 3,
  "renderer/src/musiclib/musiclib_extract_nes_census.js": 1,
  "renderer/src/recipe/code_optimize.test.js": 1,
  "renderer/src/recipe/code_patch.test.js": 7,
  "renderer/src/recipe/code_patch_repair.test.js": 3,
  "renderer/src/recipe/code_patch_wire.test.js": 2,
  "renderer/src/studio-lib/host/ext_job_core.js": 1,
  "renderer/src/studio-lib/tests/c_layer/compare.js": 1,
  "renderer/src/studio-lib/tests/core/image_text_dataset_test.js": 1,
  "renderer/src/studio-lib/tests/host/backend_cpu_py.test.js": 1,
  "renderer/src/studio-lib/tests/host/diffusion_port_job_test.js": 1,
  "renderer/src/studio-lib/tests/host/dsl_expr_core.test.js": 2,
  "renderer/src/studio-lib/tests/legacy/diffusion_ckpt_interop.legacy.js": 1,
  "renderer/src/studio-lib/tests/legacy/diffusion_cond_parity.legacy.js": 2,
  "renderer/src/studio-lib/tests/legacy/diffusion_device_ckpt.legacy.js": 2,
  "renderer/src/studio-lib/tests/legacy/diffusion_gen.legacy.js": 2,
  "renderer/src/studio-lib/tests/legacy/diffusion_sample.legacy.js": 2,
  "renderer/src/studio-lib/tests/run.js": 1,
  "renderer/src/studio-lib/tests/support/py_torch.js": 1,
  "renderer/src/studio/cpu_py_integration.test.js": 2,
  "renderer/src/studio/domain_e2e.test.js": 2,
  "renderer/src/studio/sym_studio.test.js": 1,
  "renderer/src/uml/domain_avbits.test.js": 4,
  "renderer/src/uml/domain_bmpx.test.js": 1,
  "renderer/src/uml/domain_fresh_holdout.test.js": 1,
  "renderer/src/uml/domain_fresh_holdout_v2.test.js": 1,
  "renderer/src/uml/domain_fresh_holdout_v3.test.js": 1,
  "renderer/src/uml/domain_gif.test.js": 1,
  "renderer/src/uml/domain_inflate.test.js": 1,
  "renderer/src/uml/domain_jpeg.test.js": 1,
  "renderer/src/uml/domain_lzma.test.js": 1,
  "renderer/src/uml/domain_par_codegen.test.js": 1,
  "renderer/src/uml/domain_pcx.test.js": 1,
  "renderer/src/uml/domain_png.test.js": 1,
  "renderer/src/uml/domain_tarx.test.js": 1,
  "renderer/src/uml/glue_core.test.js": 2,
  "renderer/src/uml/py_blocks_bits.test.js": 2,
  "renderer/src/uml/py_lessons.test.js": 1,
  "renderer/src/uml/py_paradigms.test.js": 4,
  "scripts/aidoc-tests/elf.test.js": 1,
  "scripts/bench/portable_bench.js": 1,
  "scripts/cleanup-orphans.js": 1,
  "scripts/cleanup-orphans.test.js": 2,
  "scripts/coding-edit.test.js": 1,
  "scripts/coding-tools.itest.js": 6,
  "scripts/computer-tests/electron.itest.js": 3,
  "scripts/computer-tests/vnc.itest.js": 2,
  "scripts/computer-tests/x11.itest.js": 16,
  "scripts/computer-tests/xenv.js": 5,
  "scripts/eval/bc-capture-pipeline.js": 1,
  "scripts/eval/bc-upload-pipeline.js": 1,
  "scripts/eval/cabac-ipcm-ffmpeg.js": 2,
  "scripts/eval/cabac-pskip-ffmpeg.js": 2,
  "scripts/eval/code-slash.run.js": 2,
  "scripts/eval/cudaweb_gpu.run.js": 1,
  "scripts/eval/cudaweb_head_desktop.run.js": 2,
  "scripts/eval/dit_parity_ref.js": 2,
  "scripts/eval/native_all_models_bench/run_each.js": 2,
  "scripts/eval/native_all_models_bench/run_wasm.js": 1,
  "scripts/eval/native_audio_e2e.js": 1,
  "scripts/eval/native_old_layout_install.js": 3,
  "scripts/eval/native_sdxs/run_wasm_stages.js": 1,
  "scripts/eval/p2_pretrain_cpu_check.js": 1,
  "scripts/eval/run_interleaved.js": 1,
  "scripts/eval/studio_firstrun.run.js": 2,
  "scripts/harness-tests/consensus.test.js": 4,
  "scripts/harness-tests/haiku-experiment.js": 1,
  "scripts/harness-tests/portable.test.js": 1,
  "scripts/harness-tests/teacher_gate.test.js": 4,
  "scripts/knowledge-tests/knowledge_native.test.js": 1,
  "scripts/knowledge-tests/knowledge_native_bench.js": 1,
  "scripts/llvm-opt-closedloop.js": 1,
  "scripts/make-live-patch.js": 3,
  "scripts/publish-manifest.js": 1,
  "scripts/release-version.js": 1,
  "scripts/run-core-tests.js": 9,
  "scripts/sf-slim.js": 1,
  "scripts/training-studio.js": 1,
  "scripts/voice-tests/voiceprint_measure.js": 1,
  "scripts/web-cold-load-headless.js": 3,
  "scripts/yt-dlp-contract-precheck.js": 1,
  "skills/weak-model-harness/scripts/bridge/bridge.js": 1,
  "skills/weak-model-harness/scripts/teacher_gate.js": 2,
  "skills/weak-model-harness/scripts/teacher_speed.test.js": 1,
  "tests/native/find_installed_runtime.test.js": 2,
  "tests/native/native_lora_merge.test.js": 3,
  "tests/native/native_slot_retry.test.js": 1,
  "tests/parallel/par-demo.test.js": 7,
};

test('啟動外部程式的呼叫不得新增缺 windowsHide 的（棘輪：不增加，可以減少）', () => {
  const bad = findViolations(listSourceFiles(ROOT, []));
  const by = {};
  for (const b of bad) { const f = b.split(':')[0]; (by[f] = by[f] || []).push(b); }
  const problems = [];
  for (const f of Object.keys(by)) {
    const allowed = BASELINE[f] || 0;
    if (by[f].length > allowed) problems.push(f + '：' + by[f].length + ' 處，基準 ' + allowed + ' 處；缺的：\n    ' + by[f].join('\n    '));
  }
  assert.deepEqual(problems, [], '新增了缺 windowsHide 的啟動呼叫：\n  ' + problems.join('\n  '));
});

test('基準裡的檔案數量不超過實際（清掉違規時請同步減少基準）', () => {
  const bad = findViolations(listSourceFiles(ROOT, []));
  const by = {};
  for (const b of bad) { const f = b.split(':')[0]; by[f] = (by[f] || 0) + 1; }
  const stale = Object.keys(BASELINE).filter((f) => (by[f] || 0) < BASELINE[f]);
  assert.deepEqual(stale, [], '以下檔案的違規已減少，請把 BASELINE 改成實際數字：' + stale.join('、'));
});

test('掃描器自我測試：抓得到缺的、放行有的、略過字串裡的字', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whs-'));
  const f = path.join(dir, 'x.js');
  fs.writeFileSync(f, [
    "const a = cp.spawn('py', ['x'], { stdio: 'ignore' });",
    "const b = cp.spawn('py', ['x'], { stdio: 'ignore', windowsHide: true });",
    "const c = execFileSync('git', ['x']);",
    "const d = cp.spawnSync('tk', [], { windowsHide:true, timeout: 5 });",
    "const s = 'spawn(\"nope\")'; const r = /x/.exec(s);",
    "const v = cp.spawn('py', [], opts);",
  ].join('\n'));
  const bad = findViolations([f]);
  assert.equal(bad.length, 3, JSON.stringify(bad));
  assert.match(bad[0], /:1 spawn/);
  assert.match(bad[1], /:3 execFileSync/);
  assert.match(bad[2], /:6 spawn/);
});
