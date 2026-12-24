// Verifier society: heterogeneous checkers voting on a claim, calibrated
// by their measured track record, with adversarial challenge rounds and an
// escalation ladder instead of a single model's say-so.
//
// Verifiers are deliberately unlike each other — a schema check cannot be
// talked out of a type error, an arithmetic check cannot hallucinate a sum,
// a citation check grounds quotes in source text, a consistency check
// catches self-contradiction, and a cross-model jury brings independent
// judgment. The society weights each vote by log-odds of that verifier's
// Beta-posterior accuracy, so verifiers earn (and lose) influence only by
// being right when ground truth arrives (recordOutcome).
//
// Decision flow: vote -> if margin is thin or a heavyweight dissents, run
// adversarial challenge rounds (verifiers see each other's reasons and may
// flip; designated challengers attack the leading verdict) -> live
// hierarchy deterministic>tool>reconcile>user>independent-model>self-report
// -> k_eff SPRT on independent-model ballots -> escalate up the ladder
// [auto, challenge, jury, human] when stakes or uncertainty demand it.
// Self-report never accepts. A protected verification reserve is held
// until verify completes. Every verdict lands in an append-only ledger;
// false accepts, false rejects, and disagreement are accounted explicitly.
//
// Pure JS ESM, no dependencies. Clock injectable; verifiers may be async.

import { sprtDecision, verificationReserve } from "./math-core.mjs";
import {
  DETERMINISTIC_KINDS, tierOf, applyHierarchy, disagreementMetrics,
  registerTaskClassVerifiers,
} from "./verifiers/index.mjs";

export const VERIFIER_SOCIETY_VERSION = 1;
export const VERDICTS = Object.freeze(["accept", "reject", "abstain", "escalate"]);
export { DETERMINISTIC_KINDS, registerTaskClassVerifiers };

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const finite = (v) => typeof v === "number" && Number.isFinite(v);
const normText = (s) => String(s ?? "").toLowerCase().replace(/\s+/g, " ").trim();

export function claimHash(claim) {
  const s = typeof claim === "string" ? claim : stableStringify(claim ?? {});
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, "0");
}

function stableStringify(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const keys = Object.keys(value).sort((a, b) => a.localeCompare(b));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

const vote = (verdict, confidence, reasons = [], evidence = []) => ({
  verdict, confidence: clamp(finite(confidence) ? confidence : 0.5, 0, 1), reasons, evidence,
});

// A cast vote (accept/reject) with malformed confidence is not a vote at
// 0.5 — it is no vote. Returns the clamped confidence, or null if malformed.
const castConfidence = (verdict, confidence) => {
  if (verdict !== "accept" && verdict !== "reject") {
    return clamp(finite(confidence) ? confidence : 0, 0, 1);
  }
  return finite(confidence) ? clamp(confidence, 0, 1) : null;
};

// Reasons/evidence land in the append-only ledger and snapshots, so they are
// bounded and JSON-safe: a verifier returning a 5MB string, a function, a
// BigInt, or a circular object must not bloat or crash the verdict.
const MAX_REASONS = 20;
const MAX_REASON_CHARS = 500;
const MAX_EVIDENCE_ITEMS = 20;
const MAX_EVIDENCE_CHARS = 1000;

function sanitizeReasons(reasons) {
  const list = Array.isArray(reasons) ? reasons
    : reasons == null ? [] : [reasons];
  return list.slice(0, MAX_REASONS)
    .map((r) => String(r).slice(0, MAX_REASON_CHARS));
}

function sanitizeEvidenceValue(value, depth, seen) {
  if (value == null || typeof value === "boolean") return value ?? null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string") return value.slice(0, MAX_EVIDENCE_CHARS);
  if (typeof value !== "object") return `[${typeof value}]`; // function/symbol/bigint
  if (seen.has(value)) return "[circular]";
  if (depth >= 4) return "[truncated]";
  seen.add(value);
  const out = Array.isArray(value)
    ? value.slice(0, MAX_EVIDENCE_ITEMS).map((v) => sanitizeEvidenceValue(v, depth + 1, seen))
    : Object.fromEntries(Object.entries(value).slice(0, MAX_EVIDENCE_ITEMS)
      .map(([k, v]) => [String(k).slice(0, 100), sanitizeEvidenceValue(v, depth + 1, seen)]));
  seen.delete(value);
  return out;
}

function sanitizeEvidence(evidence) {
  if (!Array.isArray(evidence)) return [];
  return evidence.slice(0, MAX_EVIDENCE_ITEMS)
    .map((item) => sanitizeEvidenceValue(item, 0, new Set()));
}

// ---- arithmetic: a real evaluator, never eval() ---------------------------

/**
 * Evaluate an arithmetic expression (+ - * / % ^, parentheses, unary minus,
 * decimals) with a tokenizer + shunting-yard. Throws on malformed input,
 * unknown identifiers, or division by zero. No eval, no Function.
 */
export function evaluateArithmetic(expression) {
  const src = String(expression ?? "");
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (/[0-9.]/.test(ch)) {
      let j = i;
      let dots = 0;
      while (j < src.length && /[0-9.]/.test(src[j])) { if (src[j] === ".") dots++; j++; }
      const num = Number(src.slice(i, j));
      if (dots > 1 || !Number.isFinite(num)) throw new TypeError(`bad number in expression: ${src.slice(i, j)}`);
      tokens.push({ kind: "num", value: num });
      i = j;
      continue;
    }
    if ("+-*/%^()".includes(ch)) { tokens.push({ kind: ch }); i++; continue; }
    throw new TypeError(`unexpected character in expression: ${ch}`);
  }
  if (tokens.length === 0) throw new TypeError("empty expression");

  const precedence = { "+": 1, "-": 1, "*": 2, "/": 2, "%": 2, "^": 3, "u-": 4 };
  const rightAssoc = new Set(["^", "u-"]);
  const output = [];
  const ops = [];
  let prev = null; // previous token kind, to spot unary minus / malformed input
  for (const tok of tokens) {
    if (tok.kind === "num") {
      if (prev === "num" || prev === ")") throw new TypeError("missing operator between values");
      output.push(tok);
    } else if (tok.kind === "(") {
      if (prev === "num" || prev === ")") throw new TypeError("missing operator before (");
      ops.push(tok);
    } else if (tok.kind === ")") {
      if (prev === null || prev === "(" || "+-*/%^".includes(prev)) throw new TypeError("empty or dangling ()");
      let closed = false;
      while (ops.length) {
        const op = ops.pop();
        if (op.kind === "(") { closed = true; break; }
        output.push(op);
      }
      if (!closed) throw new TypeError("unbalanced parentheses");
    } else {
      let op = tok.kind;
      const unaryContext = prev === null || prev === "(" || "+-*/%^".includes(prev) || prev === "u-";
      if (op === "-" && unaryContext) op = "u-";
      else if (op === "+" && unaryContext) { prev = "+"; continue; } // unary plus: no-op
      else if (unaryContext) throw new TypeError(`operator ${op} has no left operand`);
      while (ops.length) {
        const top = ops[ops.length - 1];
        if (top.kind === "(") break;
        const pTop = precedence[top.kind];
        const pOp = precedence[op];
        if (pTop > pOp || (pTop === pOp && !rightAssoc.has(op))) output.push(ops.pop());
        else break;
      }
      ops.push({ kind: op });
      tok.kind = op;
    }
    prev = tok.kind;
  }
  if (prev === "(" || "+-*/%^".includes(prev)) throw new TypeError("expression ends with an operator");
  while (ops.length) {
    const op = ops.pop();
    if (op.kind === "(") throw new TypeError("unbalanced parentheses");
    output.push(op);
  }

  const stack = [];
  for (const tok of output) {
    if (tok.kind === "num") { stack.push(tok.value); continue; }
    if (tok.kind === "u-") {
      if (stack.length < 1) throw new TypeError("unary minus missing operand");
      stack.push(-stack.pop());
      continue;
    }
    if (stack.length < 2) throw new TypeError(`operator ${tok.kind} missing operands`);
    const b = stack.pop();
    const a = stack.pop();
    let result;
    switch (tok.kind) {
      case "+": result = a + b; break;
      case "-": result = a - b; break;
      case "*": result = a * b; break;
      case "/":
        if (b === 0) throw new RangeError("division by zero");
        result = a / b; break;
      case "%":
        if (b === 0) throw new RangeError("modulo by zero");
        result = a % b; break;
      case "^": result = Math.pow(a, b); break;
      default: throw new TypeError(`unknown operator ${tok.kind}`);
    }
    if (!Number.isFinite(result)) throw new RangeError(`non-finite result for ${a} ${tok.kind} ${b}`);
    stack.push(result);
  }
  if (stack.length !== 1) throw new TypeError("malformed expression");
  return stack[0];
}

// ---- built-in heterogeneous verifiers --------------------------------------

/**
 * Schema verifier. Schema: { required: [paths], properties: { path:
 * { type, enum, min, max, minLength, pattern } }, allowAdditional }.
 * Paths may be dotted ("user.email"). Claim payload is claim.data ?? claim.
 * Deterministic checks vote with confidence 1 — they cannot be argued with.
 */
export function schemaVerifier({ id = "schema", schema = {} } = {}) {
  const getPath = (obj, path) => path.split(".").reduce(
    (acc, key) => (acc != null && typeof acc === "object" ? acc[key] : undefined), obj);
  const typeOf = (v) => (Array.isArray(v) ? "array" : v === null ? "null" : typeof v);
  return {
    id, kind: "schema",
    verify(claim) {
      const data = claim?.data ?? claim;
      if (data === null || typeof data !== "object") {
        return vote("reject", 1, ["payload is not an object"]);
      }
      const reasons = [];
      for (const path of schema.required ?? []) {
        if (getPath(data, path) === undefined) reasons.push(`missing required field: ${path}`);
      }
      for (const [path, rule] of Object.entries(schema.properties ?? {})) {
        const value = getPath(data, path);
        if (value === undefined) continue;
        if (rule.type && typeOf(value) !== rule.type) {
          reasons.push(`${path} must be ${rule.type}, got ${typeOf(value)}`);
          continue;
        }
        if (rule.enum && !rule.enum.includes(value)) reasons.push(`${path} not in enum ${JSON.stringify(rule.enum)}`);
        if (finite(rule.min) && finite(value) && value < rule.min) reasons.push(`${path} below min ${rule.min}`);
        if (finite(rule.max) && finite(value) && value > rule.max) reasons.push(`${path} above max ${rule.max}`);
        if (finite(rule.minLength) && typeof value === "string" && value.length < rule.minLength) {
          reasons.push(`${path} shorter than ${rule.minLength} chars`);
        }
        if (rule.pattern && typeof value === "string" && !new RegExp(rule.pattern).test(value)) {
          reasons.push(`${path} does not match pattern ${rule.pattern}`);
        }
      }
      if (schema.allowAdditional === false && schema.properties) {
        for (const key of Object.keys(data)) {
          if (!(key in schema.properties)) reasons.push(`unexpected field: ${key}`);
        }
      }
      return reasons.length
        ? vote("reject", 1, reasons)
        : vote("accept", 1, ["schema satisfied"]);
    },
  };
}

/**
 * Arithmetic verifier. Claim carries assertions: [{expression, expected}]
 * or [{a, op, b, expected}], or a single expression/expected pair.
 * Abstains when the claim makes no numeric assertion.
 */
export function arithmeticVerifier({ id = "arithmetic", tolerance = 1e-6 } = {}) {
  return {
    id, kind: "arithmetic",
    verify(claim) {
      let assertions = claim?.assertions;
      if (!assertions && claim?.expression != null && claim?.expected != null) {
        assertions = [{ expression: claim.expression, expected: claim.expected }];
      }
      if (!Array.isArray(assertions) || assertions.length === 0) {
        return vote("abstain", 0, ["no numeric assertions"]);
      }
      const reasons = [];
      const evidence = [];
      for (const a of assertions) {
        const expr = a.expression ?? `${a.a} ${a.op} ${a.b}`;
        let actual;
        try {
          actual = evaluateArithmetic(expr);
        } catch (err) {
          reasons.push(`cannot evaluate ${expr}: ${err.message}`);
          continue;
        }
        const expected = Number(a.expected);
        const tol = tolerance * Math.max(1, Math.abs(expected));
        evidence.push({ expression: expr, actual, expected });
        if (!Number.isFinite(expected) || Math.abs(actual - expected) > tol) {
          reasons.push(`${expr} = ${actual}, not ${a.expected}`);
        }
      }
      return reasons.length
        ? vote("reject", 1, reasons, evidence)
        : vote("accept", 1, [`${assertions.length} assertion(s) check out`], evidence);
    },
  };
}

/**
 * Citation verifier. Sources: { sourceId: text | {text} } (or a Map).
 * Claim citations: [{sourceId, quote}] — every quote must literally appear
 * (whitespace/case-normalized) in its source. claim.minCitations sets the
 * coverage floor. Abstains when there is nothing to check and none required.
 */
export function citationVerifier({ id = "citation", sources = {} } = {}) {
  const lookup = (sourceId) => {
    const raw = sources instanceof Map ? sources.get(sourceId) : sources[sourceId];
    return raw == null ? null : normText(typeof raw === "string" ? raw : raw.text);
  };
  return {
    id, kind: "citation",
    verify(claim) {
      const citations = claim?.citations ?? [];
      const required = claim?.minCitations ?? 0;
      if (citations.length === 0 && required === 0) return vote("abstain", 0, ["no citations to check"]);
      const reasons = [];
      if (citations.length < required) {
        reasons.push(`only ${citations.length} citation(s), need ${required}`);
      }
      let grounded = 0;
      for (const c of citations) {
        const text = lookup(c.sourceId);
        if (text === null) { reasons.push(`unknown source: ${c.sourceId}`); continue; }
        if (!c.quote || !text.includes(normText(c.quote))) {
          reasons.push(`quote not found in ${c.sourceId}: "${String(c.quote ?? "").slice(0, 60)}"`);
          continue;
        }
        grounded++;
      }
      if (reasons.length) {
        const confidence = citations.length ? clamp(1 - grounded / citations.length, 0.5, 1) : 0.8;
        return vote("reject", confidence, reasons);
      }
      return vote("accept", 0.95, [`${grounded} citation(s) grounded in source text`]);
    },
  };
}

/**
 * Consistency verifier: claim.facts [{subject,predicate,value}] checked
 * against knownFacts and against each other. A fact contradicting a known
 * fact (same slot, different value) or the claim contradicting itself is a
 * rejection; agreement with known facts is supporting evidence.
 */
export function consistencyVerifier({ id = "consistency", knownFacts = [] } = {}) {
  const slot = (f) => `${normText(f.subject)}|${normText(f.predicate)}`;
  return {
    id, kind: "consistency",
    verify(claim) {
      const facts = claim?.facts ?? [];
      if (facts.length === 0) return vote("abstain", 0, ["no structured facts"]);
      const reasons = [];
      let agreements = 0;
      const seen = new Map();
      for (const fact of facts) {
        const key = slot(fact);
        if (seen.has(key) && normText(seen.get(key)) !== normText(fact.value)) {
          reasons.push(`self-contradiction: ${fact.subject} ${fact.predicate} is both "${seen.get(key)}" and "${fact.value}"`);
        }
        seen.set(key, fact.value);
        for (const known of knownFacts) {
          if (slot(known) !== key) continue;
          if (normText(known.value) === normText(fact.value)) agreements++;
          else reasons.push(`contradicts known fact: ${known.subject} ${known.predicate} = "${known.value}", claim says "${fact.value}"`);
        }
      }
      if (reasons.length) return vote("reject", 0.9, reasons);
      return vote("accept", agreements ? 0.85 : 0.6,
        [agreements ? `agrees with ${agreements} known fact(s), no contradictions` : "internally consistent"]);
    },
  };
}

/**
 * Cross-model jury as a single verifier: independent judges
 * [{id, family, judge(claim, ctx) -> {verdict, confidence, reasons}}].
 * Judges from the same family are diversity-discounted (the n-th judge of a
 * family weighs 1/sqrt(n)) so three copies of one model cannot outvote two
 * genuinely different ones. Abstains below quorum.
 */
export function juryVerifier({ id = "jury", judges = [], quorum = 2 } = {}) {
  return {
    id, kind: "jury",
    async verify(claim, ctx = {}) {
      const familyCounts = new Map();
      const ballots = [];
      for (const judge of judges) {
        let ballot;
        try {
          ballot = await judge.judge(claim, ctx);
        } catch (err) {
          ballots.push({ judgeId: judge.id, verdict: "abstain", confidence: 0, reasons: [`judge error: ${err.message}`], weight: 0 });
          continue;
        }
        const family = judge.family ?? judge.id;
        const nth = (familyCounts.get(family) ?? 0) + 1;
        familyCounts.set(family, nth);
        const verdict = VERDICTS.includes(ballot?.verdict) ? ballot.verdict : "abstain";
        const confidence = castConfidence(verdict, ballot?.confidence);
        ballots.push({
          judgeId: judge.id, family,
          // Malformed confidence on a cast ballot abstains; it does not
          // count toward quorum at an invented 0.5.
          verdict: confidence === null ? "abstain" : verdict,
          confidence: confidence ?? 0,
          reasons: sanitizeReasons(ballot?.reasons),
          weight: 1 / Math.sqrt(nth),
        });
      }
      const cast = ballots.filter((b) => b.verdict === "accept" || b.verdict === "reject");
      if (cast.length < quorum) {
        return vote("abstain", 0, [`jury quorum not met: ${cast.length}/${quorum} ballots`], ballots);
      }
      let score = 0;
      let denom = 0;
      for (const b of cast) {
        score += b.weight * b.confidence * (b.verdict === "accept" ? 1 : -1);
        denom += b.weight * b.confidence;
      }
      const margin = denom ? score / denom : 0;
      const verdict = margin > 0 ? "accept" : margin < 0 ? "reject" : "abstain";
      return vote(verdict, Math.abs(margin),
        [`jury margin ${margin.toFixed(2)} from ${cast.length} judge(s)`], ballots);
    },
  };
}

// ---- the society -------------------------------------------------------------

const STAKES = { low: 0, medium: 1, high: 2, critical: 3 };
const ESCALATION_LADDER = Object.freeze([
  { level: 0, action: "auto", description: "decision stands without review" },
  { level: 1, action: "challenge", description: "adversarial challenge round required" },
  { level: 2, action: "jury", description: "cross-model jury must weigh in" },
  { level: 3, action: "human", description: "human review required before acting" },
]);
export { ESCALATION_LADDER };

export class VerifierSociety {
  constructor(opts = {}) {
    this.now = typeof opts.now === "function" ? opts.now : Date.now;
    this.acceptThreshold = opts.acceptThreshold ?? 0.35;
    this.rejectThreshold = opts.rejectThreshold ?? -0.35;
    this.maxChallengeRounds = opts.maxChallengeRounds ?? 2;
    this.timeoutMs = opts.timeoutMs ?? null;
    this.verifiers = new Map(); // id -> { verifier, adversarial, record }
    this.ledger = [];           // append-only verdict entries
    this.seq = 0;
    this.reserve = { held: false, tokens: 0, budgetTokens: 0, spentVerify: 0, spentGen: 0 };
    this.disagreementSum = 0;
    this.disagreementCount = 0;
  }

  /**
   * Hold a protected verification reserve. Generation spend cannot consume
   * these tokens until releaseReserve() after verification completes.
   */
  holdReserve({ budgetTokens = 0, samples = [], epsilon = 0.01, tokens = null } = {}) {
    const computed = verificationReserve(samples, { epsilon });
    const held = tokens != null ? Math.max(0, Number(tokens) || 0) : computed.reserve;
    this.reserve = {
      held: true, tokens: held, budgetTokens: Math.max(0, Number(budgetTokens) || 0),
      spentVerify: 0, spentGen: 0, quantile: computed.quantile, n: computed.n,
    };
    return { ...this.reserve };
  }

  spendGeneration(tokens) {
    const n = Math.max(0, Number(tokens) || 0);
    if (!this.reserve.held) {
      this.reserve.spentGen += n;
      return { ok: true, spentGen: this.reserve.spentGen, reserveHeld: 0 };
    }
    const flexible = Math.max(0, this.reserve.budgetTokens - this.reserve.tokens);
    if (this.reserve.spentGen + n > flexible) {
      return { ok: false, reason: "verification-reserve-protected",
        flexible, spentGen: this.reserve.spentGen, requested: n, reserve: this.reserve.tokens };
    }
    this.reserve.spentGen += n;
    return { ok: true, spentGen: this.reserve.spentGen, flexible, reserveHeld: this.reserve.tokens };
  }

  spendVerification(tokens) {
    const n = Math.max(0, Number(tokens) || 0);
    if (this.reserve.held && this.reserve.spentVerify + n > this.reserve.tokens
      && this.reserve.tokens > 0) {
      return { ok: false, reason: "verification-reserve-exhausted",
        spentVerify: this.reserve.spentVerify, reserve: this.reserve.tokens, requested: n };
    }
    this.reserve.spentVerify += n;
    return { ok: true, spentVerify: this.reserve.spentVerify, reserveHeld: this.reserve.held };
  }

  releaseReserve() {
    const prev = { ...this.reserve };
    this.reserve = { ...this.reserve, held: false };
    return prev;
  }

  registerTaskClasses(opts = {}) {
    return registerTaskClassVerifiers(this, opts);
  }

  /**
   * Register a verifier {id, kind, verify(claim, ctx), challenge?, appliesTo?}.
   * priorAlpha/priorBeta seed its Beta accuracy record (default 2/1: mildly
   * trusted until measured). `adversarial: true` marks a designated
   * challenger invoked in challenge rounds against the leading verdict.
   */
  register(verifier, opts = {}) {
    if (!verifier?.id || typeof verifier.verify !== "function") {
      throw new TypeError("verifier requires an id and verify(claim, ctx)");
    }
    if (this.verifiers.has(verifier.id)) throw new TypeError(`duplicate verifier id: ${verifier.id}`);
    this.verifiers.set(verifier.id, {
      verifier,
      adversarial: Boolean(opts.adversarial),
      record: {
        alpha: opts.priorAlpha ?? 2,
        beta: opts.priorBeta ?? 1,
        votes: 0, correct: 0, brierSum: 0, brierCount: 0, errors: 0,
      },
    });
    return this;
  }

  /** Calibrated voting weight: log-odds of posterior accuracy, clamped. */
  weightOf(id) {
    const entry = this.verifiers.get(id);
    if (!entry) throw new TypeError(`no such verifier: ${id}`);
    const { alpha, beta } = entry.record;
    const p = alpha / (alpha + beta);
    // A worse-than-chance verifier is muted toward 0, never inverted:
    // inverting would reward systematic wrongness with influence.
    return clamp(Math.log(p / (1 - p)), 0.05, 3);
  }

  accuracyOf(id) {
    const entry = this.verifiers.get(id);
    if (!entry) throw new TypeError(`no such verifier: ${id}`);
    const { alpha, beta } = entry.record;
    return alpha / (alpha + beta);
  }

  async _runVerifier(entry, claim, ctx, phase, appliesError = null) {
    const { verifier } = entry;
    const base = { verifierId: verifier.id, kind: verifier.kind ?? "custom", phase };
    if (appliesError) {
      entry.record.errors++;
      // appliesError is a { error } wrapper: appliesTo may throw null /
      // undefined / a string, and a falsy throw must still abstain, never
      // fall through to running the verifier (fail-open).
      const thrown = appliesError.error;
      const message = thrown instanceof Error ? thrown.message : String(thrown);
      return { ...base, verdict: "abstain", tier: tierOf(verifier.kind),
        confidence: 0, weight: this.weightOf(verifier.id),
        reasons: [`appliesTo error: ${message.slice(0, MAX_REASON_CHARS)}`],
        evidence: [] };
    }
    try {
      const fn = phase === "challenge" && typeof verifier.challenge === "function"
        ? verifier.challenge.bind(verifier)
        : verifier.verify.bind(verifier);
      let result = fn(claim, ctx);
      if (this.timeoutMs != null) {
        result = await Promise.race([
          result,
          new Promise((_, reject) => setTimeout(
            () => reject(new Error(`verifier timed out after ${this.timeoutMs}ms`)), this.timeoutMs)),
        ]);
      } else {
        result = await result;
      }
      const rawVerdict = VERDICTS.includes(result?.verdict) && result.verdict !== "escalate"
        ? result.verdict : "abstain";
      const confidence = castConfidence(rawVerdict, result?.confidence);
      const malformed = confidence === null;
      return {
        ...base, verdict: malformed ? "abstain" : rawVerdict, tier: tierOf(verifier.kind),
        confidence: confidence ?? 0,
        weight: this.weightOf(verifier.id),
        reasons: malformed
          ? [`malformed confidence on ${rawVerdict} vote; abstaining`,
            ...sanitizeReasons(result?.reasons)]
          : sanitizeReasons(result?.reasons),
        evidence: sanitizeEvidence(result?.evidence),
      };
    } catch (err) {
      // A crashing verifier abstains and is charged an error; it never
      // takes the whole verdict down with it.
      entry.record.errors++;
      return { ...base, verdict: "abstain", tier: tierOf(verifier.kind),
        confidence: 0, weight: this.weightOf(verifier.id),
        reasons: [`verifier error: ${err.message}`], evidence: [] };
    }
  }

  _tally(votes) {
    let score = 0;
    let denom = 0;
    for (const v of votes) {
      if (v.verdict !== "accept" && v.verdict !== "reject") continue;
      const w = v.weight * v.confidence;
      score += w * (v.verdict === "accept" ? 1 : -1);
      denom += w;
    }
    return { score, denom, margin: denom ? score / denom : 0 };
  }

  /**
   * Verify a claim. Returns { id, decision, lean, margin, votes, rounds,
   * escalation, claimHash, at }. decision is accept/reject/escalate;
   * `lean` preserves which way the votes pointed when escalated.
   */
  async verify(claim, ctx = {}, opts = {}) {
    const at = finite(opts.at) ? opts.at : this.now();
    // Stakes fail closed: a present-but-garbled stakes value ("CRITICAL" is
    // normalized; "critcal", NaN, 2.5) must never silently downgrade to low.
    // Unknown stakes are treated as critical (human review), honestly.
    const rawStakes = claim?.stakes;
    let stakes = 0;
    let unknownStakes = false;
    if (rawStakes != null) {
      const named = typeof rawStakes === "string"
        ? STAKES[rawStakes.trim().toLowerCase()] : undefined;
      if (named !== undefined) stakes = named;
      else if (finite(rawStakes) && Number.isInteger(rawStakes)) {
        stakes = clamp(rawStakes, 0, 3);
      } else {
        stakes = 3;
        unknownStakes = true;
      }
    }
    const eligible = [];
    const appliesErrors = new Map();
    for (const entry of this.verifiers.values()) {
      const { verifier } = entry;
      if (opts.kinds && !opts.kinds.includes(verifier.kind)) continue;
      if (typeof verifier.appliesTo === "function") {
        try {
          if (!verifier.appliesTo(claim)) continue;
        } catch (err) {
          // A crashing eligibility check abstains visibly; it neither
          // crashes the verdict nor silently drops the verifier.
          appliesErrors.set(entry, { error: err });
        }
      }
      eligible.push(entry);
    }

    let votes = await Promise.all(eligible.map((e) =>
      this._runVerifier(e, claim, ctx, "initial", appliesErrors.get(e) ?? null)));
    const rounds = [{ round: 0, phase: "initial", votes: structuredClone(votes), margin: this._tally(votes).margin }];

    // Adversarial challenge rounds: triggered by a thin margin or by a
    // heavyweight dissenting against the leader. Verifiers re-vote seeing
    // the full ballot (ctx.challenge); designated challengers attack via
    // their challenge() hook. A round with no flips ends the process.
    const maxRounds = opts.maxChallengeRounds ?? this.maxChallengeRounds;
    for (let round = 1; round <= maxRounds; round++) {
      const { margin } = this._tally(votes);
      const leader = margin >= 0 ? "accept" : "reject";
      const heavyDissent = votes.some((v) =>
        v.verdict !== "abstain" && v.verdict !== leader && v.weight >= 1 && v.confidence >= 0.8);
      // Thin also means low absolute confidence: a lone 0.55 vote has
      // margin 1.0 after normalization but is not certainty.
      const castVotes = votes.filter((v) => v.verdict === "accept" || v.verdict === "reject");
      const meanConfidence = castVotes.length
        ? castVotes.reduce((s, v) => s + v.confidence, 0) / castVotes.length : 0;
      const thin = Math.abs(margin) < Math.max(this.acceptThreshold, -this.rejectThreshold) ||
        (castVotes.length > 0 && meanConfidence < 0.7);
      const forced = opts.challenge === true && round === 1;
      if (!thin && !heavyDissent && !forced) break;

      const challengeCtx = {
        ...ctx,
        challenge: {
          round, leader, margin,
          priorVotes: votes.map((v) => ({ verifierId: v.verifierId, verdict: v.verdict, confidence: v.confidence, reasons: v.reasons })),
        },
      };
      const revotes = await Promise.all(eligible.map(async (entry) => {
        // Designated challengers attack the original leader exactly once;
        // re-asking them each round would just oscillate the verdict.
        const responsive = (entry.adversarial && round === 1) ||
          (!entry.adversarial && typeof entry.verifier.challenge === "function") ||
          entry.verifier.acceptsChallenge === true;
        if (!responsive) return null;
        return this._runVerifier(entry, claim, challengeCtx, "challenge",
          appliesErrors.get(entry) ?? null);
      }));
      let flips = 0;
      let responded = 0;
      revotes.forEach((revote, idx) => {
        if (!revote) return;
        responded++;
        if (revote.verdict !== votes[idx].verdict) flips++;
        votes[idx] = revote;
      });
      if (responded === 0) break; // no challenge actually happened
      rounds.push({ round, phase: "challenge", flips, responded, margin: this._tally(votes).margin });
      if (flips === 0) break;
    }

    const { score, margin } = this._tally(votes);
    const cast = votes.filter((v) => v.verdict === "accept" || v.verdict === "reject");
    const lean = margin > 0 ? "accept" : margin < 0 ? "reject" : null;
    // A split jury abstains as a bloc but has still weighed in: its ballots
    // are in evidence, so escalation should not send the claim back to it.
    const juryVoted = votes.some((v) => v.kind === "jury" &&
      (v.verdict !== "abstain" ||
        (Array.isArray(v.evidence) && v.evidence.some((b) => b.verdict === "accept" || b.verdict === "reject"))));
    // Deterministic verifiers cannot be outvoted: a schema type error or a
    // wrong sum at full confidence is a fact, not an opinion. Their reject
    // is a hard veto (configurable via opts.vetoKinds; [] disables).
    const vetoKinds = opts.vetoKinds ?? [...DETERMINISTIC_KINDS];
    const veto = votes.find((v) =>
      vetoKinds.includes(v.kind) && v.verdict === "reject" && v.confidence >= 0.99) ?? null;
    const challenged = rounds.length > 1;
    const hierarchy = applyHierarchy(votes);
    const disagreement = disagreementMetrics(votes, hierarchy);
    this.disagreementSum += disagreement.rate;
    this.disagreementCount++;

    const modelVotes = votes.filter((v) => v.tier === "independent-model"
      && (v.verdict === "accept" || v.verdict === "reject"));
    const sprt = modelVotes.length
      ? sprtDecision(modelVotes.map((v) => ({
        approve: v.verdict === "accept",
        sensitivity: clamp(this.accuracyOf(v.verifierId), 0.01, 0.99),
        falsePositive: clamp(1 - this.accuracyOf(v.verifierId), 0.01, 0.99),
      })), { rhoBar: opts.rhoBar ?? 0, kMax: opts.kMax ?? Math.max(5, modelVotes.length) })
      : null;

    // Escalation ladder. Higher stakes demand a wider margin to act
    // automatically; critical claims always get human eyes.
    let level = 0;
    let reason = "margin clears threshold for its stakes";
    const requiredMargin = [this.acceptThreshold, 0.45, 0.6, Infinity][stakes];
    if (stakes === 3) {
      level = 3;
      reason = unknownStakes
        ? "unknown stakes value; treated as critical (human review)"
        : "critical stakes always require human review";
    } else if (cast.length === 0) {
      level = juryVoted ? 3 : 2;
      reason = "no verifier cast a vote";
    } else if (hierarchy.applied && hierarchy.tier === "self-report") {
      level = 2;
      reason = hierarchy.reason;
    } else if (hierarchy.applied && hierarchy.decision === "escalate") {
      level = juryVoted ? 3 : 2;
      reason = hierarchy.reason;
    } else if (hierarchy.applied && (hierarchy.tier === "deterministic"
      || hierarchy.tier === "tool" || hierarchy.tier === "reconcile"
      || hierarchy.tier === "user")) {
      level = 0;
      reason = hierarchy.reason;
    } else if (sprt && sprt.decision === "UNCERTAIN") {
      level = juryVoted ? 3 : 2;
      reason = `SPRT uncertain (k_eff=${sprt.kEff.toFixed(2)})`;
    } else if (!hierarchy.applied && Math.abs(margin) < requiredMargin) {
      if (!challenged) { level = 1; reason = "thin margin, challenge round not yet run"; }
      else if (!juryVoted) { level = 2; reason = "thin margin after challenge; jury has not weighed in"; }
      else { level = 3; reason = "thin margin after challenge and jury"; }
    } else if (hierarchy.applied && hierarchy.tier === "independent-model") {
      level = 0;
      reason = sprt ? `SPRT ${sprt.decision} (k_eff=${sprt.kEff.toFixed(2)})` : hierarchy.reason;
    }
    if (veto && stakes < 3) {
      level = 0;
      reason = `deterministic veto by ${veto.verifierId} (${veto.kind}): ${veto.reasons[0] ?? "hard reject"}`;
    }

    let decision;
    if (veto && stakes < 3) decision = "reject";
    else if (stakes === 3) decision = "escalate";
    else if (hierarchy.applied && hierarchy.tier === "self-report") decision = "escalate";
    else if (hierarchy.applied && hierarchy.decision !== "escalate" && level === 0) {
      decision = hierarchy.decision;
    } else if (sprt && level === 0 && sprt.decision === "ACCEPT") decision = "accept";
    else if (sprt && level === 0 && sprt.decision === "REJECT") decision = "reject";
    else decision = level === 0 ? lean : "escalate";

    const entry = {
      id: `verdict-${++this.seq}`,
      claimHash: claimHash(claim),
      decision, lean: hierarchy.applied ? (hierarchy.lean ?? lean) : lean,
      margin, score, stakes,
      veto: veto ? { verifierId: veto.verifierId, kind: veto.kind } : null,
      hierarchy: hierarchy.applied ? hierarchy : null,
      sprt,
      disagreement,
      votes: structuredClone(votes),
      rounds: rounds.map(({ round, phase, flips, margin: m }) => ({ round, phase, flips: flips ?? 0, margin: m })),
      escalation: { ...ESCALATION_LADDER[level], reason },
      at,
      truth: null,
    };
    this.ledger.push(entry);
    return structuredClone(entry);
  }

  /**
   * Record ground truth for a past verdict. Updates every non-abstaining
   * voter's Beta record and Brier score, and the false-accept accounting.
   * Idempotent-guarded: truth may be recorded exactly once per verdict.
   */
  recordOutcome(verdictId, truth) {
    if (truth !== "accept" && truth !== "reject") {
      throw new TypeError(`truth must be "accept" or "reject", got ${truth}`);
    }
    const entry = this.ledger.find((e) => e.id === verdictId);
    if (!entry) throw new TypeError(`no such verdict: ${verdictId}`);
    if (entry.truth !== null) throw new TypeError(`truth already recorded for ${verdictId}`);
    entry.truth = truth;
    for (const v of entry.votes) {
      if (v.verdict !== "accept" && v.verdict !== "reject") continue;
      const rec = this.verifiers.get(v.verifierId)?.record;
      if (!rec) continue; // verifier since removed; ledger still stands
      const correct = v.verdict === truth;
      rec.votes++;
      if (correct) { rec.correct++; rec.alpha++; } else { rec.beta++; }
      const pAccept = v.verdict === "accept" ? v.confidence : 1 - v.confidence;
      rec.brierSum += Math.pow(pAccept - (truth === "accept" ? 1 : 0), 2);
      rec.brierCount++;
    }
    return {
      verdictId, truth,
      falseAccept: entry.decision === "accept" && truth === "reject",
      falseReject: entry.decision === "reject" && truth === "accept",
    };
  }

  /** Ledger + calibration summary, with explicit false-accept accounting. */
  stats() {
    const decided = this.ledger.filter((e) => e.decision !== "escalate");
    const withTruth = this.ledger.filter((e) => e.truth !== null);
    const acceptedWithTruth = withTruth.filter((e) => e.decision === "accept");
    const rejectedWithTruth = withTruth.filter((e) => e.decision === "reject");
    const falseAccepts = acceptedWithTruth.filter((e) => e.truth === "reject").length;
    const falseRejects = rejectedWithTruth.filter((e) => e.truth === "accept").length;
    const verifiers = {};
    for (const [id, { verifier, record }] of this.verifiers) {
      verifiers[id] = {
        kind: verifier.kind ?? "custom",
        weight: this.weightOf(id),
        accuracy: this.accuracyOf(id),
        votes: record.votes,
        correct: record.correct,
        errors: record.errors,
        brier: record.brierCount ? record.brierSum / record.brierCount : null,
      };
    }
    return {
      verdicts: this.ledger.length,
      accepted: this.ledger.filter((e) => e.decision === "accept").length,
      rejected: this.ledger.filter((e) => e.decision === "reject").length,
      escalated: this.ledger.filter((e) => e.decision === "escalate").length,
      decided: decided.length,
      withTruth: withTruth.length,
      falseAccepts,
      falseRejects,
      // Of the accepts we later learned the truth about, how many were wrong.
      falseAcceptRate: acceptedWithTruth.length ? falseAccepts / acceptedWithTruth.length : null,
      falseRejectRate: rejectedWithTruth.length ? falseRejects / rejectedWithTruth.length : null,
      disagreementRate: this.disagreementCount ? this.disagreementSum / this.disagreementCount : 0,
      reserve: { ...this.reserve },
      verifiers,
    };
  }

  /** Snapshot track records + ledger (verifier functions are not serializable). */
  snapshot() {
    return {
      version: VERIFIER_SOCIETY_VERSION,
      seq: this.seq,
      records: Object.fromEntries(
        [...this.verifiers.entries()].map(([id, e]) => [id, { ...e.record, adversarial: e.adversarial }])),
      ledger: structuredClone(this.ledger),
      reserve: { ...this.reserve },
      disagreementSum: this.disagreementSum,
      disagreementCount: this.disagreementCount,
    };
  }

  /** Restore records/ledger into this society; unknown verifier ids are kept dormant. */
  restore(data) {
    if (!data || data.version !== VERIFIER_SOCIETY_VERSION) {
      throw new TypeError(`unsupported verifier society version: ${data?.version}`);
    }
    if (!Array.isArray(data.ledger) || typeof data.records !== "object" || data.records === null) {
      throw new TypeError("snapshot requires records object and ledger array");
    }
    this.seq = finite(data.seq) ? data.seq : data.ledger.length;
    this.ledger = structuredClone(data.ledger);
    if (data.reserve && typeof data.reserve === "object") this.reserve = { ...this.reserve, ...data.reserve };
    if (finite(data.disagreementSum)) this.disagreementSum = data.disagreementSum;
    if (finite(data.disagreementCount)) this.disagreementCount = data.disagreementCount;
    for (const [id, record] of Object.entries(data.records)) {
      const entry = this.verifiers.get(id);
      if (entry) {
        const { adversarial, ...rec } = record;
        entry.record = { alpha: 2, beta: 1, votes: 0, correct: 0, brierSum: 0, brierCount: 0, errors: 0, ...rec };
        entry.adversarial = Boolean(adversarial);
      }
    }
    return this;
  }
}
