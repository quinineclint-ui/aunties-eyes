"""Local AI recognition sidecar for EseeView.

Runs entirely on your home server (zero cloud uploads):
- Pulls frames from go2rtc for enabled cameras
- Gates expensive inference with fast motion frame-differencing
- Detects person / pet / vehicle (YOLOv8n when `ultralytics` is installed)
- Matches people individually via InsightFace (ArcFace) embeddings when installed
- Matches individual pets & vehicles via visual embeddings (OpenCLIP if installed,
  or lightweight normalized RGB/HSV histogram similarity fallback)
- Reads vehicle license plates when `easyocr` is installed
- Posts detections + normalized bounding box + base64 JPEG crop to EseeView's
  `/api/detections` endpoint so Behavior Schedules decide alarm/quiet/suppress.
"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import re
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

import httpx
import numpy as np
from fastapi import FastAPI
from PIL import Image

ESEEVIEW_URL = os.getenv("ESEEVIEW_URL", "http://127.0.0.1:3000").rstrip("/")
GO2RTC_URL = os.getenv("GO2RTC_URL", "http://127.0.0.1:1984").rstrip("/")
DATA_DIR = Path(os.getenv("DATA_DIR", "/data"))
IDENTITIES_PATH = DATA_DIR / "identities.json"
IDENTITIES_DIR = DATA_DIR / "identities"
POLL_INTERVAL_SEC = float(os.getenv("POLL_INTERVAL_SEC", "1.5"))
MOTION_THRESHOLD = float(os.getenv("MOTION_THRESHOLD", "0.025"))
MIN_CONFIDENCE = float(os.getenv("MIN_CONFIDENCE", "0.58"))
MATCH_THRESHOLD_FACE = float(os.getenv("MATCH_THRESHOLD_FACE", "0.42"))
MATCH_THRESHOLD_REID = float(os.getenv("MATCH_THRESHOLD_REID", "0.78"))
COOLDOWN_SEC = float(os.getenv("COOLDOWN_SEC", "12"))

COCO_CATEGORY_MAP = {
    0: "person",
    15: "pet",   # cat
    16: "pet",   # dog
    2: "vehicle",  # car
    3: "vehicle",  # motorcycle
    5: "vehicle",  # bus
    7: "vehicle",  # truck
}


def cosine_sim(a: np.ndarray, b: np.ndarray) -> float:
    denom = float(np.linalg.norm(a) * np.linalg.norm(b))
    if denom == 0.0:
        return 0.0
    return float(np.dot(a, b) / denom)


def color_histogram_embedding(img: Image.Image) -> np.ndarray:
    """Fast CPU-only appearance embedding fallback for pets & vehicles."""
    small = img.convert("HSV").resize((96, 96))
    arr = np.asarray(small, dtype=np.float32)
    h_hist, _ = np.histogram(arr[:, :, 0], bins=24, range=(0, 256))
    s_hist, _ = np.histogram(arr[:, :, 1], bins=16, range=(0, 256))
    v_hist, _ = np.histogram(arr[:, :, 2], bins=16, range=(0, 256))
    vec = np.concatenate([h_hist, s_hist, v_hist]).astype(np.float32)
    norm = np.linalg.norm(vec)
    return vec / norm if norm > 0 else vec


def crop_to_data_url(img: Image.Image, max_side: int = 360) -> str:
    work = img.copy()
    work.thumbnail((max_side, max_side))
    buf = io.BytesIO()
    work.convert("RGB").save(buf, format="JPEG", quality=86)
    encoded = base64.b64encode(buf.getvalue()).decode("ascii")
    return f"data:image/jpeg;base64,{encoded}"


class RecognitionEngine:
    def __init__(self) -> None:
        self.yolo = None
        self.face_app = None
        self.ocr = None
        self.detector_name = "none (install ultralytics)"
        self.face_enabled = False
        self.ocr_enabled = False
        self.identities: list[dict[str, Any]] = []
        self.face_refs: dict[str, list[np.ndarray]] = {}
        self.appearance_refs: dict[str, list[np.ndarray]] = {}
        self._load_models()
        self.reload_identities()

    def _load_models(self) -> None:
        try:
            from ultralytics import YOLO  # type: ignore
            model_path = os.getenv("YOLO_MODEL", "yolov8n.pt")
            self.yolo = YOLO(model_path)
            self.detector_name = f"YOLO ({model_path})"
        except Exception as exc:
            print(f"[ai-worker] YOLO unavailable ({exc}); running in standby mode")

        try:
            from insightface.app import FaceAnalysis  # type: ignore
            self.face_app = FaceAnalysis(name="buffalo_s", providers=["CPUExecutionProvider"])
            self.face_app.prepare(ctx_id=0, det_size=(320, 320))
            self.face_enabled = True
            print("[ai-worker] InsightFace loaded (buffalo_s)")
        except Exception as exc:
            print(f"[ai-worker] InsightFace unavailable ({exc}); face ID disabled")

        try:
            import easyocr  # type: ignore
            self.ocr = easyocr.Reader(["en"], gpu=False)
            self.ocr_enabled = True
            print("[ai-worker] EasyOCR loaded for license plates")
        except Exception as exc:
            print(f"[ai-worker] EasyOCR unavailable ({exc}); LPR disabled")

    def reload_identities(self) -> int:
        if not IDENTITIES_PATH.exists():
            self.identities = []
            self.face_refs = {}
            self.appearance_refs = {}
            return 0
        try:
            data = json.loads(IDENTITIES_PATH.read_text(encoding="utf-8"))
            self.identities = data if isinstance(data, list) else []
        except Exception as exc:
            print(f"[ai-worker] Failed to read identities.json: {exc}")
            return len(self.identities)

        face_refs: dict[str, list[np.ndarray]] = {}
        appearance_refs: dict[str, list[np.ndarray]] = {}

        for item in self.identities:
            ident_id = item.get("id")
            if not ident_id:
                continue
            for photo in item.get("photos", []):
                fname = Path(str(photo.get("filename", ""))).name
                fpath = IDENTITIES_DIR / fname
                if not fpath.is_file():
                    continue
                try:
                    img = Image.open(fpath).convert("RGB")
                except Exception:
                    continue

                if item.get("category") == "person" and self.face_app is not None:
                    bgr = np.asarray(img)[:, :, ::-1]
                    faces = self.face_app.get(bgr)
                    if faces:
                        best = max(faces, key=lambda f: (f.bbox[2] - f.bbox[0]) * (f.bbox[3] - f.bbox[1]))
                        face_refs.setdefault(ident_id, []).append(best.normed_embedding)

                if item.get("category") in ("pet", "vehicle"):
                    appearance_refs.setdefault(ident_id, []).append(color_histogram_embedding(img))

        self.face_refs = face_refs
        self.appearance_refs = appearance_refs
        print(f"[ai-worker] Loaded {len(self.identities)} identities ({len(face_refs)} face sets, {len(appearance_refs)} Re-ID sets)")
        return len(self.identities)

    def _match_person(self, crop: Image.Image) -> tuple[str | None, float]:
        if not self.face_app or not self.face_refs:
            return None, 0.0
        bgr = np.asarray(crop.convert("RGB"))[:, :, ::-1]
        faces = self.face_app.get(bgr)
        if not faces:
            return None, 0.0
        best_face = max(faces, key=lambda f: (f.bbox[2] - f.bbox[0]) * (f.bbox[3] - f.bbox[1]))
        emb = best_face.normed_embedding

        best_id, best_score = None, 0.0
        for ident_id, refs in self.face_refs.items():
            score = max(cosine_sim(emb, ref) for ref in refs)
            if score > best_score:
                best_id, best_score = ident_id, score
        return (best_id, best_score) if best_score >= MATCH_THRESHOLD_FACE else (None, best_score)

    def _match_appearance(self, crop: Image.Image, category: str) -> tuple[str | None, float]:
        if not self.appearance_refs:
            return None, 0.0
        emb = color_histogram_embedding(crop)
        allowed_ids = {i["id"] for i in self.identities if i.get("category") == category}
        best_id, best_score = None, 0.0
        for ident_id, refs in self.appearance_refs.items():
            if ident_id not in allowed_ids:
                continue
            score = max(cosine_sim(emb, ref) for ref in refs)
            if score > best_score:
                best_id, best_score = ident_id, score
        return (best_id, best_score) if best_score >= MATCH_THRESHOLD_REID else (None, best_score)

    def _read_vehicle_text(self, crop: Image.Image) -> tuple[str | None, str]:
        if not self.ocr:
            return None, ""
        plate = None
        parts: list[str] = []
        try:
            results = self.ocr.readtext(np.asarray(crop.convert("RGB")), detail=0)
            for txt in results:
                raw = str(txt).strip().upper()
                if not raw:
                    continue
                if len(raw) >= 2:
                    parts.append(raw)
                cleaned = re.sub(r"[^A-Z0-9]", "", raw)
                if plate is None and 5 <= len(cleaned) <= 8:
                    plate = cleaned
        except Exception:
            pass
        return plate, " ".join(parts)[:180]

    def _estimate_color(self, crop: Image.Image) -> str:
        try:
            small = crop.convert("RGB").resize((48, 48))
            arr = np.asarray(small, dtype=np.float32)
            # Focus on the center body patch to avoid pavement/sky
            center = arr[12:36, 10:38, :]
            r, g, b = center[:, :, 0], center[:, :, 1], center[:, :, 2]
            rg_diff = float(np.mean(np.abs(r - g)))
            gb_diff = float(np.mean(np.abs(g - b)))
            if rg_diff < 5.5 and gb_diff < 5.5:
                mean_l = float(np.mean(center))
                if mean_l < 55:
                    return "IR / black (night)"
                return "IR / grayscale (night)"
            mr, mg, mb = float(np.mean(r)), float(np.mean(g)), float(np.mean(b))
            lum = 0.299 * mr + 0.587 * mg + 0.114 * mb
            spread = max(mr, mg, mb) - min(mr, mg, mb)
            if spread < 22:
                if lum < 62:
                    return "Black"
                if lum < 135:
                    return "Gray"
                if lum < 190:
                    return "Silver"
                return "White"
            if mr > mg + 25 and mr > mb + 25:
                return "Red" if mg < 110 else "Orange / Gold"
            if mb > mr + 20 and mb > mg + 12:
                return "Blue"
            if mg > mr + 15 and mg > mb + 15:
                return "Green"
            if mr > 140 and mg > 130 and mb < 100:
                return "Yellow / Tan"
            return "Dark" if lum < 90 else "Silver / Gray"
        except Exception:
            return ""

    def analyze(self, img: Image.Image) -> list[dict[str, Any]]:
        if self.yolo is None:
            return []
        w, h = img.size
        results = self.yolo.predict(img, verbose=False, conf=MIN_CONFIDENCE)
        detections: list[dict[str, Any]] = []
        for res in results:
            for box in res.boxes:
                cls_id = int(box.cls[0])
                category = COCO_CATEGORY_MAP.get(cls_id)
                if not category:
                    continue
                conf = float(box.conf[0])
                x1, y1, x2, y2 = [float(v) for v in box.xyxy[0].tolist()]
                x1, y1 = max(0.0, x1), max(0.0, y1)
                x2, y2 = min(float(w), x2), min(float(h), y2)
                if (x2 - x1) < 20 or (y2 - y1) < 20:
                    continue
                crop = img.crop((x1, y1, x2, y2))

                identity_id = None
                plate = None
                ocr_text = ""
                vehicle_color = ""
                if category == "person":
                    identity_id, _ = self._match_person(crop)
                elif category == "pet":
                    identity_id, _ = self._match_appearance(crop, "pet")
                elif category == "vehicle":
                    plate, ocr_text = self._read_vehicle_text(crop)
                    vehicle_color = self._estimate_color(crop)
                    if plate:
                        for item in self.identities:
                            ref_plate = re.sub(r"[^A-Z0-9]", "", str(item.get("plate", "")).upper())
                            if ref_plate and ref_plate == plate:
                                identity_id = item["id"]
                                break
                    if not identity_id:
                        identity_id, _ = self._match_appearance(crop, "vehicle")

                detections.append({
                    "category": category,
                    "identityId": identity_id,
                    "plate": plate,
                    "ocrText": ocr_text,
                    "vehicleColor": vehicle_color,
                    "confidence": round(conf, 3),
                    "bbox": {
                        "x": round(x1 / w, 4),
                        "y": round(y1 / h, 4),
                        "w": round((x2 - x1) / w, 4),
                        "h": round((y2 - y1) / h, 4),
                    },
                    "cropDataUrl": crop_to_data_url(crop),
                })
        return detections


engine = RecognitionEngine()
prev_gray: dict[str, np.ndarray] = {}
last_alert: dict[tuple[str, str], float] = {}


last_map_push: dict[tuple[str, str], float] = {}
MAP_UPDATE_SEC = float(os.getenv("MAP_UPDATE_SEC", "1.0"))


def measure_motion(cam_id: str, img: Image.Image) -> float:
    thumb = np.asarray(img.convert("L").resize((160, 90)), dtype=np.float32) / 255.0
    previous = prev_gray.get(cam_id)
    prev_gray[cam_id] = thumb
    if previous is None:
        return 0.05
    return float(np.mean(np.abs(thumb - previous)))


async def poll_loop(stop_event: asyncio.Event) -> None:
    async with httpx.AsyncClient(timeout=5.0) as client:
        while not stop_event.is_set():
            try:
                state_res = await client.get(f"{ESEEVIEW_URL}/api/state")
                state = state_res.json() if state_res.status_code == 200 else {}
                battery_mode = (state.get("solar") or {}).get("batteryMode", "eco")
                emergency_active = bool((state.get("emergency") or {}).get("active"))
                all_live = emergency_active or battery_mode == "all_live"
                if state.get("mode") == "live" and engine.yolo is not None:
                    for cam in state.get("cameras", []):
                        if not cam.get("enabled", True):
                            continue
                        stream = cam.get("subStreamName") or cam.get("mainStreamName")
                        if not stream:
                            continue
                        try:
                            frame_res = await client.get(f"{GO2RTC_URL}/api/frame.jpeg?src={stream}")
                            if frame_res.status_code != 200:
                                continue
                            img = Image.open(io.BytesIO(frame_res.content)).convert("RGB")
                            # Always measure real motion (breaks the all_live feedback loop on static mailboxes/bushes!)
                            motion_score = measure_motion(cam["id"], img)
                            if motion_score < MOTION_THRESHOLD:
                                continue
                            for det in engine.analyze(img):
                                key = (cam["id"], det.get("identityId") or det["category"])
                                now = time.monotonic()
                                # Send verification frames up to every 2.0s during active motion so server verifier builds multi-frame consensus
                                verify_interval = 2.0 if all_live else 2.5
                                if now - last_alert.get(key, 0.0) >= verify_interval:
                                    last_alert[key] = now
                                    last_map_push[key] = now
                                    await client.post(
                                        f"{ESEEVIEW_URL}/api/detections",
                                        json={
                                            **det,
                                            "cameraId": cam["id"],
                                            "cameraName": cam["name"],
                                            "source": "python_yolo",
                                            "motionScore": round(motion_score, 4),
                                        },
                                    )
                                elif now - last_map_push.get(key, 0.0) >= MAP_UPDATE_SEC:
                                    last_map_push[key] = now
                                    await client.post(
                                        f"{ESEEVIEW_URL}/api/map/track",
                                        json={
                                            "cameraId": cam["id"],
                                            "category": det["category"],
                                            "identityId": det.get("identityId"),
                                            "label": det.get("identityId") or det["category"],
                                            "bbox": det["bbox"],
                                        },
                                    )
                        except Exception:
                            continue
            except Exception:
                pass
            try:
                await asyncio.wait_for(stop_event.wait(), timeout=POLL_INTERVAL_SEC)
            except asyncio.TimeoutError:
                pass


@asynccontextmanager
async def lifespan(_app: FastAPI):
    stop_event = asyncio.Event()
    task = asyncio.create_task(poll_loop(stop_event))
    try:
        yield
    finally:
        stop_event.set()
        task.cancel()


app = FastAPI(title="EseeView Local AI Worker", lifespan=lifespan)


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "ok": True,
        "detector": engine.detector_name,
        "faceRecognition": engine.face_enabled,
        "plateOcr": engine.ocr_enabled,
        "identitiesLoaded": len(engine.identities),
    }


@app.post("/reload")
def reload_endpoint() -> dict[str, Any]:
    count = engine.reload_identities()
    return {"ok": True, "identitiesLoaded": count}
