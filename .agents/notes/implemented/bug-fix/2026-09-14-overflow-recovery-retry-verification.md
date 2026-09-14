# Agent Note: Verify context-overflow compaction actually fits before retrying

Status: implemented

English | [中文](2026-09-14-overflow-recovery-retry-verification.zh.md)

## Problem

A real dsh session got stuck for roughly 41 minutes, cycling through 7+ identical `CONTEXT_WINDOW_EXCEEDED` failures before the turn ended in that same error. Diagnosed from the session's own event log (`assistant/attempt` stream chunks carrying `finish.reason.kind: "error"`, spaced minutes apart across distinct steps).

`BasicCompactionEngine`'s overflow recovery already reacted to a provider-confirmed `CONTEXT_WINDOW_EXCEEDED` by forcing one context-overflow compaction pass and authorizing a retry whenever `agent.session.surface.replaceGeneration` advanced past the pre-compaction value. That criterion answers "did compaction durably change the surface," not "did compaction bring the next request back under the model's own context window." Upstream's compaction rewrite moved this listener from `agent/request-error` to `agent/request-finish` behind a local `recover()` helper and made forced overflow compaction replace every answered tool-call/result pair; the verification now lives in that helper, and the protected newest surface message (for example an oversized newest user input) remains the irreducible case.

`selectCompactableRange` (called with `retainTokens: 0` for this trigger) deliberately never shrinks the newest balanced surface unit — the region transaction cannot split an indivisible tool-call/result pair or the most recent message. When that protected newest unit is itself the cause of the overflow (in the live incident, the agent repeatedly re-reading the same large file each step), one compaction pass reliably shrinks *older* history — real, logged progress — while leaving the actual oversized content untouched. The generation-advanced check treated this as full success and authorized a retry that was mathematically certain to 400 identically.

The per-agent `overflowRetries` budget (`maxOverflowRetries`, default 1) only bounds retries *within one overflow episode*; it resets on `agent/status` idle or any subsequent successful `assistant/message`. A turn doing real, successful work between overflow events (further tool calls, more file reads) kept re-arming that budget, so the insufficient-compaction-then-retry cycle could repeat many times across a long turn instead of failing fast once.

Separately confirmed and ruled out as the live incident's cause, but worth recording: `dsh-llm-retry`'s `mode: 'always'` policy has no failure-code filtering at all (by design, per its own doc comment — "every model-request failure") and no retry-count ceiling, so a provider profile configured that way sitting downstream of a compaction-basic listener that gives up would retry an unwinnable `CONTEXT_WINDOW_EXCEEDED` forever. This deployment's affected provider used the unconfigured default (`mode: 'normal'`, and `CONTEXT_WINDOW_EXCEEDED` is not in `DEFAULT_RETRYABLE_CODES`), so `llm-retry` correctly declined and deferred to compaction-basic every time; it did not contribute to this incident. Left unchanged here — a real gap, but a separate, deliberately out-of-scope policy question about what `'always'` mode should exclude.

## Decision

The `recover()` helper in `packages/compaction/compaction-basic/src/index.ts` (invoked from the `agent/request-finish` listener) now authorizes a retry only when both hold: the surface replacement generation advanced, *and* the session's current measured size is back under the routed target's own pressure threshold (`resolveCompactSpec(policy, context.contextWindow, reservedCompletionTokens(...)).thresholdTokens` — the same `thresholdRatio` and headroom scaled figure the `'pressure'` trigger already trusts as a safe operating margin, reused rather than inventing a new bar). This applies on both branches: the ordinary success path, and the "durable progress before summarization threw" catch-branch that previously treated any generation advance as sufficient retry proof.

The check lives in a new private `isUnderOverflowThreshold(agent, policy, target, signal)` helper: it resolves the target's context capacity via `ctx.llm.resolveModelInfo`, resolves the compact spec, and compares `ctx.tokenMeter.measure(agent.session).totalTokens` against `spec.thresholdTokens`. Capacity lookup failure, an undefined `context`, or `resolveCompactSpec` throwing all return `true` (permit the prior generation-only behavior) — a config gap unrelated to the overflow itself must not newly block recovery for providers that were working before this change.

When the check reports still-over-threshold, the helper logs a distinct warning and returns false so the listener calls `next()` — preserving the original provider error — instead of authorizing a retry that would repeat it. A lowered-cap `max-tokens` retry keeps sending the request again once regardless of compaction success. `compactIfNeeded`'s own `'context-overflow'` branch still performs exactly one best-effort pass; the new verification lives in the helper that decides whether that pass earned a retry.

## Alternatives considered

**Loop `compactIfNeeded`'s `'context-overflow'` branch like `'pressure'` does, throwing when still over threshold.** Rejected: the existing catch block already treats "generation advanced before a throw" as sufficient retry proof (for the legitimate "prune landed, summarization then failed" case), so a throw from an insufficient-but-technically-progressed pass would hit that same branch and get authorized anyway — the fix has to live in the retry-authorization decision itself, not in making `compactIfNeeded` throw differently.

**Compare against the raw `contextWindow` instead of the ratio-scaled `thresholdTokens`.** Considered, but the real 400 that triggered this Note came from combined input-plus-requested-output tokens exceeding the window (117,233 input + 32,768 requested output = 150,001 against a 150,000 window); token-meter's measurement is input-only. `thresholdTokens` (the configured ratio and headroom scaled over the window) already exists as this system's answer to exactly that kind of margin, is already configured per deployment, and is already exercised by the pressure path — reusing it needs no new tunable; the helper passes the route's `reservedCompletionTokens` into `resolveCompactSpec` for the summary cap calculation while the pressure line no longer deducts the output cap.

**Widen `dsh-llm-retry`'s `'always'` mode to exclude `CONTEXT_WINDOW_EXCEEDED`.** Not done here. `AlwaysRetryPolicyConfig` explicitly documents unbounded retry of "every model-request failure" as its contract; narrowing that silently would change public, documented policy semantics for every consumer of `'always'` mode, not just this one code. It did not cause the diagnosed incident (the affected provider used the default `'normal'` policy, which already excludes this code). Left as a known, separately-scoped gap.

## Consequences

A context-overflow whose cause is a single oversized, newest, protected surface input now fails fast on the first attempt with the original provider error, instead of potentially cycling for as long as the turn keeps producing intervening successful steps. This is a stricter contract than before: a compaction pass that only reduces size without confirming the result fits no longer counts as recovery. Deployments relying on the old best-effort semantics see no behavior change when a pass genuinely gets back under threshold (the common case, per the existing test suite) or when target capacity/policy can't be resolved (falls back to the old behavior).

`llm-retry`'s `'always'`-mode gap remains real and independent: a provider profile explicitly configured that way can still retry a `CONTEXT_WINDOW_EXCEEDED` (or any other structurally unrecoverable code) unboundedly if compaction-basic gives up. Not this change's scope; flagged here for whoever next touches that policy's code-filtering.

## Testing

`packages/compaction/compaction-basic/tests/compaction-loop-repro.spec.ts` carries `PersistentOverflowAdapter` (every conversation request overflows; the offending content is the newest surface input, which forced overflow compaction leaves untouched) and the case "does not retry a request a compaction pass could not bring under threshold": with the 4096-token window and a payload larger than it, it asserts exactly one conversation request, that a real compaction (`compaction/start` → `compaction/summary` → `compaction/end`) still ran and touched the older seeded history, and that the turn ends with `reason: { kind: 'error' }` instead of retrying.

`packages/compaction/compaction-basic/tests/compaction-basic.spec.ts` covers the success-path verification with "preserves the original overflow error when a compaction pass leaves the surface over threshold": a compaction pass replaces the answered history, the newest user input alone keeps the measured surface over the routed threshold, the retry is refused, and the warning names the preserved original error. Upstream's forced-overflow coverage ("replaces every answered tool-call/result pair during forced overflow compaction") owns the newer whole-history replacement semantics.

Repo-wide `typecheck` and `lint` pass clean, along with the compaction-basic suites.
