import { PNG } from 'pngjs'

import type { HierarchyNode } from '../core/device'
import type { Box, Image } from '../core/imageMask'

// What two phones listed with their keyboards open, cut down to the nodes that
// tell something, with their real ids, labels and bounds.

const box = (x: number, y: number, width: number, height: number): Box => ({
  x,
  y,
  width,
  height
})

const GBOARD = 'com.google.android.inputmethod.latin:id/'
const SAMSUNG = 'com.samsung.android.honeyboard:id/'
const SYSTEM = 'com.android.systemui:id/'

/** Gboard 18.8.4 on a Pixel 6 Pro, for a field that may dictate or may not. */
export function gboardNodes(offers: boolean): HierarchyNode[] {
  const top = offers ? 1944 : 1825
  return [
    { id: 'android:id/inputArea', bounds: box(0, top, 1440, 3120 - top) },
    {
      type: 'LinearLayout',
      id: `${GBOARD}keyboard_holder`,
      bounds: box(0, top, 1440, 2952 - top)
    },
    ...(offers
      ? [
          {
            type: 'LinearLayout',
            id: `${GBOARD}softkey_holder_fixed_candidates`,
            bounds: box(192, top, 1056, 154)
          }
        ]
      : []),
    {
      type: 'VoiceDictationButton',
      id: `${GBOARD}key_pos_header_power_key`,
      text: offers
        ? 'Use voice typing'
        : 'Use voice typing, Voice input not supported here',
      bounds: box(1248, top, 147, 154),
      ...(offers ? {} : { enabled: false })
    }
  ]
}

const TOOLS: Array<[string, number]> = [
  ['Writing assist', 62],
  ['Emojis', 252],
  ['Translation', 442],
  ['Clipboard', 632],
  ['Settings', 822]
]
const SAMSUNG_MIC = box(0, 2196, 118, 144)
const SAMSUNG_RECENTS = box(118, 2196, 239, 144)

/** Samsung Keyboard 5.9.40 on a Galaxy S23, which lists the same everywhere. */
export const samsungNodes = (): HierarchyNode[] => [
  { id: `${SAMSUNG}remote_view`, bounds: SAMSUNG_MIC },
  { id: `${SYSTEM}recent_apps`, text: 'Recents', bounds: SAMSUNG_RECENTS },
  { id: 'android:id/inputArea', bounds: box(0, 1314, 1080, 1026) },
  { id: `${SAMSUNG}layout_honeyboard`, bounds: box(0, 1314, 1080, 1026) },
  ...TOOLS.flatMap(([text, x]) => [
    {
      id: `${SAMSUNG}bee_item_layout`,
      text,
      bounds: box(x - 62, 1332, 190, 96)
    },
    { id: `${SAMSUNG}bee_item_icon`, bounds: box(x, 1347, 66, 66) }
  ])
]

/** Paints one gray over the middle of a box, as an icon in it. */
function paintIcon(image: Image, at: Box, gray: number): void {
  const inset = (size: number): number => Math.round(size * 0.35)
  for (let y = at.y + inset(at.height); y < at.y + at.height * 0.65; ++y) {
    const from = (y * image.width + at.x + inset(at.width)) * 4
    const to = (y * image.width + at.x + Math.round(at.width * 0.65)) * 4
    for (let i = from; i < to; ++i) if (i % 4 !== 3) image.data[i] = gray
  }
}

const SAMSUNG_BACKGROUND = 228

/**
 * Its picture, on the light theme by default. The contrasts are those measured
 * on the phone: 117 for Recents, 97 for the microphone and 25 for a dimmed
 * one; 196 for a tool and 40 for a dimmed one.
 */
export function samsungImage(
  opts: { microphone?: number; tools?: number; dark?: boolean } = {}
): Image {
  const { microphone = 97, tools = 196, dark = false } = opts
  const background = dark ? 255 - SAMSUNG_BACKGROUND : SAMSUNG_BACKGROUND
  const image: Image = {
    width: 1080,
    height: 2340,
    data: Buffer.alloc(1080 * 2340 * 4, background)
  }
  const gray = (contrast: number): number =>
    background + (dark ? contrast : -contrast)
  paintIcon(image, SAMSUNG_MIC, gray(microphone))
  paintIcon(image, SAMSUNG_RECENTS, gray(117))
  for (const [label, x] of TOOLS) {
    const isNeverDimmed = label === 'Clipboard' || label === 'Settings'
    paintIcon(image, box(x, 1347, 66, 66), gray(isNeverDimmed ? 196 : tools))
  }
  return image
}

/** What a dimmed keyboard's picture differs by. */
export const SAMSUNG_DIMMED = { microphone: 25, tools: 40 }

/** For a keyboard that must be read without a picture. */
export const noPicture = async (): Promise<Image> => {
  throw new Error('A picture was taken')
}

/** A picture as the phone sends it, with no filter: trying each takes long. */
export function pngOf({ width, height, data }: Image): Uint8Array {
  const png = new PNG({ width, height })
  png.data = data
  return PNG.sync.write(png, { filterType: 0, deflateLevel: 1 })
}
