import * as React from 'react'

/**
 * The components an end-to-end test can open by themselves, by the name its
 * launch link gives (`edge://e2e/component?name=text-inputs`). To add one,
 * write its fixture file and add its line here. Each is lazy, so importing
 * this registry evaluates no fixture.
 */
export const componentFixtures = {
  'text-inputs': React.lazy(async () => await import('./TextInputsFixture')),
  // THROWAWAY, for the lost-text measurement:
  'text-inputs-measure': React.lazy(
    async () => await import('./TextInputsMeasureFixture')
  )
}

export type ComponentFixtureName = keyof typeof componentFixtures

export function isComponentFixtureName(
  name: unknown
): name is ComponentFixtureName {
  return (
    typeof name === 'string' && Object.keys(componentFixtures).includes(name)
  )
}
