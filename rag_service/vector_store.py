# rag_service/vector_store.py - Stage 3 & 4: ChromaDB Vector Store & Retriever (Python)
import os
import re
import hashlib
from typing import List, Dict, Any, Optional
import numpy as np
import httpx
import chromadb
from config import (
    CHROMA_PERSIST_DIR,
    COLLECTION_NAME,
    EMBEDDING_MODEL_NAME,
    GEMINI_API_KEY,
    GEMINI_EMBEDDING_MODEL,
    RAG_EMBEDDING_BACKEND,
)

EMBEDDING_DIM = 384


def _normalize_rows(arr: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(arr, axis=1, keepdims=True)
    norms = np.where(norms == 0.0, 1.0, norms)
    return arr / norms


def _deterministic_hash_embed(texts: List[str], dim: int = EMBEDDING_DIM) -> np.ndarray:
    """
    Lightweight zero-dependency fallback embedding (384-dim unit vectors)
    used only when neither Gemini API nor local SentenceTransformers is available.
    """
    vectors = np.zeros((len(texts), dim), dtype=np.float32)
    for idx, text in enumerate(texts):
        tokens = re.findall(r"[a-z0-9]+", (text or "").lower())
        if not tokens:
            vectors[idx, 0] = 1.0
            continue
        for tok in tokens:
            digest = hashlib.sha256(tok.encode("utf-8")).digest()
            bucket = int.from_bytes(digest[:4], "little") % dim
            sign = 1.0 if (digest[4] & 1) == 0 else -1.0
            vectors[idx, bucket] += sign
    return _normalize_rows(vectors)


class EmbeddingAdapter:
    """
    Hybrid low-RAM embedding adapter:
    - Uses Gemini Embeddings API (gemini-embedding-001, 384-dim) in cloud environments
      where torch/sentence-transformers are omitted (Render 512MB tier).
    - Uses local SentenceTransformer lazily when installed and selected.
    - Never blocks uvicorn startup or port binding at module import time.
    """

    def __init__(self):
        self._backend: Optional[str] = None
        self._st_model = None

    @property
    def backend_name(self) -> str:
        if self._backend is not None:
            return self._backend

        pref = RAG_EMBEDDING_BACKEND
        has_local_st = False
        if pref in ("auto", "local"):
            try:
                import sentence_transformers  # noqa: F401
                has_local_st = True
            except ImportError:
                has_local_st = False

        if pref == "local" and has_local_st:
            self._backend = "local"
        elif pref == "gemini":
            self._backend = "gemini"
        elif has_local_st and pref == "auto" and not os.getenv("RENDER"):
            self._backend = "local"
        elif GEMINI_API_KEY:
            self._backend = "gemini"
        elif has_local_st:
            self._backend = "local"
        else:
            self._backend = "hash"

        return self._backend

    def _get_st_model(self):
        if self._st_model is None:
            from sentence_transformers import SentenceTransformer

            print(f"[VectorStore] Loading local embedding model: {EMBEDDING_MODEL_NAME}...")
            try:
                self._st_model = SentenceTransformer(EMBEDDING_MODEL_NAME, local_files_only=True)
            except Exception:
                self._st_model = SentenceTransformer(EMBEDDING_MODEL_NAME)
            print("[VectorStore] Local embedding model loaded successfully.")
        return self._st_model

    def _embed_with_gemini(self, texts: List[str]) -> Optional[np.ndarray]:
        if not GEMINI_API_KEY or not texts:
            return None

        url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/"
            f"{GEMINI_EMBEDDING_MODEL}:batchEmbedContents?key={GEMINI_API_KEY}"
        )
        requests_payload = [
            {
                "model": f"models/{GEMINI_EMBEDDING_MODEL}",
                "content": {"parts": [{"text": (t or " ")[:8000]}]},
                "outputDimensionality": EMBEDDING_DIM,
            }
            for t in texts
        ]

        try:
            with httpx.Client(timeout=20.0) as client:
                res = client.post(url, json={"requests": requests_payload})
                if res.status_code == 200:
                    items = res.json().get("embeddings", [])
                    if len(items) == len(texts):
                        arr = np.array([item["values"] for item in items], dtype=np.float32)
                        return _normalize_rows(arr)
                else:
                    print(f"[VectorStore] Gemini embedding HTTP {res.status_code}: {res.text[:160]}")
        except Exception as exc:
            print(f"[VectorStore] Gemini embedding error: {exc}")
        return None

    def encode(self, texts: List[str], normalize_embeddings: bool = True, show_progress_bar: bool = False) -> np.ndarray:
        if isinstance(texts, str):
            texts = [texts]
        if not texts:
            return np.zeros((0, EMBEDDING_DIM), dtype=np.float32)

        backend = self.backend_name

        if backend == "local":
            model = self._get_st_model()
            vecs = model.encode(texts, normalize_embeddings=normalize_embeddings, show_progress_bar=show_progress_bar)
            return np.asarray(vecs, dtype=np.float32)

        if backend == "gemini":
            all_vecs: List[np.ndarray] = []
            # Gemini batchEmbedContents safely handles up to 50 texts per request
            for i in range(0, len(texts), 50):
                batch = texts[i:i + 50]
                gem_vecs = self._embed_with_gemini(batch)
                if gem_vecs is None:
                    gem_vecs = _deterministic_hash_embed(batch, EMBEDDING_DIM)
                all_vecs.append(gem_vecs)
            merged = np.vstack(all_vecs)
            return _normalize_rows(merged) if normalize_embeddings else merged

        vecs = _deterministic_hash_embed(texts, EMBEDDING_DIM)
        return vecs if normalize_embeddings else vecs


class VectorStore:
    def __init__(self):
        self._client = None
        self._collection = None
        self._model = EmbeddingAdapter()

    @property
    def model(self) -> EmbeddingAdapter:
        return self._model

    @property
    def collection(self):
        if self._collection is None:
            os.makedirs(CHROMA_PERSIST_DIR, exist_ok=True)
            self._client = chromadb.PersistentClient(path=CHROMA_PERSIST_DIR)
            # Keep Gemini vector space separate from local SentenceTransformer space
            col_name = (
                f"{COLLECTION_NAME}_gemini"
                if self._model.backend_name == "gemini"
                else COLLECTION_NAME
            )
            self._collection = self._client.get_or_create_collection(
                name=col_name,
                metadata={"hnsw:space": "cosine"},
            )
        return self._collection

    def index_chunks(self, chunks: List[Dict[str, Any]], batch_size: int = 256) -> int:
        """
        Embeds and stores clinical chunks with metadata in ChromaDB with safe batching.
        """
        if not chunks:
            return 0

        total_indexed = 0
        for i in range(0, len(chunks), batch_size):
            batch = chunks[i:i + batch_size]
            ids = [c["chunk_id"] for c in batch]
            texts = [c["text"] for c in batch]
            metadatas = [
                {
                    "document_id": int(c["document_id"]),
                    "health_id": str(c["health_id"]),
                    "file_name": str(c.get("file_name", "document")),
                    "category": str(c.get("category", "General")),
                    "page_number": int(c.get("page_number", 1)),
                    "chunk_index": int(c.get("chunk_index", 1)),
                    "char_count": int(c.get("char_count", len(c["text"]))),
                }
                for c in batch
            ]

            embeddings = self.model.encode(texts, normalize_embeddings=True, show_progress_bar=False).tolist()

            self.collection.upsert(
                ids=ids,
                embeddings=embeddings,
                documents=texts,
                metadatas=metadatas,
            )
            total_indexed += len(batch)

        return total_indexed

    def search_chunks(
        self,
        query: str,
        health_id: str,
        top_k: int = 4,
        category: Optional[str] = None,
        min_similarity: float = 0.0,
    ) -> List[Dict[str, Any]]:
        """
        Executes semantic vector similarity search filtered strictly by patient health_id.
        Guarantees zero cross-patient data leakage.
        """
        if not query.strip() or not health_id or not str(health_id).strip():
            return []

        clean_health_id = str(health_id).strip()
        query_embedding = self.model.encode([query], normalize_embeddings=True, show_progress_bar=False).tolist()[0]

        where_filter: Dict[str, Any] = {"health_id": clean_health_id}
        if category and category.strip():
            where_filter = {
                "$and": [
                    {"health_id": clean_health_id},
                    {"category": category.strip()},
                ]
            }

        try:
            results = self.collection.query(
                query_embeddings=[query_embedding],
                n_results=max(1, top_k),
                where=where_filter,
                include=["documents", "metadatas", "distances"],
            )
        except Exception as exc:
            print(f"[VectorStore Error] Query failed: {exc}")
            return []

        documents = results.get("documents", [[]])[0]
        metadatas = results.get("metadatas", [[]])[0]
        distances = results.get("distances", [[]])[0]
        ids = results.get("ids", [[]])[0]

        ranked_results: List[Dict[str, Any]] = []
        for i in range(len(documents)):
            dist = distances[i] if i < len(distances) else 1.0
            similarity = round(max(0.0, 1.0 - dist), 4)

            if similarity < min_similarity:
                continue

            ranked_results.append({
                "chunk_id": ids[i],
                "text": documents[i],
                "similarity": similarity,
                "document_id": metadatas[i].get("document_id"),
                "file_name": metadatas[i].get("file_name"),
                "category": metadatas[i].get("category"),
                "page_number": metadatas[i].get("page_number"),
                "chunk_index": metadatas[i].get("chunk_index"),
                "health_id": metadatas[i].get("health_id"),
            })

        return ranked_results

    def delete_document(self, document_id: int, health_id: str) -> int:
        try:
            where_filter = {
                "$and": [
                    {"document_id": document_id},
                    {"health_id": health_id},
                ]
            }
            self.collection.delete(where=where_filter)
            return 1
        except Exception as exc:
            print(f"[VectorStore Error] Delete failed: {exc}")
            return 0

    def delete_patient_records(self, health_id: str) -> int:
        try:
            self.collection.delete(where={"health_id": str(health_id)})
            return 1
        except Exception as exc:
            print(f"[VectorStore Error] Patient delete failed: {exc}")
            return 0

    def get_document_chunks(self, document_id: int, health_id: str) -> List[Dict[str, Any]]:
        try:
            where_filter = {
                "$and": [
                    {"document_id": int(document_id)},
                    {"health_id": str(health_id)},
                ]
            }
            results = self.collection.get(
                where=where_filter,
                include=["documents", "metadatas"],
            )
            docs = results.get("documents", [])
            metas = results.get("metadatas", [])
            ids = results.get("ids", [])
            return [
                {"chunk_id": ids[i], "text": docs[i], "metadata": metas[i]}
                for i in range(len(ids))
            ]
        except Exception as exc:
            print(f"[VectorStore Error] Get chunks failed: {exc}")
            return []

    def get_stats(self) -> Dict[str, Any]:
        return {
            "collection_name": self.collection.name,
            "total_chunks": self.collection.count(),
            "persist_directory": CHROMA_PERSIST_DIR,
            "embedding_backend": self._model.backend_name,
            "embedding_model": (
                GEMINI_EMBEDDING_MODEL
                if self._model.backend_name == "gemini"
                else EMBEDDING_MODEL_NAME
            ),
        }


# Global lazy singleton instance (no heavy startup work during import)
vector_store = VectorStore()
