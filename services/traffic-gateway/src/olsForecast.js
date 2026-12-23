/**
 * Anti-Herd Balancer & Optional OLS Forecast (EC-08)
 */

const SLOT_TS_PREFIX = 'edupulse:slot_ts:';
const MAX_SAMPLES = 30;
const MIN_SAMPLES_FOR_OLS = 5;

async function recordSlotSample(redis, courseId, enrolled, timestampSec = Math.floor(Date.now() / 1000)) {
  if (!redis || !courseId) return;
  const key = `${SLOT_TS_PREFIX}${courseId}`;
  const sample = JSON.stringify({ t: Number(timestampSec), enrolled: Number(enrolled) });
  await redis.rpush(key, sample);
  await redis.ltrim(key, -MAX_SAMPLES, -1);
}

function fitLinearSlope(samples) {
  const n = samples.length;
  if (n < MIN_SAMPLES_FOR_OLS) return null;

  let sumX = 0;
  let sumY = 0;
  for (let i = 0; i < n; i += 1) {
    sumX += i;
    sumY += Number(samples[i].enrolled);
  }
  const meanX = sumX / n;
  const meanY = sumY / n;

  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i += 1) {
    const dx = i - meanX;
    num += dx * (Number(samples[i].enrolled) - meanY);
    den += dx * dx;
  }
  if (den === 0) return 0;
  return num / den;
}

/**
 * Compute optional OLS forecast for a course.
 * Returns null if sampleCount < 5 or fillSlopePerTick <= 0 (EC-08).
 */
async function computeOlsForecast(redis, courseId, maxSlots, enrolled) {
  if (!redis || !courseId) return null;
  const key = `${SLOT_TS_PREFIX}${courseId}`;
  const rawSamples = await redis.lrange(key, 0, -1);
  if (!rawSamples || rawSamples.length < MIN_SAMPLES_FOR_OLS) {
    return null;
  }

  const samples = [];
  for (const raw of rawSamples) {
    try {
      samples.push(JSON.parse(raw));
    } catch (_) {
      // Ignore malformed sample
    }
  }

  if (samples.length < MIN_SAMPLES_FOR_OLS) {
    return null;
  }

  const slope = fitLinearSlope(samples);
  if (slope === null || slope <= 0) {
    return null;
  }

  const remaining = Math.max(0, Number(maxSlots) - Number(enrolled));
  const avgTickSec = samples.length >= 2
    ? Math.max(1, (samples[samples.length - 1].t - samples[0].t) / (samples.length - 1))
    : 5;

  const estimatedTicks = remaining / slope;
  const estimatedSec = Math.max(0, Math.round(estimatedTicks * avgTickSec));
  const minSec = Math.max(0, Math.round(estimatedSec * 0.8));
  const maxSec = Math.max(minSec, Math.round(estimatedSec * 1.25));

  let confidence = 'LOW';
  if (samples.length >= 15) confidence = 'HIGH';
  else if (samples.length >= 8) confidence = 'MEDIUM';

  return {
    enabled: true,
    sampleCount: samples.length,
    fillSlopePerTick: Number(slope.toFixed(4)),
    estimatedSecondsToFullRange: [minSec, maxSec],
    confidence,
  };
}

/**
 * Compute Anti-Herd loadBalancedWeight in [0, 1] for course groups.
 * Works deterministically even when forecast === null (EC-08).
 */
function computeLoadBalancedWeights(courseGroups = [], fifoLengthsMap = new Map(), forecastsMap = new Map()) {
  const rawScores = courseGroups.map((course) => {
    const enrolled = Number(course.enrolled || 0);
    const maxSlots = Number(course.maxSlots || 1);
    const fifoLength = Number(fifoLengthsMap.get(course.courseId) || 0);
    const effectiveHeadroom = Math.max(0, maxSlots - enrolled - fifoLength);
    if (effectiveHeadroom === 0 || enrolled >= maxSlots) {
      return 0;
    }
    const forecast = forecastsMap.get(course.courseId) || null;
    const slopePenalty = forecast && forecast.fillSlopePerTick > 0
      ? 1 / (1 + forecast.fillSlopePerTick * 0.1)
      : 1;
    return (effectiveHeadroom / maxSlots) * slopePenalty;
  });

  const maxScore = Math.max(0, ...rawScores);
  const weights = new Map();
  courseGroups.forEach((course, idx) => {
    if (maxScore === 0 || rawScores[idx] === 0) {
      weights.set(course.courseId, 0);
    } else {
      weights.set(course.courseId, Number((rawScores[idx] / maxScore).toFixed(4)));
    }
  });
  return weights;
}

module.exports = {
  SLOT_TS_PREFIX,
  MAX_SAMPLES,
  MIN_SAMPLES_FOR_OLS,
  recordSlotSample,
  computeOlsForecast,
  computeLoadBalancedWeights,
};
