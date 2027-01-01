// What a phone's keyboard offers for the field that has the focus: a
// microphone for dictation, and help with the text itself. Each keyboard shows
// both its own way, so each has an entry here, by its package.

import type { HierarchyNode } from './device'
import type { Box, Image } from './imageMask'
import { HarnessError } from './result'

/** What the keyboard offers for the focused field. */
export interface KeyboardOffer {
  /** Dictation can be started. */
  microphone: boolean
  /** It suggests words, or offers its writing, emoji and translate tools. */
  suggestions: boolean
}

export interface KeyboardReading extends KeyboardOffer {
  /** The keyboard's name, as a failure gives it. */
  keyboard: string
}

/** One read of the phone. */
export interface KeyboardScreen {
  nodes: HierarchyNode[]
  /**
   * Takes a picture of the same moment. Only a keyboard that the hierarchy
   * does not tell enough of asks for one, since the screen may show a key.
   */
  picture: () => Promise<Image>
}

interface Keyboard {
  name: string
  /** `area` is the keyboard's own window. */
  read: (screen: KeyboardScreen, area: Box) => Promise<KeyboardOffer>
}

/** Thrown where the reading would have to guess, so that nothing passes on it. */
const cannotTell = (keyboard: string, why: string): HarnessError =>
  new HarnessError(`Cannot tell what ${keyboard} offers: ${why}`)

const isIn = (inner: Box, outer: Box): boolean =>
  inner.x >= outer.x &&
  inner.y >= outer.y &&
  inner.x + inner.width <= outer.x + outer.width &&
  inner.y + inner.height <= outer.y + outer.height

// ---------------------------------------------------------------------
// Gboard
// ---------------------------------------------------------------------

const GBOARD = 'com.google.android.inputmethod.latin'

/**
 * Measured with version 18.8.4.
 *
 * Gboard's microphone is a button in the strip over the keys. It is disabled
 * where the field refuses dictation. It was seen missing when "Suggestion
 * strip" was off in Gboard's settings, and "Use voice typing" off should have
 * the same effect. Neither tells anything about the field.
 */
async function readGboard({ nodes }: KeyboardScreen): Promise<KeyboardOffer> {
  const microphone = nodes.find(({ type }) => type === 'VoiceDictationButton')
  if (microphone == null) {
    throw cannotTell(
      'Gboard',
      'it shows no voice typing button. Its settings "Suggestion strip" and ' +
        '"Use voice typing" must be on'
    )
  }
  return {
    microphone: microphone.enabled !== false,
    // The strip holds the suggested words once there is a text:
    suggestions: nodes.some(
      ({ id }) => id === `${GBOARD}:id/softkey_holder_fixed_candidates`
    )
  }
}

// ---------------------------------------------------------------------
// Samsung Keyboard
// ---------------------------------------------------------------------

const SAMSUNG = 'com.samsung.android.honeyboard'

/**
 * An icon's contrast as a share of its neighbour's: at least the first when it
 * is active, at most the second when it is dimmed. Measured at 0.83 and 0.21
 * for the microphone, and at 1 and 0.2 for the tools.
 */
const ACTIVE_SHARE = 0.6
const DIMMED_SHARE = 0.4

/**
 * How far an icon stands out from what is behind it: the largest difference in
 * brightness from the box's own background, but for its few most extreme
 * pixels. The icon is the smaller part of its box, so the background is the
 * middle value.
 */
export function iconContrast(image: Image, box: Box): number {
  const values: number[] = []
  const right = Math.min(image.width, box.x + box.width)
  const bottom = Math.min(image.height, box.y + box.height)
  for (let y = Math.max(0, box.y); y < bottom; ++y) {
    for (let x = Math.max(0, box.x); x < right; ++x) {
      const at = (y * image.width + x) * 4
      const [red, green, blue] = image.data.subarray(at, at + 3)
      values.push(0.299 * red + 0.587 * green + 0.114 * blue)
    }
  }
  if (values.length === 0) return 0
  values.sort((a, b) => a - b)
  const at = (share: number): number =>
    values[Math.floor((values.length - 1) * share)]
  return Math.max(at(0.5) - at(0.005), at(0.995) - at(0.5))
}

/**
 * Measured with version 5.9.40.
 *
 * Samsung Keyboard lists a dimmed icon just as it lists an active one, so only
 * the picture tells them apart. Each is compared with an icon beside it that
 * is never dimmed, in the same picture: the brightness itself changes with the
 * phone's theme.
 *
 * The phone must be in English and use button navigation, and the keyboard's
 * toolbar must be on: the microphone is compared with the Recents button, and
 * the tools are found by their labels.
 */
async function readSamsung(
  { nodes, picture }: KeyboardScreen,
  area: Box
): Promise<KeyboardOffer> {
  const image = await picture()
  // In a picture of another size every box would lie somewhere else:
  if (
    image.width !== area.x + area.width ||
    image.height < area.y + area.height
  ) {
    throw cannotTell(
      'Samsung Keyboard',
      `the picture is ${image.width}×${image.height}, and the hierarchy has ` +
        `the keyboard end at ${area.x + area.width}, ${area.y + area.height}`
    )
  }
  const isActive = (
    what: string,
    icon: HierarchyNode | undefined,
    beside: string,
    neighbour: HierarchyNode | undefined,
    needs: string
  ): boolean => {
    const boxOf = (name: string, node: HierarchyNode | undefined): Box => {
      if (node?.bounds != null && isIn(node.bounds, area)) return node.bounds
      throw cannotTell(
        'Samsung Keyboard',
        `its ${name} is not on screen. ${needs}`
      )
    }
    const iconBox = boxOf(what, icon)
    const reference = iconContrast(image, boxOf(beside, neighbour))
    if (reference === 0) {
      throw cannotTell(
        'Samsung Keyboard',
        `the picture shows nothing where its ${beside} should be`
      )
    }
    const share = iconContrast(image, iconBox) / reference
    if (share >= ACTIVE_SHARE) return true
    if (share <= DIMMED_SHARE) return false
    throw cannotTell(
      'Samsung Keyboard',
      `its ${what} has ${share.toFixed(2)} of the contrast of the icon ` +
        'beside it, which is neither active nor dimmed'
    )
  }

  /** The icon within a tool of the bar over the keys. */
  const toolIcon = (label: string): HierarchyNode | undefined => {
    const tool = nodes.find(
      ({ id, text }) => id === `${SAMSUNG}:id/bee_item_layout` && text === label
    )?.bounds
    return tool == null
      ? undefined
      : nodes.find(
          ({ id, bounds }) =>
            id === `${SAMSUNG}:id/bee_item_icon` &&
            bounds != null &&
            isIn(bounds, tool)
        )
  }

  return {
    // The microphone sits in the navigation bar, beside Recents:
    microphone: isActive(
      'microphone',
      nodes.find(({ id }) => id === `${SAMSUNG}:id/remote_view`),
      'Recents button',
      nodes.find(({ id }) => id === 'com.android.systemui:id/recent_apps'),
      'The phone must use button navigation'
    ),
    suggestions: isActive(
      'emoji tool',
      toolIcon('Emojis'),
      'settings tool',
      toolIcon('Settings'),
      "The keyboard's toolbar must be on, and the phone in English"
    )
  }
}

// ---------------------------------------------------------------------

/** The keyboards a test can read. */
export const KEYBOARDS: Record<string, Keyboard> = {
  [GBOARD]: { name: 'Gboard', read: readGboard },
  [SAMSUNG]: {
    name: 'Samsung Keyboard',
    read: readSamsung
  }
}

/** An Android keyboard's window, by what the system calls its input area. */
const INPUT_AREA = 'android:id/inputArea'

const packageOf = (id: string = ''): string | undefined =>
  /^([\w.]+):id\//.exec(id)?.[1]

/**
 * Reads what the open keyboard offers. A keyboard whose window is not in the
 * hierarchy, or that has no entry here, ends the run: "offers nothing" must
 * never come from having seen nothing.
 */
export async function readKeyboard(
  screen: KeyboardScreen
): Promise<KeyboardReading> {
  const area = screen.nodes.find(({ id }) => id === INPUT_AREA)?.bounds
  if (area == null) {
    throw cannotTell('the keyboard', 'its window is not in the hierarchy')
  }
  const packages = new Set(
    screen.nodes.flatMap(({ id, bounds }) => {
      const name = packageOf(id)
      return name == null || name === 'android' || bounds == null
        ? []
        : isIn(bounds, area)
        ? [name]
        : []
    })
  )
  for (const [name, keyboard] of Object.entries(KEYBOARDS)) {
    if (!packages.has(name)) continue
    return { keyboard: keyboard.name, ...(await keyboard.read(screen, area)) }
  }
  const [unknown = 'a keyboard that names no package'] = [...packages].filter(
    name => name !== 'com.android.systemui'
  )
  throw cannotTell(unknown, 'e2e/core/keyboards.ts has no entry for it')
}
