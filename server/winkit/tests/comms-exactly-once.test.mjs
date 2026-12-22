import test from "node:test";
import assert from "node:assert/strict";
import { createCommsHub } from "../daemon/tools/comms.mjs";

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
};

test("concurrent sends with one idempotency key dispatch once", async () => {
  const gate = deferred();
  const calls = [];
  const hub = createCommsHub({
    transport: async (p) => { calls.push(p); await gate.promise; return { id: "m1" }; },
  });
  const send = () => hub.sendEmail({
    to: "ada@example.com", subject: "hi", body: "hello",
    idempotencyKey: "k-concurrent", approval: true,
  });
  const first = send();
  const second = send();
  gate.resolve();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(calls.length, 1, "transport must be called exactly once");
  assert.equal(a.sent, true);
  assert.equal(b.sent, false);
  assert.equal(b.duplicate, true);
  assert.equal(b.receipt.id, "m1");
  // The transport receives the key so a provider can dedupe a retry after
  // an ambiguous failure (accepted, then the connection dropped).
  assert.equal(calls[0].idempotencyKey, "k-concurrent");
});

test("concurrent reuse of a key with a different payload conflicts, never sends twice", async () => {
  const gate = deferred();
  const calls = [];
  const hub = createCommsHub({
    transport: async (p) => { calls.push(p); await gate.promise; return { id: "m1" }; },
  });
  const first = hub.sendEmail({
    to: "ada@example.com", subject: "hi", body: "hello",
    idempotencyKey: "k-conflict", approval: true,
  });
  const second = hub.sendEmail({
    to: "bob@example.com", subject: "hi", body: "hello",
    idempotencyKey: "k-conflict", approval: true,
  });
  gate.resolve();
  await first;
  await assert.rejects(second, /idempotency.*conflict|different payload/i);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].to, "ada@example.com");
});

test("sequential reuse of a key with a different payload conflicts instead of a false duplicate", async () => {
  const calls = [];
  const hub = createCommsHub({ transport: async (p) => { calls.push(p); return { id: "m" + calls.length }; } });
  await hub.sendMessage({ to: "bob", body: "ping", idempotencyKey: "k-seq", approval: true });
  await assert.rejects(
    () => hub.sendMessage({ to: "carol", body: "ping", idempotencyKey: "k-seq", approval: true }),
    /idempotency.*conflict|different payload/i,
  );
  const dup = await hub.sendMessage({ to: "bob", body: "ping", idempotencyKey: "k-seq", approval: true });
  assert.equal(dup.duplicate, true);
  assert.equal(calls.length, 1);
});

test("concurrent tick fires a due scheduled send once", async () => {
  const gate = deferred();
  let calls = 0;
  const hub = createCommsHub({
    transport: async () => { calls++; await gate.promise; return { id: "s1" }; },
  });
  hub.scheduleSend({
    kind: "email", local: "2020-01-01 09:00", timeZone: "UTC",
    idempotencyKey: "due-concurrent",
    payload: { to: "ada@example.com", subject: "s", body: "b", approval: true },
  });
  const t1 = hub.tick(Date.now());
  const t2 = hub.tick(Date.now());
  gate.resolve();
  const [f1, f2] = await Promise.all([t1, t2]);
  assert.equal(calls, 1, "scheduled send must dispatch exactly once");
  assert.equal(f1.length + f2.length, 1, "only one tick reports the job");
  assert.equal(hub.listScheduled()[0].status, "sent");
});

test("a missing draft refuses instead of falling back to inline recipient fields", async () => {
  const calls = [];
  const hub = createCommsHub({ transport: async (p) => { calls.push(p); return { id: "m1" }; } });
  await assert.rejects(
    () => hub.sendEmail({
      draftId: "draft-999", to: "other@example.com", subject: "s", body: "b",
      idempotencyKey: "k-draft", approval: true,
    }),
    /draft not found/i,
  );
  await assert.rejects(
    () => hub.sendMessage({
      draftId: "mdraft-999", to: "other", body: "b",
      idempotencyKey: "k-draft-2", approval: true,
    }),
    /draft not found/i,
  );
  assert.equal(calls.length, 0);
});

test("a failed dispatch rejects every waiter and frees the key for an honest retry", async () => {
  const gate = deferred();
  let calls = 0;
  const hub = createCommsHub({
    transport: async () => {
      calls++;
      if (calls === 1) { await gate.promise; throw new Error("transport down"); }
      return { id: "retry-1" };
    },
  });
  const send = () => hub.sendEmail({
    to: "ada@example.com", subject: "s", body: "b",
    idempotencyKey: "k-retry", approval: true,
  });
  const first = send();
  const second = send();
  gate.resolve();
  await assert.rejects(first, /transport down/);
  await assert.rejects(second, /transport down/);
  const retry = await send();
  assert.equal(retry.sent, true);
  assert.equal(calls, 2);
});

test("idempotency keys must be bounded strings", async () => {
  const hub = createCommsHub({ transport: async () => ({ id: "m1" }) });
  for (const bad of ["", "x".repeat(201), 42, { k: 1 }, null, undefined]) {
    await assert.rejects(
      () => hub.sendEmail({ to: "ada@example.com", subject: "s", body: "b", idempotencyKey: bad, approval: true }),
      /idempotencyKey/,
    );
  }
  assert.throws(
    () => hub.scheduleSend({
      kind: "email", local: "2020-01-01 09:00", timeZone: "UTC",
      idempotencyKey: "x".repeat(201),
      payload: { to: "ada@example.com", subject: "s", body: "b", approval: true },
    }),
    /idempotencyKey/,
  );
});
