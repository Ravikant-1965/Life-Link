<div align="center">

<img src="https://capsule-render.vercel.app/api?type=waving&color=0:018ABE,100:0f172a&height=210&section=header&text=Life-Link&fontSize=62&fontColor=ffffff&animation=fadeIn&fontAlignY=35&desc=Emergency%20Health%20Identity%20%C2%B7%20RAG%20Clinical%20AI%20%C2%B7%20Verified%20Doctor%20Portal&descAlignY=57&descSize=18" width="100%"/>

<img src="https://readme-typing-svg.demolab.com?font=Fira+Code&size=20&duration=3000&pause=900&color=018ABE&center=true&vCenter=true&width=780&lines=Encrypted+Emergency+Health+IDs+with+Instant+QR+Lookup;Python+FastAPI+%2B+pgvector+RAG+with+Page-Level+Citations;Hybrid+Voice+Dictation%2C+TTS+Playback+%26+Cloud+Medical+Vault;Verified+Doctor+Portal%2C+Live+Health+News+%26+Health+Rooms" alt="Typing SVG"/>

<br/><br/>

![React](https://img.shields.io/badge/Frontend-React_18_%2B_Vite-61DAFB?style=for-the-badge&logo=react&logoColor=black)
![Node.js](https://img.shields.io/badge/Backend-Node.js_22_%2B_Express-339933?style=for-the-badge&logo=nodedotjs&logoColor=white)
![FastAPI](https://img.shields.io/badge/RAG_Service-Python_FastAPI-009688?style=for-the-badge&logo=fastapi&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/Database-Neon_PostgreSQL_%2F_SQLite-4169E1?style=for-the-badge&logo=postgresql&logoColor=white)
![Cloudflare R2](https://img.shields.io/badge/Storage-Cloudflare_R2_%2B_Cloudinary-F38020?style=for-the-badge&logo=cloudflare&logoColor=white)

<br/>

| Service | Platform | Live Endpoint |
|---|---|---|
| **Web App (SPA)** | Vercel | [`life-link-fawn.vercel.app`](https://life-link-fawn.vercel.app) |
| **Core Backend API** | Render (`Node.js`) | [`life-link-zjyg.onrender.com/api/health`](https://life-link-zjyg.onrender.com/api/health) |
| **RAG Microservice** | Render (`Python 3`) | [`life-link-rag.onrender.com/health`](https://life-link-rag.onrender.com/health) |

</div>

<br/>

## What is Life-Link?

**Life-Link** is a full-stack digital emergency health identity and personal medical AI platform built across three coordinated services: a **React + Vite** client, an **Express (Node.js)** core API, and a **Python FastAPI + Neon pgvector** Retrieval-Augmented Generation (RAG) microservice (with local ChromaDB fallback).

Every patient receives a unique portable Health ID (`LL-XXXXX`) and scannable QR code backed by **AES-256-GCM** encrypted clinical records and cloud-hosted PDFs/scans. Only **verified doctors** (authenticated with optional TOTP MFA) can unlock a patient's emergency records during timed 30-minute sessions, and every lookup is automatically written to the patient's transparent audit log.

> [!IMPORTANT]
> **Privacy by Design:** Personal medical histories, allergies, medications, and uploaded PDFs remain strictly gated. In AI chat, personal records are retrieved only when the user explicitly asks about their own health data or documents; in multiplayer **Health Rooms**, only display names, ranks, and wellness scores are shared on leaderboards.

---

## Features

| | Feature | Details |
|---|---|---|
| 🪪 | **Portable Health ID & QR Card** | Every signup generates a unique `LL-XXXXX` Health ID (`UNIQUE` in DB) and an emergency QR code linking directly to `/doctor/portal?healthId=LL-XXXXX` |
| 🔐 | **AES-256-GCM Field Encryption** | All sensitive profile data (blood group, allergies, medications, conditions, surgeries, emergency contacts, vitals, lifestyle) is encrypted at rest in PostgreSQL/SQLite via `cryptoUtils.js` |
| 📋 | **Two-Step Voluntary Onboarding** | `/register` creates the account and Health ID first, then routes to `/edit-profile` with a **"Skip & Fill Later"** option |
| 🩺 | **Verified Doctor Portal + TOTP MFA** | Doctors register separately with license, hospital, specialization, and verification code (or admin approval), plus optional authenticator-app 2FA (`otplib`) and 30-minute patient sessions |
| 📜 | **Automatic Access Audit Log** | Every doctor lookup (online or synced from offline scans via `/api/access-log/offline-sync`) logs doctor credentials, hospital, timestamp, and reason on `/access-log` |
| 🧠 | **Hybrid Python RAG Microservice** | `rag_service/` extracts PDF pages, splits text into overlapping 600-char chunks, embeds them (`gemini-embedding-001` 384-dim for Neon `pgvector`, or `all-MiniLM-L6-v2` locally), and searches `pgvector` (`document_chunks`) or ChromaDB scoped strictly by `health_id` |
| 🛡️ | **Personal Query Gating** | General health questions and **"Discuss with Life-Link"** news prompts never leak or attach private medical data or uploaded document citations |
| 🔧 | **Gemini Function / Tool Calling** | Native tool support inside `rag_service/tool.py`: `get_current_time`, `get_city_weather`, `search_knowledge_base`, `check_drug_interaction`, and `calculate_bmi` |
| ⚡ | **SSE Streaming & Multi-Provider Fallback** | `/api/chat` streams tokens in real time from Python RAG -> Direct Google Gemini -> Groq (`llama-3.3-70b-versatile`) -> deterministic local fallback |
| 🎙️ | **Production Voice Input & Read-Aloud** | Microphone button (`Web Speech API` with automatic `MediaRecorder` -> `/api/chat/transcribe` Groq Whisper / Gemini audio fallback) plus **Listen / Stop** TTS controls (`SpeechSynthesis`) |
| 💬 | **Persistent Cloud Chats & Archive** | Multi-thread conversations stored in `chat_threads` & `chat_messages`, always opening a fresh New Chat on login while preserving history, GPT-style 3-dots menu, **Archive**, and `"Archive instead?"` modal |
| 📂 | **Cloudflare R2 & Cloudinary Vault** | Encrypted PDF/scan uploads up to 25 MB in Cloudflare R2 with 15-minute presigned view/download URLs, plus Cloudinary photo storage |
| 📰 | **Live Medical News Aggregator** | `GET /api/news` pulls live feeds from BBC Health, NYTimes Health, KFF Health News, NPR Health, News-Medical, WHO, and MedlinePlus (plus optional `GNEWS_API_KEY`), with 30-min cache, `og:image` extraction, and alternating horizontal layout |
| 🏆 | **Multiplayer Health Room Challenge** | Create or join rooms by 6-char invite code (1+ players); scores disclosed lifestyle, vitals, and live city AQI (`Open-Meteo`) deterministically + bounded LLM feedback (`-3` to `+3`) without exposing clinical records |
| 📶 | **Offline Emergency Support** | Caches emergency cards locally (`offlineStorage.js`) and queues offline doctor audit logs for automatic background sync when connectivity returns |

---

## Architecture & How It Works

### 1. Full System Architecture

```mermaid
flowchart LR
    U(["Patient / Doctor Browser"]) -->|"React 18 + Vite"| FE["Vercel Frontend"]
    FE -->|"REST + SSE + JWT"| BE["Node.js Express Backend"]

    BE -->|"AES-256 Encrypted Data"| DB[("Neon PostgreSQL (pgvector) / SQLite")]
    BE -->|"PDFs & Scans"| R2[("Cloudflare R2")]
    BE -->|"Medical Photos"| CL[("Cloudinary")]
    BE -->|"Live RSS + og:image"| RSS["WHO, BBC, NYT, KFF, NPR, NIH"]
    BE -->|"Geocoding & Air Quality"| AQI["Open-Meteo AQI API"]

    BE -->|"HTTP via RAG_SERVICE_URL"| RAG["Python FastAPI RAG Service"]
    RAG -->|"pgvector Search (document_chunks)"| DB
    RAG -.->|"Local Dev Fallback"| CH[("ChromaDB")]
    RAG -->|"384-dim Embeddings & Chat"| GEM["Google Gemini API"]
    BE -.->|"Fallback LLM & Whisper"| LLM["Direct Gemini or Groq API"]
```

---

### 2. How the AI Chat & Hybrid RAG Pipeline Works

When a user sends a message (by typing or using the **Mic Voice-to-Text** button), `POST /api/chat` runs a resilient, privacy-aware pipeline:

```mermaid
flowchart TD
    Q(["User Prompt"]) --> G{"Explicit personal health query?"}
    G -->|"No: News or General"| GEN["Skip profile & PDF chunks"]
    G -->|"Yes: My records, labs, meds"| PER["Include profile & trigger pgvector search"]

    GEN --> S1
    PER --> S1["1. Try Python RAG Service"]
    S1 -->|"Available"| V["pgvector / ChromaDB cosine search by health_id"]
    V --> T["Gemini + Function Tools stream SSE tokens"]
    S1 -->|"Offline or Timeout"| S2["2. Direct Google Gemini API"]
    S2 -->|"Unavailable"| S3["3. Groq Llama 3.3 API"]
    S3 -->|"Unavailable"| S4["4. Local Deterministic Fallback"]
```

<details>
<summary><b>Step-by-step lifecycle of an uploaded PDF & question (click to expand)</b></summary>

1. **Upload & Extraction (`POST /api/documents/upload`)**: Multer accepts PDFs/images (max 25 MB), uploads the file to **Cloudflare R2**, extracts page-by-page text via `pdf-parse`, saves metadata to `patient_documents`, and forwards text to `POST /documents/index-text` on the Python RAG service.
2. **Chunking (`text_splitter.py`)**: Text is split into overlapping chunks (`CHUNK_SIZE = 600`, `CHUNK_OVERLAP = 100`) tagged with `health_id`, `document_id`, `file_name`, `category`, and `page_number`.
3. **Persistent Vector Store & Hybrid Embeddings (`vector_store.py`)**:
   - **Neon PostgreSQL `pgvector` (Primary / Render Safe)**: Whenever `DATABASE_URL` points to PostgreSQL (and `RAG_STORE_BACKEND != chroma`), 384-dim unit vectors are persisted in Neon's `document_chunks` table (`vector(384)` with HNSW cosine index and `ON DELETE CASCADE` on `patient_documents`) using **Google Gemini Embeddings** (`gemini-embedding-001`, `outputDimensionality = 384`) — preventing ephemeral disk loss on Render and keeping local dev and production in the same vector space.
   - **Local Development Fallback (ChromaDB)**: When `DATABASE_URL` is omitted (or `RAG_STORE_BACKEND=chroma`), automatically stores vectors in local ChromaDB (`rag_service/chroma_data`) and uses `SentenceTransformer("all-MiniLM-L6-v2")` when installed in `rag_service/venv`.
4. **Personal Data Gating (`server.js` + `rag_engine.py` + `main.py`)**: `isExplicitPersonalHealthQuery` / `is_personal_health_query` checks whether the user asked about their own records (`my allergies`, `my lab report`, etc.). Non-personal questions and **"Discuss with Life-Link"** news cards bypass profile injection and vector retrieval (`min_similarity >= 0.2`) so private data is never exposed unnecessarily.
5. **Voice Input (`useVoiceDictation.js`) & TTS (`useSpeechPlayback.js`)**: Uses browser `SpeechRecognition` first, falling back to `MediaRecorder` -> `POST /api/chat/transcribe` (Groq Whisper `whisper-large-v3-turbo` or Gemini audio) for unsupported browsers like Firefox. AI replies include a **Listen / Stop** control powered by `window.speechSynthesis`.

</details>

---

### 3. How Doctor Access & QR Verification Work

```mermaid
sequenceDiagram
    participant P as Patient
    participant QR as QR / Health ID
    participant D as Verified Doctor Portal
    participant API as Node.js Backend
    participant DB as PostgreSQL / R2

    P->>QR: Shares QR code (/doctor/portal?healthId=LL-XXXXX)
    D->>API: Doctor logs in with optional TOTP MFA
    D->>API: POST /api/doctor/patient/:healthId/access
    API->>DB: Verify doctor verification_status is verified
    API->>DB: Insert doctor snapshot & timestamp into access_logs
    API->>DB: Create 30-min session in doctor_patient_sessions
    API-->>D: Return decrypted emergency summary & presigned R2 URLs
    P->>API: GET /api/access-log (Views who accessed & when)
```

---

### 4. How Health Room Multiplayer Scoring Works

1. A patient creates a challenge room (`/health-room`) choosing 1–8 players and receives a unique 6-character code (`health_rooms`), automatically joining as Member #1.
2. When started (`POST /api/health-rooms/:code/start`), `backend/healthScoring.js` fetches live city air quality via **Open-Meteo** (`fetchCityAverageAqi`) for each member's saved city.
3. Each participant is scored deterministically from their voluntarily entered vitals, sleep, exercise, hydration, diet, checkup recency, and live AQI (`computeDeterministicHealthScore`), with a bounded qualitative LLM adjustment (`-3` to `+3`).
4. Only **display names, ranks, and total scores** appear on the shared leaderboard; detailed category breakdowns and AI insights remain strictly private per user (`myPrivateBreakdown`).

---

## Project Structure

```text
life-link/
├── frontend/                              # React 18 + Vite SPA (deployed on Vercel)
│   └── src/
│       ├── api.js                         # Axios instance bound to VITE_API_URL
│       ├── App.jsx                        # Auth state, offline sync banner & routes
│       ├── components/
│       │   ├── BackButton/                # Shared in-page navigation back button
│       │   ├── NetworkStatusBanner/       # Online/offline sync indicator
│       │   └── RegisterChoiceModal/       # Patient vs Doctor signup chooser
│       ├── hooks/
│       │   ├── useVoiceDictation.js       # Web Speech API + MediaRecorder fallback hook
│       │   └── useSpeechPlayback.js       # Browser SpeechSynthesis TTS hook
│       ├── pages/
│       │   ├── LandingPage/               # Hero, features, emergency snapshot, testimonials, FAQs, visitor counter
│       │   ├── LoginPage/                 # Unified login + ForgotPasswordPage + ResetPasswordPage
│       │   ├── RegisterPage/              # Step 1 patient signup -> redirects to /edit-profile
│       │   ├── EditProfilePage/           # Clinical, lifestyle, vitals & photo upload editor
│       │   ├── DashboardPage/             # Chat workspace, voice capsule, News tab, HealthDataModal, SettingsModal
│       │   ├── EmergencyPage/             # Doctor Portal (/doctor/portal) + MFA setup + DoctorProfileModal
│       │   ├── AccessLogPage/             # Patient audit log cards & doctor credential modal
│       │   ├── HealthRoomPage/            # Multiplayer wellness room lobby & leaderboard
│       │   └── DoctorRegisterPage/        # Doctor credential & verification signup
│       └── utils/
│           └── offlineStorage.js          # Local emergency card & doctor offline log queue
│
├── backend/                               # Express API Server (port 3001, deployed on Render)
│   ├── server.js                          # Auth, AI chat SSE, voice transcribe, profiles, rooms, audit logs
│   ├── database.js                        # Neon PostgreSQL pool + SQLite fallback & auto-migrations
│   ├── schema.postgres.sql                # Canonical 13-table PostgreSQL + pgvector schema
│   ├── cryptoUtils.js                     # Strict AES-256-GCM encrypt/decrypt helpers
│   ├── healthScoring.js                   # Deterministic + Open-Meteo AQI + LLM Health Room scorer
│   ├── newsService.js                     # 7-feed RSS + GNews aggregator, og:image scraper, 30-min cache
│   ├── r2Storage.js                       # Cloudflare R2 S3 upload & 15-min presigned URLs
│   ├── ragLoader.js                       # PDF text extractor & fallback handler
│   └── scripts/
│       ├── migrateEncryptionKey.js        # Re-encrypts existing DB profiles onto a new ENCRYPTION_KEY
│       └── cleanupDemoDoctors.js          # One-time cleanup utility for legacy seeded demo rows
│
├── rag_service/                           # Python FastAPI RAG Microservice (port 8000 / $PORT)
│   ├── main.py                            # /health, /stats, /query, /chat, /chat/stream, /documents/*
│   ├── config.py                          # Cloud/Render PORT, DATABASE_URL & RAG settings
│   ├── vector_store.py                    # Lazy Neon pgvector (psycopg) + ChromaDB fallback & Gemini/local embeddings
│   ├── rag_engine.py                      # Personal query gating, context builder & Gemini SSE streaming
│   ├── rag.py                             # ContextVar-scoped patient search wrapper for tool calls
│   ├── tool.py                            # Gemini function tools (time, weather, drug check, BMI, KB)
│   ├── text_splitter.py                   # Recursive chunker preserving page metadata
│   ├── document_loader.py                 # pypdf text extractor & sanitizer
│   ├── requirements.txt                   # Deps (FastAPI, psycopg[binary], ChromaDB, httpx, pypdf, numpy)
│   └── start_rag_service.sh               # Local/cloud Uvicorn startup wrapper
│
├── start.sh                               # All-in-one local dev launcher (ports 8000, 3001, 5173)
├── DEPLOYMENT.md                          # Render + Vercel + Neon deployment walkthrough
└── package.json                           # Root convenience scripts (start, rag, backend, frontend)
```

---

## Database Schema

Backed by **Neon PostgreSQL** in production ([`schema.postgres.sql`](./backend/schema.postgres.sql)) with automatic parity in **SQLite** ([`database.js`](./backend/database.js)) for zero-setup local testing:

| Table | Purpose |
|---|---|
| `users` | Patient accounts (`name`, `email`, `password_hash`, unique `health_id`) |
| `doctors` | Doctor accounts, hospital, specialization, verification status, TOTP `mfa_secret`, practice metadata |
| `profiles` | AES-256-GCM encrypted clinical records, vitals, lifestyle fields, document & medication image arrays |
| `patient_documents` | Metadata and extracted text for PDFs/scans stored in Cloudflare R2 (`rag_status`) |
| `document_chunks` | Persistent Neon `pgvector` (`vector(384)` + HNSW cosine index) chunk embeddings linked to `patient_documents` |
| `access_logs` | Timestamped doctor audit snapshots (`doctor_license`, hospital, reason) per `health_id` |
| `doctor_patient_sessions` | Active 30-minute doctor emergency lookup sessions |
| `chat_threads` | Patient chat thread headers & `is_archived` flag |
| `chat_messages` | Persisted user/assistant messages, referenced record chips, and RAG citations |
| `health_rooms` | Multiplayer room metadata (`room_code`, `max_members`, `status`) |
| `health_room_members` | Member ranks, scores, AQI snapshots, and encrypted/private score breakdowns |
| `password_reset_tokens` | Expiring single-use reset tokens for patient accounts |
| `site_stats` | Global persistent counters (`total_visitors`) |

---

## API Overview

| Group | Key Endpoints |
|---|---|
| **Auth & Security** | `POST /api/register`, `POST /api/login`, `POST /api/forgot-password`, `POST /api/reset-password`, `POST /api/doctors/register`, `POST /api/doctors/login`, `POST /api/doctors/mfa/*` |
| **Patient Profile** | `GET /api/profile`, `POST /api/profile`, `POST /api/upload-image` |
| **Cloud Documents (R2)** | `POST /api/documents/upload`, `GET /api/documents`, `GET /api/documents/:id/view`, `GET /api/documents/:id/download`, `DELETE /api/documents/:id` |
| **AI Chat, Voice & History** | `POST /api/chat` (SSE or JSON), `POST /api/chat/transcribe`, `GET/POST /api/chats`, `PUT /api/chats/:id/title`, `PATCH /api/chats/:id/archive`, `DELETE /api/chats/:id`, `POST /api/chats/:id/messages` |
| **Medical News & Visitors** | `GET /api/news` (`?refresh=1`), `GET /api/visitors`, `POST /api/visitors/increment` |
| **Doctor Portal & Audit** | `POST /api/doctor/patient/:healthId/access`, `GET /api/doctor/patient/:healthId`, `GET /api/emergency/:healthId`, `GET /api/doctor/patient/:healthId/documents`, `GET /api/access-log`, `POST /api/access-log/offline-sync` |
| **Health Room** | `GET /api/health-rooms`, `POST /api/health-rooms`, `GET /api/health-rooms/:code`, `POST /api/health-rooms/:code/join`, `POST /api/health-rooms/:code/start` |
| **Python RAG (`rag_service`)** | `GET /health`, `GET /stats`, `POST /documents/index-text`, `POST /documents/index-file`, `POST /documents/delete`, `POST /query`, `POST /chat`, `POST /chat/stream` |

---

## Getting Started Locally

### Prerequisites
- **Node.js `>= 22.13.0`** (uses built-in `node:sqlite`, `fetch`, and `FormData`)
- **Python `3.10+`** & **npm**

### 1. Clone & Install

```bash
git clone https://github.com/Ravikant-1965/Life-Link.git
cd Life-Link

cd backend && npm install
cd ../frontend && npm install

cd ../rag_service
python3 -m venv venv
./venv/bin/pip install -r requirements.txt
```

### 2. Configure Environment Variables

Create `backend/.env` from [`backend/.env.example`](./backend/.env.example):

```bash
cp backend/.env.example backend/.env
```

Generate random 32-byte hex keys for `ENCRYPTION_KEY` and `JWT_SECRET`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Key environment variables in `backend/.env`:

| Variable | Required | Description |
|---|---|---|
| `ENCRYPTION_KEY` | **Yes** | Secret used for AES-256-GCM medical data encryption (server refuses to start if unset) |
| `JWT_SECRET` | **Yes (prod)** | Signs 7-day patient & doctor auth tokens |
| `DATABASE_URL` | Prod | Neon PostgreSQL connection string (shared by Node API & Python `rag_service` `pgvector`); omit locally to use SQLite + ChromaDB |
| `GEMINI_API_KEY` | Recommended | Powers AI chat, tool calls, Health Room insights, and `gemini-embedding-001` vectors |
| `GROQ_API_KEY` | Optional | Enables Groq fallback chat (`llama-3.3-70b-versatile`) and Whisper speech transcription |
| `RAG_SERVICE_URL` | Optional | Python RAG base URL (defaults locally to `http://127.0.0.1:8000`) |
| `RAG_STORE_BACKEND` | Optional | Override vector store backend (`pgvector` or `chroma`; auto-selects `pgvector` when `DATABASE_URL` is PostgreSQL) |
| `DOCTOR_VERIFICATION_CODE` | Optional | Code allowing doctors to self-verify during `/doctor/register` |
| `ADMIN_REVIEW_KEY` | Optional | Key for `/api/admin/doctors` verification endpoints |
| `CORS_ORIGINS` / `FRONTEND_URL` | Prod | Allowed frontend origin(s), e.g., `http://localhost:5173` or Vercel URL |
| `R2_*` / `CLOUDINARY_*` / `SMTP_*` / `GNEWS_API_KEY` | Optional | Cloudflare R2 bucket credentials, Cloudinary photos, email reset SMTP, GNews API |

### 3. Run the Full Stack

Launch Python RAG (`:8000`), Express backend (`:3001`), and Vite frontend (`:5173`) together:

```bash
npm start
```

Or run each service individually:

```bash
npm run rag       # Python FastAPI RAG microservice
npm run backend   # Node.js Express API (nodemon)
npm run frontend  # React + Vite dev server
```

---

## Maintenance Scripts & Deployment

- **Rotate `ENCRYPTION_KEY` on existing database profiles:**
  ```bash
  OLD_ENCRYPTION_KEY="<previous-key>" node backend/scripts/migrateEncryptionKey.js
  ```
- **Remove legacy seeded demo doctors/logs (if upgrading an older DB):**
  ```bash
  node backend/scripts/cleanupDemoDoctors.js
  ```

For cloud hosting instructions (Vercel Frontend + Render Node Backend + Render Python RAG + Neon PostgreSQL), see [`DEPLOYMENT.md`](./DEPLOYMENT.md).

<details>
<summary><b>Render Web Service configuration cheat-sheet</b></summary>

- **Service 1 — Node Backend (`backend`):** Root Directory `backend`, Build `npm ci`, Start `npm start`, Health Check `/api/health`. Set `ENCRYPTION_KEY`, `JWT_SECRET`, `DATABASE_URL`, `GEMINI_API_KEY`, `CORS_ORIGINS`, and `RAG_SERVICE_URL=https://<your-rag-service>.onrender.com`.
- **Service 2 — Python RAG (`rag_service`):** Root Directory `rag_service`, Build `pip install -r requirements.txt`, Start `uvicorn main:app --host 0.0.0.0 --port $PORT`, Health Check `/health`. Set `GEMINI_API_KEY` and `DATABASE_URL` (same Neon PostgreSQL URL for persistent `pgvector` storage).
- **Frontend (Vercel):** Root Directory `frontend`, Build `npm run build`, Output `dist`, Environment Variable `VITE_API_URL=https://<your-node-backend>.onrender.com`.

</details>
