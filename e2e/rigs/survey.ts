import type { EdgeE2eContext } from '../core/context'
import { hierarchyTexts, stepPassed } from '../core/device'
import { CheckpointFailure } from '../core/result'
import { SURVEY_DISMISS, SURVEY_TITLE } from './modals'
import { readUntil } from './readUntil'
import { tapFirm } from './tap'
import { waitGone } from './waitGone'

/** How long after a login the survey is looked for before it is taken as not coming. */
const SURVEY_COMES_MS = 20000

/** Whether the survey comes up in the time it has after a login. */
export async function surveyShows(
  ctx: EdgeE2eContext,
  role?: string
): Promise<boolean> {
  const device = ctx.device(role)
  return await stepPassed(
    async () =>
      await device.assertVisible({
        text: SURVEY_TITLE,
        timeout: SURVEY_COMES_MS
      })
  )
}

/**
 * Closes the open survey without an answer, and waits until it has gone.
 * `SurveyModal.test.tsx` submits an answer.
 */
export async function dismissOpenSurvey(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  await tapFirm(ctx.device(role), SURVEY_DISMISS)
  await waitGone(ctx, { text: SURVEY_TITLE }, role)
}

/** Fails the app if the survey comes up within the time it would have after a login. */
export async function requireNoSurvey(
  ctx: EdgeE2eContext,
  role?: string
): Promise<void> {
  const came = await readUntil(
    ctx.device(role),
    SURVEY_COMES_MS,
    tree =>
      hierarchyTexts(tree).some(text => text.includes(SURVEY_TITLE))
        ? true
        : undefined,
    1000
  )
  if (came === true) {
    throw new CheckpointFailure(
      'The survey came up again after it had been dismissed'
    )
  }
}
