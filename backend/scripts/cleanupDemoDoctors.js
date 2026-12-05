const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { initDatabase, getDb } = require('../database');

const DEMO_DOCTOR_EMAILS = [
    'dr.sarah.johnson@metrohealth.org',
    'dr.chingming.yu@apexortho.com',
    'dr.elena.rostova@stjudeneuro.org',
    'dr.rajesh.sharma@apollocare.org'
];

const DEMO_DOCTOR_LICENSES = [
    'MED-CARD-782104',
    'MED-ORTH-491022',
    'MED-NEUR-630291',
    'MED-EMER-551098'
];

async function runCleanup() {
    await initDatabase();
    const db = getDb();

    let logsDeleted = 0;
    let sessionsDeleted = 0;
    let doctorsDeleted = 0;

    for (let i = 0; i < DEMO_DOCTOR_EMAILS.length; i += 1) {
        const email = DEMO_DOCTOR_EMAILS[i];
        const license = DEMO_DOCTOR_LICENSES[i];

        const doc = await db
            .prepare('SELECT id FROM doctors WHERE email = ? OR license_number = ?')
            .get(email, license);

        const logRes = await db
            .prepare('DELETE FROM access_logs WHERE doctor_license = ? OR doctor_email = ?')
            .run(license, email);
        logsDeleted += logRes.changes || 0;

        if (doc) {
            const sessRes = await db
                .prepare('DELETE FROM doctor_patient_sessions WHERE doctor_id = ?')
                .run(doc.id);
            sessionsDeleted += sessRes.changes || 0;

            const docRes = await db
                .prepare('DELETE FROM doctors WHERE id = ?')
                .run(doc.id);
            doctorsDeleted += docRes.changes || 0;
        }
    }

    console.log(JSON.stringify({
        cleaned: true,
        doctorsDeleted,
        accessLogsDeleted: logsDeleted,
        sessionsDeleted
    }, null, 2));
}

runCleanup()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('Cleanup failed:', err.message);
        process.exit(1);
    });
