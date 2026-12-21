/**
 * Zero-dependency JSON Schema validator for contracts/advisor-contract.v1.json
 * Validates all JSON fixtures in fixtures/ against the v1.0.0 interface contract.
 */

const fs = require('fs');
const path = require('path');

const ROOT_DIR = path.resolve(__dirname, '..');
const CONTRACT_PATH = path.join(ROOT_DIR, 'contracts', 'advisor-contract.v1.json');
const FIXTURES_DIR = path.join(ROOT_DIR, 'fixtures');

function resolveRef(rootSchema, ref) {
  if (!ref || !ref.startsWith('#/')) {
    throw new Error(`Unsupported $ref: ${ref}`);
  }
  const parts = ref.slice(2).split('/');
  let current = rootSchema;
  for (const part of parts) {
    current = current?.[part];
    if (!current) {
      throw new Error(`Broken $ref: ${ref}`);
    }
  }
  return current;
}

function checkType(value, expectedType) {
  if (expectedType === 'null') return value === null;
  if (expectedType === 'array') return Array.isArray(value);
  if (expectedType === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
  if (expectedType === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (expectedType === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (expectedType === 'boolean') return typeof value === 'boolean';
  if (expectedType === 'string') return typeof value === 'string';
  return true;
}

function validateNode(value, schema, rootSchema, nodePath, errors) {
  let effectiveSchema = schema;
  if (schema.$ref) {
    const target = resolveRef(rootSchema, schema.$ref);
    effectiveSchema = { ...target, ...schema };
    delete effectiveSchema.$ref;
  }

  if (effectiveSchema.type) {
    const allowedTypes = Array.isArray(effectiveSchema.type)
      ? effectiveSchema.type
      : [effectiveSchema.type];
    const typeMatched = allowedTypes.some((t) => checkType(value, t));
    if (!typeMatched) {
      errors.push(`${nodePath}: expected type [${allowedTypes.join('|')}], got ${value === null ? 'null' : typeof value}`);
      return;
    }
  }

  if (value === null) return;

  if (effectiveSchema.const !== undefined && value !== effectiveSchema.const) {
    errors.push(`${nodePath}: expected const "${effectiveSchema.const}", got "${value}"`);
  }

  if (effectiveSchema.enum && !effectiveSchema.enum.includes(value)) {
    errors.push(`${nodePath}: value "${value}" not in enum [${effectiveSchema.enum.join(', ')}]`);
  }

  if (typeof value === 'string') {
    if (effectiveSchema.minLength !== undefined && value.length < effectiveSchema.minLength) {
      errors.push(`${nodePath}: string length ${value.length} < minLength ${effectiveSchema.minLength}`);
    }
    if (effectiveSchema.format === 'date-time' && Number.isNaN(Date.parse(value))) {
      errors.push(`${nodePath}: invalid ISO date-time "${value}"`);
    }
  }

  if (typeof value === 'number') {
    if (effectiveSchema.minimum !== undefined && value < effectiveSchema.minimum) {
      errors.push(`${nodePath}: ${value} < minimum ${effectiveSchema.minimum}`);
    }
    if (effectiveSchema.maximum !== undefined && value > effectiveSchema.maximum) {
      errors.push(`${nodePath}: ${value} > maximum ${effectiveSchema.maximum}`);
    }
  }

  if (Array.isArray(value)) {
    if (effectiveSchema.minItems !== undefined && value.length < effectiveSchema.minItems) {
      errors.push(`${nodePath}: array length ${value.length} < minItems ${effectiveSchema.minItems}`);
    }
    if (effectiveSchema.maxItems !== undefined && value.length > effectiveSchema.maxItems) {
      errors.push(`${nodePath}: array length ${value.length} > maxItems ${effectiveSchema.maxItems}`);
    }
    if (effectiveSchema.items) {
      value.forEach((item, idx) => {
        validateNode(item, effectiveSchema.items, rootSchema, `${nodePath}[${idx}]`, errors);
      });
    }
    return;
  }

  if (typeof value === 'object') {
    const props = effectiveSchema.properties || {};
    const required = effectiveSchema.required || [];

    for (const reqKey of required) {
      if (!(reqKey in value)) {
        errors.push(`${nodePath}: missing required property "${reqKey}"`);
      }
    }

    if (effectiveSchema.additionalProperties === false) {
      for (const key of Object.keys(value)) {
        if (!(key in props)) {
          errors.push(`${nodePath}: unexpected additional property "${key}"`);
        }
      }
    }

    for (const [key, propSchema] of Object.entries(props)) {
      if (key in value) {
        validateNode(value[key], propSchema, rootSchema, `${nodePath}.${key}`, errors);
      }
    }
  }
}

function main() {
  const contract = JSON.parse(fs.readFileSync(CONTRACT_PATH, 'utf8'));
  const files = fs.readdirSync(FIXTURES_DIR).filter((f) => f.endsWith('.json')).sort();

  if (files.length === 0) {
    console.error('No fixture files found in fixtures/.');
    process.exit(1);
  }

  let hasFailure = false;
  for (const file of files) {
    const filePath = path.join(FIXTURES_DIR, file);
    const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const errors = [];
    validateNode(data, contract, contract, '$', errors);

    if (errors.length > 0) {
      hasFailure = true;
      console.error(`FAIL  ${file} (${errors.length} error(s)):`);
      errors.forEach((err) => console.error(`  - ${err}`));
    } else {
      console.log(`PASS  ${file}`);
    }
  }

  if (hasFailure) {
    process.exit(1);
  }
  console.log(`\nAll ${files.length} fixtures validated cleanly against schemaVersion ${contract.properties.schemaVersion.const}.`);
}

main();

