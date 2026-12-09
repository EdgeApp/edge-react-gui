import * as React from 'react'
import { Platform, View } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import {
  check,
  openSettings,
  type PermissionStatus,
  request
} from 'react-native-permissions'
import { sprintf } from 'sprintf-js'

import { writeContactsPermissionShown } from '../../actions/LocalSettingsActions'
import { Fontello } from '../../assets/vector'
import { lstrings } from '../../locales/strings'
import { permissionNames } from '../../reducers/PermissionsReducer'
import { config } from '../../theme/appConfig'
import type { ThunkAction } from '../../types/reduxTypes'
import { ButtonsModal } from '../modals/ButtonsModal'
import { isContactsAccessOn } from '../services/PermissionsManager'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { EdgeText } from '../themed/EdgeText'

export type ContactsPermissionResult = 'allow' | 'deny'

interface Props {
  bridge: AirshipBridge<ContactsPermissionResult | undefined>
}

/**
 * Remembers that the user answered the contacts permission prompt, so later
 * prompts use the compact form.
 */
export function setContactsPermissionShown(): ThunkAction<Promise<void>> {
  return async (dispatch, getState) => {
    // Update the UI first, even if the disk write fails:
    dispatch({
      type: 'UI/SETTINGS/SET_CONTACTS_PERMISSION_SHOWN',
      data: { contactsPermissionShown: true }
    })
    await writeContactsPermissionShown(getState().core.account, true)
  }
}

/**
 * Asks the OS for contacts access, opening the system settings only when the
 * OS can no longer show its own prompt. Saves the resulting status in redux.
 */
export function requestContactsAccess(): ThunkAction<
  Promise<PermissionStatus>
> {
  return async dispatch => {
    const status = await askForContacts()
    dispatch({ type: 'PERMISSIONS/UPDATE', data: { contacts: status } })
    return status
  }
}

async function askForContacts(): Promise<PermissionStatus> {
  const current = await check(permissionNames.contacts)
  if (isContactsAccessOn(current) || current === 'unavailable') return current

  // Only iOS reports this from `check`, once the OS stops prompting:
  if (current === 'blocked') {
    await openSettings()
    return current
  }

  try {
    const status = await request(permissionNames.contacts, {
      title: lstrings.contacts_permission_modal_title,
      message: sprintf(
        lstrings.contacts_permission_modal_body_1,
        config.appName
      ),
      buttonPositive: lstrings.string_allow,
      buttonNegative: lstrings.string_deny
    })

    // iOS reports a fresh "Don't Allow" as blocked, so only Android
    // treats it as a permission the OS will no longer prompt for:
    if (status === 'blocked' && Platform.OS === 'android') {
      await openSettings()
    }
    return status
  } catch (error: unknown) {
    // The OS could not prompt from inside the app, so use the settings.
    // The status from `check` is still the latest one we know:
    await openSettings()
    return current
  }
}

/**
 * Explains why the app wants contacts access.
 */
export const ContactsPermissionContent: React.FC = () => {
  const theme = useTheme()
  const styles = getStyles(theme)

  const message1 = sprintf(
    lstrings.contacts_permission_modal_body_1,
    config.appName
  )
  const message2 = sprintf(
    lstrings.contacts_permission_modal_body_2,
    config.appName
  )
  const message3 = sprintf(
    lstrings.contacts_permission_modal_body_3,
    config.appName
  )

  return (
    <>
      <View style={styles.headerContainer}>
        <View style={styles.iconCircle}>
          <Fontello
            name="address-book"
            size={theme.rem(1.5)}
            color={theme.icon}
          />
        </View>
        <EdgeText style={styles.header}>
          {lstrings.contacts_permission_modal_title}
        </EdgeText>
      </View>
      <EdgeText numberOfLines={0} style={styles.message}>
        {message1}
      </EdgeText>
      <EdgeText numberOfLines={0} style={styles.message}>
        {message2}
      </EdgeText>
      <EdgeText numberOfLines={0} style={styles.message}>
        {message3}
      </EdgeText>
    </>
  )
}

/**
 * Full-screen version of the contacts permission explanation.
 */
export const ContactsPermissionModal: React.FC<Props> = props => {
  const { bridge } = props

  return (
    <ButtonsModal
      bridge={bridge}
      disableCancel
      buttons={{
        allow: { label: lstrings.string_allow },
        deny: { label: lstrings.string_deny }
      }}
      fullScreen
    >
      <ContactsPermissionContent />
    </ButtonsModal>
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  headerContainer: {
    marginTop: theme.rem(1),
    justifyContent: 'center',
    alignItems: 'center'
  },
  iconCircle: {
    width: theme.rem(2.5),
    height: theme.rem(2.5),
    borderWidth: theme.thinLineWidth,
    borderRadius: theme.rem(1.25),
    borderColor: theme.icon,
    justifyContent: 'center',
    alignItems: 'center'
  },
  header: {
    marginVertical: theme.rem(1),
    fontFamily: theme.fontFaceMedium,
    fontSize: theme.rem(1.25),
    includeFontPadding: false
  },
  message: {
    marginBottom: theme.rem(1)
  }
}))
