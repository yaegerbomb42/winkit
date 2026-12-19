/* Unit tests for the neutral auth user store (users.mjs). */
import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MAX_USERS, findUser, getOrCreateUser } from "../users.mjs";

describe("getOrCreateUser", () => {
  it("creates a neutral profile with a user_ uid", () => {
    const state = {};
    const user = getOrCreateUser(state, { email: "Foo@Example.com", username: "Foo" });
    assert.match(user.uid, /^user_/);
    assert.equal(user.email, "foo@example.com");
    assert.equal(user.username, "Foo");
    assert.equal(state.users[user.uid], user);
    // No game-economy fields ride along anymore.
    for (const field of ["zoins", "free_packs", "icons", "skins", "rank_points", "daily_quests"]) {
      assert.equal(field in user, false, field);
    }
  });

  it("reuses by uid, then by email (case-insensitive)", () => {
    const state = { users: {} };
    const first = getOrCreateUser(state, { email: "a@example.com" });
    assert.equal(getOrCreateUser(state, { uid: first.uid }), first);
    assert.equal(getOrCreateUser(state, { email: "A@EXAMPLE.COM" }), first);
    assert.equal(Object.keys(state.users).length, 1);
  });

  it("derives username/email defaults when absent", () => {
    const state = { users: {} };
    const byEmail = getOrCreateUser(state, { email: "someone@example.com" });
    assert.equal(byEmail.username, "someone");
    const anonymous = getOrCreateUser(state, { uid: "user-fixed" });
    assert.equal(anonymous.email, "user-fixed@yaeger.local");
  });

  it("caps minting at MAX_USERS but still returns existing users", () => {
    const state = { users: {} };
    for (let i = 0; i < MAX_USERS; i++) {
      state.users[`user-${i}`] = { uid: `user-${i}`, email: `u${i}@example.com`, username: `u${i}` };
    }
    assert.equal(getOrCreateUser(state, { email: "new@example.com" }), null);
    assert.equal(getOrCreateUser(state, { email: "u7@example.com" }).uid, "user-7");
    assert.equal(getOrCreateUser(state, { uid: "user-9" }).uid, "user-9");
  });

  it("repairs a malformed state.users", () => {
    const state = { users: [] };
    const user = getOrCreateUser(state, { email: "x@example.com" });
    assert.equal(state.users[user.uid], user);
  });
});

describe("findUser", () => {
  it("looks up without creating", () => {
    const state = { users: {} };
    assert.equal(findUser(state, "user-nope"), null);
    assert.equal(findUser(state, ""), null);
    assert.deepEqual(state.users, {});
    const user = getOrCreateUser(state, { email: "y@example.com" });
    assert.equal(findUser(state, user.uid), user);
  });
});
