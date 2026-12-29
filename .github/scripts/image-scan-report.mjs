// Turns the JSON reports of Trivy into the issue of the weekly image scan. Pure functions,
// tested by image-scan-report.test.mjs; image-scan-issue.mjs uses them.

/** The issue is found again by its exact title: do not change it while one is open. */
export const ISSUE_TITLE = 'Fixable vulnerabilities in the Docker images';

/** @typedef {{ id: string; url: string; severity: string; package: string; installed: string; fixed: string; target: string }} Finding */

/**
 * The HIGH and CRITICAL vulnerabilities of a Trivy report that have a fix, critical ones first,
 * each listed once per package and version.
 *
 * @param {unknown} report
 * @returns {Finding[]}
 */
export function listFindings(report) {
  // An image with nothing to scan still has its name: anything else is not a report, and must
  // not pass for an image without vulnerabilities.
  if (typeof report?.ArtifactName !== 'string') throw new Error('Not a Trivy report');
  const found = new Map();
  for (const { Target, Vulnerabilities } of report.Results ?? []) {
    for (const vulnerability of Vulnerabilities ?? []) {
      const { VulnerabilityID, PkgName, InstalledVersion, FixedVersion, Severity } = vulnerability;
      if (!FixedVersion || !['HIGH', 'CRITICAL'].includes(Severity)) continue;
      const key = [VulnerabilityID, PkgName, InstalledVersion].join('\u0000');
      if (found.has(key)) continue;
      found.set(key, {
        id: String(VulnerabilityID),
        url: String(vulnerability.PrimaryURL ?? ''),
        severity: Severity,
        package: String(PkgName),
        installed: String(InstalledVersion),
        fixed: String(FixedVersion),
        target: String(Target),
      });
    }
  }
  return [...found.values()].sort(
    (a, b) =>
      a.severity.localeCompare(b.severity) ||
      a.package.localeCompare(b.package) ||
      a.id.localeCompare(b.id),
  );
}

/** Code in a table cell: names such as `@scope/package` must not mention anybody. */
const code = (text) => `\`${text.replace(/[`|\r\n]/g, ' ')}\``;

/**
 * The body of the issue, in Markdown.
 *
 * @param {{ image: string; findings: Finding[] }[]} images
 * @param {{ commit: string; date: string; runUrl: string }} run
 */
export function issueBody(images, { commit, date, runUrl }) {
  const lines = [
    `The weekly scan found HIGH or CRITICAL vulnerabilities that have a fix, in the images built from \`main\` (${commit}) on ${date}: [run](${runUrl}).`,
    '',
    'This text is replaced by each scan that finds something. Close the issue once a scan finds nothing: the next finding opens a new one.',
    '',
    'How to fix them: "Automated checks" in the README.',
  ];
  for (const { image, findings } of images) {
    lines.push('', `## ${image}`, '');
    if (findings.length === 0) {
      lines.push('Nothing to fix.');
      continue;
    }
    lines.push(
      '| Severity | Package | Installed | Fixed in | Vulnerability | Found in |',
      '| --- | --- | --- | --- | --- | --- |',
      ...findings.map((finding) => {
        const id = finding.url.startsWith('https://')
          ? `[${finding.id}](${finding.url})`
          : finding.id;
        return `| ${finding.severity} | ${code(finding.package)} | ${code(finding.installed)} | ${code(finding.fixed)} | ${id} | ${code(finding.target)} |`;
      }),
    );
  }
  return `${lines.join('\n')}\n`;
}
