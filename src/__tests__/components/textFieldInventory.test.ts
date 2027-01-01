import { describe, expect, it } from '@jest/globals'
import fs from 'fs'
import path from 'path'
import ts from 'typescript'

import { lstrings } from '../../locales/strings'
import { FORM_FIELD_DISPLAY_PROPS } from '../../types/FormTypes'

/**
 * Every text field in the app, by the keyboard it may ask for.
 *
 * On Android an ordinary keyboard can take dictation, suggest words, and learn
 * from what is typed, so a new field has to choose. A field on
 * `FilledTextInput` is protected unless it passes `allowDictation`.
 *
 * - `marked`: ordinary user text on `FilledTextInput` or `TextInputModal`,
 *   which passes `allowDictation`.
 * - `ordinary`: a caller of `SimpleTextInput`, which has the ordinary keyboard.
 * - `listModal`: a caller of `ListModal`, whose search has it too.
 * - `passThrough`: a field inside a shared component.
 * - `secret`: hidden, or asks for `visible-password` by name.
 * - `formField`: a caller of `GuiFormField`, which `fieldType` describes.
 * - `otherKeyboard`: always asks for some other keyboard, such as numbers.
 * - `protected`: anything else. This is the safe choice for a new field.
 * - `development`: screens no user can reach.
 *
 * Each entry is a file, the component it uses, and the field's text.
 */
const inventory: Record<Group, string[]> = {
  marked: [
    'components/modals/CategoryModal.tsx ModalFilledTextInput sub_category_label',
    'components/modals/GiftCardSearchModal.tsx ModalFilledTextInput search_gift_cards',
    'components/modals/LogsModal.tsx ModalFilledTextInput settings_modal_send_logs_label',
    'components/modals/WalletSettingsModal.tsx ModalFilledTextInput wallet_settings_wallet_name',
    'components/scenes/Fio/FioRequestConfirmationScene.tsx TextInputModal fio_confirm_request_memo',
    'components/scenes/ManageTokensScene.tsx FilledTextInput search_tokens',
    'components/scenes/TransactionDetailsScene.tsx TextInputModal transaction_details_notes_title',
    'components/themed/SendFromFioRows.tsx TextInputModal fio_sender_memo_placeholder',
    'testing/fixtures/TextInputsFixture.tsx FilledTextInput NOTES_PLACEHOLDER',
    'testing/fixtures/TextInputsFixture.tsx FilledTextInput NAME_PLACEHOLDER'
  ],
  ordinary: [
    'components/FioAddress/DomainListModal.tsx SimpleTextInput fio_domain_label',
    'components/modals/SurveyModal.tsx SimpleTextInput specify_placeholder',
    'components/modals/SurveyModal.tsx SimpleTextInput specify_placeholder',
    'components/modals/WalletListModal.tsx SimpleTextInput search_wallets',
    'components/scenes/CreateWalletSelectCryptoScene.tsx SimpleTextInput wallet_list_wallet_search',
    'components/scenes/DefaultFiatSettingScene.tsx SimpleTextInput fragment_wallets_addwallet_fiat_hint',
    'components/scenes/WalletRestoreScene.tsx SimpleTextInput search_wallets',
    'components/themed/SearchFooter.tsx SimpleTextInput placeholder'
  ],
  listModal: [
    'components/modals/CardListModal.tsx ListModal title',
    'components/modals/ContactListModal.tsx ListModal contactType',
    'components/modals/CountryListModal.tsx ListModal search_region',
    'components/modals/FiatListModal.tsx ListModal fragment_wallets_addwallet_fiat_hint',
    'components/modals/RadioListModal.tsx ListModal title',
    'components/modals/RecipientAssetListModal.tsx ListModal searchPlaceholder',
    'components/modals/StateProvinceListModal.tsx ListModal search_states',
    'components/modals/WalletListSortModal.tsx ListModal wallet_list_sort_title',
    'components/scenes/CreateWalletSelectCryptoScene.tsx ListModal select_wallet',
    'components/themed/WalletListCreateRow.tsx ListModal select_wallet'
  ],
  passThrough: [
    'components/modals/ListModal.tsx ModalFilledTextInput placeholder',
    'components/modals/TextInputModal.tsx ModalFilledTextInput inputLabel',
    'components/text/UnscaledTextInput.tsx TextInput',
    'components/themed/FilledTextInput.tsx FilledTextInput',
    'components/themed/FilledTextInput.tsx AnimatedTextInput',
    'components/themed/FlipInput2.tsx AnimatedTextInput',
    'components/themed/SimpleTextInput.tsx AnimatedTextInput placeholder',
    'plugins/gui/components/GuiFormField.tsx FilledTextInput label'
  ],
  secret: [
    'actions/AccountActions.tsx TextInputModal enter_your_password',
    'components/modals/PasswordReminderModal.tsx ModalFilledTextInput password',
    'components/scenes/CreateWalletImportScene.tsx FilledTextInput create_wallet_import_input_key_or_seed_prompt',
    'components/scenes/CreateWalletImportScene.tsx FilledTextInput fragment_required',
    'components/scenes/SendScene2.tsx UnscaledTextInput spending_limits_enter_pin'
  ],
  formField: [
    'components/scenes/RampKycFormScene.tsx GuiFormField form_field_title_first_name',
    'components/scenes/RampKycFormScene.tsx GuiFormField form_field_title_last_name',
    'components/scenes/RampKycFormScene.tsx GuiFormField form_field_title_email_address',
    'components/scenes/RampKycFormScene.tsx GuiFormField form_field_title_phone',
    'components/scenes/RampKycFormScene.tsx GuiFormField form_field_title_date_of_birth',
    'components/scenes/RampKycFormScene.tsx GuiFormField form_field_title_ssn',
    'components/scenes/RampKycFormScene.tsx GuiFormField form_field_title_address_line_1',
    'components/scenes/RampKycFormScene.tsx GuiFormField form_field_title_address_line_2',
    'components/scenes/RampKycFormScene.tsx GuiFormField form_field_title_address_city',
    'components/scenes/RampKycFormScene.tsx GuiFormField form_field_title_address_state_province_region',
    'components/scenes/RampKycFormScene.tsx GuiFormField form_field_title_address_zip_postal_code',
    'plugins/gui/scenes/AddressFormScene.tsx GuiFormField form_field_title_street_name',
    'plugins/gui/scenes/AddressFormScene.tsx GuiFormField form_field_title_apt_unit_number',
    'plugins/gui/scenes/AddressFormScene.tsx GuiFormField form_field_title_address_city',
    'plugins/gui/scenes/AddressFormScene.tsx GuiFormField form_field_title_address_state_province_region',
    'plugins/gui/scenes/AddressFormScene.tsx GuiFormField form_field_title_address_zip_postal_code',
    'plugins/gui/scenes/ContactFormScene.tsx GuiFormField form_field_title_first_name',
    'plugins/gui/scenes/ContactFormScene.tsx GuiFormField form_field_title_last_name',
    'plugins/gui/scenes/ContactFormScene.tsx GuiFormField form_field_title_email_address',
    'plugins/gui/scenes/SepaFormScene.tsx GuiFormField form_field_title_account_owner',
    'plugins/gui/scenes/SepaFormScene.tsx GuiFormField form_field_title_iban',
    'plugins/gui/scenes/SepaFormScene.tsx GuiFormField form_field_title_swift_bic'
  ],
  otherKeyboard: [
    'components/cards/FiatAmountInputCard.tsx TextInputModal title',
    'components/modals/OtpVerificationModal.tsx ModalFilledTextInput inputLabel',
    'components/scenes/ChangeMiningFeeScene.tsx FilledTextInput FEE_STRINGS[key] ?? key',
    'components/scenes/EditTokenScene.tsx FilledTextInput addtoken_denomination_input_text',
    // eslint-disable-next-line no-template-curly-in-string
    'components/scenes/GiftCardPurchaseScene.tsx FilledTextInput `${minVal} ${brand.currency} - ${maxVal} ${brand.currency}`',
    'components/scenes/RampBankFormScene.tsx FilledTextInput ramp_account_number_placeholder',
    'components/scenes/RampBankFormScene.tsx FilledTextInput ramp_routing_number_placeholder',
    'components/scenes/RampCreateScene.tsx FilledTextInput trade_create_amount_s',
    'components/scenes/RampCreateScene.tsx FilledTextInput cryptoAmountPlaceholder',
    "components/scenes/SendScene2.tsx TextInputModal destCurrencyCode ?? ''",
    'components/scenes/SpendingLimitsScene.tsx FilledTextInput spending_limits_tx_title',
    'components/scenes/TransactionDetailsScene.tsx TextInputModal defaultFiat',
    'components/scenes/inputs/DigitInput.tsx UnscaledTextInput',
    'plugins/gui/scenes/FiatPluginEnterAmountScene.tsx FilledTextInput label2',
    'plugins/gui/scenes/FiatPluginEnterAmountScene.tsx FilledTextInput label1',
    'plugins/gui/scenes/FiatPluginEnterAmountScene.tsx FilledTextInput label1',
    'plugins/gui/scenes/FiatPluginEnterAmountScene.tsx FilledTextInput label2'
  ],
  protected: [
    'components/modals/AddressModal.tsx ModalFilledTextInput fragment_send_address',
    'components/modals/ScanModal.tsx TextInputModal textModalHint',
    'components/scenes/CreateWalletAccountSetupScene.tsx FilledTextInput create_wallet_account_handle',
    'components/scenes/EditTokenScene.tsx FilledTextInput translateDescription(item.displayName)',
    'components/scenes/EditTokenScene.tsx FilledTextInput addtoken_currency_code_input_text',
    'components/scenes/EditTokenScene.tsx FilledTextInput addtoken_name_input_text',
    'components/scenes/Fio/FioAddressRegisterScene.tsx TextInputModal fio_address_register_form_field_label',
    'components/scenes/Fio/FioDomainRegisterScene.tsx TextInputModal fio_domain_label',
    'components/scenes/GuiPluginListScene.tsx TextInputModal plugin_url',
    'components/scenes/PromotionSettingsScene.tsx TextInputModal settings_promotion_add',
    'components/scenes/RampBankFormScene.tsx FilledTextInput ramp_account_nickname_placeholder',
    'components/scenes/RampBankFormScene.tsx FilledTextInput form_field_title_first_name',
    'components/scenes/RampBankFormScene.tsx FilledTextInput form_field_title_last_name',
    'components/scenes/RampBankFormScene.tsx FilledTextInput ramp_bank_name_placeholder',
    'components/scenes/SendScene2.tsx TextInputModal memo_destination_tag_label',
    'components/scenes/SendScene2.tsx TextInputModal memoTitle',
    'components/scenes/SettingsScene.tsx TextInputModal delete_account_title',
    'components/scenes/SignMessageScene.tsx FilledTextInput sign_message_address_input_placeholder',
    'components/scenes/SignMessageScene.tsx FilledTextInput sign_message_input_placeholder',
    'components/scenes/TransactionsExportScene.tsx TextInputModal export_transaction_bitwave_accountid_modal_input_label',
    'components/themed/MaybeCustomServersSetting.tsx TextInputModal settings_custom_node_url',
    'components/themed/MaybeMoneroUserSettings.tsx TextInputModal settings_custom_node_url',
    'components/themed/MaybeMoneroUserSettings.tsx TextInputModal settings_custom_node_url'
  ],
  development: [
    'components/scenes/DevTestScene.tsx TextInputModal Input Value',
    'components/scenes/DevTestScene.tsx TextInputModal Input Value',
    'components/scenes/DevTestScene.tsx ModalFilledTextInput Test big text',
    'components/scenes/DevTestScene.tsx ModalFilledTextInput Test big number',
    'components/scenes/DevTestScene.tsx ModalFilledTextInput Test FilledTextInput',
    'components/scenes/DevTestScene.tsx ModalFilledTextInput Test FilledTextInput',
    'components/scenes/DevTestScene.tsx ModalFilledTextInput Test FilledTextInput num',
    'components/scenes/DevTestScene.tsx ModalFilledTextInput Test FilledTextInput num',
    'components/scenes/DevTestScene.tsx ModalFilledTextInput Test FilledTextInput',
    'components/scenes/DevTestScene.tsx ModalFilledTextInput Test FilledTextInput Custom Error',
    'components/scenes/DevTestScene.tsx SimpleTextInput Crypto Amount',
    'components/scenes/DevTestScene.tsx SimpleTextInput Fiat Amount',
    'components/scenes/DevTestScene.tsx ModalFilledTextInput DeepLink',
    'components/scenes/ReviewTriggerTestScene.tsx UnscaledTextInput Enter deposit amount (USD)',
    'testing/fixtures/TextInputsFixture.tsx SimpleTextInput SEARCH_PLACEHOLDER',
    'testing/fixtures/TextInputsFixture.tsx FilledTextInput FORM_PLACEHOLDER',
    'testing/fixtures/TextInputsFixture.tsx FilledTextInput Amount',
    'testing/fixtures/TextInputsFixture.tsx FilledTextInput Short text',
    'testing/fixtures/TextInputsFixture.tsx FilledTextInput Hidden text',
    'testing/fixtures/TextInputsFixture.tsx SimpleTextInput SEARCH_PLACEHOLDER',
    'testing/fixtures/TextInputsFixture.tsx FilledTextInput FORM_PLACEHOLDER'
  ]
}

type Group =
  | 'marked'
  | 'ordinary'
  | 'listModal'
  | 'passThrough'
  | 'secret'
  | 'formField'
  | 'otherKeyboard'
  | 'protected'
  | 'development'

interface FieldUse {
  /** What the inventory lists: the file, the component and the text. */
  id: string
  component: string
  /** The source of each prop. A prop with no value is 'true'. */
  props: Map<string, string>
  spreads: boolean
}

const FIELD_COMPONENTS = new Set([
  'AnimatedTextInput',
  'FilledTextInput',
  'GuiFormField',
  'ListModal',
  'ModalFilledTextInput',
  'SimpleTextInput',
  'TextInput',
  'TextInputModal',
  'UnscaledTextInput'
])

/** The components that hand `allowDictation` on, or read it. */
const DICTATION_FILES = [
  'components/modals/ListModal.tsx',
  'components/modals/TextInputModal.tsx',
  'components/themed/FilledTextInput.tsx'
]

const LABEL_PROPS = ['title', 'message', 'inputLabel', 'label', 'placeholder']
const SECRET_WORDS =
  /password|passphrase|passcode|seed|mnemonic|(private|recovery)[ _]?(key|phrase)|social[ _]security|(^|[^a-z])(pin|ssn)([^a-z]|$)/i

const HELP =
  'Choose a group for it in textFieldInventory.test.ts. ' +
  '`protected` is the safe choice.'

/** Finds each text field a source file renders. */
function findFields(file: string, source: string): FieldUse[] {
  const root = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  )

  // What each local name really is, whatever the import calls it:
  const components = new Map<string, string>()
  const addName = (local: string, name: string): void => {
    if (FIELD_COMPONENTS.has(name)) components.set(local, name)
  }

  // Finds a field inside a wrapper like `styled(TextInput)(…)`, but not
  // inside a component, which renders its field as a tag:
  const followed = new Set<ts.Node>()
  const findWrapped = (node: ts.Node): string | undefined => {
    if (ts.isFunctionLike(node) || ts.isTypeNode(node)) return
    // This makes an element, and not a component:
    if (
      ts.isCallExpression(node) &&
      /(^|\.)createElement$/.test(node.expression.getText())
    ) {
      return
    }
    if (ts.isIdentifier(node)) {
      const name = components.get(node.text)
      if (name != null) followed.add(node)
      return name
    }
    return ts.forEachChild(node, findWrapped)
  }

  for (const statement of root.statements) {
    if (ts.isImportDeclaration(statement)) {
      const { importClause } = statement
      if (importClause?.name != null) {
        // A default import can have any name, but its file is the component's:
        const { moduleSpecifier } = statement
        const from = ts.isStringLiteral(moduleSpecifier)
          ? path.posix.basename(moduleSpecifier.text)
          : ''
        const { text } = importClause.name
        addName(text, FIELD_COMPONENTS.has(from) ? from : text)
      }
      const bindings = importClause?.namedBindings
      if (bindings == null || !ts.isNamedImports(bindings)) continue
      for (const { name, propertyName } of bindings.elements) {
        addName(name.text, (propertyName ?? name).text)
      }
    } else if (ts.isFunctionDeclaration(statement)) {
      if (statement.name != null) {
        addName(statement.name.text, statement.name.text)
      }
    } else if (ts.isVariableStatement(statement)) {
      for (const { initializer, name } of statement.declarationList
        .declarations) {
        if (!ts.isIdentifier(name)) continue
        addName(name.text, name.text)
        if (initializer == null || !ts.isCallExpression(initializer)) continue
        const wrapped = findWrapped(initializer)
        if (wrapped != null && !components.has(name.text)) {
          components.set(name.text, wrapped)
        }
      }
    }
  }

  const out: FieldUse[] = []
  const visit = (node: ts.Node): void => {
    // These only name a component, and render nothing:
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return
    if (ts.isInterfaceDeclaration(node)) return

    ts.forEachChild(node, visit)
    if (ts.isIdentifier(node) && !followed.has(node) && isOtherUse(node)) {
      const name = ts.isPropertyAccessExpression(node.parent)
        ? node.text
        : components.get(node.text) ?? ''
      if (FIELD_COMPONENTS.has(name)) {
        out.push({
          id: `${file} ${name} (not a tag)`,
          component: name,
          props: new Map(),
          spreads: false
        })
      }
    }
    if (!ts.isJsxOpeningElement(node) && !ts.isJsxSelfClosingElement(node)) {
      return
    }
    const { tagName } = node
    const component = ts.isPropertyAccessExpression(tagName)
      ? tagName.name.text
      : components.get(tagName.getText()) ?? tagName.getText()
    const isField =
      FIELD_COMPONENTS.has(component) &&
      (ts.isPropertyAccessExpression(tagName) ||
        components.has(tagName.getText()))

    const props = new Map<string, string>()
    let spreads = false
    for (const prop of node.attributes.properties) {
      if (ts.isJsxSpreadAttribute(prop)) {
        spreads = true
        continue
      }
      const { initializer } = prop
      const value =
        initializer != null && ts.isJsxExpression(initializer)
          ? initializer.expression
          : initializer
      props.set(prop.name.getText(), value?.getText() ?? 'true')
    }
    // Only a field understands this prop, so the tag must lead to one:
    if (!isField && !props.has('allowDictation')) return
    out.push({
      id: `${file} ${component} ${describeText(props)}`.trim(),
      component,
      props,
      spreads
    })
  }
  visit(root)
  return out
}

/**
 * True if a component's name stands where it could reach the screen by some way
 * other than its own tag, such as `big ? FilledTextInput : SimpleTextInput`.
 */
function isOtherUse(node: ts.Identifier): boolean {
  const { parent } = node
  if (
    ts.isJsxOpeningElement(parent) ||
    ts.isJsxSelfClosingElement(parent) ||
    ts.isJsxClosingElement(parent) ||
    ts.isJsxAttribute(parent)
  ) {
    return false
  }
  if (ts.isPropertyAccessExpression(parent)) {
    // The `Fields.FilledTextInput` of a tag:
    return parent.name !== node || isOtherUse(parent as any)
  }
  // The name of something, and not a use of it:
  const { name, propertyName } = parent as {
    name?: ts.Node
    propertyName?: ts.Node
  }
  if (ts.isShorthandPropertyAssignment(parent)) return true
  if (ts.isExportSpecifier(parent)) return propertyName === node
  return name !== node && propertyName !== node
}

/** Picks the text that tells a field from its neighbours. */
function describeText(props: Map<string, string>): string {
  for (const name of ['placeholder', 'label', 'inputLabel', 'title']) {
    const text = props.get(name)
    if (text == null) continue
    const key = /lstrings\.(\w+)/.exec(text)?.[1]
    return key ?? text.replace(/^(['"])(.*)\1$/, '$2')
  }
  return ''
}

/** True if the text around a field asks for a secret. */
function namesSecret(props: Map<string, string>): boolean {
  const strings: Record<string, unknown> = { ...lstrings }
  return LABEL_PROPS.some(name => {
    const text = props.get(name) ?? ''
    const shown = [...text.matchAll(/lstrings\.(\w+)/g)].map(([, key]) =>
      String(strings[key])
    )
    return [text, ...shown].some(part => SECRET_WORDS.test(part))
  })
}

/** Says how a field breaks the rule of its group, if it does. */
function checkRule(group: Group, use: FieldUse): string | undefined {
  const { component, id, props, spreads } = use
  const file = id.split(' ')[0]
  const keyboardType = props.get('keyboardType')
  const secureTextEntry = props.get('secureTextEntry') ?? 'false'
  const isHidden = secureTextEntry !== 'false'

  if (!FIELD_COMPONENTS.has(component)) return 'must be a known field'
  if (group === 'passThrough') {
    return props.has('allowDictation') && !DICTATION_FILES.includes(file)
      ? 'must not pass `allowDictation`'
      : undefined
  }

  if (spreads) return 'must not spread props, which hides what it asks for'
  if (group !== 'marked' && props.has('allowDictation')) {
    return 'must not pass `allowDictation`'
  }
  if (
    (group === 'marked' || group === 'listModal' || group === 'ordinary') &&
    namesSecret(props) &&
    !(group === 'ordinary' && isHidden)
  ) {
    return 'asks for a secret, so it must not get the ordinary keyboard'
  }

  switch (group) {
    case 'development':
      return
    case 'marked':
      if (props.get('allowDictation') !== 'true') {
        return 'must pass `allowDictation`'
      }
      if (isHidden || keyboardType != null) {
        return 'must not hide its text or choose a keyboard'
      }
      return
    case 'ordinary':
      if (component !== 'SimpleTextInput') return 'must be a `SimpleTextInput`'
      return
    case 'listModal':
      if (component !== 'ListModal') return 'must be a `ListModal`'
      if (isHidden || keyboardType != null) {
        return 'must not hide its text or choose a keyboard'
      }
      return
    case 'secret':
      if (!isHidden && keyboardType?.includes('visible-password') !== true) {
        return 'must pass `secureTextEntry` or ask for `visible-password`'
      }
      return
    case 'formField': {
      if (component !== 'GuiFormField') return 'must be a `GuiFormField`'
      const fieldType = props.get('fieldType')?.replace(/['"]/g, '') ?? 'text'
      if (!(fieldType in FORM_FIELD_DISPLAY_PROPS)) {
        return 'must have a known `fieldType`'
      }
      return
    }
    case 'otherKeyboard':
      if (
        keyboardType == null ||
        !/^['"][\w-]+['"]$/.test(keyboardType) ||
        keyboardType.includes('default')
      ) {
        return 'must always ask for one keyboard, and not the default one'
      }
      return
    case 'protected':
      if (
        component !== 'FilledTextInput' &&
        component !== 'ModalFilledTextInput' &&
        component !== 'TextInputModal'
      ) {
        return 'must be built on `FilledTextInput`'
      }
  }
}

/** Compares the fields in the app with the list. */
function checkInventory(
  uses: FieldUse[],
  list: Partial<Record<Group, string[]>>
): string[] {
  const problems: string[] = []
  const unmatched = [...uses]
  for (const group of Object.keys(list) as Group[]) {
    for (const id of list[group] ?? []) {
      const index = unmatched.findIndex(use => use.id === id)
      if (index < 0) {
        problems.push(`${id}: listed in \`${group}\`, but it is gone`)
        continue
      }
      const [use] = unmatched.splice(index, 1)
      const problem = checkRule(group, use)
      if (problem != null) problems.push(`${id}: \`${group}\` ${problem}`)
    }
  }
  for (const { id } of unmatched) problems.push(`${id}: not listed. ${HELP}`)
  return problems
}

/** Reads every field in the app. */
function readApp(): FieldUse[] {
  const src = path.join(__dirname, '../..')
  return fs
    .readdirSync(src, { encoding: 'utf8', recursive: true })
    .map(file => file.split(path.sep).join('/'))
    .filter(file => file.endsWith('.tsx') && !file.startsWith('__tests__/'))
    .sort()
    .flatMap(file =>
      findFields(file, fs.readFileSync(path.join(src, file), 'utf8'))
    )
}

describe('text field inventory', () => {
  it('lists every text field, in a group whose rule it follows', () => {
    expect(checkInventory(readApp(), inventory)).toEqual([])
  })

  it('gives no form field dictation, and hides the SSN', () => {
    for (const { textInputProps } of Object.values(FORM_FIELD_DISPLAY_PROPS)) {
      expect(textInputProps).not.toHaveProperty('allowDictation')
    }
    expect(FORM_FIELD_DISPLAY_PROPS.ssn.textInputProps?.secureTextEntry).toBe(
      true
    )
  })
})

describe('text field inventory checks', () => {
  /** Checks one made-up field, listed in one group. */
  const check = (group: Group, tag: string, file = 'a.tsx'): string[] => {
    const uses = findFields(
      file,
      `import { FilledTextInput, GuiFormField, ListModal, SimpleTextInput, TextInputModal } from './fields'
      const a = ${tag}`
    )
    expect(uses).toHaveLength(1)
    return checkInventory(uses, { [group]: [uses[0].id] })
  }

  it('fails when a field is not listed', () => {
    const uses = findFields(
      'a.tsx',
      `import { FilledTextInput } from './fields'
      const a = <FilledTextInput placeholder="New" />`
    )
    expect(checkInventory(uses, {})).toEqual([
      `a.tsx FilledTextInput New: not listed. ${HELP}`
    ])
  })

  it('fails when a listed field is gone', () => {
    expect(
      checkInventory([], { protected: ['a.tsx FilledTextInput Old'] })
    ).toEqual([
      'a.tsx FilledTextInput Old: listed in `protected`, but it is gone'
    ])
  })

  it('counts each of two fields that look the same', () => {
    const uses = findFields(
      'a.tsx',
      `import { FilledTextInput } from './fields'
      const a = [<FilledTextInput />, <FilledTextInput></FilledTextInput>]`
    )
    expect(uses).toHaveLength(2)
    expect(
      checkInventory(uses, { protected: ['a.tsx FilledTextInput'] })
    ).toHaveLength(1)
  })

  it.each([
    [
      'a renamed import',
      `import { FilledTextInput as LoginField } from 'login'
      const a = <LoginField />`
    ],
    [
      'a default import',
      `import FilledTextInput from './field'
      const a = <FilledTextInput />`
    ],
    [
      'a whole module',
      `import * as Fields from './fields'
      const a = <Fields.FilledTextInput />`
    ],
    [
      'a wrapped field',
      `import { FilledTextInput } from './fields'
      const Styled = styled(FilledTextInput)(() => ({}))
      const a = <Styled />`
    ],
    [
      'a field its own file declares',
      `const FilledTextInput = () => null
      const a = <FilledTextInput />`
    ],
    [
      'a function its own file declares',
      `function FilledTextInput() { return null }
      const a = <FilledTextInput />`
    ],
    [
      'a default import under another name',
      `import Field from './themed/FilledTextInput'
      const a = <Field />`
    ],
    [
      'a field chosen by a condition',
      `import { FilledTextInput } from './fields'
      const Field = big ? FilledTextInput : Other
      const a = <Field />`
    ],
    [
      'a plain alias',
      `import { FilledTextInput } from './fields'
      const Field = FilledTextInput
      const a = <Field />`
    ],
    [
      'an alias of a part of a module',
      `import * as Fields from './fields'
      const Field = Fields.FilledTextInput
      const a = <Field />`
    ],
    [
      'a wrapper made inside a component',
      `import { FilledTextInput } from './fields'
      const Scene = () => {
        const Field = styled(FilledTextInput)(() => ({}))
        return <Field />
      }`
    ],
    [
      'an element made without a tag',
      `import { FilledTextInput } from './fields'
      const a = React.createElement(FilledTextInput)`
    ],
    [
      'a field put in an object',
      `import { FilledTextInput } from './fields'
      const fields = { FilledTextInput }`
    ],
    [
      'a field exported under another name',
      `import { FilledTextInput } from './fields'
      export { FilledTextInput as Field }`
    ]
  ])('finds %s', (name, source) => {
    expect(findFields('a.tsx', source).map(use => use.component)).toEqual([
      'FilledTextInput'
    ])
  })

  it('leaves other components, and a name that renders nothing, alone', () => {
    expect(
      findFields(
        'a.tsx',
        `import { EdgeText } from './text'
        import { FilledTextInput } from './fields'
        type Props = React.ComponentProps<typeof FilledTextInput>
        interface Refs { field: FilledTextInput }
        const names = { FilledTextInput: 1 }
        export { FilledTextInput }
        const a = <EdgeText />`
      )
    ).toEqual([])
  })

  it('refuses dictation on a component it does not know', () => {
    const uses = findFields('a.tsx', 'const a = <NotesField allowDictation />')
    expect(checkInventory(uses, {})).toEqual([
      `a.tsx NotesField: not listed. ${HELP}`
    ])
    for (const group of ['marked', 'passThrough'] as const) {
      expect(checkInventory(uses, { [group]: [uses[0].id] })).toEqual([
        expect.stringContaining('must be a known field')
      ])
    }
  })

  it.each<[Group, string]>([
    ['marked', '<FilledTextInput allowDictation autoCorrect />'],
    ['marked', '<TextInputModal allowDictation={true} title="Notes" />'],
    ['ordinary', '<SimpleTextInput placeholder={lstrings.search_wallets} />'],
    ['ordinary', '<SimpleTextInput placeholder="PIN" secureTextEntry />'],
    ['listModal', '<ListModal title="Pick" textInput={false} />'],
    ['passThrough', '<FilledTextInput {...props} />'],
    ['secret', '<TextInputModal title="Password" secureTextEntry />'],
    [
      'secret',
      `<FilledTextInput keyboardType={isIos ? 'default' : 'visible-password'} />`
    ],
    ['formField', '<GuiFormField fieldType="ssn" />'],
    ['otherKeyboard', '<FilledTextInput keyboardType="numeric" />'],
    [
      'protected',
      `<FilledTextInput keyboardType={isNumber ? 'numeric' : 'default'} />`
    ],
    ['development', '<SimpleTextInput />']
  ])('accepts in `%s`: %s', (group, tag) => {
    expect(check(group, tag)).toEqual([])
  })

  it.each<[Group, string, string]>([
    ['marked', '<FilledTextInput />', 'must pass'],
    ['marked', '<FilledTextInput allowDictation={false} />', 'must pass'],
    ['marked', '<FilledTextInput allowDictation secureTextEntry />', 'hide'],
    [
      'marked',
      '<FilledTextInput allowDictation title={lstrings.password} />',
      'a secret'
    ],
    [
      'marked',
      '<FilledTextInput allowDictation placeholder="Private key" />',
      'a secret'
    ],
    [
      'marked',
      '<TextInputModal allowDictation inputLabel={lstrings.spending_limits_enter_pin} />',
      'a secret'
    ],
    [
      'marked',
      '<TextInputModal allowDictation message="Enter your seed phrase" />',
      'a secret'
    ],
    [
      'marked',
      '<FilledTextInput allowDictation placeholder="Recovery phrase" />',
      'a secret'
    ],
    [
      'marked',
      '<FilledTextInput allowDictation label="Social Security Number" />',
      'a secret'
    ],
    ['marked', '<FilledTextInput allowDictation {...props} />', 'spread'],
    ['ordinary', '<SimpleTextInput placeholder="Seed" />', 'a secret'],
    [
      'ordinary',
      '<SimpleTextInput placeholder="PIN" secureTextEntry={false} />',
      'a secret'
    ],
    ['ordinary', '<FilledTextInput />', 'must be a'],
    ['listModal', '<ListModal title="Passphrase" />', 'a secret'],
    ['listModal', '<ListModal allowDictation />', 'must not pass'],
    ['listModal', '<ListModal keyboardType="numeric" />', 'choose a keyboard'],
    ['listModal', '<FilledTextInput />', 'must be a'],
    ['passThrough', '<FilledTextInput allowDictation />', 'must not pass'],
    ['secret', '<FilledTextInput />', 'secureTextEntry'],
    ['secret', '<FilledTextInput keyboardType="default" />', 'secureTextEntry'],
    ['formField', '<GuiFormField fieldType="other" />', 'known'],
    ['formField', '<FilledTextInput />', 'must be a'],
    ['otherKeyboard', '<FilledTextInput />', 'one keyboard'],
    ['otherKeyboard', '<FilledTextInput keyboardType="default" />', 'one'],
    ['otherKeyboard', '<FilledTextInput keyboardType={type} />', 'one'],
    ['protected', '<FilledTextInput allowDictation />', 'must not pass'],
    ['protected', '<SimpleTextInput />', 'must be built on'],
    ['development', '<FilledTextInput allowDictation />', 'must not pass']
  ])('refuses in `%s`: %s', (group, tag, problem) => {
    expect(check(group, tag)).toEqual([expect.stringContaining(problem)])
  })

  it('lets only the shared fields hand dictation on', () => {
    const tag = '<FilledTextInput allowDictation={allowDictation} {...props} />'
    expect(check('passThrough', tag, DICTATION_FILES[0])).toEqual([])
    expect(check('passThrough', tag)).toHaveLength(1)
  })
})
