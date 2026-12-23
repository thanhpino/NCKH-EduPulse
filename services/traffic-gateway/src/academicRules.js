/**
 * Centralized Academic Rules & Policy Constants
 * Aligned with contracts/advisor-contract.v1.json
 */

const MAX_TRAINING_YEARS = 7;
const DEFAULT_REQUIRED_CREDITS = 130;

const PERSONA_PRIORITY_ORDER = [
  'CRITICAL_DELAYED',
  'GRADUATING_SENIOR',
  'EARLY_GRADUATION',
  'STANDARD_PROGRESS',
];

const CREDIT_POLICY_BY_PERSONA = {
  CRITICAL_DELAYED: { minCredits: 10, maxCredits: 18 },
  GRADUATING_SENIOR: { minCredits: 10, maxCredits: 20 },
  EARLY_GRADUATION: { minCredits: 12, maxCredits: 24 },
  STANDARD_PROGRESS: { minCredits: 12, maxCredits: 20 },
};

const URGENCY_WEIGHTS = {
  RETAKE_MANDATORY: 50,
  PREREQUISITE_BLOCKER: 40,
  GRADUATION_GATE: 30,
  CORE_CURRENT_TERM: 20,
  ELECTIVE_FILLER: 5,
};

/**
 * Deterministically classify primaryPersona and all applicable personaTags.
 * @param {object} metrics
 * @returns {{ primaryPersona: string, personaTags: string[] }}
 */
function classifyPersona(metrics = {}) {
  const studyYears = Number(metrics.studyYears ?? 1);
  const maxTrainingYears = Number(metrics.maxTrainingYears ?? MAX_TRAINING_YEARS);
  const remainingMaxYears = Number(
    metrics.remainingMaxYears ?? Math.max(0, maxTrainingYears - studyYears)
  );
  const delayedSemesters = Number(metrics.delayedSemesters ?? 0);
  const accumulatedCredits = Number(metrics.accumulatedCredits ?? 0);
  const requiredCredits = Number(metrics.requiredCreditsToGraduate ?? DEFAULT_REQUIRED_CREDITS);
  const remainingCredits = Number(
    metrics.remainingCreditsToGraduate ?? Math.max(0, requiredCredits - accumulatedCredits)
  );
  const gpa = metrics.gpa !== null && metrics.gpa !== undefined ? Number(metrics.gpa) : null;

  const matched = new Set();

  if (delayedSemesters >= 2 || remainingMaxYears <= 1 || studyYears >= maxTrainingYears - 1) {
    matched.add('CRITICAL_DELAYED');
  }
  if (remainingCredits <= 20 || studyYears >= 4) {
    matched.add('GRADUATING_SENIOR');
  }
  if (gpa !== null && gpa >= 3.2 && studyYears > 0 && accumulatedCredits >= studyYears * 35) {
    matched.add('EARLY_GRADUATION');
  }
  if (matched.size === 0) {
    matched.add('STANDARD_PROGRESS');
  }

  const personaTags = PERSONA_PRIORITY_ORDER.filter((p) => matched.has(p));
  const primaryPersona = personaTags[0] || 'STANDARD_PROGRESS';

  return { primaryPersona, personaTags };
}

function getCreditPolicy(primaryPersona) {
  return CREDIT_POLICY_BY_PERSONA[primaryPersona] || CREDIT_POLICY_BY_PERSONA.STANDARD_PROGRESS;
}

module.exports = {
  MAX_TRAINING_YEARS,
  DEFAULT_REQUIRED_CREDITS,
  PERSONA_PRIORITY_ORDER,
  CREDIT_POLICY_BY_PERSONA,
  URGENCY_WEIGHTS,
  classifyPersona,
  getCreditPolicy,
};
