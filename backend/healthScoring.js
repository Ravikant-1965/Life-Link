/**
 * healthScoring.js — Hybrid Mathematical + Live AQI + LLM Evaluation Engine
 *
 * Design principles:
 * - Evaluates strictly from voluntarily provided profile data & uploaded documents.
 * - Missing optional fields score 0 for that slot (fairly rewarding profile completeness).
 * - Allergies & blood types are NEVER penalized; documenting them earns emergency safety credit.
 * - Live city average AQI is fetched free via Open-Meteo Geocoding + Air Quality APIs.
 * - LLM (Gemini Flash Lite primary, Groq backup) reviews qualitative notes & uploaded PDF excerpts
 *   with a bounded adjustment (-3 to +3) plus personalized private insights.
 */

const GEMINI_SCORING_MODELS = ['gemini-flash-lite-latest', 'gemini-flash-latest'];

function roundScore(num) {
    return Math.round(num * 10) / 10;
}

function clamp(val, min, max) {
    return Math.min(max, Math.max(min, val));
}

function parseFirstNumber(raw) {
    if (raw === null || raw === undefined || raw === '') return null;
    const match = String(raw).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
    if (!match) return null;
    const num = parseFloat(match[0]);
    return Number.isFinite(num) ? num : null;
}

function computeAgeYears(dateOfBirth, fallbackAge) {
    if (typeof dateOfBirth === 'string' && dateOfBirth.trim()) {
        const dob = new Date(dateOfBirth.trim());
        if (!Number.isNaN(dob.getTime())) {
            const now = new Date();
            let age = now.getFullYear() - dob.getFullYear();
            const monthDiff = now.getMonth() - dob.getMonth();
            if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < dob.getDate())) {
                age -= 1;
            }
            if (age >= 0 && age <= 125) return age;
        }
    }
    const parsed = parseFirstNumber(fallbackAge);
    return parsed !== null && parsed >= 0 && parsed <= 125 ? Math.round(parsed) : null;
}

function computeBmi(heightCmRaw, weightKgRaw) {
    const h = parseFirstNumber(heightCmRaw);
    const w = parseFirstNumber(weightKgRaw);
    if (!h || !w || h < 50 || h > 260 || w < 10 || w > 350) return null;
    const bmi = w / Math.pow(h / 100, 2);
    return Number.isFinite(bmi) ? roundScore(bmi) : null;
}

function parseBloodPressure(rawBp) {
    if (typeof rawBp !== 'string' || !rawBp.trim()) return null;
    const match = rawBp.trim().match(/(\d{2,3})\s*[/\\-]\s*(\d{2,3})/);
    if (!match) return null;
    const systolic = parseInt(match[1], 10);
    const diastolic = parseInt(match[2], 10);
    if (systolic < 50 || systolic > 260 || diastolic < 30 || diastolic > 160) return null;
    return { systolic, diastolic };
}

function parseBloodSugar(rawSugar) {
    if (typeof rawSugar !== 'string' || !rawSugar.trim()) return null;
    const text = rawSugar.toLowerCase();
    const num = parseFirstNumber(text);
    if (num === null || num <= 0) return null;
    // Detect HbA1c percentage (e.g. "5.4%" or value <= 16 with "a1c" or "%")
    if (text.includes('%') || text.includes('a1c') || (num >= 3 && num <= 15)) {
        return { kind: 'hba1c', value: num };
    }
    return { kind: 'mg_dl', value: num };
}

function classifyAqi(aqi) {
    if (aqi <= 50) return 'Good';
    if (aqi <= 100) return 'Moderate';
    if (aqi <= 150) return 'Unhealthy for Sensitive Groups';
    if (aqi <= 200) return 'Unhealthy';
    if (aqi <= 300) return 'Very Unhealthy';
    return 'Hazardous';
}

/**
 * Fetches live 24h average & current US AQI for a city using Open-Meteo's free keyless APIs.
 */
async function fetchCityAverageAqi(cityRaw) {
    const city = typeof cityRaw === 'string' ? cityRaw.trim() : '';
    if (!city) return null;

    try {
        const geoRes = await fetch(
            `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`,
            { signal: AbortSignal.timeout(4000) }
        );
        if (!geoRes.ok) return null;
        const geoData = await geoRes.json();
        const place = geoData?.results?.[0];
        if (!place || !Number.isFinite(place.latitude) || !Number.isFinite(place.longitude)) {
            return null;
        }

        const aqRes = await fetch(
            `https://air-quality-api.open-meteo.com/v1/air-quality?latitude=${place.latitude}&longitude=${place.longitude}&hourly=us_aqi&forecast_days=1`,
            { signal: AbortSignal.timeout(4000) }
        );
        if (!aqRes.ok) return null;
        const aqData = await aqRes.json();
        const values = (aqData?.hourly?.us_aqi || []).filter((v) => typeof v === 'number' && Number.isFinite(v));
        if (!values.length) return null;

        const avg = Math.round(values.reduce((sum, v) => sum + v, 0) / values.length);
        const current = Math.round(values[0]);
        return {
            resolvedCity: place.name || city,
            country: place.country || '',
            averageAqi: avg,
            currentAqi: current,
            category: classifyAqi(avg),
            source: 'Open-Meteo Air Quality'
        };
    } catch (_err) {
        return null;
    }
}

function scoreDailyHabits(profile, missingFields) {
    const breakdown = [];
    let total = 0;

    // 1. Sleep (6 pts)
    const sleep = parseFirstNumber(profile?.sleep_hours);
    let sleepPts = 0;
    if (sleep === null) {
        missingFields.push('Average sleep hours');
    } else if (sleep >= 7 && sleep <= 9) {
        sleepPts = 6;
    } else if ((sleep >= 6 && sleep < 7) || (sleep > 9 && sleep <= 10)) {
        sleepPts = 4;
    } else {
        sleepPts = 2;
    }
    total += sleepPts;
    breakdown.push({ label: 'Sleep', score: sleepPts, max: 6, detail: sleep !== null ? `${sleep} hrs/night` : 'Not provided' });

    // 2. Exercise (7 pts)
    const exercise = parseFirstNumber(profile?.exercise_days);
    let exercisePts = 0;
    if (exercise === null) {
        missingFields.push('Exercise days/week');
    } else if (exercise >= 4) {
        exercisePts = 7;
    } else if (exercise >= 2) {
        exercisePts = 5;
    } else if (exercise >= 1) {
        exercisePts = 3;
    } else {
        exercisePts = 1;
    }
    total += exercisePts;
    breakdown.push({ label: 'Exercise', score: exercisePts, max: 7, detail: exercise !== null ? `${exercise} days/wk` : 'Not provided' });

    // 3. Hydration (5 pts)
    const hydration = parseFirstNumber(profile?.hydration_liters);
    let hydrationPts = 0;
    if (hydration === null) {
        missingFields.push('Daily hydration');
    } else if (hydration >= 2.2) {
        hydrationPts = 5;
    } else if (hydration >= 1.5) {
        hydrationPts = 3.5;
    } else {
        hydrationPts = 1.5;
    }
    total += hydrationPts;
    breakdown.push({ label: 'Hydration', score: hydrationPts, max: 5, detail: hydration !== null ? `${hydration} L/day` : 'Not provided' });

    // 4. Diet Quality (6 pts)
    const diet = (profile?.diet_quality || '').toLowerCase();
    let dietPts = 0;
    if (!diet) {
        missingFields.push('Diet quality');
    } else if (diet.includes('balanced') || diet.includes('whole')) {
        dietPts = 6;
    } else if (diet.includes('home')) {
        dietPts = 5;
    } else if (diet.includes('mixed')) {
        dietPts = 3;
    } else {
        dietPts = 1.5;
    }
    total += dietPts;
    breakdown.push({ label: 'Diet Quality', score: dietPts, max: 6, detail: profile?.diet_quality || 'Not provided' });

    // 5. Smoking / Alcohol (6 pts)
    const sub = (profile?.smoking_alcohol || profile?.substance_use || '').toLowerCase();
    let subPts = 0;
    if (!sub) {
        missingFields.push('Smoking / alcohol status');
    } else if (sub.includes('none')) {
        subPts = 6;
    } else if (sub.includes('occasional')) {
        subPts = 4.5;
    } else if (sub.includes('former')) {
        subPts = 4;
    } else if (sub.includes('light')) {
        subPts = 2;
    } else {
        subPts = 0.5;
    }
    total += subPts;
    breakdown.push({ label: 'Substance Habits', score: subPts, max: 6, detail: profile?.smoking_alcohol || profile?.substance_use || 'Not provided' });

    // 6. Stress & Mental Well-being (5 pts)
    const stress = (profile?.stress_level || profile?.mental_health_status || '').toLowerCase();
    let stressPts = 0;
    if (!stress) {
        missingFields.push('Stress & well-being');
    } else if (stress.includes('low')) {
        stressPts = 5;
    } else if (stress.includes('moderate')) {
        stressPts = 3.5;
    } else if (stress.includes('elevated')) {
        stressPts = 2;
    } else {
        stressPts = 1;
    }
    total += stressPts;
    breakdown.push({ label: 'Stress & Well-being', score: stressPts, max: 5, detail: profile?.stress_level || profile?.mental_health_status || 'Not provided' });

    return { score: roundScore(total), max: 35, items: breakdown };
}

function scoreClinicalVitals(profile, docs, ageYears, missingFields) {
    const breakdown = [];
    let total = 0;

    // 1. BMI (7 pts, age-normalized slightly for adults 65+)
    const bmi = computeBmi(profile?.height_cm, profile?.weight_kg);
    let bmiPts = 0;
    if (bmi === null) {
        missingFields.push('Height & weight (BMI)');
    } else {
        const minIdeal = ageYears && ageYears >= 65 ? 19.5 : 18.5;
        const maxIdeal = ageYears && ageYears >= 65 ? 27.0 : 24.9;
        if (bmi >= minIdeal && bmi <= maxIdeal) {
            bmiPts = 7;
        } else if ((bmi >= 17 && bmi < minIdeal) || (bmi > maxIdeal && bmi <= 29.9)) {
            bmiPts = 4.5;
        } else {
            bmiPts = 2.5;
        }
    }
    total += bmiPts;
    breakdown.push({ label: 'BMI', score: bmiPts, max: 7, detail: bmi !== null ? `${bmi} kg/m²` : 'Not provided' });

    // 2. Blood Pressure (6 pts)
    const bp = parseBloodPressure(profile?.blood_pressure);
    let bpPts = 0;
    if (!bp) {
        missingFields.push('Blood pressure');
    } else if (bp.systolic < 120 && bp.diastolic < 80) {
        bpPts = 6;
    } else if (bp.systolic <= 129 && bp.diastolic < 80) {
        bpPts = 4.5;
    } else if (bp.systolic <= 139 || bp.diastolic <= 89) {
        bpPts = 3;
    } else {
        bpPts = 1.5;
    }
    total += bpPts;
    breakdown.push({ label: 'Blood Pressure', score: bpPts, max: 6, detail: bp ? `${bp.systolic}/${bp.diastolic} mmHg` : 'Not provided' });

    // 3. Blood Sugar / HbA1c (6 pts)
    const sugar = parseBloodSugar(profile?.blood_sugar);
    let sugarPts = 0;
    if (!sugar) {
        missingFields.push('Blood sugar / HbA1c');
    } else if (sugar.kind === 'hba1c') {
        sugarPts = sugar.value < 5.7 ? 6 : sugar.value <= 6.4 ? 3.5 : 1.5;
    } else {
        sugarPts = sugar.value < 100 ? 6 : sugar.value <= 125 ? 3.5 : 1.5;
    }
    total += sugarPts;
    breakdown.push({ label: 'Blood Sugar', score: sugarPts, max: 6, detail: profile?.blood_sugar || 'Not provided' });

    // 4. Resting Heart Rate (4 pts)
    const rhr = parseFirstNumber(profile?.resting_heart_rate);
    let rhrPts = 0;
    if (rhr === null) {
        missingFields.push('Resting heart rate');
    } else if (rhr >= 50 && rhr <= 75) {
        rhrPts = 4;
    } else if ((rhr >= 45 && rhr < 50) || (rhr > 75 && rhr <= 85)) {
        rhrPts = 3;
    } else {
        rhrPts = 1.5;
    }
    total += rhrPts;
    breakdown.push({ label: 'Resting Heart Rate', score: rhrPts, max: 4, detail: rhr !== null ? `${rhr} BPM` : 'Not provided' });

    // 5. Preventive Checkup Recency (3 pts)
    const checkupMonths = parseFirstNumber(profile?.last_checkup_months);
    let checkupPts = 0;
    if (checkupMonths === null) {
        missingFields.push('Last preventive checkup');
    } else if (checkupMonths <= 6) {
        checkupPts = 3;
    } else if (checkupMonths <= 12) {
        checkupPts = 2.5;
    } else if (checkupMonths <= 24) {
        checkupPts = 1.5;
    } else {
        checkupPts = 0.5;
    }
    total += checkupPts;
    breakdown.push({ label: 'Preventive Checkup', score: checkupPts, max: 3, detail: checkupMonths !== null ? `Within ${checkupMonths} mo` : 'Not provided' });

    // 6. Clinical History & Disease Management (4 pts base; LLM refines +/-2 clamped 0..4)
    const condRaw = (profile?.chronic_conditions || '').trim();
    const condLower = condRaw.toLowerCase();
    const medsRaw = (profile?.current_medications || '').trim();
    let clinicalPts = 2; // Baseline when unstated
    if (!condRaw) {
        missingFields.push('Chronic conditions status');
        clinicalPts = 2;
    } else if (/^(none|no|nil|nill|healthy|no chronic)/i.test(condLower)) {
        clinicalPts = 4;
    } else {
        // Documented condition + active management / meds or uploaded lab reports
        const hasManagement = Boolean(medsRaw) || (Array.isArray(docs) && docs.length > 0);
        clinicalPts = hasManagement ? 2.5 : 1.5;
    }
    total += clinicalPts;
    breakdown.push({ label: 'Clinical Management', score: clinicalPts, max: 4, detail: condRaw || 'Not documented' });

    return { score: roundScore(total), max: 30, items: breakdown, bmi };
}

function scoreEnvironmentAndAge(profile, ageYears, aqiData, missingFields) {
    const breakdown = [];
    let total = 0;

    // 1. Age Factor (5 pts when documented — rewards transparency + normalizes expectations)
    const agePts = ageYears !== null ? 5 : 0;
    if (ageYears === null) {
        missingFields.push('Date of birth / age');
    }
    total += agePts;
    breakdown.push({ label: 'Age Baseline', score: agePts, max: 5, detail: ageYears !== null ? `${ageYears} yrs` : 'Not provided' });

    // 2. Live City Average AQI (10 pts)
    let aqiPts = 0;
    let aqiDetail = 'City not provided';
    if (profile?.city && String(profile.city).trim()) {
        if (aqiData && typeof aqiData.averageAqi === 'number') {
            const aqi = aqiData.averageAqi;
            if (aqi <= 50) aqiPts = 10;
            else if (aqi <= 100) aqiPts = 8;
            else if (aqi <= 150) aqiPts = 6;
            else if (aqi <= 200) aqiPts = 4.5;
            else aqiPts = 3;
            aqiDetail = `${aqiData.resolvedCity}: AQI ${aqi} (${aqiData.category})`;
        } else {
            aqiPts = 5;
            aqiDetail = `${profile.city} (Live AQI unavailable — neutral credit)`;
        }
    } else {
        missingFields.push('City (for live AQI)');
    }
    total += aqiPts;
    breakdown.push({ label: 'City Air Quality (AQI)', score: aqiPts, max: 10, detail: aqiDetail });

    return { score: roundScore(total), max: 15, items: breakdown };
}

function scoreEmergencyReadiness(profile, docs, missingFields) {
    const breakdown = [];
    let total = 0;

    // 1. Blood Group (4 pts — strictly neutral across blood types)
    const blood = (profile?.blood_group || '').trim();
    const bloodPts = blood && blood.toLowerCase() !== 'unknown' ? 4 : 0;
    if (!bloodPts) missingFields.push('Blood group');
    total += bloodPts;
    breakdown.push({ label: 'Blood Group Documented', score: bloodPts, max: 4, detail: blood || 'Not provided' });

    // 2. Allergies Safety Documentation (4 pts — having allergies NEVER penalizes!)
    const allergies = (profile?.allergies || '').trim();
    const allergyPts = allergies ? 4 : 0;
    if (!allergyPts) missingFields.push('Allergy status (enter "None" if none)');
    total += allergyPts;
    breakdown.push({ label: 'Allergy Safety Alert', score: allergyPts, max: 4, detail: allergies ? 'Documented safely' : 'Not documented' });

    // 3. Emergency Contact (4 pts)
    const hasName = Boolean((profile?.emergency_contact_name || '').trim());
    const hasPhone = Boolean((profile?.emergency_contact_phone || '').trim());
    const contactPts = hasName && hasPhone ? 4 : (hasName || hasPhone ? 2 : 0);
    if (contactPts < 4) missingFields.push('Emergency contact');
    total += contactPts;
    breakdown.push({ label: 'Emergency Contact', score: contactPts, max: 4, detail: hasName && hasPhone ? 'Configured' : 'Incomplete' });

    // 4. Organ Donor Preference (2 pts)
    const donor = (profile?.organ_donor_status || '').trim();
    const donorPts = donor && donor !== 'Not specified' ? 2 : 0;
    if (!donorPts) missingFields.push('Organ donor preference');
    total += donorPts;
    breakdown.push({ label: 'Organ Donor Status', score: donorPts, max: 2, detail: donor || 'Not specified' });

    // 5. Uploaded Medical PDFs, Document Images & Medication Photos (6 pts)
    const cloudDocCount = Array.isArray(docs) ? docs.length : 0;
    const docImgCount = Array.isArray(profile?.document_images) ? profile.document_images.length : 0;
    const linkCount = Array.isArray(profile?.medical_file_links) ? profile.medical_file_links.length : 0;
    const medImgCount = Array.isArray(profile?.medication_images) ? profile.medication_images.length : 0;

    let recordsPts = 0;
    if (cloudDocCount > 0) recordsPts += 3;
    if (docImgCount > 0 || linkCount > 0) recordsPts += 2;
    if (medImgCount > 0) recordsPts += 1;
    recordsPts = clamp(recordsPts, 0, 6);
    if (recordsPts === 0) missingFields.push('Uploaded lab reports / scans');

    total += recordsPts;
    breakdown.push({
        label: 'Records & Lab Reports',
        score: recordsPts,
        max: 6,
        detail: `${cloudDocCount} PDF(s), ${docImgCount + linkCount} scan/link(s), ${medImgCount} med photo(s)`
    });

    return { score: roundScore(total), max: 20, items: breakdown };
}

function computeDeterministicHealthScore(profile = {}, docs = [], aqiData = null) {
    const missingFields = [];
    const ageYears = computeAgeYears(profile?.date_of_birth, profile?.age);

    const dailyHabits = scoreDailyHabits(profile, missingFields);
    const clinicalVitals = scoreClinicalVitals(profile, docs, ageYears, missingFields);
    const environmentAndAge = scoreEnvironmentAndAge(profile, ageYears, aqiData, missingFields);
    const emergencyReadiness = scoreEmergencyReadiness(profile, docs, missingFields);

    const rawTotal = dailyHabits.score + clinicalVitals.score + environmentAndAge.score + emergencyReadiness.score;

    return {
        totalScore: roundScore(clamp(rawTotal, 0, 100)),
        categories: {
            dailyHabits,
            clinicalVitals,
            environmentAndAge,
            emergencyReadiness
        },
        metrics: {
            ageYears,
            bmi: clinicalVitals.bmi,
            aqi: aqiData
        },
        missingFields,
        aqiSnapshot: aqiData ? JSON.stringify(aqiData) : ''
    };
}

function buildFallbackInsights(deterministic) {
    const strengths = [];
    const recommendations = [];

    const { dailyHabits, clinicalVitals, emergencyReadiness } = deterministic.categories;
    if (dailyHabits.score >= 24) strengths.push('Strong daily wellness and lifestyle consistency.');
    if (clinicalVitals.score >= 20) strengths.push('Healthy documented clinical vitals and preventive care.');
    if (emergencyReadiness.score >= 14) strengths.push('Well-prepared emergency health profile and documentation.');
    if (!strengths.length) strengths.push('Account active on Life-Link with room to unlock higher readiness.');

    if (deterministic.missingFields.length > 0) {
        recommendations.push(
            `Fill missing profile fields (${deterministic.missingFields.slice(0, 4).join(', ')}) in Edit Health Profile to unlock additional points.`
        );
    }
    if (deterministic.metrics?.aqi?.averageAqi > 150) {
        recommendations.push(
            `Your city (${deterministic.metrics.aqi.resolvedCity}) has elevated AQI (${deterministic.metrics.aqi.averageAqi}); consider indoor air filtration during peak pollution hours.`
        );
    }
    if (!recommendations.length) {
        recommendations.push('Maintain your healthy routines and keep annual lab reports updated in Health Data.');
    }

    return {
        clinicalAdjustment: 0,
        summary: `Evaluated across 4 wellness and clinical categories for a deterministic score of ${deterministic.totalScore}/100.`,
        strengths,
        recommendations
    };
}

/**
 * Runs a single batched LLM evaluation across all room members so free-tier quotas stay fast
 * while inspecting chronic conditions, medications, surgeries, and uploaded PDF extracted_text.
 */
async function evaluateRoomMembersBatch(memberContexts, { geminiApiKey, groqApiKey, groqModel } = {}) {
    const fallbackMap = new Map();
    for (const ctx of memberContexts) {
        fallbackMap.set(ctx.slotId, buildFallbackInsights(ctx.deterministic));
    }

    if (!geminiApiKey && !groqApiKey) {
        return { engine: 'deterministic-formula', insightsBySlot: fallbackMap };
    }

    const sanitizedInputs = memberContexts.map((ctx) => ({
        slotId: ctx.slotId,
        deterministicScore: ctx.deterministic.totalScore,
        ageYears: ctx.deterministic.metrics.ageYears,
        bmi: ctx.deterministic.metrics.bmi,
        aqi: ctx.deterministic.metrics.aqi,
        chronicConditions: ctx.profile?.chronic_conditions || '',
        currentMedications: ctx.profile?.current_medications || '',
        previousSurgeries: ctx.profile?.previous_surgeries || '',
        previousPrescriptions: ctx.profile?.previous_prescriptions || '',
        labReportExcerpts: (ctx.docs || [])
            .filter((d) => d.extracted_text)
            .slice(0, 2)
            .map((d) => ({
                fileName: d.file_name,
                category: d.category,
                excerpt: String(d.extracted_text).slice(0, 600)
            })),
        missingFieldsCount: ctx.deterministic.missingFields.length
    }));

    const prompt =
        `You are a clinical wellness evaluator for Life-Link Health Room.\n` +
        `Evaluate each member slot independently using ONLY the data provided.\n` +
        `Rules:\n` +
        `1. NEVER penalize allergies (allergies are omitted intentionally; only evaluate chronic conditions, medications, surgeries, and uploaded lab report excerpts).\n` +
        `2. Provide "clinicalAdjustment" as a number from -3 to +3 reflecting clinical stability, positive lab biomarkers, or unmanaged risks in uploaded reports.\n` +
        `3. Write plain text without asterisks (** or *).\n` +
        `4. Return strictly valid JSON with key "evaluations" containing an array of objects: ` +
        `[{"slotId":"M1","clinicalAdjustment":0,"summary":"...","strengths":["..."],"recommendations":["..."]}].\n\n` +
        `Members:\n${JSON.stringify(sanitizedInputs)}`;

    const applyParsedJson = (rawText, engineName) => {
        const cleaned = String(rawText || '').trim().replace(/^```json\s*/i, '').replace(/```$/i, '').trim();
        const parsed = JSON.parse(cleaned);
        const list = Array.isArray(parsed?.evaluations) ? parsed.evaluations : [];
        if (!list.length) return null;

        const outMap = new Map(fallbackMap);
        for (const item of list) {
            if (!item || !outMap.has(item.slotId)) continue;
            const adj = parseFirstNumber(item.clinicalAdjustment);
            outMap.set(item.slotId, {
                clinicalAdjustment: adj !== null ? roundScore(clamp(adj, -3, 3)) : 0,
                summary: typeof item.summary === 'string' && item.summary.trim()
                    ? item.summary.replace(/\*/g, '').trim()
                    : outMap.get(item.slotId).summary,
                strengths: Array.isArray(item.strengths) && item.strengths.length
                    ? item.strengths.slice(0, 3).map((s) => String(s).replace(/\*/g, '').trim())
                    : outMap.get(item.slotId).strengths,
                recommendations: Array.isArray(item.recommendations) && item.recommendations.length
                    ? item.recommendations.slice(0, 3).map((s) => String(s).replace(/\*/g, '').trim())
                    : outMap.get(item.slotId).recommendations
            });
        }
        return { engine: engineName, insightsBySlot: outMap };
    };

    if (geminiApiKey) {
        for (const model of GEMINI_SCORING_MODELS) {
            try {
                const res = await fetch(
                    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiApiKey}`,
                    {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            contents: [{ role: 'user', parts: [{ text: prompt }] }],
                            generationConfig: {
                                temperature: 0.2,
                                maxOutputTokens: 1200,
                                responseMimeType: 'application/json'
                            }
                        }),
                        signal: AbortSignal.timeout(20000)
                    }
                );
                if (res.ok) {
                    const data = await res.json();
                    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
                    const parsedResult = applyParsedJson(text, `google-${model}`);
                    if (parsedResult) return parsedResult;
                }
            } catch (err) {
                console.warn(`[HealthScoring] Gemini ${model} error:`, err.message);
            }
        }
    }

    if (groqApiKey) {
        try {
            const selectedModel = groqModel || 'llama-3.3-70b-versatile';
            const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'Authorization': `Bearer ${groqApiKey}`
                },
                body: JSON.stringify({
                    model: selectedModel,
                    messages: [{ role: 'user', content: prompt }],
                    temperature: 0.2,
                    max_tokens: 1200,
                    response_format: { type: 'json_object' }
                }),
                signal: AbortSignal.timeout(20000)
            });
            if (res.ok) {
                const data = await res.json();
                const text = data?.choices?.[0]?.message?.content;
                const parsedResult = applyParsedJson(text, `groq-${selectedModel}`);
                if (parsedResult) return parsedResult;
            }
        } catch (err) {
            console.warn('[HealthScoring] Groq fallback error:', err.message);
        }
    }

    return { engine: 'deterministic-formula', insightsBySlot: fallbackMap };
}

module.exports = {
    computeAgeYears,
    computeBmi,
    fetchCityAverageAqi,
    computeDeterministicHealthScore,
    evaluateRoomMembersBatch
};
