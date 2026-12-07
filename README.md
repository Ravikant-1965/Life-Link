# Life-Link

**Emergency Health Identity Platform & AI Clinical Companion**

Life-Link bridges patients and verified emergency doctors with encrypted medical identities, scannable QR access cards, cloud medical record storage, live health news, multiplayer wellness challenges, and an AI RAG clinical assistant.

---

## Live Deployment

- **Frontend (Vercel):** [https://life-link-fawn.vercel.app](https://life-link-fawn.vercel.app)
- **Backend API (Render — Node.js):** `https://life-link-zjyg.onrender.com` (`/api/health`)
- **RAG Microservice (Render — Python):** `https://life-link-rag.onrender.com` (`/health`)

---

## Key Features

### 1. Encrypted Health Identity & Emergency QR Card
- Every patient receives a unique `LL-XXXXX` Health ID on signup along with a QR code pointing to `/doctor/portal?healthId=LL-XXXXX`.
- Sensitive clinical fields (blood group, allergies, chronic conditions, medications, surgeries, emergency contacts, vitals, and lifestyle details) are encrypted at rest with **AES-256-GCM** (`backend/cryptoUtils.js`).
- Voluntary two-step onboarding (`/register` -> `/edit-profile`) lets users skip optional fields and complete or update them anytime.

### 2. Verified Doctor Portal & Patient Access Audit Log
- Doctors register separately (`/doctor/register`) with medical license, hospital, specialization, and verification code (or admin review), with optional **TOTP Multi-Factor Authentication (MFA)** (`otplib`).
- Verified doctors unlock a patient's emergency summary, uploaded scans/PDFs, and medication photos via Health ID or QR code for timed **30-minute sessions** (`/doctor/portal`).
- Every doctor lookup (online or synced from offline emergency caches via `POST /api/access-log/offline-sync`) is recorded in `access_logs` and visible to the patient at `/access-log`.

### 3. AI Medical Chat with Hybrid RAG & Voice Controls
- **Python FastAPI + ChromaDB RAG Service (`rag_service/`):** Splits uploaded medical PDFs into overlapping chunks, embeds them (384-dim via `gemini-embedding-001` in cloud or `all-MiniLM-L6-v2` locally), and retrieves patient-scoped matches with page citations (`health_id` filtered).
- **Personal Data Gating:** Private medical profiles and document chunks are retrieved and cited only when the user explicitly asks about their own health data or uploaded records—never during general health or news discussions.
- **Resilient LLM Fallbacks (`POST /api/chat`):** Streams from the Python RAG service first and seamlessly falls back to direct Gemini or Groq (`GROQ_API_KEY`) if the RAG microservice is unavailable.
- **Voice Input & Read-Aloud:** Includes a microphone dictation button (`Web Speech API` with automatic `MediaRecorder` -> `POST /api/chat/transcribe` Groq Whisper / Gemini fallback) and a **Listen / Stop** Text-to-Speech button (`SpeechSynthesis`) on assistant responses.
- **Persistent Threads & Archiving:** Chat sessions and messages sync to PostgreSQL/SQLite (`chat_threads`, `chat_messages`), with GPT-style **Archive** and `"Archive instead?"` delete confirmation plus an **Archived Chats** manager inside Settings.

### 4. Encrypted Document & Photo Vault (`HealthDataModal`)
- Upload PDFs and diagnostic images (up to 25 MB) stored securely in **Cloudflare R2** (`@aws-sdk/client-s3`) with 15-minute presigned view/download URLs, plus **Cloudinary** support for profile document and medication photos.
- Uploaded PDFs are automatically text-extracted (`pdf-parse`) and indexed into ChromaDB for semantic search.

### 5. Live Health News & Advisories
- `GET /api/news` aggregates live clinical and public health feeds from **BBC Health**, **The New York Times Health**, **KFF Health News**, **NPR Health**, **News-Medical**, **World Health Organization (WHO)**, and **MedlinePlus (NIH)** with 30-minute caching (`?refresh=1` to bypass), publisher `og:image` enrichment, alternating horizontal image cards, category filters, search, and one-click **"Discuss with Life-Link"**.

### 6. Multiplayer Health Room (`/health-room`)
- Create or join wellness challenge rooms with a 6-character invite code (supports solo 1-player rooms up to multi-player challenges).
- Evaluates disclosed lifestyle habits, vitals, and live city AQI (`backend/healthScoring.js`) to compute private score breakdowns and shared leaderboard ranks while keeping sensitive medical records hidden from other participants.

---

## Architecture & Tech Stack

| Layer | Technologies | Directory |
| :--- | :--- | :--- |
| **Frontend** | React 18, Vite 5, React Router 6, Axios, `qrcode.react` | [`frontend/`](./frontend) |
| **Backend API** | Node.js (>=22.13), Express 4, JWT, `bcryptjs`, `otplib`, Multer, `pdf-parse`, Nodemailer | [`backend/`](./backend) |
| **Database** | PostgreSQL (**Neon**) in production (`pg`), `node:sqlite` fallback locally | [`backend/database.js`](./backend/database.js), [`backend/schema.postgres.sql`](./backend/schema.postgres.sql) |
| **Object & Media Storage** | Cloudflare R2 (S3 API) & Cloudinary | [`backend/r2Storage.js`](./backend/r2Storage.js) |
| **RAG Microservice** | Python FastAPI, Uvicorn, ChromaDB, Gemini Embeddings (`gemini-embedding-001`), LangChain Splitters, `pypdf` | [`rag_service/`](./rag_service) |

### Project Structure

```text
life-link/
├── frontend/                   # React + Vite SPA
│   └── src/
│       ├── components/         # Shared UI components (BackButton, NetworkStatusBanner, RegisterChoiceModal)
│       ├── hooks/              # Voice dictation & TTS speech playback hooks
│       ├── pages/              # Landing, Auth, Dashboard, EditProfile, EmergencyPage, AccessLog, HealthRoom
│       └── utils/              # Offline storage & sync helpers
├── backend/                    # Express API server (port 3001)
│   ├── scripts/                # Maintenance scripts (encryption key rotation, demo cleanup)
│   ├── server.js               # Main API routes & SSE chat streaming
│   ├── database.js             # Neon PostgreSQL / SQLite connection & migrations
│   ├── cryptoUtils.js          # AES-256-GCM encryption utilities
│   ├── healthScoring.js        # Health Room scoring & live city AQI evaluator
│   ├── newsService.js          # Live RSS & GNews health news aggregator
│   ├── r2Storage.js            # Cloudflare R2 upload & presigned URL helpers
│   └── ragLoader.js            # PDF text extraction & page chunking
├── rag_service/                # Python FastAPI RAG microservice (port 8000 / $PORT)
│   ├── main.py                 # FastAPI endpoints (/health, /chat, /chat/stream, /documents/*)
│   ├── vector_store.py         # Lazy ChromaDB PersistentClient + Gemini/local embeddings
│   ├── rag_engine.py           # Personal query gating, context builder & Gemini SSE streaming
│   └── start_rag_service.sh    # Virtualenv bootstrap & Uvicorn launcher
├── start.sh                    # Starts Python RAG, Node backend, and Vite frontend together
├── DEPLOYMENT.md               # Render + Vercel deployment guide
└── package.json                # Root helper scripts
```

---

## Local Development Setup

### Prerequisites
- **Node.js** `>= 22.13.0` (required for built-in `node:sqlite` and `FormData`/`fetch`)
- **Python** `3.10+`
- **npm**

### 1. Clone & Install Dependencies

```bash
git clone https://github.com/Ravikant-1965/Life-Link.git
cd Life-Link

# Install backend dependencies
cd backend && npm install

# Install frontend dependencies
cd ../frontend && npm install

# (Optional) Create Python venv and install RAG dependencies
cd ../rag_service
python3 -m venv venv
./venv/bin/pip install -r requirements.txt
```

### 2. Configure Environment Variables

Copy [backend/.env.example](./backend/.env.example) to `backend/.env` and fill in your values:

```bash
cp backend/.env.example backend/.env
```

Generate strong secrets for `JWT_SECRET` and `ENCRYPTION_KEY`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Important `backend/.env` variables:
- `ENCRYPTION_KEY` *(required)* — AES-256 secret used for medical record encryption. Server startup requires this key.
- `JWT_SECRET` *(required in production)* — Secret used to sign patient & doctor JWTs.
- `DATABASE_URL` *(optional locally, recommended in production)* — Neon/PostgreSQL connection string; omit to use local SQLite (`DATABASE_PATH=./lifelink.db`).
- `GEMINI_API_KEY` — Enables AI chat streaming, voice transcription fallback, and Health Room insights.
- `GROQ_API_KEY` — Optional Groq fallback for chat (`llama-3.3-70b-versatile`) and Whisper speech transcription (`whisper-large-v3-turbo`).
- `RAG_SERVICE_URL` — URL of the Python RAG service (defaults to `http://127.0.0.1:8000`).
- `DOCTOR_VERIFICATION_CODE` & `ADMIN_REVIEW_KEY` — Used for verifying doctor accounts.
- `CORS_ORIGINS` & `FRONTEND_URL` — Allowed frontend origin(s), e.g., `http://localhost:5173`.
- Cloudflare R2 / Cloudinary / SMTP / `GNEWS_API_KEY` variables as needed.

### 3. Run Locally

Start all three services (Python RAG on `8000`, Node backend on `3001`, Vite frontend on `5173`) at once:

```bash
npm start
```

Or run them individually in separate terminals:

```bash
npm run rag       # Python RAG service (port 8000)
npm run backend   # Express API with nodemon (port 3001)
npm run frontend  # Vite React dev server (port 5173)
```

---

## Maintenance Scripts

- **Rotate `ENCRYPTION_KEY` for existing encrypted `profiles` rows:**
  ```bash
  OLD_ENCRYPTION_KEY="<previous-key>" node backend/scripts/migrateEncryptionKey.js
  ```
- **Remove seeded demo doctors/logs (if migrating an older database):**
  ```bash
  node backend/scripts/cleanupDemoDoctors.js
  ```

---

## Deployment

See [DEPLOYMENT.md](./DEPLOYMENT.md) for step-by-step instructions on deploying the **Node.js backend** and **Python `rag_service`** to Render alongside the **React frontend** on Vercel and **Neon PostgreSQL**.

### Summary of Render Settings for `rag_service`
- **Root Directory:** `rag_service`
- **Build Command:** `pip install -r requirements.txt`
- **Start Command:** `uvicorn main:app --host 0.0.0.0 --port $PORT`
- **Health Check Path:** `/health`
- **Environment Variable:** `GEMINI_API_KEY` (and set `RAG_SERVICE_URL` on the Node.js service to your deployed `rag_service` URL)
