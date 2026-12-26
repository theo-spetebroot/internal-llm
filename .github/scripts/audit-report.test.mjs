import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { evaluateAudit, listAdvisories, validateExceptions } from './audit-report.mjs';

/** One advisory object, as `npm audit --json` puts it in the `via` list of a package. */
function advisory(id, name, severity) {
  return {
    source: 1,
    name,
    dependency: name,
    title: `Problem ${id}`,
    url: `https://github.com/advisories/${id}`,
    severity,
    range: '<1.0.0',
  };
}

const REPORT = {
  vulnerabilities: {
    // Vulnerable itself, two advisories.
    lib: {
      via: [
        advisory('GHSA-aaaa-bbbb-cccc', 'lib', 'critical'),
        advisory('GHSA-dddd-eeee-ffff', 'lib', 'moderate'),
      ],
      nodes: ['node_modules/lib'],
    },
    // Vulnerable only through `lib`: no advisory of its own.
    tool: { via: ['lib'], nodes: ['node_modules/tool'] },
    // The same advisory on a second copy of the package.
    other: {
      via: [
        advisory('GHSA-aaaa-bbbb-cccc', 'lib', 'critical'),
        advisory('GHSA-gggg-hhhh-jjjj', 'other', 'high'),
      ],
      nodes: ['node_modules/other/node_modules/lib'],
    },
  },
};

const REASON = 'Only reachable through a MySQL connection, which this project never opens.';

describe('listAdvisories', () => {
  it('lists each advisory once per package, with every place it is installed', () => {
    const advisories = listAdvisories(REPORT);

    assert.equal(advisories.length, 3);
    const shared = advisories.find((entry) => entry.id === 'GHSA-aaaa-bbbb-cccc');
    assert.deepEqual(shared?.nodes, ['node_modules/lib', 'node_modules/other/node_modules/lib']);
  });

  it('ignores the packages that are only vulnerable through another one', () => {
    assert.equal(
      listAdvisories(REPORT).some((entry) => entry.package === 'tool'),
      false,
    );
  });

  it('copes with a report without vulnerabilities', () => {
    assert.deepEqual(listAdvisories({}), []);
    assert.deepEqual(listAdvisories({ vulnerabilities: {} }), []);
  });
});

describe('evaluateAudit', () => {
  it('blocks on high and critical advisories', () => {
    const { blocking } = evaluateAudit(REPORT, []);

    assert.deepEqual(blocking.map((entry) => entry.id).sort(), [
      'GHSA-aaaa-bbbb-cccc',
      'GHSA-gggg-hhhh-jjjj',
    ]);
  });

  it('only reports the advisories below high', () => {
    const { blocking, belowThreshold } = evaluateAudit(REPORT, []);

    assert.deepEqual(
      belowThreshold.map((entry) => entry.id),
      ['GHSA-dddd-eeee-ffff'],
    );
    assert.equal(
      blocking.some((entry) => entry.id === 'GHSA-dddd-eeee-ffff'),
      false,
    );
  });

  it('lets an accepted advisory through, with its reason', () => {
    const { blocking, ignored } = evaluateAudit(REPORT, [
      { id: 'GHSA-aaaa-bbbb-cccc', reason: REASON },
    ]);

    assert.deepEqual(
      blocking.map((entry) => entry.id),
      ['GHSA-gggg-hhhh-jjjj'],
    );
    assert.equal(ignored[0]?.reason, REASON);
  });

  it('passes when everything high or critical is accepted', () => {
    const { blocking } = evaluateAudit(REPORT, [
      { id: 'GHSA-aaaa-bbbb-cccc', reason: REASON },
      { id: 'GHSA-gggg-hhhh-jjjj', reason: REASON },
    ]);

    assert.equal(blocking.length, 0);
  });

  it('flags an exception that matches nothing any more', () => {
    const { stale } = evaluateAudit(REPORT, [{ id: 'GHSA-zzzz-zzzz-zzzz', reason: REASON }]);

    assert.deepEqual(
      stale.map((entry) => entry.id),
      ['GHSA-zzzz-zzzz-zzzz'],
    );
  });

  it('flags an exception for an advisory that is only moderate: it needs no exception', () => {
    const { stale } = evaluateAudit(REPORT, [{ id: 'GHSA-dddd-eeee-ffff', reason: REASON }]);

    assert.equal(stale.length, 1);
  });
});

describe('validateExceptions', () => {
  it('accepts an advisory id with a reason', () => {
    assert.deepEqual(validateExceptions([{ id: 'GHSA-f763-mv98-7rv9', reason: REASON }]), [
      { id: 'GHSA-f763-mv98-7rv9', reason: REASON },
    ]);
  });

  it('accepts no exception at all', () => {
    assert.deepEqual(validateExceptions([]), []);
  });

  it('refuses an exception without a reason, or with a token one', () => {
    assert.throws(() => validateExceptions([{ id: 'GHSA-f763-mv98-7rv9' }]), /reason/);
    assert.throws(
      () => validateExceptions([{ id: 'GHSA-f763-mv98-7rv9', reason: 'ok' }]),
      /reason/,
    );
  });

  it('refuses an identifier that is not a GHSA one', () => {
    assert.throws(() => validateExceptions([{ id: 'CVE-2026-0001', reason: REASON }]), /GHSA/);
    assert.throws(() => validateExceptions([{ reason: REASON }]), /GHSA/);
  });

  it('refuses something that is not a list', () => {
    assert.throws(() => validateExceptions({ id: 'GHSA-f763-mv98-7rv9' }), /list/);
  });
});
