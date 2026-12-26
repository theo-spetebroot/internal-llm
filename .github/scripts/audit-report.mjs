// Reads the JSON report of `npm audit` and decides what fails the CI.
//
// `npm audit` itself has no list of accepted advisories: it exits non-zero as soon as anything
// is reported. Here only the advisories of a failing severity (high, critical) that are not in
// `.github/audit-exceptions.json` count. Pure functions, tested by audit-report.test.mjs.

/** Severities that fail the audit. Lower ones are reported by `npm audit` but never block. */
export const FAILING_SEVERITIES = ['high', 'critical'];

/**
 * The advisories of an `npm audit --json` report, one per advisory and package (a package that
 * is only vulnerable through another one has no advisory of its own: the advisory is listed
 * where it applies).
 *
 * @param {{ vulnerabilities?: Record<string, { via: unknown[]; nodes?: string[] }> }} report
 * @returns {{ id: string; package: string; severity: string; title: string; url: string; range: string; nodes: string[] }[]}
 */
export function listAdvisories(report) {
  const found = new Map();
  for (const vulnerability of Object.values(report.vulnerabilities ?? {})) {
    for (const via of vulnerability.via) {
      if (typeof via !== 'object' || via === null || !('url' in via)) continue;
      const id = String(via.url).split('/').pop() ?? String(via.url);
      const key = `${id}\u0000${via.name}`;
      const entry = found.get(key) ?? {
        id,
        package: String(via.name),
        severity: String(via.severity),
        title: String(via.title),
        url: String(via.url),
        range: String(via.range),
        nodes: [],
      };
      for (const node of vulnerability.nodes ?? []) {
        if (!entry.nodes.includes(node)) entry.nodes.push(node);
      }
      found.set(key, entry);
    }
  }
  return [...found.values()];
}

/**
 * Checks the shape of the exceptions of one project: an advisory id and the reason why it is
 * accepted. Throws on anything else, so that an exception cannot be added without a reason.
 *
 * @param {unknown} exceptions
 * @returns {{ id: string; reason: string }[]}
 */
export function validateExceptions(exceptions) {
  if (!Array.isArray(exceptions)) throw new Error('The exceptions of a project must be a list');
  return exceptions.map((exception, index) => {
    const { id, reason } = /** @type {Record<string, unknown>} */ (exception ?? {});
    if (typeof id !== 'string' || !/^GHSA(-[2-9cfghjmpqrvwx]{4}){3}$/.test(id)) {
      throw new Error(`Exception #${String(index + 1)}: "id" must be a GHSA identifier`);
    }
    if (typeof reason !== 'string' || reason.trim().length < 20) {
      throw new Error(`Exception ${id}: "reason" must explain why the advisory is accepted`);
    }
    return { id, reason };
  });
}

/**
 * @param {Parameters<typeof listAdvisories>[0]} report
 * @param {{ id: string; reason: string }[]} exceptions
 */
export function evaluateAudit(report, exceptions) {
  const advisories = listAdvisories(report);
  const accepted = new Set(exceptions.map((exception) => exception.id));
  const failing = advisories.filter((advisory) => FAILING_SEVERITIES.includes(advisory.severity));

  return {
    /** High or critical advisories nobody accepted: they fail the audit. */
    blocking: failing.filter((advisory) => !accepted.has(advisory.id)),
    /** High or critical advisories that are accepted, with their reason. */
    ignored: failing
      .filter((advisory) => accepted.has(advisory.id))
      .map((advisory) => ({
        ...advisory,
        reason: exceptions.find((exception) => exception.id === advisory.id)?.reason ?? '',
      })),
    /** Exceptions that no longer match a high or critical advisory: to be removed. */
    stale: exceptions.filter(
      (exception) => !failing.some((advisory) => advisory.id === exception.id),
    ),
    /** The advisories below the failing severities, only reported. */
    belowThreshold: advisories.filter(
      (advisory) => !FAILING_SEVERITIES.includes(advisory.severity),
    ),
  };
}
