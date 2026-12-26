// Audits the npm dependencies of a project (run it from the project's directory):
//
//   node ../.github/scripts/npm-audit.mjs api
//
// Fails on high and critical advisories that are not accepted in `.github/audit-exceptions.json`
// (an object with one list per project: `{ "api": [{ "id": "GHSA-…", "reason": "…" }] }`).
// Production and development dependencies are both audited. See the README for the policy.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { evaluateAudit, validateExceptions } from './audit-report.mjs';

const project = process.argv[2];
if (!project) {
  console.error('Usage: node npm-audit.mjs <project>');
  process.exit(2);
}

const exceptionsFile = new URL('../audit-exceptions.json', import.meta.url);
const allExceptions = JSON.parse(readFileSync(exceptionsFile, 'utf8'));
const exceptions = validateExceptions(allExceptions[project] ?? []);

// `npm audit` exits with 1 when it reports something: the exit code says nothing here.
const result = spawnSync('npm', ['audit', '--json'], {
  encoding: 'utf8',
  maxBuffer: 64 * 1024 * 1024,
  shell: process.platform === 'win32',
});
let report;
try {
  report = JSON.parse(result.stdout);
} catch {
  console.error(`::error::npm audit did not return a report\n${result.stdout}\n${result.stderr}`);
  process.exit(2);
}
if (report.error) {
  console.error(
    `::error::npm audit failed: ${report.error.summary ?? JSON.stringify(report.error)}`,
  );
  process.exit(2);
}

const { blocking, ignored, stale, belowThreshold } = evaluateAudit(report, exceptions);

const describe = (advisory) =>
  `${advisory.package} ${advisory.range} — ${advisory.title} (${advisory.id}, ${advisory.severity}) ${advisory.url}`;

for (const advisory of belowThreshold) console.log(`below the threshold: ${describe(advisory)}`);
for (const advisory of ignored) {
  console.log(`accepted: ${describe(advisory)}\n  reason: ${advisory.reason}`);
}
for (const exception of stale) {
  console.log(
    `::warning file=.github/audit-exceptions.json::${exception.id} is accepted for ${project} but no longer reported: remove it`,
  );
}
for (const advisory of blocking) {
  console.log(
    `::error file=${project}/package-lock.json::${describe(advisory)}. Update the dependency, or accept the advisory with a reason in .github/audit-exceptions.json.`,
  );
}

console.log(
  `${project}: ${String(blocking.length)} blocking, ${String(ignored.length)} accepted, ${String(belowThreshold.length)} below the threshold`,
);
process.exit(blocking.length > 0 ? 1 : 0);
