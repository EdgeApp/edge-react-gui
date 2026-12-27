// How the service words an error for its log. An error of its own says what
// happened in words that hold no value. Any other one can quote what it was
// given, so it is named by its place.

/** An error whose words are the service's own, with no value in them. */
export class OwnError extends Error {}

/** Says where an error came from, and why when the words are the service's. */
export function unforeseen(error: unknown): string {
  const { name, stack = '' } = error instanceof Error ? error : new Error()
  // An error of the system comes from inside Node, which would name no place:
  const frames = stack.match(/\n\s+at .*/g) ?? []
  const own = frames.find(frame => !frame.includes('node:')) ?? ''
  const [, place = 'unknown'] = /([\w.]+:\d+):\d+/.exec(own) ?? []
  const why = error instanceof OwnError ? `: ${error.message}` : ''
  return `An unforeseen ${name} at ${place}${why}`
}

/** What the log says of any error. */
export const wordsOf = (error: unknown): string =>
  error instanceof OwnError ? error.message : unforeseen(error)
