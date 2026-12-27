import { Dimensions, Platform } from 'react-native'

import fioAddressLogo from '../../assets/images/details_fioAddress.png'
import edgeMark from '../../assets/images/edgeLogo/Edge_logo_Icon.png'
import edgeLogo from '../../assets/images/edgeLogo/Edge_logo_L.png'
import guiPluginLogoMoonpay from '../../assets/images/guiPlugins/guiPluginLogoMoonpayDark.png'
import paymentTypeLogoApplePay from '../../assets/images/paymentTypes/paymentTypeLogoApplePay.png'
import paymentTypeLogoAuspost from '../../assets/images/paymentTypes/paymentTypeLogoAuspost.png'
import paymentTypeLogoBancomatPay from '../../assets/images/paymentTypes/paymentTypeLogoBancomatPay.png'
import paymentTypeLogoBancontact from '../../assets/images/paymentTypes/paymentTypeLogoBancontact.png'
import paymentTypeLogoBankTransfer from '../../assets/images/paymentTypes/paymentTypeLogoBankTransfer.png'
import paymentTypeLogoBelfius from '../../assets/images/paymentTypes/paymentTypeLogoBelfius.png'
import paymentTypeLogoBlik from '../../assets/images/paymentTypes/paymentTypeLogoBlik.png'
import paymentTypeLogoCash from '../../assets/images/paymentTypes/paymentTypeLogoCash.png'
import paymentTypeLogoCashApp from '../../assets/images/paymentTypes/paymentTypeLogoCashApp.png'
import paymentTypeLogoCreditCard from '../../assets/images/paymentTypes/paymentTypeLogoCreditCard.png'
import paymentTypeLogoDebitCard from '../../assets/images/paymentTypes/paymentTypeLogoDebitCard.png'
import paymentTypeLogoEps from '../../assets/images/paymentTypes/paymentTypeLogoEps.png'
import paymentTypeLogoFasterPayments from '../../assets/images/paymentTypes/paymentTypeLogoFasterPayments.png'
import paymentTypeLogoGiftCard from '../../assets/images/paymentTypes/paymentTypeLogoGiftCard.png'
import paymentTypeLogoGooglePay from '../../assets/images/paymentTypes/paymentTypeLogoGooglePay.png'
import paymentTypeLogoIdeal from '../../assets/images/paymentTypes/paymentTypeLogoIdeal.png'
import paymentTypeLogoInterac from '../../assets/images/paymentTypes/paymentTypeLogoInterac.png'
import paymentTypeLogoKlarna from '../../assets/images/paymentTypes/paymentTypeLogoKlarna.png'
import paymentTypeLogoMbWay from '../../assets/images/paymentTypes/paymentTypeLogoMbWay.png'
import paymentTypeLogoMultibanco from '../../assets/images/paymentTypes/paymentTypeLogoMultibanco.png'
import paymentTypeLogoNeteller from '../../assets/images/paymentTypes/paymentTypeLogoNeteller.png'
import paymentTypeLogoPayid from '../../assets/images/paymentTypes/paymentTypeLogoPayid.png'
import paymentTypeLogoPaynow from '../../assets/images/paymentTypes/paymentTypeLogoPaynow.png'
import paymentTypeLogoPaypal from '../../assets/images/paymentTypes/paymentTypeLogoPaypal.png'
import paymentTypeLogoPix from '../../assets/images/paymentTypes/paymentTypeLogoPix.png'
import paymentTypeLogoPoli from '../../assets/images/paymentTypes/paymentTypeLogoPoli.png'
import paymentTypeLogoRevolut from '../../assets/images/paymentTypes/paymentTypeLogoRevolut-dark.png'
import paymentTypeLogoSkrill from '../../assets/images/paymentTypes/paymentTypeLogoSkrill.png'
import paymentTypeLogoSofort from '../../assets/images/paymentTypes/paymentTypeLogoSofort.png'
import paymentTypeLogoSwish from '../../assets/images/paymentTypes/paymentTypeLogoSwish.png'
import paymentTypeLogoUpi from '../../assets/images/paymentTypes/paymentTypeLogoUpi.png'
import paymentTypeLogoVenmo from '../../assets/images/paymentTypes/paymentTypeLogoVenmo.png'
import paymentTypeLogoVietQr from '../../assets/images/paymentTypes/paymentTypeLogoVietQr.png'
import paymentTypeVisa from '../../assets/images/paymentTypes/paymentTypeVisa.png'
import walletListSlidingTutorial from '../../assets/images/tutorials/walletList_sliding_dark.gif'
import { EDGE_CONTENT_SERVER_URI } from '../../constants/CdnConstants'
import { textNoShadow, type Theme, themeNoShadow } from '../../types/Theme'
import { scale } from '../../util/scaling'

const palette = {
  white: '#FFFFFF',
  black: '#000000',
  blackTransparent: '#00000000',
  darkestNavy: '#06090c',

  darkMint: '#089e73',
  edgeMint: '#00f1a2',

  gray: '#888888',
  darkGray: '#494949',
  darkGrayOp30: 'hsla(0, 0%, 53%, 0.3)',
  lightGray: '#e2e2e2',

  blueGray: '#D9E3ED',
  blueGrayOp75: 'rgba(217, 227, 237, .75)',
  blueGrayOp80: 'rgba(135, 147, 158, .8)',

  accentGreen: '#77C513',
  accentRed: '#E85466',
  accentBlue: '#0073D9',
  accentOrange: '#F1AA19',
  darkBlueLightened: '#2B333A',

  blackOp10: 'rgba(0, 0, 0, .1)',
  blackOp25: 'rgba(0, 0, 0, .25)',
  blackOp50: 'rgba(0, 0, 0, .5)',
  blackOp70: 'rgba(0, 0, 0, .7)',
  blackOp80: 'rgba(0, 0, 0, .8)',

  whiteOp05: 'rgba(255, 255, 255, .05)',
  whiteOp10: 'rgba(255, 255, 255, .1)',
  whiteOp25: 'rgba(255, 255, 255, .25)',
  whiteOp37: 'rgba(255, 255, 255, .37)',
  whiteOp50: 'rgba(255, 255, 255, .5)',
  whiteOp75: 'rgba(255, 255, 255, .75)',

  accentOrangeOp30: 'rgba(241, 170, 25, .3)',
  transparent: 'rgba(255, 255, 255, 0)',

  // Fonts
  SFUITextRegular: 'SF-UI-Text-Regular',
  QuicksandLight: 'Quicksand-Light',
  QuicksandRegular: 'Quicksand-Regular',
  QuicksandMedium: 'Quicksand-Medium',
  QuicksandSemiBold: 'Quicksand-SemiBold',
  QuicksandBold: 'Quicksand-Bold',

  // UI4 palette
  skyBlue: '#3dd9f4',
  blackOp65: 'rgba(0, 0, 0, .65)',
  redOp60: 'rgba(232, 84, 102, .6)',
  blueGrayOp70: 'rgba(135, 147, 158, .7)',
  greenOp60: 'rgba(119, 197, 19, .6)',
  lightGreen: '#75C649',
  greenOp50: 'rgba(51, 183, 36, 0.5)',
  lightRed: '#E84D65',
  ash: '#D7D7D7',

  learnLeft: 'rgba(0, 43, 51, .44)',
  learnMiddle: 'rgba(0, 81, 92, .44)',
  learnRight: 'rgba(0, 245, 155, .44)',

  // Background:
  backgroundBlack: '#1a1a1a',
  backgroundGreen: '#00e084',
  backgroundYellow: '#fcb329',

  // Button
  graySecondary: 'hsla(0, 0%, 100%, 0.20)',

  // Shadows
  shadow: 'rgba(0, 0, 0, 0.514)',

  // Gradients
  warningOuter: 'rgba(119, 43, 15, 0.44)',
  warningInner: 'rgba(130, 91, 33, 0.44)',
  errorOuter: 'rgba(148, 71, 46, 0.44)',
  errorInner: 'rgba(150, 44, 49, 0.44)',
  dangerOuter: 'rgba(240, 81, 35, 0.44)',
  dangerInner: 'rgba(237, 28, 36, 0.44)',

  darkestGreen: '#20312f',
  darkGreen: '#00604d',

  orangeOp50: 'rgba(192, 93, 12, 0.5)',
  lightBlueOp50: 'rgba(10, 129, 153, 0.5)',
  purpleOp50: 'rgba(65, 35, 184, 0.5)',
  pinkOp50: 'rgba(219, 57, 159, 0.5)',
  goldOp50: 'rgba(214, 190, 48, 0.5)',

  giftCardOverlayDark: 'rgba(0, 0, 0, .8)',
  giftCardOverlayLight: 'rgba(0, 0, 0, .5)',

  // Solid stand-ins for blur where it cannot render (Android below 12):
  noBlurModal: '#2b2b2b',
  noBlurChrome: '#161616'
}

const deviceWidth = Dimensions.get('window').width

export const testDark: Theme = {
  rem(size: number): number {
    return Math.round(scale(16) * size)
  },
  isDark: true,
  preferPrimaryButton: true,

  // Common border
  defaultBorderColor: palette.white,

  // Icons
  icon: palette.white,
  iconTappable: palette.edgeMint,
  iconDeactivated: palette.whiteOp75,
  dangerIcon: palette.accentRed,
  warningIcon: palette.accentOrange,
  iconLoadingOverlay: palette.whiteOp75,
  loadingIcon: palette.edgeMint,

  // Background
  backgroundGradientColors: [palette.backgroundBlack, palette.backgroundBlack],
  backgroundGradientStart: { x: 0, y: 0 },
  backgroundGradientEnd: { x: 1, y: 1 },
  backgroundDots: {
    blurRadius: scale(80),
    dotOpacity: 0.1,
    dots: [
      {
        // Top-left:
        color: palette.white,
        cx: '10%',
        cy: '10%',
        r: scale(80)
      },
      {
        // Mid-right:
        color: palette.backgroundYellow,
        cx: '95%',
        cy: '30%',
        r: scale(90)
      },
      {
        // Bottom-left:
        color: palette.backgroundGreen,
        cx: '-15%',
        cy: '100%',
        r: scale(220)
      }
    ],
    assetOverrideDots: [undefined, { accentColor: 'iconAccentColor' }, null]
  },
  assetBackgroundGradientColors: [
    palette.backgroundBlack,
    palette.backgroundBlack
  ],
  assetBackgroundGradientStart: { x: 0, y: 0 },
  assetBackgroundGradientEnd: { x: 0, y: 1 },
  assetBackgroundColorScale: 0.1,

  // Camera Overlay
  cameraOverlayColor: palette.black,
  cameraOverlayOpStart: 0.7,
  cameraOverlayOpEnd: 0.3,

  // Login method toggle
  loginToggleBackground: palette.whiteOp10,
  loginToggleSelected: palette.graySecondary,

  // Modal
  modal: palette.backgroundBlack,
  modalCloseIcon: palette.edgeMint,
  modalBorderColor: palette.transparent,
  modalBorderWidth: 0,
  modalBorderRadiusRem: 1,
  modalBackground: palette.whiteOp37,
  modalBackgroundNoBlur: palette.noBlurModal,
  chromeBackgroundNoBlur: palette.noBlurChrome,
  modalSceneOverlayColor: palette.black,
  modalDragbarColor: palette.darkGrayOp30,

  modalLikeBackground: '#333232',

  sideMenuBorderColor: palette.backgroundBlack,
  sideMenuBorderWidth: 0,
  sideMenuFont: palette.QuicksandMedium,

  // Tile
  // listHeaderBackground: palette.edgeNavy,
  tileBackground: palette.transparent,
  tileBackgroundMuted: palette.transparent,

  // Section Lists
  listSectionHeaderBackgroundGradientColors: [`#000000aa`, `#00000000`],
  // Commenting out will remove background gradient:
  listSectionHeaderBackgroundGradientStart: null,
  listSectionHeaderBackgroundGradientEnd: null,

  // Text
  primaryText: palette.white,
  secondaryText: palette.skyBlue,
  warningText: palette.accentOrange,
  positiveText: palette.accentGreen,
  negativeText: palette.blueGray,
  negativeDeltaText: palette.accentRed,
  dangerText: palette.accentRed,
  textLink: palette.edgeMint,
  deactivatedText: palette.gray,
  emphasizedText: palette.edgeMint,
  assetFallbackText: palette.ash,

  // Header
  headerIcon: edgeMark,
  headerBackground: [palette.black, palette.blackTransparent],
  headerBackgroundStart: { x: 0, y: 0 },
  headerBackgroundEnd: { x: 0, y: 0.5 },
  headerOutlineColors: [palette.transparent, palette.transparent],

  // Buttons
  // Should add palette when pressed
  buttonBorderRadiusRem: 1.5,
  addButtonFont: palette.QuicksandMedium,

  keypadButtonOutline: palette.transparent,
  keypadButtonOutlineWidth: 1,
  keypadButton: [palette.transparent, palette.transparent],
  keypadButtonColorStart: { x: 0, y: 0 },
  keypadButtonColorEnd: { x: 1, y: 1 },
  keypadButtonText: palette.edgeMint,
  keypadButtonTextShadow: textNoShadow,
  keypadButtonShadow: themeNoShadow,
  keypadButtonBorderRadiusRem: 0.25,
  keypadButtonFontSizeRem: 1.5,
  keypadButtonFont: palette.QuicksandMedium,

  primaryButtonOutline: palette.transparent,
  primaryButtonOutlineWidth: 0,
  primaryButton: [palette.darkestGreen, palette.darkGreen],
  primaryButtonColorStart: { x: 0, y: 0 },
  primaryButtonColorEnd: { x: 1, y: 0 },
  primaryButtonText: palette.white,
  primaryButtonTextShadow: textNoShadow,
  primaryButtonShadow: {
    shadowColor: palette.black,
    shadowOffset: { width: -1.5, height: 1.5 },
    shadowOpacity: 0.5,
    shadowRadius: 2,
    /** @deprecated */
    elevation: 0
  },
  primaryButtonFontSizeRem: 1,
  primaryButtonFont: palette.QuicksandMedium,

  secondaryButtonOutline: palette.graySecondary,
  secondaryButtonOutlineWidth: 0,
  secondaryButton: [palette.graySecondary, palette.graySecondary],
  secondaryButtonDisabled: [palette.transparent, palette.transparent],
  secondaryButtonColorStart: { x: 0, y: 0 },
  secondaryButtonColorEnd: { x: 1, y: 1 },
  secondaryButtonText: palette.white,
  secondaryButtonTextShadow: textNoShadow,
  secondaryButtonShadow: {
    shadowColor: palette.black,
    shadowOffset: { width: -1.5, height: 1.5 },
    shadowOpacity: 0.5,
    shadowRadius: 2,
    /** @deprecated */
    elevation: 0
  },
  secondaryButtonFontSizeRem: 1,
  secondaryButtonFont: palette.QuicksandRegular,

  dangerButtonOutline: palette.transparent,
  dangerButtonOutlineWidth: 0,
  dangerButton: [palette.dangerOuter, palette.dangerInner, palette.dangerOuter],
  dangerButtonColorStart: { x: 0, y: 0.25 },
  dangerButtonColorEnd: { x: 1, y: 0.75 },
  dangerButtonText: palette.white,
  dangerButtonTextShadow: textNoShadow,
  dangerButtonShadow: themeNoShadow,
  dangerButtonFontSizeRem: 1,
  dangerButtonFont: palette.QuicksandMedium,

  escapeButtonOutline: palette.transparent,
  escapeButtonOutlineWidth: 0,
  escapeButton: [palette.transparent, palette.transparent],
  escapeButtonColorStart: { x: 0, y: 0 },
  escapeButtonColorEnd: { x: 1, y: 1 },
  escapeButtonText: palette.edgeMint,
  escapeButtonTextShadow: textNoShadow,
  escapeButtonShadow: themeNoShadow,
  escapeButtonFontSizeRem: 1,
  escapeButtonFont: palette.QuicksandRegular,

  pinUsernameButtonOutline: palette.transparent,
  pinUsernameButtonOutlineWidth: 0,
  pinUsernameButton: [palette.transparent, palette.transparent],
  pinUsernameButtonColorStart: { x: 0, y: 0 },
  pinUsernameButtonColorEnd: { x: 1, y: 1 },
  pinUsernameButtonText: palette.white,
  pinUsernameButtonTextShadow: textNoShadow,
  pinUsernameButtonShadow: themeNoShadow,
  pinUsernameButtonBorderRadiusRem: 1,
  pinUsernameButtonFontSizeRem: 1.5,
  pinUsernameButtonFont: palette.QuicksandRegular,

  // Dropdown colors:
  dropdownWarning: palette.accentOrange,
  dropdownError: palette.accentRed,
  dropdownText: palette.white,

  // Card
  cardBorder: 1,
  cardBorderColor: palette.whiteOp10,
  cardBorderRadius: 16,
  cardTextShadow: {
    textShadowColor: palette.shadow,
    textShadowOffset: {
      width: 0,
      height: 0
    },
    textShadowRadius: 3
  },

  // Mimics raised/embossed text on physical credit cards
  embossedTextShadow: {
    textShadowColor: palette.blackOp80,
    textShadowOffset: {
      width: 1,
      height: 1
    },
    textShadowRadius: 3
  },

  tabBarBackground: [palette.transparent, palette.transparent],
  tabBarBackgroundStart: { x: 0, y: 0.5 },
  tabBarBackgroundEnd: { x: 0, y: 1 },
  tabBarTopOutlineColors: [`${palette.white}22`, `${palette.white}22`],
  tabBarIcon: palette.white,
  tabBarIconHighlighted: palette.edgeMint,

  sliderTabSend: palette.accentRed,
  sliderTabRequest: palette.accentGreen,
  sliderTabMore: palette.accentBlue,

  shimmerBackgroundColor: palette.whiteOp05,
  shimmerBackgroundHighlight: palette.whiteOp10,

  toggleButton: palette.edgeMint,
  toggleButtonOff: palette.gray,

  // Confirmation slider
  confirmationSlider: palette.darkGray,
  confirmationSliderCompleted: palette.darkGreen,
  confirmationSliderText: palette.white,
  confirmationSliderArrow: palette.backgroundBlack,
  confirmationSliderThumb: palette.edgeMint,
  confirmationSliderTextDeactivated: palette.gray,
  confirmationThumbDeactivated: palette.gray,
  confirmationSliderWidth: deviceWidth >= 340 ? 295 : deviceWidth - 45,
  confirmationSliderThumbWidth: 55,

  // Lines
  lineDivider: palette.whiteOp10,
  titleLineDivider: palette.whiteOp10,
  thinLineWidth: 1,
  mediumLineWidth: 2,
  thickLineWidth: 3,

  // DividerLine component
  dividerLineHeight: 1,
  dividerLineColors: [palette.whiteOp10, palette.whiteOp10],

  // Settings Row
  settingsRowBackground: palette.transparent,
  settingsRowHeaderFont: palette.QuicksandMedium,
  settingsRowHeaderFontSizeRem: 1,
  settingsRowSubHeader: palette.transparent,

  // Native iOS date modal:
  dateModalTextLight: palette.accentBlue,
  dateModalTextDark: palette.white,
  dateModalBackgroundLight: palette.white,
  dateModalBackgroundDark: palette.backgroundBlack,

  // Wallet Icon Progress
  walletProgressIconFill: palette.edgeMint,
  walletProgressIconDone: palette.white,

  // Misc
  searchListRefreshControlIndicator: palette.transparent,
  clipboardPopupText: palette.black,

  // Toasts
  toastBackground: palette.blueGray,
  toastText: palette.black,

  // Fonts
  fontFaceDefault: palette.QuicksandRegular,
  fontFaceMedium: palette.QuicksandMedium,
  fontFaceBold: palette.QuicksandBold,
  fontFaceSymbols:
    Platform.OS === 'android'
      ? palette.SFUITextRegular
      : palette.QuicksandRegular,

  // TouchableHighlights underlay
  underlayColor: palette.white,
  underlayOpacity: 0.95,

  // TouchableHighlights overlay
  overlayDisabledColor: palette.blackOp50,
  overlayDisabledTextColor: palette.white,

  // Tutorials
  tutorialModalUnderlay: palette.transparent,

  // QR code
  qrForegroundColor: palette.black,
  qrBackgroundColor: palette.white,

  // Picker Color
  pickerText: palette.white,

  // Native Android components like Pickers need specific text colors that
  // contrast with the OS light or dark theme
  nativeComponentTextLight: palette.black,
  nativeComponentTextDark: palette.white,

  // Input Accessory
  inputAccessoryBackground: palette.white,
  inputAccessoryText: palette.accentBlue,

  // Simple Text Input
  textInputTextColor: palette.white,
  textInputTextColorDisabled: palette.gray,
  textInputTextColorFocused: palette.white,
  textInputBackgroundColor: palette.graySecondary,
  textInputBackgroundColorDisabled: palette.transparent,
  textInputBackgroundColorFocused: palette.graySecondary,
  textInputBorderColor: `${palette.edgeMint}00`,
  textInputBorderColorDisabled: palette.graySecondary,
  textInputBorderColorFocused: palette.edgeMint,
  textInputBorderRadius: 100,
  textInputBorderWidth: 1,
  textInputIconColor: palette.whiteOp50,
  textInputIconColorDisabled: palette.whiteOp50,
  textInputIconColorFocused: palette.edgeMint,
  textInputPlaceholderColor: palette.whiteOp50,
  textInputPlaceholderColorDisabled: palette.whiteOp50,
  textInputPlaceholderColorFocused: palette.whiteOp50,
  textInputSelectionColor: palette.whiteOp25,

  // Animation
  fadeDisable: palette.gray,

  // Images
  iconServerBaseUri: EDGE_CONTENT_SERVER_URI,

  paymentTypeLogoApplePay,
  paymentTypeLogoAuspost,
  paymentTypeLogoBancomatPay,
  paymentTypeLogoBancontact,
  paymentTypeLogoBankTransfer,
  paymentTypeLogoBelfius,
  paymentTypeLogoBlik,
  paymentTypeLogoCash,
  paymentTypeLogoCashApp,
  paymentTypeLogoCreditCard,
  paymentTypeLogoDebitCard,
  paymentTypeLogoEps,
  paymentTypeLogoFasterPayments,
  paymentTypeLogoGiftCard,
  paymentTypeLogoGooglePay,
  paymentTypeLogoIdeal,
  paymentTypeLogoInterac,
  paymentTypeLogoKlarna,
  paymentTypeLogoMbWay,
  paymentTypeLogoMultibanco,
  paymentTypeLogoNeteller,
  paymentTypeLogoPayid,
  paymentTypeLogoPaynow,
  paymentTypeLogoPaypal,
  paymentTypeLogoPix,
  paymentTypeLogoPoli,
  paymentTypeLogoRevolut,
  paymentTypeLogoSkrill,
  paymentTypeLogoSofort,
  paymentTypeLogoSwish,
  paymentTypeLogoUpi,
  paymentTypeLogoVenmo,
  paymentTypeLogoVietQr,
  paymentTypeVisa,

  primaryLogo: edgeLogo,
  fioAddressLogo,
  walletListSlideTutorialImage: walletListSlidingTutorial,

  guiPluginLogoMoonpay,

  // UI 4.0:

  badgeDot: palette.accentRed,
  badgeText: palette.white,

  // Shadows
  iconShadow: {
    shadowColor: palette.black,
    shadowOffset: {
      width: -3,
      height: 3
    },
    shadowOpacity: 0.6,
    shadowRadius: 4,
    // Disable Android shadow
    elevation: 0
  },

  notificationCardShadow: {
    shadowColor: palette.black,
    shadowOffset: {
      width: 3,
      height: 3
    },
    shadowOpacity: 0.6,
    shadowRadius: 4,
    // Disable Android shadow
    elevation: 0
  },

  dropdownListShadow: {
    shadowColor: 'white',
    shadowOffset: {
      width: 10,
      height: 10
    },
    shadowOpacity: 0.3,
    shadowRadius: 64,
    // Disable Android shadow
    elevation: 0
  },

  // Basic Card Styles
  cardBaseColor: palette.whiteOp10,
  cardGradientWarning: {
    colors: [
      palette.warningOuter,
      palette.warningInner,
      palette.warningInner,
      palette.warningOuter
    ],
    end: { x: 0.9, y: 0 },
    start: { x: 0, y: 0.9 }
  },
  cardGradientError: {
    colors: [
      palette.errorOuter,
      palette.errorInner,
      palette.errorInner,
      palette.errorOuter
    ],
    end: { x: 0.9, y: 0 },
    start: { x: 0, y: 0.9 }
  },
  cardGradientLearn: {
    colors: [palette.learnRight, palette.learnMiddle, palette.learnLeft],
    end: { x: 1, y: 0 },
    start: { x: 0, y: 1 }
  },
  cardOverlayDisabled: palette.blackOp65,

  // Special Home Scene Tiled Cards
  buyCardGradient: {
    colors: [palette.orangeOp50, palette.transparent],
    end: { x: 0, y: 1 },
    start: { x: 1, y: 0 }
  },
  sellCardGradient: {
    colors: [palette.lightBlueOp50, palette.transparent],
    end: { x: 0, y: 1 },
    start: { x: 1, y: 0 }
  },
  earnCardGradient: {
    colors: [palette.greenOp50, palette.transparent],
    end: { x: 0, y: 1 },
    start: { x: 1, y: 0 }
  },
  swapCardGradient: {
    colors: [palette.pinkOp50, palette.transparent],
    end: { x: 0, y: 1 },
    start: { x: 1, y: 0 }
  },
  spendCardGradient: {
    colors: [palette.goldOp50, palette.blackTransparent],
    end: { x: 0, y: 1 },
    start: { x: 1, y: 0 }
  },

  txDirBgReceive: palette.greenOp60,
  txDirBgSend: palette.redOp60,
  txDirBgSwap: palette.blueGrayOp70,
  txDirFgReceive: palette.lightGreen,
  txDirFgSend: palette.lightRed,
  txDirFgSwap: palette.blueGray,

  giftCardOverlayGradient: {
    colors: [
      palette.giftCardOverlayDark,
      palette.giftCardOverlayLight,
      palette.giftCardOverlayDark
    ],
    start: { x: 0, y: 0 },
    end: { x: 0, y: 1 }
  },
  giftCardText: palette.white
}
