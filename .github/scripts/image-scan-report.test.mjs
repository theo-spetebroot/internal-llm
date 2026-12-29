import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { issueBody, listFindings } from './image-scan-report.mjs';

/** One vulnerability, as `trivy image --format json` reports it. */
function vulnerability(id, name, severity, fixed = '2.0.0') {
  return {
    VulnerabilityID: id,
    PkgName: name,
    InstalledVersion: '1.0.0',
    FixedVersion: fixed,
    Severity: severity,
    PrimaryURL: `https://avd.aquasec.com/nvd/${id.toLowerCase()}`,
  };
}

const report = (...results) => ({
  ArtifactName: 'internal-llm-api:scan',
  Results: results,
});
const RUN = {
  commit: 'abc1234',
  date: '2026-12-29',
  runUrl: 'https://example.test/run',
};

describe('listFindings', () => {
  it('keeps the high and critical vulnerabilities that have a fix, critical ones first', () => {
    const findings = listFindings(
      report(
        {
          Target: 'debian',
          Vulnerabilities: [
            vulnerability('CVE-1', 'openssl', 'HIGH'),
            vulnerability('CVE-2', 'zlib', 'CRITICAL'),
            vulnerability('CVE-3', 'bash', 'MEDIUM'),
            vulnerability('CVE-4', 'perl', 'CRITICAL', ''),
          ],
        },
        { Target: 'Node.js' },
      ),
    );

    assert.deepEqual(
      findings.map(({ id, target }) => [id, target]),
      [
        ['CVE-2', 'debian'],
        ['CVE-1', 'debian'],
      ],
    );
  });

  it('lists a vulnerability of a package once', () => {
    const copy = {
      Target: 'Node.js',
      Vulnerabilities: [vulnerability('CVE-1', 'lib', 'HIGH')],
    };
    assert.equal(listFindings(report(copy, copy)).length, 1);
  });

  it('accepts an image without results, and refuses what is not a report', () => {
    assert.deepEqual(listFindings({ ArtifactName: 'internal-llm-web:scan' }), []);
    assert.throws(() => listFindings({}), /Not a Trivy report/);
    assert.throws(() => listFindings(null), /Not a Trivy report/);
  });
});

describe('issueBody', () => {
  it('has a table for each image that has something to fix', () => {
    const findings = listFindings(
      report({
        Target: 'Node.js',
        Vulnerabilities: [vulnerability('CVE-1', '@scope/lib', 'HIGH')],
      }),
    );
    const body = issueBody(
      [
        { image: 'api', findings },
        { image: 'web', findings: [] },
      ],
      RUN,
    );

    assert.match(body, /abc1234.*2026-12-29.*https:\/\/example\.test\/run/);
    assert.ok(
      body.includes(
        '| HIGH | `@scope/lib` | `1.0.0` | `2.0.0` | [CVE-1](https://avd.aquasec.com/nvd/cve-1) | `Node.js` |',
      ),
    );
    assert.match(body, /## web\n\nNothing to fix\./);
  });

  it('keeps the table whole whatever the names contain', () => {
    const findings = listFindings(
      report({
        Target: 'a|b`c\nd',
        Vulnerabilities: [vulnerability('CVE-1', 'lib', 'HIGH')],
      }),
    );
    assert.ok(issueBody([{ image: 'api', findings }], RUN).includes('| `a b c d` |'));
  });
});
