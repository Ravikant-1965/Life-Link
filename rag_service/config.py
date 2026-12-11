# rag_service/config.py - LifeLink Python RAG Service Configuration
import os
from pathlib import Path
from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parent
load_dotenv(BASE_DIR / ".env")
load_dotenv(BASE_DIR.parent / "backend" / ".env")

_is_cloud_port = bool(os.getenv("PORT") or os.getenv("RENDER"))
_raw_host = (os.getenv("RAG_HOST") or "").strip()
if _is_cloud_port and _raw_host in ("", "127.0.0.1", "localhost"):
    HOST = "0.0.0.0"
else:
    HOST = _raw_host or ("0.0.0.0" if _is_cloud_port else "127.0.0.1")

PORT = int(os.getenv("PORT") or os.getenv("RAG_PORT") or "8000")
CHROMA_PERSIST_DIR = os.getenv("CHROMA_PERSIST_DIR") or str(BASE_DIR / "chroma_data")
EMBEDDING_MODEL_NAME = os.getenv("RAG_EMBEDDING_MODEL", "all-MiniLM-L6-v2")
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "")
GEMINI_EMBEDDING_MODEL = os.getenv("GEMINI_EMBEDDING_MODEL", "gemini-embedding-001")
RAG_EMBEDDING_BACKEND = os.getenv("RAG_EMBEDDING_BACKEND", "auto").strip().lower()
COLLECTION_NAME = os.getenv("RAG_COLLECTION_NAME", "lifelink_medical_records")
CHUNK_SIZE = int(os.getenv("RAG_CHUNK_SIZE", "600"))
CHUNK_OVERLAP = int(os.getenv("RAG_CHUNK_OVERLAP", "100"))
DATABASE_URL = (os.getenv("DATABASE_URL") or "").strip()
RAG_STORE_BACKEND = os.getenv("RAG_STORE_BACKEND", "auto").strip().lower()
