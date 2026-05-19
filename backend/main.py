from __future__ import annotations

import base64
from typing import Literal

import numpy as np
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from services.face_service import FaceRecognitionService
from services.image_embedding_service import ImageEmbeddingService
from services.similarity_service import SimilarityService


MatchMode = Literal["person", "image"]

app = FastAPI(title="WhatsApp Image Filter POC", version="0.4.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)

face_service = FaceRecognitionService()
image_service = ImageEmbeddingService()
similarity_service = SimilarityService()

target_face_embeddings: list[np.ndarray] = []
target_image_embedding: np.ndarray | None = None
target_image_name: str | None = None
target_faces_detected: int = 0


class ImagePayload(BaseModel):
    imageData: str = Field(..., description="Data URL or raw base64 image payload.")
    imageName: str | None = None
    mode: MatchMode = "person"


class TargetImage(BaseModel):
    imageData: str
    imageName: str | None = None


class TargetPayload(BaseModel):
    targetImages: list[TargetImage] = Field(default_factory=list)
    mode: MatchMode = "person"


class ComparePayload(ImagePayload):
    threshold: float = Field(0.45, ge=0.0, le=1.0)


def _decode_image_payload(image_data: str) -> bytes:
    if not image_data:
        raise HTTPException(status_code=400, detail="imageData is required")

    if image_data.startswith("data:"):
        _header, encoded = image_data.split(",", 1)
        if not encoded:
            raise HTTPException(status_code=400, detail="imageData payload is empty")
        return base64.b64decode(encoded)

    return base64.b64decode(image_data)


@app.get("/health")
def health():
    return {
        "status": "ok",
        "faceModelLoaded": face_service.is_model_loaded(),
        "targetLoaded": len(target_face_embeddings) > 0,
        "targetFacesDetected": target_faces_detected,
        "targetImageName": target_image_name,
    }


@app.post("/target")
def target(payload: TargetPayload):
    global target_face_embeddings, target_image_embedding, target_image_name, target_faces_detected

    try:
        if not payload.targetImages:
            raise HTTPException(status_code=400, detail="At least one target image is required.")

        collected_face_embeddings: list[np.ndarray] = []
        collected_image_embeddings: list[np.ndarray] = []
        collected_target_names: list[str] = []
        total_faces_detected = 0

        for target_image in payload.targetImages:
            image_bytes = _decode_image_payload(target_image.imageData)
            faces = face_service.detect_faces(image_bytes)
            if not faces:
                continue

            image_embedding = image_service.embed_image_bytes(image_bytes)
            collected_face_embeddings.extend(face.embedding for face in faces)
            collected_image_embeddings.append(image_embedding)
            total_faces_detected += len(faces)
            if target_image.imageName:
                collected_target_names.append(target_image.imageName)

        if not collected_face_embeddings:
            raise HTTPException(
                status_code=400,
                detail="No face detected in the uploaded target photos. Upload one or more clear face photos.",
            )

        target_face_embeddings = collected_face_embeddings
        target_image_embedding = np.mean(np.stack(collected_image_embeddings, axis=0), axis=0)
        target_faces_detected = total_faces_detected
        target_image_name = ", ".join(collected_target_names) if collected_target_names else None
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return {
        "status": "ok",
        "message": "Target face embeddings stored in memory.",
        "targetImageName": target_image_name,
        "facesDetected": target_faces_detected,
        "mode": payload.mode,
        "targetsLoaded": len(payload.targetImages),
    }


@app.post("/compare")
def compare(payload: ComparePayload):
    if not target_face_embeddings or target_image_embedding is None:
        raise HTTPException(status_code=400, detail="No target image loaded. Upload a target photo first.")

    try:
        image_bytes = _decode_image_payload(payload.imageData)
        if payload.mode == "person":
            result = face_service.compare_against_target(
                image_bytes=image_bytes,
                target_embeddings=target_face_embeddings,
                threshold=payload.threshold,
            )
            return {
                "isMatch": result.is_match,
                "bestScore": round(result.best_score, 4),
                "facesDetected": result.faces_detected,
                "mode": "person",
            }

        faces = face_service.detect_faces(image_bytes)
        candidate_embedding = image_service.embed_image_bytes(image_bytes)
        best_score = similarity_service.cosine_similarity(target_image_embedding, candidate_embedding)
        is_match = best_score >= payload.threshold
        return {
            "isMatch": is_match,
            "bestScore": round(best_score, 4),
            "facesDetected": len(faces),
            "mode": "image",
        }
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
