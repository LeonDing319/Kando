"""一阶段用的本地向量模型：Qwen3 VL Embedding 2B。

图片和标题各算一个向量，都已经归一化，两个向量直接点乘就是余弦相似度。
模型第一次用时才加载，之后常驻内存；第一次运行会自动下载，不需要密钥。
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
    # 原图太大会占满内存，统一缩到长边 1024，跟实验时一样
    img = Image.open(path).convert("RGB")
    img.thumbnail((1024, 1024))
    return _encode(img)


def embed_title(title: str) -> list[float]:
    return _encode(title)


def warm_up() -> None:
    """后端启动时先把模型加载好，免得第一次上传等太久。"""
    _get_model()
