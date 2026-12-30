# EseeView Local AI Worker

Optional Python sidecar that runs **100% locally** on your home server (no cloud uploads).

## What It Does
- Polls frames from `go2rtc` for each enabled camera (using the lightweight sub-stream)
- Gates AI inference with fast motion frame-differencing so idle cameras stay low-CPU
- Detects `person`, `pet` (dog/cat), and `vehicle` using **YOLOv8n** (`ultralytics`)
- Identifies family members / kids individually using **InsightFace (`buffalo_s`)** against the reference photos you uploaded or tagged in **EseeView → Identities**
- Distinguishes individual pets & vehicles using visual appearance similarity (plus optional **EasyOCR** license plate matching)
- Sends matches + bounding box + cropped photo to `POST /api/detections`, where **EseeView's Behavior Schedules** decide whether to fire a full alarm, quiet log, or suppress

## Enabling It

1. Uncomment the models you want in `requirements.txt`:
   - `ultralytics` — object detection (required for live detection)
   - `insightface` + `onnxruntime` — individual face recognition (kids/family)
   - `easyocr` — optional license plate reading
2. Start with Docker Compose's `ai` profile:

```bash
docker compose --profile ai up -d --build
```

Check status inside **EseeView → Setup → Alerts & AI**.

## Hardware Notes
- **CPU-only Mini PC / Desktop**: works smoothly for 4 cameras with `yolov8n.pt` + motion gating (`POLL_INTERVAL_SEC=1.5`).
- **Raspberry Pi 4/5**: works for 1–2 cameras at slower intervals (`POLL_INTERVAL_SEC=3.0`); consider `yolov8n` exported to ONNX/NCNN or an Intel/NVIDIA host for faster multi-cam face matching.
- **NVIDIA GPU**: install `onnxruntime-gpu` and switch `providers=["CUDAExecutionProvider"]` in `worker.py`.
