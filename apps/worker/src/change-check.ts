import {
  type ChangeBaseline,
  type ChangeCheckResult,
  type InspectionReport,
  computeDualHash,
  evaluateChange,
  runInspection,
} from '@actionguard/core';

export class ChangeCheckInputError extends Error {}

export interface ChangeCheckInput {
  url?: unknown;
  schema_sha256?: unknown;
  descriptions_sha256?: unknown;
}

function parsePin(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  const pin = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{64}$/.test(pin)) {
    throw new ChangeCheckInputError(`${field} must be a 64-character hex SHA-256`);
  }
  return pin;
}

/**
 * The last version ActionGuard observed for a publicly listed endpoint.
 * Unlisted services return null so their hashes are never disclosed.
 */
async function queryRecordedBaseline(
  db: D1Database | undefined,
  url: string,
): Promise<ChangeBaseline | null> {
  if (!db) return null;
  try {
    const endpoint = await db
      .prepare(
        `SELECT e.id, e.current_schema_sha256, e.current_descriptions_sha256
         FROM service_endpoints e
         JOIN services s ON s.id = e.service_id
         WHERE e.url = ? AND s.listed = 1
         LIMIT 1`,
      )
      .bind(url)
      .first<{
        id: string;
        current_schema_sha256: string | null;
        current_descriptions_sha256: string | null;
      }>();
    if (!endpoint) return null;

    const snapshot = await db
      .prepare(
        `SELECT schema_sha256, descriptions_sha256, tool_count, observed_at
         FROM snapshots WHERE endpoint_id = ?
         ORDER BY REPLACE(observed_at, 'T', ' ') DESC, rowid DESC LIMIT 1`,
      )
      .bind(endpoint.id)
      .first<{
        schema_sha256: string;
        descriptions_sha256: string;
        tool_count: number;
        observed_at: string;
      }>();

    // The hash of an empty catalog records a failed read, not an approved version.
    const empty = (await computeDualHash([])).schema_sha256;
    const schema = snapshot?.schema_sha256 ?? endpoint.current_schema_sha256;
    const descriptions = snapshot?.descriptions_sha256 ?? endpoint.current_descriptions_sha256;
    if (!schema || !descriptions || schema === empty) return null;

    return {
      source: 'recorded',
      schema_sha256: schema,
      descriptions_sha256: descriptions,
      recorded_at: snapshot?.observed_at ?? null,
    };
  } catch {
    return null;
  }
}

/** Read-only: inspects the live server and compares. Nothing is stored. */
export async function runChangeCheck(
  input: ChangeCheckInput,
  options: { db?: D1Database; fetchFn?: typeof fetch },
): Promise<{ result: ChangeCheckResult; report: InspectionReport }> {
  const url = typeof input.url === 'string' ? input.url.trim() : '';
  if (!/^https?:\/\//i.test(url)) {
    throw new ChangeCheckInputError('url must be an http(s) MCP endpoint URL');
  }
  const schema = parsePin(input.schema_sha256, 'schema_sha256');
  const descriptions = parsePin(input.descriptions_sha256, 'descriptions_sha256');

  let report: InspectionReport;
  try {
    report = await runInspection(url, { fetchFn: options.fetchFn });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.startsWith('Target URL rejected')) throw new ChangeCheckInputError(msg);
    throw err;
  }

  const baseline: ChangeBaseline | null =
    schema || descriptions
      ? { source: 'pinned', schema_sha256: schema, descriptions_sha256: descriptions }
      : await queryRecordedBaseline(options.db, url);

  return { result: evaluateChange(report, baseline), report };
}
