import * as React from 'react'
import { Image, Keyboard } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import { sprintf } from 'sprintf-js'

import { Fontello } from '../../assets/vector'
import { getMerchantThumbnail } from '../../hooks/redux/useContactThumbnail'
import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { useDispatch, useSelector } from '../../types/reactRedux'
import type { GuiContact } from '../../types/types'
import { normalizeForSearch } from '../../util/utils'
import { ButtonsView } from '../buttons/ButtonsView'
import { EdgeCard } from '../cards/EdgeCard'
import { Airship, showError } from '../services/AirshipInstance'
import { isContactsAccessOn } from '../services/PermissionsManager'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import type { FilledTextInputRef } from '../themed/FilledTextInput'
import { SelectableRow } from '../themed/SelectableRow'
import { VectorIcon } from '../themed/VectorIcon'
import {
  ContactsPermissionContent,
  ContactsPermissionModal,
  type ContactsPermissionResult,
  requestContactsAccess,
  setContactsPermissionShown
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

  // 'ask' shows the full explanation until the user answers it once,
  // then 'compact' offers a single row that opens the full modal:
  const permissionMode: 'granted' | 'ask' | 'compact' =
    isContactsAccessOn(contactsPermission) ||
    contactsPermission === 'unavailable'
      ? 'granted'
      : contactsPermissionShown
      ? 'compact'
      : 'ask'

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

  const rowDataFilter = useHandler(
    (searchText: string, contact: GuiContact): boolean => {
      const target = normalizeForSearch(searchText)
      const { givenName, familyName, company, displayName } = contact
      const nameParts = [givenName, familyName].filter(
        s => s != null && s !== ''
      )
      const fullName = nameParts.length > 0 ? nameParts.join(' ') : null
      const candidates = [displayName, fullName, company].filter(
        (s): s is string => s != null && s !== ''
      )

      for (const value of candidates) {
        if (normalizeForSearch(value).includes(target)) return true
      }
      return false
    }
  )

  const handleSubmitEditing = (contactName: string): void => {
    bridge.resolve({ contactName, thumbnailPath: null })
  }

  const markPermissionAnswered = async (): Promise<void> => {
    const saving = dispatch(setContactsPermissionShown())
    textInputRef.current?.focus()
    await saving.catch((error: unknown) => {
      showError(error)
    })
  }

  const handleAllow = useHandler(async () => {
    await dispatch(requestContactsAccess()).catch((error: unknown) => {
      showError(error)
    })
    await markPermissionAnswered()
  })

  const handleDeny = useHandler(async () => {
    await markPermissionAnswered()
  })

  const handleGrantAccess = useHandler(async () => {
    // The keyboard would cover the full modal's buttons:
    Keyboard.dismiss()
    const result = await Airship.show<ContactsPermissionResult | undefined>(
      bridge => <ContactsPermissionModal bridge={bridge} />
    )
    if (result === 'allow') {
      await dispatch(requestContactsAccess()).catch((error: unknown) => {
        showError(error)
      })
    }
    textInputRef.current?.focus()
  })

  const listHeader =
    permissionMode === 'ask' ? (
      <EdgeCard>
        <ContactsPermissionContent />
        <ButtonsView
          layout="column"
          primary={{ label: lstrings.string_allow, onPress: handleAllow }}
          secondary={{ label: lstrings.string_deny, onPress: handleDeny }}
        />
      </EdgeCard>
    ) : permissionMode === 'compact' ? (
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
    ) : undefined

  return (
    <ListModal
      bridge={bridge}
      title={sprintf(lstrings.transaction_details_enter_person_1s, contactType)}
      label={contactType}
      textInputRef={textInputRef}
      listHeader={listHeader}
      searchIcon={false}
      onSubmitEditing={handleSubmitEditing}
      initialValue={contactName}
      rowsData={contacts}
      rowComponent={rowComponent}
      rowDataFilter={rowDataFilter}
      autoCapitalize="words"
      // The permission explanation needs the screen space the keyboard takes:
      autoFocus={permissionMode !== 'ask'}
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
