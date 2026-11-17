import { asObject } from 'cleaners'

/**
 * Init options cleaner for btcdirect ramp plugin. There is nothing to set: the
 * info server holds the partner credentials. An empty object turns the plugin
 * on.
 */
export const asInitOptions = asObject({})

export type InitOptions = ReturnType<typeof asInitOptions>
