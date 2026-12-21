require('dotenv').config();
const path = require('path');

module.exports = {
    PORT: parseInt(process.env.PORT, 10) || 3004,
    DATABASE_URL: process.env.DATABASE_URL || 'postgres://advisor:advisor_pass@postgres-advisor:5432/edupulse_advisor',
    PROBE_ENGINE_URL: process.env.PROBE_ENGINE_URL || 'http://probe-engine:3003',
    GATEWAY_URL: process.env.GATEWAY_URL || 'http://traffic-gateway:3002',
    ADVISOR_CHECK_INTERVAL_MS: parseInt(process.env.ADVISOR_CHECK_INTERVAL_MS, 10) || 15000,
    ADVISOR_WINDOW_SIZE: parseInt(process.env.ADVISOR_WINDOW_SIZE, 10) || 15,
    MIN_BATCH_SIZE: parseInt(process.env.MIN_BATCH_SIZE, 10) || 5,
    MAX_BATCH_SIZE: parseInt(process.env.MAX_BATCH_SIZE, 10) || 200,
    DB_MAX_RETRIES: parseInt(process.env.DB_MAX_RETRIES, 10) || 10,
    DB_RETRY_DELAY_MS: parseInt(process.env.DB_RETRY_DELAY_MS, 10) || 2000,

    // Academic Study Advisor (Modular Monolith)
    CONTEXT_ENGINE_URL: process.env.CONTEXT_ENGINE_URL || process.env.GATEWAY_URL || 'http://traffic-gateway:3002',
    INTERNAL_SERVICE_SECRET: process.env.INTERNAL_SERVICE_SECRET || 'edupulse-internal-dev-secret',
    ADVISOR_USE_FIXTURES: process.env.ADVISOR_USE_FIXTURES === 'true',
    ADVISOR_FIXTURES_DIR: process.env.ADVISOR_FIXTURES_DIR || path.resolve(__dirname, '../../../fixtures'),

    // Groq Inference Client (Phase 4)
    GROQ_API_KEY: process.env.GROQ_API_KEY || '',
    GROQ_BASE_URL: process.env.GROQ_BASE_URL || 'https://api.groq.com/openai/v1',
    GROQ_MODEL: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
    GROQ_FALLBACK_MODEL: process.env.GROQ_FALLBACK_MODEL || 'openai/gpt-oss-20b',
    GROQ_TIMEOUT_MS: parseInt(process.env.GROQ_TIMEOUT_MS, 10) || 3500,
};
