/** An error as the app receives it: the core bridge keeps only the name. */
export const makeBridgedError = (name: string, message: string): Error => {
  const error = new Error(message)
  error.name = name
  return error
}
