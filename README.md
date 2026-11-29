# Kando

Kando turns what people save into a space they can see, enter and grow.
Users upload an image with a title, the system sorts it into a theme, and the
themes become a space to move through.

This page explains the part that does the sorting.

## Classification pipeline: retrieve, then classify

Every new save is assigned to a theme in two stages.

```
image + title
     │
     ▼
Stage 1  Retrieve   Qwen3 VL Embedding 2B, runs locally
     │              embeds the image and the title, scores every theme
     │              (image 50%, title 50%), keeps the 5 closest themes
     ▼
Stage 2  Classify   DeepSeek V4.1 Flash, multimodal
     │              reads the image, the title and the 5 candidates
     ▼
join an existing theme, or create a new one
```

Themes are not fixed in advance. Saves arrive one at a time and the set of
themes grows as they come in.

### Where the code is

| File | What it does |
|---|---|
| [backend/classify.py](backend/classify.py) | The whole flow: stage 1 scoring and top 5, the call to stage 2, joining or creating a theme |
| [backend/embedding.py](backend/embedding.py) | Loads the local embedding model and embeds images and titles |
| [backend/llm.py](backend/llm.py) | The stage 2 prompt and the DeepSeek request |
| [backend/experiments/embedding_eval.py](backend/experiments/embedding_eval.py) | Experiment: embedding only, 4 models, 6 image and text weightings, thresholds 0.10 to 0.95 |
| [backend/experiments/llm_rerank_eval.py](backend/experiments/llm_rerank_eval.py) | Experiment: the two stage pipeline, and the LLM only control |
| [backend/tests/test_classify.py](backend/tests/test_classify.py) | Tests for the flow, with both models replaced by fakes |

### Why two stages

I first tried each method alone. Both grouped correctly but split too much,
so recall was low.

| Method | Precision | Recall |
|---|---|---|
| Embedding only, best of 4 models (Qwen3 VL Embedding 2B) | 91% | 44% |
| LLM only (DeepSeek V4.1 Flash sees every theme) | 90% | 70% |
| Two stage, first prompt (sort by domain) | 76% | 89% |
| Two stage, final prompt (sort by object type) | 99% | 82% |

In the two stage pipeline the embedding model only ranks, so it needs no
threshold, and the LLM only chooses among 5 candidates instead of every theme.

### How it was measured

* Evaluation set: 51 saves in 4 hand labelled categories
  (paintings, films, milestones, people), listed in `materials/materials.csv`.
* Metric: pairwise precision and recall. Every pair of saves is checked:
  precision asks whether two saves placed in the same theme share a category,
  recall asks whether two saves that share a category ended up in the same theme.
* Upload order changes the result, so each run is averaged over shuffled orders.
* The prompt was tuned on this same set, so these are evaluation numbers,
  not held out test numbers.
* The numbers above were measured with the original Chinese prompt
  (commit `a171c9f`). The prompt in `backend/llm.py` is now its English
  translation and has not been measured again.

### Run it

```
cd backend
./venv/bin/python experiments/embedding_eval.py
./venv/bin/python experiments/llm_rerank_eval.py
./venv/bin/python experiments/llm_rerank_eval.py --no-embed
./venv/bin/pytest tests/test_classify.py
```

The two `llm_rerank_eval.py` runs need `DEEPSEEK_API_KEY` in `backend/.env`.
