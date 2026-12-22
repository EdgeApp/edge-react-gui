import { describe, expect, it } from '@jest/globals'
import loginUiStrings from 'edge-login-ui-rn/lib/common/locales/strings/enUS.json'

import { DEVELOP_APP_ID } from '../core/appName'
import { ELEMENT_TIMEOUT_MS } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { makeDeviceContext } from '../test/deviceContext'
import { makeFakeClock } from '../test/fakeClock'
import { type FakeDevice, makeFakeDevice } from '../test/fakeDevice'
import {
  answerRecovery,
  questionText,
  RECOVER_BY_USERNAME,
  RECOVERY_LINK_REFUSED,
  RECOVERY_QUESTIONS,
  RECOVERY_SUCCESSFUL,
  RECOVERY_WRONG_ANSWERS,
  resecure,
  setRecoveryQuestions,
  SHARE_BACK_MS,
  SHARE_BACK_PRESSES,
  SHARE_POLL_MS,
  SHARE_SHEET_MS,
  typeRecoveryUsername
} from './recovery'

const ANSWERS = ['first-answer-1234', 'second-answer-5678'] as const

/**
 * login-ui's `questionsList` (`constants/recoveryQuestions.js`), each
 * entry's kind and string key, in its order. The module itself loads
 * login-ui's locale machinery, so the test reads the strings it names.
 */
const QUESTIONS_LIST: Array<[kind: 'date' | 'text', key: string]> = [
  ['date', 'change_recovery_question1'],
  ['date', 'change_recovery_question2'],
  ['date', 'change_recovery_question3'],
  ['text', 'change_recovery_question4'],
  ['date', 'change_recovery_question5'],
  ['date', 'change_recovery_question6'],
  ['text', 'change_recovery_question8'],
  ['text', 'change_recovery_question9'],
  ['text', 'change_recovery_question10'],
  ['text', 'change_recovery_question11'],
  ['text', 'change_recovery_question12'],
  ['text', 'change_recovery_question13']
]

/** login-ui's questions, each entry's kind and its English text. */
function loginUiQuestions(): Array<{ kind: string; text: string }> {
  const strings: Record<string, string> = loginUiStrings
  return QUESTIONS_LIST.map(([kind, key]) => ({ kind, text: strings[key] }))
}

/** Password Recovery with no questions set, and the modals it raises. */
const SET_UP_SCREEN = [
  'Recovery question 1',
  'Recovery question 2',
  questionText(RECOVERY_QUESTIONS[0]),
  questionText(RECOVERY_QUESTIONS[1]),
  'Answer 1',
  'Answer 2',
  'Confirm & Share',
  'Save Recovery Token',
  '^OK$',
  'Recovery setup complete'
]

describe('questionText', () => {
  it('drops the question mark a phone would read as a pattern', () => {
    expect(questionText('What was your address in college?')).toBe(
      'What was your address in college'
    )
    expect(questionText('Is it? Yes')).toBe('Is it? Yes')
  })
})

describe('RECOVERY_QUESTIONS', () => {
  it("are text questions of login-ui's list, never date ones", () => {
    const listed = loginUiQuestions()
    expect(listed.length).toBeGreaterThan(RECOVERY_QUESTIONS.length)
    for (const question of RECOVERY_QUESTIONS) {
      expect(listed.find(entry => entry.text === question)?.kind).toBe('text')
    }
  })
})

/** A Play services screen over the share sheet, as a failing run found. */
const GMS_APP_ID = 'play-services'

const count = (device: FakeDevice, command: string): number =>
  device.steps().filter(step => step === command).length

/**
 * Password Recovery whose share sheet is in front from the `sheetAt`th look
 * at the foreground. Each Back brings the next of `backs` to the front (the
 * app by default, undefined for a phone that cannot tell), and changes
 * nothing once they run out.
 */
function sharingDevice(
  sheetAt = 1,
  backs: Array<string | undefined> = [DEVELOP_APP_ID]
): FakeDevice {
  const device = makeFakeDevice({
    screen: SET_UP_SCREEN,
    foreground: DEVELOP_APP_ID
  })
  const foregroundApp = device.foregroundApp
  let looks = 0
  device.foregroundApp = async () => {
    if (++looks === sheetAt) device.foreground = 'share-sheet'
    return await foregroundApp()
  }
  const back = device.back
  const after = [...backs]
  device.back = async (...args) => {
    if (after.length > 0) device.foreground = after.shift()
    return await back(...args)
  }
  return device
}

describe('setRecoveryQuestions', () => {
  it('picks the two questions by their whole text and answers each in its modal', async () => {
    const device = sharingDevice()
    const { clock } = makeFakeClock()
    await setRecoveryQuestions(
      makeDeviceContext(device),
      ANSWERS,
      'phone',
      clock
    )
    expect(device.steps()).toEqual([
      'tapOn Recovery question 1',
      'waitForAnimationToEnd',
      `scrollUntilVisible ${questionText(RECOVERY_QUESTIONS[0])}`,
      `tapOn ${questionText(RECOVERY_QUESTIONS[0])}`,
      'waitForAnimationToEnd',
      'tapOn Answer 1',
      'waitForAnimationToEnd',
      `inputText ${ANSWERS[0]}`,
      'pressKey Enter',
      'waitForAnimationToEnd',
      'tapOn Recovery question 2',
      'waitForAnimationToEnd',
      `scrollUntilVisible ${questionText(RECOVERY_QUESTIONS[1])}`,
      `tapOn ${questionText(RECOVERY_QUESTIONS[1])}`,
      'waitForAnimationToEnd',
      'tapOn Answer 2',
      'waitForAnimationToEnd',
      `inputText ${ANSWERS[1]}`,
      'pressKey Enter',
      'waitForAnimationToEnd',
      'tapOn Confirm & Share',
      'assertVisible Save Recovery Token',
      'tapOn ^OK$',
      'waitForAnimationToEnd',
      'foregroundApp',
      'waitForAnimationToEnd',
      'back',
      'foregroundApp',
      'assertVisible Recovery setup complete',
      'tapOn ^OK$',
      'waitForAnimationToEnd'
    ])
    // Each answer only in the modal its own "Answer n" opened:
    expect(device.inputs).toEqual([
      { field: 'Answer 1', text: ANSWERS[0] },
      { field: 'Answer 2', text: ANSWERS[1] }
    ])
    const dates = loginUiQuestions()
      .filter(entry => entry.kind === 'date')
      .map(entry => entry.text)
    const tapped = device.log
      .filter(entry => entry.command === 'tapOn')
      .map(entry => String((entry.params as { text?: string }).text))
    // A phone is sent a question as `questionText` spells it:
    expect(
      tapped.filter(text =>
        dates.some(date => text.includes(questionText(date)))
      )
    ).toEqual([])
    // Each OK is the one under its own modal:
    expect(
      device.log
        .filter(entry => entry.command === 'tapOn')
        .map(entry => (entry.params as { below?: unknown }).below)
        .filter(below => below != null)
    ).toEqual([
      { text: 'Save Recovery Token' },
      { text: 'Recovery setup complete' }
    ])
  })

  it('waits on Android for the share sheet to settle before it goes back', async () => {
    const device = sharingDevice(3)
    const { clock, sleeps } = makeFakeClock()
    await setRecoveryQuestions(
      makeDeviceContext(device),
      ANSWERS,
      'phone',
      clock
    )
    expect(sleeps).toEqual([SHARE_POLL_MS, SHARE_POLL_MS])
    const steps = device.steps()
    const back = steps.indexOf('back')
    expect(steps.slice(back - 2, back + 2)).toEqual([
      'foregroundApp',
      'waitForAnimationToEnd',
      'back',
      'foregroundApp'
    ])
  })

  it('presses Back again when the first is lost', async () => {
    const device = sharingDevice(1, ['share-sheet', DEVELOP_APP_ID])
    const { clock, sleeps } = makeFakeClock()
    await setRecoveryQuestions(
      makeDeviceContext(device),
      ANSWERS,
      'phone',
      clock
    )
    expect(count(device, 'back')).toBe(2)
    expect(sleeps).toHaveLength(SHARE_BACK_MS / SHARE_POLL_MS)
    // The screen settles before each Back, and each Back after the first
    // looks at the foreground again once it has:
    const steps = device.steps()
    const [first, ...again] = steps.flatMap((step, i) =>
      step === 'back' ? [i] : []
    )
    expect(steps.slice(first - 2, first)).toEqual([
      'foregroundApp',
      'waitForAnimationToEnd'
    ])
    expect(again).toHaveLength(1)
    for (const at of again) {
      expect(steps.slice(at - 2, at)).toEqual([
        'waitForAnimationToEnd',
        'foregroundApp'
      ])
    }
    expect(steps).toContain('assertVisible Recovery setup complete')
  })

  it('presses no Back when the sheet finishes closing while the screen settles', async () => {
    const device = sharingDevice(1, ['share-sheet'])
    // The sheet that was still up at the last look has closed by the end
    // of the settle before the next Back:
    const settle = device.waitForAnimationToEnd
    device.waitForAnimationToEnd = async (...args) => {
      if (count(device, 'back') > 0) device.foreground = DEVELOP_APP_ID
      return await settle(...args)
    }
    const { clock, sleeps } = makeFakeClock()
    await setRecoveryQuestions(
      makeDeviceContext(device),
      ANSWERS,
      'phone',
      clock
    )
    expect(count(device, 'back')).toBe(1)
    expect(sleeps).toHaveLength(SHARE_BACK_MS / SHARE_POLL_MS)
    expect(device.steps()).toContain('assertVisible Recovery setup complete')
  })

  it('presses Back again when the first closes one layer of two', async () => {
    const device = sharingDevice(1, [GMS_APP_ID, DEVELOP_APP_ID])
    const { clock } = makeFakeClock()
    await setRecoveryQuestions(
      makeDeviceContext(device),
      ANSWERS,
      'phone',
      clock
    )
    expect(count(device, 'back')).toBe(2)
    expect(device.steps()).toContain('assertVisible Recovery setup complete')
  })

  it('presses no Back once the app is in front', async () => {
    const device = sharingDevice(1, [GMS_APP_ID, DEVELOP_APP_ID, 'launcher'])
    const { clock } = makeFakeClock()
    await setRecoveryQuestions(
      makeDeviceContext(device),
      ANSWERS,
      'phone',
      clock
    )
    expect(count(device, 'back')).toBe(2)
  })

  it('presses no Back while the phone cannot tell what is in front', async () => {
    const device = sharingDevice(1, [undefined])
    const { clock, sleeps } = makeFakeClock()
    const failing = setRecoveryQuestions(
      makeDeviceContext(device),
      ANSWERS,
      'phone',
      clock
    )
    await expect(failing).rejects.toThrow(
      new CheckpointFailure(
        'the share sheet did not close on Back within 30 s: no app is in front'
      )
    )
    await expect(failing).rejects.toBeInstanceOf(CheckpointFailure)
    expect(count(device, 'back')).toBe(1)
    expect(sleeps).toHaveLength(SHARE_SHEET_MS / SHARE_POLL_MS)
  })

  it('fails when Back leaves the share sheet up', async () => {
    const device = sharingDevice(1, [])
    const { clock, sleeps } = makeFakeClock()
    const failing = setRecoveryQuestions(
      makeDeviceContext(device),
      ANSWERS,
      'phone',
      clock
    )
    await expect(failing).rejects.toThrow(
      new CheckpointFailure(
        'the share sheet did not close on Back within 30 s: share-sheet is in front'
      )
    )
    await expect(failing).rejects.toBeInstanceOf(CheckpointFailure)
    expect(sleeps).toHaveLength(SHARE_SHEET_MS / SHARE_POLL_MS)
    expect(count(device, 'back')).toBe(SHARE_BACK_PRESSES)
    expect(device.steps()).not.toContain(
      'assertVisible Recovery setup complete'
    )
  })

  it('fails without going back when no share sheet comes', async () => {
    const device = sharingDevice(Infinity)
    const { clock, sleeps } = makeFakeClock()
    const failing = setRecoveryQuestions(
      makeDeviceContext(device),
      ANSWERS,
      'phone',
      clock
    )
    await expect(failing).rejects.toThrow(
      new CheckpointFailure(
        `no share sheet came over the app within 30 s of saving recovery: ${DEVELOP_APP_ID} is in front`
      )
    )
    await expect(failing).rejects.toBeInstanceOf(CheckpointFailure)
    expect(sleeps).toHaveLength(SHARE_SHEET_MS / SHARE_POLL_MS)
    expect(device.steps()).not.toContain('back')
  })

  it("closes an iPhone's share sheet by its dimmed area, else a close button", async () => {
    const dimmed = makeFakeDevice({
      screen: [...SET_UP_SCREEN, '^dismiss popup$']
    })
    await setRecoveryQuestions(
      makeDeviceContext(dimmed, 'ios'),
      ANSWERS,
      'phone'
    )
    expect(dimmed.steps()).toContain('tapOn ^dismiss popup$')
    expect(dimmed.steps()).not.toContain('foregroundApp')
    expect(dimmed.steps()).not.toContain('back')

    const closed = makeFakeDevice({ screen: [...SET_UP_SCREEN, '^Close$'] })
    await setRecoveryQuestions(
      makeDeviceContext(closed, 'ios'),
      ANSWERS,
      'phone'
    )
    const steps = closed.steps()
    expect(steps.indexOf('tapOn ^Close$')).toBeGreaterThan(
      steps.lastIndexOf('tapOn ^dismiss popup$')
    )
  })
})

describe('typeRecoveryUsername', () => {
  it('types the username into the modal and submits it', async () => {
    const device = makeFakeDevice({ screen: [RECOVER_BY_USERNAME] })
    await typeRecoveryUsername(
      makeDeviceContext(device),
      'e2e-user',
      'accepted'
    )
    expect(device.steps()).toEqual([
      `assertVisible ${RECOVER_BY_USERNAME}`,
      'inputText e2e-user',
      'pressKey Enter'
    ])
  })

  it('waits for the modal as long as it is told to', async () => {
    const device = makeFakeDevice({ screen: [RECOVER_BY_USERNAME] })
    await typeRecoveryUsername(
      makeDeviceContext(device),
      'e2e-user',
      'accepted',
      'phone',
      30000
    )
    expect(device.log[0].params).toMatchObject({ timeout: 30000 })
  })

  it('waits for the modal an element timeout by default', async () => {
    const device = makeFakeDevice({ screen: [RECOVER_BY_USERNAME] })
    await typeRecoveryUsername(
      makeDeviceContext(device),
      'e2e-user',
      'accepted'
    )
    expect(device.log[0].params).toMatchObject({ timeout: ELEMENT_TIMEOUT_MS })
  })

  it('asserts the refusal straight after the submit', async () => {
    const device = makeFakeDevice({
      screen: [RECOVER_BY_USERNAME, RECOVERY_LINK_REFUSED]
    })
    await typeRecoveryUsername(makeDeviceContext(device), 'e2e-user', 'refused')
    expect(device.steps().slice(-2)).toEqual([
      'pressKey Enter',
      `assertVisible ${RECOVERY_LINK_REFUSED}`
    ])
  })

  it('fails when the refusal never shows', async () => {
    const device = makeFakeDevice({ screen: [RECOVER_BY_USERNAME] })
    await expect(
      typeRecoveryUsername(makeDeviceContext(device), 'e2e-user', 'refused')
    ).rejects.toThrow(`${RECOVERY_LINK_REFUSED} is not visible`)
  })
})

describe('answerRecovery', () => {
  const answerSteps = [
    'tapOn Answer 1',
    'waitForAnimationToEnd',
    `inputText ${ANSWERS[0]}`,
    'pressKey Enter',
    'waitForAnimationToEnd',
    'tapOn Answer 2',
    'waitForAnimationToEnd',
    `inputText ${ANSWERS[1]}`,
    'pressKey Enter',
    'waitForAnimationToEnd',
    'tapOn ^Submit$'
  ]

  it('answers each question in its modal, submits, and asserts success', async () => {
    const device = makeFakeDevice({
      screen: ['Answer 1', 'Answer 2', '^Submit$', RECOVERY_SUCCESSFUL]
    })
    await answerRecovery(makeDeviceContext(device), ANSWERS, 'accepted')
    expect(device.steps()).toEqual([
      ...answerSteps,
      `assertVisible ${RECOVERY_SUCCESSFUL}`
    ])
    expect(device.inputs).toEqual([
      { field: 'Answer 1', text: ANSWERS[0] },
      { field: 'Answer 2', text: ANSWERS[1] }
    ])
  })

  it('asserts the refusal straight after Submit, then the scene, with no screenshot', async () => {
    const device = makeFakeDevice({
      screen: [
        'Answer 1',
        'Answer 2',
        '^Submit$',
        RECOVERY_WRONG_ANSWERS,
        ...RECOVERY_QUESTIONS.map(questionText)
      ]
    })
    // The dropdown hides itself:
    const assertNotVisible = device.assertNotVisible
    device.assertNotVisible = async (...args) => {
      device.screen.splice(device.screen.indexOf(RECOVERY_WRONG_ANSWERS), 1)
      return await assertNotVisible(...args)
    }
    await answerRecovery(makeDeviceContext(device), ANSWERS, 'refused')
    expect(device.steps()).toEqual([
      ...answerSteps,
      `assertVisible ${RECOVERY_WRONG_ANSWERS}`,
      `assertVisible ${questionText(RECOVERY_QUESTIONS[0])}`,
      `assertVisible ${questionText(RECOVERY_QUESTIONS[1])}`,
      'assertVisible ^Submit$',
      `assertNotVisible ${RECOVERY_WRONG_ANSWERS}`
    ])
    expect(device.steps()).not.toContain('screenshot')
  })

  it('fails when the answers were taken where they must be refused', async () => {
    const device = makeFakeDevice({
      screen: ['Answer 1', 'Answer 2', '^Submit$', RECOVERY_SUCCESSFUL]
    })
    await expect(
      answerRecovery(makeDeviceContext(device), ANSWERS, 'refused')
    ).rejects.toThrow(`${RECOVERY_WRONG_ANSWERS} is not visible`)
  })
})

describe('resecure', () => {
  it('sets the new password through the first input, then the PIN', async () => {
    const device = makeFakeDevice({
      screen: [
        RECOVERY_SUCCESSFUL,
        '^OK$',
        'Password Changed',
        'Change PIN',
        '^Done$'
      ],
      elements: [{ id: 'undefined.textInput' }]
    })
    await resecure(makeDeviceContext(device), 'NewPassword123', '2468', 'phone')
    expect(device.steps()).toEqual([
      `assertVisible ${RECOVERY_SUCCESSFUL}`,
      'tapOn ^OK$',
      'waitForAnimationToEnd',
      'tapOn undefined.textInput',
      'inputText NewPassword123',
      'pressKey Enter',
      'inputText NewPassword123',
      'pressKey Enter',
      'assertVisible Password Changed',
      'tapOn ^OK$',
      'waitForAnimationToEnd',
      'assertVisible Change PIN',
      'inputText 2',
      'inputText 4',
      'inputText 6',
      'inputText 8',
      'tapOn ^Done$'
    ])
    const taps = device.log
      .filter(entry => entry.command === 'tapOn')
      .map(entry => entry.params as Record<string, unknown>)
    // The first input by its id and its place, never a placeholder:
    expect(taps[1]).toMatchObject({ id: 'undefined.textInput', index: '0' })
    for (const tap of taps) {
      expect(['Password', 'Confirm Password']).not.toContain(tap.text)
    }
    expect(device.inputs.slice(0, 2)).toEqual([
      { field: 'undefined.textInput', text: 'NewPassword123' },
      { field: 'undefined.textInput', text: 'NewPassword123' }
    ])
  })
})
