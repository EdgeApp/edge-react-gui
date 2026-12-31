/**
 * Every secret a run makes or is told: made here, hidden in all that is
 * written, and searched for at the end. A PIN is the exception: its four
 * digits turn up in ordinary text, so it is hidden and searched for only as a
 * field named `…pin` or after `pin=`. Never let a check show one.
 */
import crypto from 'crypto'
import { base16, base64 } from 'rfc4648'

/** Shorter text turns up by chance, so it can neither be hidden nor searched. */
const MIN_SECRET_LENGTH = 8

const SESSION_ID = /sess_[A-Za-z0-9]+/g
/**
 * A field whose name ends in one of these holds a secret, but for `otp` and
 * `text`, which must be the whole name: `text` is what `admin-repo-get`
 * answers, and a wallet repo's text is the wallet's keys.
 */
const SECRET_FIELD =
  /(?:^otp|^text|pin|password|mnemonic|seed|secret|token|auth|key|importText|sessionId)$/i

/** Whether a JSON field of this name holds a key, a credential or a token. */
export function isSecretField(name: string): boolean {
  return SECRET_FIELD.test(name) && !/pub/i.test(name)
}

const isPinField = (name: string): boolean => /pin$/i.test(name)

const randomHex = (bytes: number): string =>
  base16.stringify(crypto.randomBytes(bytes)).toLowerCase()

/**
 * Keys with two encodings: the CLI answers them in base64, and the core also
 * uses them in base16, which would else be neither hidden nor found.
 */
const isStorageKey = (name: string): boolean => /^(?:data|sync)Key$/.test(name)

export interface FoundSecret {
  file: string
  /** What was found, never its value. */
  kind: string
}

export class Secrets {
  /** Value to kind. */
  private readonly values = new Map<string, string>()
  private readonly pins = new Set<string>()

  makePassword(): string {
    const password = `Pw1-${randomHex(12)}`
    this.remember('password', password)
    return password
  }

  makePin(): string {
    const pin = String(crypto.randomInt(1000, 10000))
    this.pins.add(pin)
    return pin
  }

  makeAnswer(): string {
    const answer = `answer ${randomHex(10)}`
    this.remember('recovery answer', answer)
    return answer
  }

  remember(kind: string, value: string): void {
    if (value.trim().length < MIN_SECRET_LENGTH) {
      throw new Error(`A ${kind} is too short to search for`)
    }
    if (this.values.has(value)) return
    this.values.set(value, kind)
    // As it stands inside a JSON string, when quoting changes it:
    const quoted = JSON.stringify(value).slice(1, -1)
    if (quoted !== value) this.values.set(quoted, kind)
  }

  rememberPin(pin: string): void {
    this.pins.add(pin)
  }

  /** Remembers what an answer's secret fields hold, at any depth. */
  rememberFields(value: unknown): void {
    if (typeof value !== 'object' || value == null) return
    for (const [name, inner] of Object.entries(value)) {
      if (typeof inner !== 'string') this.rememberFields(inner)
      else if (!isSecretField(name)) continue
      // `engine-sessions` cuts an id short, just as the engine's log does:
      else if (/^sess_.*…$/.test(inner)) continue
      else if (isPinField(name)) this.pins.add(inner)
      else if (inner.trim().length >= MIN_SECRET_LENGTH) {
        this.remember(name, inner)
        if (isStorageKey(name)) this.rememberBase16(name, inner)
      }
    }
  }

  private rememberBase16(kind: string, key: string): void {
    let bytes: Uint8Array
    try {
      bytes = base64.parse(key)
    } catch {
      return
    }
    if (bytes.length < MIN_SECRET_LENGTH) return
    this.remember(kind, base16.stringify(bytes).toLowerCase())
  }

  /**
   * The kind of the first secret this argument would put on a command line.
   * A PIN counts only as a flag's whole value, or the whole argument: four
   * digits turn up in ordinary amounts and addresses.
   */
  inArgument(arg: string): string | undefined {
    for (const [value, kind] of this.values) {
      if (arg.includes(value)) return kind
    }
    if (this.pins.has(arg.replace(/^--[^=]*=/, ''))) return 'PIN'
  }

  /**
   * The text with every secret out of it, but for a PIN that is in no `pin`
   * field and after no `pin=`.
   */
  hide(text: string): string {
    // Longest first, so a secret that holds another goes whole:
    const known = [...this.values].sort(([a], [b]) => b.length - a.length)
    let out = text
    for (const [value, kind] of known) {
      out = out.split(value).join(`<${kind}>`)
    }
    const hideField =
      (quote: string) =>
      (match: string, name: string, colon: string): string =>
        isSecretField(name)
          ? `${quote}${name}${quote}${colon}${quote}<hidden>${quote}`
          : match
    return (
      out
        .replace(SESSION_ID, 'sess_<hidden>')
        // A field of JSON, by its name:
        .replace(/"(\w+)"(\s*:\s*)"(?:[^"\\]|\\.)*"/g, hideField('"'))
        // The same in JSON that is itself text in a JSON string:
        .replace(/\\"(\w+)\\"(\s*:\s*)\\".*?\\"/g, hideField('\\"'))
        // A PIN written as a number:
        .replace(/("\w*pin\\?"\s*:\s*)\d+/gi, '$1<hidden>')
        // A PIN in a query string or a flag:
        .replace(/(pin=)\d+/gi, '$1<hidden>')
    )
  }

  /** The kinds of secret in some text. */
  find(text: string): string[] {
    const kinds = new Set<string>()
    for (const [value, kind] of this.values) {
      if (text.includes(value)) kinds.add(kind)
    }
    for (const match of text.matchAll(
      /(?:pin\\*"\s*:\s*\\*"?|pin=)(\d+)(?!\d)/gi
    )) {
      if (this.pins.has(match[1])) kinds.add('PIN')
    }
    return [...kinds]
  }
}
