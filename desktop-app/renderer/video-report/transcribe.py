# transcribe.py — faster-whisper 逐字稿（離線，模型用本機快取或指定的模型）。
# 用法：python -X utf8 transcribe.py <影片或音檔> <輸出 json> [--model base] [--device auto|cpu|cuda]
#                                     [--compute auto|int8|float16|float32|int8_float16] [--language auto|zh|en|…] [--no-multilingual]
# 輸出 json：{"language","durationSec","device","computeType","fallbackReason","model","segments":[{start,end,text,language?}]}
#
# 模型：base（預設，最快）、small、medium、large-v3（最準、最吃記憶體與運算）。第一次用會從網路下載到快取。
# 裝置：auto 有可用的 CUDA 就用 cuda，沒有就用 cpu；指定 cuda 但不可用或載入失敗 → 退回 cpu，原因寫進 fallbackReason 並印到 stderr。
# 精度（compute）：auto → cuda 用 float16、cpu 用 int8（faster-whisper 的 compute_type 文件建議）。
# 語言（查 faster-whisper 1.2.1 原始碼 WhisperModel.transcribe）：
#   - language=None（auto）：只用影片前 30 秒偵測「整支影片的一種語言」；
#   - multilingual=True：每一段各自偵測語言（原始碼註解：「Perform language detection on every segment」），
#     中英夾雜的教學影片用這個比較不會把英文段落當中文亂轉。預設 auto 時開啟；指定 --language zh 時 multilingual 無作用。
import argparse, json, sys
import ctranslate2
from faster_whisper import WhisperModel


def pick_device(requested):
    # 回傳 (device, reason)
    has_cuda = False
    try:
        has_cuda = ctranslate2.get_cuda_device_count() > 0
    except Exception:  # 沒有 CUDA 驅動或 ctranslate2 不支援
        has_cuda = False
    if requested == "cpu":
        return "cpu", ""
    if requested == "cuda":
        return ("cuda", "") if has_cuda else ("cpu", "指定 cuda，但這台機器偵測不到 CUDA 裝置（ctranslate2.get_cuda_device_count()=0）")
    return ("cuda", "") if has_cuda else ("cpu", "")


def load_model(name, device, compute):
    # 回傳 (model, device, computeType, reason)；cuda 載入失敗就退回 cpu
    if compute == "auto":
        compute = "float16" if device == "cuda" else "int8"
    try:
        return WhisperModel(name, device=device, compute_type=compute), device, compute, ""
    except Exception as e:
        if device != "cuda":
            raise
        reason = "cuda 載入失敗，改用 cpu：" + str(e).splitlines()[0][:200]
        print("[transcribe] " + reason, file=sys.stderr)
        cpu_compute = "int8" if compute in ("float16", "int8_float16") else compute
        return WhisperModel(name, device="cpu", compute_type=cpu_compute), "cpu", cpu_compute, reason


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("out")
    ap.add_argument("--model", default="base")
    ap.add_argument("--device", default="auto", choices=["auto", "cpu", "cuda"])
    ap.add_argument("--compute", default="auto")
    ap.add_argument("--language", default="auto", help="auto（預設，多語言逐段偵測）或語言代碼如 zh、en")
    ap.add_argument("--no-multilingual", action="store_true", help="auto 時不逐段偵測，只用整支影片的一種語言")
    a = ap.parse_args()

    device, why = pick_device(a.device)
    model, device, compute, why2 = load_model(a.model, device, a.compute)
    reason = "；".join([x for x in (why, why2) if x])

    language = None if a.language == "auto" else a.language
    multilingual = (language is None) and (not a.no_multilingual)
    segs, info = model.transcribe(a.src, language=language, multilingual=multilingual, beam_size=5, vad_filter=True)
    rows = []
    for s in segs:
        row = {"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()}
        lang = getattr(s, "language", None)
        if lang:
            row["language"] = lang
        rows.append(row)
    out = {
        "language": info.language, "durationSec": round(info.duration, 2), "model": a.model,
        "device": device, "computeType": compute, "fallbackReason": reason,
        "languageMode": ("auto+multilingual" if multilingual else ("auto" if language is None else language)),
        "segments": rows,
    }
    with open(a.out, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False)
    print(json.dumps({"segments": len(rows), "device": device, "computeType": compute, "model": a.model,
                      "languageMode": out["languageMode"], "fallbackReason": reason}, ensure_ascii=False))


if __name__ == "__main__":
    main()
