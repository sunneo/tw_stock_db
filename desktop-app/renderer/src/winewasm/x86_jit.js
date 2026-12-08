// 熱基本區塊 → WebAssembly 函式（W1 的 L0 原型）。
//
// 形狀：進入時把 CPU 狀態（EAX..EDI、ZF SF CF OF）從客體記憶體的狀態區讀進 wasm 區域變數；
// 區塊本體放在一個 loop 裡；區塊末端是跳回自己（迴圈）就用 br_if 留在 wasm 裡迴圈，
// 否則離開 loop，把狀態寫回狀態區，回傳下一個 eip（用 select 選跳躍目標或順序的下一條）。
// 所以熱迴圈整個在 wasm 裡跑，不會每圈回到 JS 分派器。
//
// 限制（L0，照實寫）：
//   - 客體記憶體只用 wasm 線性記憶體的邊界檢查（越界會 trap），沒有直譯器那種 stateBase 檢查。
//   - 旗標每次區塊結束都全寫回，沒有活性分析。
//   - 不處理自我修改碼：解碼快取與翻譯結果都不會失效。
//   - 同步 WebAssembly.Module 在瀏覽器主執行緒有大小限制（Chrome 對 >4KB 的同步編譯會拒絕）；
//     這裡在 node 測試用同步版本，正式接到瀏覽器要改成 WebAssembly.compile（非同步）。
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory(require('./wasm_emit.js'), require('./x86_subset.js'));
  } else {
    root.WineX86Jit = factory(root.WineWasmEmit, root.WineX86Subset);
  }
}(typeof self !== 'undefined' ? self : this, function (E, X) {
  'use strict';
  const op = E.op;

  // 區域變數編號：0..7 是 EAX..EDI，8..11 是 ZF SF CF OF，之後是暫存。
  const ZF = 8, SF = 9, CF = 10, OF = 11, A = 12, B = 13, R = 14, TK = 15, NEXT = 16, NLOCALS = 17;
  const ESP = 4;

  function translate(block, o) {
    const body = [];
    const emit = (arr) => { for (let i = 0; i < arr.length; i++) body.push(arr[i]); };
    const S = o.stateAddr;

    // 進入：狀態區 → 區域變數
    for (let i = 0; i < 12; i++) { emit(op.i32_const(S + 4 * i)); emit(op.i32_load(0)); emit(op.local_set(i)); }

    emit(op.loop);

    // 一條 ALU 運算（加、減、比較、inc、dec 共用）：A = 目標；B = 來源；R = A op B；設旗標；必要時寫回。
    const alu = (isSub, write, d, src, keepCF) => {
      emit(op.local_get(d)); emit(op.local_set(A));
      if (src.imm !== undefined) emit(op.i32_const(src.imm)); else emit(op.local_get(src.reg));
      emit(op.local_set(B));
      emit(op.local_get(A)); emit(op.local_get(B)); emit(isSub ? op.i32_sub : op.i32_add); emit(op.local_set(R));
      emit(op.local_get(R)); emit(op.i32_eqz); emit(op.local_set(ZF));
      emit(op.local_get(R)); emit(op.i32_const(0)); emit(op.i32_lt_s); emit(op.local_set(SF));
      if (!keepCF) {
        if (isSub) { emit(op.local_get(A)); emit(op.local_get(B)); }
        else { emit(op.local_get(R)); emit(op.local_get(A)); }
        emit(op.i32_lt_u); emit(op.local_set(CF));
      }
      if (isSub) {
        // OF = ((A^B)&(A^R)) < 0
        emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_xor);
        emit(op.local_get(A)); emit(op.local_get(R)); emit(op.i32_xor);
      } else {
        // OF = ((A^R)&(B^R)) < 0
        emit(op.local_get(A)); emit(op.local_get(R)); emit(op.i32_xor);
        emit(op.local_get(B)); emit(op.local_get(R)); emit(op.i32_xor);
      }
      emit(op.i32_and); emit(op.i32_const(0)); emit(op.i32_lt_s); emit(op.local_set(OF));
      if (write) { emit(op.local_get(R)); emit(op.local_set(d)); }
    };

    const instrs = block.instrs;
    const last = instrs[instrs.length - 1];
    for (let k = 0; k < instrs.length; k++) {
      const ins = instrs[k];
      switch (ins.op) {
        case 'movi': emit(op.i32_const(ins.imm)); emit(op.local_set(ins.d)); break;
        case 'movrr': emit(op.local_get(ins.s)); emit(op.local_set(ins.d)); break;
        case 'load': emit(op.local_get(ins.base)); emit(op.i32_load(0)); emit(op.local_set(ins.d)); break;
        case 'store': emit(op.local_get(ins.base)); emit(op.local_get(ins.s)); emit(op.i32_store(0)); break;
        case 'alu':
          alu(ins.alu !== 'add', ins.alu !== 'cmp', ins.d,
            ins.imm !== null ? { imm: ins.imm } : { reg: ins.s }, false);
          break;
        case 'incdec':
          alu(ins.delta < 0, true, ins.d, { imm: 1 }, true);
          break;
        case 'jcc':
        case 'ret':
        case 'int':
          if (ins !== last) throw new Error('internal: terminal not last');
          break;
        default: throw new Error('translate: unknown op ' + ins.op);
      }
    }

    // 末端：決定要不要在 wasm 裡迴圈
    let nextMode; // 'self-loop' | 'select' | 'static' | 'ret'
    let target = 0, fall = 0, vec = 0;
    if (block.end === 'ret') {
      // 放在 loop 裡：彈出返回位址，ESP += 4
      emit(op.local_get(ESP)); emit(op.i32_load(0)); emit(op.local_set(NEXT));
      emit(op.local_get(ESP)); emit(op.i32_const(4)); emit(op.i32_add); emit(op.local_set(ESP));
      nextMode = 'ret';
    } else if (block.end === 'jcc') {
      target = last.target; fall = block.fall;
      if (last.cc === 'jmp') {
        nextMode = target === block.start ? 'self-jmp' : 'static';
      } else {
        if (last.cc === 'e') { emit(op.local_get(ZF)); emit(op.local_set(TK)); }
        else { emit(op.local_get(ZF)); emit(op.i32_eqz); emit(op.local_set(TK)); }
        if (target === block.start) {
          emit(op.local_get(TK)); emit(op.br_if(0));   // 跳回自己：留在 wasm 迴圈
          nextMode = 'select';
        } else {
          nextMode = 'select';
        }
      }
    } else if (block.end === 'int') {
      fall = block.fall;
      nextMode = 'int';
      vec = last.vec;
    } else {
      fall = block.fall;
      nextMode = 'static';
    }

    emit(op.end); // 結束 loop

    // 離開：區域變數 → 狀態區
    for (let i = 0; i < 12; i++) { emit(op.i32_const(S + 4 * i)); emit(op.local_get(i)); emit(op.i32_store(0)); }

    if (nextMode === 'int') {
      // 中斷：向量寫進狀態區（slot 12），回傳順序的下一條；由分派器呼叫 onInt
      emit(op.i32_const(S + 48)); emit(op.i32_const(vec)); emit(op.i32_store(0));
      emit(op.i32_const(fall));
    } else if (nextMode === 'ret') {
      emit(op.local_get(NEXT));
    } else if (nextMode === 'select') {
      // cond ? target : fall
      emit(op.i32_const(target)); emit(op.i32_const(fall)); emit(op.local_get(TK)); emit(op.select);
    } else if (nextMode === 'self-jmp') {
      emit(op.i32_const(target));
    } else if (nextMode === 'static') {
      emit(op.i32_const(block.end === 'jcc' ? target : fall));
    }
    emit(op.ret);

    return E.buildBlockModule({ minPages: o.minPages, nLocals: NLOCALS, body });
  }

  // 工廠：給 X86Cpu.jitFactory 用。cpu 是 X86Cpu 實例，eip 是區塊起點。回傳 wasm 的 blk 函式。
  function makeFactory() {
    return function (cpu, eip) {
      const scan = X.scanBlock((a) => cpu.decodeAt(a), eip);
      const bytes = translate(scan, { stateAddr: cpu.stateBase, minPages: cpu.memBytes / 65536 });
      const mod = new WebAssembly.Module(bytes);
      const inst = new WebAssembly.Instance(mod, { env: { mem: cpu.memory } });
      const fn = inst.exports.blk;
      fn.wasmBytes = bytes.length;
      return fn;
    };
  }

  return { translate, makeFactory, NLOCALS };
}));
