import assert from "node:assert/strict";

// run_checks flags the call as an error exactly when a check failed or did not run.
export function assertChecksFlag(res: { text: string; isError: boolean }): void {
  const m = /^Checks: (\d+)\/(\d+) passed/.exec(res.text);
  assert.ok(m, `missing run_checks summary header: ${res.text.slice(0, 80)}`);
  assert.equal(res.isError, m[1] !== m[2]);
}
