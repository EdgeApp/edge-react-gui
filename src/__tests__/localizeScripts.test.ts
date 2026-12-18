import { describe, expect, it, jest } from '@jest/globals'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { sprintf } from 'sprintf-js'

import {
  chunk,
  extractJsonObject,
  mapPool,
  parseArgs,
  placeholderProblem,
  sprintfTokens
} from '../../scripts/localize/common'
import { JevClient } from '../../scripts/localize/jev'
import { TokenLedger } from '../../scripts/localize/ledger'
import {
  emptyCwd,
  readApiStream,
  readCliResult,
  removeOnExit,
  runProcess
} from '../../scripts/localize/llm'
import {
  distinctSites,
  findUsageSites,
  gitEnv,
  untrackedFiles,
  usageFilesOf,
  type UsageSite
} from '../../scripts/localize/usage'

describe('sprintfTokens', () => {
  it('finds plain, positional and literal tokens, sorted', () => {
    expect(sprintfTokens('Send %2$s to %1$s at 100%% and %d')).toEqual([
      '%%',
      '%1$s',
      '%2$s',
      '%d'
    ])
  })

  it('ignores a percent sign that is not a token', () => {
    expect(sprintfTokens('5 % fee')).toEqual([])
  })
})

describe('placeholderProblem', () => {
  it('accepts reordered positional tokens', () => {
    expect(placeholderProblem('%1$s to %2$s', '%2$s から %1$s')).toBe(undefined)
  })

  it('reports a dropped or changed token', () => {
    expect(placeholderProblem('Send %s', 'Invia')).toBe(
      'placeholders [%s] became []'
    )
    expect(placeholderProblem('Send %1$s', 'Invia %s')).toBe(
      'placeholders [%1$s] became [%s]'
    )
  })

  it('reports a changed line-break count', () => {
    expect(placeholderProblem('One\nTwo', 'Uno Due')).toBe(
      '1 newlines became 0'
    )
  })

  it('accepts a repeated positional token, which sprintf-js formats again', () => {
    expect(sprintf('%1$sを%1$sに送金', 'BTC')).toBe('BTCをBTCに送金')
    expect(placeholderProblem('Send %1$s', '%1$sを%1$sに送金')).toBe(undefined)
    expect(placeholderProblem('Send %1$s to %2$s', '%1$s %1$s')).toBe(
      'placeholders [%1$s %2$s] became [%1$s %1$s]'
    )
    // A plain %s takes the next argument, so its count must match:
    expect(placeholderProblem('Send %s', 'Invia %s %s')).toBe(
      'placeholders [%s] became [%s %s]'
    )
  })

  it('checks the {{link}} markers parseLinkedText needs, in order', () => {
    const english = 'You agree to the {{link}}terms{{/link}}.'
    expect(
      placeholderProblem(english, 'Accetti i {{link}}termini{{/link}}.')
    ).toBe(undefined)
    expect(placeholderProblem(english, 'Accetti i termini.')).toBe(
      'markers [{{link}} {{/link}}] became []'
    )
    expect(
      placeholderProblem(english, 'Accetti i {{collegamento}}termini{{/link}}.')
    ).toBe('markers [{{link}} {{/link}}] became [{{collegamento}} {{/link}}]')
    expect(
      placeholderProblem(english, 'Accetti i {{/link}}termini{{link}}.')
    ).toBe('markers [{{link}} {{/link}}] became [{{/link}} {{link}}]')
  })
})

describe('extractJsonObject', () => {
  it('reads an object wrapped in a code fence', () => {
    expect(extractJsonObject('```json\n{"a": "b"}\n```')).toEqual({ a: 'b' })
  })

  it('throws when the reply has no object', () => {
    expect(() => extractJsonObject('no json here')).toThrow('No JSON object')
  })

  it('skips braces in notes around the object, such as {{link}} markers', () => {
    const reply =
      'I kept the {{link}} markers:\n' +
      '{"terms": "Accetti i {{link}}termini{{/link}}.", "nested": {"brace": "}"}}\n' +
      'Every {{link}} is in place.'
    expect(extractJsonObject(reply)).toEqual({
      terms: 'Accetti i {{link}}termini{{/link}}.',
      nested: { brace: '}' }
    })
  })

  it('fails on a malformed object instead of returning an object nested in it', () => {
    const reply =
      '{"send": {"description": "Sends funds."}, ' +
      '"fee": {"description": "The "network" fee."}}'
    expect(() => extractJsonObject(reply)).toThrow(
      /No JSON object in reply \(the object at offset 0 does not parse: /
    )
  })

  it('skips a malformed object to reach the next one', () => {
    expect(extractJsonObject('{"a": oops} then {"b": "c"}')).toEqual({ b: 'c' })
  })

  it('stops at a brace that never closes', () => {
    expect(() =>
      extractJsonObject('Draft: {"send": {"description": "Sends funds."}')
    ).toThrow('No JSON object in reply (the { at offset 7 never closes)')
  })
})

describe('chunk', () => {
  it('splits into fixed-size pieces with a short last piece', () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]])
    expect(chunk([], 2)).toEqual([])
  })
})

describe('mapPool', () => {
  it('keeps result order and caps the promises in flight', async () => {
    let active = 0
    let peak = 0
    // Each item yields to the event loop a different number of times:
    const results = await mapPool([3, 1, 2, 0], 2, async (yields, index) => {
      ++active
      peak = Math.max(peak, active)
      for (let i = 0; i < yields; ++i) await Promise.resolve()
      --active
      return index * 10
    })
    expect(results).toEqual([0, 10, 20, 30])
    expect(peak).toBe(2)
  })
})

describe('parseArgs', () => {
  it('reads values and bare flags', () => {
    const args = parseArgs(['--locale', 'es,it', '--compare', '--limit', '5'])
    expect(args.get('locale')).toBe('es,it')
    expect(args.get('compare')).toBe('true')
    expect(args.get('limit')).toBe('5')
  })

  it('rejects a positional argument', () => {
    expect(() => parseArgs(['es'])).toThrow('Unexpected argument es')
  })
})

describe('distinctSites', () => {
  const site = (file: string, component: string, line: number): UsageSite => ({
    file,
    component,
    line,
    snippet: ''
  })

  it('keeps one site per file and component', () => {
    const sites = [
      site('src/a.tsx', 'A', 1),
      site('src/a.tsx', 'A', 9),
      site('src/a.tsx', 'B', 20),
      site('src/b.tsx', 'A', 3)
    ]
    expect(distinctSites(sites).map(item => item.line)).toEqual([1, 20, 3])
    expect(usageFilesOf(sites)).toEqual(['src/a.tsx', 'src/b.tsx'])
  })

  it('sorts usage files by code unit, whatever the locale', () => {
    const sites = [site('src/b.tsx', 'A', 1), site('src/C.tsx', 'A', 1)]
    expect(usageFilesOf(sites)).toEqual(['src/C.tsx', 'src/b.tsx'])
  })
})

describe('runProcess', () => {
  it('rejects, without crashing, when the child exits before reading the prompt', async () => {
    // Far larger than a pipe buffer, so the write fails with EPIPE:
    const prompt = 'x'.repeat(1024 * 1024)
    await expect(
      runProcess(
        process.execPath,
        ['-e', 'process.exit(3)'],
        prompt,
        os.tmpdir()
      )
    ).rejects.toThrow('exited 3')
  })

  it('keeps a multibyte character that arrives split across two reads', async () => {
    // 90,000 bytes of 送 (3 bytes each), written as two pieces that split
    // a character, past a 64 KiB pipe read and a moment apart:
    const child = [
      "const text = Buffer.from('送'.repeat(30000))",
      'process.stdout.write(text.subarray(0, 65537))',
      'setTimeout(() => process.stdout.write(text.subarray(65537)), 50)'
    ].join('\n')
    const output = await runProcess(
      process.execPath,
      ['-e', child],
      '',
      os.tmpdir()
    )
    expect(output).toBe('送'.repeat(30000))
  })

  it('kills a child that runs past the deadline and rejects', async () => {
    // The child would sit for 10 s, far past the 200 ms deadline. jestSetup
    // fakes the timers, so the deadline passes when they advance:
    const result = runProcess(
      process.execPath,
      ['-e', 'setTimeout(() => {}, 10000)'],
      '',
      os.tmpdir(),
      200
    )
    jest.advanceTimersByTime(200)
    await expect(result).rejects.toThrow('timed out after 0.2 s')
  })
})

describe('emptyCwd', () => {
  type ExitEvent = 'exit' | 'SIGINT' | 'SIGTERM'
  type Listener = (...args: unknown[]) => void
  const events: ExitEvent[] = ['exit', 'SIGINT', 'SIGTERM']
  // The plain emitter view takes any event name, signals and exit alike:
  const emitter: NodeJS.EventEmitter = process
  const listenersOf = (event: ExitEvent): Listener[] =>
    emitter.listeners(event) as Listener[]

  /** Runs `register` and returns the listeners it added per event. */
  function addedListeners(register: () => void): Record<ExitEvent, Listener[]> {
    const before = new Map(events.map(event => [event, listenersOf(event)]))
    register()
    const added = (event: ExitEvent): Listener[] =>
      listenersOf(event).filter(
        listener => before.get(event)?.includes(listener) !== true
      )
    return {
      exit: added('exit'),
      SIGINT: added('SIGINT'),
      SIGTERM: added('SIGTERM')
    }
  }

  function removeAll(added: Record<ExitEvent, Listener[]>): void {
    for (const event of events) {
      for (const listener of added[event]) {
        emitter.removeListener(event, listener)
      }
    }
  }

  it('makes one empty directory per run, removed on exit, SIGINT or SIGTERM', () => {
    let dir = ''
    const added = addedListeners(() => {
      dir = emptyCwd()
    })
    try {
      expect(emptyCwd()).toBe(dir)
      expect(fs.readdirSync(dir)).toEqual([])
      expect(added.exit).toHaveLength(1)
      expect(added.SIGINT).toHaveLength(1)
      expect(added.SIGTERM).toHaveLength(1)
    } finally {
      removeAll(added)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('removes the directory when the process exits', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'localize-test-'))
    const added = addedListeners(() => {
      removeOnExit(dir)
    })
    try {
      for (const listener of added.exit) listener(0)
      expect(fs.existsSync(dir)).toBe(false)
    } finally {
      removeAll(added)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  it('removes the directory on a signal, then raises the signal again', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'localize-test-'))
    const kill = jest.spyOn(process, 'kill').mockImplementation(() => true)
    const added = addedListeners(() => {
      removeOnExit(dir)
    })
    try {
      for (const listener of added.SIGTERM) listener('SIGTERM')
      expect(fs.existsSync(dir)).toBe(false)
      expect(kill).toHaveBeenCalledWith(process.pid, 'SIGTERM')
      // Both signal listeners are gone, so the raised signal ends the process:
      expect(process.listeners('SIGINT')).not.toContain(added.SIGINT[0])
      expect(process.listeners('SIGTERM')).not.toContain(added.SIGTERM[0])
    } finally {
      kill.mockRestore()
      removeAll(added)
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('readCliResult', () => {
  const usage = {
    input_tokens: 3,
    output_tokens: 7,
    cache_creation_input_tokens: 100,
    cache_read_input_tokens: 0
  }

  it('returns the reply and counts its tokens', () => {
    const ledger = new TokenLedger()
    const stdout = JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: '{"send": "Invia"}',
      usage
    })
    expect(readCliResult(stdout, 'sonnet', ledger)).toBe('{"send": "Invia"}')
    expect(ledger.claudeTotal().outputTokens).toBe(7)
  })

  it('names the subtype and errors of a failed run, and still counts its tokens', () => {
    const ledger = new TokenLedger()
    const stdout = JSON.stringify({
      type: 'result',
      subtype: 'error_during_execution',
      is_error: true,
      errors: ['API Error: 529 Overloaded'],
      usage
    })
    expect(() => readCliResult(stdout, 'sonnet', ledger)).toThrow(
      'claude CLI error_during_execution: API Error: 529 Overloaded'
    )
    expect(ledger.claudeTotal().calls).toBe(1)
  })

  it('reports a model error that carries its text in result', () => {
    const stdout = JSON.stringify({
      subtype: 'success',
      is_error: true,
      result: 'Prompt is too long'
    })
    expect(() => readCliResult(stdout, 'sonnet', new TokenLedger())).toThrow(
      'claude CLI error: Prompt is too long'
    )
  })
})

describe('readApiStream', () => {
  type StreamEvent = { type: string } & Record<string, unknown>
  /** A streamed Messages API reply, as server-sent events. */
  const stream = (...events: StreamEvent[]): string =>
    events
      .map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
      .join('')
  const start: StreamEvent = {
    type: 'message_start',
    message: {
      id: 'msg_1',
      usage: {
        input_tokens: 3,
        output_tokens: 1,
        cache_creation_input_tokens: 100,
        cache_read_input_tokens: 0
      }
    }
  }
  const text = (index: number, value: string): StreamEvent => ({
    type: 'content_block_delta',
    index,
    delta: { type: 'text_delta', text: value }
  })
  const end = (stopReason: string): StreamEvent => ({
    type: 'message_delta',
    delta: { stop_reason: stopReason },
    usage: { output_tokens: 7 }
  })

  it('joins the text deltas, skips thinking and pings, and counts the tokens', () => {
    const ledger = new TokenLedger()
    const body = stream(
      start,
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'thinking', thinking: '' }
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'signature_delta', signature: 'abc' }
      },
      { type: 'ping' },
      text(1, '{"send": '),
      text(1, '"Invia"}'),
      end('end_turn'),
      { type: 'message_stop' }
    )
    expect(readApiStream(body, 'sonnet', ledger)).toBe('{"send": "Invia"}')
    expect(ledger.claudeTotal()).toEqual({
      calls: 1,
      inputTokens: 3,
      outputTokens: 7,
      cacheCreationTokens: 100,
      cacheReadTokens: 0
    })
  })

  it('names the stop reason of a reply cut off or refused, and still counts its tokens', () => {
    for (const stopReason of ['max_tokens', 'refusal']) {
      const ledger = new TokenLedger()
      const body = stream(start, text(0, '{"send": "Inv'), end(stopReason))
      expect(() => readApiStream(body, 'sonnet', ledger)).toThrow(
        `Anthropic API reply stopped with ${stopReason}`
      )
      expect(ledger.claudeTotal().calls).toBe(1)
    }
  })

  it('reports an error event in the stream', () => {
    const body = stream(start, {
      type: 'error',
      error: { type: 'overloaded_error', message: 'Overloaded' }
    })
    expect(() => readApiStream(body, 'sonnet', new TokenLedger())).toThrow(
      'Anthropic API stream error overloaded_error: Overloaded'
    )
  })
})

describe('JevClient', () => {
  it('warns about a missing key once, however many clients a script makes', () => {
    const savedKey = process.env.TYPESAFE_API_KEY
    delete process.env.TYPESAFE_API_KEY
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      expect(new JevClient(new TokenLedger()).enabled).toBe(false)
      expect(new JevClient(new TokenLedger()).enabled).toBe(false)
      expect(warn).toHaveBeenCalledTimes(1)
    } finally {
      warn.mockRestore()
      if (savedKey != null) process.env.TYPESAFE_API_KEY = savedKey
    }
  })

  it('aborts an attempt that runs past its deadline and retries it', async () => {
    const savedKey = process.env.TYPESAFE_API_KEY
    process.env.TYPESAFE_API_KEY = 'test-key'
    const signals: Array<AbortSignal | undefined> = []
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (_url, init) => {
        const signal = init?.signal ?? undefined
        signals.push(signal)
        if (signals.length === 1) {
          // A stalled connection: settles only when the deadline aborts it.
          return await new Promise<Response>((resolve, reject) => {
            signal?.addEventListener('abort', () => {
              reject(new Error('aborted'))
            })
          })
        }
        return new Response(
          JSON.stringify({
            answers: { same: { type: 'noul', noul: 0.9 } },
            usage: { input_tokens: 10, output_tokens: 2 }
          })
        )
      })
    try {
      const ledger = new TokenLedger()
      const jev = new JevClient(ledger)
      const answers = jev.ask('state', {
        same: { type: 'noul', instructions: 'Same meaning?' }
      })
      // jestSetup fakes the timers: pass the 30 s deadline, then the 2 s
      // wait before the retry:
      await jest.advanceTimersByTimeAsync(30 * 1000)
      expect(signals[0]?.aborted).toBe(true)
      await jest.advanceTimersByTimeAsync(2 * 1000)
      expect((await answers).same).toEqual({ type: 'noul', noul: 0.9 })
      expect(fetchSpy).toHaveBeenCalledTimes(2)
      expect(signals[1]?.aborted).toBe(false)
    } finally {
      fetchSpy.mockRestore()
      if (savedKey == null) delete process.env.TYPESAFE_API_KEY
      else process.env.TYPESAFE_API_KEY = savedKey
    }
  })
})

describe('findUsageSites', () => {
  interface ScratchRepo {
    root: string
    git: (...args: string[]) => void
    write: (file: string, text: string) => void
  }

  /**
   * Runs a test in a new scratch git repository, removed afterwards. Git
   * hands GIT_DIR and the other GIT_* variables to its hooks, and the husky
   * pre-commit hook runs these tests. Every git call here drops them, as
   * findUsageSites and untrackedFiles do, so that none of them acts on the
   * repository being committed instead of the scratch one.
   */
  const inScratchRepo = (test: (repo: ScratchRepo) => void): void => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'localize-usage-'))
    const git = (...args: string[]): void => {
      execFileSync('git', args, { cwd: root, env: gitEnv() })
    }
    const write = (file: string, text: string): void => {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
      fs.writeFileSync(path.join(root, file), text)
    }
    try {
      git('init', '--quiet')
      test({ root, git, write })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }

  it('reads lstrings uses, falls back to literals, and skips tests and ignored files', () => {
    inScratchRepo(({ root, git, write }) => {
      // A developer config that colors all git output:
      git('config', 'color.ui', 'always')
      git('config', 'color.grep', 'always')
      write('.gitignore', 'src/ignored.ts\n')
      write('src/Scene.tsx', "lstrings.alpha\nnavigate('alpha')\n")
      write('src/routes.ts', "type Route = 'alpha' | 'beta'\n")
      write('src/errors.ts', "throw new LookupError('beta')\n")
      write('src/__tests__/Scene.test.tsx', 'lstrings.alpha\n')
      write('src/components/__tests__/Row.test.tsx', 'lstrings.alpha\n')
      write('src/ignored.ts', 'lstrings.gamma\n')
      git('add', '.')
      // Written after `git add`, so these files are untracked:
      write('src/NewScene.tsx', 'lstrings.gamma\n')
      write('src/AScene.tsx', '\nlstrings.alpha\n')

      const sites = findUsageSites(new Set(['alpha', 'beta', 'gamma']), root)
      // alpha has lstrings uses, so its route-name literals do not count,
      // and its sites are in file order, untracked or not:
      expect(
        sites.get('alpha')?.map(item => `${item.file}:${item.line}`)
      ).toEqual(['src/AScene.tsx:2', 'src/Scene.tsx:1'])
      // beta is only named as a literal, as a dynamic lookup would:
      expect(usageFilesOf(sites.get('beta') ?? [])).toEqual([
        'src/errors.ts',
        'src/routes.ts'
      ])
      expect(usageFilesOf(sites.get('gamma') ?? [])).toEqual([
        'src/NewScene.tsx'
      ])
      expect(
        untrackedFiles(
          ['src/Scene.tsx', 'src/NewScene.tsx', 'src/AScene.tsx'],
          root
        )
      ).toEqual(['src/AScene.tsx', 'src/NewScene.tsx'])
    })
  })

  it('reads non-ASCII file names, and treats no match as no usage', () => {
    inScratchRepo(({ root, git, write }) => {
      write('src/Übersicht.tsx', 'lstrings.alpha\n')
      git('add', '.')
      // Written after `git add`, so it is untracked:
      write('src/Zähler.tsx', 'lstrings.beta\n')
      const sites = findUsageSites(new Set(['alpha', 'beta']), root)
      expect(sites.get('alpha')?.map(item => item.file)).toEqual([
        'src/Übersicht.tsx'
      ])
      expect(
        untrackedFiles(['src/Übersicht.tsx', 'src/Zähler.tsx'], root)
      ).toEqual(['src/Zähler.tsx'])

      // No line names a key-like literal at all, so git grep exits 1:
      write('src/Übersicht.tsx', 'export const x = 1\n')
      write('src/Zähler.tsx', 'export const y = 2\n')
      expect(findUsageSites(new Set(['alpha', 'beta']), root).size).toBe(0)
    })
  })
})
