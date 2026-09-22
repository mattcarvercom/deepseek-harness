/**
 * Profile-named Codex one-shot subagent provider. Every accepted run starts a
 * fresh official package-local Codex wrapper with `app-server --stdio` in the
 * delegating Session's workspace and publishes only after an ephemeral thread exists.
 *
 * @module @deepseek-ai/dsh-subagent-codex
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { MAX_TIMER_DELAY_MS } from '@deepseek-ai/dsh-timeout'
import {
  assertPositiveFinite,
  NO_START_CAPABILITIES,
  assertUsableCwd,
  type ResolvedSubagentStartRequest,
  type SubagentCapabilities,
  type SubagentProvider,
} from '@deepseek-ai/dsh-subagent'
import {
  CODEX_PERMISSION_MODES,
  DEFAULT_CODEX_PERMISSION_MODE,
  DEFAULT_DISPOSE_GRACE_MS,
  DEFAULT_HANDSHAKE_TIMEOUT_MS,
  DEFAULT_RUN_ACTIVITY_TIMEOUT_MS,
  codexStartupFailure,
  startCodexRun,
  type CodexPermissionMode,
  type CodexRunSpec,
} from './run.ts'

export const name = 'subagent-codex'
export const inject = ['subagents', 'subprocess']

const DEFAULT_PROVIDER_NAME = 'codex'

/** Deployment-owned model, permission, environment, and process-release settings. */
export interface Config {
  /** Provider name on `ctx.subagents` (default `codex`). */
  providerName?: string
  /** Native Codex model fixed for this instance; omitted to inherit Codex settings. */
  model?: string
  /**
   * Explicit environment entries layered over the subprocess seam's
   * credential-scrubbed parent environment.
   */
  env?: Record<string, string>
  /** Native non-interactive permission mode fixed for this Provider instance. */
  permissionMode?: CodexPermissionMode
  /** Grace in milliseconds between app-server managed-range termination tiers. */
  disposeGraceMs?: number
  /**
   * Deadline in milliseconds for the pre-publication handshake (`initialize`
   * and `thread/start`); a silent app-server fails the delegation at the
   * deadline with category `transport` instead of waiting indefinitely.
   * `0` disables the deadline.
   */
  handshakeTimeoutMs?: number
  /**
   * Silence bound in milliseconds for protocol frames while the published
   * turn is in flight; a silent app-server fails the delegation at the
   * deadline with category `transport`. `0` leaves the turn unbounded.
   */
  runActivityTimeoutMs?: number
}

export const Config: z<Config> = z.object({
  providerName: z.string().min(1).default(DEFAULT_PROVIDER_NAME),
  model: z.string().min(1),
  env: z.dict(z.string()).default({}),
  permissionMode: z.union([...CODEX_PERMISSION_MODES])
    .default(DEFAULT_CODEX_PERMISSION_MODE),
  disposeGraceMs: z.number().default(DEFAULT_DISPOSE_GRACE_MS),
  handshakeTimeoutMs: z.number().default(DEFAULT_HANDSHAKE_TIMEOUT_MS),
  runActivityTimeoutMs: z.number().default(DEFAULT_RUN_ACTIVITY_TIMEOUT_MS),
})

type ResolvedConfig = Omit<Required<Config>, 'model'> & Pick<Config, 'model'>

class CodexProvider implements SubagentProvider {
  readonly capabilities: SubagentCapabilities = NO_START_CAPABILITIES
  readonly inheritsParentContext = false

  constructor(
    readonly name: string,
    private readonly ctx: Context,
    private readonly config: ResolvedConfig,
  ) {}

  start(request: ResolvedSubagentStartRequest) {
    let cwd: string
    try {
      cwd = assertUsableCwd('subagent-codex', 'child cwd', request.cwd)
    } catch (error: unknown) {
      if (request.signal.aborted) {
        throw new Error(
          'subagent-codex: request was aborted before app-server startup',
        )
      }
      throw codexStartupFailure(error)
    }
    const spec: CodexRunSpec = {
      cwd,
      ...this.config.model === undefined ? {} : { model: this.config.model },
      permissionMode: this.config.permissionMode,
      env: this.config.env,
      disposeGraceMs: this.config.disposeGraceMs,
      handshakeTimeoutMs: this.config.handshakeTimeoutMs,
      runActivityTimeoutMs: this.config.runActivityTimeoutMs,
      onUnassociatedFrame: (line) => {
        this.ctx.logger.warn(`subagent-codex "${this.name}": ${line}`)
      },
      spawn: spawnSpec => this.ctx.subprocess.spawn(spawnSpec),
      onError: (error, stopReason) => {
        this.ctx.logger.warn(
          `subagent-codex "${this.name}": child run failed (${stopReason}): ${error.message}`,
        )
      },
    }
    return startCodexRun(request, spec)
  }
}

/**
 * Register one Profile-named Codex provider.
 * @param ctx - context carrying shared subagent and subprocess services.
 * @param config - registry name, optional model, permission mode, child
 *   environment, disposal grace, handshake deadline, and run activity
 *   watchdog.
 */
export function apply(ctx: Context, config: Config): void {
  const resolved: ResolvedConfig = {
    providerName: config.providerName ?? DEFAULT_PROVIDER_NAME,
    ...config.model === undefined ? {} : { model: config.model },
    env: config.env as Record<string, string>,
    permissionMode: config.permissionMode ?? DEFAULT_CODEX_PERMISSION_MODE,
    disposeGraceMs: config.disposeGraceMs as number,
    handshakeTimeoutMs: config.handshakeTimeoutMs as number,
    runActivityTimeoutMs: config.runActivityTimeoutMs as number,
  }
  assertPositiveFinite(
    'subagent-codex',
    'disposeGraceMs',
    resolved.disposeGraceMs,
  )
  if (resolved.disposeGraceMs > MAX_TIMER_DELAY_MS) {
    throw new Error(
      `subagent-codex: disposeGraceMs must be no greater than ${MAX_TIMER_DELAY_MS}`,
    )
  }
  if (!Number.isFinite(resolved.handshakeTimeoutMs) || resolved.handshakeTimeoutMs < 0) {
    throw /* plain-error: Plugin load-time config validation matching sibling checks. */ new Error(
      'subagent-codex: handshakeTimeoutMs must be a non-negative finite number',
    )
  }
  if (resolved.handshakeTimeoutMs > MAX_TIMER_DELAY_MS) {
    throw /* plain-error: Plugin load-time config validation matching sibling checks. */ new Error(
      `subagent-codex: handshakeTimeoutMs must be no greater than ${MAX_TIMER_DELAY_MS}`,
    )
  }
  if (!Number.isFinite(resolved.runActivityTimeoutMs) || resolved.runActivityTimeoutMs < 0) {
    throw /* plain-error: Plugin load-time config validation matching sibling checks. */ new Error(
      'subagent-codex: runActivityTimeoutMs must be a non-negative finite number',
    )
  }
  if (resolved.runActivityTimeoutMs > MAX_TIMER_DELAY_MS) {
    throw /* plain-error: Plugin load-time config validation matching sibling checks. */ new Error(
      `subagent-codex: runActivityTimeoutMs must be no greater than ${MAX_TIMER_DELAY_MS}`,
    )
  }
  ctx.subagents.registerProvider(new CodexProvider(
    resolved.providerName,
    ctx,
    resolved,
  ))
}
