// Deterministic browser verifier over a captured snapshot
// { url, status, title, html, text }. Never opens a network connection.

const vote = (verdict, confidence, reasons = [], evidence = []) =>
  ({ verdict, confidence, reasons, evidence });

const ERROR_MARKERS = [
  "404 not found", "500 internal", "err_connection", "this site can't be reached",
  "access denied", "captcha",
];

export function browserVerifier({ id = "browser" } = {}) {
  return {
    id, kind: "browser",
    verify(claim) {
      const snap = claim?.snapshot ?? claim?.page ?? null;
      if (!snap || typeof snap !== "object") return vote("abstain", 0, ["no browser snapshot"]);
      const expect = claim?.expect ?? {};
      const reasons = [];
      const hay = `${snap.title ?? ""}\n${snap.text ?? ""}\n${snap.html ?? ""}`.toLowerCase();

      if (expect.url && String(snap.url ?? "") !== String(expect.url)
        && !String(snap.url ?? "").startsWith(String(expect.url))) {
        reasons.push(`url ${snap.url ?? "(missing)"} != ${expect.url}`);
      }
      if (expect.status != null && Number(snap.status) !== Number(expect.status)) {
        reasons.push(`status ${snap.status} != ${expect.status}`);
      }
      if (expect.title && !String(snap.title ?? "").includes(expect.title)) {
        reasons.push(`title missing: ${expect.title}`);
      }
      for (const s of expect.contains ?? []) {
        if (!hay.includes(String(s).toLowerCase())) reasons.push(`page missing: ${s}`);
      }
      for (const s of expect.notContains ?? []) {
        if (hay.includes(String(s).toLowerCase())) reasons.push(`page contains forbidden: ${s}`);
      }
      if (expect.noErrorPage !== false) {
        for (const m of ERROR_MARKERS) {
          if (hay.includes(m)) { reasons.push(`error-page marker: ${m}`); break; }
        }
      }
      if (expect.selectorText) {
        for (const [sel, text] of Object.entries(expect.selectorText)) {
          if (!String(snap.html ?? "").includes(sel) && !hay.includes(String(text).toLowerCase())) {
            reasons.push(`selector ${sel} / text ${text} not found`);
          }
        }
      }
      return reasons.length
        ? vote("reject", 1, reasons, [{ url: snap.url, status: snap.status }])
        : vote("accept", 1, ["browser snapshot checks passed"],
          [{ url: snap.url, status: snap.status }]);
    },
  };
}
