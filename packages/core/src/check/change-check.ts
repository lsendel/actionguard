import type { InspectionReport } from '../types.js';

/** `unknown` means the comparison could not be made. Never treat it as a match. */
export type ChangeVerdict = 'match' | 'drift' | 'unknown';

export type ChangeCheckReason =
  | 'hashes_match'
  | 'partial_pin'
  | 'injection_findings'
  | 'hashes_differ'
  | 'no_baseline'
  | 'tools_unreadable'
  | 'tools_list_paginated';

export interface ChangeBaseline {
  /** `pinned`: supplied by the caller. `recorded`: last version ActionGuard observed. */
  source: 'pinned' | 'recorded';
  schema_sha256: string | null;
  descriptions_sha256: string | null;
  recorded_at?: string | null;
}

export interface HashComparison {
  baseline: string | null;
  observed: string | null;
  /** null when this hash was not compared. */
  changed: boolean | null;
}

export interface ChangeCheckResult {
  url: string;
  verdict: ChangeVerdict;
  action: 'proceed' | 'review';
  reason: ChangeCheckReason;
  message: string;
  baseline_source: 'pinned' | 'recorded' | null;
  baseline_recorded_at: string | null;
  schema: HashComparison;
  descriptions: HashComparison;
  tool_count: number;
  warnings: Array<{ tool: string; pattern: string; severity: 'fail' | 'warn' }>;
  checked_at: string;
}

const MESSAGES: Record<ChangeCheckReason, string> = {
  hashes_match: 'Schema and descriptions match the baseline.',
  partial_pin: 'The pinned hash matches, but only one of the two hashes was pinned.',
  injection_findings: 'Hashes match, but the tool text matches a prompt-injection pattern.',
  hashes_differ: 'The tool catalog differs from the baseline.',
  no_baseline: 'No baseline to compare with. Pin the observed hashes after reviewing the tools.',
  tools_unreadable:
    'No tools could be read (unreachable, login required, or empty list). Nothing was compared.',
  tools_list_paginated:
    'The server paginates tools/list. Only the first page was read, so nothing was compared.',
};

function compare(baseline: string | null, observed: string | null): HashComparison {
  return {
    baseline,
    observed,
    changed: baseline && observed ? baseline !== observed : null,
  };
}

/** Compares a live inspection against a baseline. Fails closed on anything it cannot verify. */
export function evaluateChange(
  report: InspectionReport,
  baseline: ChangeBaseline | null,
): ChangeCheckResult {
  const readable = report.tools.length > 0 && !report.toolsListPaginated;
  const schema = compare(
    baseline?.schema_sha256 ?? null,
    readable ? report.hashes.schema_sha256 : null,
  );
  const descriptions = compare(
    baseline?.descriptions_sha256 ?? null,
    readable ? report.hashes.descriptions_sha256 : null,
  );

  const warnings: ChangeCheckResult['warnings'] = [];
  for (const f of report.findings) {
    if (f.id.startsWith('injection_') && (f.status === 'fail' || f.status === 'warn')) {
      const details = f.details as { tool?: string; pattern?: string } | undefined;
      warnings.push({
        tool: details?.tool ?? '',
        pattern: details?.pattern ?? '',
        severity: f.status,
      });
    }
  }

  let verdict: ChangeVerdict = 'unknown';
  let reason: ChangeCheckReason;
  if (!readable) {
    reason = report.toolsListPaginated ? 'tools_list_paginated' : 'tools_unreadable';
  } else if (schema.changed === null && descriptions.changed === null) {
    reason = 'no_baseline';
  } else if (schema.changed || descriptions.changed) {
    verdict = 'drift';
    reason = 'hashes_differ';
  } else {
    verdict = 'match';
    if (warnings.length > 0) reason = 'injection_findings';
    else if (schema.changed === null || descriptions.changed === null) reason = 'partial_pin';
    else reason = 'hashes_match';
  }

  return {
    url: report.targetUrl,
    verdict,
    action: reason === 'hashes_match' ? 'proceed' : 'review',
    reason,
    message: MESSAGES[reason],
    baseline_source: baseline?.source ?? null,
    baseline_recorded_at: baseline?.recorded_at ?? null,
    schema,
    descriptions,
    tool_count: report.tools.length,
    warnings,
    checked_at: report.inspectedAt,
  };
}
