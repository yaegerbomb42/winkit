/**
 * Email, messages, and contacts. Search/read/draft never leave the process.
 * External send is approval-gated and recorded in an exactly-once ledger:
 * the same idempotency key returns the original receipt and does not
 * re-dispatch — including concurrent sends, which coalesce onto the one
 * in-flight dispatch instead of each calling the transport. Reusing a key
 * with a different payload is a conflict, never a false duplicate. The key
 * is handed to the transport so a provider can dedupe a retry after an
 * ambiguous failure. Timezone-scheduled sends convert via calendar.mjs and
 * fire once when due.
 */
import crypto from "node:crypto";
import { zonedLocalToUtcMs, canonicalTimeZone } from "./calendar.mjs";

const EMAIL_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

export function validateEmail(input) {
  if (typeof input !== "string") return null;
  const email = input.trim().toLowerCase();
  return email.length <= 254 && EMAIL_RE.test(email) ? email : null;
}

export function createSendLedger() {
  const rows = new Map();
  return {
    get(key) { return rows.get(key) || null; },
    has(key) { return rows.has(key); },
    record(key, receipt) {
      if (rows.has(key)) return { duplicate: true, receipt: rows.get(key) };
      const row = { ...receipt, idempotencyKey: key, recordedAt: receipt.recordedAt ?? Date.now() };
      rows.set(key, row);
      return { duplicate: false, receipt: row };
    },
    list() { return [...rows.values()]; },
  };
}

export function createCommsHub({
  transport = null, ledger = createSendLedger(), now = () => Date.now(),
} = {}) {
  const contacts = new Map();
  const mailbox = [];
  const threads = new Map();
  const drafts = new Map();
  const scheduled = new Map();
  let seq = 0;

  const requireApproval = (approval, what) => {
    if (approval !== true) {
      const err = new Error(what + " requires approval");
      err.code = "APPROVAL_REQUIRED";
      throw err;
    }
  };

  const inflight = new Map();

  const dispatch = async (key, payload) => {
    if (typeof key !== "string" || !key || key.length > 200) {
      throw new Error("idempotencyKey must be a string of 1-200 characters");
    }
    const fingerprint = crypto.createHash("sha256")
      .update(JSON.stringify([payload.channel, payload.to, payload.subject ?? null, payload.body ?? "", payload.threadId ?? null]))
      .digest("hex");
    const conflict = () => {
      const err = new Error("idempotencyKey conflict: key already used with a different payload");
      err.code = "IDEMPOTENCY_CONFLICT";
      return err;
    };
    const prior = ledger.get(key);
    if (prior) {
      // Rows recorded before fingerprints existed cannot be verified; they
      // still dedupe rather than risk a second external send.
      if (prior.fingerprint && prior.fingerprint !== fingerprint) throw conflict();
      return { duplicate: true, sent: false, receipt: prior };
    }
    const flying = inflight.get(key);
    if (flying) {
      if (flying.fingerprint !== fingerprint) throw conflict();
      const settled = await flying.promise;
      return { duplicate: true, sent: false, receipt: settled.receipt };
    }
    const promise = (async () => {
      if (typeof transport !== "function") throw new Error("no comms transport configured; refusing to fake delivery");
      const receipt = await transport({ ...payload, idempotencyKey: key });
      if (!receipt || !receipt.id) throw new Error("transport returned no message id");
      const stored = ledger.record(key, {
        id: receipt.id, channel: payload.channel, to: payload.to,
        threadId: payload.threadId || null, at: now(), fingerprint,
      });
      return { duplicate: stored.duplicate, sent: !stored.duplicate, receipt: stored.receipt };
    })();
    inflight.set(key, { fingerprint, promise });
    try {
      return await promise;
    } finally {
      if (inflight.get(key)?.promise === promise) inflight.delete(key);
    }
  };

  return {
    ledger,
    upsertContact(contact) {
      const email = contact.email ? validateEmail(contact.email) : null;
      if (contact.email && !email) throw new Error("invalid contact email");
      const id = contact.id || email || `ctc-${++seq}`;
      const row = { id, name: String(contact.name || "").trim() || id, email, phone: contact.phone ? String(contact.phone) : null };
      contacts.set(id, row);
      return { ...row };
    },
    searchContacts(query) {
      const q = String(query || "").toLowerCase();
      return [...contacts.values()].filter((c) => !q || c.name.toLowerCase().includes(q) || (c.email || "").includes(q) || (c.phone || "").includes(q));
    },
    draftEmail({ to, subject, body, threadId = null } = {}) {
      const addr = validateEmail(to);
      if (!addr) throw new Error("invalid recipient");
      const id = `draft-${++seq}`;
      const draft = { id, channel: "email", to: addr, subject: String(subject || ""), body: String(body || ""), threadId, createdAt: now() };
      drafts.set(id, draft);
      return { ...draft };
    },
    searchEmail(query) {
      const q = String(query || "").toLowerCase();
      return mailbox.filter((m) => !q || m.subject.toLowerCase().includes(q) || m.body.toLowerCase().includes(q) || m.to.includes(q));
    },
    readEmail(id) { return mailbox.find((m) => m.id === id) || drafts.get(id) || null; },
    ingestEmail(msg) {
      const row = { id: msg.id || `in-${++seq}`, channel: "email", from: msg.from, to: validateEmail(msg.to) || msg.to, subject: msg.subject || "", body: msg.body || "", threadId: msg.threadId || null, at: now() };
      mailbox.push(row);
      return { ...row };
    },
    async sendEmail({ draftId, to, subject, body, threadId = null, idempotencyKey, approval } = {}) {
      requireApproval(approval, "email send");
      const draft = draftId ? drafts.get(draftId) : null;
      // A named draft that does not exist must refuse, not silently fall
      // back to inline recipient fields the approver never saw.
      if (draftId && !draft) throw new Error("draft not found: " + String(draftId).slice(0, 80));
      const payload = {
        channel: "email",
        to: validateEmail(draft?.to || to),
        subject: draft?.subject ?? String(subject || ""),
        body: draft?.body ?? String(body || ""),
        threadId: draft?.threadId || threadId,
      };
      if (!payload.to) throw new Error("invalid recipient");
      const result = await dispatch(idempotencyKey, payload);
      if (result.sent) mailbox.push({ id: result.receipt.id, ...payload, at: now() });
      return result;
    },
    draftMessage({ channel = "message", to, body, threadId = null } = {}) {
      if (!String(to || "").trim()) throw new Error("message recipient required");
      const tid = threadId || `thr-${++seq}`;
      const id = `mdraft-${++seq}`;
      const draft = { id, channel, to: String(to), body: String(body || ""), threadId: tid, createdAt: now() };
      drafts.set(id, draft);
      if (!threads.has(tid)) threads.set(tid, []);
      return { ...draft };
    },
    readThread(threadId) { return [...(threads.get(threadId) || [])]; },
    async sendMessage({ draftId, channel = "message", to, body, threadId = null, idempotencyKey, approval } = {}) {
      requireApproval(approval, "message send");
      const draft = draftId ? drafts.get(draftId) : null;
      if (draftId && !draft) throw new Error("draft not found: " + String(draftId).slice(0, 80));
      const payload = {
        channel: draft?.channel || channel,
        to: draft?.to || String(to || ""),
        body: draft?.body ?? String(body || ""),
        // Deterministic fallback thread: a retry with the same key must
        // fingerprint identically, or exactly-once reads as a conflict.
        threadId: draft?.threadId || threadId
          || "thr-" + crypto.createHash("sha256").update(String(idempotencyKey)).digest("hex").slice(0, 12),
      };
      if (!payload.to) throw new Error("message recipient required");
      const result = await dispatch(idempotencyKey, payload);
      if (result.sent) {
        const list = threads.get(payload.threadId) || [];
        list.push({ id: result.receipt.id, ...payload, at: now() });
        threads.set(payload.threadId, list);
      }
      return result;
    },
    scheduleSend({ kind = "email", local, timeZone, payload, idempotencyKey }) {
      if (typeof idempotencyKey !== "string" || !idempotencyKey || idempotencyKey.length > 200) {
        throw new Error("idempotencyKey must be a string of 1-200 characters");
      }
      const tz = canonicalTimeZone(timeZone);
      if (!tz) throw new Error("timeZone must be an IANA name");
      const dueAt = zonedLocalToUtcMs(local, tz);
      const job = { id: `sch-${++seq}`, kind, dueAt, timeZone: tz, local, payload: { ...payload, idempotencyKey }, status: "scheduled" };
      scheduled.set(job.id, job);
      return { ...job };
    },
    async tick(nowMs = now()) {
      const fired = [];
      for (const job of scheduled.values()) {
        if (job.status !== "scheduled" || job.dueAt > nowMs) continue;
        // Claim before awaiting: a concurrent tick must not fire the same
        // job a second time while the first dispatch is in flight.
        job.status = "sending";
        const send = job.kind === "message" ? this.sendMessage.bind(this) : this.sendEmail.bind(this);
        try {
          const result = await send({ ...job.payload, approval: job.payload.approval });
          job.status = "sent";
          job.result = result;
          fired.push({ id: job.id, result });
        } catch (e) {
          job.status = e.code === "APPROVAL_REQUIRED" ? "blocked" : "failed";
          job.error = String(e.message || e);
          fired.push({ id: job.id, error: job.error, status: job.status });
        }
      }
      return fired;
    },
    listScheduled() { return [...scheduled.values()].map((j) => ({ ...j })); },
  };
}

const obj = (properties, required = []) => ({ type: "object", required, properties });

export function commsTools({ hub = null } = {}) {
  const comms = hub || createCommsHub();
  return [
    {
      id: "comms.email", category: "comms", status: "implemented", version: "1.0.0",
      description: "Search, read, or draft email; sending is external-send, approval-gated, and exactly-once by idempotency key.",
      permissions: ["credentials", "external-send"], costCredits: 0, latencyP50Ms: 20, latencyP95Ms: 400, reliability: 0.92,
      verification: "message id on send",
      input: obj({
        action: { type: "string", enum: ["search", "read", "draft", "send", "schedule"] },
        query: { type: "string" }, id: { type: "string" }, draftId: { type: "string" },
        to: { type: "string" }, subject: { type: "string" }, body: { type: "string" },
        threadId: { type: "string" }, idempotencyKey: { type: "string" }, approval: { type: "boolean" },
        local: { type: "string" }, timeZone: { type: "string" },
      }, ["action"]),
      output: { type: "object" },
      handler: async (input) => {
        switch (input.action) {
          case "search": return { messages: comms.searchEmail(input.query) };
          case "read": return { message: comms.readEmail(input.id) };
          case "draft": return { draft: comms.draftEmail(input) };
          case "send": return comms.sendEmail(input);
          case "schedule": return { job: comms.scheduleSend({ kind: "email", local: input.local, timeZone: input.timeZone, payload: input, idempotencyKey: input.idempotencyKey }) };
          default: throw new Error("unknown email action");
        }
      },
    },
    {
      id: "comms.message", category: "comms", status: "implemented", version: "1.0.0",
      description: "Draft or send a threaded message on a connected channel; send is approval-gated and exactly-once.",
      permissions: ["credentials", "external-send"], costCredits: 0, latencyP50Ms: 20, latencyP95Ms: 400, reliability: 0.92,
      verification: "delivery receipt",
      input: obj({
        action: { type: "string", enum: ["draft", "send", "thread"] },
        draftId: { type: "string" }, to: { type: "string" }, body: { type: "string" },
        threadId: { type: "string" }, channel: { type: "string" },
        idempotencyKey: { type: "string" }, approval: { type: "boolean" },
      }, ["action"]),
      output: { type: "object" },
      handler: async (input) => {
        switch (input.action) {
          case "draft": return { draft: comms.draftMessage(input) };
          case "send": return comms.sendMessage(input);
          case "thread": return { messages: comms.readThread(input.threadId) };
          default: throw new Error("unknown message action");
        }
      },
    },
    {
      id: "comms.contacts", category: "comms", status: "implemented", version: "1.0.0",
      description: "Create or search local contacts used by email and message drafts; never sends by itself.",
      permissions: ["credentials"], costCredits: 0, latencyP50Ms: 5, latencyP95Ms: 40, reliability: 0.98,
      verification: "contact id readback",
      input: obj({
        action: { type: "string", enum: ["upsert", "search"] },
        id: { type: "string" }, name: { type: "string" }, email: { type: "string" },
        phone: { type: "string" }, query: { type: "string" },
      }, ["action"]),
      output: { type: "object" },
      handler: (input) => input.action === "upsert" ? { contact: comms.upsertContact(input) } : { contacts: comms.searchContacts(input.query) },
    },
  ];
}
