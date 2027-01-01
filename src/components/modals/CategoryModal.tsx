import * as React from 'react'
import { type ListRenderItem, View } from 'react-native'
import type { AirshipBridge } from 'react-native-airship'
import { FlatList } from 'react-native-gesture-handler'

import {
  displayCategories,
  formatCategory,
  getSubcategories,
  setNewSubcategory
} from '../../actions/CategoriesActions'
import { SCROLL_INDICATOR_INSET_FIX } from '../../constants/constantSettings'
import { useAsyncEffect } from '../../hooks/useAsyncEffect'
import { useHandler } from '../../hooks/useHandler'
import { lstrings } from '../../locales/strings'
import { useDispatch, useSelector } from '../../types/reactRedux'
import { scale } from '../../util/scaling'
import {
  type Category,
  joinCategory,
  splitCategory
} from '../../util/txDisplay'
import { MinimalButton } from '../buttons/MinimalButton'
import { EdgeTouchableOpacity } from '../common/EdgeTouchableOpacity'
import { showError } from '../services/AirshipInstance'
import { cacheStyles, type Theme, useTheme } from '../services/ThemeContext'
import { DividerLine } from '../themed/DividerLine'
import { EdgeText } from '../themed/EdgeText'
import { ModalFilledTextInput } from '../themed/FilledTextInput'
import { ModalFooter } from '../themed/ModalParts'
import { EdgeModal } from './EdgeModal'

interface Props {
  bridge: AirshipBridge<string | undefined>
  initialCategory: string
}

interface CategoryRow {
  display: string // As localized for display, like 'Ingreso: Regalo'
  raw: string // As saved on disk, like 'Income:Regalo'
  new: boolean // To show the + icon
  selected: boolean // True if the main category is selected
}

/**
 * Allows the user to select a transaction category.
 * Returns a joined category string, such as "Expense:Food"
 */
export const CategoryModal: React.FC<Props> = props => {
  const { bridge, initialCategory } = props
  const dispatch = useDispatch()
  const theme = useTheme()
  const styles = getStyle(theme)

  // We split the state into category and subcategory internally:
  const split = splitCategory(initialCategory)
  const [category, setCategory] = React.useState(split.category)
  const [text, setText] = React.useState(split.subcategory)

  const categories = useSelector(state => state.ui.subcategories)
  // Read at render time, not at module load: `applyLocale` mutates
  // `lstrings` in place, so a module-scope capture of these four names is
  // right only if the locale boot happened to run first. All four, because
  // the button row below shows all four; everything on a per-row path uses
  // `categoryName` instead.
  const categoryNames = displayCategories()

  const savedNames = React.useMemo(() => {
    const out = new Map<string, string>()
    for (const raw of categories) {
      const name = simplifyCategory(raw)
      if (!out.has(name)) out.set(name, raw)
    }
    return out
  }, [categories])

  /**
   * What to save for the text under this main category. Keyboards add capitals
   * and a space of their own, which must not make a second category that looks
   * the same. What was there before stays as it is, unless it is edited.
   */
  const pickCategory = React.useCallback(
    (category: Category): string => {
      const initial = splitCategory(initialCategory)
      if (category === initial.category && text === initial.subcategory) {
        return joinCategory(initial)
      }
      const typed = joinCategory({ category, subcategory: text.trim() })
      if (categories.includes(typed)) return typed

      const saved = savedNames.get(simplifyCategory(typed))
      if (saved == null) return typed

      // Someone who edits the capitals of this very category means to:
      const isRecased =
        simplifyCategory(typed) === simplifyCategory(joinCategory(initial)) &&
        text.trim() !== initial.subcategory.trim()
      return isRecased ? typed : saved
    },
    [categories, initialCategory, savedNames, text]
  )

  // Load the categories from disk:
  useAsyncEffect(
    async () => {
      await dispatch(getSubcategories())
    },
    [dispatch],
    'categoryModal'
  )

  const sortedCategories = React.useMemo(() => {
    // Transform the raw categories into row objects:
    const rows = categories.map(raw => {
      const split = splitCategory(raw)
      return {
        display: formatCategory(split),
        raw,
        new: false,
        selected: split.category === category
      }
    })

    // If the user has entered text, append the text to each main category:
    if (text.trim() !== '') {
      for (const mainCategory of categoryOrder) {
        const raw = pickCategory(mainCategory)
        if (categories.includes(raw)) continue
        const split = splitCategory(raw)
        rows.push({
          display: formatCategory(split),
          raw,
          new: true,
          selected: split.category === category
        })
      }
    }

    // Filter and sort this new list:
    // The `toLocaleLowerCase` method fails for blank strings on Android:
    const search = text.trim()
    const target = search === '' ? '' : search.toLocaleLowerCase()
    return rows
      .filter(row => row.display.toLocaleLowerCase().includes(target))
      .sort((a, b) => {
        if (a.new && !b.new) return 1
        if (!a.new && b.new) return -1
        if (a.selected && !b.selected) return -1
        if (!a.selected && b.selected) return 1
        return a.display.localeCompare(b.display)
      })
  }, [categories, category, pickCategory, text])

  const handleCancel = useHandler(() => {
    bridge.resolve(undefined)
  })

  const handleCategoryUpdate = async (fullCategory: string): Promise<void> => {
    if (!categories.includes(fullCategory)) {
      await dispatch(setNewSubcategory(fullCategory))
    }
    bridge.resolve(fullCategory)
  }

  const handleSubmit = useHandler(() => {
    handleCategoryUpdate(pickCategory(category)).catch((error: unknown) => {
      showError(error)
    })
  })

  const keyExtractor = useHandler((row: CategoryRow) => row.raw)

  const renderRow: ListRenderItem<CategoryRow> = useHandler(({ item }) => (
    <EdgeTouchableOpacity
      delayPressIn={60}
      style={styles.rowContainer}
      onPress={async () => {
        await handleCategoryUpdate(item.raw)
      }}
    >
      <View style={styles.rowContent}>
        <View style={styles.rowCategoryTextWrap}>
          <EdgeText style={styles.rowCategoryText}>{item.display}</EdgeText>
        </View>
        {item.new ? (
          <View style={styles.rowPlusWrap}>
            <EdgeText style={styles.rowPlus}>+</EdgeText>
          </View>
        ) : null}
      </View>
      <DividerLine marginRem={[0, 0]} />
    </EdgeTouchableOpacity>
  ))

  return (
    <EdgeModal
      bridge={bridge}
      onCancel={handleCancel}
      title={lstrings.category_modal_title}
    >
      <View style={styles.inputCategoryRow}>
        {categoryOrder.map(item => (
          <MinimalButton
            key={item}
            highlighted={category === item}
            label={categoryNames[item]}
            onPress={() => {
              setCategory(item)
            }}
          />
        ))}
      </View>
      <ModalFilledTextInput
        allowDictation
        autoFocus
        returnKeyType="done"
        autoCapitalize="words"
        placeholder={lstrings.sub_category_label}
        onChangeText={setText}
        onSubmitEditing={handleSubmit}
        value={text}
      />
      <View style={styles.categoryListContainer}>
        <FlatList
          contentContainerStyle={styles.scrollPadding}
          data={sortedCategories}
          // estimatedItemSize={theme.rem(3)}
          keyboardShouldPersistTaps="handled"
          keyExtractor={keyExtractor}
          renderItem={renderRow}
          scrollIndicatorInsets={SCROLL_INDICATOR_INSET_FIX}
        />
      </View>
    </EdgeModal>
  )
}

/** The same for two categories that differ in capitals or outer spaces. */
const simplifyCategory = (raw: string): string => {
  const { category, subcategory } = splitCategory(raw)
  const name = subcategory.trim()
  // The `toLocaleLowerCase` method fails for blank strings on Android:
  return `${category}:${name === '' ? '' : name.toLocaleLowerCase()}`
}

// This is the order we display the categories in:
const categoryOrder: Category[] = ['income', 'expense', 'transfer', 'exchange']

const getStyle = cacheStyles((theme: Theme) => ({
  inputCategoryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    margin: theme.rem(0.5)
  },
  categoryListContainer: {
    flex: 1
  },
  rowContainer: {
    flex: 1,
    height: theme.rem(3.1),
    paddingLeft: theme.rem(0.6)
  },
  rowContent: {
    flex: 1,
    flexDirection: 'row',
    paddingRight: scale(20),
    justifyContent: 'space-between'
  },
  rowCategoryTextWrap: {
    flex: 1,
    justifyContent: 'center',
    marginRight: scale(5)
  },
  rowCategoryText: {
    fontSize: theme.rem(0.95)
  },
  rowPlusWrap: {
    justifyContent: 'center'
  },
  rowPlus: {
    fontSize: theme.rem(0.95)
  },
  scrollPadding: {
    paddingBottom: theme.rem(ModalFooter.bottomRem)
  }
}))
