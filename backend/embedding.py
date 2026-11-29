"""The local embedding model used in stage 1: Qwen3 VL Embedding 2B.

The image and the title each get one vector. Both are normalised, so the dot
product of two vectors is their cosine similarity.
The model loads on first use and then stays in memory. The first run downloads
it automatically; no API key is needed.
"""

import threading

import numpy as np
import torch
from PIL import Image

MODEL_NAME = "Qwen/Qwen3-VL-Embedding-2B"

_model = None
_lock = threading.Lock()


def _get_model():
    global _model
    with _lock:
        if _model is None:
            from sentence_transformers import SentenceTransformer

            device = "mps" if torch.backends.mps.is_available() else "cpu"
            _model = SentenceTransformer(
                MODEL_NAME, device=device, trust_remote_code=True,
                model_kwargs={"dtype": torch.bfloat16},
            )
    return _model


def _encode(item) -> list[float]:
    vec = _get_model().encode([item], normalize_embeddings=True)[0]
    return np.asarray(vec, dtype=np.float32).tolist()


def embed_image(path: str) -> list[float]:
    # Full size images can fill memory, so resize to a long edge of 1024, as in the experiments
    img = Image.open(path).convert("RGB")
    img.thumbnail((1024, 1024))
    return _encode(img)


def embed_title(title: str) -> list[float]:
    return _encode(title)


def warm_up() -> None:
    """Load the model when the backend starts, so the first upload does not wait."""
    _get_model()
