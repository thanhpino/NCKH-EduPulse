const fs = require('fs');
const path = require('path');
const axios = require('axios');
const config = require('../../config');

const STUDENT_FIXTURE_MAP = {
    '52000001': '01_persona_critical_delayed.json',
    '52000002': '02_persona_graduating_senior.json',
    '52000003': '03_persona_early_graduation.json',
    '52000004': '04_persona_standard_progress.json',
    'overflow': '05_live_course_full_overflow.json',
    'conflict': '06_schedule_conflict_6d.json',
    'partial': '07_partial_missing_curriculum.json',
};

function loadFixtureBundle(studentId, explicitFixtureFile = null) {
    const fileName =
        explicitFixtureFile ||
        STUDENT_FIXTURE_MAP[String(studentId)] ||
        '01_persona_critical_delayed.json';

    const fullPath = path.join(config.ADVISOR_FIXTURES_DIR, fileName);
    if (!fs.existsSync(fullPath)) {
        throw new Error(`Advisor fixture not found: ${fullPath}`);
    }
    return JSON.parse(fs.readFileSync(fullPath, 'utf8'));
}

async function fetchLiveFromContextEngine(studentId) {
    const headers = {
        'X-Internal-Service-Token': config.INTERNAL_SERVICE_SECRET,
    };
    const baseUrl = config.CONTEXT_ENGINE_URL.replace(/\/$/, '');

    const [staticRes, liveRes] = await Promise.all([
        axios.get(`${baseUrl}/internal/context/${encodeURIComponent(studentId)}/static`, {
            headers,
            timeout: 2500,
        }),
        axios.get(`${baseUrl}/internal/context/${encodeURIComponent(studentId)}/live-snapshot`, {
            headers,
            timeout: 2500,
        }),
    ]);

    const staticPayload = staticRes.data || {};
    const livePayload = liveRes.data || {};

    return {
        schemaVersion: staticPayload.schemaVersion || '1.0.0',
        contextStatus: staticPayload.contextStatus || 'READY',
        isStale: Boolean(staticPayload.isStale),
        generatedAt: staticPayload.generatedAt || new Date().toISOString(),
        missingReasons: staticPayload.missingReasons || [],
        staticContext: staticPayload.staticContext || null,
        liveSnapshot: livePayload || null,
    };
}

/**
 * Retrieves both staticContext and liveSnapshot for a student.
 * Supports fixture mode (Phase 2 standalone) and live HTTP mode (integrated with Branch A).
 *
 * @param {string} studentId
 * @param {object} [options]
 * @param {string} [options.fixtureFile]
 * @param {boolean} [options.useFixtures]
 * @returns {Promise<object>}
 */
async function getAdvisorBundle(studentId, options = {}) {
    const forceFixtures =
        options.useFixtures === true ||
        Boolean(options.fixtureFile) ||
        config.ADVISOR_USE_FIXTURES;

    if (forceFixtures) {
        return loadFixtureBundle(studentId, options.fixtureFile);
    }

    try {
        return await fetchLiveFromContextEngine(studentId);
    } catch (err) {
        if (config.NODE_ENV !== 'production' && options.allowFixtureFallback !== false) {
            return loadFixtureBundle(studentId, options.fixtureFile);
        }
        return {
            schemaVersion: '1.0.0',
            contextStatus: 'FAILED',
            isStale: true,
            generatedAt: new Date().toISOString(),
            missingReasons: ['CONTEXT_ENGINE_UNAVAILABLE'],
            staticContext: null,
            liveSnapshot: null,
            error: err.message,
        };
    }
}

module.exports = {
    STUDENT_FIXTURE_MAP,
    loadFixtureBundle,
    getAdvisorBundle,
};

