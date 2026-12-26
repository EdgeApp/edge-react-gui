import type { CliResult } from '../core/cliCalls'

/** The fresh account the fakes' phone and CLI peer share. */
export const FRESH_ACCOUNT = {
  username: 'e2e fresh',
  password: 'a-fresh-password',
  pin: '0000',
  loginId: 'bG9naW4=',
  sessionId: 'sess_1'
}

/** A CLI call that succeeds and prints this answer. */
export const cliAnswer = (answer: object): Omit<CliResult, 'json'> => ({
  code: 0,
  stdout: JSON.stringify(answer),
  stderr: ''
})
