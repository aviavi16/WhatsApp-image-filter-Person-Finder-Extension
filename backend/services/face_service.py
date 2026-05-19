from __future__ import annotations

from dataclasses import dataclass
from io import BytesIO
import threading
from typing import Any

import cv2
import numpy as np
from PIL import Image


@dataclass
class FaceResult:
    embedding: np.ndarray
    score: float | None = None
    bbox: list[float] | None = None
    det_score: float | None = None


@dataclass
class CompareResult:
    is_match: bool
    best_score: float
    faces_detected: int


class FaceRecognitionService:
    def __init__(self, model_name: str = "buffalo_l") -> None:
        self.model_name = model_name
        self._app: Any | None = None
        self._load_lock = threading.Lock()

    def is_model_loaded(self) -> bool:
        return self._app is not None

    def _load_model(self) -> None:
        try:
            from insightface.app import FaceAnalysis
        except ImportError as exc:  # pragma: no cover - runtime dependency check
            raise RuntimeError(
                "InsightFace dependencies are not installed. Run `pip install -r backend/requirements.txt`."
            ) from exc

        app = FaceAnalysis(name=self.model_name, providers=["CPUExecutionProvider"])
        app.prepare(ctx_id=-1, det_size=(640, 640))
        self._app = app

    def _ensure_loaded(self) -> None:
        if self._app is not None:
            return

        with self._load_lock:
            if self._app is None:
                self._load_model()

    def _decode_image(self, image_bytes: bytes) -> np.ndarray:
        image = Image.open(BytesIO(image_bytes)).convert("RGB")
        rgb = np.asarray(image, dtype=np.uint8)
        return cv2.cvtColor(rgb, cv2.COLOR_RGB2BGR)

    @staticmethod
    def _resize_bgr(image: np.ndarray, scale: float) -> np.ndarray:
        height, width = image.shape[:2]
        new_width = max(1, int(width * scale))
        new_height = max(1, int(height * scale))
        return cv2.resize(image, (new_width, new_height), interpolation=cv2.INTER_CUBIC)

    @staticmethod
    def _normalize(embedding: np.ndarray) -> np.ndarray:
        vector = np.asarray(embedding, dtype=np.float32).reshape(-1)
        norm = float(np.linalg.norm(vector))
        if norm == 0.0:
            return vector
        return vector / norm

    def detect_faces(self, image_bytes: bytes) -> list[FaceResult]:
        self._ensure_loaded()
        if not image_bytes:
            raise ValueError("image_bytes cannot be empty")

        image = self._decode_image(image_bytes)
        faces = self._app.get(image)

        if not faces:
            upscaled = self._resize_bgr(image, 2.0)
            faces = self._app.get(upscaled)

        results: list[FaceResult] = []

        for face in faces:
            embedding = self._normalize(face.embedding)
            bbox = face.bbox.tolist() if hasattr(face, "bbox") else None
            det_score = float(getattr(face, "det_score", 0.0))
            results.append(FaceResult(embedding=embedding, bbox=bbox, det_score=det_score))

        return results

    @staticmethod
    def pick_primary_face(faces: list[FaceResult]) -> FaceResult:
        if not faces:
            raise ValueError("No faces available to choose from")

        def area(face: FaceResult) -> float:
            if not face.bbox or len(face.bbox) < 4:
                return 0.0
            x1, y1, x2, y2 = face.bbox[:4]
            return max(0.0, (x2 - x1) * (y2 - y1))

        return max(faces, key=lambda face: (face.det_score or 0.0, area(face)))

    @staticmethod
    def _cosine_similarity(a: np.ndarray, b: np.ndarray) -> float:
        left = np.asarray(a, dtype=np.float32).reshape(-1)
        right = np.asarray(b, dtype=np.float32).reshape(-1)
        denom = float(np.linalg.norm(left) * np.linalg.norm(right))
        if denom == 0.0:
            return 0.0
        score = float(np.dot(left, right) / denom)
        return max(0.0, min(1.0, score))

    def compare_against_target(
        self,
        image_bytes: bytes,
        target_embeddings: list[np.ndarray],
        threshold: float,
    ) -> CompareResult:
        faces = self.detect_faces(image_bytes)
        if not faces:
            return CompareResult(is_match=False, best_score=0.0, faces_detected=0)

        best_score = 0.0
        targets = [self._normalize(embedding) for embedding in target_embeddings if embedding is not None]
        if not targets:
            raise ValueError("No target embeddings available")

        for face in faces:
            for target in targets:
                score = self._cosine_similarity(target, face.embedding)
                if score > best_score:
                    best_score = score

        return CompareResult(
            is_match=best_score >= threshold,
            best_score=best_score,
            faces_detected=len(faces),
        )
