import * as React from 'react'

import { TEXT_INPUTS_FIXTURE } from '../textInputs'

/**
 * The components an end-to-end test can open by themselves, by the name its
 * launch link gives (`edge://e2e/component?name=text-inputs`). To add one,
 * write its fixture file and add its line here. Each is lazy, so importing
 * this registry evaluates no fixture.
 */
export const componentFixtures = {
  [TEXT_INPUTS_FIXTURE]: React.lazy(
    async () => await import('./TextInputsFixture')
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
