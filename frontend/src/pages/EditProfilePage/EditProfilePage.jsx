import { useEffect, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import api from '../../api';
import {
    saveEmergencyCardOffline,
    getEmergencyCardOffline,
    savePendingProfileUpdate
} from '../../utils/offlineStorage';
import { consumePendingAuthRedirect, getPendingAuthRedirect } from '../../utils/authRedirect';
import { BackButton } from '../../components/BackButton/BackButton';
import './EditProfilePage.css';

const DEFAULT_WELLNESS = {
    heightCm: '',
    weightKg: '',
    city: '',
    sleepHours: '',
    exerciseDays: '',
    hydrationLiters: '',
    dietQuality: '',
    smokingAlcohol: '',
    stressLevel: '',
    bloodPressure: '',
    bloodSugar: '',
    restingHeartRate: '',
    lastCheckupMonths: ''
};

function computeBmiPreview(heightCm, weightKg) {
    const h = parseFloat(heightCm);
    const w = parseFloat(weightKg);
    if (!Number.isFinite(h) || !Number.isFinite(w) || h <= 0 || w <= 0) return null;
    const bmi = w / Math.pow(h / 100, 2);
    return Number.isFinite(bmi) ? bmi.toFixed(1) : null;
}

function readFilesAsDataUrls(fileList) {
    return Promise.all(
        Array.from(fileList).map(
            (file) =>
                new Promise((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(reader.result);
                    reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
                    reader.readAsDataURL(file);
                })
        )
    );
}

function UploadPreviewGrid({ items, title, onRemove }) {
    if (!items.length) {
        return null;
    }

    return (
        <div className="upload-preview-block">
            <p className="upload-preview-title">{title}</p>
            <div className="upload-preview-grid">
                {items.map((item, index) => (
                    <div key={`${title}-${index}`} className="upload-preview-card">
                        <img src={item} alt={`${title} ${index + 1}`} className="upload-preview-image" loading="lazy" />
                        <button type="button" className="upload-remove-btn" onClick={() => onRemove(index)}>
                            Remove
                        </button>
                    </div>
                ))}
            </div>
        </div>
    );
}

export function EditProfilePage({ user, token, logout }) {
    const [searchParams] = useSearchParams();
    const isOnboarding = searchParams.get('onboarding') === 'true';
    const redirectParam = searchParams.get('redirect');
    const pendingRedirect = getPendingAuthRedirect(redirectParam);
    const finishOnboarding = () => {
        const dest = consumePendingAuthRedirect(redirectParam) || '/dashboard';
        navigate(dest, { replace: true });
    };

    const [fullName, setFullName] = useState(user?.name || '');
    const [dateOfBirth, setDateOfBirth] = useState('');
    const [bloodGroup, setBloodGroup] = useState('');
    const [allergies, setAllergies] = useState('');
    const [chronicConditions, setChronicConditions] = useState('');
    const [currentMedications, setCurrentMedications] = useState('');
    const [previousSurgeries, setPreviousSurgeries] = useState('');
    const [previousPrescriptions, setPreviousPrescriptions] = useState('');
    const [emergencyContactName, setEmergencyContactName] = useState('');
    const [emergencyContactPhone, setEmergencyContactPhone] = useState('');
    const [organDonorStatus, setOrganDonorStatus] = useState('Not specified');
    const [documentLinks, setDocumentLinks] = useState('');
    const [documentImages, setDocumentImages] = useState([]);
    const [medicationImages, setMedicationImages] = useState([]);
    const [wellness, setWellness] = useState(DEFAULT_WELLNESS);

    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState('');
    const [success, setSuccess] = useState('');

    const navigate = useNavigate();

    if (!user || !token) {
        return <Navigate to="/" replace />;
    }

    const updateWellness = (field, value) => {
        setWellness((prev) => ({ ...prev, [field]: value }));
    };

    const populateForm = (profile) => {
        if (!profile) return;
        setFullName(profile.full_name || profile.fullName || user?.name || '');
        setDateOfBirth(profile.date_of_birth || profile.dateOfBirth || '');
        setBloodGroup(profile.blood_group || profile.bloodGroup || '');
        setAllergies(profile.allergies || '');
        setChronicConditions(profile.chronic_conditions || profile.chronicConditions || '');
        setCurrentMedications(profile.current_medications || profile.currentMedications || '');
        setPreviousSurgeries(profile.previous_surgeries || profile.previousSurgeries || '');
        setPreviousPrescriptions(profile.previous_prescriptions || profile.previousPrescriptions || '');
        setEmergencyContactName(profile.emergency_contact_name || profile.emergencyContactName || '');
        setEmergencyContactPhone(profile.emergency_contact_phone || profile.emergencyContactPhone || '');
        setOrganDonorStatus(profile.organ_donor_status || profile.organDonorStatus || 'Not specified');
        setDocumentLinks(profile.medical_file_links?.join('\n') || profile.medical_files || profile.documentLinks || '');
        setDocumentImages(profile.document_images || profile.documentImages || []);
        setMedicationImages(profile.medication_images || profile.medicationImages || []);
        setWellness({
            heightCm: profile.height_cm || profile.heightCm || '',
            weightKg: profile.weight_kg || profile.weightKg || '',
            city: profile.city || '',
            sleepHours: profile.sleep_hours || profile.sleepHours || '',
            exerciseDays: profile.exercise_days || profile.exerciseDays || '',
            hydrationLiters: profile.hydration_liters || profile.hydrationLiters || '',
            dietQuality: profile.diet_quality || profile.dietQuality || '',
            smokingAlcohol: profile.smoking_alcohol || profile.smokingAlcohol || '',
            stressLevel: profile.stress_level || profile.stressLevel || '',
            bloodPressure: profile.blood_pressure || profile.bloodPressure || '',
            bloodSugar: profile.blood_sugar || profile.bloodSugar || '',
            restingHeartRate: profile.resting_heart_rate || profile.restingHeartRate || '',
            lastCheckupMonths: profile.last_checkup_months || profile.lastCheckupMonths || ''
        });
    };

    useEffect(() => {
        const loadProfile = async () => {
            try {
                const response = await api.get('/api/profile', {
                    headers: { Authorization: `Bearer ${token}` }
                });

                const profile = response.data.profile;
                if (profile) {
                    populateForm(profile);
                    saveEmergencyCardOffline(profile, user);
                }
            } catch (requestError) {
                if (requestError.response?.status === 401) {
                    logout();
                    navigate('/login');
                    return;
                }
                // Try prefilling from offline cache
                const cached = getEmergencyCardOffline();
                if (cached && cached.profile) {
                    populateForm(cached.profile);
                }
            }

            setLoading(false);
        };

        loadProfile();
    }, [logout, navigate, token, user]);

    const [uploadingImages, setUploadingImages] = useState(false);

    const uploadSingleFile = async (dataUrl, folder) => {
        try {
            const response = await api.post('/api/upload-image', {
                image: dataUrl,
                folder
            }, {
                headers: { Authorization: `Bearer ${token}` }
            });
            return response.data.url;
        } catch (err) {
            if (err.response?.status === 401 || err.response?.status === 413) {
                throw err;
            }
            return dataUrl;
        }
    };

    const handleDocumentUpload = async (event, type) => {
        if (!event.target.files?.length) return;

        const maxBytes = 7 * 1024 * 1024;
        const selectedFiles = Array.from(event.target.files);
        const oversized = selectedFiles.find((file) => file.size > maxBytes);
        if (oversized) {
            setError(`"${oversized.name}" exceeds the 7 MB image limit. Please choose a smaller image.`);
            event.target.value = '';
            return;
        }

        const targetFolder = type === 'documents' ? 'lifelink_medical_docs' : 'lifelink_medication_photos';
        setUploadingImages(true);
        setError('');

        try {
            const dataUrls = await readFilesAsDataUrls(selectedFiles);
            const uploadedUrls = await Promise.all(
                dataUrls.map((url) => uploadSingleFile(url, targetFolder))
            );

            if (type === 'documents') {
                setDocumentImages((current) => [...current, ...uploadedUrls]);
            } else {
                setMedicationImages((current) => [...current, ...uploadedUrls]);
            }

            event.target.value = '';
        } catch (uploadErr) {
            if (uploadErr.response?.status === 401) {
                logout();
                navigate('/login');
                return;
            }
            setError(uploadErr.response?.data?.message || 'One of the selected images could not be uploaded. Please try again.');
        } finally {
            setUploadingImages(false);
        }
    };

    const removeDocumentImage = (index) => {
        setDocumentImages((current) => current.filter((_, itemIndex) => itemIndex !== index));
    };

    const removeMedicationImage = (index) => {
        setMedicationImages((current) => current.filter((_, itemIndex) => itemIndex !== index));
    };

    const handleSave = async () => {
        setSaving(true);
        setError('');
        setSuccess('');

        const profileData = {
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
            documentImages,
            medicationImages,
            ...wellness
        };

        // Always save to offline device emergency card immediately
        saveEmergencyCardOffline(profileData, user);

        if (!navigator.onLine) {
            // Queue offline update for cloud sync when connection returns
            savePendingProfileUpdate(profileData);
            setSuccess('Saved offline! Profile updated on this device and queued to sync with cloud once reconnected.');
            window.scrollTo({ top: 0, behavior: 'smooth' });
            setSaving(false);
            setTimeout(() => {
                finishOnboarding();
            }, 1800);
            return;
        }

        try {
            const saveRes = await api.post('/api/profile', profileData, {
                headers: { Authorization: `Bearer ${token}` }
            });

            if (Array.isArray(saveRes.data?.documentImages) || Array.isArray(saveRes.data?.medicationImages)) {
                saveEmergencyCardOffline({
                    ...profileData,
                    documentImages: saveRes.data.documentImages ?? profileData.documentImages,
                    medicationImages: saveRes.data.medicationImages ?? profileData.medicationImages
                }, user);
            }

            setSuccess('Health profile saved and synchronized with cloud successfully!');
            window.scrollTo({ top: 0, behavior: 'smooth' });

            setTimeout(() => {
                finishOnboarding();
            }, 1500);
        } catch (requestError) {
            // Fallback to offline queue if network drops mid-save
            savePendingProfileUpdate(profileData);
            setSuccess('Saved offline! Server was unreachable, changes queued to sync automatically.');
            window.scrollTo({ top: 0, behavior: 'smooth' });
            setTimeout(() => {
                finishOnboarding();
            }, 1800);
        }

        setSaving(false);
    };

    if (loading) {
        return <div className="loading-text">Loading your profile...</div>;
    }

    const bmiPreview = computeBmiPreview(wellness.heightCm, wellness.weightKg);

    return (
        <div className="edit-profile-page">
            <nav className="dashboard-nav">
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    {!isOnboarding && <BackButton fallbackTo="/dashboard" />}
                    <Link to="/dashboard" className="nav-logo-text">
                        <img src="/logo_cross.png" alt="Life Link Logo" style={{ width: '28px', height: '28px', objectFit: 'contain', verticalAlign: 'middle', marginRight: '8px' }} />
                        <span>Life Link</span>
                    </Link>
                </div>
                <div className="nav-right">
                    {isOnboarding ? (
                        <button type="button" className="nav-skip-btn" onClick={finishOnboarding}>
                            Skip &amp; Fill Later
                        </button>
                    ) : (
                        <Link to="/dashboard" className="nav-link">Back to Dashboard</Link>
                    )}
                </div>
            </nav>

            <div className="edit-profile-content">
                {isOnboarding && (
                    <div className="onboarding-banner">
                        <div className="onboarding-banner-text">
                            <span className="onboarding-step-pill">Step 2 of 2 • Optional Setup</span>
                            <h2>Welcome to Life-Link! Your Health ID is <strong>{user.healthId}</strong></h2>
                            <p>
                                Fill in any medical history, body vitals, city, or lifestyle habits you want stored on your account (used by AI chat, emergency triage, and Health Rooms). You can skip now and complete or edit anytime.
                            </p>
                        </div>
                        <button
                            type="button"
                            className="btn-secondary skip-onboarding-btn"
                            onClick={finishOnboarding}
                        >
                            {pendingRedirect ? 'Skip & Join Health Room →' : 'Skip & Fill Later →'}
                        </button>
                    </div>
                )}

                <div className="edit-profile-header">
                    <h1>{isOnboarding ? 'Complete Your Health & Lifestyle Profile' : 'Your Health Profile'}</h1>
                    <p>Keep your encrypted profile current with health details, vitals, daily habits, document photos, and medicine images.</p>
                </div>

                {error && <div className="error-message">{error}</div>}
                {success && <div className="success-message">{success}</div>}

                <div className="profile-form">
                    <div className="form-section">
                        <h2 className="section-title">Personal Information</h2>

                        <div className="form-row-2">
                            <div className="form-group">
                                <label>Full Name</label>
                                <input type="text" className="form-input" value={fullName} onChange={(event) => setFullName(event.target.value)} />
                            </div>
                            <div className="form-group">
                                <label>Date of Birth</label>
                                <input type="date" className="form-input" value={dateOfBirth} onChange={(event) => setDateOfBirth(event.target.value)} />
                            </div>
                        </div>

                        <div className="form-row-2">
                            <div className="form-group">
                                <label>Blood Group</label>
                                <select className="form-input" value={bloodGroup} onChange={(event) => setBloodGroup(event.target.value)}>
                                    <option value="">-- Select Blood Group --</option>
                                    <option value="A+">A+</option>
                                    <option value="A-">A-</option>
                                    <option value="B+">B+</option>
                                    <option value="B-">B-</option>
                                    <option value="O+">O+</option>
                                    <option value="O-">O-</option>
                                    <option value="AB+">AB+</option>
                                    <option value="AB-">AB-</option>
                                    <option value="Unknown">Unknown</option>
                                </select>
                            </div>
                            <div className="form-group">
                                <label>Organ Donor Status</label>
                                <select className="form-input" value={organDonorStatus} onChange={(event) => setOrganDonorStatus(event.target.value)}>
                                    <option value="Not specified">Not specified</option>
                                    <option value="Yes">Yes — I am an organ donor</option>
                                    <option value="No">No — I am not an organ donor</option>
                                </select>
                            </div>
                        </div>
                    </div>

                    <div className="form-section">
                        <h2 className="section-title">Medical Information</h2>

                        <div className="form-group">
                            <label>Google Drive / Cloud Report Links <span className="field-hint">(one per line)</span></label>
                            <textarea
                                className="form-input form-textarea"
                                placeholder={`Recent ECG: https://drive.google.com/...${'\n'}Prescription scan: https://drive.google.com/...`}
                                value={documentLinks}
                                onChange={(event) => setDocumentLinks(event.target.value)}
                            />
                        </div>

                        <div className="form-group">
                            <label>Upload Medical Document Photos <span className="field-hint">(reports, scans, prescriptions)</span></label>
                            <input type="file" accept="image/*" multiple className="form-input file-input" onChange={(event) => handleDocumentUpload(event, 'documents')} />
                        </div>

                        <UploadPreviewGrid items={documentImages} title="Medical document uploads" onRemove={removeDocumentImage} />

                        <div className="form-group">
                            <label>Upload Medication Photos <span className="field-hint">(medicine strips, labels, bottles)</span></label>
                            <input type="file" accept="image/*" multiple className="form-input file-input" onChange={(event) => handleDocumentUpload(event, 'medications')} />
                        </div>

                        <UploadPreviewGrid items={medicationImages} title="Medication image uploads" onRemove={removeMedicationImage} />

                        <div className="form-group">
                            <label>Allergies <span className="field-hint">(drug or food)</span></label>
                            <textarea className="form-input form-textarea" value={allergies} onChange={(event) => setAllergies(event.target.value)} />
                        </div>

                        <div className="form-group">
                            <label>Chronic Conditions</label>
                            <textarea className="form-input form-textarea" value={chronicConditions} onChange={(event) => setChronicConditions(event.target.value)} />
                        </div>

                        <div className="form-group">
                            <label>Current Medications</label>
                            <textarea className="form-input form-textarea" value={currentMedications} onChange={(event) => setCurrentMedications(event.target.value)} />
                        </div>

                        <div className="form-group">
                            <label>Previous Surgeries</label>
                            <textarea className="form-input form-textarea" value={previousSurgeries} onChange={(event) => setPreviousSurgeries(event.target.value)} />
                        </div>

                        <div className="form-group">
                            <label>Previous Prescriptions / Medical History</label>
                            <textarea className="form-input form-textarea" value={previousPrescriptions} onChange={(event) => setPreviousPrescriptions(event.target.value)} />
                        </div>
                    </div>

                    <div className="form-section">
                        <h2 className="section-title">Body Metrics, Vitals &amp; Location</h2>
                        <p className="section-description">Optional measurements used for preventive insights, city AQI context, and Health Room scoring.</p>

                        <div className="form-row-2">
                            <div className="form-group">
                                <label>Height (cm) <span className="field-hint">(optional)</span></label>
                                <input type="number" min="50" max="260" step="0.5" placeholder="e.g. 172" className="form-input" value={wellness.heightCm} onChange={(event) => updateWellness('heightCm', event.target.value)} />
                            </div>
                            <div className="form-group">
                                <label>Weight (kg) {bmiPreview && <span className="bmi-preview-pill">BMI: {bmiPreview}</span>}</label>
                                <input type="number" min="10" max="350" step="0.5" placeholder="e.g. 68" className="form-input" value={wellness.weightKg} onChange={(event) => updateWellness('weightKg', event.target.value)} />
                            </div>
                        </div>

                        <div className="form-row-2">
                            <div className="form-group">
                                <label>City / Place You Live <span className="field-hint">(for live air quality AQI)</span></label>
                                <input type="text" placeholder="e.g. Delhi, Mumbai, New York" className="form-input" value={wellness.city} onChange={(event) => updateWellness('city', event.target.value)} />
                            </div>
                            <div className="form-group">
                                <label>Resting Heart Rate (BPM) <span className="field-hint">(optional)</span></label>
                                <input type="number" min="30" max="200" placeholder="e.g. 72" className="form-input" value={wellness.restingHeartRate} onChange={(event) => updateWellness('restingHeartRate', event.target.value)} />
                            </div>
                        </div>

                        <div className="form-row-2">
                            <div className="form-group">
                                <label>Blood Pressure (mmHg) <span className="field-hint">(optional)</span></label>
                                <input type="text" placeholder="e.g. 120/80" className="form-input" value={wellness.bloodPressure} onChange={(event) => updateWellness('bloodPressure', event.target.value)} />
                            </div>
                            <div className="form-group">
                                <label>Blood Sugar / HbA1c <span className="field-hint">(optional)</span></label>
                                <input type="text" placeholder="e.g. 92 mg/dL or 5.4%" className="form-input" value={wellness.bloodSugar} onChange={(event) => updateWellness('bloodSugar', event.target.value)} />
                            </div>
                        </div>

                        <div className="form-group">
                            <label>Last Preventive Health Checkup <span className="field-hint">(months ago, optional)</span></label>
                            <select className="form-input" value={wellness.lastCheckupMonths} onChange={(event) => updateWellness('lastCheckupMonths', event.target.value)}>
                                <option value="">-- Prefer not to say / Not set --</option>
                                <option value="3">Within last 3 months</option>
                                <option value="6">Within last 6 months</option>
                                <option value="12">Within last 12 months</option>
                                <option value="24">1–2 years ago</option>
                                <option value="36">Over 2 years ago</option>
                            </select>
                        </div>
                    </div>

                    <div className="form-section">
                        <h2 className="section-title">Lifestyle &amp; Daily Wellness Habits</h2>
                        <p className="section-description">Voluntary everyday habits encrypted in your profile.</p>

                        <div className="form-row-2">
                            <div className="form-group">
                                <label>Average Sleep (hours/night)</label>
                                <input type="number" min="1" max="16" step="0.5" placeholder="e.g. 7.5" className="form-input" value={wellness.sleepHours} onChange={(event) => updateWellness('sleepHours', event.target.value)} />
                            </div>
                            <div className="form-group">
                                <label>Exercise Frequency (days/week)</label>
                                <input type="number" min="0" max="7" step="1" placeholder="e.g. 4" className="form-input" value={wellness.exerciseDays} onChange={(event) => updateWellness('exerciseDays', event.target.value)} />
                            </div>
                        </div>

                        <div className="form-row-2">
                            <div className="form-group">
                                <label>Daily Hydration (liters/day)</label>
                                <input type="number" min="0" max="10" step="0.25" placeholder="e.g. 2.5" className="form-input" value={wellness.hydrationLiters} onChange={(event) => updateWellness('hydrationLiters', event.target.value)} />
                            </div>
                            <div className="form-group">
                                <label>Diet Quality</label>
                                <select className="form-input" value={wellness.dietQuality} onChange={(event) => updateWellness('dietQuality', event.target.value)}>
                                    <option value="">-- Select Diet Quality --</option>
                                    <option value="Balanced / Whole Foods">Balanced / Whole Foods</option>
                                    <option value="Mostly Home-Cooked">Mostly Home-Cooked</option>
                                    <option value="Mixed (Moderate Processed)">Mixed (Moderate Processed)</option>
                                    <option value="Frequent Junk / High Sugar">Frequent Junk / High Sugar</option>
                                </select>
                            </div>
                        </div>

                        <div className="form-row-2">
                            <div className="form-group">
                                <label>Smoking / Alcohol Habits</label>
                                <select className="form-input" value={wellness.smokingAlcohol} onChange={(event) => updateWellness('smokingAlcohol', event.target.value)}>
                                    <option value="">-- Select Status --</option>
                                    <option value="None (No smoking or alcohol)">None (No smoking or alcohol)</option>
                                    <option value="Occasional alcohol only">Occasional alcohol only</option>
                                    <option value="Former smoker / rare alcohol">Former smoker / rare alcohol</option>
                                    <option value="Regular alcohol or light smoker">Regular alcohol or light smoker</option>
                                    <option value="Regular smoker">Regular smoker</option>
                                </select>
                            </div>
                            <div className="form-group">
                                <label>Stress &amp; Mental Well-being</label>
                                <select className="form-input" value={wellness.stressLevel} onChange={(event) => updateWellness('stressLevel', event.target.value)}>
                                    <option value="">-- Select Stress Level --</option>
                                    <option value="Low (Calm & rested)">Low (Calm &amp; rested)</option>
                                    <option value="Moderate (Manageable)">Moderate (Manageable)</option>
                                    <option value="Elevated (Often stressed)">Elevated (Often stressed)</option>
                                    <option value="High (Burnout / anxious)">High (Burnout / anxious)</option>
                                </select>
                            </div>
                        </div>
                    </div>

                    <div className="form-section">
                        <h2 className="section-title">Emergency Contact</h2>
                        <p className="section-description">Who should doctors call if you are unconscious or unable to speak?</p>

                        <div className="form-row-2">
                            <div className="form-group">
                                <label>Contact Name</label>
                                <input type="text" className="form-input" value={emergencyContactName} onChange={(event) => setEmergencyContactName(event.target.value)} />
                            </div>
                            <div className="form-group">
                                <label>Contact Phone Number</label>
                                <input type="tel" className="form-input" value={emergencyContactPhone} onChange={(event) => setEmergencyContactPhone(event.target.value)} />
                            </div>
                        </div>
                    </div>

                    <div className="form-actions">
                        <button className="btn-primary save-btn" onClick={handleSave} disabled={saving}>
                            {saving ? 'Saving...' : isOnboarding ? 'Save & Continue to Dashboard' : 'Save Health Profile'}
                        </button>
                        {isOnboarding ? (
                            <button type="button" className="btn-secondary cancel-btn" onClick={finishOnboarding}>
                                {pendingRedirect ? 'Skip & Join Health Room' : 'Skip & Fill Later'}
                            </button>
                        ) : (
                            <Link to="/dashboard" className="btn-secondary cancel-btn">Cancel</Link>
                        )}
                    </div>
                </div>
            </div>
        </div>
    );
}
