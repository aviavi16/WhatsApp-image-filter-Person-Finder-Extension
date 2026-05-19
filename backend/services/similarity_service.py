from __future__ import annotations

import numpy as np


class SimilarityService:
    def cosine_similarity(self, embedding_a, embedding_b) -> float:
        a = np.asarray(embedding_a, dtype=np.float32).reshape(-1)
        b = np.asarray(embedding_b, dtype=np.float32).reshape(-1)

        if a.size == 0 or b.size == 0:
            raise ValueError("Embeddings must not be empty")
        if a.shape != b.shape:
            raise ValueError("Embedding dimensions do not match")

        numerator = float(np.dot(a, b))
        denominator = float(np.linalg.norm(a) * np.linalg.norm(b))
        if denominator == 0.0:
            return 0.0

        score = numerator / denominator
        return max(0.0, min(1.0, score))

