import {
  asArray,
  asBoolean,
  asCodec,
  asObject,
  asOptional,
  asString,
  type Cleaner,
  uncleaner
} from 'cleaners'
import * as React from 'react'
import { sprintf } from 'sprintf-js'

import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { logActivity } from '../../util/logger'
import { EdgeCard } from '../cards/EdgeCard'
import { EdgeTouchableOpacity } from '../common/EdgeTouchableOpacity'
import {
  type CurrencySettingProps,
  maybeCurrencySetting
} from '../hoc/MaybeCurrencySetting'
import { TextInputModal } from '../modals/TextInputModal'
import { Airship, showError } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { SettingsHeaderRow } from '../settings/SettingsHeaderRow'
import { SettingsSwitchRow } from '../settings/SettingsSwitchRow'
import { SettingsTappableRow } from '../settings/SettingsTappableRow'
import { UnscaledText } from '../text/UnscaledText'

interface CustomServersSetting {
  enableCustomServers: boolean
  customServers: string[]
}

type Props = CurrencySettingProps<CustomServersSetting, string | undefined>

const CustomServersSettingComponent: React.FC<Props> = props => {
  const { defaultSetting, setting, extraInfo, onUpdate } = props
  const { enableCustomServers, customServers } = setting
  const theme = useTheme()
  const styles = getStyles(theme)

  const titleText =
    extraInfo == null
      ? lstrings.settings_custom_nodes_title
      : sprintf(lstrings.settings_custom_servers_title, extraInfo)
  // De-duplicated because each row keys on its server and stored settings may
  // hold duplicates. An array rather than a Set so edits keep the order:
  // editServerList leaves an edited entry in place, and Zcash syncs on the
  // first entry only:
  const servers = Array.from(new Set(customServers))

  // The latest list, including a change saved but not yet rendered, so two
  // quick deletes do not undo each other:
  const latestServers = React.useRef(servers)
  latestServers.current = servers

  const saveServers = async (newServers: string[]): Promise<void> => {
    const oldServers = latestServers.current
    latestServers.current = newServers
    try {
      await onUpdate({ enableCustomServers, customServers: newServers })
    } catch (error: unknown) {
      latestServers.current = oldServers
      throw error
    }
  }

  const handleToggleEnabled = useHandler(async (): Promise<void> => {
    await onUpdate({
      enableCustomServers: !enableCustomServers,
      customServers: servers.length > 0 ? servers : defaultSetting.customServers
    })
    logActivity(
      `Enable Custom Nodes: enable=${(!enableCustomServers).toString()} numservers=${
        servers.length
      }`
    )
  })

  async function handleDeleteNode(server: string): Promise<void> {
    await saveServers(latestServers.current.filter(entry => entry !== server))
    logActivity(`Delete Custom Node: ${server}`)
  }

  // A handler, so the submit reads the list from the latest render rather
  // than the one that opened the modal, keeping any sync made while the
  // user was typing:
  const handleSubmitNode = useHandler(
    async (server: string | undefined, text: string): Promise<void> => {
      await saveServers(editServerList(latestServers.current, server, text))
      logActivity(`Edit Custom Node: ${server ?? 'no_node'} -> ${text}`)
    }
  )

  const handleEditNode = useHandler((server?: string): void => {
    Airship.show<string | undefined>(bridge => (
      <TextInputModal
        autoCorrect={false}
        bridge={bridge}
        initialValue={server ?? ''}
        inputLabel={lstrings.settings_custom_node_url}
        title={lstrings.settings_edit_custom_node}
        onSubmit={async (text: string) => {
          await handleSubmitNode(server, text)
          return true
        }}
      />
    )).catch((err: unknown) => {
      showError(err)
    })
  })

  return (
    <>
      <SettingsHeaderRow label={titleText} />
      <EdgeCard sections>
        <SettingsSwitchRow
          label={lstrings.settings_enable_custom_nodes}
          value={enableCustomServers}
          onPress={handleToggleEnabled}
        />
        {!enableCustomServers ? null : (
          <>
            {servers.map(server => (
              <SettingsTappableRow
                key={server}
                action="delete"
                onPress={async () => {
                  await handleDeleteNode(server)
                }}
              >
                <EdgeTouchableOpacity
                  onPress={() => {
                    handleEditNode(server)
                  }}
                  style={styles.labelContainer}
                >
                  <UnscaledText style={styles.labelText}>{server}</UnscaledText>
                </EdgeTouchableOpacity>
              </SettingsTappableRow>
            ))}
            <SettingsTappableRow
              action="add"
              label={lstrings.settings_add_custom_node}
              onPress={handleEditNode}
            />
          </>
        )}
      </EdgeCard>
    </>
  )
}

/**
 * Replaces `server` with `text` in place, or appends `text` when adding or
 * when `server` has left the list (a sync from another device while the
 * edit was open), so the edit always lands. Edits keep their position
 * because some plugins (Zcash) use only the first entry. Duplicates
 * collapse to their first occurrence.
 */
export function editServerList(
  servers: string[],
  server: string | undefined,
  text: string
): string[] {
  const edited =
    server == null || !servers.includes(server)
      ? [...servers, text]
      : servers.map(entry => (entry === server ? text : entry))
  return Array.from(new Set(edited))
}

const getStyles = cacheStyles((theme: Theme) => ({
  // We use a hack to make the text tappable separately from the switch.
  labelContainer: {
    flexGrow: 10,
    flexShrink: 1,
    // Stretch outward to cover the row:
    margin: -theme.rem(0.5),
    padding: theme.rem(0.5)
  },
  labelText: {
    color: theme.primaryText,
    flexShrink: 1,
    fontFamily: theme.fontFaceDefault,
    fontSize: theme.rem(1),
    paddingHorizontal: theme.rem(0.5),
    textAlign: 'left'
  }
}))

//
// Cleaners for raw settings:
//

const asBlockbookSetting = asObject({
  enableCustomServers: asOptional(asBoolean, false),
  blockbookServers: asArray(asString)
})

const asCustomServersSetting: Cleaner<CustomServersSetting> = asObject({
  enableCustomServers: asOptional(asBoolean, false),
  customServers: asArray(asString)
})

const asElectrumSetting = asObject({
  disableFetchingServers: asOptional(asBoolean, false),
  electrumServers: asArray(asString)
})

const wasBlockbookSetting = uncleaner(asBlockbookSetting)
const wasElectrumSetting = uncleaner(asElectrumSetting)

//
// Wrapped cleaners to produce the common format:
//

const asBlockbookServersSetting: Cleaner<CustomServersSetting> = asCodec(
  raw => {
    const clean = asBlockbookSetting(raw)
    return {
      enableCustomServers: clean.enableCustomServers,
      customServers: clean.blockbookServers
    }
  },
  clean =>
    wasBlockbookSetting({
      enableCustomServers: clean.enableCustomServers,
      blockbookServers: clean.customServers
    })
)

const asElectrumServersSetting: Cleaner<CustomServersSetting> = asCodec(
  raw => {
    const clean = asElectrumSetting(raw)
    return {
      enableCustomServers: clean.disableFetchingServers,
      customServers: clean.electrumServers
    }
  },
  clean =>
    wasElectrumSetting({
      disableFetchingServers: clean.enableCustomServers,
      electrumServers: clean.customServers
    })
)

//
// Individual settings sections:
//

export const MaybeBlockbookSetting = maybeCurrencySetting(
  CustomServersSettingComponent,
  asBlockbookServersSetting,
  lstrings.settings_blockbook
)

export const MaybeCustomServersSetting = maybeCurrencySetting(
  CustomServersSettingComponent,
  asCustomServersSetting,
  undefined
)

export const MaybeElectrumSetting = maybeCurrencySetting(
  CustomServersSettingComponent,
  asElectrumServersSetting,
  lstrings.settings_electrum
)
