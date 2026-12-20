import { WELCOME_TEXT } from '../rigs/launch'
import { SIGN_IN_TEXT } from '../rigs/login'
import { BITCOIN_UP } from '../rigs/priceAlert'
import { type FakeDevice, makeFakeDevice } from './fakeDevice'

/** The push the stack sends when Bitcoin moves by twice a 3% threshold. */
export const PUSH = '📈 Bitcoin (BTC) is up +6% to $10,600 in the last hour.'

/** The Price Notification modal's one message for that push. */
export const MESSAGE = `${PUSH} Would you like to buy, sell, or exchange BTC?`

/** The pattern by which a scenario finds that message. */
export const MESSAGE_PATTERN =
  '.*Bitcoin \\(BTC\\) is up.*Would you like to buy, sell, or exchange BTC\\?'

/** The labels of the modal's buttons, which three of the app's tabs share. */
const LABELS = ['Buy', 'Sell', 'Exchange']

export interface FakePushPhoneOptions {
  /** The buttons the modal shows; by default, all three. */
  buttons?: string[]
  /** The notification can be tapped; on by default. */
  tappable?: boolean
  /** The app in front. */
  foreground?: string
}

/**
 * A fake phone that shows everything from signing in, through the push and
 * its modal, to the swap scene. The fake matches a selector's text exactly,
 * so the screen lists each pattern beside the text it finds. The tab bar's
 * labels come before the modal's message, and the modal's buttons after it.
 *
 * The swipe that opens an iPhone's notification, the only one with a
 * duration, takes the push off the screen. After the Home key the hierarchy
 * is empty until the next swipe: the home screen shows no banner.
 */
export function makeFakePushPhone(opts: FakePushPhoneOptions = {}): FakeDevice {
  const { buttons = LABELS, foreground, tappable = true } = opts
  const device = makeFakeDevice({
    foreground,
    boundsOf: { [PUSH]: { x: 14, y: 645, width: 365, height: 79 } },
    screen: [
      WELCOME_TEXT,
      SIGN_IN_TEXT,
      'usernameFormField.textInput',
      'passwordFormField.textInput',
      ...LABELS,
      PUSH,
      ...(tappable ? [BITCOIN_UP] : []),
      'Price Notification',
      MESSAGE,
      MESSAGE_PATTERN,
      ...buttons,
      ...(buttons.includes('Exchange') ? ['^Exchange$'] : []),
      'Select Source Wallet',
      'Select Receiving Wallet'
    ]
  })
  const swipe = device.swipe
  device.swipe = async params => {
    if (typeof params === 'object' && params.duration != null) {
      device.screen.splice(device.screen.indexOf(PUSH), 1)
    }
    return await swipe(params)
  }
  const hierarchy = device.hierarchy
  device.hierarchy = async () => {
    const tree = await hierarchy()
    const moves = device
      .steps()
      .filter(step => step === 'swipe' || step === 'pressKey Home')
    return moves.slice(-1)[0] === 'pressKey Home'
      ? { ...tree, children: [] }
      : tree
  }
  return device
}
