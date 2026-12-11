-- LifeLink PostgreSQL Schema
-- Compatible with Neon.tech, Supabase, AWS RDS, and local PostgreSQL

CREATE TABLE IF NOT EXISTS users (
    id              SERIAL PRIMARY KEY,
    name            TEXT NOT NULL,
    email           TEXT NOT NULL UNIQUE,
    password_hash   TEXT NOT NULL,
    health_id       TEXT NOT NULL UNIQUE,
    created_at      TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS doctors (
    id                   SERIAL PRIMARY KEY,
    name                 TEXT NOT NULL,
    email                TEXT NOT NULL UNIQUE,
    password_hash        TEXT NOT NULL,
    license_number       TEXT NOT NULL UNIQUE,
    hospital             TEXT NOT NULL DEFAULT '',
    specialization       TEXT NOT NULL DEFAULT '',
    verification_status  TEXT NOT NULL DEFAULT 'pending',
    verified_at          TEXT,
    created_at           TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    mfa_secret           TEXT,
    mfa_enabled          INTEGER NOT NULL DEFAULT 0,
    department           TEXT NOT NULL DEFAULT '',
    qualifications       TEXT NOT NULL DEFAULT '',
    experience_years     TEXT NOT NULL DEFAULT '',
    phone                TEXT NOT NULL DEFAULT '',
    avatar_url           TEXT NOT NULL DEFAULT '',
    bio                  TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS profiles (
    id                       SERIAL PRIMARY KEY,
    user_id                  INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    full_name                TEXT,
    date_of_birth            TEXT,
    blood_group              TEXT,
    emergency_contact_name   TEXT,
    emergency_contact_phone  TEXT,
    organ_donor_status       TEXT DEFAULT 'Not specified',
    previous_prescriptions   TEXT,
    age                      INTEGER,
    weight                   TEXT,
    gender                   TEXT,
    chief_complaint          TEXT,
    chronic_conditions       TEXT,
    previous_surgeries       TEXT,
    allergies                TEXT,
    current_medications      TEXT,
    previous_treatments      TEXT,
    lab_results              TEXT,
    kidney_liver_function    TEXT,
    pregnancy_status         TEXT,
    family_history           TEXT,
    substance_use            TEXT,
    mental_health_status     TEXT,
    height_cm                TEXT,
    weight_kg                TEXT,
    city                     TEXT,
    sleep_hours              TEXT,
    exercise_days            TEXT,
    hydration_liters         TEXT,
    diet_quality             TEXT,
    smoking_alcohol          TEXT,
    stress_level             TEXT,
    blood_pressure           TEXT,
    blood_sugar              TEXT,
    resting_heart_rate       TEXT,
    last_checkup_months      TEXT,
    medical_files            TEXT,
    document_images          TEXT DEFAULT '[]',
    medication_images        TEXT DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS access_logs (
    id                  SERIAL PRIMARY KEY,
    health_id           TEXT NOT NULL,
    doctor_id           INTEGER,
    doctor_name         TEXT,
    doctor_email        TEXT,
    doctor_license      TEXT,
    department          TEXT,
    hospital            TEXT,
    specialization      TEXT,
    qualifications      TEXT,
    experience_years    TEXT,
    phone               TEXT,
    avatar_url          TEXT,
    access_reason       TEXT,
    accessed_at         TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id              SERIAL PRIMARY KEY,
    email           TEXT NOT NULL,
    token           TEXT NOT NULL UNIQUE,
    expires_at      BIGINT NOT NULL,
    used            INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS doctor_patient_sessions (
    id              SERIAL PRIMARY KEY,
    doctor_id       INTEGER NOT NULL,
    health_id       TEXT NOT NULL,
    started_at      BIGINT NOT NULL,
    expires_at      BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS site_stats (
    key             TEXT PRIMARY KEY,
    value           INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS patient_documents (
    id               SERIAL PRIMARY KEY,
    user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    health_id        TEXT NOT NULL,
    file_name        TEXT NOT NULL,
    file_key         TEXT NOT NULL,
    file_size        BIGINT NOT NULL,
    mime_type        TEXT NOT NULL,
    category         TEXT DEFAULT 'General',
    extracted_text   TEXT,
    page_count       INTEGER DEFAULT 1,
    rag_status       TEXT DEFAULT 'pending',
    uploaded_at      TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

INSERT INTO site_stats (key, value)
VALUES ('total_visitors', 1428)
ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS chat_threads (
    id          TEXT PRIMARY KEY,
    user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title       TEXT NOT NULL DEFAULT 'New Health Inquiry',
    is_archived INTEGER NOT NULL DEFAULT 0,
    created_at  TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at  TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS chat_messages (
    id                 SERIAL PRIMARY KEY,
    chat_id            TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
    role               TEXT NOT NULL,
    content            TEXT NOT NULL,
    referenced_records TEXT DEFAULT '[]',
    sources            TEXT DEFAULT '[]',
    engine             TEXT DEFAULT '',
    created_at         TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_chat_threads_user_id ON chat_threads(user_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_chat_id ON chat_messages(chat_id);

CREATE TABLE IF NOT EXISTS health_rooms (
    id               SERIAL PRIMARY KEY,
    room_code        TEXT NOT NULL UNIQUE,
    title            TEXT NOT NULL DEFAULT 'Health Challenge Room',
    creator_user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    max_members      INTEGER NOT NULL DEFAULT 4,
    status           TEXT NOT NULL DEFAULT 'waiting',
    created_at       TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    completed_at     TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS health_room_members (
    id                      SERIAL PRIMARY KEY,
    room_id                 INTEGER NOT NULL REFERENCES health_rooms(id) ON DELETE CASCADE,
    user_id                 INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    total_score             DOUBLE PRECISION,
    rank                    INTEGER,
    private_breakdown_json  TEXT DEFAULT '{}',
    aqi_snapshot            TEXT DEFAULT '',
    joined_at               TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (room_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_health_rooms_code ON health_rooms(room_code);
CREATE INDEX IF NOT EXISTS idx_health_room_members_room_id ON health_room_members(room_id);
CREATE INDEX IF NOT EXISTS idx_health_room_members_user_id ON health_room_members(user_id);

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE IF NOT EXISTS document_chunks (
    chunk_id     TEXT PRIMARY KEY,
    document_id  INTEGER NOT NULL REFERENCES patient_documents(id) ON DELETE CASCADE,
    health_id    TEXT NOT NULL,
    file_name    TEXT NOT NULL,
    category     TEXT DEFAULT 'General',
    page_number  INTEGER DEFAULT 1,
    chunk_index  INTEGER DEFAULT 1,
    content      TEXT NOT NULL,
    embedding    vector(384) NOT NULL,
    created_at   TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_document_chunks_health_id ON document_chunks(health_id);
CREATE INDEX IF NOT EXISTS idx_document_chunks_hnsw ON document_chunks USING hnsw (embedding vector_cosine_ops);
