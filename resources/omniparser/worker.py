"""Small persistent adapter around OmniParser's MIT V2 YOLOv9-E detector."""
import base64
import io
import json
import os
import sys
import traceback
from pathlib import Path

repo, model_path = Path(sys.argv[1]), Path(sys.argv[2])
sys.path.insert(0, str(repo))

try:
    import torch
    from PIL import Image
    from util.yolov9 import YOLOv9Detector

    pref_device = os.environ.get("NEXUS_OMNIPARSER_DEVICE", "auto").strip().lower()
    device = "cpu"
    if pref_device != "cpu" and torch.cuda.is_available():
        try:
            free, _ = torch.cuda.mem_get_info()
            if free >= 2200 * 1024 * 1024:
                device = "cuda"
        except Exception:
            pass
    detector = YOLOv9Detector(model_path=model_path, device=device)
    print(json.dumps({"ready": True, "device": device}), flush=True)
except Exception as exc:
    print(json.dumps({"ready": False, "error": str(exc)[:300]}), flush=True)
    sys.exit(2)

for raw in sys.stdin:
    try:
        request = json.loads(raw)
        image = Image.open(io.BytesIO(base64.b64decode(request["jpeg"]))).convert("RGB")
        width, height = image.size
        result = detector.predict(image, conf=0.12, imgsz=640, max_det=80)[0]
        boxes = []
        for box, score in zip(result.boxes.xyxy.tolist(), result.boxes.conf.tolist()):
            x1, y1, x2, y2 = box
            if x2 - x1 < 4 or y2 - y1 < 4:
                continue
            boxes.append({"x": x1 / width, "y": y1 / height, "w": (x2 - x1) / width, "h": (y2 - y1) / height, "score": float(score)})
        print(json.dumps({"id": request.get("id"), "ok": True, "width": width, "height": height, "boxes": boxes}), flush=True)
    except Exception as exc:
        print(json.dumps({"id": request.get("id") if "request" in locals() else None, "ok": False, "error": str(exc)[:240]}), flush=True)
