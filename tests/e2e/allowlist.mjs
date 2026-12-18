// Allowlist for pre-existing, intentional quirks in the current tree.
//
// Rules (enforced by the tests):
// - Every entry MUST carry a `reason` explaining why it is not a real
//   problem today. Prefer fixing a genuine broken reference over allowlisting.
// - A stale entry (one that no longer matches any finding) FAILS the suite,
//   so remove entries when the underlying issue is fixed.
// - Matching is exact per entry: a broken ref matches on { file, ref };
//   a secret hit matches on { file, pattern } (the pattern *name* from
//   lib/secrets.mjs, never a secret value); a filename matches on { file }.
//
// Entries below were audited against the tree on 2026-12-16.

/** Broken local refs that are pre-existing serving quirks, not breakage. */
export const BROKEN_REF_ALLOWLIST = [];

/** Secret-pattern hits that are obvious non-secrets (labelled test fixtures). */
export const SECRET_ALLOWLIST = [
  {
    file: "apps/winkit/tests/checkpoints.test.mjs",
    pattern: "private-key",
    reason:
      "Test fixture: a checkpoint test writes only the BEGIN PRIVATE KEY header line into a temp workspace to prove secret files are excluded from snapshots. No key material.",
  },
  {
    file: "server/winkit/tests/checkpoints.test.mjs",
    pattern: "private-key",
    reason:
      "Mirror of the apps/winkit fixture: writes only the BEGIN PRIVATE KEY header line into a temp workspace to prove secret files are excluded from snapshots. No key material.",
  },
  {
    file: "apps/winkit/tests/chronos-timeline.test.mjs",
    pattern: "anthropic-key",
    reason:
      "Labelled fixture constant (TESTSECRETVALUE) used to prove secrets survive checkpoint rollback exclusion logic in tests. Not a real credential.",
  },
  {
    file: "server/winkit/tests/chronos-timeline.test.mjs",
    pattern: "anthropic-key",
    reason:
      "Mirror of the apps/winkit fixture: labelled TESTSECRETVALUE constant in tests. Not a real credential.",
  },
  {
    file: "apps/winkit/tests/connectors-proxy.test.mjs",
    pattern: "slack-token",
    reason:
      "Labelled fake connector credentials object in tests (values are obviously fake: fake-slack-token-… style placeholders). Not real tokens.",
  },
  {
    file: "server/winkit/tests/connectors-proxy.test.mjs",
    pattern: "slack-token",
    reason:
      "Mirror of the apps/winkit fixture: labelled fake connector credentials in tests. Not real tokens.",
  },
  {
    file: "server/winkit/tests/connectors-hardening.test.mjs",
    pattern: "slack-token",
    reason:
      "Labelled fake Slack bot-token fixtures in redaction tests (obvious placeholder values used only to prove redaction). Not real tokens.",
  },
  {
    file: "server/winkit/tests/ignition.test.mjs",
    pattern: "anthropic-key",
    reason:
      "Alphabet-sequence fixture fed to parsePastedKeys prefix detection in tests (…-abcdefghijklmnopqrstuvwxyz). Not a real credential.",
  },
];

/** Forbidden filenames that are intentional. Currently none. */
export const FILENAME_ALLOWLIST = [
  // Example (do not enable without a reason):
  // { file: "path/to/example.pem", reason: "public test certificate, not a private key" },
];

export function isAllowlistedBrokenRef(file, ref) {
  return BROKEN_REF_ALLOWLIST.find((e) => e.file === file && e.ref === ref);
}

export function isAllowlistedSecret(file, pattern) {
  return SECRET_ALLOWLIST.find((e) => e.file === file && e.pattern === pattern);
}

export function isAllowlistedFilename(file) {
  return FILENAME_ALLOWLIST.find((e) => e.file === file);
}
