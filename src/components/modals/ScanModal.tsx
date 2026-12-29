import * as React from 'react'
import { Platform, View } from 'react-native'
import { type AirshipBridge, AirshipModal } from 'react-native-airship'
import { launchImageLibrary } from 'react-native-image-picker'
import {
  useSafeAreaFrame,
  useSafeAreaInsets
} from 'react-native-safe-area-context'
import Ionicon from 'react-native-vector-icons/Ionicons'
import {
  Camera,
  type Code,
  useCameraDevice,
  useCodeScanner
} from 'react-native-vision-camera'
import RNQRGenerator from 'rn-qr-generator'

import { useLayout } from '../../hooks/useLayout'
import { lstrings } from '../../locales/strings'
import { triggerHaptic } from '../../util/haptic'
import { logActivity } from '../../util/logger'
import { EdgeTouchableOpacity } from '../common/EdgeTouchableOpacity'
import { QrPeephole } from '../common/QrPeephole'
import { TextInputModal } from '../modals/TextInputModal'
import {
  Airship,
  showDevError,
  showError,
  showToast
} from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { EdgeText } from '../themed/EdgeText'
import { ModalFooter } from '../themed/ModalParts'
import { SceneHeaderUi4 } from '../themed/SceneHeaderUi4'

export interface ScanModalProps {
  // The initial ScanModal title
  scanModalTitle: string

  // If the user opts to instead enter text in lieu of the scan, these are the
  // props for that other modal
  textModalAutoFocus?: boolean
  textModalBody?: React.ReactNode | string
  textModalHint?: string
  textModalTitle?: string
}

interface Props extends ScanModalProps {
  bridge: AirshipBridge<string | undefined>
}

/**
 * The QR scanner camera sheet.
 *
 * This assumes the camera permission has already been granted and any
 * first-use scam warning acknowledged -- `showScanModal` in
 * `src/actions/ScanActions.tsx` owns that sequencing. Branching on the
 * permission here is what used to make the scam warning flash away the instant
 * the OS prompt was answered.
 */
export const ScanModal: React.FC<Props> = props => {
  const {
    bridge,
    textModalAutoFocus,
    textModalBody,
    textModalHint,
    textModalTitle,
    scanModalTitle
  } = props

  const theme = useTheme()
  const styles = getStyles(theme)

  const { width: windowWidth, height: windowHeight } = useSafeAreaFrame()
  const isLandscape = windowWidth > windowHeight

  const device = useCameraDevice('back')
  const codeScanner = useCodeScanner({
    codeTypes: ['qr'],
    onCodeScanned: codes => {
      handleBarCodeRead(codes)
    }
  })
  const [torchEnabled, setTorchEnabled] = React.useState(false)
  const [scanEnabled, setScanEnabled] = React.useState(false)

  const handleFlash = (): void => {
    triggerHaptic('impactLight')
    setTorchEnabled(!torchEnabled)
  }

  // Mount effects
  React.useEffect(() => {
    setScanEnabled(true)
    return () => {
      setScanEnabled(false)
    }
  }, [])

  const handleBarCodeRead = (codes: Code[]): void => {
    setScanEnabled(false)
    triggerHaptic('impactLight')
    bridge.resolve(codes[0].value)
  }

  const handleTextInput = async (): Promise<void> => {
    triggerHaptic('impactLight')
    const uri = await Airship.show<string | undefined>(bridge => (
      <TextInputModal
        autoFocus={textModalAutoFocus}
        bridge={bridge}
        inputLabel={textModalHint}
        message={textModalBody}
        title={textModalTitle}
        autoCapitalize="none"
      />
    ))

    if (uri != null) {
      bridge.resolve(uri)
    }
  }

  const handleAlbum = (): void => {
    triggerHaptic('impactLight')
    launchImageLibrary(
      {
        mediaType: 'photo'
      },
      result => {
        if (result.didCancel === true) return

        if (result.errorMessage != null && result.errorMessage !== '') {
          showDevError(result.errorMessage)
          return
        }

        const asset = result.assets != null ? result.assets[0] : undefined

        if (asset == null) {
          showToast(lstrings.scan_camera_missing_qrcode)
          return
        }

        RNQRGenerator.detect({
          uri: asset.uri
        })
          .then(response => {
            if (response.values.length === 0) {
              showToast(lstrings.scan_camera_missing_qrcode)
              return
            }

            logActivity(`QR code read from photo library.`)
            bridge.resolve(response.values[0])
          })
          .catch((error: unknown) => {
            showDevError(error)
          })
      }
    ).catch((error: unknown) => {
      showError(error)
    })
  }

  const handleClose = (): void => {
    triggerHaptic('impactLight')
    bridge.resolve(undefined)
  }

  const airshipMarginTop = theme.rem(3)

  // AirshipModal measures the safe area only on iOS, so keep the footer above
  // edge-to-edge Android's navigation bar here:
  const insets = useSafeAreaInsets()
  const bottomSpaceStyle = {
    height: theme.rem(1.5) + (Platform.OS === 'android' ? insets.bottom : 0)
  }
  const [headerContainerLayout, handleLayoutHeaderContainer] = useLayout()
  const [cameraContainerLayout, handleLayoutCameraContainer] = useLayout()
  const [peepholeSpaceLayout, handleLayoutPeepholeSpace] = useLayout()

  const holeSize = Math.round(
    (Math.min(peepholeSpaceLayout.height, peepholeSpaceLayout.width) * 2) / 3
  )
  const holeX = (peepholeSpaceLayout.width - holeSize) / 2
  const holeY =
    headerContainerLayout.y +
    headerContainerLayout.height +
    (peepholeSpaceLayout.height - holeSize) / 2

  const renderModalContent = (): React.ReactElement | null => {
    if (!scanEnabled) {
      return null
    }

    return (
      <>
        <View
          style={styles.cameraContainer}
          onLayout={handleLayoutCameraContainer}
        >
          {device == null ? null : (
            <Camera
              style={styles.cameraArea}
              audio={false}
              torch={torchEnabled ? 'on' : 'off'}
              codeScanner={codeScanner}
              device={device}
              isActive={scanEnabled}
            />
          )}
        </View>

        <QrPeephole
          width={cameraContainerLayout.width}
          height={cameraContainerLayout.height}
          holeSize={holeSize}
          holeX={holeX}
          holeY={holeY}
          /* holeOffset={holeOffset} */
        />

        <View style={styles.overlayContainer}>
          <View
            style={styles.headerContainer}
            onLayout={handleLayoutHeaderContainer}
          >
            {/* This isn't technically a scene, so just using SceneHeaderUi4 directly for simplicity. */}
            {/* eslint-disable-next-line @typescript-eslint/no-deprecated */}
            <SceneHeaderUi4 title={scanModalTitle} />
          </View>
          <View
            style={[
              styles.inner,
              { flexDirection: isLandscape ? 'row' : 'column' }
            ]}
          >
            <View
              style={styles.peepholeSpace}
              onLayout={handleLayoutPeepholeSpace}
            />
            <View
              style={[
                styles.buttonsContainer,
                { flexDirection: isLandscape ? 'column-reverse' : 'row' }
              ]}
            >
              <EdgeTouchableOpacity
                style={styles.iconButton}
                onPress={handleFlash}
                testID="scanModal.flashButton"
              >
                <Ionicon
                  style={styles.icon}
                  name={torchEnabled ? 'flash' : 'flash-outline'}
                />
                <EdgeText>{lstrings.fragment_send_flash}</EdgeText>
              </EdgeTouchableOpacity>
              <EdgeTouchableOpacity
                style={styles.iconButton}
                onPress={handleAlbum}
                testID="scanModal.albumButton"
              >
                <Ionicon style={styles.icon} name="albums-outline" />
                <EdgeText>{lstrings.fragment_send_album}</EdgeText>
              </EdgeTouchableOpacity>
              <EdgeTouchableOpacity
                style={styles.iconButton}
                onPress={handleTextInput}
                testID="scanModalTextInput"
              >
                <Ionicon style={styles.icon} name="pencil-outline" />
                <EdgeText>
                  {lstrings.enter_as_in_enter_address_with_keyboard}
                </EdgeText>
              </EdgeTouchableOpacity>
            </View>
          </View>
        </View>
      </>
    )
  }

  return (
    <AirshipModal
      bridge={bridge}
      margin={[airshipMarginTop, 0, 0]}
      padding={0}
      backgroundColor={theme.modal}
      onCancel={handleClose}
      overflow="hidden"
      maxWidth={windowWidth}
    >
      {renderModalContent()}
      <ModalFooter onPress={handleClose} />
      <View style={bottomSpaceStyle} />
    </AirshipModal>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  // Camera View
  cameraContainer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0
  },
  cameraArea: {
    flex: 1
  },
  // Overlay UI
  overlayContainer: {
    borderTopLeftRadius: 10,
    borderTopRightRadius: 10,
    justifyContent: 'space-between',
    flex: 1
  },
  inner: {
    flex: 1
  },
  headerContainer: {
    justifyContent: 'flex-end',
    marginTop: theme.rem(2),
    marginLeft: theme.rem(0.5)
  },
  peepholeSpace: {
    flex: 2
  },
  // Buttons
  buttonsContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'space-around'
  },
  iconButton: {
    flexDirection: 'column',
    justifyContent: 'center',
    alignItems: 'center',
    padding: theme.rem(0.5)
  },
  icon: {
    color: theme.iconTappable,
    fontSize: theme.rem(2),
    height: theme.rem(2.5)
  }
}))
