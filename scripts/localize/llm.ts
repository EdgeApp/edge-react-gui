import { spawn } from 'child_process'
import {
  asArray,
  asBoolean,
  asJSON,
  asNumber,
  asObject,
  asOptional,
  asString,
  asUnknown
} from 'cleaners'
import fs from 'fs'
import os from 'os'
import path from 'path'

import type { TokenLedger } from './ledger'

export type ClaudeModel = 'haiku' | 'sonnet' | 'opus'

export interface ClaudeRequest {
  model: ClaudeModel
  /** Sent as the system prompt, which both backends cache as a prefix. */
  system: string
  prompt: string
}

const API_MODEL_IDS: Record<ClaudeModel, string> = {
  haiku: 'claude-haiku-5-5',
  sonnet: 'claude-sonnet-5-5',
  opus: 'claude-opus-5-5'
}
const MAX_ATTEMPTS = 3
const MAX_OUTPUT_TOKENS = 32000
/**
 * How long one Claude call may run before it is stopped and counts as a
 * failed attempt, which askClaude retries.
 */
const REQUEST_TIMEOUT_MS = 15 * 60 * 1000

/**
 * The CLI's JSON result. A failed run has a `subtype` such as
 * error_during_execution and its messages in `errors`, and no `result`.
 */
const asCliResult = asJSON(
  asObject({
    is_error: asBoolean,
    subtype: asOptional(asString),
    result: asOptional(asString),
    errors: asOptional(asArray(asString)),
    usage: asOptional(
      asObject({
        input_tokens: asNumber,
        output_tokens: asNumber,
        cache_creation_input_tokens: asOptional(asNumber, 0),
        cache_read_input_tokens: asOptional(asNumber, 0)
      })
    )
  })
)

const asApiUsage = asObject({
  input_tokens: asNumber,
  output_tokens: asNumber,
  cache_creation_input_tokens: asOptional(asNumber, 0),
  cache_read_input_tokens: asOptional(asNumber, 0)
})

/** The Messages API stream events readApiStream reads; it skips the rest. */
const asStreamEvent = asObject({ type: asString })
const asMessageStart = asObject({ message: asObject({ usage: asApiUsage }) })
const asContentDelta = asObject({
  delta: asObject({ type: asString, text: asOptional(asString) })
})
const asMessageDelta = asObject({
  delta: asObject({ stop_reason: asOptional(asString) }),
  usage: asObject({ output_tokens: asNumber })
})
const asStreamError = asObject({
  error: asObject({ type: asString, message: asString })
})

/**
 * Sends one prompt to Claude and returns the text reply.
 * Uses the Anthropic Messages API when ANTHROPIC_API_KEY is set,
 * and the local `claude` CLI (the developer's subscription) otherwise.
 */
export async function askClaude(
  request: ClaudeRequest,
  ledger: TokenLedger
): Promise<string> {
  const apiKey = process.env.ANTHROPIC_API_KEY
  let lastError: unknown
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; ++attempt) {
    try {
      return apiKey != null && apiKey !== ''
        ? await askApi(request, apiKey, ledger)
        : await askCli(request, ledger)
    } catch (error: unknown) {
      lastError = error
      console.warn(
        `Claude ${request.model} attempt ${attempt} failed: ${errorMessage(
          error
        )}`
      )
      if (attempt < MAX_ATTEMPTS) await delay(5000 * attempt)
    }
  }
  throw lastError
}

export function describeBackend(): string {
  const apiKey = process.env.ANTHROPIC_API_KEY
  return apiKey != null && apiKey !== ''
    ? 'Anthropic API (ANTHROPIC_API_KEY)'
    : 'claude CLI (subscription)'
}

async function askCli(
  request: ClaudeRequest,
  ledger: TokenLedger
): Promise<string> {
  const args = [
    '-p',
    '--model',
    request.model,
    '--output-format',
    'json',
    '--system-prompt',
    request.system,
    '--tools',
    '',
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--no-session-persistence'
  ]
  const stdout = await runProcess('claude', args, request.prompt, emptyCwd())
  return readCliResult(stdout, request.model, ledger)
}

/**
 * Reads the CLI's JSON result: records its token usage, failed runs
 * included, and returns the reply text, or throws an error that names the
 * failure's subtype and the CLI's own error text.
 */
export function readCliResult(
  stdout: string,
  model: ClaudeModel,
  ledger: TokenLedger
): string {
  const result = asCliResult(stdout)
  if (result.usage != null) {
    ledger.addClaude(model, {
      inputTokens: result.usage.input_tokens,
      outputTokens: result.usage.output_tokens,
      cacheCreationTokens: result.usage.cache_creation_input_tokens,
      cacheReadTokens: result.usage.cache_read_input_tokens
    })
  }
  if (!result.is_error && result.result != null) return result.result
  const errors = result.errors ?? []
  const detail =
    errors.length > 0 ? errors.join('; ') : result.result ?? 'no error text'
  // A model error keeps subtype "success" and carries its text in result:
  const kind =
    result.subtype == null || result.subtype === 'success'
      ? 'error'
      : result.subtype
  throw new Error(`claude CLI ${kind}: ${detail}`)
}

async function askApi(
  request: ClaudeRequest,
  apiKey: string,
  ledger: TokenLedger
): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => {
    controller.abort()
  }, REQUEST_TIMEOUT_MS)
  try {
    // The reply is streamed because Node's fetch gives up when no response
    // headers arrive within 300 s, which a long unstreamed reply runs past.
    // The whole stream is read before readApiStream parses it:
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
        'x-api-key': apiKey
      },
      body: JSON.stringify({
        model: API_MODEL_IDS[request.model],
        max_tokens: MAX_OUTPUT_TOKENS,
        stream: true,
        system: [
          {
            type: 'text',
            text: request.system,
            cache_control: { type: 'ephemeral' }
          }
        ],
        messages: [{ role: 'user', content: request.prompt }]
      }),
      signal: controller.signal
    })
    const body = await response.text()
    if (!response.ok) {
      throw new Error(`Anthropic API ${response.status}: ${body.slice(0, 500)}`)
    }
    return readApiStream(body, request.model, ledger)
  } catch (error: unknown) {
    // The abort rejects with a bare AbortError; name the deadline instead:
    if (controller.signal.aborted) {
      throw new Error(
        `Anthropic API call timed out after ${REQUEST_TIMEOUT_MS / 1000} s`
      )
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Reads a streamed Messages API reply: records its token usage, and returns
 * the reply text when the reply ended on its own, or throws an error that
 * names why it stopped (max_tokens, refusal) or the stream's error event.
 * Thinking blocks are skipped. Exported for tests.
 */
export function readApiStream(
  body: string,
  model: ClaudeModel,
  ledger: TokenLedger
): string {
  let usage: ReturnType<typeof asApiUsage> | undefined
  let outputTokens: number | undefined
  let stopReason: string | undefined
  let streamError: string | undefined
  let text = ''
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue
    const event: unknown = asJSON(asUnknown)(line.slice('data:'.length))
    switch (asStreamEvent(event).type) {
      case 'message_start':
        usage = asMessageStart(event).message.usage
        break
      case 'content_block_delta': {
        const { delta } = asContentDelta(event)
        if (delta.type === 'text_delta') text += delta.text ?? ''
        break
      }
      case 'message_delta': {
        // Its usage counts the whole reply so far:
        const messageDelta = asMessageDelta(event)
        stopReason = messageDelta.delta.stop_reason
        outputTokens = messageDelta.usage.output_tokens
        break
      }
      case 'error': {
        const { error } = asStreamError(event)
        streamError = `${error.type}: ${error.message}`
        break
      }
    }
  }
  if (usage != null) {
    ledger.addClaude(model, {
      inputTokens: usage.input_tokens,
      outputTokens: outputTokens ?? usage.output_tokens,
      cacheCreationTokens: usage.cache_creation_input_tokens,
      cacheReadTokens: usage.cache_read_input_tokens
    })
  }
  if (streamError != null) {
    throw new Error(`Anthropic API stream error ${streamError}`)
  }
  // A reply cut off at max_tokens or refused would otherwise fail later as
  // unparseable JSON, with its cause lost:
  if (stopReason !== 'end_turn') {
    throw new Error(
      `Anthropic API reply stopped with ${stopReason ?? 'no stop reason'}`
    )
  }
  return text
}

let cliCwd: string | undefined

/**
 * The CLI runs from an empty directory so no project instructions
 * or settings leak into the prompt. One directory serves the whole run,
 * and it is removed when the script exits or is interrupted. Exported for tests.
 */
export function emptyCwd(): string {
  if (cliCwd == null) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'localize-claude-'))
    removeOnExit(dir)
    cliCwd = dir
  }
  return cliCwd
}

/**
 * Removes a directory when the process exits, and on SIGINT or SIGTERM,
 * which skip `exit` listeners. A signal listener replaces Node's default of
 * ending the process, so after removing the directory it drops both signal
 * listeners and raises the signal again, which ends the process the
 * default way. Exported for tests.
 */
export function removeOnExit(dir: string): void {
  const remove = (): void => {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  const onSignal = (signal: NodeJS.Signals): void => {
    remove()
    process.removeListener('SIGINT', onSignal)
    process.removeListener('SIGTERM', onSignal)
    process.kill(process.pid, signal)
  }
  process.once('exit', remove)
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
}

/**
 * Runs a command with the given stdin and resolves with its stdout, or
 * kills it and rejects once it runs past `timeoutMs`. Exported for tests.
 */
export async function runProcess(
  command: string,
  args: string[],
  stdin: string,
  cwd: string,
  timeoutMs: number = REQUEST_TIMEOUT_MS
): Promise<string> {
  return await new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd })
    let stdout = ''
    let stderr = ''
    let stdinError: Error | undefined
    // A child that never exits, such as a CLI waiting on a stalled
    // connection or on a login prompt nobody answers, would hold its pool
    // worker for good. SIGKILL, because a stuck process may ignore SIGTERM:
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      child.kill('SIGKILL')
    }, timeoutMs)
    // The stream decoder holds back a UTF-8 character split across two
    // reads until its last bytes arrive, where decoding each chunk alone
    // would turn it into U+FFFD inside a Japanese or Chinese value:
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      stdout += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk
    })
    // A child that exits before reading all of a large prompt breaks the
    // pipe. Keep that error for the exit report below instead of letting
    // the unhandled EPIPE end the script:
    child.stdin.on('error', (error: Error) => {
      stdinError = error
    })
    child.on('error', error => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('close', code => {
      clearTimeout(timer)
      if (timedOut) {
        reject(new Error(`${command} timed out after ${timeoutMs / 1000} s`))
        return
      }
      // The CLI exits non-zero on a model error but still prints the
      // JSON result, which carries the usage and the error text:
      if (code === 0 || stdout.trim().startsWith('{')) resolve(stdout)
      else {
        const pipe =
          stdinError == null
            ? ''
            : ` (writing the prompt: ${stdinError.message})`
        reject(new Error(`${command} exited ${code}: ${stderr.trim()}${pipe}`))
      }
    })
    child.stdin.end(stdin)
  })
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function delay(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms))
}
