import type { HierarchyNode } from '../core/device'
import type { Box } from '../core/imageMask'

/**
 * The parts of real phones' hierarchies the golden masks read, cut from ones
 * Mason answered (test account only): the phone's own bars, and the box of the
 * app's window or header.
 */

const node = (
  type: string,
  id: string | undefined,
  [x, y, width, height]: [number, number, number, number],
  children: HierarchyNode[] = []
): HierarchyNode => {
  const bounds: Box = { x, y, width, height }
  return id == null
    ? { type, bounds, children }
    : { type, id, bounds, children }
}

const SYSTEM = 'com.android.systemui:id/'

/** A Galaxy S23 with three buttons, on Settings. */
export const galaxyS23: HierarchyNode[] = [
  node(
    'FrameLayout',
    `${SYSTEM}navigation_bar_frame`,
    [0, 2196, 1080, 144],
    [
      node(
        'FrameLayout',
        `${SYSTEM}nav_buttons`,
        [0, 2196, 1080, 144],
        [
          node('ImageView', `${SYSTEM}recent_apps`, [118, 2196, 239, 144]),
          node('ImageView', `${SYSTEM}home`, [420, 2196, 239, 144]),
          node('ImageView', `${SYSTEM}back`, [723, 2196, 239, 144])
        ]
      )
    ]
  ),
  node('FrameLayout', `${SYSTEM}status_bar_container`, [0, 0, 1080, 98]),
  node(
    'LinearLayout',
    'app.edge.develop:id/action_bar_root',
    [0, 0, 1080, 2340]
  )
]

/** A Pixel 6 Pro with a gesture bar, which it does not list. */
export const pixel6Pro: HierarchyNode[] = [
  node('FrameLayout', `${SYSTEM}status_bar_container`, [0, 0, 1440, 145]),
  node(
    'LinearLayout',
    'app.edge.develop:id/action_bar_root',
    [0, 0, 1440, 3120]
  )
]

/** An iPhone's header over a scene, as wide as the screen and `bottom` tall. */
const header = (width: number, bottom: number): HierarchyNode[] => [
  node(
    'Other',
    undefined,
    [0, 0, width, bottom],
    [
      node('Other', undefined, [0, 0, width, bottom - 44]),
      node(
        'Other',
        undefined,
        [width - 126, bottom - 44, 126, 44],
        [
          node(
            'Other',
            undefined,
            [width - 54, bottom - 44, 55, 44],
            [
              node('StaticText', 'sideMenuButton', [
                width - 36,
                bottom - 31,
                19,
                18
              ])
            ]
          )
        ]
      )
    ]
  )
]

/** An iPhone 15 on Home, on a build whose header ended at 98 points. */
export const iPhone15: HierarchyNode[] = header(393, 98)

/**
 * The same header on an iPhone 15 Plus, worked out from the iPhone 15's: no
 * hierarchy of a Plus was kept, but its screenshots show the header end at
 * 103 points.
 */
export const iPhone15Plus: HierarchyNode[] = header(430, 103)
