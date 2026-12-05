import * as React from 'react'
import { Image, Keyboard } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import { sprintf } from 'sprintf-js'

import { setContactsPermissionShown } from '../../actions/LocalSettingsActions'
import { Fontello } from '../../assets/vector'
import { getMerchantThumbnail } from '../../hooks/redux/useContactThumbnail'
import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { useDispatch, useSelector } from '../../types/reactRedux'
import type { GuiContact } from '../../types/types'
import { normalizeForSearch } from '../../util/utils'
import { ModalButtons } from '../buttons/ModalButtons'
import { EdgeCard } from '../cards/EdgeCard'
import { showError } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import type { FilledTextInputRef } from '../themed/FilledTextInput'
import { SelectableRow } from '../themed/SelectableRow'
import { VectorIcon } from '../themed/VectorIcon'
import {
  ContactsPermissionMessage,
  requestContactsAccess,
  showContactsPermissionModal
} from './ContactsPermissionModal'
import { ListModal } from './ListModal'

export interface ContactModalResult {
  contactName: string
  thumbnailPath?: string | null
}

interface Props {
  bridge: AirshipBridge<ContactModalResult | undefined>
  contactType: string
  contactName: string
}

export const ContactListModal: React.FC<Props> = ({
  bridge,
  contactType,
  contactName
}) => {
  const theme = useTheme()
  const styles = getStyles(theme)
  const contacts = useSelector(state => state.contacts)
  const contactsPermission = useSelector(state => state.permissions.contacts)
  const contactsPermissionShown = useSelector(
    state => state.ui.settings.contactsPermissionShown
  )
  const dispatch = useDispatch()
  const textInputRef = React.useRef<FilledTextInputRef>(null)

  const hasContactsAccess =
    contactsPermission === 'granted' || contactsPermission === 'limited'

  // Keep the keyboard down while the full contacts ask shows, so it stays
  // readable. Decided once, since `autoFocus` only applies on mount:
  const [autoFocus] = React.useState(
    hasContactsAccess || contactsPermissionShown
  )

  const rowComponent = ({
    givenName,
    familyName,
    hasThumbnail,
    thumbnailPath,
    company,
    displayName
  }: GuiContact): React.ReactElement => {
    // Build display label with precedence: displayName -> given+family -> company
    const nameParts = [givenName, familyName].filter(s => s != null && s !== '')
    const fullName = nameParts.length > 0 ? nameParts.join(' ') : null
    const primaryLabel =
      (displayName != null && displayName !== '' ? displayName : null) ??
      fullName ??
      (company != null && company !== '' ? company : '')

    const label = primaryLabel ?? ''
    const thumbnail =
      getMerchantThumbnail(label, theme) ??
      (hasThumbnail && thumbnailPath != null
        ? { uri: thumbnailPath, fit: false }
        : undefined)

    return (
      <SelectableRow
        icon={
          thumbnail != null ? (
            <Image
              style={styles.image}
              source={{ uri: thumbnail.uri }}
              resizeMode={thumbnail.fit ? 'contain' : 'cover'}
            />
          ) : (
            <VectorIcon
              color={theme.primaryText}
              font="Ionicons"
              name="person"
              size={theme.rem(1.5)}
              style={styles.tileAvatarIcon}
            />
          )
        }
        title={label}
        onPress={() => {
          bridge.resolve({ contactName: label, thumbnailPath })
        }}
      />
    )
  }

  const rowDataFilter = (searchText: string, contact: GuiContact): boolean => {
    const target = normalizeForSearch(searchText)
    const { givenName, familyName, company, displayName } = contact
    const nameParts = [givenName, familyName].filter(s => s != null && s !== '')
    const fullName = nameParts.length > 0 ? nameParts.join(' ') : null
    const candidates = [displayName, fullName, company].filter(
      (s): s is string => s != null && s !== ''
    )

    for (const value of candidates) {
      if (normalizeForSearch(value).includes(target)) return true
    }
    return false
  }

  const handleSubmitEditing = (contactName: string): void => {
    bridge.resolve({ contactName, thumbnailPath: null })
  }

  const focusTextInput = (): void => {
    textInputRef.current?.focus()
  }

  const handleAllow = useHandler(async () => {
    let hasAccess = false
    try {
      hasAccess = await dispatch(requestContactsAccess())
    } finally {
      await dispatch(setContactsPermissionShown(true))
    }
    if (!hasAccess) focusTextInput()
  })

  const handleDeny = useHandler(async () => {
    focusTextInput()
    await dispatch(setContactsPermissionShown(true))
  })

  const handleGrantAccess = useHandler(async () => {
    Keyboard.dismiss()
    try {
      const hasAccess = await dispatch(showContactsPermissionModal())
      if (hasAccess === false) focusTextInput()
    } catch (error: unknown) {
      showError(error)
    }
  })

  const renderContactsAccess = (): React.ReactElement | undefined => {
    if (hasContactsAccess) return undefined
    if (contactsPermissionShown) {
      return (
        <SelectableRow
          icon={
            <Fontello
              name="address-book"
              size={theme.rem(1.5)}
              color={theme.icon}
              style={styles.grantAccessIcon}
            />
          }
          title={lstrings.contacts_permission_grant_access}
          onPress={handleGrantAccess}
        />
      )
    }
    return (
      <EdgeCard>
        <ContactsPermissionMessage />
        <ModalButtons
          primary={{ label: lstrings.string_allow, onPress: handleAllow }}
          secondary={{ label: lstrings.string_deny, onPress: handleDeny }}
        />
      </EdgeCard>
    )
  }

  return (
    <ListModal
      bridge={bridge}
      title={sprintf(lstrings.transaction_details_enter_person_1s, contactType)}
      label={contactType}
      searchIcon={false}
      onSubmitEditing={handleSubmitEditing}
      initialValue={contactName}
      rowsData={contacts}
      rowComponent={rowComponent}
      rowDataFilter={rowDataFilter}
      autoCapitalize="words"
      autoFocus={autoFocus}
      autoSelect
      listHeader={renderContactsAccess()}
      textInputRef={textInputRef}
    />
  )
}

const getStyles = cacheStyles((theme: Theme) => ({
  image: {
    height: theme.rem(2),
    width: theme.rem(2)
  },
  tileAvatarIcon: {
    marginRight: theme.rem(0.5)
  },
  grantAccessIcon: {
    marginRight: theme.rem(0.5)
  }
}))
