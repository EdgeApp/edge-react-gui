import type { Cleaner } from 'cleaners'
import type { Disklet } from 'disklet'

import { showDevError } from '../components/services/AirshipInstance'

const getBackupPath = (path: string): string =>
  path.replace(/(\.json)?$/, '.backup.json')

/**
 * Saves a file along with a backup copy. Android writes a file in place, so an
 * app that closes during a write leaves a damaged file. Writing the copies one
 * after the other means at least one of them is always whole.
 */
export const writeBackedUpFile = async (
  disklet: Disklet,
  path: string,
  text: string
): Promise<void> => {
  await disklet.setText(getBackupPath(path), text)
  await disklet.setText(path, text)
}

/** The errors already reported for each disklet. */
const reportedErrors = new WeakMap<Disklet, Set<string>>()

/** Reports each different problem with a file once, however often it is read. */
export const reportFileError = (
  disklet: Disklet,
  path: string,
  error: unknown
): void => {
  const reported = reportedErrors.get(disklet) ?? new Set<string>()
  reportedErrors.set(disklet, reported)
  const key = `${path}: ${String(error)}`
  if (reported.has(key)) return
  reported.add(key)
  showDevError(error)
}

/**
 * Reads a file saved by `writeBackedUpFile`, using the backup copy if the file
 * is damaged, or missing because the first save was cut short. The file is then
 * replaced with that copy, because the next save starts by overwriting the
 * backup. Returns `undefined` if neither copy is usable. Throws if the disk
 * cannot be read.
 */
export const readBackedUpFile = async <T>(
  disklet: Disklet,
  path: string,
  cleaner: Cleaner<T>
): Promise<T | undefined> => {
  const files = await disklet.list(path)
  if (files[path] != null) {
    const text = await disklet.getText(path)
    try {
      return cleaner(text)
    } catch (error: unknown) {
      reportFileError(disklet, path, error)
    }
  }

  const backupPath = getBackupPath(path)
  const backupFiles = await disklet.list(backupPath)
  if (backupFiles[backupPath] == null) return undefined

  const backupText = await disklet.getText(backupPath)
  let recovered: T
  try {
    recovered = cleaner(backupText)
  } catch (error: unknown) {
    reportFileError(disklet, backupPath, error)
    return undefined
  }
  await disklet.setText(path, backupText).catch((error: unknown) => {
    reportFileError(disklet, path, error)
  })
  return recovered
}
