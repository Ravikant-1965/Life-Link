const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const { initDatabase, getDb } = require('../database');
const { encryptText, decryptText } = require('../cryptoUtils');

const ENCRYPTED_PROFILE_COLUMNS = [
    'full_name',
    'date_of_birth',
    'blood_group',
    'allergies',
    'chronic_conditions',
    'current_medications',
    'previous_surgeries',
    'previous_prescriptions',
    'emergency_contact_name',
    'emergency_contact_phone',
    'organ_donor_status',
    'chief_complaint',
    'previous_treatments',
    'lab_results',
    'kidney_liver_function',
    'pregnancy_status',
    'family_history',
    'substance_use',
    'mental_health_status',
    'height_cm',
    'weight_kg',
    'city',
    'sleep_hours',
    'exercise_days',
    'hydration_liters',
    'diet_quality',
    'smoking_alcohol',
    'stress_level',
    'blood_pressure',
    'blood_sugar',
    'resting_heart_rate',
    'last_checkup_months'
];

async function runMigration() {
    const oldSecret = (process.env.OLD_ENCRYPTION_KEY || '').trim();
    const newSecret = (process.env.ENCRYPTION_KEY || '').trim();

    if (!oldSecret) {
        throw new Error('Pass OLD_ENCRYPTION_KEY in the command environment to decrypt existing records.');
    }
    if (!newSecret) {
        throw new Error('Set ENCRYPTION_KEY in backend/.env first so records can be re-encrypted with your new key.');
    }
    if (oldSecret === newSecret) {
        console.log('OLD_ENCRYPTION_KEY and ENCRYPTION_KEY are identical; nothing to rotate.');
        return;
    }

    await initDatabase();
    const db = getDb();

    const profiles = await db.prepare('SELECT * FROM profiles').all();
    let profilesUpdated = 0;

    for (const row of profiles) {
        const updates = [];
        const params = [];

        for (const col of ENCRYPTED_PROFILE_COLUMNS) {
            const val = row[col];
            if (typeof val === 'string' && val.startsWith('enc:v1:')) {
                const plaintext = decryptText(val, oldSecret);
                if (plaintext === val) {
                    throw new Error(`Failed to decrypt profile id=${row.id} column=${col} using OLD_ENCRYPTION_KEY.`);
                }
                updates.push(`${col} = ?`);
                params.push(encryptText(plaintext, newSecret));
            }
        }

        if (updates.length > 0) {
            params.push(row.id);
            await db.prepare(`UPDATE profiles SET ${updates.join(', ')} WHERE id = ?`).run(...params);
            profilesUpdated += 1;
        }
    }

    console.log(JSON.stringify({
        migrated: true,
        totalProfilesScanned: profiles.length,
        profilesUpdated
    }, null, 2));
}

runMigration()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error('Encryption key migration failed:', err.message);
        process.exit(1);
    });
