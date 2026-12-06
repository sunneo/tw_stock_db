# transcribe.py — faster-whisper 逐字稿（離線，模型用本機快取）。
# 用法：python -X utf8 transcribe.py <影片或音檔> <輸出 json> [模型=base] [語言=zh]
# 輸出：[{"start": 秒, "end": 秒, "text": "..."}, ...]
import json, sys
from faster_whisper import WhisperModel


def main():
    src, out = sys.argv[1], sys.argv[2]
    model_name = sys.argv[3] if len(sys.argv) > 3 else "base"
    language = sys.argv[4] if len(sys.argv) > 4 else "zh"
    model = WhisperModel(model_name, device="cpu", compute_type="int8")
    segs, info = model.transcribe(src, language=language, beam_size=5, vad_filter=True)
    rows = [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()} for s in segs]
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"language": info.language, "durationSec": round(info.duration, 2), "segments": rows}, f, ensure_ascii=False)
    print(json.dumps({"segments": len(rows), "language": info.language, "durationSec": round(info.duration, 2)}))


if __name__ == "__main__":
    main()
