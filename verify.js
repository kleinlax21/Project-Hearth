#!/usr/bin/env node
/**
 * Hearth Verification Script
 * Runs all quality checks: lint, typecheck, test, build
 */

const { execSync } = require('child_process');
const path = require('path');

const ROOT = path.resolve(__dirname);
const steps = [
  { name: 'Lint', cmd: 'npm run lint' },
  { name: 'Type check', cmd: 'npm run typecheck' },
  { name: 'Test', cmd: 'npm run test' },
  { name: 'Build', cmd: 'npm run build' },
];

let allPassed = true;

for (const step of steps) {
  try {
    console.log(`\n[VERIFY] ${step.name}...`);
    execSync(step.cmd, {
      cwd: ROOT,
      stdio: 'inherit',
      env: { ...process.env, NODE_ENV: 'test' },
    });
    console.log(`[PASS] ${step.name}`);
  } catch {
    console.error(`[FAIL] ${step.name}`);
    allPassed = false;
  }
}

console.log(allPassed ? '\nAll checks passed.' : '\nSome checks failed.');
process.exit(allPassed ? 0 : 1);
