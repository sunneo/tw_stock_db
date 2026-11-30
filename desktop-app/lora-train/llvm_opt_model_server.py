#!/usr/bin/env python
"""llvm_opt 閉環評量用的模型伺服器（只回答字母）。由 scripts/llvm-opt-closedloop.js 以子行程啟動，逐行 JSON 通訊。

用法：python llvm_opt_model_server.py [--adapter <LoRA 目錄>]   （不給 --adapter ＝ 基礎模型 Qwen/Qwen3-0.6B）
stdin 每行：{"messages":[{role,content}...], "attempt": 0|1|2}
stdout 每行：{"reply": "..."}
- attempt 0：貪婪解碼（temperature 0）。attempt ≥ 1：取樣（temperature 0.7，種子固定＝attempt），讓重試有機會不同。
- 只生成很短的續寫（max_new_tokens=6），不啟用思考（enable_thinking=False），與 lora_common.encode 的設定一致。
- 載入的是 fp32、CPU。環境變數 LORA_THREADS 控制執行緒數。
"""
import argparse
import json
import os
import sys

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer

BASE = "Qwen/Qwen3-0.6B"


def main():
    # 強制 UTF-8（Windows 預設是 cp950，會把中文題目讀壞）
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser()
    ap.add_argument("--adapter", default="")
    ap.add_argument("--base", default=BASE)
    a = ap.parse_args()
    torch.set_num_threads(int(os.environ.get("LORA_THREADS", torch.get_num_threads())))
    tok = AutoTokenizer.from_pretrained(a.base)
    model = AutoModelForCausalLM.from_pretrained(a.base, dtype=torch.float32)
    if a.adapter:
        from peft import PeftModel
        model = PeftModel.from_pretrained(model, a.adapter)
    model.eval()
    print(json.dumps({"ready": True, "adapter": a.adapter or None}), flush=True)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        req = json.loads(line)
        text = tok.apply_chat_template(req["messages"], add_generation_prompt=True, enable_thinking=False, tokenize=False)
        ids = tok(text, return_tensors="pt", add_special_tokens=False)
        attempt = int(req.get("attempt", 0))
        gen_kw = {"max_new_tokens": 6, "pad_token_id": tok.pad_token_id or tok.eos_token_id}
        if attempt == 0:
            gen_kw.update(do_sample=False)
        else:
            torch.manual_seed(attempt)
            gen_kw.update(do_sample=True, temperature=0.7, top_p=0.95)
        with torch.no_grad():
            out = model.generate(**ids, **gen_kw)
        reply = tok.decode(out[0][ids["input_ids"].shape[1]:], skip_special_tokens=True)
        sys.stdout.write(json.dumps({"reply": reply}, ensure_ascii=False) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
