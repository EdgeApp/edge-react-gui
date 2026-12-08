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
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import type { FilledTextInputRef } from '../themed/FilledTextInput'
import { SelectableRow } from '../themed/SelectableRow'
import { VectorIcon } from '../themed/VectorIcon'
import {
  ContactsPermissionCard,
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

/**
 * What to show about contacts access above the contact list:
 * - none: access is granted, or the device has no contacts to ask about.
 * - grantRow: the user already answered, so offer a compact row.
 * - pitch: the user has never answered, so explain and ask inline.
 */
type PermissionMode = 'none' | 'grantRow' | 'pitch'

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

  const inputRef = React.useRef<FilledTextInputRef>(null)
  const isGrantPending = React.useRef(false)

  const hasAccess =
    contactsPermission === 'granted' ||
    contactsPermission === 'limited' ||
    contactsPermission === 'unavailable'
  const permissionMode: PermissionMode = hasAccess
    ? 'none'
    : contactsPermissionShown
    ? 'grantRow'
    : 'pitch'

  // The input reads `autoFocus` only at mount, so keep the first answer:
  const initialPermissionMode = React.useRef(permissionMode).current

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
              style={styles.tileAvatarIcon}
              name="person"
              size={theme.rem(1.5)}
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

  const handleAllow = useHandler(async () => {
    try {
      await dispatch(requestContactsAccess())
    } finally {
      await dispatch(setContactsPermissionShown(true))
      inputRef.current?.focus()
    }
  })

  const handleDeny = useHandler(async () => {
    await dispatch(setContactsPermissionShown(true))
    inputRef.current?.focus()
  })

  const handleGrantAccess = useHandler(async () => {
    if (isGrantPending.current) return
    isGrantPending.current = true
    try {
      Keyboard.dismiss()
      await dispatch(showContactsPermissionModal())
    } finally {
      isGrantPending.current = false
      inputRef.current?.focus()
    }
  })

  const renderPermissionHeader = (): React.ReactElement | undefined => {
    if (permissionMode === 'pitch') {
      return (
        <ContactsPermissionCard onAllow={handleAllow} onDeny={handleDeny} />
      )
    }
    if (permissionMode === 'grantRow') {
      return (
        <SelectableRow
          icon={
            <Fontello
              name="address-book"
              size={theme.rem(1.5)}
              color={theme.primaryText}
              style={styles.tileAvatarIcon}
            />
          }
          title={lstrings.contacts_permission_grant_access}
          onPress={handleGrantAccess}
        />
      )
    }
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
      listHeader={renderPermissionHeader()}
      rowComponent={rowComponent}
      rowDataFilter={rowDataFilter}
      autoCapitalize="words"
      autoFocus={initialPermissionMode !== 'pitch'}
      inputRef={inputRef}
      autoSelect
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
  }
}))
