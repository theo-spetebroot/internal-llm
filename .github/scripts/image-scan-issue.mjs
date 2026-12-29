// Opens the issue of the weekly image scan, or updates the one already open, when an image has a
// HIGH or CRITICAL vulnerability with a fix:
//
//   node .github/scripts/image-scan-issue.mjs api=trivy-api.json web=trivy-web.json
//
// Runs in GitHub Actions, with the GitHub CLI authenticated by GH_TOKEN. With DRY_RUN=1, prints
// the issue instead.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

import { ISSUE_TITLE, issueBody, listFindings } from './image-scan-report.mjs';

const images = process.argv.slice(2).map((argument) => {
  const [image, file] = argument.split('=');
  if (!image || !file) throw new Error(`Expected <image>=<report>, got "${argument}"`);
  return {
    image,
    findings: listFindings(JSON.parse(readFileSync(file, 'utf8'))),
  };
});
if (images.length === 0) throw new Error('No report given');

for (const { image, findings } of images) {
  console.log(`${image}: ${String(findings.length)} fixable HIGH or CRITICAL vulnerabilities`);
}
if (images.every(({ findings }) => findings.length === 0)) process.exit(0);

const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_SHA = '' } = process.env;
const body = issueBody(images, {
  commit: GITHUB_SHA.slice(0, 7),
  date: new Date().toISOString().slice(0, 10),
  runUrl: `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`,
});
if (process.env.DRY_RUN) {
  console.log(`\n# ${ISSUE_TITLE}\n\n${body}`);
  process.exit(0);
}

/** Runs the GitHub CLI and returns its output. */
function gh(args, input) {
  const { status, stdout, stderr, error } = spawnSync('gh', args, {
    encoding: 'utf8',
    input,
  });
  if (status !== 0) throw new Error(`gh ${args.join(' ')} failed: ${error ?? stderr}`);
  return stdout.trim();
}

// Anybody can open an issue with this title in a public repository: only the ones opened by the
// workflow count.
const filters = ['--state', 'open', '--author', 'app/github-actions', '--limit', '500'];
const issues = JSON.parse(gh(['issue', 'list', ...filters, '--json', 'number,title']));
const open = issues.find((issue) => issue.title === ISSUE_TITLE);

if (open) {
  gh(['issue', 'edit', String(open.number), '--body-file', '-'], body);
  console.log(`Issue #${String(open.number)} updated`);
} else {
  const labels = ['--label', 'chore', '--label', 'infra'];
  console.log(gh(['issue', 'create', '--title', ISSUE_TITLE, '--body-file', '-', ...labels], body));
}
