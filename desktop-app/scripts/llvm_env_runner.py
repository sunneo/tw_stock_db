#!/usr/bin/env python3
"""LLVM 環境的 Python 端小執行器（第一步）。由 desktop-app/renderer/src/training-bridge/llvm_env.js 以子行程呼叫。

安全邊界（寫在這裡，與 JS 端的檢查互相對照）：
  · 只接受一份 JSON（stdin）；沒有檔案路徑、沒有網路、沒有 shell。
  · 程式只能是 IR 文字（llvmlite.parse_assembly）；pass 只能是下面 PASS_MENU 的鍵，不接受任意 pass 名稱。
  · 執行方式是 MCJIT 取得 kernel 位址後以 ctypes 呼叫，簽章固定為 void kernel(double* a, double* b, double* out, i64 n)。
    這仍然是在本行程內執行原生程式碼，不是 OS 層級的沙盒；隔離靠「獨立子行程」與 JS 端的逾時（spawnSync timeout）。
  · 只用 llvmlite（隔離 venv，不裝進全域 Python）。

用法（stdin 送 JSON）：
  {"op":"eval","ir":"...","entry":"kernel","a":[...],"b":[...],"outLen":N,"n":N,"ref":[...],"sequences":[["mem2reg","dce"],...]}
     → {"results":[{"ok":true,"instrs":..,"blocks":..,"loopDepth":..,"maxAbsErr":..,"nonFinite":..,"outHead":[...],"outHash":".."} | {"ok":false,"error":".."}]}
  {"op":"time","ir":"...","entry":"kernel","a":[...],"b":[...],"outLen":N,"n":N,"sequence":[...],"calls":K,"samples":S}
     → {"ok":true,"medianNsPerCall":..,"samplesNs":[..],"instrs":..}
"""
import ctypes
import hashlib
import json
import math
import platform
import statistics
import sys
import time

import llvmlite.binding as llvm

llvm.initialize_native_target()
llvm.initialize_native_asmprinter()


def _new_target():
    # 每次都建新的 target machine：create_mcjit_compiler 會接管（並釋放）它；重用會造成 access violation。
    return llvm.Target.from_default_triple().create_target_machine(opt=2)


def _new_pass_builder(tm):
    return llvm.create_pass_builder(tm, llvm.create_pipeline_tuning_options(2))

# 封閉的 pass 選單。mem2reg 以 SROA 代替（llvmlite 沒有暴露 mem2reg；SROA 會提升可提升的 alloca）。
# licm、loop-vectorize 在 llvmlite 中沒有暴露，因此不在選單內（見 docs/PLAN.cudaweb-training-phases.md 設計說明）。
# 'o2-reference' 不是選單的一步，只給基準量測用（LLVM 預設 O2 管線），JS 端的動作選單不包含它。
PASS_MENU = {
    'mem2reg': lambda pm: pm.add_sroa_pass(),
    'instcombine': lambda pm: pm.add_instruction_combine_pass(),
    'simplifycfg': lambda pm: pm.add_simplify_cfg_pass(),
    'sroa': lambda pm: pm.add_sroa_pass(),
    'gvn': lambda pm: pm.add_new_gvn_pass(),
    'dce': lambda pm: pm.add_dead_code_elimination_pass(),
    'loop-unroll': lambda pm: pm.add_loop_unroll_pass(),
    'reassociate': lambda pm: pm.add_reassociate_pass(),
    'sccp': lambda pm: pm.add_sccp_pass(),
    'dse': lambda pm: pm.add_dead_store_elimination_pass(),
}


def _iter_functions(mod):
    for f in mod.functions:
        if not f.is_declaration:
            yield f


def _block_succ_names(bb):
    """後繼區塊名稱：br 的運算元位置固定（無條件：[dest]；條件：[cond, false, true]）；switch：[cond, default, (val, dest)*]。"""
    term = list(bb.instructions)[-1]
    ops = list(term.operands)
    if term.opcode == 'br':
        return [o.name for o in ops] if len(ops) == 1 else [ops[1].name, ops[2].name]
    if term.opcode == 'switch':
        return [ops[1].name] + [ops[i].name for i in range(3, len(ops), 2)]
    return []


def _metrics(mod):
    instrs = 0
    blocks = 0
    depth = 0
    for f in _iter_functions(mod):
        bbs = list(f.blocks)
        blocks += len(bbs)
        for bb in bbs:
            instrs += sum(1 for _ in bb.instructions)
        if not bbs:
            continue
        names = [bb.name for bb in bbs]
        succ = {bb.name: [s for s in _block_succ_names(bb)] for bb in bbs}
        pred = {n: [] for n in names}
        for n in names:
            for s in succ[n]:
                if s in pred:
                    pred[s].append(n)
        # 回邊（DFS）：到達仍在堆疊上的節點即為回邊；自然迴圈 = 能不經過表頭到達回邊起點的節點。
        entry = names[0]
        onstack, seen, back = set(), set(), []

        def dfs(u):
            seen.add(u); onstack.add(u)
            for v in succ[u]:
                if v not in succ:
                    continue
                if v in onstack:
                    back.append((u, v))
                elif v not in seen:
                    dfs(v)
            onstack.discard(u)

        dfs(entry)
        count = {n: 0 for n in names}
        for latch, header in back:
            body = {header}
            stack = [latch]
            while stack:
                x = stack.pop()
                if x in body:
                    continue
                body.add(x)
                stack.extend(pred[x])
            for x in body:
                count[x] += 1
        depth = max(depth, max(count.values()) if count else 0)
    return instrs, blocks, depth


_BIG = 1.7976931348623157e308  # 非有限值的替代（JSON 不能表示 NaN／Infinity）


def _apply(mod, sequence):
    tm = _new_target()
    pb = _new_pass_builder(tm)
    for name in sequence:
        if name == 'o2-reference':
            pb.getModulePassManager().run(mod, pb)
            continue
        if name not in PASS_MENU:
            raise ValueError('pass 不在選單內：' + str(name))
        pm = llvm.create_new_module_pass_manager()
        PASS_MENU[name](pm)
        pm.run(mod, pb)
    mod.verify()


def _jit(mod):
    mod.triple = llvm.get_default_triple()
    engine = llvm.create_mcjit_compiler(mod, _new_target())
    engine.finalize_object()
    engine.run_static_constructors()
    return engine


def _call_kernel(engine, entry, a, b, outLen, n):
    addr = engine.get_function_address(entry)
    if not addr:
        raise RuntimeError('找不到入口函式 ' + entry)
    fn = ctypes.CFUNCTYPE(None, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int64)(addr)
    ca = (ctypes.c_double * max(1, len(a)))(*a)
    cb = (ctypes.c_double * max(1, len(b)))(*b)
    co = (ctypes.c_double * max(1, outLen))()
    return fn, ca, cb, co


def op_eval(req):
    ir = req['ir']; entry = req.get('entry', 'kernel')
    a, b = req['a'], req['b']; outLen = int(req['outLen']); n = int(req['n'])
    ref = req.get('ref')
    results = []
    for seq in req['sequences']:
        try:
            mod = llvm.parse_assembly(ir)
            _apply(mod, seq)
            instrs, blocks, depth = _metrics(mod)
            engine = _jit(mod)
            fn, ca, cb, co = _call_kernel(engine, entry, a, b, outLen, n)
            fn(ctypes.addressof(ca), ctypes.addressof(cb), ctypes.addressof(co), n)
            out = list(co)[:outLen]
            nonfinite = sum(1 for x in out if not math.isfinite(x))
            maxerr = 0.0
            if ref is not None:
                if len(ref) != len(out):
                    raise ValueError('參考長度 %d 與輸出長度 %d 不同' % (len(ref), len(out)))
                for x, r in zip(out, ref):
                    if not (math.isfinite(x)) or not (math.isfinite(r)):
                        maxerr = _BIG
                        break
                    maxerr = max(maxerr, abs(x - r))
            safe = [x if math.isfinite(x) else 0.0 for x in out]
            h = hashlib.sha256(json.dumps(out).encode()).hexdigest()[:16]
            results.append({'ok': True, 'instrs': instrs, 'blocks': blocks, 'loopDepth': depth,
                            'maxAbsErr': maxerr, 'nonFinite': nonfinite, 'outHead': safe[:8], 'outHash': h})
            del engine
        except Exception as e:  # 錯誤要回報，不默默通過
            results.append({'ok': False, 'error': str(e)})
    return {'results': results}


def op_time(req):
    ir = req['ir']; entry = req.get('entry', 'kernel')
    a, b = req['a'], req['b']; outLen = int(req['outLen']); n = int(req['n'])
    calls = int(req.get('calls', 200)); samples = int(req.get('samples', 15))
    mod = llvm.parse_assembly(ir)
    _apply(mod, req['sequence'])
    instrs, _, _ = _metrics(mod)
    engine = _jit(mod)
    fn, ca, cb, co = _call_kernel(engine, entry, a, b, outLen, n)
    pa, pb_, po = ctypes.addressof(ca), ctypes.addressof(cb), ctypes.addressof(co)
    for _ in range(3):
        fn(pa, pb_, po, n)
    per = []
    for _ in range(samples):
        t0 = time.perf_counter_ns()
        for _ in range(calls):
            fn(pa, pb_, po, n)
        per.append((time.perf_counter_ns() - t0) / calls)
    return {'ok': True, 'instrs': instrs, 'medianNsPerCall': statistics.median(per), 'samplesNs': per,
            'machine': platform.processor() + ' / ' + platform.platform()}


def main():
    req = json.loads(sys.stdin.read())
    op = req.get('op')
    if op == 'eval':
        out = op_eval(req)
    elif op == 'time':
        out = op_time(req)
    else:
        out = {'ok': False, 'error': '未知 op：' + str(op)}
    sys.stdout.write(json.dumps(out))


if __name__ == '__main__':
    main()
