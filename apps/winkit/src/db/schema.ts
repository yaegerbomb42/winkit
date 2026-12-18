// Drizzle PostgreSQL schema (docs/notes/05) + accounts.
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

/* ───────────── accounts ───────────── */

export const users = pgTable("users", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  passwordHash: text("password_hash").notNull(),
  /** 'admin' | 'user' */
  role: text("role").notNull().default("user"),
  /** 'free' | 'paid' */
  tier: text("tier").notNull().default("free"),
  /** 'local' | 'vps' */
  computeMode: text("compute_mode").notNull().default("local"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Login sessions (named auth_sessions so it does not collide with agent chat sessions). */
export const authSessions = pgTable(
  "auth_sessions",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    tokenHash: text("token_hash").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("auth_sessions_token_hash_idx").on(t.tokenHash), index("auth_sessions_user_idx").on(t.userId)],
);

/* ───────────── agent persistence ───────────── */

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    /** Account owner (users.id) or "local". */
    ownerId: text("owner_id").notNull().default("local"),
    title: text("title").notNull().default("New session"),
    workspaceId: text("workspace_id").notNull().default("default"),
    claudeSessionId: text("claude_session_id"),
    providerProfileId: text("provider_profile_id"),
    /** Fork lineage (CHRONOS): set when this session was forked from a parent's timeline step. */
    parentSessionId: text("parent_session_id"),
    forkedFromStep: integer("forked_from_step"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
    archivedAt: timestamp("archived_at", { withTimezone: true }),
    /** Pinned sessions sort first in the history drawer. */
    pinned: boolean("pinned").notNull().default(false),
  },
  (t) => [index("sessions_owner_idx").on(t.ownerId, t.updatedAt), index("sessions_parent_idx").on(t.parentSessionId)],
);

export const runs = pgTable(
  "runs",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    /** running | paused | completed | error | stopped */
    status: text("status").notNull().default("running"),
    prompt: text("prompt").notNull().default(""),
    configSnapshot: jsonb("config_snapshot"),
    stats: jsonb("stats"),
    lastSeq: integer("last_seq").notNull().default(0),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [index("runs_session_idx").on(t.sessionId, t.startedAt)],
);

export const runEvents = pgTable(
  "run_events",
  {
    id: text("id").primaryKey(),
    runId: text("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    kind: text("kind").notNull().default("event"),
    tag: text("tag"),
    text: text("text"),
    detail: text("detail"),
    err: boolean("err").notNull().default(false),
    rawPayload: jsonb("raw_payload"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("run_events_run_seq_idx").on(t.runId, t.seq)],
);

export const contexts = pgTable(
  "contexts",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    runId: text("run_id"),
    /** repo | file | image */
    kind: text("kind").notNull(),
    label: text("label").notNull(),
    /** attached | agent */
    source: text("source").notNull().default("attached"),
    uri: text("uri"),
    metadata: jsonb("metadata"),
    pinned: boolean("pinned").notNull().default(false),
    removedAt: timestamp("removed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("contexts_session_kind_label_idx").on(t.sessionId, t.kind, t.label)],
);

export const checkpoints = pgTable(
  "checkpoints",
  {
    id: text("id").primaryKey(),
    sessionId: text("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    runId: text("run_id"),
    seq: integer("seq"),
    label: text("label").notNull().default(""),
    claudeSessionId: text("claude_session_id"),
    gitRef: text("git_ref"),
    contextSnapshot: jsonb("context_snapshot"),
    statsSnapshot: jsonb("stats_snapshot"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("checkpoints_session_idx").on(t.sessionId, t.createdAt)],
);
