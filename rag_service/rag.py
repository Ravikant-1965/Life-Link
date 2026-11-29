# rag_service/rag.py
from contextvars import ContextVar
from typing import List, Dict, Any, Optional
from vector_store import vector_store
from Utilities.utilities import log

# Holds the active patient's health_id for the current async request context
current_health_id: ContextVar[str] = ContextVar("current_health_id", default="")

def search(query: str, top_k: int = 2, health_id: Optional[str] = None) -> List[Dict[str, Any]]:
    """
    Searches the LifeLink ChromaDB medical vector store / knowledge base
    scoped strictly to the active patient's health_id.
    """
    try:
        effective_health_id = (health_id or current_health_id.get("") or "").strip()
        if not effective_health_id:
            return []
        chunks = vector_store.search_chunks(query=query, health_id=effective_health_id, top_k=top_k)
        results = []
        for c in chunks:
            results.append({
                "source": c.get("file_name", "Medical Record"),
                "chunk_id": c.get("chunk_id", 1),
                "text": c.get("text", ""),
                "score": float(c.get("similarity", 0.0))
            })
        return results
    except Exception as e:
        log(f"Error during vector store search: {e}")
        return []
