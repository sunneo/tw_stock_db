// 熱基本區塊 → WebAssembly 函式（L-M2 原型）。
//
// 形狀：進入時把 CPU 狀態（EAX..EDI、ZF SF CF OF）從客體記憶體的狀態區讀進 wasm 區域變數；
// 區塊本體放在一個 loop 裡；區塊末端是跳回自己（迴圈）就用 br_if 留在 wasm 裡迴圈，
// 否則離開 loop，把狀態寫回狀態區，回傳下一個 eip（用 select 選跳躍目標或順序的下一條）。
// call 與 ret 也在區塊末端：call 把返回位址壓進客體堆疊後回傳目標；ret 從客體堆疊彈出位址。
// 串接（B1）：靜態目標直接 call_indirect 過去。動態目標（B3）：ret 與 call 暫存器先查返回快取（直接映射，見 x86_subset.js 的 cacheBase），
// 命中才 call_indirect；未命中、位址被改寫、或深度超過 CHAIN_LIMIT，都回分派器。快取只影響速度，不影響結果。
//
// 限制（照實寫）：
//   - 客體記憶體只用 wasm 線性記憶體的邊界檢查（越界會 trap），沒有直譯器那種 stateBase 檢查。
//   - 旗標每次區塊結束都全寫回，沒有活性分析。
//   - 不處理自我修改碼：解碼快取與翻譯結果都不會失效。
//   - 同步 WebAssembly.Module 在瀏覽器主執行緒有大小限制；node 測試用同步版本，正式接到瀏覽器要改成 WebAssembly.compile。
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
  const ZF = 8, SF = 9, CF = 10, OF = 11, A = 12, B = 13, R = 14, TK = 15, NEXT = 16, EA = 17, NLOCALS = 18;
  const ESP = 4;

  function translate(block, o) {
    const body = [];
    const emit = (arr) => { for (let i = 0; i < arr.length; i++) body.push(arr[i]); };
    const S = o.stateAddr;

    // 串接（B1）：靜態目標的區塊若已編好（表中有項目），直接 call_indirect 過去，不回分派器。
    // 深度計數放在狀態區 slot 13；超過 CHAIN_LIMIT 就回分派器，避免無限遞迴堆疊。
    const chain = typeof o.slotOf === 'function';
    const DEPTH = S + 52, CHAIN_LIMIT = 200;   // 深度同時限制靜態串接與動態返回的 wasm 巢狀深度
    const chainTo = (T) => {
      const idx = o.slotOf(T);
      emit(op.i32_const(idx)); emit(op.table_get); emit(op.ref_is_null);
      emit(op.if_i32);
      emit(op.i32_const(T));                                  // 目標還沒編好：回分派器
      emit(op.else);
      emit(op.i32_const(DEPTH)); emit(op.i32_load(0)); emit(op.i32_const(CHAIN_LIMIT)); emit(op.i32_ge_u);
      emit(op.if_i32);
      emit(op.i32_const(T));                                  // 太深：回分派器
      emit(op.else);
      emit(op.i32_const(DEPTH)); emit(op.i32_const(DEPTH)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_add); emit(op.i32_store(0));
      emit(op.i32_const(idx)); emit(op.call_indirect);        // 目標的結果（它結束時的 eip）就是我們的結果
      emit(op.i32_const(DEPTH)); emit(op.i32_const(DEPTH)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i32_store(0));
      emit(op.end);                                            // 結束深度判斷
      emit(op.end);                                            // 結束「是否已編好」判斷
    };

    // 動態目標（B3）：NEXT 是客體要去的位址（ret 的返回位址、call 暫存器的值）。
    // 先查返回快取（直接映射：[cacheAddr + 8*(NEXT&255)]）；命中且深度未超過上限就 call_indirect 過去，
    // 否則把 NEXT 回給分派器。快取只是加速：位址被客體改寫、或不在快取，結果都照樣正確。
    // 結束時堆疊上是下一個 eip（i32）。
    const dynChain = () => {
      const CA = o.cacheAddr;
      emit(op.local_get(NEXT)); emit(op.i32_const(255)); emit(op.i32_and);
      emit(op.i32_const(3)); emit(op.i32_shl); emit(op.i32_const(CA)); emit(op.i32_add); emit(op.local_set(EA));
      emit(op.local_get(EA)); emit(op.i32_load(0)); emit(op.local_get(NEXT)); emit(op.i32_eq);
      emit(op.if_i32);
      emit(op.i32_const(DEPTH)); emit(op.i32_load(0)); emit(op.i32_const(CHAIN_LIMIT)); emit(op.i32_ge_u);
      emit(op.if_i32);
      emit(op.local_get(NEXT));                                // 太深：回分派器
      emit(op.else);
      emit(op.i32_const(DEPTH)); emit(op.i32_const(DEPTH)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_add); emit(op.i32_store(0));
      emit(op.local_get(EA)); emit(op.i32_load(4)); emit(op.call_indirect);
      emit(op.i32_const(DEPTH)); emit(op.i32_const(DEPTH)); emit(op.i32_load(0)); emit(op.i32_const(1)); emit(op.i32_sub); emit(op.i32_store(0));
      emit(op.end);
      emit(op.else);
      emit(op.local_get(NEXT));                                // 不在快取：回分派器（它會編譯並發佈）
      emit(op.end);
    };

    // 進入：狀態區 → 區域變數
    for (let i = 0; i < 12; i++) { emit(op.i32_const(S + 4 * i)); emit(op.i32_load(0)); emit(op.local_set(i)); }

    emit(op.loop);

    // ALU 運算（加、減、比較、inc、dec 共用）：A = 目標；B = 來源；R = A op B；設旗標；必要時寫回。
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
        emit(op.local_get(A)); emit(op.local_get(B)); emit(op.i32_xor);   // (A^B)
        emit(op.local_get(A)); emit(op.local_get(R)); emit(op.i32_xor);   // (A^R)
      } else {
        emit(op.local_get(A)); emit(op.local_get(R)); emit(op.i32_xor);   // (A^R)
        emit(op.local_get(B)); emit(op.local_get(R)); emit(op.i32_xor);   // (B^R)
      }
      emit(op.i32_and); emit(op.i32_const(0)); emit(op.i32_lt_s); emit(op.local_set(OF));
      if (write) { emit(op.local_get(R)); emit(op.local_set(d)); }
    };

    // 條件（x86 編號 0..15）→ 0/1 放在堆疊上。與 X.condJS 一致。
    const condEmit = (cc) => {
      const Zg = () => emit(op.local_get(ZF)), Sg = () => emit(op.local_get(SF));
      const Cg = () => emit(op.local_get(CF)), Og = () => emit(op.local_get(OF));
      const SxO = () => { Sg(); Og(); emit(op.i32_xor); };
      switch (cc) {
        case 0: Og(); return;
        case 1: Og(); emit(op.i32_eqz); return;
        case 2: Cg(); return;
        case 3: Cg(); emit(op.i32_eqz); return;
        case 4: Zg(); return;
        case 5: Zg(); emit(op.i32_eqz); return;
        case 6: Cg(); Zg(); emit(op.i32_or); return;
        case 7: Cg(); Zg(); emit(op.i32_or); emit(op.i32_eqz); return;
        case 8: Sg(); return;
        case 9: Sg(); emit(op.i32_eqz); return;
        case 12: SxO(); return;
        case 13: SxO(); emit(op.i32_eqz); return;
        case 14: SxO(); Zg(); emit(op.i32_or); return;
        case 15: SxO(); Zg(); emit(op.i32_or); emit(op.i32_eqz); return;
        default: throw new Error('translate: bad cc ' + cc);
      }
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
        case 'push':
          emit(op.local_get(ESP)); emit(op.i32_const(4)); emit(op.i32_sub); emit(op.local_set(ESP));
          emit(op.local_get(ESP)); emit(op.local_get(ins.s)); emit(op.i32_store(0));
          break;
        case 'pop':
          emit(op.local_get(ESP)); emit(op.i32_load(0)); emit(op.local_set(ins.d));
          emit(op.local_get(ESP)); emit(op.i32_const(4)); emit(op.i32_add); emit(op.local_set(ESP));
          break;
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
        case 'call':
        case 'calli':
          if (ins !== last) throw new Error('internal: terminal not last');
          break;
        default: throw new Error('translate: unknown op ' + ins.op);
      }
    }

    // 末端
    let nextMode; // 'select' | 'static' | 'self-jmp' | 'ret' | 'int'
    let target = 0, fall = 0, vec = 0;
    if (block.end === 'ret') {
      emit(op.local_get(ESP)); emit(op.i32_load(0)); emit(op.local_set(NEXT));
      emit(op.local_get(ESP)); emit(op.i32_const(4)); emit(op.i32_add); emit(op.local_set(ESP));
      nextMode = 'ret';
    } else if (block.end === 'call') {
      // 壓入返回位址（順序的下一條），然後回傳目標
      target = last.target; fall = block.fall;
      emit(op.local_get(ESP)); emit(op.i32_const(4)); emit(op.i32_sub); emit(op.local_set(ESP));
      emit(op.local_get(ESP)); emit(op.i32_const(fall)); emit(op.i32_store(0));
      nextMode = 'static';
    } else if (block.end === 'calli') {
      // 間接 call：先讀目標（暫存器可能就是 esp），再壓返回位址，然後動態跳過去
      emit(op.local_get(last.s)); emit(op.local_set(NEXT));
      emit(op.local_get(ESP)); emit(op.i32_const(4)); emit(op.i32_sub); emit(op.local_set(ESP));
      emit(op.local_get(ESP)); emit(op.i32_const(block.fall)); emit(op.i32_store(0));
      nextMode = 'dyn';
    } else if (block.end === 'jcc') {
      target = last.target; fall = block.fall;
      if (last.cc === -1) {
        nextMode = target === block.start ? 'self-jmp' : 'static';
      } else {
        condEmit(last.cc); emit(op.local_set(TK));
        if (target === block.start) { emit(op.local_get(TK)); emit(op.br_if(0)); }
        nextMode = 'select';
      }
    } else if (block.end === 'int') {
      fall = block.fall; nextMode = 'int'; vec = last.vec;
    } else {
      fall = block.fall; nextMode = 'static';
    }

    emit(op.end); // 結束 loop

    // 離開：區域變數 → 狀態區
    for (let i = 0; i < 12; i++) { emit(op.i32_const(S + 4 * i)); emit(op.local_get(i)); emit(op.i32_store(0)); }

    if (nextMode === 'int') {
      emit(op.i32_const(S + 48)); emit(op.i32_const(vec)); emit(op.i32_store(0));
      emit(op.i32_const(fall));
    } else if (nextMode === 'ret' || nextMode === 'dyn') {
      if (chain) dynChain(); else emit(op.local_get(NEXT));
    } else if (nextMode === 'select') {
      if (chain) {
        emit(op.local_get(TK)); emit(op.if_i32);
        chainTo(target);
        emit(op.else);
        chainTo(fall);
        emit(op.end);
      } else {
        emit(op.i32_const(target)); emit(op.i32_const(fall)); emit(op.local_get(TK)); emit(op.select);
      }
    } else if (nextMode === 'self-jmp') {
      emit(op.i32_const(target));
    } else if (nextMode === 'static') {
      const t = block.end === 'jcc' || block.end === 'call' ? target : fall;
      if (chain) chainTo(t); else emit(op.i32_const(t));
    }
    emit(op.ret);

    return E.buildBlockModule({
      minPages: o.minPages, nLocals: NLOCALS, body,
      tableMin: chain ? o.tableLength() : undefined,
    });
  }

  // 工廠：給 X86Cpu.jitFactory 用。回傳 wasm 的 blk 函式。
  function makeFactory() {
    return function (cpu, eip) {
      const scan = X.scanBlock((a) => cpu.decodeAt(a), eip);
      const chain = !!cpu.table;
      const bytes = translate(scan, {
        stateAddr: cpu.stateBase, minPages: cpu.memBytes / 65536, cacheAddr: cpu.cacheBase,
        slotOf: chain ? (e) => cpu.slotOf(e) : undefined,
        tableLength: () => (chain ? cpu.table.length : 0),
      });
      const mod = new WebAssembly.Module(bytes);
      const env = { mem: cpu.memory };
      if (chain) env.tbl = cpu.table;
      const inst = new WebAssembly.Instance(mod, { env });
      const fn = inst.exports.blk;
      fn.wasmBytes = bytes.length;
      if (chain) cpu.setSlot(eip, fn);   // 發佈到串接表：之後其他區塊可以直接過來
      return fn;
    };
  }

  return { translate, makeFactory, NLOCALS };
}));
