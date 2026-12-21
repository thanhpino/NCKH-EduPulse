/**
 * Chat Guardrails: Input Validation, Per-Student Rate Limiting, and Off-Topic Streak Locking.
 */

const MAX_MESSAGE_LENGTH = 400;
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const DEFAULT_MAX_REQUESTS_PER_MINUTE = 6;
const STREAK_THRESHOLD = 3;
const STREAK_LOCK_SECONDS = 60;
const STREAK_TTL_MS = 10 * 60 * 1000;

function createGuardrails(options = {}) {
    const maxLength = options.maxLength || MAX_MESSAGE_LENGTH;
    const maxPerMinute = options.maxPerMinute || DEFAULT_MAX_REQUESTS_PER_MINUTE;
    const streakThreshold = options.streakThreshold || STREAK_THRESHOLD;
    const lockSeconds = options.lockSeconds || STREAK_LOCK_SECONDS;

    // In-memory stores (can be backed by Redis when shared across replicas)
    const rateBuckets = new Map(); // studentId -> number[] (timestamps)
    const streakStates = new Map(); // studentId -> { count, updatedAt, lockedUntil }
    const securityAuditLogs = [];

    function validateMessageInput(message) {
        if (typeof message !== 'string' || message.trim().length === 0) {
            return { valid: false, status: 400, error: 'Tin nhắn không được để trống.' };
        }
        const trimmed = message.trim();
        if (trimmed.length > maxLength) {
            return {
                valid: false,
                status: 400,
                error: `Tin nhắn vượt quá giới hạn ${maxLength} ký tự (hiện tại: ${trimmed.length} ký tự).`,
            };
        }
        return { valid: true, message: trimmed };
    }

    function checkRateLimit(studentId, now = Date.now()) {
        const key = String(studentId);
        const history = (rateBuckets.get(key) || []).filter((ts) => now - ts < RATE_LIMIT_WINDOW_MS);

        if (history.length >= maxPerMinute) {
            const oldest = history[0];
            const retryAfterSeconds = Math.max(1, Math.ceil((RATE_LIMIT_WINDOW_MS - (now - oldest)) / 1000));
            rateBuckets.set(key, history);
            return { allowed: false, retryAfterSeconds };
        }

        history.push(now);
        rateBuckets.set(key, history);
        return { allowed: true, retryAfterSeconds: 0 };
    }

    function getLockStatus(studentId, now = Date.now()) {
        const key = String(studentId);
        const state = streakStates.get(key);
        if (!state) {
            return { locked: false, inputLockedSeconds: 0, streak: 0 };
        }

        if (state.lockedUntil && now < state.lockedUntil) {
            return {
                locked: true,
                inputLockedSeconds: Math.ceil((state.lockedUntil - now) / 1000),
                streak: state.count,
            };
        }

        // Expire old streak after TTL or after lock expires
        if (now - state.updatedAt > STREAK_TTL_MS || (state.lockedUntil && now >= state.lockedUntil)) {
            streakStates.delete(key);
            return { locked: false, inputLockedSeconds: 0, streak: 0 };
        }

        return { locked: false, inputLockedSeconds: 0, streak: state.count };
    }

    function recordOffTopicHit(studentId, now = Date.now()) {
        const key = String(studentId);
        const current = getLockStatus(key, now);
        const nextCount = current.streak + 1;
        const lockedUntil = nextCount >= streakThreshold ? now + lockSeconds * 1000 : null;

        streakStates.set(key, {
            count: nextCount,
            updatedAt: now,
            lockedUntil,
        });

        return {
            streak: nextCount,
            locked: Boolean(lockedUntil),
            inputLockedSeconds: lockedUntil ? lockSeconds : 0,
        };
    }

    function resetStreak(studentId) {
        streakStates.delete(String(studentId));
    }

    function logSecurityEvent({ studentId, reason, messageSnippet }) {
        const entry = {
            timestamp: new Date().toISOString(),
            studentId: String(studentId),
            reason,
            messageSnippet: String(messageSnippet || '').slice(0, 120),
        };
        securityAuditLogs.push(entry);
        if (securityAuditLogs.length > 500) {
            securityAuditLogs.shift();
        }
        return entry;
    }

    function getSecurityAuditLogs() {
        return [...securityAuditLogs];
    }

    return {
        MAX_MESSAGE_LENGTH: maxLength,
        validateMessageInput,
        checkRateLimit,
        getLockStatus,
        recordOffTopicHit,
        resetStreak,
        logSecurityEvent,
        getSecurityAuditLogs,
    };
}

module.exports = {
    MAX_MESSAGE_LENGTH,
    DEFAULT_MAX_REQUESTS_PER_MINUTE,
    STREAK_THRESHOLD,
    STREAK_LOCK_SECONDS,
    createGuardrails,
};

