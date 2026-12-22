# One warm faster-whisper process for server/dictate.ts. In: one audio path per line. Out: one JSON line per path. Ends when stdin closes.
import json, sys
from faster_whisper import WhisperModel

model = WhisperModel("small.en", device="cpu", compute_type="int8", cpu_threads=8)
print(json.dumps({"ready": True}), flush=True)
for line in sys.stdin:
    try:
        segs, _ = model.transcribe(line.strip(), language="en", beam_size=5, condition_on_previous_text=False)
        out = {"text": " ".join(s.text.strip() for s in segs if s.no_speech_prob < 0.8).strip()}
    except Exception as e:
        out = {"error": str(e)[:300] or type(e).__name__}
    print(json.dumps(out), flush=True)
