import * as React from 'react'
import { View } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import { check } from 'react-native-permissions'
import { sprintf } from 'sprintf-js'

import { Fontello } from '../../assets/vector'
import { lstrings } from '../../locales/strings'
import { permissionNames } from '../../reducers/PermissionsReducer'
import { config } from '../../theme/appConfig'
import type { ThunkAction } from '../../types/reduxTypes'
import { ButtonsView } from '../buttons/ButtonsView'
import { EdgeCard } from '../cards/EdgeCard'
import { ButtonsModal } from '../modals/ButtonsModal'
import { Airship } from '../services/AirshipInstance'
import { requestContactsPermission } from '../services/PermissionsManager'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { EdgeText } from '../themed/EdgeText'

export type ContactsPermissionResult = 'allow' | 'deny'

interface ModalProps {
  bridge: AirshipBridge<ContactsPermissionResult | undefined>
}

interface CardProps {
  onAllow: () => Promise<void>
  onDeny: () => Promise<void>
}

/**
 * Asks the OS for contacts access, then stores the result so the contacts
 * load without waiting for the app to come back to the foreground.
 */
export function requestContactsAccess(): ThunkAction<Promise<void>> {
  return async dispatch => {
    try {
      await requestContactsPermission(true)
      const contacts = await check(permissionNames.contacts)
      dispatch({ type: 'PERMISSIONS/UPDATE', data: { contacts } })
    } catch (error: unknown) {
      console.warn(`requestContactsAccess failed: ${String(error)}`)
    }
  }
}

/**
 * Shows the full-screen contacts permission modal, and asks the OS for
 * access if the user taps Allow.
 */
export function showContactsPermissionModal(): ThunkAction<Promise<void>> {
  return async dispatch => {
    const result = await Airship.show<ContactsPermissionResult | undefined>(
      bridge => <ContactsPermissionModal bridge={bridge} />
    )
    if (result === 'allow') {
      await dispatch(requestContactsAccess())
    }
  }
}

/**
 * Explains why the app wants contacts access, with Allow and Deny buttons,
 * for display inside another modal.
 */
export const ContactsPermissionCard: React.FC<CardProps> = props => {
  const { onAllow, onDeny } = props

  return (
    <EdgeCard>
      <ContactsPermissionContent />
      <ButtonsView
        layout="column"
        primary={{
          label: lstrings.string_allow,
          onPress: onAllow,
          testID: 'contactsPermissionAllow'
        }}
        secondary={{
          label: lstrings.string_deny,
          onPress: onDeny,
          testID: 'contactsPermissionDeny'
        }}
      />
    </EdgeCard>
  )
}

const ContactsPermissionModal: React.FC<ModalProps> = props => {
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

const ContactsPermissionContent: React.FC = () => {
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
