// Edge's reading of a Mason device's capabilities. Mason keeps each shared
// device's `capabilities` JSON as its node device configuration holds it
// (Test devices → Nodes) and gives it no meaning. The generic capabilities
// sit at its top level; anything Edge-specific sits under the `edge` key
// (nothing yet):
//
//   "capabilities": { "class": "ios-phone", "features": [] }
//
// Other keys beside these are ignored. A device with no `class` matches
// nothing. A role's needs (from the spec, through the harness's
// normalizedNeeds) are one device class and the features it must have.

import classesJson from './classes.json'

export const KEY = 'edge'

export interface ClassSpec {
  platform: 'ios' | 'android'
}

export const CLASSES: Record<string, ClassSpec> = classesJson as Record<
  string,
  ClassSpec
>

export const DEVICE_CLASSES = Object.keys(CLASSES)

/** A role's needs: one class and the features beside it. */
export interface Need {
  class: string
  features: string[]
}

const isObject = (value: unknown): value is Record<string, any> =>
  value != null && typeof value === 'object' && !Array.isArray(value)

/** The device's class and features, or undefined when it names no class. */
export function capabilitiesOf(device: {
  capabilities?: unknown
}): Need | undefined {
  const blob = device?.capabilities
  if (!isObject(blob) || typeof blob.class !== 'string') return undefined
  const features = Array.isArray(blob.features)
    ? blob.features.filter(
        (feature: unknown): feature is string => typeof feature === 'string'
      )
    : []
  return { class: blob.class, features }
}

/** Whether the device is of the need's class and has every feature it needs. */
export function matches(
  device: { capabilities?: unknown },
  need: Need
): boolean {
  const own = capabilitiesOf(device)
  if (own == null) return false
  return (
    own.class === need.class &&
    need.features.every(feature => own.features.includes(feature))
  )
}

/** The words a blocked run names its role by: `ios-phone`, or `ios-phone camera`. */
export const describeNeed = (need: Need): string =>
  [need.class, ...need.features].join(' ')

/** The Mason platform a class runs on, or undefined for a class Edge does not know. */
export const platformOf = (
  deviceClass: string
): 'ios' | 'android' | undefined => CLASSES[deviceClass]?.platform
