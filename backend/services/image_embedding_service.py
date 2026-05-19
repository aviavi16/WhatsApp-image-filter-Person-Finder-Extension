from __future__ import annotations

from io import BytesIO

import numpy as np
from PIL import Image


class ImageEmbeddingService:
    def is_model_loaded(self) -> bool:
        return True

    def embed_image_bytes(self, image_bytes: bytes) -> np.ndarray:
        if not image_bytes:
            raise ValueError("image_bytes cannot be empty")

        image = Image.open(BytesIO(image_bytes)).convert("RGB").resize((32, 32))
        array = np.asarray(image, dtype=np.float32) / 255.0
        vector = array.reshape(-1)
        vector -= float(vector.mean())
        norm = float(np.linalg.norm(vector))
        if norm == 0.0:
            return vector.astype(np.float32)
        return (vector / norm).astype(np.float32)
