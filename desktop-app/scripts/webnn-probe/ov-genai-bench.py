# 原生 OpenVINO GenAI（LLMPipeline）Qwen3 量測（2026-12-05，worker webnn-npu-root-cause）。
# 只用 ai-temp\openvino-env 的 Python（-I 隔離）。每個（模型，裝置）一個行程：
#   1. 冷啟動：清空 CACHE_DIR 後建立 LLMPipeline（編譯）；2. 熱啟動：同 CACHE_DIR 再建立一次。
#   3. 兩個固定提示詞各一次（同一 chat 模板、思考關閉），128 個 token，貪婪、忽略 EOS。
#   4. 效率：首 token 時間（串流 callback）、解碼 tok/s（第一個提示詞，暖機後 3 次中位數）。
# 用法：
#   ai-temp\openvino-env\Scripts\python.exe -I -X utf8 ov-genai-bench.py <model_dir> <DEVICE> <cache_dir> <out_jsonl> [prompt_id...]
# 每行輸出一個 JSON（事件）；解碼時間窗以 ISO（本地）時間記錄，供 NPU／iGPU 取樣對齊。
import json, os, shutil, statistics, sys, time, datetime

import openvino_genai as og

PROMPTS = {
    "chat1": "<|im_start|>user\n台灣的首都是哪裡？<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n",
    "chat2": "<|im_start|>user\n日本的首都是哪裡？<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n",
}
N_NEW = 128
model_dir, device, cache_dir, out_path = sys.argv[1:5]
prompt_ids = sys.argv[5:] or ["chat1", "chat2"]
out = open(out_path, "a", encoding="utf-8")


def emit(**kw):
    kw["t"] = datetime.datetime.now().isoformat(timespec="milliseconds")
    out.write(json.dumps(kw, ensure_ascii=False) + "\n")
    out.flush()


def make_pipe(tag):
    cfg = {"CACHE_DIR": cache_dir}
    t0 = time.perf_counter()
    try:
        pipe = og.LLMPipeline(model_dir, device, **cfg)
    except Exception as e:  # 逐字記錄
        emit(event="create_error", tag=tag, error=str(e)[:300])
        return None, None
    ms = (time.perf_counter() - t0) * 1000
    emit(event="create", tag=tag, device=device, ms=round(ms, 1))
    return pipe, ms


def gen(pipe, prompt, tag):
    first = {}
    t0 = time.perf_counter()

    def streamer(_tok):
        if "t" not in first:
            first["t"] = time.perf_counter() - t0
        return False  # 不停止

    gc = og.GenerationConfig()
    gc.max_new_tokens = N_NEW
    gc.do_sample = False
    gc.ignore_eos = True
    t_start = datetime.datetime.now().isoformat(timespec="milliseconds")
    res = pipe.generate(prompt, gc, streamer)
    t1 = time.perf_counter() - t0
    t_end = datetime.datetime.now().isoformat(timespec="milliseconds")
    text = str(res)
    return {"tag": tag, "first_token_ms": round(first.get("t", 0) * 1000, 1), "total_ms": round(t1 * 1000, 1),
            "text": text, "decode_start": t_start, "decode_end": t_end}


if os.path.isdir(cache_dir):
    shutil.rmtree(cache_dir)
os.makedirs(cache_dir, exist_ok=True)
pipe, cold_ms = make_pipe("cold")
if pipe is None:
    sys.exit(0)
del pipe
pipe, warm_ms = make_pipe("warm")
if pipe is None:
    sys.exit(0)

for pid in prompt_ids:
    p = PROMPTS[pid]
    if pid == prompt_ids[0]:
        gen(pipe, p, "warmup")  # 暖機
        runs = []
        for r in range(3):
            runs.append(gen(pipe, p, f"run{r+1}"))
        for r in runs:
            ntok = N_NEW
            emit(event="decode_run", prompt=pid, device=device, first_token_ms=r["first_token_ms"],
                 total_ms=r["total_ms"], tok_s=round(ntok / (r["total_ms"] / 1000), 3),
                 decode_start=r["decode_start"], decode_end=r["decode_end"], text=r["text"][:120])
        med = statistics.median([N_NEW / (r["total_ms"] / 1000) for r in runs])
        emit(event="median", prompt=pid, device=device, tok_s=round(med, 3),
             first_token_ms=round(statistics.median([r["first_token_ms"] for r in runs]), 1))
    else:
        r = gen(pipe, p, "answer")
        emit(event="answer", prompt=pid, device=device, first_token_ms=r["first_token_ms"],
             total_ms=r["total_ms"], text=r["text"][:200])
emit(event="done", device=device, model=os.path.basename(model_dir))
