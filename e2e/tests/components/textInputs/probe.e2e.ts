/* A throwaway probe: it collects what each keyboard shows, and never lands. */
import { writeFileSync } from 'fs'
import { join } from 'path'
import { PNG } from 'pngjs'

import type { EdgeE2eContext } from '../../../core/context'
import { findInHierarchy, type HierarchyNode } from '../../../core/device'
import { defineHarness } from '../../../core/e2eSpec'
import { TEXT_INPUTS_FIXTURE } from '../../../core/textInputs'
import { dragScreen, launchComponent } from '../../../rigs/component'
import {
  leaveCreateList,
  openCreateList,
  selectAssets
} from '../../../rigs/createWallet'
import { cliRequirePlugins, cliWaitForTransactions } from '../../../rigs/edgeCli'
import { launchCleared } from '../../../rigs/launch'
import {
  openPasswordSignIn,
  PASSWORD_INPUT,
  signInWithPassword,
  USERNAME_INPUT
} from '../../../rigs/login'
import { dismissModals } from '../../../rigs/modals'
import { openAssets } from '../../../rigs/navigation'
import { openScanner } from '../../../rigs/scan'
import { openSettings, openSideMenu } from '../../../rigs/sideMenu'
import { tapFirm } from '../../../rigs/tap'
import {
  openTxRow,
  openWalletTransactions,
  waitForTxRow
} from '../../../rigs/txDetails'
import {
  buttonNamed,
  chooseInMenu,
  openWalletMenu
} from '../../../rigs/walletMenu'
import { SEED_IMPORTS, walletTypeGroups } from '../../../rigs/walletTypes'

const MODAL = 'textInputModal'
const TAPS = Number(process.env.PROBE_TAPS ?? 30)
const pause = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms))
}
const flat = (n: HierarchyNode): HierarchyNode[] => [
  n,
  ...(n.children ?? []).flatMap(flat)
]

function makeProbe(ctx: EdgeE2eContext, name: string) {
  const device = ctx.device('phone')
  const isAndroid = ctx.platform('phone') === 'android'
  const out: unknown[] = []
  const save = (row: unknown): void => {
    out.push(row)
    writeFileSync(join(ctx.runDir, `${name}.json`), JSON.stringify(out, null, 1))
  }
  const attempt = async (what: string, fn: () => Promise<void>) => {
    try {
      await fn()
    } catch (error: unknown) {
      save({ what, stopped: String(error).slice(0, 300) })
      ctx.log(`PROBE ${what} stopped: ${String(error).slice(0, 200)}`)
    }
  }
  const height = async (): Promise<any> =>
    (await device.keyboardVisible()).data ?? {}

  /** Focuses a field, and records the keyboard before and after three letters. */
  const look = async (
    what: string,
    id: string,
    opts: { shot?: 'full' | 'crop'; text?: string; keep?: boolean } = {}
  ): Promise<void> => {
    const { shot = 'full', text = 'abc', keep = false } = opts
    await tapFirm(device, { id: `${id}.textInput` })
    await pause(2000)
    for (const state of ['empty', 'typed']) {
      if (state === 'typed') {
        await device.inputText(isAndroid ? { text, keyPress: true } : { text })
        await pause(2000)
      }
      const keyboard = await height()
      const tree = await device.hierarchy()
      const top = keyboard.frame?.y ?? Infinity
      const field = findInHierarchy(tree, { id: `${id}.textInput` })
      save({
        what,
        state,
        keyboard,
        focused: field?.focused,
        nodes: flat(tree)
          .filter(
            n =>
              (n.bounds != null && n.bounds.y >= top - 5) ||
              /inputmethod|honeyboard/.test(n.id ?? '')
          )
          .filter(n => n.id != null || (n.text ?? '') !== '')
          .map(({ children, ...n }) => n)
      })
      let png: Buffer = Buffer.from(await device.screenshot())
      if (shot === 'crop') {
        const size = await device.screenSize()
        const image = PNG.sync.read(png)
        const scale = image.height / (size?.height ?? image.height)
        if (field?.bounds == null) continue
        const from = Math.max(
          0,
          Math.round((field.bounds.y - 0.075 * (size?.height ?? 0)) * scale)
        )
        const cut = new PNG({ width: image.width, height: image.height - from })
        PNG.bitblt(image, cut, 0, from, image.width, cut.height, 0, 0)
        png = PNG.sync.write(cut)
      }
      writeFileSync(join(ctx.runDir, `${name}-${what}-${state}.png`), png)
    }
    if (!keep && isAndroid) await device.hideKeyboard()
  }

  /** Taps the field over and over, and counts the taps that did not hold. */
  const tapping = async (
    what: string,
    id: string,
    opts: { open?: () => Promise<void>; close?: () => Promise<void> } = {}
  ): Promise<void> => {
    let lost = 0
    let done = 0
    for (; done < TAPS; ++done) {
      if (opts.open != null) await opts.open()
      await tapFirm(device, { id: `${id}.textInput` })
      await pause(2000)
      const { visible, state } = await height()
      const read = async () =>
        findInHierarchy(await device.hierarchy(), { id: `${id}.textInput` })
      const before = await read()
      await device.inputText({ text: 'a', keyPress: true })
      const after = await read()
      const typed = (after?.text ?? '') !== (before?.text ?? '')
      const ok = visible === true && before?.focused === true && typed
      if (!ok) {
        ++lost
        save({ what, tap: done, visible, state, focused: before?.focused, typed })
        ctx.log(`PROBE LOST ${what} tap ${done}`)
      }
      if ((await height()).visible === true) await device.hideKeyboard()
      if (opts.close != null) await opts.close()
    }
    save({ what, taps: done, lost })
    ctx.log(`PROBE ${what}: ${done} taps, ${lost} lost`)
  }
  return { attempt, device, height, isAndroid, look, save, tapping }
}

/** Brings a section of the test screen into the upper part of the screen. */
async function bring(ctx: EdgeE2eContext, id: string): Promise<void> {
  await dragScreen(ctx, {
    role: 'phone',
    missing: () => id,
    rest: async () => {
      await pause(700)
    },
    next(screen, { height }) {
      const bounds = findInHierarchy(screen, { id: `${id}.textInput` })?.bounds
      if (bounds == null) return { from: 0.8, to: 0.35, isLost: false }
      const y = bounds.y / height
      if (y > 0.42) {
        return { from: 0.8, to: 0.8 - Math.min(0.5, y - 0.3), isLost: false }
      }
      if (y < 0.14) return { from: 0.3, to: 0.5, isLost: false }
    }
  })
}

async function signIn(ctx: EdgeE2eContext): Promise<void> {
  const account = await ctx.freshAccount()
  await launchCleared(ctx, 'phone')
  await signInWithPassword(ctx, account, 'phone')
  await dismissModals(ctx, 'phone')
  await openAssets(ctx, 'phone')
}

const closeModal =
  (ctx: EdgeE2eContext, id = MODAL) =>
  async (): Promise<void> => {
    const device = ctx.device('phone')
    if (findInHierarchy(await device.hierarchy(), { id: `${id}.textInput` })) {
      await device.back()
      await pause(800)
    }
  }

/** Notes of a standing wallet's newest transaction. No picture before the modal. */
async function openNotesScene(ctx: EdgeE2eContext): Promise<() => Promise<void>> {
  const device = ctx.device('phone')
  const account = await ctx.freshAccount()
  await cliRequirePlugins(ctx, ['bitcoin'])
  const standing = await ctx.standingKeys('wallet:bitcoin')
  await cliWaitForTransactions(ctx, standing.walletId, standing.transactions)
  await launchCleared(ctx, 'phone')
  await signInWithPassword(ctx, account, 'phone')
  await dismissModals(ctx, 'phone')
  await openAssets(ctx, 'phone')
  await openWalletTransactions(ctx, { name: standing.name, code: 'BTC' }, 'phone')
  await waitForTxRow(ctx, undefined, 'phone', 480000)
  const row = flat(await device.hierarchy()).find(
    ({ id }) => id?.startsWith('txListRow_') === true
  )
  await openTxRow(ctx, (row?.id ?? '').replace('txListRow_', ''), 'phone')
  await device.waitForAnimationToEnd({})
  return async () => {
    await device.scrollUntilVisible({ element: { text: 'Notes' } })
    await tapFirm(device, buttonNamed(ctx, 'Notes', 'phone'))
    await pause(1200)
  }
}

const phone = (surface: 'ios-phone' | 'android-phone') => ({
  devices: [
    {
      role: 'phone',
      needs: { class: surface },
      simulator: 'never' as const
    }
  ]
})

export default defineHarness({
  id: 'components/textInputs/probe',
  title: 'What each keyboard shows',
  kind: 'integration',
  covers: ['e2e/rigs/component.ts'],
  surfaces: {
    'ios-app': phone('ios-phone'),
    'android-app': phone('android-phone')
  },
  stack: 'isolated',
  world: 'fresh',
  cli: true,
  showsKeys: true,
  apps: ['edge-ios', 'edge-android'],
  minutes: 60,
  scenarios: {
    async fixture(ctx) {
      const { attempt, device, height, look, save } = makeProbe(ctx, 'fixture')
      await launchComponent(ctx, TEXT_INPUTS_FIXTURE, 'phone')
      const all = [
        'appSimple',
        'appFilled',
        'appFilledPassword',
        'loginFilled',
        'probeCorrect',
        'probeNoClass',
        'micControl',
        'micVoiceInput',
        'micVoice',
        'micNm',
        'micGoogle',
        'micNoLearn',
        'micAll',
        'micPlain'
      ]
      const here = (process.env.PROBE_SECTIONS ?? all.join()).split(',')
      for (const id of here) {
        await attempt(id, async () => {
          await bring(ctx, id)
          await look(id, id)
          if (id !== 'appFilledPassword') return
          await bring(ctx, id)
          await tapFirm(device, { id: `${id}.eyeIcon` })
          await look('appFilledPassword-shown', id)
          await tapFirm(device, { id: `${id}.eyeIcon` })
          await look('appFilledPassword-hidden-again', id)
        })
      }
      // Last, the microphone, once, in the ordinary search field:
      await attempt('microphone', async () => {
        await launchComponent(ctx, TEXT_INPUTS_FIXTURE, 'phone')
        await tapFirm(device, { id: 'appSimple.textInput' })
        await pause(2000)
        const { frame } = await height()
        const mic = flat(await device.hierarchy()).find(
          n =>
            n.bounds != null &&
            n.bounds.y >= (frame?.y ?? Infinity) - 5 &&
            /voice (input|typing)|microphone|dictat/i.test(n.text ?? '')
        )
        save({ what: 'microphone', mic: { ...mic, children: undefined } })
        if (mic?.bounds == null) return
        const { x, y, width, height: h } = mic.bounds
        await device.tapOn({
          point: `${Math.round(x + width / 2)}, ${Math.round(y + h / 2)}`
        })
        for (const at of ['1s', '3s']) {
          await pause(at === '1s' ? 1000 : 2000)
          const tree = await device.hierarchy()
          save({
            what: `listening-${at}`,
            keyboard: await height(),
            texts: flat(tree).flatMap(n => (n.text ? [n.text] : []))
          })
          writeFileSync(
            join(ctx.runDir, `fixture-listening-${at}.png`),
            await device.screenshot()
          )
        }
        await device.hideKeyboard()
        await tapFirm(device, { id: 'appSimple.textInput' })
        await pause(1500)
        save({ what: 'after-listening', keyboard: await height() })
      })
    },

    async login(ctx) {
      const { attempt, device, look } = makeProbe(ctx, 'login')
      await launchCleared(ctx, 'phone')
      await openPasswordSignIn(ctx, 'phone')
      const user = USERNAME_INPUT.replace('.textInput', '')
      const pass = PASSWORD_INPUT.replace('.textInput', '')
      await attempt('username', async () => {
        await look('username', user)
      })
      await attempt('password', async () => {
        await look('password', pass)
        await tapFirm(device, { id: `${pass}.eyeIcon` })
        await look('password-shown', pass)
        await tapFirm(device, { id: `${pass}.eyeIcon` })
        await look('password-hidden-again', pass)
      })
    },

    async account(ctx) {
      const { attempt, device, look } = makeProbe(ctx, 'account')
      await signIn(ctx)
      await attempt('seedPassword', async () => {
        await openWalletMenu(ctx, 'My Bitcoin', 'BTC', 'phone')
        await chooseInMenu(ctx, 'getSeed', 'phone')
        await look('seedPassword', MODAL)
        await tapFirm(device, { id: `${MODAL}.eyeIcon` })
        await look('seedPassword-shown', MODAL)
        await closeModal(ctx)()
      })
      await attempt('walletName', async () => {
        await openWalletMenu(ctx, 'My Bitcoin', 'BTC', 'phone')
        await chooseInMenu(ctx, 'walletSettings', 'phone')
        await look('walletName', 'walletSettingsNameInput')
        await device.back()
        await pause(1000)
      })
      await attempt('importKey', async () => {
        await openCreateList(ctx, 'phone')
        await selectAssets(
          ctx,
          walletTypeGroups(SEED_IMPORTS.slice(0, 1)),
          'phone'
        )
        await leaveCreateList(device)
        await tapFirm(device, { text: 'Import Wallets' })
        await pause(1500)
        await look('importKey', 'undefined')
        await device.back()
        await pause(1000)
        await openAssets(ctx, 'phone')
      })
      await attempt('listSearch', async () => {
        await openSideMenu(ctx, 'phone')
        await openSettings(ctx, 'phone', 'Default Currency')
        await tapFirm(device, { text: 'Choose a fiat currency' })
        await pause(1200)
        const id = flat(await device.hierarchy())
          .map(n => n.id ?? '')
          .find(text => text.endsWith('.textInput'))
        await look('listSearch', (id ?? '').replace('.textInput', ''))
        await device.back()
        await pause(1000)
      })
      await attempt('logs', async () => {
        await openSideMenu(ctx, 'phone')
        await openSettings(ctx, 'phone', 'Export Logs', { atFoot: true })
        await pause(1500)
        await look('logs', 'undefined')
      })
    },

    async notes(ctx) {
      const { attempt, isAndroid, look } = makeProbe(ctx, 'notes')
      const open = await openNotesScene(ctx)
      await attempt('notes', async () => {
        await open()
        await look('notes', MODAL, {
          shot: 'crop',
          text: isAndroid ? 'abc' : 'I recieve teh '
        })
      })
    },

    async focus(ctx) {
      const { attempt, device, tapping } = makeProbe(ctx, 'focus')
      await signIn(ctx)
      const openSeed = async (): Promise<void> => {
        await openWalletMenu(ctx, 'My Bitcoin', 'BTC', 'phone')
        await chooseInMenu(ctx, 'getSeed', 'phone')
        await pause(1000)
      }
      await attempt('seedPassword', async () => {
        await tapping('seedPassword', MODAL, {
          open: openSeed,
          close: closeModal(ctx)
        })
      })
      await attempt('seedPassword-shown', async () => {
        await tapping('seedPassword-shown', MODAL, {
          open: async () => {
            await openSeed()
            await tapFirm(device, { id: `${MODAL}.eyeIcon` })
          },
          close: closeModal(ctx)
        })
      })
      await attempt('scanEnter', async () => {
        await openScanner(ctx, 'phone')
        await tapping('scanEnter', MODAL, {
          open: async () => {
            await tapFirm(device, { id: 'scanModalTextInput' })
            await pause(1000)
          },
          close: closeModal(ctx)
        })
        await device.back()
        await pause(1000)
      })
      await attempt('importKey', async () => {
        await openAssets(ctx, 'phone')
        await openCreateList(ctx, 'phone')
        await selectAssets(
          ctx,
          walletTypeGroups(SEED_IMPORTS.slice(0, 1)),
          'phone'
        )
        await leaveCreateList(device)
        await tapFirm(device, { text: 'Import Wallets' })
        await pause(1500)
        await tapping('importKey', 'undefined')
        await device.back()
        await pause(1000)
      })
      await attempt('listSearch', async () => {
        await openAssets(ctx, 'phone')
        await openSideMenu(ctx, 'phone')
        await openSettings(ctx, 'phone', 'Default Currency')
        const openList = async (): Promise<void> => {
          await tapFirm(device, { text: 'Choose a fiat currency' })
          await pause(1000)
        }
        await openList()
        const id = (
          flat(await device.hierarchy())
            .map(n => n.id ?? '')
            .find(text => text.endsWith('.textInput')) ?? ''
        ).replace('.textInput', '')
        await closeModal(ctx, id)()
        await tapping('listSearch', id, {
          open: openList,
          close: closeModal(ctx, id)
        })
      })
    },

    // Taps each field's microphone. Never agrees to anything: it only reads
    // what came up, and goes back.
    async refuse(ctx) {
      const { attempt, device, height, save } = makeProbe(ctx, 'refuse')
      const ids = [
        'micControl',
        'micVoiceInput',
        'micNm',
        'micGoogle',
        'micPlain',
        'appFilledPassword',
        'micControl'
      ]
      for (const [index, id] of ids.entries()) {
        const what = `${index}-${id}`
        await attempt(what, async () => {
          await launchComponent(ctx, TEXT_INPUTS_FIXTURE, 'phone')
          await bring(ctx, id)
          await tapFirm(device, { id: `${id}.textInput` })
          await pause(1800)
          const mic = flat(await device.hierarchy()).find(
            n => n.bounds != null && /Samsung voice input/.test(n.text ?? '')
          )
          if (mic?.bounds == null) throw new Error('no microphone node')
          const { x, y, width, height: h } = mic.bounds
          await device.tapOn({
            point: `${Math.round(x + width / 2)}, ${Math.round(y + h / 2)}`
          })
          await pause(2500)
          const texts = flat(await device.hierarchy()).flatMap(n =>
            n.text ? [n.text] : []
          )
          const notice = texts.some(text => /Privacy Notice/.test(text))
          const app = await device.foregroundApp()
          writeFileSync(
            join(ctx.runDir, `refuse-${what}.png`),
            await device.screenshot()
          )
          save({ what, mic: mic.bounds, notice, app, keyboard: await height(), texts })
          ctx.log(`PROBE ${what}: notice=${String(notice)} front=${app ?? '?'}`)
          for (let back = 0; back < 3; ++back) {
            const front = await device.foregroundApp()
            if (front === ctx.app('phone')) break
            await device.back()
            await pause(1200)
          }
        })
      }
    },

    // One field keeps its focus while its password is shown and hidden. Taps
    // the microphone in each state, and agrees to nothing.
    async switching(ctx) {
      const { attempt, device, height, look, save } = makeProbe(ctx, 'switching')
      const tapMic = async (what: string): Promise<void> => {
        const field = findInHierarchy(await device.hierarchy(), {
          id: 'appFilledPassword.textInput'
        })
        const mic = flat(await device.hierarchy()).find(
          n => n.bounds != null && /Samsung voice input/.test(n.text ?? '')
        )
        writeFileSync(
          join(ctx.runDir, `switching-${what}-typed.png`),
          await device.screenshot()
        )
        if (mic?.bounds == null) throw new Error('no microphone node')
        const { x, y, width, height: h } = mic.bounds
        await device.tapOn({
          point: `${Math.round(x + width / 2)}, ${Math.round(y + h / 2)}`
        })
        await pause(2500)
        const texts = flat(await device.hierarchy()).flatMap(n =>
          n.text ? [n.text] : []
        )
        const notice = texts.some(text => /Privacy Notice/.test(text))
        save({ what, focused: field?.focused, notice, keyboard: await height() })
        ctx.log(`PROBE ${what}: notice=${String(notice)} focused=${String(field?.focused)}`)
        for (let back = 0; back < 3; ++back) {
          if ((await device.foregroundApp()) === ctx.app('phone')) break
          await device.back()
          await pause(1200)
        }
      }
      await attempt('password', async () => {
        await launchComponent(ctx, TEXT_INPUTS_FIXTURE, 'phone')
        await bring(ctx, 'appFilledPassword')
        await tapFirm(device, { id: 'appFilledPassword.textInput' })
        await device.inputText({ text: 'abc', keyPress: true })
        await pause(1500)
        for (const what of ['hidden', 'shown', 'hidden-2', 'shown-2', 'hidden-3', 'shown-3']) {
          if (what !== 'hidden') {
            await tapFirm(device, { id: 'appFilledPassword.eyeIcon' })
            await pause(1500)
          }
          await tapMic(what)
        }
      })
      for (const id of ['micControl', 'appFilled']) {
        await attempt(`look-${id}`, async () => {
          await launchComponent(ctx, TEXT_INPUTS_FIXTURE, 'phone')
          await bring(ctx, id)
          await look(id, id)
        })
      }
    },

    // Films the keyboard's top edge while a throwaway password is shown and
    // hidden, and as the keyboard closes and opens.
    async film(ctx) {
      const { attempt, device, height, save } = makeProbe(ctx, 'film')
      await attempt('film', async () => {
        await launchComponent(ctx, TEXT_INPUTS_FIXTURE, 'phone')
        await bring(ctx, 'appFilledPassword')
        await tapFirm(device, { id: 'appFilledPassword.textInput' })
        await device.inputText({ text: 'abc', keyPress: true })
        await pause(1500)
        await device.startRecording({ path: 'film' })
        await pause(1000)
        for (const what of ['shown', 'hidden', 'shown-2', 'hidden-2', 'shown-3', 'hidden-3']) {
          await tapFirm(device, { id: 'appFilledPassword.eyeIcon' })
          await pause(1500)
          save({ what, keyboard: await height() })
        }
        await device.hideKeyboard()
        await pause(1000)
        await tapFirm(device, { id: 'appFilledPassword.textInput' })
        await pause(1500)
        const stopped = await device.stopRecording({ path: 'film' })
        const data = stopped.data as any
        const path = typeof data === 'string' ? data : data?.path
        writeFileSync(join(ctx.runDir, 'film.mp4'), await device.media.artifact(path))
        ctx.log(`PROBE film: saved ${String(path)}`)
      })
    },

    async focusNotes(ctx) {
      const { attempt, tapping } = makeProbe(ctx, 'focusNotes')
      const open = await openNotesScene(ctx)
      await attempt('notes', async () => {
        await tapping('notes', MODAL, { open, close: closeModal(ctx) })
      })
    }
  }
})
