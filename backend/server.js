require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const nodemailer = require('nodemailer');
const crypto = require('crypto');
const cloudinary = require('cloudinary').v2;
const { generateSecret, generateURI, verifySync } = require('otplib');
const QRCode = require('qrcode');
const { initDatabase, getDb } = require('./database');
const { encryptText, decryptText } = require('./cryptoUtils');
const { getMedicalNews } = require('./newsService');
const {
    fetchCityAverageAqi,
    computeDeterministicHealthScore,
    evaluateRoomMembersBatch
} = require('./healthScoring');
const multer = require('multer');
const {
    uploadToR2,
    getPresignedDownloadUrl,
    getPresignedViewUrl,
    deleteFromR2,
    formatBytes,
    bucketName
} = require('./r2Storage');

const {
    cleanMedicalText,
    extractTextFromBuffer,
    loadAndExtractDocument
} = require('./ragLoader');

const documentUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 25 * 1024 * 1024 // 25 MB max limit
    },
    fileFilter: (_req, file, cb) => {
        const allowedMimes = [
            'application/pdf',
            'image/jpeg',
            'image/png',
            'image/webp',
            'image/heic',
            'image/heif'
        ];
        if (allowedMimes.includes(file.mimetype) || file.originalname.match(/\.(pdf|jpe?g|png|webp|heic|heif)$/i)) {
            cb(null, true);
        } else {
            cb(new Error('Only PDF documents and medical images (JPG, PNG, WEBP) are supported.'));
        }
    }
});

const audioUpload = multer({
    storage: multer.memoryStorage(),
    limits: {
        fileSize: 12 * 1024 * 1024 // 12 MB voice clip cap
    },
    fileFilter: (_req, file, cb) => {
        const mime = (file.mimetype || '').toLowerCase();
        if (
            mime.startsWith('audio/')
            || mime === 'video/webm'
            || mime === 'application/octet-stream'
            || /\.(webm|ogg|mp3|wav|m4a|mp4|aac|opus)$/i.test(file.originalname || '')
        ) {
            cb(null, true);
        } else {
            cb(new Error('Unsupported audio format. Please record audio using a supported browser microphone.'));
        }
    }
});

const ALLOWED_CLOUDINARY_FOLDERS = new Set([
    'lifelink_medical_docs',
    'lifelink_medication_photos',
    'lifelink_avatars'
]);

function isCloudinaryConfigured() {
    return Boolean(
        process.env.CLOUDINARY_CLOUD_NAME
        && process.env.CLOUDINARY_API_KEY
        && process.env.CLOUDINARY_API_SECRET
    );
}

if (isCloudinaryConfigured()) {
    cloudinary.config({
        cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
        api_key: process.env.CLOUDINARY_API_KEY,
        api_secret: process.env.CLOUDINARY_API_SECRET
    });
}

function resolveCloudinaryFolder(userId, rawFolder) {
    const safeSubfolder = ALLOWED_CLOUDINARY_FOLDERS.has(rawFolder)
        ? rawFolder
        : 'lifelink_medical_docs';
    return `lifelink/patient_${userId}/${safeSubfolder}`;
}

async function uploadImageToCloudinary(imageData, userId, rawFolder) {
    const folder = resolveCloudinaryFolder(userId, rawFolder);
    const result = await cloudinary.uploader.upload(imageData, {
        folder,
        resource_type: 'image',
        transformation: [{ quality: 'auto:good', fetch_format: 'auto' }]
    });
    return { url: result.secure_url, publicId: result.public_id };
}

/**
 * Automatically uploads any remaining data:image/* entries to Cloudinary when configured,
 * keeping PostgreSQL rows compact and fast.
 */
async function resolveAndMigrateProfileImages(items, userId, folderName) {
    const clean = sanitizeImageDataArray(items);
    if (!isCloudinaryConfigured() || clean.length === 0) {
        return clean;
    }

    const resolved = [];
    for (const item of clean) {
        if (item.startsWith('data:image/')) {
            try {
                const uploaded = await uploadImageToCloudinary(item, userId, folderName);
                resolved.push(uploaded.url);
            } catch (err) {
                console.warn(`[Cloudinary Migration Warning] Falling back for ${folderName}:`, err.message);
                resolved.push(item);
            }
        } else {
            resolved.push(item);
        }
    }
    return resolved;
}

function extractCloudinaryPublicId(url) {
    if (typeof url !== 'string' || !url.includes('res.cloudinary.com')) return null;
    const match = url.match(/\/upload\/(?:v\d+\/)?(.+)\.[a-zA-Z0-9]+$/);
    return match ? match[1] : null;
}

function cleanupRemovedCloudinaryImages(previousItems, nextItems) {
    if (!isCloudinaryConfigured() || !Array.isArray(previousItems) || previousItems.length === 0) {
        return;
    }
    const nextSet = new Set(Array.isArray(nextItems) ? nextItems : []);
    for (const prevUrl of previousItems) {
        if (!nextSet.has(prevUrl)) {
            const publicId = extractCloudinaryPublicId(prevUrl);
            if (publicId) {
                cloudinary.uploader.destroy(publicId, { resource_type: 'image' }).catch((err) => {
                    console.warn(`[Cloudinary Cleanup Warning] Failed to delete ${publicId}:`, err.message);
                });
            }
        }
    }
}

function verifyTotpCode(token, secret) {
    if (!token || !secret) return false;
    try {
        const result = verifySync({ token: String(token).trim(), secret });
        return Boolean(result && result.valid);
    } catch (_err) {
        return false;
    }
}

let mailTransporter;
if (process.env.SMTP_HOST) {
    if (process.env.SMTP_HOST.includes('gmail.com')) {
        mailTransporter = nodemailer.createTransport({
            service: 'gmail',
            auth: {
                user: process.env.SMTP_USER,
                pass: process.env.SMTP_PASS
            }
        });
    } else {
        mailTransporter = nodemailer.createTransport({
            host: process.env.SMTP_HOST,
            port: parseInt(process.env.SMTP_PORT || '587'),
            secure: process.env.SMTP_SECURE === 'true',
            auth: {
                user: process.env.SMTP_USER,
                pass: process.env.SMTP_PASS
            }
        });
    }
} else {
    mailTransporter = {
        sendMail: async (options) => {
            console.log('\n========================================');
            console.log('MOCK EMAIL SENT');
            console.log('To:', options.to);
            console.log('Subject:', options.subject);
            console.log('Body:', options.text);
            console.log('========================================\n');
            return { messageId: 'mock-id' };
        }
    };
}


function resolveJwtSecret() {
    const envSecret = (process.env.JWT_SECRET || '').trim();
    if (envSecret) return envSecret;

    if (process.env.NODE_ENV === 'production') {
        console.error('FATAL: JWT_SECRET environment variable must be set in production.');
        process.exit(1);
    }

    // Generate an ephemeral random secret in development so no static fallback string exists in code
    console.warn('[Security Warning] JWT_SECRET not set in .env; using an ephemeral random secret for this session.');
    return crypto.randomBytes(48).toString('hex');
}

function safeSecretEquals(provided, expected) {
    if (!expected || typeof provided !== 'string') return false;
    const a = Buffer.from(provided.trim(), 'utf8');
    const b = Buffer.from(expected, 'utf8');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
}

const app = express();
const PORT = process.env.PORT || 3001;
const JWT_SECRET = resolveJwtSecret();
const DOCTOR_VERIFICATION_CODE = (process.env.DOCTOR_VERIFICATION_CODE || '').trim();
const ADMIN_REVIEW_KEY = (process.env.ADMIN_REVIEW_KEY || '').trim();
const allowedOrigins = new Set(
    [
        'http://localhost:5173',
        'http://127.0.0.1:5173',
        process.env.FRONTEND_URL,
        ...(process.env.CORS_ORIGINS || '').split(',')
    ]
        .filter(Boolean)
        .map((origin) => origin.trim().replace(/\/+$/, ''))
);

app.disable('x-powered-by');
app.use(cors({
    origin(origin, callback) {
        if (!origin || allowedOrigins.has(origin.replace(/\/+$/, ''))) {
            callback(null, true);
            return;
        }

        callback(null, false);
    },
    credentials: true
}));
app.use(express.json({ limit: '12mb' }));
app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
});

app.use((req, res, next) => {
    console.log(`${req.method} ${req.url}`);
    next();
});

async function seedDoctorProfilesAndLogs(db) {
    try {
        const defaultPasswordHash = bcrypt.hashSync('Doctor@123', 10);
        const now = Date.now();

        const fakeDoctors = [
            {
                name: 'Dr. Sarah Johnson',
                email: 'dr.sarah.johnson@metrohealth.org',
                password_hash: defaultPasswordHash,
                license_number: 'MED-CARD-782104',
                hospital: 'Metro Heart Super Specialty Hospital',
                specialization: 'Cardiovascular Disease & Heart Failure',
                department: 'Cardiology',
                qualifications: 'MBBS, MD (Medicine), DM (Cardiology), FACC',
                experience_years: '8 Years',
                phone: '+1 (555) 382-9102',
                avatar_url: '/doctors/dr_sarah_johnson.jpg',
                bio: 'Senior Consultant Cardiologist specializing in acute coronary triage, cardiac electrophysiology, and non-invasive cardiovascular imaging.',
                reason: 'Emergency Cardiac Rhythm Evaluation & ECG Review',
                timeOffset: 2 * 60 * 60 * 1000 // 2 hours ago
            },
            {
                name: 'Dr. Ching Ming Yu',
                email: 'dr.chingming.yu@apexortho.com',
                password_hash: defaultPasswordHash,
                license_number: 'MED-ORTH-491022',
                hospital: 'Apex Orthopedic & Trauma Institute',
                specialization: 'Musculoskeletal Trauma & Joint Reconstruction',
                department: 'Orthopedics',
                qualifications: 'MBBS, MS (Orthopedics), M.Ch (Ortho)',
                experience_years: '12 Years',
                phone: '+1 (555) 749-1084',
                avatar_url: '/doctors/dr_ching_ming_yu.jpg',
                bio: 'Chief of Orthopedic Trauma specializing in complex fracture reduction, bone biomechanics, and post-traumatic joint stabilization.',
                reason: 'Post-Fracture Bone Radiograph & Musculoskeletal Review',
                timeOffset: 24 * 60 * 60 * 1000 // 1 day ago
            },
            {
                name: 'Dr. Elena Rostova',
                email: 'dr.elena.rostova@stjudeneuro.org',
                password_hash: defaultPasswordHash,
                license_number: 'MED-NEUR-630291',
                hospital: 'St. Jude Neurosciences Centre',
                specialization: 'Stroke Prevention & Cognitive Neurology',
                department: 'Neurology',
                qualifications: 'MBBS, MD, DM (Neurology)',
                experience_years: '10 Years',
                phone: '+1 (555) 492-7815',
                avatar_url: '/doctors/dr_elena_rostova.jpg',
                bio: 'Consultant Neurologist managing emergency acute stroke protocol, neurocritical assessments, and neuromuscular disorders.',
                reason: 'Cranial Nerve Reflex & Neuro-motor Assessment',
                timeOffset: 4 * 24 * 60 * 60 * 1000 // 4 days ago
            },
            {
                name: 'Dr. Rajesh Sharma',
                email: 'dr.rajesh.sharma@apollocare.org',
                password_hash: defaultPasswordHash,
                license_number: 'MED-EMER-551098',
                hospital: 'Apollo Critical Care & Trauma Hospital',
                specialization: 'Acute Trauma Life Support & Critical Care',
                department: 'Emergency Medicine',
                qualifications: 'MBBS, MD (Emergency Medicine), FEM (RCGP-UK)',
                experience_years: '15 Years',
                phone: '+91 98901 33456',
                avatar_url: '/doctors/dr_rajesh_sharma.jpg',
                bio: 'Director of Emergency Services focusing on rapid trauma triage, hemodynamic stabilization, and critical record verification.',
                reason: 'Comprehensive Emergency Triage & Allergy Verification',
                timeOffset: 7 * 24 * 60 * 60 * 1000 // 7 days ago
            }
        ];

        const targetPatientHealthIds = ['LL-2KZAM', 'LL-KQGSX'];

        for (const doc of fakeDoctors) {
            let existingDoc = await db.prepare('SELECT id FROM doctors WHERE email = ? OR license_number = ?').get(doc.email, doc.license_number);
            let doctorId;

            if (!existingDoc) {
                const res = await db.prepare(`
                    INSERT INTO doctors (
                        name, email, password_hash, license_number, hospital,
                        specialization, department, qualifications, experience_years,
                        phone, avatar_url, bio, verification_status, verified_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'verified', datetime('now'))
                `).run(
                    doc.name, doc.email, doc.password_hash, doc.license_number, doc.hospital,
                    doc.specialization, doc.department, doc.qualifications, doc.experience_years,
                    doc.phone, doc.avatar_url, doc.bio
                );
                doctorId = Number(res.lastInsertRowid);
            } else {
                doctorId = existingDoc.id;
                await db.prepare(`
                    UPDATE doctors
                    SET
                        name = ?,
                        hospital = ?,
                        specialization = ?,
                        department = ?,
                        qualifications = ?,
                        experience_years = ?,
                        phone = ?,
                        avatar_url = ?,
                        bio = ?,
                        verification_status = 'verified'
                    WHERE id = ?
                `).run(
                    doc.name, doc.hospital, doc.specialization, doc.department,
                    doc.qualifications, doc.experience_years, doc.phone,
                    doc.avatar_url, doc.bio, doctorId
                );
            }

            for (const healthId of targetPatientHealthIds) {
                const existingLog = await db.prepare(`
                    SELECT id FROM access_logs
                    WHERE health_id = ? AND doctor_license = ?
                `).get(healthId, doc.license_number);

                const accessedAt = new Date(now - doc.timeOffset).toISOString();

                if (!existingLog) {
                    await db.prepare(`
                        INSERT INTO access_logs (
                            health_id, doctor_id, doctor_name, doctor_email, doctor_license,
                            department, hospital, specialization, qualifications, experience_years,
                            phone, avatar_url, access_reason, accessed_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    `).run(
                        healthId, doctorId, doc.name, doc.email, doc.license_number,
                        doc.department, doc.hospital, doc.specialization, doc.qualifications,
                        doc.experience_years, doc.phone, doc.avatar_url, doc.reason, accessedAt
                    );
                } else {
                    await db.prepare(`
                        UPDATE access_logs
                        SET
                            doctor_id = ?,
                            doctor_name = ?,
                            doctor_email = ?,
                            department = ?,
                            hospital = ?,
                            specialization = ?,
                            qualifications = ?,
                            experience_years = ?,
                            phone = ?,
                            avatar_url = ?,
                            access_reason = ?
                        WHERE id = ?
                    `).run(
                        doctorId, doc.name, doc.email, doc.department, doc.hospital,
                        doc.specialization, doc.qualifications, doc.experience_years,
                        doc.phone, doc.avatar_url, doc.reason, existingLog.id
                    );
                }
            }
        }
        // Ensure medical profile exists for user 1 (Ravi kant) so doctors can lookup his record
        const user1 = await db.prepare('SELECT id, name FROM users WHERE id = 1').get();
        if (user1) {
            const p1 = await db.prepare('SELECT id FROM profiles WHERE user_id = 1').get();
            if (!p1) {
                await db.prepare(`
                    INSERT INTO profiles (
                        user_id, full_name, blood_group, date_of_birth, age, gender,
                        allergies, chronic_conditions, emergency_contact_name, emergency_contact_phone
                    ) VALUES (1, 'Ravi kant', 'O+', '1998-05-14', 28, 'Male', 'Penicillin', 'Mild Asthma', 'Emergency Contact', '+91 98765 43210')
                `).run();
            }
        }

        // Backfill department for legacy doctors if blank
        await db.prepare("UPDATE doctors SET department = specialization WHERE (department = '' OR department IS NULL) AND specialization != ''").run();

        console.log('Seeded 4 fake doctor profiles & access logs for Ravi kant and Ravi Mishra successfully.');
    } catch (err) {
        console.error('Error seeding doctor profiles:', err.message);
    }
}

function generateHealthId() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    let id = 'LL-';

    for (let i = 0; i < 5; i += 1) {
        id += chars.charAt(Math.floor(Math.random() * chars.length));
    }

    return id;
}

function normalizeEmail(email = '') {
    return email.trim().toLowerCase();
}

function sanitizeOptionalText(value, maxLength = 6000) {
    if (typeof value !== 'string') {
        return '';
    }

    return value.trim().slice(0, maxLength);
}

function serializeArray(value) {
    return JSON.stringify(Array.isArray(value) ? value : []);
}

function sanitizeImageDataArray(value, maxItems = 12) {
    if (!Array.isArray(value)) {
        return [];
    }

    return value
        .filter(
            (item) =>
                typeof item === 'string'
                && (item.startsWith('data:image/') || /^https?:\/\//i.test(item))
                && item.length <= 6_000_000
        )
        .slice(0, maxItems);
}

function parseArray(value) {
    if (!value) return [];

    try {
        const parsed = JSON.parse(value);
        return Array.isArray(parsed) ? parsed : [];
    } catch (_error) {
        return [];
    }
}

function parseLinks(value) {
    if (!value) return [];

    return value
        .split('\n')
        .map((item) => item.trim())
        .filter(Boolean);
}

function normalizeDocumentLinks(value) {
    if (typeof value !== 'string') {
        return '';
    }

    return value
        .split('\n')
        .map((item) => item.trim())
        .filter((item) => /^https?:\/\//i.test(item))
        .slice(0, 12)
        .join('\n');
}

function isValidHealthId(healthId = '') {
    return /^LL-[A-Z0-9]{5}$/.test(healthId.trim().toUpperCase());
}

const WELLNESS_FIELD_SPECS = [
    ['height_cm', 'heightCm', 16],
    ['weight_kg', 'weightKg', 16],
    ['city', 'city', 80],
    ['sleep_hours', 'sleepHours', 16],
    ['exercise_days', 'exerciseDays', 16],
    ['hydration_liters', 'hydrationLiters', 16],
    ['diet_quality', 'dietQuality', 40],
    ['smoking_alcohol', 'smokingAlcohol', 80],
    ['stress_level', 'stressLevel', 40],
    ['blood_pressure', 'bloodPressure', 24],
    ['blood_sugar', 'bloodSugar', 24],
    ['resting_heart_rate', 'restingHeartRate', 16],
    ['last_checkup_months', 'lastCheckupMonths', 16]
];

function formatProfile(profile) {
    if (!profile) {
        return null;
    }

    const formatted = {
        ...profile,
        full_name: decryptText(profile.full_name),
        date_of_birth: decryptText(profile.date_of_birth),
        blood_group: decryptText(profile.blood_group),
        allergies: decryptText(profile.allergies),
        chronic_conditions: decryptText(profile.chronic_conditions),
        current_medications: decryptText(profile.current_medications),
        previous_surgeries: decryptText(profile.previous_surgeries),
        previous_prescriptions: decryptText(profile.previous_prescriptions),
        emergency_contact_name: decryptText(profile.emergency_contact_name),
        emergency_contact_phone: decryptText(profile.emergency_contact_phone),
        organ_donor_status: decryptText(profile.organ_donor_status),
        chief_complaint: decryptText(profile.chief_complaint),
        previous_treatments: decryptText(profile.previous_treatments),
        lab_results: decryptText(profile.lab_results),
        kidney_liver_function: decryptText(profile.kidney_liver_function),
        pregnancy_status: decryptText(profile.pregnancy_status),
        family_history: decryptText(profile.family_history),
        substance_use: decryptText(profile.substance_use),
        mental_health_status: decryptText(profile.mental_health_status),
        document_images: parseArray(profile.document_images),
        medication_images: parseArray(profile.medication_images),
        medical_file_links: parseLinks(profile.medical_files)
    };

    for (const [dbCol] of WELLNESS_FIELD_SPECS) {
        formatted[dbCol] = decryptText(profile[dbCol]);
    }

    return formatted;
}

function createToken(payload) {
    return jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });
}

function getTokenFromRequest(req) {
    const authHeader = req.headers.authorization;

    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return null;
    }

    return authHeader.split(' ')[1];
}

function checkPatientAuth(req, res, next) {
    const token = getTokenFromRequest(req);

    if (!token) {
        return res.status(401).send({ message: 'No patient token provided. Please login.' });
    }

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.role !== 'patient') {
            return res.status(403).send({ message: 'Patient account required for this action.' });
        }

        req.userId = decoded.id;
        next();
    } catch (_error) {
        return res.status(401).send({ message: 'Invalid or expired token. Please login again.' });
    }
}

async function checkDoctorAuth(req, res, next) {
    const token = getTokenFromRequest(req);

    if (!token) {
        return res.status(401).send({ message: 'Doctor login is required to access patient profiles.' });
    }

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (decoded.role !== 'doctor') {
            return res.status(403).send({ message: 'Verified doctor account required.' });
        }

        const db = getDb();
        const doctor = await db.prepare(`
            SELECT *
            FROM doctors
            WHERE id = ?
        `).get(decoded.id);

        if (!doctor) {
            return res.status(401).send({ message: 'Doctor account not found. Please login again.' });
        }

        if (doctor.verification_status !== 'verified') {
            return res.status(403).send({
                message: 'Doctor account verification is still pending. Approved and verified doctor access is required.',
                status: doctor.verification_status
            });
        }

        req.doctor = doctor;
        next();
    } catch (_error) {
        return res.status(401).send({ message: 'Invalid or expired doctor token. Please login again.' });
    }
}

function checkAdminReviewKey(req, res, next) {
    if (!ADMIN_REVIEW_KEY) {
        return res.status(503).send({ message: 'Admin review key is not configured on this server.' });
    }

    const providedKey = req.headers['x-admin-key'] || req.body?.adminKey;

    if (!safeSecretEquals(providedKey, ADMIN_REVIEW_KEY)) {
        return res.status(401).send({ message: 'Valid admin review key required.' });
    }

    next();
}

async function fetchEmergencyProfile(healthId, doctor) {
    const db = getDb();
    const normalizedHealthId = healthId.trim().toUpperCase();

    if (!isValidHealthId(normalizedHealthId)) {
        return {
            status: 400,
            body: { message: 'Enter a valid Health ID in the format LL-ABCDE.' }
        };
    }

    const user = await db.prepare(`
        SELECT id, name, health_id
        FROM users
        WHERE health_id = ?
    `).get(normalizedHealthId);

    if (!user) {
        return { status: 404, body: { message: 'Patient not found.' } };
    }

    const rawProfile = await db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(user.id);
    const profile = formatProfile(rawProfile);

    if (!profile) {
        return { status: 404, body: { message: 'Patient has no medical profile set up.' } };
    }

    if (doctor) {
        await db.prepare(`
            INSERT INTO access_logs (
                health_id, doctor_id, doctor_name, doctor_email, doctor_license,
                department, hospital, specialization, qualifications, experience_years,
                phone, avatar_url, access_reason, accessed_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
            normalizedHealthId,
            doctor.id,
            doctor.name,
            doctor.email,
            doctor.license_number,
            doctor.department || doctor.specialization || 'Cardiology',
            doctor.hospital || 'Hospital',
            doctor.specialization || doctor.department || 'Specialist',
            doctor.qualifications || 'MBBS, MD',
            doctor.experience_years || '8 Years',
            doctor.phone || '+91 98000 00000',
            doctor.avatar_url || '/doctors/dr_sarah_johnson.jpg',
            'Emergency Clinical Lookup & Health Record Audit',
            new Date().toISOString()
        );
    }

    let documents = [];
    try {
        const rawDocs = await db.prepare(`
            SELECT id, health_id, file_name, file_size, mime_type, category, uploaded_at
            FROM patient_documents
            WHERE health_id = ?
            ORDER BY id DESC
        `).all(normalizedHealthId);
        documents = rawDocs.map(d => ({
            ...d,
            formatted_size: formatBytes(d.file_size)
        }));
    } catch (_e) {
        documents = [];
    }

    return {
        status: 200,
        body: {
            patientName: user.name,
            healthId: user.health_id,
            user: {
                id: user.id,
                name: user.name,
                healthId: user.health_id
            },
            medicalData: profile,
            profile,
            documents,
            accessedBy: doctor ? {
                name: doctor.name,
                email: doctor.email,
                licenseNumber: doctor.license_number,
                hospital: doctor.hospital,
                specialization: doctor.specialization
            } : null
        }
    };
}

app.get('/', (_req, res) => {
    res.send({
        message: 'Life Link backend is running.',
        version: '2.0.0',
        routes: {
            patients: ['/api/register', '/api/login', '/api/profile', '/api/access-log'],
            doctors: ['/api/doctors/register', '/api/doctors/login', '/api/doctors/me'],
            emergency: ['/api/doctor/patient/:healthId', '/api/emergency/:healthId']
        }
    });
});

app.get('/api/health', (_req, res) => {
    res.status(200).send({
        status: 'ok',
        service: 'life-link-backend'
    });
});

app.get('/api/visitors', async (_req, res) => {
    try {
        const db = getDb();
        const row = await db.prepare('SELECT value FROM site_stats WHERE key = ?').get('total_visitors');
        const count = row ? Number(row.value) : 1428;
        res.send({ count });
    } catch (_err) {
        res.status(500).send({ message: 'Failed to fetch visitor count', count: 1428 });
    }
});

app.post('/api/visitors/increment', async (_req, res) => {
    try {
        const db = getDb();
        await db.prepare('UPDATE site_stats SET value = value + 1 WHERE key = ?').run('total_visitors');
        const row = await db.prepare('SELECT value FROM site_stats WHERE key = ?').get('total_visitors');
        const count = row ? Number(row.value) : 1429;
        res.send({ count });
    } catch (_err) {
        res.status(500).send({ message: 'Failed to increment visitor count' });
    }
});

// ==========================================
// RAG MEDICAL CHATBOT & NEWS ENDPOINTS
// ==========================================

function isExplicitPersonalHealthQuery(query = '') {
    if (!query || typeof query !== 'string') return false;
    const q = ` ${query.toLowerCase().trim()} `;

    const explicitPhrases = [
        'my health', 'my profile', 'my record', 'my records', 'my history', 'my data', 'my datas',
        'my medical', 'my allergy', 'my allergies', 'my medication', 'my medications',
        'my medicine', 'my medicines', 'my drug', 'my drugs', 'my pill', 'my pills',
        'my blood', 'my condition', 'my conditions', 'my surgery', 'my surgeries',
        'my document', 'my documents', 'my report', 'my reports', 'my lab', 'my labs',
        'my scan', 'my scans', 'my file', 'my files', 'my prescription', 'my prescriptions',
        'my dosage', 'my donor', 'my emergency contact', 'my health id',
        'emergency summary', 'first responder', 'about me', 'who am i', 'for me',
        'am i allergic', 'do i have', 'should i take', 'what did my',
        'uploaded document', 'uploaded file', 'uploaded photo', 'uploaded report'
    ];
    if (explicitPhrases.some((phrase) => q.includes(phrase))) {
        return true;
    }

    const hasFirstPerson = /\b(my|mine|i|i'm|i am|am i|do i|have i|should i|me|own)\b/i.test(q);
    const hasRecordTerm = /\b(profile|records?|history|data|datas|allerg(?:y|ies|ic)|medications?|medicines?|pills?|drugs?|prescriptions?|blood|conditions?|surger(?:y|ies)|documents?|reports?|labs?|scans?|files?|chart|card|qr|donor|vitals?)\b/i.test(q);
    return hasFirstPerson && hasRecordTerm;
}

function generateMedicalRagResponse(query, user, profile, referenced, patientDocs = []) {
    const q = query.toLowerCase();
    const name = user?.name || 'Patient';
    const personalQuery = isExplicitPersonalHealthQuery(query);
    const blood = profile?.blood_group || 'Not recorded';
    const allergies = profile?.allergies || 'None recorded';
    const meds = profile?.current_medications || 'None recorded';
    const conditions = profile?.chronic_conditions || 'None recorded';
    const surgeries = profile?.previous_surgeries || 'None recorded';
    const docImagesCount = profile?.document_images?.length || 0;
    const medImagesCount = profile?.medication_images?.length || 0;
    const cloudDocsCount = Array.isArray(patientDocs) ? patientDocs.length : 0;
    const totalDocsCount = cloudDocsCount + docImagesCount + (profile?.medical_file_links?.length || 0);

    if (personalQuery && (q.includes('allergy') || q.includes('allergies') || q.includes('allergic'))) {
        return `Based on your encrypted health records, your documented allergies are: ${allergies}.\n\n` +
            `• Clinical Notice: If you are being prescribed new antibiotics, analgesics, or undergoing an emergency procedure, inform the attending team immediately.\n` +
            `• Emergency Readiness: Your verified Health ID (${user?.health_id}) provides approved doctors with instant access to these allergy alerts even if you are unconscious.`;
    }

    if (personalQuery && (q.includes('medication') || q.includes('medicine') || q.includes('drug') || q.includes('prescription') || q.includes('pill'))) {
        return `Cross-referencing your medical vector profile:\n\n` +
            `• Current Medications on File: ${meds}\n` +
            `• Documented Prescriptions/Photos: ${medImagesCount} medication photo(s) attached.\n\n` +
            `Clinical Guidance: Always adhere strictly to prescribed dosages. Never stop or combine medications without consulting your primary doctor. In an emergency, first responders can view your uploaded medication packaging to verify active dosages.`;
    }

    if (personalQuery && (q.includes('blood') || q.includes('transfusion') || q.includes('type') || q.includes('group'))) {
        return `According to your LifeLink emergency profile:\n\n` +
            `• Recorded Blood Group: ${blood}\n` +
            `• Organ Donor Status: ${profile?.organ_donor_status || 'Not specified'}\n\n` +
            `In critical trauma situations, verified emergency doctors crossmatch your ${blood} blood type against hospital blood bank inventory to initiate rapid transfusion protocols.`;
    }

    if (personalQuery && /(document|scan|pdf|upload|file)/i.test(q)) {
        if (cloudDocsCount > 0 || docImagesCount > 0 || medImagesCount > 0) {
            const docList = cloudDocsCount > 0
                ? patientDocs.map((d, i) => `${i + 1}. ${d.file_name} (${d.category || 'Document'})`).join('\n')
                : 'No PDF documents uploaded yet.';
            return `Here are the medical documents currently stored on your Life-Link account (${user?.health_id}):\n\n` +
                `Uploaded PDF/Clinical Documents (${cloudDocsCount}):\n${docList}\n\n` +
                `• Attached Document Images: ${docImagesCount}\n` +
                `• Attached Medication Photos: ${medImagesCount}`;
        }
        return `You currently do not have any uploaded medical documents, PDFs, or report scans stored on your Life-Link account (${user?.health_id}).\n\n` +
            `You can upload your lab reports, prescriptions, or discharge summaries via the attachment icon or Health Data modal at any time.`;
    }

    if (personalQuery && /(summar|overview|record|report|history|medical data|health data|profile)/i.test(q)) {
        return `Here is your personal emergency medical profile summary for ${name} (${user?.health_id}):\n\n` +
            `1. Blood Group: ${blood}\n` +
            `2. Critical Allergies: ${allergies}\n` +
            `3. Active Medications: ${meds}\n` +
            `4. Chronic Conditions: ${conditions}\n` +
            `5. Previous Surgeries: ${surgeries}\n` +
            `6. Stored Medical Files/Scans: ${totalDocsCount} document(s) & photos securely stored.\n` +
            `7. Emergency Contact: ${profile?.emergency_contact_name ? `${profile.emergency_contact_name} (${profile.emergency_contact_phone || 'No phone'})` : 'Not configured'}\n\n` +
            `Verified emergency doctors can access this exact profile via your emergency QR code or Health ID.`;
    }

    if (personalQuery && (q.includes('emergency') || q.includes('first responder') || q.includes('accident') || q.includes('qr'))) {
        return `In an emergency event:\n\n` +
            `1. First responders or hospital triage scan your LifeLink QR Code or enter Health ID ${user?.health_id}.\n` +
            `2. Only credential-verified doctors can unlock your sensitive records.\n` +
            `3. They immediately see your Blood Group (${blood}), Allergies (${allergies}), and emergency contacts.\n` +
            `4. Every access is timestamped and logged directly in your Access Log for complete auditability.`;
    }

    // Default intelligent clinical assistant response
    if (referenced && referenced.length > 0) {
        return `Hello ${name}, I have reviewed your encrypted health records regarding "${query}".\n\n` +
            `• Referenced Profile Data: ${referenced.join(', ')}.\n` +
            `• Clinical Guidance: Please ensure any new symptoms or medication adjustments are evaluated by a licensed healthcare provider.\n\n` +
            `Disclaimer: Life-Link is an intelligent medical assistant and not a replacement for emergency diagnostic evaluation.`;
    }

    return `Hello ${name}. I am Life-Link AI, your personal clinical companion.\n\n` +
        `I can answer questions, review your health records and medications, look up current weather and time, and analyze your uploaded medical documents.\n\n` +
        `How can I assist you today?`;
}

app.get('/api/news', async (req, res) => {
    try {
        const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
        const newsPayload = await getMedicalNews({ forceRefresh });
        res.send(newsPayload);
    } catch (error) {
        console.error('[GET /api/news] Unexpected error:', error);
        res.status(500).send({ error: 'Unable to load medical news right now.' });
    }
});

function getRelevantReferencedRecords(query = '', profile = {}, patientDocs = []) {
    if (!profile || !isExplicitPersonalHealthQuery(query)) return [];
    const q = query.toLowerCase();
    const relevant = [];

    // General queries asking to review, inspect, or summarize the user's records/data/documents
    const isProfileQuery = /\b(my|own|check|review|summarize|show|list|have)\b.*\b(profile|record|records|history|health|data|datas|detail|details|card|info|chart|file|files|document|documents)\b/i.test(q)
        || /(emergency summary|first responder|about me|who am i)/i.test(q);

    // Blood group
    if (profile.blood_group && (isProfileQuery || /(blood|transfus|donor|plasma|rh|rhesus|type a|type b|type o|type ab|o\+|o-|a\+|a-|b\+|b-|ab\+|ab-)/i.test(q))) {
        relevant.push(`Blood Group (${profile.blood_group})`);
    }

    // Allergies
    if (profile.allergies && (isProfileQuery || /(allerg|penicillin|reaction|anaphyla|histamine|contraindicat|allergen)/i.test(q))) {
        relevant.push(`Allergies: ${profile.allergies}`);
    }

    // Chronic conditions
    if (profile.chronic_conditions && (isProfileQuery || /(chronic|condition|asthma|diabet|hypertens|illness|disease|epilep)/i.test(q))) {
        relevant.push(`Conditions: ${profile.chronic_conditions}`);
    }

    // Current medications
    if (profile.current_medications && (isProfileQuery || /(medic|drug|prescript|dose|dosage|inhaler|pill|tablet|salbutamol|metformin)/i.test(q))) {
        relevant.push(`Medications: ${profile.current_medications}`);
    }

    // Previous surgeries
    if (profile.previous_surgeries && (isProfileQuery || /(surger|operat|procedure|cesarean|appendix|surgical)/i.test(q))) {
        relevant.push(`Surgeries: ${profile.previous_surgeries}`);
    }

    // Document & medication images/files
    if (Array.isArray(patientDocs) && patientDocs.length > 0 && (isProfileQuery || /(scan|document|pdf|lab result|report|file)/i.test(q))) {
        relevant.push(`${patientDocs.length} Uploaded Cloud Document(s)`);
    }
    if (profile.document_images?.length && (isProfileQuery || /(scan|document|pdf|lab result|report image|x-ray|mri)/i.test(q))) {
        relevant.push(`${profile.document_images.length} Document Image(s)`);
    }
    if (profile.medication_images?.length && (isProfileQuery || /(medication photo|prescription photo|pill photo)/i.test(q))) {
        relevant.push(`${profile.medication_images.length} Medication Photo(s)`);
    }

    return relevant;
}

const DIRECT_GEMINI_MODELS = ['gemini-flash-lite-latest', 'gemini-flash-latest'];

/**
 * Shared prompt & history builder for direct Node LLM fallbacks (Gemini and Groq).
 */
function buildDirectChatContext(message, messages, user, profile, patientDocs = []) {
    const personalQuery = isExplicitPersonalHealthQuery(message);
    const docsSummary = Array.isArray(patientDocs) && patientDocs.length > 0
        ? patientDocs.map((d) => `${d.file_name} (${d.category || 'Document'}, ${d.page_count || 1} page(s))`).join('; ')
        : 'None uploaded';

    const profileBlock = personalQuery
        ? `Speaking with ${user?.name || 'Patient'} (Health ID: ${user?.health_id || 'Unknown'}).\n` +
          `Live Patient Profile:\n` +
          `- Blood Group: ${profile?.blood_group || 'Not recorded'}\n` +
          `- Allergies: ${profile?.allergies || 'None documented'}\n` +
          `- Chronic Conditions: ${profile?.chronic_conditions || 'None documented'}\n` +
          `- Current Medications: ${profile?.current_medications || 'None recorded'}\n` +
          `- Previous Surgeries: ${profile?.previous_surgeries || 'None recorded'}\n` +
          `- Uploaded PDF/Cloud Documents: ${docsSummary}\n` +
          `- Document Images Attached: ${profile?.document_images?.length || 0}, Medication Photos Attached: ${profile?.medication_images?.length || 0}\n\n`
        : `Speaking with ${user?.name || 'Patient'} on a general health, educational, or news topic.\n` +
          `The user has NOT asked about their personal medical data; do NOT bring up, assume, or reference their private medical records.\n\n`;

    const systemPrompt =
        `You are Life Link AI, an empathetic, intelligent clinical records assistant.\n` +
        profileBlock +
        `Guidelines:\n` +
        `1. Answer the user's question directly and helpfully.\n` +
        `2. ONLY reference the patient's personal health profile, allergies, blood group, medications, or uploaded documents when the user explicitly asks about their own health info or records. Never volunteer personal medical data when explaining news articles or answering general medical questions.\n` +
        `3. Medical Disclaimer: Only include a brief medical disclaimer if discussing clinical symptoms, medical advice, or treatments. Never include a medical disclaimer for technical, greeting, or non-medical questions. Do not use emojis.\n` +
        `4. STRICT FORMATTING: NEVER use double asterisks (**) or single asterisks (*) anywhere. Write all text, headings, and disclaimers in clean plain text only.\n` +
        `5. LIVE PROFILE AS SOURCE OF TRUTH: If personal records are included above, they represent the live up-to-date state and override earlier statements in conversation history.`;

    const contents = [];
    if (Array.isArray(messages)) {
        const recent = messages.slice(-6);
        for (const m of recent) {
            const role = m.role === 'user' || m.role === 'patient' ? 'user' : 'model';
            const text = (m.text || m.content || m.message || '').trim();
            if (text) {
                if (contents.length && contents[contents.length - 1].role === role) {
                    contents[contents.length - 1].parts[0].text += `\n${text}`;
                } else {
                    contents.push({ role, parts: [{ text }] });
                }
            }
        }
    }

    // Gemini multiturn requires starting with a user turn
    while (contents.length && contents[0].role === 'model') {
        contents.shift();
    }

    if (contents.length && contents[contents.length - 1].role === 'user') {
        contents[contents.length - 1].parts[0].text += `\n${message.trim()}`;
    } else {
        contents.push({ role: 'user', parts: [{ text: message.trim() }] });
    }

    const openAiMessages = [
        { role: 'system', content: systemPrompt },
        ...contents.map((c) => ({
            role: c.role === 'user' ? 'user' : 'assistant',
            content: c.parts[0].text
        }))
    ];

    return { systemPrompt, contents, openAiMessages };
}

/**
 * Optional Groq OpenAI-compatible fallback when GROQ_API_KEY is configured.
 */
async function callGroqChat(openAiMessages, streamMode = false) {
    const groqKey = process.env.GROQ_API_KEY;
    if (!groqKey) return null;

    const model = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
    return fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${groqKey}`
        },
        body: JSON.stringify({
            model,
            messages: openAiMessages,
            temperature: 0.3,
            max_tokens: 800,
            stream: streamMode
        }),
        signal: AbortSignal.timeout(20000)
    });
}

app.post('/api/chat', checkPatientAuth, async (req, res) => {
    const { message, messages, stream } = req.body;
    if (!message || typeof message !== 'string') {
        return res.status(400).send({ message: 'A prompt message is required.' });
    }

    try {
        const db = getDb();
        const user = await db.prepare('SELECT id, name, health_id FROM users WHERE id = ?').get(req.userId);
        const rawProfile = await db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(req.userId);
        const profile = formatProfile(rawProfile);
        let patientDocs = [];
        try {
            patientDocs = await db.prepare(
                'SELECT file_name, category, page_count, uploaded_at FROM patient_documents WHERE user_id = ? ORDER BY id DESC'
            ).all(req.userId);
        } catch (_docErr) {
            patientDocs = [];
        }

        // Only reference personal health records when query is relevant to medical history/profile
        const referencedRecords = getRelevantReferencedRecords(message, profile, patientDocs);
        const { systemPrompt, contents, openAiMessages } = buildDirectChatContext(message, messages, user, profile, patientDocs);

        // ==========================================
        // 1. STREAMING MODE (Server-Sent Events)
        // ==========================================
        if (stream === true) {
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            if (res.flushHeaders) res.flushHeaders();

            // Send initial referenced records event
            res.write(`data: ${JSON.stringify({ type: 'referencedRecords', referencedRecords })}\n\n`);

            // 1.A Try Python RAG microservice streaming endpoint (local / sidecar)
            try {
                const pythonStreamRes = await fetch('http://127.0.0.1:8000/chat/stream', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        query: message,
                        health_id: user?.health_id,
                        patient_name: user?.name || 'Patient',
                        patient_profile: isExplicitPersonalHealthQuery(message) ? profile : null,
                        top_k: 4,
                        history: Array.isArray(messages) ? messages : []
                    }),
                    signal: AbortSignal.timeout(30000)
                });

                if (pythonStreamRes.ok && pythonStreamRes.body) {
                    const reader = pythonStreamRes.body.getReader();
                    const decoder = new TextDecoder();
                    while (true) {
                        const { done, value } = await reader.read();
                        if (done) break;
                        const chunk = decoder.decode(value, { stream: true });
                        res.write(chunk);
                    }
                    return res.end();
                } else {
                    console.warn(`[Chat 1.A] Python RAG stream returned HTTP ${pythonStreamRes.status}`);
                }
            } catch (pyStreamErr) {
                console.warn('[Chat 1.A] Python RAG service unavailable:', pyStreamErr.message);
            }

            // 1.B Direct Gemini Flash Lite Streaming Fallback
            if (process.env.GEMINI_API_KEY) {
                for (const model of DIRECT_GEMINI_MODELS) {
                    try {
                        const geminiStreamRes = await fetch(
                            `https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse&key=${process.env.GEMINI_API_KEY}`,
                            {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify({
                                    systemInstruction: { parts: [{ text: systemPrompt }] },
                                    contents,
                                    generationConfig: { temperature: 0.3, maxOutputTokens: 800 }
                                }),
                                signal: AbortSignal.timeout(30000)
                            }
                        );

                        if (geminiStreamRes.ok && geminiStreamRes.body) {
                            res.write(`data: ${JSON.stringify({ type: 'metadata', sources: [], engine: `google-${model}-direct`, grounded: false })}\n\n`);
                            const reader = geminiStreamRes.body.getReader();
                            const decoder = new TextDecoder();
                            let buffer = '';
                            while (true) {
                                const { done, value } = await reader.read();
                                if (done) break;
                                buffer += decoder.decode(value, { stream: true });
                                const lines = buffer.split('\n');
                                buffer = lines.pop() || '';
                                for (const line of lines) {
                                    if (line.startsWith('data: ')) {
                                        const raw = line.slice(6).trim();
                                        if (raw) {
                                            try {
                                                const parsed = JSON.parse(raw);
                                                const txt = parsed?.candidates?.[0]?.content?.parts?.[0]?.text;
                                                if (txt) {
                                                    res.write(`data: ${JSON.stringify({ type: 'token', text: txt })}\n\n`);
                                                }
                                            } catch (_) {}
                                        }
                                    }
                                }
                            }
                            res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
                            return res.end();
                        } else {
                            const errTxt = await geminiStreamRes.text().catch(() => '');
                            console.warn(`[Chat 1.B] Gemini model ${model} returned HTTP ${geminiStreamRes.status}: ${errTxt.slice(0, 200)}`);
                        }
                    } catch (gStreamErr) {
                        console.warn(`[Chat 1.B] Gemini model ${model} stream error:`, gStreamErr.message);
                    }
                }
            } else {
                console.warn('[Chat 1.B] GEMINI_API_KEY is not configured in environment.');
            }

            // 1.B2 Optional Groq Streaming Fallback (when GROQ_API_KEY is configured)
            if (process.env.GROQ_API_KEY) {
                try {
                    const groqRes = await callGroqChat(openAiMessages, true);
                    if (groqRes && groqRes.ok && groqRes.body) {
                        const modelName = process.env.GROQ_MODEL || 'llama-3.3-70b-versatile';
                        res.write(`data: ${JSON.stringify({ type: 'metadata', sources: [], engine: `groq-${modelName}`, grounded: false })}\n\n`);
                        const reader = groqRes.body.getReader();
                        const decoder = new TextDecoder();
                        let buffer = '';
                        while (true) {
                            const { done, value } = await reader.read();
                            if (done) break;
                            buffer += decoder.decode(value, { stream: true });
                            const lines = buffer.split('\n');
                            buffer = lines.pop() || '';
                            for (const line of lines) {
                                if (line.startsWith('data: ')) {
                                    const raw = line.slice(6).trim();
                                    if (!raw || raw === '[DONE]') continue;
                                    try {
                                        const parsed = JSON.parse(raw);
                                        const txt = parsed?.choices?.[0]?.delta?.content;
                                        if (txt) {
                                            res.write(`data: ${JSON.stringify({ type: 'token', text: txt })}\n\n`);
                                        }
                                    } catch (_) {}
                                }
                            }
                        }
                        res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
                        return res.end();
                    } else if (groqRes) {
                        const errTxt = await groqRes.text().catch(() => '');
                        console.warn(`[Chat 1.B2] Groq returned HTTP ${groqRes.status}: ${errTxt.slice(0, 200)}`);
                    }
                } catch (groqErr) {
                    console.warn('[Chat 1.B2] Groq stream error:', groqErr.message);
                }
            }

            // 1.C Local Streaming Fallback
            console.warn('[Chat 1.C] All LLM providers unavailable; returning fallback-local response');
            const localFallback = generateMedicalRagResponse(message, user, profile, referencedRecords, patientDocs);
            res.write(`data: ${JSON.stringify({ type: 'metadata', sources: [], engine: 'fallback-local', grounded: false })}\n\n`);
            const words = localFallback.split(' ');
            for (let i = 0; i < words.length; i++) {
                const word = words[i] + (i < words.length - 1 ? ' ' : '');
                res.write(`data: ${JSON.stringify({ type: 'token', text: word })}\n\n`);
                await new Promise((resolve) => setTimeout(resolve, 15));
            }
            res.write(`data: ${JSON.stringify({ type: 'done' })}\n\n`);
            return res.end();
        }

        // ==========================================
        // 2. STANDARD NON-STREAMING JSON MODE
        // ==========================================
        let reply = '';
        let sources = [];
        let engine = 'fallback-local';

        // Connect to LifeLink Python RAG microservice (FastAPI + ChromaDB)
        try {
            const pythonRes = await fetch('http://127.0.0.1:8000/chat', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    query: message,
                    health_id: user?.health_id,
                    patient_name: user?.name || 'Patient',
                    patient_profile: isExplicitPersonalHealthQuery(message) ? profile : null,
                    top_k: 4,
                    history: Array.isArray(messages) ? messages : []
                }),
                signal: AbortSignal.timeout(15000)
            });

            if (pythonRes.ok) {
                const pyData = await pythonRes.json();
                reply = pyData.answer || '';
                sources = pyData.sources || [];
                engine = pyData.engine || 'python-chroma-rag';
            }
        } catch (_pyErr) {
            // Python service offline or timeout; gracefully fall back
        }

        // Direct Google Gemini Fallback if Python microservice is offline
        if (!reply && process.env.GEMINI_API_KEY) {
            for (const model of DIRECT_GEMINI_MODELS) {
                try {
                    const geminiRes = await fetch(
                        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`,
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                systemInstruction: { parts: [{ text: systemPrompt }] },
                                contents,
                                generationConfig: { temperature: 0.3, maxOutputTokens: 800 }
                            }),
                            signal: AbortSignal.timeout(15000)
                        }
                    );

                    if (geminiRes.ok) {
                        const gData = await geminiRes.json();
                        reply = gData?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
                        if (reply) {
                            engine = `google-${model}-direct`;
                            break;
                        }
                    } else {
                        const errTxt = await geminiRes.text().catch(() => '');
                        console.warn(`[Chat 2.B] Gemini model ${model} returned HTTP ${geminiRes.status}: ${errTxt.slice(0, 200)}`);
                    }
                } catch (gErr) {
                    console.warn(`[Chat 2.B] Gemini model ${model} error:`, gErr.message);
                }
            }
        }

        // Groq non-streaming fallback if configured
        if (!reply && process.env.GROQ_API_KEY) {
            try {
                const groqRes = await callGroqChat(openAiMessages, false);
                if (groqRes && groqRes.ok) {
                    const gData = await groqRes.json();
                    reply = gData?.choices?.[0]?.message?.content?.trim() || '';
                    if (reply) {
                        engine = `groq-${process.env.GROQ_MODEL || 'llama-3.3-70b-versatile'}`;
                    }
                }
            } catch (groqErr) {
                console.warn('[Chat 2.B2] Groq error:', groqErr.message);
            }
        }

        if (!reply) {
            reply = generateMedicalRagResponse(message, user, profile, referencedRecords, patientDocs);
        }

        res.send({
            reply,
            sources,
            engine,
            referencedRecords,
            healthId: user?.health_id,
            timestamp: new Date().toISOString()
        });
    } catch (err) {
        console.error('Chat error:', err);
        res.status(500).send({ message: 'Failed to process chat query' });
    }
});

// Speech-to-text transcription fallback for browsers without native Web Speech API (e.g. Firefox)
app.post('/api/chat/transcribe', checkPatientAuth, (req, res) => {
    audioUpload.single('audio')(req, res, async (uploadErr) => {
        if (uploadErr) {
            const statusCode = uploadErr.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
            return res.status(statusCode).send({ message: uploadErr.message || 'Invalid audio upload.' });
        }

        if (!req.file?.buffer?.length) {
            return res.status(400).send({ message: 'Recorded audio is empty. Please speak and try again.' });
        }

        const mimeType = (req.file.mimetype && req.file.mimetype !== 'application/octet-stream')
            ? req.file.mimetype.split(';')[0].trim()
            : 'audio/webm';
        const fileName = req.file.originalname || 'voice-note.webm';

        // 1. Primary cloud speech-to-text: Groq Whisper (if configured)
        if (process.env.GROQ_API_KEY) {
            try {
                const form = new FormData();
                form.append('file', new Blob([req.file.buffer], { type: mimeType }), fileName);
                form.append('model', process.env.GROQ_WHISPER_MODEL || 'whisper-large-v3-turbo');
                form.append('response_format', 'json');
                form.append('prompt', 'Patient asking a medical, allergy, medication, or clinical records question.');

                const groqRes = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
                    method: 'POST',
                    headers: {
                        Authorization: `Bearer ${process.env.GROQ_API_KEY}`
                    },
                    body: form,
                    signal: AbortSignal.timeout(25000)
                });

                if (groqRes.ok) {
                    const data = await groqRes.json();
                    const transcript = (data?.text || '').trim();
                    return res.send({ transcript, provider: 'groq-whisper' });
                }
                const errTxt = await groqRes.text().catch(() => '');
                console.warn(`[Transcribe] Groq Whisper HTTP ${groqRes.status}: ${errTxt.slice(0, 200)}`);
            } catch (groqErr) {
                console.warn('[Transcribe] Groq Whisper error:', groqErr.message);
            }
        }

        // 2. Fallback: Gemini multimodal audio transcription (if configured)
        if (process.env.GEMINI_API_KEY) {
            const base64Audio = req.file.buffer.toString('base64');
            for (const model of DIRECT_GEMINI_MODELS) {
                try {
                    const geminiRes = await fetch(
                        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${process.env.GEMINI_API_KEY}`,
                        {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({
                                contents: [
                                    {
                                        role: 'user',
                                        parts: [
                                            {
                                                text: 'Transcribe the spoken audio accurately into clean plain English text with punctuation. Output ONLY the transcribed words. If silent or unintelligible, return an empty string.'
                                            },
                                            {
                                                inlineData: {
                                                    mimeType,
                                                    data: base64Audio
                                                }
                                            }
                                        ]
                                    }
                                ],
                                generationConfig: {
                                    temperature: 0.1,
                                    maxOutputTokens: 300
                                }
                            }),
                            signal: AbortSignal.timeout(25000)
                        }
                    );

                    if (geminiRes.ok) {
                        const gData = await geminiRes.json();
                        const transcript = (gData?.candidates?.[0]?.content?.parts?.[0]?.text || '').trim();
                        return res.send({ transcript, provider: `gemini-${model}` });
                    }
                    const errTxt = await geminiRes.text().catch(() => '');
                    console.warn(`[Transcribe] Gemini ${model} HTTP ${geminiRes.status}: ${errTxt.slice(0, 200)}`);
                } catch (gErr) {
                    console.warn(`[Transcribe] Gemini ${model} error:`, gErr.message);
                }
            }
        }

        return res.status(503).send({
            message: 'Voice transcription fallback is unavailable right now. Please try Chrome/Safari/Edge or type your question.'
        });
    });
});

// ==============================================================================
// CLOUD CHAT HISTORY & THREADS ROUTES (PostgreSQL / Neon Cloud)
// ==============================================================================

// 1. Get all chat threads and their messages for authenticated patient
app.get('/api/chats', checkPatientAuth, async (req, res) => {
    try {
        const db = getDb();
        const threads = await db.prepare(`
            SELECT id, title, is_archived, created_at, updated_at
            FROM chat_threads
            WHERE user_id = ?
            ORDER BY updated_at DESC
        `).all(req.userId);

        const chats = [];
        for (const t of threads) {
            const msgs = await db.prepare(`
                SELECT id, chat_id, role, content, referenced_records, sources, engine, created_at
                FROM chat_messages
                WHERE chat_id = ?
                ORDER BY id ASC
            `).all(t.id);

            chats.push({
                id: t.id,
                title: t.title,
                isArchived: Boolean(Number(t.is_archived)),
                createdAt: t.created_at,
                messages: msgs.map((m) => {
                    let referencedRecords = [];
                    let sources = [];
                    try { referencedRecords = JSON.parse(m.referenced_records || '[]'); } catch (_) {}
                    try { sources = JSON.parse(m.sources || '[]'); } catch (_) {}
                    return {
                        id: m.id,
                        role: m.role,
                        content: m.content,
                        referencedRecords,
                        sources,
                        engine: m.engine,
                        timestamp: m.created_at
                    };
                })
            });
        }

        res.send({ chats });
    } catch (err) {
        console.error('Error fetching chat threads:', err);
        res.status(500).send({ message: 'Failed to fetch chat history' });
    }
});

// 2. Create or sync a chat thread
app.post('/api/chats', checkPatientAuth, async (req, res) => {
    try {
        const { id, title } = req.body;
        const chatId = id || `chat-${Date.now()}`;
        const chatTitle = (title || 'New Health Inquiry').slice(0, 80);

        const db = getDb();
        await db.prepare(`
            INSERT INTO chat_threads (id, user_id, title)
            VALUES (?, ?, ?)
            ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, updated_at = CURRENT_TIMESTAMP
        `).run(chatId, req.userId, chatTitle);

        res.send({
            success: true,
            chat: {
                id: chatId,
                title: chatTitle,
                createdAt: new Date().toISOString(),
                messages: []
            }
        });
    } catch (err) {
        console.error('Error creating chat thread:', err);
        res.status(500).send({ message: 'Failed to create chat thread' });
    }
});

// 3. Update chat thread title
app.put('/api/chats/:id/title', checkPatientAuth, async (req, res) => {
    try {
        const { title } = req.body;
        if (!title) return res.status(400).send({ message: 'Title is required' });

        const db = getDb();
        await db.prepare(`
            UPDATE chat_threads
            SET title = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND user_id = ?
        `).run(title.slice(0, 80), req.params.id, req.userId);

        res.send({ success: true });
    } catch (err) {
        console.error('Error updating chat title:', err);
        res.status(500).send({ message: 'Failed to update chat title' });
    }
});

// 4. Archive or unarchive a chat thread
app.patch('/api/chats/:id/archive', checkPatientAuth, async (req, res) => {
    try {
        const archived = Boolean(req.body?.archived);
        const db = getDb();
        await db.prepare(`
            UPDATE chat_threads
            SET is_archived = ?, updated_at = CURRENT_TIMESTAMP
            WHERE id = ? AND user_id = ?
        `).run(archived ? 1 : 0, req.params.id, req.userId);

        res.send({ success: true, isArchived: archived });
    } catch (err) {
        console.error('Error archiving chat thread:', err);
        res.status(500).send({ message: 'Failed to update archive status' });
    }
});

// 5. Delete a chat thread permanently from cloud database
app.delete('/api/chats/:id', checkPatientAuth, async (req, res) => {
    try {
        const db = getDb();
        await db.prepare(`
            DELETE FROM chat_threads
            WHERE id = ? AND user_id = ?
        `).run(req.params.id, req.userId);

        res.send({ success: true, message: 'Chat thread permanently removed from cloud database.' });
    } catch (err) {
        console.error('Error deleting chat thread:', err);
        res.status(500).send({ message: 'Failed to delete chat thread' });
    }
});

// 5. Append message to a chat thread
app.post('/api/chats/:id/messages', checkPatientAuth, async (req, res) => {
    try {
        const chatId = req.params.id;
        const { role, content, referencedRecords, sources, engine, title } = req.body;
        if (!content || !role) {
            return res.status(400).send({ message: 'Role and content are required' });
        }

        const db = getDb();
        const existing = await db.prepare('SELECT id FROM chat_threads WHERE id = ? AND user_id = ?').get(chatId, req.userId);
        if (!existing) {
            const threadTitle = (title || 'New Health Inquiry').slice(0, 80);
            await db.prepare(`
                INSERT INTO chat_threads (id, user_id, title)
                VALUES (?, ?, ?)
                ON CONFLICT (id) DO NOTHING
            `).run(chatId, req.userId, threadTitle);
        } else if (title) {
            await db.prepare(`
                UPDATE chat_threads
                SET title = ?, updated_at = CURRENT_TIMESTAMP
                WHERE id = ? AND user_id = ?
            `).run(title.slice(0, 80), chatId, req.userId);
        }

        const refJson = JSON.stringify(Array.isArray(referencedRecords) ? referencedRecords : []);
        const srcJson = JSON.stringify(Array.isArray(sources) ? sources : []);
        const engineStr = engine || '';

        const insertRes = await db.prepare(`
            INSERT INTO chat_messages (chat_id, role, content, referenced_records, sources, engine)
            VALUES (?, ?, ?, ?, ?, ?)
        `).run(chatId, role, content, refJson, srcJson, engineStr);

        await db.prepare('UPDATE chat_threads SET updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(chatId);

        res.send({
            success: true,
            id: insertRes.lastInsertRowid
        });
    } catch (err) {
        console.error('Error saving chat message:', err);
        res.status(500).send({ message: 'Failed to save chat message' });
    }
});

// ==============================================================================
// HEALTH ROOMS (MULTIPLAYER WELLNESS LOBBY & LEADERBOARD)
// ==============================================================================

const ROOM_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateHealthRoomCode() {
    const bytes = crypto.randomBytes(6);
    let suffix = '';
    for (let i = 0; i < 6; i++) {
        suffix += ROOM_CODE_ALPHABET[bytes[i] % ROOM_CODE_ALPHABET.length];
    }
    return `HLTH-${suffix}`;
}

function normalizeRoomCode(rawCode = '') {
    return String(rawCode).trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
}

async function buildHealthRoomPayload(db, room, currentUserId) {
    const rows = await db.prepare(`
        SELECT
            m.user_id,
            u.name,
            m.total_score,
            m.rank,
            m.private_breakdown_json,
            m.aqi_snapshot,
            m.joined_at
        FROM health_room_members m
        INNER JOIN users u ON u.id = m.user_id
        WHERE m.room_id = ?
        ORDER BY CASE WHEN m.rank IS NULL THEN 1 ELSE 0 END, m.rank ASC, m.id ASC
    `).all(room.id);

    const selfRow = rows.find((r) => Number(r.user_id) === Number(currentUserId));
    const isMember = Boolean(selfRow);
    const isHost = Number(room.creator_user_id) === Number(currentUserId);
    const memberCount = rows.length;
    const isFull = memberCount >= Number(room.max_members);

    let myPrivateBreakdown = null;
    if (selfRow?.private_breakdown_json && selfRow.private_breakdown_json !== '{}') {
        try {
            myPrivateBreakdown = JSON.parse(selfRow.private_breakdown_json);
        } catch (_e) {
            myPrivateBreakdown = null;
        }
    }

    // Strict privacy: only Name, Rank, and Total Score are visible to other members
    const publicMembers = isMember
        ? rows.map((r) => ({
            userId: Number(r.user_id),
            name: r.name,
            isHost: Number(r.user_id) === Number(room.creator_user_id),
            isSelf: Number(r.user_id) === Number(currentUserId),
            rank: r.rank !== null && r.rank !== undefined ? Number(r.rank) : null,
            totalScore: r.total_score !== null && r.total_score !== undefined ? Number(r.total_score) : null,
            joinedAt: r.joined_at
        }))
        : [];

    return {
        id: Number(room.id),
        roomCode: room.room_code,
        title: room.title,
        status: room.status,
        maxMembers: Number(room.max_members),
        memberCount,
        isHost,
        isMember,
        isFull,
        canJoin: !isMember && room.status === 'waiting' && !isFull,
        canStart: isHost && room.status === 'waiting' && memberCount >= 1,
        invitePath: `/health-room/${room.room_code}`,
        createdAt: room.created_at,
        completedAt: room.completed_at || null,
        members: publicMembers,
        myPrivateBreakdown,
        myAqiSnapshot: selfRow?.aqi_snapshot || ''
    };
}

// 1. Create a new Health Room (creator automatically joins as Member #1)
app.post('/api/health-rooms', checkPatientAuth, async (req, res) => {
    try {
        const parsedMax = parseInt(req.body?.maxMembers, 10);
        const maxMembers = Number.isFinite(parsedMax) ? Math.min(10, Math.max(1, parsedMax)) : 4;
        const rawTitle = sanitizeOptionalText(req.body?.title, 60);
        const title = rawTitle || 'Health Challenge Room';

        const db = getDb();
        let roomCode = generateHealthRoomCode();
        while (await db.prepare('SELECT id FROM health_rooms WHERE room_code = ?').get(roomCode)) {
            roomCode = generateHealthRoomCode();
        }

        const insertRoom = await db.prepare(`
            INSERT INTO health_rooms (room_code, title, creator_user_id, max_members, status)
            VALUES (?, ?, ?, ?, 'waiting')
        `).run(roomCode, title, req.userId, maxMembers);

        const roomId = insertRoom.lastInsertRowid;

        await db.prepare(`
            INSERT INTO health_room_members (room_id, user_id)
            VALUES (?, ?)
        `).run(roomId, req.userId);

        const createdRoom = await db.prepare('SELECT * FROM health_rooms WHERE id = ?').get(roomId);
        const room = await buildHealthRoomPayload(db, createdRoom, req.userId);

        res.status(201).send({
            success: true,
            roomCode,
            invitePath: `/health-room/${roomCode}`,
            room
        });
    } catch (error) {
        console.error('[Health Room Create Error]:', error);
        res.status(500).send({ message: 'Failed to create Health Room.' });
    }
});

// 2. List user's active and past Health Rooms
app.get('/api/health-rooms', checkPatientAuth, async (req, res) => {
    try {
        const db = getDb();
        const rooms = await db.prepare(`
            SELECT
                r.id,
                r.room_code,
                r.title,
                r.creator_user_id,
                r.max_members,
                r.status,
                r.created_at,
                r.completed_at,
                self.rank AS my_rank,
                self.total_score AS my_score
            FROM health_rooms r
            INNER JOIN health_room_members self
                ON self.room_id = r.id AND self.user_id = ?
            ORDER BY r.id DESC
            LIMIT 30
        `).all(req.userId);

        const list = [];
        for (const r of rooms) {
            const countRow = await db.prepare('SELECT COUNT(*) AS cnt FROM health_room_members WHERE room_id = ?').get(r.id);
            const winnerRow = r.status === 'completed'
                ? await db.prepare(`
                    SELECT u.name, m.total_score
                    FROM health_room_members m
                    INNER JOIN users u ON u.id = m.user_id
                    WHERE m.room_id = ? AND m.rank = 1
                    LIMIT 1
                `).get(r.id)
                : null;

            list.push({
                id: Number(r.id),
                roomCode: r.room_code,
                title: r.title,
                status: r.status,
                maxMembers: Number(r.max_members),
                memberCount: Number(countRow?.cnt || 0),
                isHost: Number(r.creator_user_id) === Number(req.userId),
                myRank: r.my_rank !== null && r.my_rank !== undefined ? Number(r.my_rank) : null,
                myScore: r.my_score !== null && r.my_score !== undefined ? Number(r.my_score) : null,
                winnerName: winnerRow?.name || null,
                winnerScore: winnerRow?.total_score !== null && winnerRow?.total_score !== undefined
                    ? Number(winnerRow.total_score)
                    : null,
                createdAt: r.created_at,
                completedAt: r.completed_at || null
            });
        }

        res.send({ rooms: list });
    } catch (error) {
        console.error('[Health Rooms List Error]:', error);
        res.status(500).send({ message: 'Failed to load Health Rooms history.' });
    }
});

// 3. Get live state / leaderboard of a specific Health Room
app.get('/api/health-rooms/:code', checkPatientAuth, async (req, res) => {
    try {
        const code = normalizeRoomCode(req.params.code);
        if (!code) {
            return res.status(400).send({ message: 'Invalid room code.' });
        }

        const db = getDb();
        const roomRow = await db.prepare('SELECT * FROM health_rooms WHERE room_code = ?').get(code);
        if (!roomRow) {
            return res.status(404).send({ message: 'Health Room not found. Please check the Room ID.' });
        }

        const room = await buildHealthRoomPayload(db, roomRow, req.userId);
        res.send({ room });
    } catch (error) {
        console.error('[Health Room Fetch Error]:', error);
        res.status(500).send({ message: 'Failed to load Health Room.' });
    }
});

// 4. Join an existing Health Room via Room ID or invite link
app.post('/api/health-rooms/:code/join', checkPatientAuth, async (req, res) => {
    try {
        const code = normalizeRoomCode(req.params.code);
        if (!code) {
            return res.status(400).send({ message: 'A valid Room ID is required.' });
        }

        const db = getDb();
        const roomRow = await db.prepare('SELECT * FROM health_rooms WHERE room_code = ?').get(code);
        if (!roomRow) {
            return res.status(404).send({ message: 'Health Room not found. Double-check the Room ID.' });
        }

        const existingMember = await db.prepare(
            'SELECT id FROM health_room_members WHERE room_id = ? AND user_id = ?'
        ).get(roomRow.id, req.userId);

        if (existingMember) {
            const room = await buildHealthRoomPayload(db, roomRow, req.userId);
            return res.send({ success: true, alreadyJoined: true, room });
        }

        if (roomRow.status !== 'waiting') {
            return res.status(409).send({ message: 'This Health Room has already started or completed.' });
        }

        const countRow = await db.prepare('SELECT COUNT(*) AS cnt FROM health_room_members WHERE room_id = ?').get(roomRow.id);
        if (Number(countRow?.cnt || 0) >= Number(roomRow.max_members)) {
            return res.status(409).send({ message: 'This Health Room is already full.' });
        }

        await db.prepare(`
            INSERT INTO health_room_members (room_id, user_id)
            VALUES (?, ?)
        `).run(roomRow.id, req.userId);

        const room = await buildHealthRoomPayload(db, roomRow, req.userId);
        res.send({ success: true, alreadyJoined: false, room });
    } catch (error) {
        console.error('[Health Room Join Error]:', error);
        res.status(500).send({ message: 'Failed to join Health Room.' });
    }
});

// 5. Evaluate all members & finalize ranks (Host only; supports solo >= 1 member)
app.post('/api/health-rooms/:code/start', checkPatientAuth, async (req, res) => {
    const code = normalizeRoomCode(req.params.code);
    if (!code) {
        return res.status(400).send({ message: 'Invalid room code.' });
    }

    const db = getDb();
    try {
        const roomRow = await db.prepare('SELECT * FROM health_rooms WHERE room_code = ?').get(code);
        if (!roomRow) {
            return res.status(404).send({ message: 'Health Room not found.' });
        }

        if (Number(roomRow.creator_user_id) !== Number(req.userId)) {
            return res.status(403).send({ message: 'Only the room creator can start the evaluation.' });
        }

        if (roomRow.status === 'completed') {
            const room = await buildHealthRoomPayload(db, roomRow, req.userId);
            return res.send({ success: true, alreadyCompleted: true, room });
        }

        if (roomRow.status === 'evaluating') {
            return res.status(409).send({ message: 'Evaluation is already in progress.' });
        }

        await db.prepare("UPDATE health_rooms SET status = 'evaluating' WHERE id = ?").run(roomRow.id);

        try {
            const memberRows = await db.prepare(
                'SELECT id, user_id FROM health_room_members WHERE room_id = ? ORDER BY id ASC'
            ).all(roomRow.id);

            if (!memberRows.length) {
                await db.prepare("UPDATE health_rooms SET status = 'waiting' WHERE id = ?").run(roomRow.id);
                return res.status(400).send({ message: 'At least one member is required to evaluate.' });
            }

            // Load decrypted profiles & uploaded reports, deduplicating city AQI lookups
            const aqiCache = new Map();
            const memberContexts = [];

            for (let i = 0; i < memberRows.length; i++) {
                const m = memberRows[i];
                const rawProfile = await db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(m.user_id);
                const profile = formatProfile(rawProfile) || {};
                let docs = [];
                try {
                    docs = await db.prepare(
                        'SELECT id, file_name, category, extracted_text, page_count FROM patient_documents WHERE user_id = ? ORDER BY id DESC LIMIT 6'
                    ).all(m.user_id);
                } catch (_docErr) {
                    try {
                        docs = await db.prepare(
                            'SELECT id, file_name, category FROM patient_documents WHERE user_id = ? ORDER BY id DESC LIMIT 6'
                        ).all(m.user_id);
                    } catch (_e2) {
                        docs = [];
                    }
                }

                const cityKey = (profile.city || '').trim().toLowerCase();
                let aqiData = null;
                if (cityKey) {
                    if (!aqiCache.has(cityKey)) {
                        aqiCache.set(cityKey, await fetchCityAverageAqi(profile.city));
                    }
                    aqiData = aqiCache.get(cityKey);
                }

                const deterministic = computeDeterministicHealthScore(profile, docs, aqiData);
                memberContexts.push({
                    memberRowId: m.id,
                    userId: m.user_id,
                    slotId: `M${i + 1}`,
                    profile,
                    docs,
                    deterministic
                });
            }

            const { engine, insightsBySlot } = await evaluateRoomMembersBatch(memberContexts, {
                geminiApiKey: process.env.GEMINI_API_KEY,
                groqApiKey: process.env.GROQ_API_KEY,
                groqModel: process.env.GROQ_MODEL
            });

            const scored = memberContexts.map((ctx) => {
                const insight = insightsBySlot.get(ctx.slotId) || {
                    clinicalAdjustment: 0,
                    summary: '',
                    strengths: [],
                    recommendations: []
                };
                const rawFinal = ctx.deterministic.totalScore + (insight.clinicalAdjustment || 0);
                const finalScore = Math.round(Math.min(100, Math.max(0, rawFinal)) * 10) / 10;

                const privateBreakdown = {
                    finalScore,
                    baseFormulaScore: ctx.deterministic.totalScore,
                    clinicalAdjustment: insight.clinicalAdjustment || 0,
                    evaluatedBy: engine,
                    summary: insight.summary,
                    strengths: insight.strengths,
                    recommendations: insight.recommendations,
                    categories: ctx.deterministic.categories,
                    metrics: ctx.deterministic.metrics,
                    missingFields: ctx.deterministic.missingFields
                };

                return {
                    ...ctx,
                    finalScore,
                    privateBreakdown
                };
            });

            scored.sort((a, b) => b.finalScore - a.finalScore);

            let currentRank = 1;
            for (let i = 0; i < scored.length; i++) {
                if (i > 0 && scored[i].finalScore < scored[i - 1].finalScore) {
                    currentRank = i + 1;
                }
                const item = scored[i];
                await db.prepare(`
                    UPDATE health_room_members
                    SET total_score = ?, rank = ?, private_breakdown_json = ?, aqi_snapshot = ?
                    WHERE id = ?
                `).run(
                    item.finalScore,
                    currentRank,
                    JSON.stringify(item.privateBreakdown),
                    item.deterministic.aqiSnapshot || '',
                    item.memberRowId
                );
            }

            await db.prepare(`
                UPDATE health_rooms SET status = 'completed', completed_at = ? WHERE id = ?
            `).run(new Date().toISOString(), roomRow.id);

            const completedRoomRow = await db.prepare('SELECT * FROM health_rooms WHERE id = ?').get(roomRow.id);
            const room = await buildHealthRoomPayload(db, completedRoomRow, req.userId);
            res.send({ success: true, engine, room });
        } catch (evalErr) {
            try {
                await db.prepare("UPDATE health_rooms SET status = 'waiting' WHERE id = ?").run(roomRow.id);
            } catch (_resetErr) {}
            throw evalErr;
        }
    } catch (error) {
        console.error('[Health Room Start Error]:', error);
        res.status(500).send({ message: 'Failed to evaluate Health Room members.' });
    }
});

// ==============================================================================
// CLOUDFLARE R2 MEDICAL DOCUMENT STORAGE ROUTES
// ==============================================================================

// 1. Upload Document to Cloudflare R2 (Patient Auth)
app.post('/api/documents/upload', checkPatientAuth, (req, res) => {
    documentUpload.single('file')(req, res, async (err) => {
        if (err) {
            return res.status(400).send({ message: err.message || 'Error processing uploaded file.' });
        }

        if (!req.file) {
            return res.status(400).send({ message: 'No file was uploaded.' });
        }

        try {
            const db = getDb();
            const user = await db.prepare('SELECT id, health_id, name FROM users WHERE id = ?').get(req.userId);
            if (!user) {
                return res.status(404).send({ message: 'User not found.' });
            }

            const rawFileName = req.file.originalname || 'medical_document.pdf';
            const cleanFileName = rawFileName.replace(/[^a-zA-Z0-9._-]/g, '_');
            const fileKey = `patients/${user.health_id}/${Date.now()}_${cleanFileName}`;
            const category = req.body.category || 'General';

            // Upload directly to Cloudflare R2
            await uploadToR2({
                buffer: req.file.buffer,
                key: fileKey,
                contentType: req.file.mimetype,
                metadata: {
                    healthId: user.health_id,
                    originalName: cleanFileName
                }
            });

            // Stage 1 RAG: Ingest and extract clean medical text in-memory
            let extractedText = '';
            let pageCount = 1;
            let ragStatus = 'parsed';

            try {
                const parsed = await extractTextFromBuffer(req.file.buffer, req.file.mimetype, rawFileName);
                extractedText = parsed.fullText || '';
                pageCount = parsed.totalPages || 1;
            } catch (parseErr) {
                console.warn('[RAG Loader Warning]: Could not parse text for', rawFileName, parseErr.message);
                ragStatus = 'failed';
            }

            // Insert metadata and extracted text into patient_documents table
            const stmt = db.prepare(`
                INSERT INTO patient_documents (user_id, health_id, file_name, file_key, file_size, mime_type, category, extracted_text, page_count, rag_status)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `);
            const info = await stmt.run(
                user.id,
                user.health_id,
                rawFileName,
                fileKey,
                req.file.size,
                req.file.mimetype,
                category,
                extractedText,
                pageCount,
                ragStatus
            );

            const insertedDoc = await db.prepare('SELECT * FROM patient_documents WHERE id = ?').get(info.lastInsertRowid);

            // Automatically index text into Python ChromaDB vector store if available
            if (extractedText) {
                fetch('http://127.0.0.1:8000/documents/index-text', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        document_id: insertedDoc.id,
                        health_id: user.health_id,
                        file_name: rawFileName,
                        category: category,
                        text: extractedText
                    }),
                    signal: AbortSignal.timeout(10000)
                }).then(async (r) => {
                    if (r.ok) {
                        try {
                            await getDb().prepare('UPDATE patient_documents SET rag_status = ? WHERE id = ?').run('indexed', insertedDoc.id);
                        } catch (_dbE) {}
                    }
                }).catch(() => {
                    // Python service offline; text remains safely saved in database
                });
            }

            return res.status(201).send({
                success: true,
                message: 'Document successfully uploaded to Cloudflare R2 and parsed for RAG search.',
                document: {
                    ...insertedDoc,
                    formatted_size: formatBytes(insertedDoc.file_size)
                }
            });
        } catch (error) {
            console.error('[R2 Upload Error]:', error);
            return res.status(500).send({ message: 'Failed to upload document to cloud storage: ' + error.message });
        }
    });
});

// 2. List Documents for Current Patient (Patient Auth)
app.get('/api/documents', checkPatientAuth, async (req, res) => {
    try {
        const db = getDb();
        const docs = await db.prepare(`
            SELECT id, user_id, health_id, file_name, file_size, mime_type, category, uploaded_at, page_count, rag_status
            FROM patient_documents
            WHERE user_id = ?
            ORDER BY id DESC
        `).all(req.userId);

        const formattedDocs = docs.map((d) => ({
            ...d,
            formatted_size: formatBytes(d.file_size)
        }));

        res.send({ documents: formattedDocs });
    } catch (error) {
        console.error('[R2 List Error]:', error);
        res.status(500).send({ message: 'Failed to fetch documents.' });
    }
});

// 3. Download Document (Secure Presigned URL with Attachment Header)
app.get('/api/documents/:id/download', async (req, res) => {
    try {
        const token = getTokenFromRequest(req);
        if (!token) {
            return res.status(401).send({ message: 'Authentication required to download medical records.' });
        }

        const decoded = jwt.verify(token, JWT_SECRET);
        const db = getDb();
        const doc = await db.prepare('SELECT * FROM patient_documents WHERE id = ?').get(req.params.id);

        if (!doc) {
            return res.status(404).send({ message: 'Document not found.' });
        }

        // Verify authorization: patient owns document OR verified doctor with active session
        if (decoded.role === 'patient') {
            if (doc.user_id !== decoded.id) {
                return res.status(403).send({ message: 'Unauthorized to access this patient document.' });
            }
        } else if (decoded.role === 'doctor') {
            const activeSession = await db.prepare(`
                SELECT * FROM doctor_patient_sessions
                WHERE doctor_id = ? AND health_id = ? AND expires_at > ?
            `).get(decoded.id, doc.health_id, Date.now());

            if (!activeSession) {
                return res.status(403).send({ message: 'Active emergency access session required or session expired.' });
            }
        } else {
            return res.status(403).send({ message: 'Invalid role.' });
        }

        // Generate 15-minute secure Presigned Download URL
        const downloadUrl = await getPresignedDownloadUrl(doc.file_key, doc.file_name, 900);
        res.send({
            downloadUrl,
            fileName: doc.file_name,
            mimeType: doc.mime_type
        });
    } catch (error) {
        console.error('[R2 Download Error]:', error);
        res.status(500).send({ message: 'Failed to generate download URL: ' + error.message });
    }
});

// 4. View / Preview Document Inline (Secure Presigned URL)
app.get('/api/documents/:id/view', async (req, res) => {
    try {
        const token = getTokenFromRequest(req);
        if (!token) {
            return res.status(401).send({ message: 'Authentication required to view medical records.' });
        }

        const decoded = jwt.verify(token, JWT_SECRET);
        const db = getDb();
        const doc = await db.prepare('SELECT * FROM patient_documents WHERE id = ?').get(req.params.id);

        if (!doc) {
            return res.status(404).send({ message: 'Document not found.' });
        }

        // Verify authorization
        if (decoded.role === 'patient') {
            if (doc.user_id !== decoded.id) {
                return res.status(403).send({ message: 'Unauthorized to access this document.' });
            }
        } else if (decoded.role === 'doctor') {
            const activeSession = await db.prepare(`
                SELECT * FROM doctor_patient_sessions
                WHERE doctor_id = ? AND health_id = ? AND expires_at > ?
            `).get(decoded.id, doc.health_id, Date.now());

            if (!activeSession) {
                return res.status(403).send({ message: 'Active doctor emergency session required.' });
            }
        } else {
            return res.status(403).send({ message: 'Invalid role.' });
        }

        // Generate 15-minute secure Presigned Inline Preview URL
        const viewUrl = await getPresignedViewUrl(doc.file_key, doc.file_name, 900);
        res.send({
            viewUrl,
            fileName: doc.file_name,
            mimeType: doc.mime_type
        });
    } catch (error) {
        console.error('[R2 View Error]:', error);
        res.status(500).send({ message: 'Failed to generate preview URL: ' + error.message });
    }
});

// 5. Delete Document (Patient Auth)
app.delete('/api/documents/:id', checkPatientAuth, async (req, res) => {
    try {
        const db = getDb();
        const doc = await db.prepare('SELECT * FROM patient_documents WHERE id = ? AND user_id = ?').get(req.params.id, req.userId);

        if (!doc) {
            return res.status(404).send({ message: 'Document not found or unauthorized.' });
        }

        // Delete from Cloudflare R2 bucket
        try {
            await deleteFromR2(doc.file_key);
        } catch (r2Err) {
            console.warn('[R2 Delete Warning]:', r2Err.message);
        }

        // Delete from database
        await db.prepare('DELETE FROM patient_documents WHERE id = ?').run(doc.id);

        // Delete from Python ChromaDB vector store if service is running
        fetch('http://127.0.0.1:8000/documents/delete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                document_id: doc.id,
                health_id: doc.health_id
            }),
            signal: AbortSignal.timeout(4000)
        }).catch(() => {});

        res.send({ success: true, message: 'Document permanently removed from cloud storage.' });
    } catch (error) {
        console.error('[R2 Delete Error]:', error);
        res.status(500).send({ message: 'Failed to delete document: ' + error.message });
    }
});

// 6. Doctor fetch documents for a patient during active session (Doctor Auth)
app.get(['/api/doctor/patient/:healthId/documents', '/api/doctor/patient/:id/documents'], checkDoctorAuth, async (req, res) => {
    try {
        const db = getDb();
        const patientHealthId = (req.params.healthId || req.params.id || '').toUpperCase();

        // Verify active doctor session for this health_id
        const activeSession = await db.prepare(`
            SELECT * FROM doctor_patient_sessions
            WHERE doctor_id = ? AND health_id = ? AND expires_at > ?
        `).get(req.doctor.id, patientHealthId, Date.now());

        if (!activeSession) {
            return res.status(403).send({ message: 'Active clinical session required to access patient documents.' });
        }

        const docs = await db.prepare(`
            SELECT id, health_id, file_name, file_size, mime_type, category, uploaded_at
            FROM patient_documents
            WHERE health_id = ?
            ORDER BY id DESC
        `).all(patientHealthId);

        const formattedDocs = docs.map((d) => ({
            ...d,
            formatted_size: formatBytes(d.file_size)
        }));

        res.send({ documents: formattedDocs });
    } catch (error) {
        console.error('[Doctor Fetch Documents Error]:', error);
        res.status(500).send({ message: 'Failed to fetch patient documents.' });
    }
});

app.post('/api/register', async (req, res) => {
    const { name, email, password } = req.body;

    if (!name || !email || !password) {
        return res.status(400).send({ message: 'Name, email, and password are all required.' });
    }

    if (password.length < 6) {
        return res.status(400).send({ message: 'Password must be at least 6 characters.' });
    }

    const db = getDb();
    const safeEmail = normalizeEmail(email);
    const existingUser = await db.prepare('SELECT id FROM users WHERE email = ?').get(safeEmail);

    if (existingUser) {
        return res.status(400).send({ message: 'This email is already registered. Please login.' });
    }

    const passwordHash = bcrypt.hashSync(password, 10);
    let healthId = generateHealthId();

    while (await db.prepare('SELECT id FROM users WHERE health_id = ?').get(healthId)) {
        healthId = generateHealthId();
    }

    const trimmedName = name.trim();
    const insertRes = await db.prepare(`
        INSERT INTO users (name, email, password_hash, health_id)
        VALUES (?, ?, ?, ?)
    `).run(trimmedName, safeEmail, passwordHash, healthId);

    const newUserId = insertRes.lastInsertRowid;
    const token = createToken({ role: 'patient', id: newUserId });

    res.status(201).send({
        message: 'Account created successfully! Proceeding to optional health profile setup.',
        healthId,
        token,
        user: {
            id: newUserId,
            name: trimmedName,
            email: safeEmail,
            healthId
        }
    });
});

app.post('/api/login', async (req, res) => {
    const { email, password } = req.body;

    if (!email || !password) {
        return res.status(400).send({ message: 'Email and password are required.' });
    }

    const db = getDb();
    const user = await db.prepare('SELECT * FROM users WHERE email = ?').get(normalizeEmail(email));

    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
        return res.status(401).send({ message: 'Invalid email or password.' });
    }

    const token = createToken({ role: 'patient', id: user.id });

    res.send({
        message: 'Login successful!',
        token,
        user: {
            id: user.id,
            name: user.name,
            email: user.email,
            healthId: user.health_id
        }
    });
});

app.post('/api/forgot-password', async (req, res) => {
    const { email } = req.body;

    if (!email) {
        return res.status(400).send({ message: 'Email address is required.' });
    }

    const safeEmail = normalizeEmail(email);
    const db = getDb();
    const user = await db.prepare('SELECT id, name FROM users WHERE email = ?').get(safeEmail);

    const genericResponse = { message: 'If an account exists with this email, a password reset link has been sent.' };

    if (!user) {
        return res.status(200).send(genericResponse);
    }

    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = Date.now() + 15 * 60 * 1000; // 15 minutes

    await db.prepare(`
        INSERT INTO password_reset_tokens (email, token, expires_at)
        VALUES (?, ?, ?)
    `).run(safeEmail, token, expiresAt);

    const resetLink = `${process.env.FRONTEND_URL || 'http://localhost:5173'}/reset-password?token=${token}`;

    try {
        await mailTransporter.sendMail({
            from: '"Life Link" <noreply@lifelink.org>',
            to: safeEmail,
            subject: 'Reset your Life Link Password',
            text: `Hello ${user.name},\n\nYou requested a password reset for your Life Link Patient account. Please click the link below to set a new password:\n\n${resetLink}\n\nThis link is valid for 15 minutes.\n\nIf you did not request this, please ignore this email.`
        });
    } catch (mailError) {
        console.error('Error sending reset email:', mailError);
        console.log('\n========================================');
        console.log('FALLBACK MOCK EMAIL (SMTP FAILED)');
        console.log('To:', safeEmail);
        console.log('Link:', resetLink);
        console.log('========================================\n');
    }

    res.status(200).send(genericResponse);
});

app.post('/api/reset-password', async (req, res) => {
    const { token, password, confirmPassword } = req.body;

    if (!token) {
        return res.status(400).send({ message: 'Reset token is required.' });
    }

    if (!password || password.length < 6) {
        return res.status(400).send({ message: 'Password must be at least 6 characters.' });
    }

    if (password !== confirmPassword) {
        return res.status(400).send({ message: 'Passwords do not match.' });
    }

    const db = getDb();
    const tokenRecord = await db.prepare(`
        SELECT * FROM password_reset_tokens
        WHERE token = ? AND used = 0 AND expires_at > ?
    `).get(token, Date.now());

    if (!tokenRecord) {
        return res.status(400).send({ message: 'Invalid or expired reset token.' });
    }

    const passwordHash = bcrypt.hashSync(password, 10);

    await db.prepare('UPDATE users SET password_hash = ? WHERE email = ?').run(passwordHash, tokenRecord.email);
    await db.prepare('UPDATE password_reset_tokens SET used = 1 WHERE id = ?').run(tokenRecord.id);

    res.send({ message: 'Password has been reset successfully.' });
});


app.post('/api/doctors/register', async (req, res) => {
    const {
        name,
        email,
        password,
        licenseNumber,
        hospital,
        specialization,
        department,
        qualifications,
        experienceYears,
        phone,
        avatarUrl,
        bio,
        verificationCode
    } = req.body;

    if (!name || !email || !password || !licenseNumber || !hospital || !specialization) {
        return res.status(400).send({
            message: 'Name, email, password, license number, hospital, and specialization are required.'
        });
    }

    if (password.length < 8) {
        return res.status(400).send({ message: 'Doctor password must be at least 8 characters.' });
    }

    const db = getDb();
    const safeEmail = normalizeEmail(email);
    const safeLicense = licenseNumber.trim().toUpperCase();
    const existingDoctor = await db.prepare(`
        SELECT id
        FROM doctors
        WHERE email = ? OR license_number = ?
    `).get(safeEmail, safeLicense);

    if (existingDoctor) {
        return res.status(400).send({
            message: 'A doctor account with this email or license number already exists.'
        });
    }

    const isVerified = safeSecretEquals(verificationCode, DOCTOR_VERIFICATION_CODE);
    const passwordHash = bcrypt.hashSync(password, 10);

    await db.prepare(`
        INSERT INTO doctors (
            name, email, password_hash, license_number, hospital, specialization,
            department, qualifications, experience_years, phone, avatar_url, bio,
            verification_status, verified_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        name.trim(),
        safeEmail,
        passwordHash,
        safeLicense,
        hospital.trim(),
        specialization.trim(),
        (department || specialization || '').trim(),
        (qualifications || 'MBBS, MD').trim(),
        (experienceYears || '5 Years').trim(),
        (phone || '').trim(),
        (avatarUrl || '/doctor_consultation.jpg').trim(),
        (bio || '').trim(),
        isVerified ? 'verified' : 'pending',
        isVerified ? new Date().toISOString() : null
    );

    return res.status(201).send({
        message: isVerified
            ? 'Doctor account verified and created successfully. You can now log in.'
            : 'Doctor account created. Verification is pending review before patient profiles can be accessed.',
        status: isVerified ? 'verified' : 'pending'
    });
});

app.post('/api/upload-image', checkPatientAuth, async (req, res) => {
    const { image, folder } = req.body;

    if (!image || typeof image !== 'string' || !image.startsWith('data:image/')) {
        return res.status(400).send({ message: 'A valid base64 image data URL (data:image/...) is required.' });
    }

    if (image.length > 10_000_000) {
        return res.status(413).send({ message: 'Image exceeds maximum allowed size (approx. 7 MB).' });
    }

    if (isCloudinaryConfigured()) {
        try {
            const uploaded = await uploadImageToCloudinary(image, req.userId, folder);
            return res.send({ url: uploaded.url, publicId: uploaded.publicId, provider: 'cloudinary' });
        } catch (error) {
            console.error('Cloudinary Upload Error:', error);
            return res.status(500).send({ message: `Cloudinary upload failed: ${error.message}` });
        }
    }

    return res.send({
        url: image,
        provider: 'local_base64',
        note: 'Cloudinary environment keys not set. Returned image data string directly.'
    });
});

app.post('/api/doctors/login', async (req, res) => {
    const { email, password } = req.body;

    if (!email || !password) {
        return res.status(400).send({ message: 'Email and password are required.' });
    }

    const db = getDb();
    const doctor = await db.prepare('SELECT * FROM doctors WHERE email = ?').get(normalizeEmail(email));

    if (!doctor || !bcrypt.compareSync(password, doctor.password_hash)) {
        return res.status(401).send({ message: 'Invalid doctor email or password.' });
    }

    if (doctor.verification_status !== 'verified') {
        return res.status(403).send({
            message: 'Doctor account is not yet verified. Approval is required before you can access patient profiles.',
            status: doctor.verification_status
        });
    }

    if (doctor.mfa_enabled === 1) {
        const tempToken = jwt.sign({ role: 'doctor_mfa_pending', id: doctor.id }, JWT_SECRET, { expiresIn: '5m' });
        return res.send({
            mfaRequired: true,
            tempToken,
            message: 'Multi-Factor Authentication (MFA) code required.'
        });
    }

    const token = createToken({ role: 'doctor', id: doctor.id });

    res.send({
        message: 'Doctor login successful!',
        token,
        doctor: {
            id: doctor.id,
            name: doctor.name,
            email: doctor.email,
            licenseNumber: doctor.license_number,
            hospital: doctor.hospital,
            specialization: doctor.specialization,
            verificationStatus: doctor.verification_status,
            mfaEnabled: false
        }
    });
});

app.post('/api/doctors/mfa/verify-login', async (req, res) => {
    const { tempToken, code } = req.body;

    if (!tempToken || !code) {
        return res.status(400).send({ message: 'Temporary token and 6-digit verification code are required.' });
    }

    try {
        const decoded = jwt.verify(tempToken, JWT_SECRET);
        if (decoded.role !== 'doctor_mfa_pending') {
            return res.status(403).send({ message: 'Invalid MFA verification sequence.' });
        }

        const db = getDb();
        const doctor = await db.prepare('SELECT * FROM doctors WHERE id = ?').get(decoded.id);

        if (!doctor || doctor.mfa_enabled !== 1 || !doctor.mfa_secret) {
            return res.status(400).send({ message: 'MFA is not enabled on this doctor account.' });
        }

        const isValid = verifyTotpCode(code, doctor.mfa_secret);
        if (!isValid) {
            return res.status(401).send({ message: 'Invalid verification code. Check your authenticator app.' });
        }

        const token = createToken({ role: 'doctor', id: doctor.id });

        res.send({
            message: 'MFA verification successful! Login complete.',
            token,
            doctor: {
                id: doctor.id,
                name: doctor.name,
                email: doctor.email,
                licenseNumber: doctor.license_number,
                hospital: doctor.hospital,
                specialization: doctor.specialization,
                verificationStatus: doctor.verification_status,
                mfaEnabled: true
            }
        });
    } catch (_error) {
        return res.status(401).send({ message: 'MFA login session expired or invalid. Please login again.' });
    }
});

app.post('/api/doctors/mfa/setup', checkDoctorAuth, async (req, res) => {
    try {
        const db = getDb();
        const doctorId = req.doctor.id;
        const doctor = await db.prepare('SELECT email, mfa_secret, mfa_enabled FROM doctors WHERE id = ?').get(doctorId);

        let secret = doctor.mfa_secret;
        if (!secret) {
            secret = generateSecret();
            await db.prepare('UPDATE doctors SET mfa_secret = ? WHERE id = ?').run(secret, doctorId);
        }

        const otpauthUrl = generateURI({
            label: doctor.email,
            issuer: 'Life Link Doctor Portal',
            secret
        });
        const qrCode = await QRCode.toDataURL(otpauthUrl);

        res.send({
            secret,
            qrCode,
            mfaEnabled: doctor.mfa_enabled === 1
        });
    } catch (error) {
        res.status(500).send({ message: `Failed to initialize MFA setup: ${error.message}` });
    }
});

app.post('/api/doctors/mfa/verify-setup', checkDoctorAuth, async (req, res) => {
    const { code } = req.body;

    if (!code) {
        return res.status(400).send({ message: '6-digit verification code is required.' });
    }

    const db = getDb();
    const doctor = await db.prepare('SELECT id, mfa_secret FROM doctors WHERE id = ?').get(req.doctor.id);

    if (!doctor || !doctor.mfa_secret) {
        return res.status(400).send({ message: 'MFA setup not initialized. Call setup endpoint first.' });
    }

    const isValid = verifyTotpCode(code, doctor.mfa_secret);
    if (!isValid) {
        return res.status(400).send({ message: 'Invalid 6-digit code. Check your authenticator app.' });
    }

    await db.prepare('UPDATE doctors SET mfa_enabled = 1 WHERE id = ?').run(doctor.id);

    res.send({ message: 'Multi-Factor Authentication (MFA) enabled successfully!' });
});

app.post('/api/doctors/mfa/disable', checkDoctorAuth, async (req, res) => {
    const { code } = req.body;
    const db = getDb();
    const doctor = await db.prepare('SELECT id, mfa_secret, mfa_enabled FROM doctors WHERE id = ?').get(req.doctor.id);

    if (!doctor || doctor.mfa_enabled !== 1) {
        return res.status(400).send({ message: 'MFA is not currently enabled.' });
    }

    if (code) {
        const isValid = verifyTotpCode(code, doctor.mfa_secret);
        if (!isValid) {
            return res.status(400).send({ message: 'Invalid verification code.' });
        }
    }

    await db.prepare('UPDATE doctors SET mfa_enabled = 0, mfa_secret = NULL WHERE id = ?').run(doctor.id);
    res.send({ message: 'MFA has been disabled for your account.' });
});

app.get('/api/doctors/me', checkDoctorAuth, (req, res) => {
    res.send({
        doctor: {
            id: req.doctor.id,
            name: req.doctor.name,
            email: req.doctor.email,
            licenseNumber: req.doctor.license_number,
            hospital: req.doctor.hospital,
            specialization: req.doctor.specialization,
            department: req.doctor.department,
            qualifications: req.doctor.qualifications,
            experienceYears: req.doctor.experience_years,
            phone: req.doctor.phone,
            avatarUrl: req.doctor.avatar_url,
            bio: req.doctor.bio,
            verificationStatus: req.doctor.verification_status,
            mfaEnabled: Boolean(req.doctor.mfa_enabled)
        }
    });
});

app.put('/api/doctors/profile', checkDoctorAuth, async (req, res) => {
    const {
        hospital,
        specialization,
        department,
        qualifications,
        experienceYears,
        phone,
        avatarUrl,
        bio
    } = req.body;

    const db = getDb();
    await db.prepare(`
        UPDATE doctors
        SET
            hospital = COALESCE(?, hospital),
            specialization = COALESCE(?, specialization),
            department = COALESCE(?, department),
            qualifications = COALESCE(?, qualifications),
            experience_years = COALESCE(?, experience_years),
            phone = COALESCE(?, phone),
            avatar_url = COALESCE(?, avatar_url),
            bio = COALESCE(?, bio)
        WHERE id = ?
    `).run(
        hospital !== undefined ? hospital.trim() : null,
        specialization !== undefined ? specialization.trim() : null,
        department !== undefined ? department.trim() : null,
        qualifications !== undefined ? qualifications.trim() : null,
        experienceYears !== undefined ? experienceYears.trim() : null,
        phone !== undefined ? phone.trim() : null,
        avatarUrl !== undefined ? avatarUrl.trim() : null,
        bio !== undefined ? bio.trim() : null,
        req.doctor.id
    );

    const updated = await db.prepare('SELECT * FROM doctors WHERE id = ?').get(req.doctor.id);
    res.send({
        message: 'Doctor profile updated successfully.',
        doctor: {
            id: updated.id,
            name: updated.name,
            email: updated.email,
            licenseNumber: updated.license_number,
            hospital: updated.hospital,
            specialization: updated.specialization,
            department: updated.department,
            qualifications: updated.qualifications,
            experienceYears: updated.experience_years,
            phone: updated.phone,
            avatarUrl: updated.avatar_url,
            bio: updated.bio,
            verificationStatus: updated.verification_status,
            mfaEnabled: Boolean(updated.mfa_enabled)
        }
    });
});

app.get('/api/admin/doctors', checkAdminReviewKey, async (_req, res) => {
    const db = getDb();
    const doctors = await db.prepare(`
        SELECT id, name, email, license_number, hospital, specialization, verification_status, created_at, verified_at
        FROM doctors
        ORDER BY created_at DESC
    `).all();

    res.send(doctors);
});

app.post('/api/admin/doctors/:doctorId/verify', checkAdminReviewKey, async (req, res) => {
    const db = getDb();
    const doctorId = Number(req.params.doctorId);
    const doctor = await db.prepare('SELECT id FROM doctors WHERE id = ?').get(doctorId);

    if (!doctor) {
        return res.status(404).send({ message: 'Doctor account not found.' });
    }

    await db.prepare(`
        UPDATE doctors
        SET verification_status = 'verified', verified_at = ?
        WHERE id = ?
    `).run(new Date().toISOString(), doctorId);

    return res.send({ message: 'Doctor verified successfully.' });
});

app.get('/api/profile', checkPatientAuth, async (req, res) => {
    const db = getDb();
    const user = await db.prepare(`
        SELECT id, name, email, health_id
        FROM users
        WHERE id = ?
    `).get(req.userId);

    const rawProfile = await db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(req.userId);
    const profile = formatProfile(rawProfile);

    res.send({
        user,
        profile
    });
});

app.post('/api/profile', checkPatientAuth, async (req, res) => {
    try {
        const {
            fullName,
            dateOfBirth,
            bloodGroup,
            allergies,
            chronicConditions,
            currentMedications,
            previousSurgeries,
            previousPrescriptions,
            emergencyContactName,
            emergencyContactPhone,
            organDonorStatus,
            documentLinks,
            medicalFiles,
            documentImages,
            medicationImages
        } = req.body;

        const db = getDb();
        const existingProfile = await db.prepare(
            'SELECT id, document_images, medication_images FROM profiles WHERE user_id = ?'
        ).get(req.userId);
        const previousDocImages = parseArray(existingProfile?.document_images);
        const previousMedImages = parseArray(existingProfile?.medication_images);

        const safeDocumentLinks = normalizeDocumentLinks(
            typeof documentLinks === 'string' ? documentLinks : (medicalFiles || '')
        );
        const resolvedDocImages = await resolveAndMigrateProfileImages(
            documentImages,
            req.userId,
            'lifelink_medical_docs'
        );
        const resolvedMedImages = await resolveAndMigrateProfileImages(
            medicationImages,
            req.userId,
            'lifelink_medication_photos'
        );
        const safeDocumentImages = serializeArray(resolvedDocImages);
        const safeMedicationImages = serializeArray(resolvedMedImages);
        const safeFullName = sanitizeOptionalText(fullName, 120);
        const safeDateOfBirth = sanitizeOptionalText(dateOfBirth, 24);
        const safeBloodGroup = sanitizeOptionalText(bloodGroup, 12);
        const safeAllergies = sanitizeOptionalText(allergies);
        const safeChronicConditions = sanitizeOptionalText(chronicConditions);
        const safeCurrentMedications = sanitizeOptionalText(currentMedications);
        const safePreviousSurgeries = sanitizeOptionalText(previousSurgeries);
        const safePreviousPrescriptions = sanitizeOptionalText(previousPrescriptions);
        const safeEmergencyContactName = sanitizeOptionalText(emergencyContactName, 120);
        const safeEmergencyContactPhone = sanitizeOptionalText(emergencyContactPhone, 32);
        const safeOrganDonorStatus = sanitizeOptionalText(organDonorStatus, 40) || 'Not specified';

        const encFullName = encryptText(safeFullName);
        const encDateOfBirth = encryptText(safeDateOfBirth);
        const encBloodGroup = encryptText(safeBloodGroup);
        const encAllergies = encryptText(safeAllergies);
        const encChronicConditions = encryptText(safeChronicConditions);
        const encCurrentMedications = encryptText(safeCurrentMedications);
        const encPreviousSurgeries = encryptText(safePreviousSurgeries);
        const encPreviousPrescriptions = encryptText(safePreviousPrescriptions);
        const encEmergencyContactName = encryptText(safeEmergencyContactName);
        const encEmergencyContactPhone = encryptText(safeEmergencyContactPhone);
        const encOrganDonorStatus = encryptText(safeOrganDonorStatus);
        const encWellnessValues = WELLNESS_FIELD_SPECS.map(([dbCol, camelKey, maxLen]) => {
            const rawVal = req.body[camelKey] !== undefined ? req.body[camelKey] : req.body[dbCol];
            return encryptText(sanitizeOptionalText(rawVal, maxLen));
        });
        const wellnessSetClauses = WELLNESS_FIELD_SPECS.map(([dbCol]) => `${dbCol} = ?`).join(',\n                    ');
        const wellnessColNames = WELLNESS_FIELD_SPECS.map(([dbCol]) => dbCol).join(', ');
        const wellnessPlaceholders = WELLNESS_FIELD_SPECS.map(() => '?').join(', ');

        if (existingProfile) {
            await db.prepare(`
                UPDATE profiles SET
                    full_name               = ?,
                    date_of_birth           = ?,
                    blood_group             = ?,
                    allergies               = ?,
                    chronic_conditions      = ?,
                    current_medications     = ?,
                    previous_surgeries      = ?,
                    previous_prescriptions  = ?,
                    emergency_contact_name  = ?,
                    emergency_contact_phone = ?,
                    organ_donor_status      = ?,
                    medical_files           = ?,
                    document_images         = ?,
                    medication_images       = ?,
                    ${wellnessSetClauses}
                WHERE user_id = ?
            `).run(
                encFullName,
                encDateOfBirth,
                encBloodGroup,
                encAllergies,
                encChronicConditions,
                encCurrentMedications,
                encPreviousSurgeries,
                encPreviousPrescriptions,
                encEmergencyContactName,
                encEmergencyContactPhone,
                encOrganDonorStatus,
                safeDocumentLinks,
                safeDocumentImages,
                safeMedicationImages,
                ...encWellnessValues,
                req.userId
            );
        } else {
            await db.prepare(`
                INSERT INTO profiles (
                    user_id, full_name, date_of_birth, blood_group, allergies,
                    chronic_conditions, current_medications, previous_surgeries,
                    previous_prescriptions, emergency_contact_name, emergency_contact_phone,
                    organ_donor_status, medical_files, document_images, medication_images,
                    ${wellnessColNames}
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${wellnessPlaceholders})
            `).run(
                req.userId,
                encFullName,
                encDateOfBirth,
                encBloodGroup,
                encAllergies,
                encChronicConditions,
                encCurrentMedications,
                encPreviousSurgeries,
                encPreviousPrescriptions,
                encEmergencyContactName,
                encEmergencyContactPhone,
                encOrganDonorStatus,
                safeDocumentLinks,
                safeDocumentImages,
                safeMedicationImages,
                ...encWellnessValues
            );
        }

        cleanupRemovedCloudinaryImages(previousDocImages, resolvedDocImages);
        cleanupRemovedCloudinaryImages(previousMedImages, resolvedMedImages);

        res.send({
            message: 'Health profile saved successfully!',
            documentImages: resolvedDocImages,
            medicationImages: resolvedMedImages
        });
    } catch (error) {
        console.error('DATABASE ERROR:', error.message);
        res.status(500).send({ message: `Database Error: ${error.message}` });
    }
});

async function checkDoctorPatientSession(req, res, next) {
    const db = getDb();
    const doctorId = req.doctor.id;
    const healthId = req.params.healthId.trim().toUpperCase();

    const session = await db.prepare(`
        SELECT * FROM doctor_patient_sessions
        WHERE doctor_id = ? AND health_id = ? AND expires_at > ?
    `).get(doctorId, healthId, Date.now());

    if (!session) {
        return res.status(403).send({
            message: 'Your authorized viewing session has expired. Please re-enter the Patient ID to continue.'
        });
    }

    req.sessionExpiresAt = session.expires_at;
    next();
}

app.post('/api/doctor/patient/:healthId/access', checkDoctorAuth, async (req, res) => {
    const { healthId } = req.params;
    const doctor = req.doctor;
    const db = getDb();

    const normalizedHealthId = healthId.trim().toUpperCase();

    if (!isValidHealthId(normalizedHealthId)) {
        return res.status(400).send({ message: 'Enter a valid Health ID in the format LL-ABCDE.' });
    }

    const user = await db.prepare('SELECT id, name, health_id FROM users WHERE health_id = ?').get(normalizedHealthId);
    if (!user) {
        return res.status(404).send({ message: 'Patient not found.' });
    }

    const rawProfile = await db.prepare('SELECT * FROM profiles WHERE user_id = ?').get(user.id);
    const profile = formatProfile(rawProfile);
    if (!profile) {
        return res.status(404).send({ message: 'Patient has no medical profile set up.' });
    }

    // Insert access log with full doctor profile snapshot
    await db.prepare(`
        INSERT INTO access_logs (
            health_id, doctor_id, doctor_name, doctor_email, doctor_license,
            department, hospital, specialization, qualifications, experience_years,
            phone, avatar_url, access_reason, accessed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
        normalizedHealthId,
        doctor.id,
        doctor.name,
        doctor.email,
        doctor.license_number,
        doctor.department || doctor.specialization || 'Cardiology',
        doctor.hospital || 'Medical Center',
        doctor.specialization || doctor.department || 'Specialist',
        doctor.qualifications || 'MBBS, MD',
        doctor.experience_years || '8 Years',
        doctor.phone || '+91 98000 00000',
        doctor.avatar_url || '/doctors/dr_sarah_johnson.jpg',
        'Direct Doctor Session Access & Clinical Audit',
        new Date().toISOString()
    );

    // Create session (expires in 30 minutes)
    const startedAt = Date.now();
    const expiresAt = startedAt + 30 * 60 * 1000;

    // Delete any existing sessions for this doctor and this healthId
    await db.prepare('DELETE FROM doctor_patient_sessions WHERE doctor_id = ? AND health_id = ?').run(doctor.id, normalizedHealthId);

    // Insert new session
    await db.prepare(`
        INSERT INTO doctor_patient_sessions (doctor_id, health_id, started_at, expires_at)
        VALUES (?, ?, ?, ?)
    `).run(doctor.id, normalizedHealthId, startedAt, expiresAt);

    res.send({
        patientName: user.name,
        healthId: user.health_id,
        user: {
            id: user.id,
            name: user.name,
            healthId: user.health_id
        },
        medicalData: profile,
        profile,
        expiresAt,
        accessedBy: {
            name: doctor.name,
            email: doctor.email,
            licenseNumber: doctor.license_number,
            hospital: doctor.hospital,
            specialization: doctor.specialization
        }
    });
});

app.get('/api/doctor/patient/:healthId', checkDoctorAuth, checkDoctorPatientSession, async (req, res) => {
    const result = await fetchEmergencyProfile(req.params.healthId, null);
    if (result.status === 200) {
        result.body.expiresAt = req.sessionExpiresAt;
    }
    res.status(result.status).send(result.body);
});

app.get('/api/emergency/:healthId', checkDoctorAuth, checkDoctorPatientSession, async (req, res) => {
    const result = await fetchEmergencyProfile(req.params.healthId, req.doctor);
    if (result.status === 200) {
        result.body.expiresAt = req.sessionExpiresAt;
    }
    res.status(result.status).send(result.body);
});


app.get('/api/access-log', checkPatientAuth, async (req, res) => {
    const db = getDb();
    const user = await db.prepare('SELECT health_id FROM users WHERE id = ?').get(req.userId);

    if (!user) {
        return res.status(404).send({ message: 'Patient account not found.' });
    }

    const logs = await db.prepare(`
        SELECT
            l.id,
            l.health_id,
            l.doctor_id,
            COALESCE(d.name, l.doctor_name, 'Verified Doctor') AS doctor_name,
            COALESCE(d.email, l.doctor_email, 'doctor@lifelink.org') AS doctor_email,
            COALESCE(d.license_number, l.doctor_license, 'MCI-VERIFIED') AS doctor_license,
            COALESCE(d.hospital, l.hospital, 'General Hospital') AS hospital,
            COALESCE(d.department, l.department, d.specialization, l.specialization, 'General Medicine') AS department,
            COALESCE(d.specialization, l.specialization, d.department, 'Specialist') AS specialization,
            COALESCE(d.qualifications, l.qualifications, 'MBBS, MD') AS qualifications,
            COALESCE(d.experience_years, l.experience_years, '8 Years') AS experience_years,
            COALESCE(d.phone, l.phone, '+1 (555) 000-0000') AS phone,
            COALESCE(d.avatar_url, l.avatar_url, '/doctor_consultation.jpg') AS avatar_url,
            COALESCE(d.bio, 'Certified medical professional practicing under approved medical council standards.') AS bio,
            COALESCE(l.access_reason, 'Emergency clinical records lookup & review') AS access_reason,
            l.accessed_at
        FROM access_logs l
        LEFT JOIN doctors d ON l.doctor_id = d.id
        WHERE l.health_id = ?
        ORDER BY l.accessed_at DESC
    `).all(user.health_id);

    res.send(logs);
});

app.post('/api/access-log/offline-sync', checkDoctorAuth, async (req, res) => {
    const { logs } = req.body;
    if (!Array.isArray(logs) || logs.length === 0) {
        return res.status(400).send({ message: 'Valid logs array is required.' });
    }

    const db = getDb();
    const insertStmt = db.prepare(`
        INSERT INTO access_logs (
            health_id, doctor_id, doctor_name, doctor_email, doctor_license, accessed_at
        ) VALUES (?, ?, ?, ?, ?, ?)
    `);

    let insertedCount = 0;
    for (const log of logs) {
        if (log && log.healthId) {
            await insertStmt.run(
                log.healthId.trim().toUpperCase(),
                req.doctor.id,
                req.doctor.name,
                req.doctor.email,
                req.doctor.license_number,
                log.accessedAt || new Date().toISOString()
            );
            insertedCount++;
        }
    }

    res.send({ success: true, count: insertedCount });
});

async function startServer() {
    try {
        await initDatabase();
        await seedDoctorProfilesAndLogs(getDb());

        const server = app.listen(PORT, () => {
            console.log('\nLife Link backend is running!');
            console.log(`Listening on port ${PORT}`);
            console.log('\nAvailable API routes:');
            console.log('  POST   /api/register');
            console.log('  POST   /api/login');
            console.log('  POST   /api/doctors/register');
            console.log('  POST   /api/doctors/login');
            console.log('  GET    /api/profile             (patient login required)');
            console.log('  POST   /api/profile             (patient login required)');
            console.log('  GET    /api/doctor/patient/:id  (verified doctor login required)');
            console.log('  GET    /api/access-log          (patient login required)\n');
        });

        server.on('error', (error) => {
            if (error.code === 'EADDRINUSE') {
                console.error(`Port ${PORT} is already in use. Stop the other process or change PORT before restarting Life Link.`);
                process.exit(1);
            }

            console.error('Server failed to start:', error);
            process.exit(1);
        });
    } catch (err) {
        console.error('Fatal initialization error:', err);
        process.exit(1);
    }
}

startServer();
