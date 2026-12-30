import { describe, expect, it } from '@jest/globals'
import { makeMemoryDisklet } from 'disklet'
import type { EdgeAccount, EdgeContext, EdgeUserInfo } from 'edge-core-js'

import { core, type CoreState } from '../../reducers/CoreReducer'
import type { LoginPayload } from '../../reducers/scenes/SettingsReducer'
import type { Action } from '../../types/reduxTypes'

const start = (
  localUsers: Array<Pick<EdgeUserInfo, 'loginId' | 'lastLogin'>>
): Action => {
  const context: Partial<EdgeContext> = {
    localUsers: localUsers as EdgeUserInfo[]
  }
  return {
    type: 'CORE/CONTEXT/ADD_CONTEXT',
    data: { context: context as EdgeContext, disklet: makeMemoryDisklet() }
  }
}

const login = (rootLoginId: string, lastLogin: Date): Action => {
  const account: Partial<EdgeAccount> = { rootLoginId, lastLogin }
  const data: Partial<LoginPayload> = { account: account as EdgeAccount }
  return { type: 'LOGIN', data: data as LoginPayload }
}

const run = (...actions: Action[]): CoreState =>
  actions.reduce<CoreState | undefined>(core, undefined)!

describe('loginDates', () => {
  const may = new Date('2027-05-01')
  const june = new Date('2027-06-01')
  const july = new Date('2027-07-01')

  it('reports the login before this session', () => {
    const state = run(
      start([{ loginId: 'bob', lastLogin: may }]),
      login('bob', june)
    )
    expect(state.loginDates.priorLogin).toEqual(may)
  })

  it('reports the first session to a second login in the same process', () => {
    const state = run(
      start([{ loginId: 'bob', lastLogin: may }]),
      login('bob', june),
      { type: 'LOGOUT' },
      login('bob', july)
    )
    expect(state.loginDates.priorLogin).toEqual(june)
  })

  it('keeps accounts apart', () => {
    const state = run(
      start([
        { loginId: 'bob', lastLogin: may },
        { loginId: 'alice', lastLogin: june }
      ]),
      login('bob', july),
      { type: 'LOGOUT' },
      login('alice', july)
    )
    expect(state.loginDates.priorLogin).toEqual(june)
  })

  it('has no prior login for an account new to this device', () => {
    const state = run(
      start([{ loginId: 'bob', lastLogin: undefined }]),
      login('alice', june)
    )
    expect(state.loginDates.priorLogin).toBe(undefined)
  })

  it('has no prior login for a stored account with no date', () => {
    const state = run(
      start([{ loginId: 'bob', lastLogin: undefined }]),
      login('bob', june)
    )
    expect(state.loginDates.priorLogin).toBe(undefined)
  })

  it('forgets the prior login at logout', () => {
    const state = run(
      start([{ loginId: 'bob', lastLogin: may }]),
      login('bob', june),
      { type: 'LOGOUT' }
    )
    expect(state.loginDates.priorLogin).toBe(undefined)
  })
})
