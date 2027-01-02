import { describe, expect, it } from '@jest/globals'

import { edgeLoginLinkOf } from '../core/appLinks'
import type { HierarchyNode } from '../core/device'
import { CheckpointFailure, HarnessError } from '../core/result'
import { makeDeviceContext } from '../test/deviceContext'
import { type FakeCliAnswer, makeCliContext } from '../test/fakeCli'
import { inTurn, makeFakeClock } from '../test/fakeClock'
import { afterTap, type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import { settle } from '../test/settle'
import { SCAM_WARNING } from './links'
import { SCANNER_OPEN } from './scan'
import {
  ACCEPT_TITLE,
  acceptOffer,
  allowSpending,
  cancelConfirmation,
  CLI_NAME,
  cliApproveRefused,
  cliApproveShare,
  cliCancelShare,
  cliCanSign,
  cliMakeWallet,
  cliOfferShare,
  cliRequestShare,
  cliRequireNone,
  cliSharedWallet,
  cliShareState,
  cliWaitForShare,
  closeSheet,
  closeWithOk,
  CONFIRM_SLIDE,
  HISTORY_TITLE,
  MODE_TITLE,
  NICKNAME_TITLE,
  openReceive,
  openShareChooser,
  openShareHistory,
  openShareLink,
  openShareScanner,
  PHONE_NAME,
  RECEIVE_TITLE,
  RECEIVED_TITLE,
  requireShared,
  SELECT_TITLE,
  selectShared,
  SHARED_PILL,
  SHARED_TITLE,
  slideToShare,
  typeNickname,
  waitForClosedRequest
} from './walletShare'

const LOBBY = 'aSecretLobby'
const share = (state = 'pending', over: object = {}): object => ({
  shareId: 'share_1',
  lobbyId: LOBBY,
  uri: edgeLoginLinkOf(LOBBY),
  state,
  error: null,
  receivedWalletIds: null,
  ...over
})
const answered = (answer: object): FakeCliAnswer => ({
  code: 0,
  stdout: JSON.stringify(answer)
})
const refused = (message: string, code = 5): FakeCliAnswer => ({
  code,
  stderr: JSON.stringify(
    { error: { code: 'INTERNAL_ERROR', message, requestId: 'r', status: 500 } },
    null,
    2
  )
})
const BITCOIN = { name: 'Shared Bitcoin', code: 'BTC', walletId: 'w1' }

/** A share that the CLI has open. */
const pendingShare = async (): ReturnType<typeof cliRequestShare> =>
  await cliRequestShare(makeCliContext(() => answered(share())).ctx)

describe("the CLI's side of a share", () => {
  it('makes a wallet and syncs it', async () => {
    const { ctx, calls } = makeCliContext(() => answered({ walletId: 'w1' }))
    const { name, code } = BITCOIN
    expect(await cliMakeWallet(ctx, 'bitcoin', { name, code })).toEqual(BITCOIN)
    expect(calls).toEqual([
      [
        'create-currency-wallet',
        '--wallet-type=wallet:bitcoin',
        '--name=Shared Bitcoin'
      ],
      ['wallet-sync', '--wallet-id=w1']
    ])
  })

  it('requests, polls and cancels a share', async () => {
    const { ctx, calls } = makeCliContext(([command]) =>
      answered(command === 'cancel-wallet-share' ? { ok: true } : share())
    )
    const pending = await cliRequestShare(ctx)
    expect((await cliShareState(ctx, pending)).state).toBe('pending')
    await cliCancelShare(ctx, pending)
    expect(calls).toEqual([
      ['request-wallet-share', `--display-name=${CLI_NAME}`],
      ['poll-wallet-share', 'share_1'],
      ['cancel-wallet-share', 'share_1']
    ])
  })

  it('asks for one type of wallet', async () => {
    const { ctx, calls } = makeCliContext(() => answered(share()))
    await cliRequestShare(ctx, 'wallet:ethereum')
    expect(calls).toEqual([
      [
        'request-wallet-share',
        `--display-name=${CLI_NAME}`,
        '--wallet-type=wallet:ethereum'
      ]
    ])
  })

  it('never quotes what a failed share call answered', async () => {
    const { ctx } = makeCliContext(() => refused(`no lobby ${LOBBY}`))
    const error = await settle(
      cliRequestShare(ctx).then(
        () => undefined,
        (error: unknown) => error
      )
    )
    expect(error).toBeInstanceOf(CheckpointFailure)
    expect(String(error)).toContain('INTERNAL_ERROR')
    expect(String(error)).not.toContain(LOBBY)
  })

  it('waits for the wallets of a share', async () => {
    const next = inTurn(['pending', 'started', 'done'])
    const { ctx, calls } = makeCliContext(([command]) =>
      answered(
        command === 'poll-wallet-share'
          ? share(next(), { receivedWalletIds: ['w1'] })
          : {}
      )
    )
    const { clock, sleeps } = makeFakeClock()
    const pending = await pendingShare()
    expect(await cliWaitForShare(ctx, pending, clock)).toEqual(['w1'])
    expect(sleeps).toHaveLength(2)
    expect(calls[calls.length - 1]).toEqual(['wait-for-all-wallets'])
  })

  it.each([
    ['error', "edge-cli's share ended as error"],
    ['closed', "edge-cli's share ended as closed"],
    ['pending', "edge-cli's share is still pending after 60 s"]
  ])('fails on a share that stays or ends as %s', async (state, message) => {
    const { ctx } = makeCliContext(() => answered(share(state)))
    const pending = await pendingShare()
    await expect(
      cliWaitForShare(ctx, pending, makeFakeClock().clock)
    ).rejects.toThrow(new CheckpointFailure(message))
  })

  it('names a wallet that arrived and should not have', async () => {
    const held = (...ids: string[]): FakeCliAnswer =>
      answered({ currencyWallets: ids.map(walletId => ({ walletId })) })
    await cliRequireNone(makeCliContext(() => held('other')).ctx, [BITCOIN])
    await expect(
      cliRequireNone(makeCliContext(() => held('w1')).ctx, [BITCOIN])
    ).rejects.toThrow('edge-cli holds Shared Bitcoin, which nobody shared')
  })

  it("answers a wallet's permission and history without the dates", async () => {
    const wallet = { canSign: false, viewOnly: true }
    const from = { name: 'Al', shareType: 'viewOnly', sharingDate: '2026' }
    const sharingState = { sharedFrom: [from], sharedWith: [] }
    const { ctx } = makeCliContext(() => answered({ ...wallet, sharingState }))
    expect(await cliSharedWallet(ctx, 'w1')).toEqual({
      ...wallet,
      sharedFrom: [{ name: 'Al', mode: 'viewOnly' }],
      sharedWith: []
    })
    const none = makeCliContext(() =>
      answered({ ...wallet, sharingState: null })
    )
    expect(await cliSharedWallet(none.ctx, 'w1')).toEqual({
      ...wallet,
      sharedFrom: [],
      sharedWith: []
    })
  })

  it('tells a wallet that signs from one that is view-only', async () => {
    const signer = (answer: FakeCliAnswer): ReturnType<typeof makeCliContext> =>
      makeCliContext(([command]) =>
        command === 'sign-bytes'
          ? answer
          : answered({
              addresses: [{ addressType: 'publicAddress', publicAddress: 'a1' }]
            })
      )
    const { ctx, calls } = signer(answered({ signature: 'c2ln' }))
    expect(await cliCanSign(ctx, 'w1')).toBe(true)
    expect(calls[1]).toEqual([
      'sign-bytes',
      '--wallet-id=w1',
      expect.stringMatching(/^--bytes=/),
      '--other-params={"publicAddress":"a1"}'
    ])
    const viewOnly = signer(
      refused('Cannot spend or sign with a view-only wallet')
    )
    expect(await cliCanSign(viewOnly.ctx, 'w1')).toBe(false)
    // Any other failure is no proof that the key is missing:
    const broken = signer(refused('no such address'))
    await expect(cliCanSign(broken.ctx, 'w1')).rejects.toThrow(
      'not for want of a key'
    )
    const offline = signer(refused('no network', 6))
    await expect(cliCanSign(offline.ctx, 'w1')).rejects.toBeInstanceOf(
      HarnessError
    )
  })

  const SPEC = [{ walletId: 'w1', mode: 'spend' as const }]
  const WALLETS = '--wallets=[{"walletId":"w1","mode":"spend"}]'
  const LINK = edgeLoginLinkOf(LOBBY)

  it('offers wallets, and answers a request by the lobby in its link', async () => {
    const { ctx, calls } = makeCliContext(([command]) =>
      answered(command === 'offer-wallet-share' ? share() : { ok: true })
    )
    expect((await cliOfferShare(ctx, SPEC)).shareId).toBe('share_1')
    await cliApproveShare(ctx, LINK, SPEC)
    expect(calls).toEqual([
      ['offer-wallet-share', WALLETS, `--display-name=${CLI_NAME}`],
      [
        'approve-wallet-share',
        LOBBY,
        WALLETS,
        `--display-name=${CLI_NAME}`,
        `--counterparty-name=${PHONE_NAME}`
      ]
    ])
  })

  it('takes only a closed request for a refusal', async () => {
    const closed = refused('This request is no longer open')
    await cliApproveRefused(makeCliContext(() => closed).ctx, LINK, SPEC)
    const other = makeCliContext(() => refused(`no lobby ${LOBBY}`))
    await expect(cliApproveRefused(other.ctx, LINK, SPEC)).rejects.toThrow(
      new CheckpointFailure(
        'edge-cli approve-wallet-share exited 5: INTERNAL_ERROR'
      )
    )
    const open = makeCliContext(() => answered({ ok: true }))
    await expect(cliApproveRefused(open.ctx, LINK, SPEC)).rejects.toThrow(
      'could answer a request that the phone had closed'
    )
  })

  it('says how a wallet differs from what was shared', () => {
    requireShared('the wallet', { canSign: true }, { canSign: true })
    expect(() => {
      requireShared('the wallet', { canSign: true }, { canSign: false })
    }).toThrow('the wallet is {"canSign":true}, not {"canSign":false}')
  })
})

/** The steps of one action on a phone that shows `screen`. */
const stepsOf = async (
  device: FakeDevice,
  act: (ctx: ReturnType<typeof makeDeviceContext>) => Promise<void>
): Promise<string[]> => {
  await act(makeDeviceContext(device, 'ios'))
  return device.steps()
}

describe("the phone's side of a share", () => {
  it('opens the link of a share', async () => {
    const device = makeFakeDevice({ screen: [SELECT_TITLE] })
    const pending = await pendingShare()
    await openShareLink(makeDeviceContext(device, 'ios'), pending, SELECT_TITLE)
    expect(device.steps()).toEqual([`openLink ${edgeLoginLinkOf(LOBBY)}`])
  })

  it('types the nickname', async () => {
    const field = 'textInputModal.textInput'
    const device = makeFakeDevice({
      screen: [NICKNAME_TITLE, field, '^Submit$']
    })
    afterTap(device, ({ text }, screen) => {
      if (text === '^Submit$') screen.splice(0)
    })
    await stepsOf(device, typeNickname)
    expect(device.inputs).toEqual([{ field, text: PHONE_NAME }])
  })

  it('selects wallets, and lets some be spent from', async () => {
    const rowId = 'walletShareSelectRow_Shared Bitcoin_BTC'
    const switchId = 'walletShareModeSwitch_Shared Bitcoin_BTC'
    const select = makeFakeDevice({
      screen: [SELECT_TITLE, rowId, '^Next$', MODE_TITLE]
    })
    expect(
      await stepsOf(select, async ctx => {
        await selectShared(ctx, [BITCOIN])
      })
    ).toEqual(expect.arrayContaining([`tapOn ${rowId}`, 'tapOn ^Next$']))
    const mode = makeFakeDevice({
      screen: [switchId, '^Next$', CONFIRM_SLIDE]
    })
    expect(
      await stepsOf(mode, async ctx => {
        await allowSpending(ctx, [BITCOIN])
      })
    ).toEqual(expect.arrayContaining([`tapOn ${switchId}`, 'tapOn ^Next$']))
  })

  const thumb = { id: 'confirmSliderThumb' }
  const screenBounds = { x: 0, y: 0, width: 400, height: 800 }

  it('slides the thumb from where it is to the edge', async () => {
    const device = makeFakeDevice({
      bounds: screenBounds,
      elements: [
        { ...thumb, bounds: { x: 320, y: 600, width: 60, height: 60 } }
      ]
    })
    await stepsOf(device, slideToShare)
    const swipe = device.log.find(({ command }) => command === 'swipe')
    expect(swipe?.params).toMatchObject({
      startX: 350,
      startY: 630,
      endX: 12,
      endY: 630
    })
  })

  it('fails without a thumb, or without its bounds', async () => {
    for (const elements of [[], [thumb]]) {
      const device = makeFakeDevice({ bounds: screenBounds, elements })
      await expect(
        slideToShare(makeDeviceContext(device))
      ).rejects.toBeInstanceOf(HarnessError)
      expect(device.steps()).not.toContain('swipe')
    }
  })

  it('backs out of the confirmation, and closes a summary', async () => {
    const confirm = makeFakeDevice({ screen: ['^Cancel$', CONFIRM_SLIDE] })
    afterTap(confirm, (_tap, screen) => {
      screen.splice(0)
    })
    expect(await stepsOf(confirm, cancelConfirmation)).toContain(
      'tapOn ^Cancel$'
    )
    const summary = makeFakeDevice({ screen: ['^OK$', SHARED_TITLE] })
    afterTap(summary, (_tap, screen) => {
      screen.splice(0)
    })
    expect(
      await stepsOf(summary, async ctx => {
        await closeWithOk(ctx, SHARED_TITLE)
      })
    ).toContain('tapOn ^OK$')
  })

  it('opens the history from the pill', async () => {
    const device = makeFakeDevice({ screen: [SHARED_PILL.id, HISTORY_TITLE] })
    expect(await stepsOf(device, openShareHistory)).toContain(
      `tapOn ${SHARED_PILL.id}`
    )
  })

  it('accepts an offer, or closes its sheet', async () => {
    const offer = makeFakeDevice({ screen: ['^Accept$', RECEIVED_TITLE] })
    expect(await stepsOf(offer, acceptOffer)).toEqual([
      'tapOn ^Accept$',
      `assertVisible ${RECEIVED_TITLE}`,
      'waitForAnimationToEnd'
    ])
    const sheet = makeFakeDevice({ screen: ['modal-close-button'] })
    expect(
      await stepsOf(sheet, async ctx => {
        await closeSheet(ctx, { text: ACCEPT_TITLE })
      })
    ).toContain('tapOn modal-close-button')
  })

  it('has the phone ask for wallets', async () => {
    const device = makeFakeDevice({
      screen: ['Receive shared wallets', RECEIVE_TITLE]
    })
    expect(await stepsOf(device, openReceive)).toEqual([
      'tapOn Receive shared wallets',
      `assertVisible ${RECEIVE_TITLE}`
    ])
  })

  it('opens the scanner from the chooser', async () => {
    const chooser = makeFakeDevice({ screen: ['shareButton'] })
    expect(await stepsOf(chooser, openShareChooser)).toEqual([
      'tapOn shareButton'
    ])
    const device = makeFakeDevice({
      screen: ['Share your wallets'],
      elements: [SCANNER_OPEN]
    })
    expect(await stepsOf(device, openShareScanner)).toEqual([
      'tapOn Share your wallets',
      'hierarchy',
      `assertVisible ${SCANNER_OPEN.id}`
    ])
  })

  it("answers the scanner's first warning", async () => {
    const agree = '^I understand and agree to the terms$'
    const device = makeFakeDevice({
      screen: ['Share your wallets', SCAM_WARNING, agree, 'Confirm & Finish']
    })
    afterTap(device, ({ text }, screen) => {
      if (text === 'Confirm & Finish') screen.splice(0, 4, SCANNER_OPEN.id)
    })
    expect(await stepsOf(device, openShareScanner)).toContain(
      'tapOn Confirm & Finish'
    )
  })

  it('fails when the chooser opens nothing', async () => {
    const device = makeFakeDevice({ screen: ['Share your wallets'] })
    await expect(
      openShareScanner(
        makeDeviceContext(device),
        undefined,
        makeFakeClock().clock
      )
    ).rejects.toThrow('neither the scanner nor its warning')
  })

  it('waits for the app to say that a request was closed', async () => {
    const said = 'Error! This request is no longer open'
    const device = makeFakeDevice({ screen: ['alertDropdownClose'] })
    const looks = inTurn<HierarchyNode>([{}, { children: [{ text: said }] }])
    device.hierarchy = async () => looks()
    afterTap(device, (_tap, screen) => {
      screen.splice(0)
    })
    const { clock, sleeps } = makeFakeClock()
    await waitForClosedRequest(makeDeviceContext(device), undefined, clock)
    expect(sleeps).toHaveLength(1)
    expect(device.steps()).toContain('tapOn alertDropdownClose')

    const silent = makeDeviceContext(makeFakeDevice())
    await expect(
      waitForClosedRequest(silent, undefined, makeFakeClock().clock)
    ).rejects.toThrow('did not say that the request was closed')
  })
})
