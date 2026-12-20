/**
 * The step rules: a spec or a rig may not pass by sleeping, by tapping fixed
 * coordinates, or by handing a value over through the phone's clipboard.
 * They read the syntax tree, since a line of text tells neither a loop from
 * what bounds it nor a literal from a value read off the screen.
 *
 * Each file is read alone: an imported name is followed to its module's name
 * and no further. So what a spec could not see is refused where it is
 * written, as an exported wait, an exported fixed point, or a tap at a
 * function's own parameters.
 *
 * They catch honest mistakes and are no barrier to a way around them:
 * `e2e/README.md`, The lint, names the shapes they do not see.
 */
import { posix, sep } from 'node:path'

import { COMMANDS } from '@edge.app/mason-types/testing'
import ts from 'typescript'

import type { LintViolation } from './lint'

/** Every command a device has a method for. */
const COMMAND_NAMES = new Set(Object.keys(COMMANDS))
/** Mason's commands that carry a value through the phone's clipboard. */
const CLIPBOARD = new Set(['setClipboard', 'copyTextFrom', 'pasteText'])
/** Mason's commands that take steps, which no rule here would read. */
const NESTED = new Set(['repeat', 'retry', 'runFlow'])
/** Mason's commands that take a point by itself, as `pointerDown('1, 2')`. */
const POINT_COMMANDS = new Set(
  Object.values(COMMANDS)
    .filter(({ scalar }) => scalar === 'point')
    .map(({ name }) => name as string)
)
/** The one command that scrolls at a point and presses nothing. */
const POINT_EXEMPT = 'scrollAt'

/** The timers that Node and the global object have. */
const TIMERS = new Set(['setTimeout', 'setInterval'])
/** The app's own waits, under `src/`, beside everything in `src/util/sleep`. */
const APP_WAITS = new Set(['sleep', 'snooze'])
const APP_SLEEP_MODULE = 'src/util/sleep'

/**
 * Names that say a function is a wait: its own, or that of its first
 * parameter, the time. Its type must be a wait's as well.
 */
const WAIT_NAME = /sleep|snooze|wait|pause|delay/i
const TIME_NAME = /^(?:ms|millis\w*|s|secs?|seconds|delay\w*|duration\w*)$/i

type Fn =
  | ts.ArrowFunction
  | ts.FunctionDeclaration
  | ts.FunctionExpression
  | ts.MethodDeclaration
type Access = ts.ElementAccessExpression | ts.PropertyAccessExpression
type Loop = ts.IterationStatement

/** One file, its names resolved within it. */
interface Source {
  /** Relative to the `e2e` directory. */
  file: string
  root: ts.SourceFile
  checker: ts.TypeChecker
  /** Whether an expression is a wait, once asked. */
  waiters: Map<ts.Node, boolean>
  /** The questions being answered, by what is asked of which node. */
  asking: Set<string>
  /** Each call of a function this file declares. */
  calls: Map<Fn, ts.CallExpression[]>
  /** Each `=` to a variable this file declares. */
  assigned: Map<ts.Declaration, ts.Expression[]>
}

/** A wait and a loop it is in, when the question is whether that loop polls. */
interface Poll extends Source {
  loop: Loop
  wait: ts.Node
}

// ---------------------------------------------------------------------
// Reading the tree
// ---------------------------------------------------------------------

/**
 * Answers a question about a node, or `unknown` when it is already being
 * asked: a name can be declared through itself, and a function can call
 * itself, and either would be followed for ever.
 */
function once<T>(
  src: Source,
  question: string,
  node: ts.Node,
  unknown: T,
  answer: () => T
): T {
  const key = `${question} ${node.kind} ${node.pos} ${node.end}`
  if (src.asking.has(key)) return unknown
  src.asking.add(key)
  try {
    return answer()
  } finally {
    src.asking.delete(key)
  }
}

function isFn(node: ts.Node | undefined): node is Fn {
  return (
    node != null &&
    (ts.isArrowFunction(node) ||
      ts.isFunctionDeclaration(node) ||
      ts.isFunctionExpression(node) ||
      ts.isMethodDeclaration(node))
  )
}

const isAccess = (node: ts.Node): node is Access =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)

const isMember = (node: ts.Node, pattern: RegExp): node is Access =>
  ts.isPropertyAccessExpression(node) && pattern.test(node.name.text)

const isLoop = (node: ts.Node): node is Loop =>
  ts.isIterationStatement(node, false)

/** Syntax around an expression that changes no value. */
function isCover(
  node: ts.Node
): node is
  | ts.AsExpression
  | ts.NonNullExpression
  | ts.ParenthesizedExpression
  | ts.SatisfiesExpression {
  return (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
}

function bare<T extends ts.Node>(node: T): T | ts.Expression {
  let out: T | ts.Expression = node
  while (isCover(out)) out = out.expression
  return out
}

/** The two values a conditional, `a ?? b`, `a || b` or `a && b` is one of. */
function sidesOf(node: ts.Node): ts.Expression[] | undefined {
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse]
  return ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
    ? [node.left, node.right]
    : undefined
}

/** An expression without its `await` or `void` either. */
function awaited(node: ts.Expression): ts.Expression {
  let out = bare(node)
  while (ts.isAwaitExpression(out) || ts.isVoidExpression(out)) {
    out = bare(out.expression)
  }
  return out
}

/** The expression that is all a function does, if it does only one thing. */
function onlyExpression(fn: Fn): ts.Expression | undefined {
  const { body } = fn
  if (body == null) return
  if (!ts.isBlock(body)) return body
  const [only, ...rest] = body.statements
  if (only == null || rest.length > 0) return
  if (ts.isExpressionStatement(only) || ts.isReturnStatement(only)) {
    return only.expression
  }
}

/** The function a node is in. */
function functionOf(node: ts.Node): ts.Node | undefined {
  return ts.findAncestor(node.parent, ts.isFunctionLike)
}

/**
 * Where a name, or the member an access reads, is declared in this file. An
 * index the access works out, as in `KEYS[i]`, does not say which member it is.
 */
function declarationOf(src: Source, node: ts.Node): ts.Declaration | undefined {
  const { checker } = src
  if (
    ts.isElementAccessExpression(node) &&
    !ts.isStringLiteralLike(node.argumentExpression) &&
    !ts.isNumericLiteral(node.argumentExpression)
  ) {
    return
  }
  const name = ts.isPropertyAccessExpression(node)
    ? node.name
    : ts.isElementAccessExpression(node)
    ? node.argumentExpression
    : node
  const symbol = ts.isShorthandPropertyAssignment(name.parent)
    ? checker.getShorthandAssignmentValueSymbol(name.parent)
    : ts.isExportSpecifier(name.parent)
    ? checker.getExportSpecifierLocalTargetSymbol(name.parent)
    : checker.getSymbolAtLocation(name)
  return symbol?.declarations?.[0]
}

/**
 * Each value the file gives a variable or a field, where it is declared and
 * later. One that a `for…of` sets is given the list. A parameter and a
 * destructured name are given theirs elsewhere, so they have none here.
 */
function valuesOf(
  src: Source,
  decl: ts.Declaration | undefined
): ts.Expression[] {
  if (decl == null) return []
  if (ts.isShorthandPropertyAssignment(decl)) return [decl.name]
  if (
    !ts.isVariableDeclaration(decl) &&
    !ts.isPropertyAssignment(decl) &&
    !ts.isPropertyDeclaration(decl)
  ) {
    return []
  }
  const { parent: list } = decl
  const own =
    ts.isVariableDeclarationList(list) && ts.isForOfStatement(list.parent)
      ? list.parent.expression
      : decl.initializer
  const later = src.assigned.get(decl) ?? []
  return own == null ? later : [...later, own]
}

/** What the constant a name stands for was given. */
function constantValue(src: Source, node: ts.Node): ts.Expression | undefined {
  const found = ts.isIdentifier(node) ? declarationOf(src, node) : undefined
  return found != null &&
    ts.isVariableDeclaration(found) &&
    (ts.getCombinedNodeFlags(found) & ts.NodeFlags.Const) !== 0
    ? found.initializer
    : undefined
}

/** A string literal, or a constant that holds one. */
function constantString(src: Source, raw: ts.Node): string | undefined {
  const node = bare(raw)
  if (ts.isStringLiteralLike(node)) return node.text
  const value = constantValue(src, node)
  if (value == null) return
  return once(src, 'string', value, undefined, () => constantString(src, value))
}

/** A number literal, or a constant that holds one. */
function constantNumber(src: Source, raw: ts.Expression): number | undefined {
  const node = bare(raw)
  if (ts.isNumericLiteral(node)) return Number(node.text)
  if (
    ts.isPrefixUnaryExpression(node) &&
    node.operator === ts.SyntaxKind.MinusToken
  ) {
    const positive = constantNumber(src, node.operand)
    return positive == null ? undefined : -positive
  }
  const value = constantValue(src, node)
  if (value == null) return
  return once(src, 'number', value, undefined, () => constantNumber(src, value))
}

/** The member an access reads, when the file says which. */
function accessName(src: Source, node: Access): string | undefined {
  return ts.isPropertyAccessExpression(node)
    ? node.name.text
    : constantString(src, node.argumentExpression)
}

/** The member a destructuring takes. */
function boundName(
  src: Source,
  element: ts.BindingElement
): string | undefined {
  const name = element.propertyName ?? element.name
  if (ts.isComputedPropertyName(name)) {
    return constantString(src, name.expression)
  }
  return ts.isIdentifier(name) || ts.isStringLiteral(name)
    ? name.text
    : undefined
}

/** The declaration of the member a destructuring takes, when the file has it. */
function boundMember(
  src: Source,
  element: ts.BindingElement
): ts.Declaration | undefined {
  const name = boundName(src, element)
  const type = src.checker.getTypeAtLocation(element.parent)
  const member =
    name == null ? undefined : type.getProperty(name)?.declarations?.[0]
  return member === element ? undefined : member
}

/** What a destructuring takes from: a variable's value or a parameter. */
function patternRoot(
  element: ts.BindingElement
): ts.ParameterDeclaration | ts.VariableDeclaration {
  const owner = element.parent.parent
  return ts.isBindingElement(owner) ? patternRoot(owner) : owner
}

/** The function of this file that a call runs, when it names one. */
function calledFunction(
  src: Source,
  call: ts.CallExpression | ts.NewExpression
): Fn | undefined {
  const callee = bare(call.expression)
  if (isFn(callee)) return callee
  const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee
  if (!ts.isIdentifier(name)) return
  const found = declarationOf(src, name)
  if (isFn(found)) return found
  if (
    found != null &&
    (ts.isVariableDeclaration(found) || ts.isPropertyAssignment(found)) &&
    found.initializer != null
  ) {
    const value = bare(found.initializer)
    if (isFn(value)) return value
  }
}

// ---------------------------------------------------------------------
// What is a wait
// ---------------------------------------------------------------------

/** Whether a module's export is a wait: Node's, or one of the app's own. */
function importedWait(src: Source, module: string, name: string): boolean {
  const plain = module.replace(/^node:/, '')
  if (plain === 'timers/promises') return true
  if (plain === 'timers') return TIMERS.has(name)
  if (!module.startsWith('.')) return false
  const path = posix
    .join('e2e', posix.dirname(src.file.split(sep).join('/')), module)
    .replace(/\.[cm]?[jt]sx?$/, '')
  return (
    path === APP_SLEEP_MODULE ||
    (path.startsWith('src/') && APP_WAITS.has(name))
  )
}

const textOf = (node: ts.Node | undefined): string =>
  node != null && ts.isStringLiteral(node) ? node.text : ''

/** The module a namespace import, a `require` or an `import()` answers. */
function moduleOf(src: Source, raw: ts.Expression): string | undefined {
  const node = awaited(raw)
  if (ts.isCallExpression(node)) {
    const loads =
      node.expression.kind === ts.SyntaxKind.ImportKeyword ||
      (ts.isIdentifier(node.expression) && node.expression.text === 'require')
    return loads ? textOf(node.arguments[0]) : undefined
  }
  if (!ts.isIdentifier(node)) return
  const found = declarationOf(src, node)
  if (found == null) return
  if (ts.isNamespaceImport(found)) {
    return textOf(found.parent.parent.moduleSpecifier)
  }
  if (ts.isVariableDeclaration(found) && found.initializer != null) {
    const { initializer } = found
    return once(src, 'module', initializer, undefined, () =>
      moduleOf(src, initializer)
    )
  }
}

/**
 * Whether a declared type is a wait's: `(ms: number) => Promise<void>`, in
 * place, as a method or under a type's name, and a name that says so, since
 * `(index: number) => Promise<void>` is no wait.
 */
function waitType(src: Source, decl: ts.NamedDeclaration): boolean {
  const isTyped = (decl as ts.HasType).type != null
  if (!isTyped || ts.isTypeAliasDeclaration(decl)) return false
  const [called] = src.checker.getTypeAtLocation(decl).getCallSignatures()
  const signature = called?.declaration as ts.SignatureDeclaration | undefined
  const time = signature?.parameters[0]
  return (
    time?.type?.kind === ts.SyntaxKind.NumberKeyword &&
    /^Promise<\s*void\s*>$/.test(signature?.type?.getText() ?? '') &&
    (TIME_NAME.test(time.name.getText()) ||
      WAIT_NAME.test(decl.name?.getText() ?? ''))
  )
}

/** The waits the file gives a name, by its default or a call's argument too. */
function waitsGiven(src: Source, decl: ts.Declaration): ts.Expression[] {
  const values = valuesOf(src, decl)
  if (ts.isParameter(decl) || ts.isBindingElement(decl)) {
    if (decl.initializer != null) values.push(decl.initializer)
  }
  if (ts.isParameter(decl) && isFn(decl.parent)) {
    const at = decl.parent.parameters.indexOf(decl)
    const calls = src.calls.get(decl.parent) ?? []
    values.push(...calls.flatMap(call => call.arguments[at] ?? []))
  }
  return values.filter(value => isWait(src, value))
}

/** Whether what a name was declared as is a wait. */
function declaredWait(src: Source, decl: ts.Declaration): boolean {
  if (ts.isImportSpecifier(decl)) {
    const { moduleSpecifier } = decl.parent.parent.parent
    const name = (decl.propertyName ?? decl.name).text
    return importedWait(src, textOf(moduleSpecifier), name)
  }
  if (ts.isImportClause(decl)) {
    return importedWait(src, textOf(decl.parent.moduleSpecifier), 'default')
  }
  if (ts.isFunctionDeclaration(decl) || ts.isMethodDeclaration(decl)) {
    return wrapsWait(src, decl)
  }
  if (waitsGiven(src, decl).length > 0) return true
  if (ts.isBindingElement(decl)) {
    const name = boundName(src, decl)
    if (name == null) return false
    const { initializer } = patternRoot(decl)
    const module = initializer == null ? undefined : moduleOf(src, initializer)
    if (module != null) return importedWait(src, module, name)
    const member = boundMember(src, decl)
    return (
      member != null &&
      once(src, 'member', member, false, () => declaredWait(src, member))
    )
  }
  // A value says more than a type, but a parameter's is only its default:
  const { initializer } = decl as ts.HasExpressionInitializer
  return (initializer == null || ts.isParameter(decl)) && waitType(src, decl)
}

/** Whether an expression's value, called, only waits. */
function isWait(src: Source, raw: ts.Expression): boolean {
  const node = bare(raw)
  const known = src.waiters.get(node)
  if (known != null) return known
  // A function that calls itself asks again before it is answered:
  src.waiters.set(node, false)
  const answer = findWait(src, node)
  src.waiters.set(node, answer)
  return answer
}

function findWait(src: Source, node: ts.Expression): boolean {
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    return wrapsWait(src, node)
  }
  const sides = sidesOf(node)
  if (sides != null) return sides.some(side => isWait(src, side))
  if (ts.isIdentifier(node)) {
    const found = declarationOf(src, node)
    return found == null ? TIMERS.has(node.text) : declaredWait(src, found)
  }
  if (!isAccess(node)) return false
  const name = accessName(src, node)
  if (name == null) return false
  const module = moduleOf(src, node.expression)
  if (module != null) return importedWait(src, module, name)
  const found = declarationOf(src, node)
  if (found != null) return declaredWait(src, found)
  return (
    TIMERS.has(name) &&
    /^(?:globalThis|global|window)$/.test(bare(node.expression).getText())
  )
}

const isNewPromise = (node: ts.Node): node is ts.NewExpression =>
  ts.isNewExpression(node) && node.expression.getText() === 'Promise'

/** The wait a function only wraps: `new Promise(…setTimeout…)`, or its call. */
function wrappedCall(src: Source, fn: Fn): ts.CallExpression | undefined {
  const only = onlyExpression(fn)
  if (only == null) return
  const node = awaited(only)
  if (ts.isCallExpression(node)) {
    return isWait(src, node.expression) ? node : undefined
  }
  const executor = isNewPromise(node) ? node.arguments?.[0] : undefined
  if (executor == null) return
  const run = bare(executor)
  return isFn(run) ? wrappedCall(src, run) : undefined
}

const wrapsWait = (src: Source, fn: Fn): boolean => wrappedCall(src, fn) != null

/** Whether the caller says how long a wait lasts, so its call is the sleep. */
function takesDuration(src: Source, raw: ts.Node): boolean {
  const node = bare(raw)
  const all = (waits: ts.Node[]): boolean =>
    waits.every(one =>
      once(src, 'duration', one, true, () => takesDuration(src, one))
    )
  if (isFn(node)) {
    const call = wrappedCall(src, node)
    if (call == null) return false
    // In a `new Promise` it is a callback timer, `setTimeout(resolve, ms)`,
    // and anywhere else a wait to be awaited, `pause(ms)`:
    const time = call.arguments[functionOf(call) === node ? 0 : 1]
    // A length with a default is one the caller may leave out:
    const isGiven = (at: ts.Node): boolean => {
      const found = ts.isIdentifier(at) ? declarationOf(src, at) : undefined
      return found != null && ts.isParameter(found)
        ? found.parent === node && found.initializer == null
        : ts.forEachChild(at, isGiven) === true
    }
    return time != null && isGiven(time)
  }
  const sides = sidesOf(node)
  if (sides != null) return all(sides.filter(side => isWait(src, side)))
  let found = declarationOf(src, node)
  if (
    found != null &&
    ts.isBindingElement(found) &&
    found.initializer == null
  ) {
    found = boundMember(src, found) ?? found
  }
  // The global timer, which is told of a callback first, or a module's own:
  if (found == null) {
    return isAccess(node) && moduleOf(src, node.expression) != null
  }
  // A wait by its import or its type alone is one that is told:
  return all(isFn(found) ? [found] : waitsGiven(src, found))
}

// ---------------------------------------------------------------------
// Where a wait goes
// ---------------------------------------------------------------------

/**
 * Whether the rules still follow a wait's value where it goes. They do into
 * a name of this file; as an argument of its own to a function of this file,
 * whose calls of that parameter are read as waits; to any other callee that
 * is told how long to wait; and into an object a member is read off at once.
 * One that goes anywhere else could be called from where nothing here looks.
 * `at` is the wait, or the object literal that holds it.
 */
function isFollowed(src: Source, wait: ts.Node, at: ts.Node = wait): boolean {
  let node = at
  while (
    isCover(node.parent) ||
    sidesOf(node.parent)?.includes(node as ts.Expression) === true
  ) {
    node = node.parent
  }
  const { parent } = node
  if (ts.isFunctionDeclaration(node)) return true
  if (ts.isMethodDeclaration(node) && ts.isClassLike(parent)) return true
  if (
    ts.isVariableDeclaration(parent) ||
    ts.isBindingElement(parent) ||
    ts.isParameter(parent) ||
    ts.isPropertyDeclaration(parent) ||
    ts.isTypeOfExpression(parent) ||
    // Read by `held`, as every export is:
    ts.isExportAssignment(parent)
  ) {
    return true
  }
  if (
    ts.isPropertyAssignment(parent) ||
    ts.isShorthandPropertyAssignment(parent)
  ) {
    return isFollowed(src, wait, parent.parent)
  }
  if (ts.isObjectLiteralExpression(parent)) return isFollowed(src, wait, parent)
  if (ts.isBinaryExpression(parent)) {
    // `sleep == null`, which hands nothing on:
    return /^[=!]==?$/.test(parent.operatorToken.getText())
  }
  // `{ settle }.settle` is asked about as a wait of its own, but a member of
  // the wait itself, as `settle.bind`, hands it on under no name:
  if (isAccess(parent)) return at !== wait
  if (!ts.isCallExpression(parent) && !ts.isNewExpression(parent)) return false
  if (parent.expression === node || isNewPromise(parent)) return true
  return (
    (at === wait && calledFunction(src, parent) != null) ||
    takesDuration(src, wait)
  )
}

/** A wait's whole expression: the `new Promise` a `setTimeout` settles. */
function waitRoot(call: ts.CallExpression): ts.Node {
  let root: ts.Node = call
  while (true) {
    const fn = functionOf(root)
    if (fn == null) return root
    let outer: ts.Node = fn
    while (isCover(outer.parent)) outer = outer.parent
    if (!isNewPromise(outer.parent)) return root
    root = outer.parent
  }
}

// ---------------------------------------------------------------------
// Bounded loops
// ---------------------------------------------------------------------

/** Whether a node is a read of the clock. */
function isClock(node: ts.Node): boolean {
  if (ts.isNewExpression(node)) {
    return (
      node.expression.getText() === 'Date' &&
      (node.arguments ?? []).length === 0
    )
  }
  if (!ts.isCallExpression(node)) return false
  const callee = bare(node.expression)
  const name = ts.isPropertyAccessExpression(callee) ? callee.name : callee
  return ts.isIdentifier(name) && name.text === 'now'
}

function hasClock(node: ts.Node): boolean {
  return isClock(node) || ts.forEachChild(node, hasClock) === true
}

/** An assignment to a variable. */
interface Move {
  at: ts.Node
  /** Which way it goes, when that can be told. */
  step?: number
  /** How far it goes, when the file gives the number. */
  by?: number
}

/** How a node moves a variable, or undefined when it does not assign it. */
function stepOf(
  src: Source,
  at: ts.Node,
  decl: ts.Declaration
): Move | undefined {
  const isIt = (e: ts.Node): boolean =>
    ts.isIdentifier(e) && declarationOf(src, e) === decl
  if (ts.isPrefixUnaryExpression(at) || ts.isPostfixUnaryExpression(at)) {
    if (!isIt(at.operand)) return
    if (at.operator === ts.SyntaxKind.PlusPlusToken) {
      return { at, step: 1, by: 1 }
    }
    if (at.operator === ts.SyntaxKind.MinusMinusToken) {
      return { at, step: -1, by: -1 }
    }
    return
  }
  if (!ts.isBinaryExpression(at) || !isIt(at.left)) return
  const move = (op: ts.Node, raw: ts.Expression): Move => {
    const sign = { '+': 1, '-': -1 }[op.getText()[0]]
    const size = constantNumber(src, raw)
    if (sign == null || size === 0) return { at }
    return { at, step: sign, by: size == null ? undefined : sign * size }
  }
  const op = at.operatorToken
  if (op.kind !== ts.SyntaxKind.EqualsToken) {
    return op.kind >= ts.SyntaxKind.FirstCompoundAssignment &&
      op.kind <= ts.SyntaxKind.LastCompoundAssignment
      ? move(op, at.right)
      : undefined
  }
  const value = bare(at.right)
  return ts.isBinaryExpression(value) && isIt(bare(value.left))
    ? move(value.operatorToken, value.right)
    : { at }
}

/** Every assignment to a variable in a part of the file. */
function movesOf(src: Source, decl: ts.Declaration, part: ts.Node): Move[] {
  const out: Move[] = []
  const visit = (at: ts.Node): void => {
    const move = stepOf(src, at, decl)
    if (move != null) out.push(move)
    ts.forEachChild(at, visit)
  }
  visit(part)
  return out
}

const isEndless = (node: ts.Node): boolean =>
  /\b(?:Infinity|POSITIVE_INFINITY|MAX_SAFE_INTEGER|MAX_VALUE)\b/.test(
    node.getText()
  )

/**
 * Which way an expression moves as a loop goes round: up (1), as the clock
 * does, down (-1), or not at all (0); undefined when it cannot be told.
 *
 * A property, and a parameter the loop never assigns, is taken to hold
 * still, as a limit read from options does. So a loop may be bounded by
 * `state.deadline`, though other code could move it, and not by a count kept
 * in `state.tries`: count in a variable.
 */
function trend(src: Poll, raw: ts.Expression): number | undefined {
  const node = bare(raw)
  if (isClock(node)) return 1
  if (isEndless(node)) return
  if (ts.isNumericLiteral(node)) return 0
  if (ts.isPrefixUnaryExpression(node)) {
    const inner = trend(src, node.operand)
    if (node.operator === ts.SyntaxKind.MinusToken) {
      return inner == null ? undefined : -inner
    }
    return node.operator === ts.SyntaxKind.PlusToken
      ? inner
      : counterTrend(src, node.operand)
  }
  if (ts.isPostfixUnaryExpression(node)) {
    return counterTrend(src, node.operand)
  }
  if (ts.isBinaryExpression(node)) {
    const left = trend(src, node.left)
    const right = trend(src, node.right)
    if (left == null || right == null) return
    const op = node.operatorToken.getText()
    if (op === '+') return Math.sign(left + right)
    if (op === '-') return Math.sign(left - right)
    if ((op === '*' || op === '/') && right === 0) return left
    return op === '*' && left === 0 ? right : undefined
  }
  if (ts.isCallExpression(node)) {
    const callee = bare(node.expression)
    if (!ts.isPropertyAccessExpression(callee)) return
    if (/^(?:getTime|valueOf)$/.test(callee.name.text)) {
      return trend(src, callee.expression)
    }
    if (callee.expression.getText() !== 'Math') return
    const trends = node.arguments.map(arg => trend(src, arg))
    const moving = [...new Set(trends.filter(one => one !== 0))]
    return moving.length === 0 ? 0 : moving.length === 1 ? moving[0] : undefined
  }
  // Taken to hold still, as above:
  if (ts.isPropertyAccessExpression(node)) return 0
  return counterTrend(src, node)
}

/**
 * A variable's trend: by its assignments in the loop, of which each round
 * that waits must make one, else by its value there.
 */
function counterTrend(src: Poll, raw: ts.Expression): number | undefined {
  const { loop } = src
  const node = bare(raw)
  const decl = ts.isIdentifier(node) ? declarationOf(src, node) : undefined
  if (decl == null) return
  const moves = movesOf(src, decl, loop)
  if (moves.length > 0) {
    const [{ step }] = moves
    return !contains(loop.statement, decl) &&
      moves.every(move => move.step === step) &&
      !mayMiss(src, { steps: moves.map(move => move.at) })
      ? step
      : undefined
  }
  if (!ts.isVariableDeclaration(decl) || decl.initializer == null) return 0
  const { initializer } = decl
  // Made anew on each round, it moves as what it is made from; made before
  // the loop, it holds still:
  return contains(loop, decl)
    ? once(src, 'trend', initializer, undefined, () => trend(src, initializer))
    : isEndless(initializer)
    ? undefined
    : 0
}

/**
 * A question about one comparison of a condition. `exits` is true when the
 * loop ends as the comparison comes true, and false when it goes on.
 */
type Test = (node: ts.BinaryExpression, exits: boolean) => boolean

/**
 * Whether a comparison sets an end to a loop: it compares the clock with a
 * deadline, or a counter with a limit.
 */
function setsLimit(
  src: Poll,
  node: ts.BinaryExpression,
  exits: boolean
): boolean {
  const left = trend(src, node.left)
  const right = trend(src, node.right)
  if (left == null || right == null || left === right) return false
  const op = node.operatorToken.getText()
  const grows = left > right
  if (/^<=?$/.test(op)) return grows !== exits
  if (/^>=?$/.test(op)) return grows === exits
  // A counter meets its limit exactly; the clock can step over one:
  return !hasClock(node) && (exits ? /^===?$/.test(op) : /^!==?$/.test(op))
}

/**
 * Whether a condition ends a loop by the comparisons that pass a test.
 * `exits` is true for the condition of a guarded exit, and false for the
 * loop's own, which keeps it going.
 */
function setsEnd(
  src: Poll,
  raw: ts.Expression,
  exits: boolean,
  test: Test
): boolean {
  const node = bare(raw)
  const ask = (e: ts.Expression, flip = false): boolean =>
    once(src, 'end', e, false, () =>
      setsEnd(src, e, flip ? !exits : exits, test)
    )
  if (ts.isPrefixUnaryExpression(node)) {
    return (
      node.operator === ts.SyntaxKind.ExclamationToken &&
      ask(node.operand, true)
    )
  }
  if (ts.isBinaryExpression(node)) {
    const op = node.operatorToken.getText()
    // One of the two is enough when either alone ends the loop:
    if (op === '&&' || op === '||') {
      return (op === '||') === exits
        ? ask(node.left) || ask(node.right)
        : ask(node.left) && ask(node.right)
    }
    return test(node, exits)
  }
  if (ts.isCallExpression(node)) {
    const fn = calledFunction(src, node)
    const only = fn == null ? undefined : onlyExpression(fn)
    return only != null && ask(only)
  }
  if (!ts.isIdentifier(node)) return false
  // A condition named on the same round:
  const decl = declarationOf(src, node)
  return (
    decl != null &&
    ts.isVariableDeclaration(decl) &&
    decl.initializer != null &&
    contains(src.loop, decl) &&
    ask(decl.initializer)
  )
}

/** The loop or `switch` a `break` ends, or the loop a `continue` restarts. */
function jumpTarget(
  jump: ts.BreakStatement | ts.ContinueStatement
): ts.Node | undefined {
  const { label } = jump
  if (label != null) {
    const labeled = ts.findAncestor(
      jump,
      at => ts.isLabeledStatement(at) && at.label.text === label.text
    )
    return (labeled as ts.LabeledStatement | undefined)?.statement
  }
  return ts.findAncestor(
    jump,
    at => isLoop(at) || (ts.isBreakStatement(jump) && ts.isSwitchStatement(at))
  )
}

const contains = (outer: ts.Node, inner: ts.Node | undefined): boolean =>
  ts.findAncestor(inner, at => at === outer) != null

/** What a loop runs beside its body: before it, to go on, and after each round. */
function headOf(loop: Loop): {
  first?: ts.Node
  condition?: ts.Expression
  step?: ts.Node
} {
  if (ts.isForStatement(loop)) {
    const { condition, incrementor, initializer } = loop
    return { first: initializer, condition, step: incrementor }
  }
  if (ts.isWhileStatement(loop) || ts.isDoStatement(loop)) {
    return { condition: loop.expression }
  }
  return ts.isForOfStatement(loop) || ts.isForInStatement(loop)
    ? { first: loop.expression }
    : {}
}

/**
 * Whether running a node may throw, beyond what its parts do: an `await`, a
 * `new` or a call, but for the wait, the clock and a log. It reads the
 * syntax alone, and takes the types at their word: a field is there to read.
 */
function mayThrow(src: Poll, node: ts.Node): boolean {
  const isSafe = (raw: ts.Node): boolean => {
    const at = bare(raw)
    return (
      at === src.wait || (ts.isCallExpression(at) && isWait(src, at.expression))
    )
  }
  if (ts.isAwaitExpression(node)) return !isSafe(node.expression)
  if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
    return !(
      isSafe(node) ||
      isClock(node) ||
      isMember(bare(node.expression), /^(?:getTime|log|valueOf)$/)
    )
  }
  return ts.isTaggedTemplateExpression(node) || ts.isYieldExpression(node)
}

/** What each round must pass: one of a counter's steps, or a guarded exit. */
interface Passage {
  steps?: ts.Node[]
  guard?: ts.IfStatement
  /** Whether the guard leaves the loop when its condition is true, or false. */
  exits?: boolean
}

/** What a round has done by one place in it. */
const WAITED = 1
const PASSED = 2
/** Every way a round may have come to one place: bit `1 << done` for each. */
type Ways = number
const START: Ways = 1
/** The round waited and passed nothing. */
const MISSED: Ways = 1 << WAITED

const mark = (ways: Ways, done: number): Ways =>
  [0, WAITED, PASSED, WAITED | PASSED]
    .filter(way => (ways & (1 << way)) !== 0)
    .reduce((out, way) => out | (1 << (way | done)), 0)

/**
 * The ways a part of a round ends other than by going on: out of the
 * function, by a throw, or by a jump to just after a node.
 */
type Ends = Map<ts.Node | 'return' | 'throw', Ways>

/**
 * Whether a round may wait, miss the passage and still lead to another round.
 * With no passage, whether the loop can go round again once it has waited.
 *
 * It walks the round once along every way through it, as the code is written:
 * an `if` may go either way, a list may be empty, and what may throw does and
 * does not. So it never finds a way too few, and since it only ever goes down
 * the tree, it ends.
 */
function mayMiss(src: Poll, passage: Passage = {}): boolean {
  const { exits, guard, steps = [] } = passage

  const add = (
    ends: Ends,
    end: ts.Node | 'return' | 'throw',
    ways: Ways
  ): void => {
    ends.set(end, (ends.get(end) ?? 0) | ways)
  }
  const take = (ends: Ends, end: ts.Node | 'throw'): Ways => {
    const ways = ends.get(end) ?? 0
    ends.delete(end)
    return ways
  }

  /** The ways on after a node, its other ends added to `ends`. */
  const run = (node: ts.Node | undefined, from: Ways, ends: Ends): Ways => {
    if (node == null || from === 0) return from
    // Made here, and run elsewhere if at all:
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return from
    return runOne(node, from, ends) | take(ends, node)
  }

  const runRound = (loop: Loop, from: Ways, ends: Ends): Ways => {
    const { condition, step } = headOf(loop)
    const isDo = ts.isDoStatement(loop)
    const at = isDo ? from : run(condition, from, ends)
    const back = run(step, run(loop.statement, at, ends), ends)
    return isDo ? run(condition, back, ends) : back
  }

  const runLoop = (loop: Loop, from: Ways, ends: Ends): Ways => {
    const { condition, first } = headOf(loop)
    const isList = ts.isForOfStatement(loop) || ts.isForInStatement(loop)
    let at = run(first, from, ends)
    // Each round can only add to the four ways there are:
    for (let before = 0; before !== at; ) {
      before = at
      at |= runRound(loop, at, ends)
    }
    if (ts.isForOfStatement(loop) && loop.awaitModifier != null) {
      add(ends, 'throw', at)
    }
    if (ts.isDoStatement(loop)) return runRound(loop, at, ends)
    return condition == null && !isList ? 0 : run(condition, at, ends)
  }

  const runTry = (node: ts.TryStatement, from: Ways, ends: Ends): Ways => {
    const { catchClause, finallyBlock, tryBlock } = node
    const inner: Ends = new Map()
    let at = run(tryBlock, from, inner)
    if (catchClause != null) {
      const caught = take(inner, 'throw')
      if (caught !== 0) at |= run(catchClause.block, caught, inner)
    }
    // However the others end, a `finally` runs, and may end otherwise:
    for (const [end, ways] of inner) {
      add(ends, end, run(finallyBlock, ways, ends))
    }
    return run(finallyBlock, at, ends)
  }

  const runSwitch = (
    node: ts.SwitchStatement,
    from: Ways,
    ends: Ends
  ): Ways => {
    let asked = run(node.expression, from, ends)
    let at: Ways = 0
    for (const clause of node.caseBlock.clauses) {
      if (ts.isCaseClause(clause)) asked = run(clause.expression, asked, ends)
      at |= asked
      for (const statement of clause.statements) {
        at = run(statement, at, ends)
      }
    }
    return node.caseBlock.clauses.some(ts.isDefaultClause) ? at : at | asked
  }

  const runOne = (node: ts.Node, from: Ways, ends: Ends): Ways => {
    if (isLoop(node)) return runLoop(node, from, ends)
    if (ts.isTryStatement(node)) return runTry(node, from, ends)
    if (ts.isSwitchStatement(node)) return runSwitch(node, from, ends)
    if (ts.isIfStatement(node)) {
      const at = run(node.expression, from, ends)
      const passed = node === guard ? mark(at, PASSED) : at
      // The way out must not lead back, waiting or not:
      const left = node === guard && at !== 0 ? MISSED : at
      return (
        run(node.thenStatement, exits === true ? left : passed, ends) |
        run(node.elseStatement, exits === true ? passed : left, ends)
      )
    }
    if (ts.isConditionalExpression(node)) {
      const at = run(node.condition, from, ends)
      return run(node.whenTrue, at, ends) | run(node.whenFalse, at, ends)
    }
    if (ts.isBinaryExpression(node) && sidesOf(node) != null) {
      const at = run(node.left, from, ends)
      return at | run(node.right, at, ends)
    }
    if (ts.isBreakOrContinueStatement(node)) {
      const target = jumpTarget(node) ?? node
      const isNext = ts.isContinueStatement(node) && isLoop(target)
      add(ends, isNext ? target.statement : target, from)
      return 0
    }
    let at = from
    ts.forEachChild(node, part => {
      at = run(part, at, ends)
    })
    if (ts.isReturnStatement(node) || ts.isThrowStatement(node)) {
      add(ends, ts.isThrowStatement(node) ? 'throw' : 'return', at)
      return 0
    }
    if (mayThrow(src, node)) add(ends, 'throw', at)
    if (node === src.wait) at = mark(at, WAITED)
    return steps.includes(node) ? mark(at, PASSED) : at
  }

  return (runRound(src.loop, START, new Map()) & MISSED) !== 0
}

/**
 * Whether each round that waits passes a guarded exit that ends the loop.
 * `testFor` gives the test of a guard passed before the wait, or after it.
 */
function hasGuard(src: Poll, testFor: (isAfter: boolean) => Test): boolean {
  const { loop, wait } = src
  const isGuard = (guard: ts.IfStatement): boolean => {
    const test = testFor(guard.pos > wait.pos)
    return [true, false].some(
      exits =>
        setsEnd(src, guard.expression, exits, test) &&
        !mayMiss(src, { guard, exits })
    )
  }
  const visit = (node: ts.Node): boolean =>
    !ts.isFunctionLike(node) &&
    ((ts.isIfStatement(node) && isGuard(node)) ||
      ts.forEachChild(node, visit) === true)
  return visit(loop.statement)
}

/** Whether a loop ends, by its condition or a guarded exit that passes a test. */
function isEnded(src: Poll, testFor: (isAfter: boolean) => Test): boolean {
  const { loop } = src
  const { condition } = headOf(loop)
  return (
    (condition != null &&
      setsEnd(src, condition, false, testFor(ts.isDoStatement(loop)))) ||
    hasGuard(src, testFor)
  )
}

/**
 * What an expression is worth where it stands on one round of a loop, the
 * first being 1. Only for a number, or for a counter that starts at a number
 * the file gives and takes one step of a given size on every round that
 * waits; anything else is undefined.
 */
function valueOnRound(
  src: Poll,
  raw: ts.Expression,
  round: number
): number | undefined {
  const { loop } = src
  const node = bare(raw)
  const known = constantNumber(src, node)
  if (known != null) return known
  const name =
    ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)
      ? node.operand
      : node
  const decl = ts.isIdentifier(name) ? declarationOf(src, name) : undefined
  if (
    decl == null ||
    !ts.isVariableDeclaration(decl) ||
    decl.initializer == null ||
    contains(loop.statement, decl)
  ) {
    return
  }
  const start = constantNumber(src, decl.initializer)
  const [move, ...others] = movesOf(src, decl, src.root)
  if (move == null) return start
  const { at, by } = move
  if (start == null || by == null || others.length > 0) return
  const order = orderInRound(at, loop)
  const here = orderInRound(node, loop)
  if (order == null || here == null || mayMiss(src, { steps: [at] })) {
    return
  }
  // `++n` has stepped by the time it is read, and `n++` has not:
  const isStepped =
    at === node ? ts.isPrefixUnaryExpression(node) : order < here
  return start + by * (isStepped ? round : round - 1)
}

/** Where in a round a node runs: a number that grows as the round goes on. */
function orderInRound(node: ts.Node, loop: Loop): number | undefined {
  if (!contains(loop, node)) return
  // A `for` takes its step after the body, though it is written before it:
  const step = ts.isForStatement(loop) ? loop.incrementor : undefined
  return step != null && contains(step, node) ? loop.end : node.pos
}

/** Whether a comparison is known to end a loop on a round, by its numbers. */
function endsOnRound(
  src: Poll,
  round: number,
  node: ts.BinaryExpression,
  exits: boolean
): boolean {
  const left = valueOnRound(src, node.left, round)
  const right = valueOnRound(src, node.right, round)
  if (left == null || right == null) return false
  const op = node.operatorToken.getText()
  const result = /^<=?$/.test(op)
    ? left < right || (op === '<=' && left === right)
    : /^>=?$/.test(op)
    ? left > right || (op === '>=' && left === right)
    : /^!==?$/.test(op)
    ? left !== right
    : /^===?$/.test(op)
    ? left === right
    : undefined
  return result === exits
}

/** Calls that look at nothing themselves, whatever their arguments do. */
const QUIET = /^(?:console|Date|JSON|Math|Number|Promise|String)\b/

/**
 * Whether a part of a loop does anything but wait, count, log and read the
 * clock: it calls something else, or reads what other code can change. A
 * loop of which no part does is a sleep, however it is bounded.
 */
function looks(src: Poll, node: ts.Node): boolean {
  const ask = (part: ts.Node): boolean => looks(src, part)
  if (ts.isCallExpression(node)) {
    const callee = bare(node.expression)
    if (isClock(node) || isWait(src, callee) || isMember(callee, /^log$/)) {
      return false
    }
    if (QUIET.test(callee.getText())) return node.arguments.some(ask)
    if (isMember(callee, /^(?:getTime|valueOf|then|catch|finally)$/)) {
      return [callee.expression, ...node.arguments].some(ask)
    }
    const fn = calledFunction(src, node)
    const body = fn?.body
    return (
      body == null ||
      node.arguments.some(ask) ||
      once(src, 'looks', body, false, () => ask(body))
    )
  }
  if (ts.isBinaryExpression(node)) {
    // The comparison that bounds the loop, whatever its limit is read from:
    const left = trend(src, node.left)
    const right = trend(src, node.right)
    if (left != null && right != null && left !== right) {
      return [bare(node.left), bare(node.right)].some(side =>
        ask(isAccess(side) ? side.expression : side)
      )
    }
  }
  if (isAccess(node)) return true
  if (ts.isIdentifier(node) && isRead(node)) {
    const decl = declarationOf(src, node)
    return (
      decl != null &&
      movesOf(src, decl, src.root).some(
        ({ at }) => functionOf(at) !== functionOf(src.loop)
      )
    )
  }
  return ts.forEachChild(node, ask) === true
}

/**
 * Whether a wait is one of a bounded loop's: the loop can wait again after
 * it, and looks at something on its rounds.
 */
function isPolling(src: Source, wait: ts.Node): boolean {
  for (
    let child = wait, node = wait.parent;
    node != null && !ts.isFunctionLike(node);
    child = node, node = node.parent
  ) {
    if (!isLoop(node)) continue
    if (ts.isForStatement(node) && node.initializer === child) continue
    const loop = node
    const poll: Poll = { ...src, loop, wait }
    const isLimit: Test = (one, exits) => setsLimit(poll, one, exits)
    if (!isEnded(poll, () => isLimit)) {
      // A list ends by itself, so the loop around it is what must be bounded:
      if (ts.isForOfStatement(loop) || ts.isForInStatement(loop)) continue
      return false
    }
    if (!mayMiss(poll)) return false
    // What comes after the wait is met on the first round, and what comes
    // before it once more on the second:
    const isOnce = isEnded(
      poll,
      isAfter => (one, exits) => endsOnRound(poll, isAfter ? 1 : 2, one, exits)
    )
    const parts = ts.isForStatement(loop)
      ? [loop.condition, loop.incrementor, loop.statement]
      : [loop]
    const isLooking = parts.some(part => part != null && looks(poll, part))
    if (!isOnce && isLooking) return true
    // It is one long wait, which a loop around it can still make a poll of.
  }
  return false
}

// ---------------------------------------------------------------------
// What leaves the file
// ---------------------------------------------------------------------

/** Every value of its own the file exports, under any form of `export`. */
function exportedValues(src: Source): ts.Node[] {
  return src.root.statements.flatMap((node): ts.Node[] => {
    if (ts.isExportAssignment(node)) return [node.expression]
    if (ts.isExportDeclaration(node)) {
      const { exportClause, moduleSpecifier } = node
      if (moduleSpecifier != null || exportClause == null) return []
      if (!ts.isNamedExports(exportClause)) return []
      return exportClause.elements.map(at => at.propertyName ?? at.name)
    }
    const isExported =
      ts.canHaveModifiers(node) &&
      ts
        .getModifiers(node)
        ?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
    if (isExported !== true) return []
    return ts.isVariableStatement(node)
      ? [...node.declarationList.declarations]
      : [node]
  })
}

/** The values a value is made of, or the one a name stands for. */
function partsOf(src: Source, node: ts.Node): readonly ts.Node[] {
  if (ts.isObjectLiteralExpression(node)) return node.properties
  if (ts.isClassLike(node)) return node.members
  if (ts.isSpreadAssignment(node) || ts.isNewExpression(node)) {
    return [node.expression]
  }
  if (ts.isCallExpression(node)) {
    // `Object.freeze({ … })`:
    const isOwn = node.expression.getText().startsWith('Object.')
    return isOwn ? node.arguments : []
  }
  if (ts.isIdentifier(node)) {
    const found = declarationOf(src, node)
    return found == null ? [] : [found]
  }
  if (ts.isVariableDeclaration(node) && !ts.isIdentifier(node.name)) {
    return node.name.elements
  }
  return valuesOf(src, node as ts.Declaration)
}

/** What `find` answers for a value, or for each value it holds. */
function held(
  src: Source,
  raw: ts.Node,
  find: (node: ts.Node) => ts.Node | undefined
): ts.Node[] {
  const node = bare(raw)
  const found = find(node)
  if (found != null) return [found]
  return partsOf(src, node).flatMap(part =>
    once(src, 'held', part, [], () => held(src, part, find))
  )
}

/** The waits of another module the file exports again. */
function forwardedWaits(src: Source): ts.Node[] {
  return src.root.statements.flatMap((node): ts.Node[] => {
    if (!ts.isExportDeclaration(node) || node.moduleSpecifier == null) return []
    const module = textOf(node.moduleSpecifier)
    const { exportClause } = node
    if (exportClause == null || ts.isNamespaceExport(exportClause)) {
      // `export *` names nothing, so only a module of waits is known:
      return importedWait(src, module, '') ? [node] : []
    }
    return exportClause.elements.filter(element =>
      importedWait(src, module, (element.propertyName ?? element.name).text)
    )
  })
}

/** Every wait the file exports, where the spec that calls it could not see it. */
function exportedWaits(src: Source): ts.Node[] {
  const find = (node: ts.Node): ts.Node | undefined => {
    const waits = ts.isExpression(node)
      ? isWait(src, node)
      : declaredWait(src, node as ts.Declaration)
    return waits ? node : undefined
  }
  return [
    ...forwardedWaits(src),
    ...exportedValues(src).flatMap(value => held(src, value, find))
  ]
}

// ---------------------------------------------------------------------
// Points
// ---------------------------------------------------------------------

/** Whether a value is worked out from an element's `bounds` in this function. */
function fromBounds(src: Source, raw: ts.Expression): boolean {
  const node = awaited(raw)
  const ask = (e: ts.Expression | undefined): boolean =>
    e != null && once(src, 'bounds', e, false, () => fromBounds(src, e))
  /** Whether each value is, but for `null` and `undefined`, which are no point. */
  const areAll = (values: ts.Expression[]): boolean => {
    const given = values.filter(
      e => !/^(?:null|undefined)$/.test(bare(e).getText())
    )
    return given.length > 0 && given.every(ask)
  }
  const sides = sidesOf(node)
  if (sides != null) return areAll(sides)
  if (ts.isTemplateExpression(node)) {
    return (
      !/\d/.test(node.head.text) &&
      node.templateSpans.every(
        span => ask(span.expression) && !/\d/.test(span.literal.text)
      )
    )
  }
  if (ts.isBinaryExpression(node)) {
    const parts = joined(node)
    // Text is joined from its parts, and each must come from the element; a
    // sum is the element's when any of it is:
    return parts.some(ts.isStringLiteralLike)
      ? parts.every(part =>
          ts.isStringLiteralLike(part) ? !/\d/.test(part.text) : ask(part)
        )
      : ask(node.left) || ask(node.right)
  }
  if (ts.isPrefixUnaryExpression(node)) return ask(node.operand)
  if (ts.isArrayLiteralExpression(node)) {
    return node.elements.length > 0 && node.elements.every(ask)
  }
  if (isAccess(node)) {
    if (accessName(src, node) === 'bounds') return true
    const member = ts.isPropertyAccessExpression(node)
      ? declarationOf(src, node.name)
      : undefined
    return member != null && ts.isPropertyAssignment(member)
      ? ask(member.initializer)
      : ask(node.expression)
  }
  if (ts.isCallExpression(node)) {
    const callee = bare(node.expression)
    if (node.arguments.some(ask)) return true
    if (isAccess(callee) && ask(callee.expression)) return true
    const fn = calledFunction(src, node)
    return fn != null && ask(onlyExpression(fn))
  }
  if (ts.isArrowFunction(node)) return ask(onlyExpression(node))
  if (!ts.isIdentifier(node)) return false

  let found = declarationOf(src, node)
  while (found != null && ts.isBindingElement(found)) {
    if (boundName(src, found) === 'bounds') return true
    found = found.parent.parent
  }
  // A parameter is the caller's, and a constant of the file nobody's screen:
  if (found == null || ts.isParameter(found) || functionOf(found) == null) {
    return false
  }
  return areAll(valuesOf(src, found))
}

/** The parts a chain of `+` joins. */
function joined(raw: ts.Expression): ts.Expression[] {
  const node = bare(raw)
  return ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken
    ? [...joined(node.left), ...joined(node.right)]
    : [node]
}

/** What a function answers: its expression, or each value it returns. */
function returned(fn: Fn | ts.GetAccessorDeclaration): ts.Expression[] {
  const { body } = fn
  if (body == null) return []
  if (!ts.isBlock(body)) return [body]
  const out: ts.Expression[] = []
  const visit = (node: ts.Node): void => {
    if (ts.isReturnStatement(node) && node.expression != null) {
      out.push(node.expression)
    }
    if (!ts.isFunctionLike(node)) ts.forEachChild(node, visit)
  }
  visit(body)
  return out
}

/**
 * The first point in a value that no element gave. `isPoint` is true where a
 * value with no fields, such as `'50%, 50%'`, is a point itself.
 */
function fixedPoint(
  src: Source,
  raw: ts.Node,
  isPoint = false
): ts.Node | undefined {
  const node = bare(raw)
  const first = (
    nodes: readonly ts.Expression[],
    arePoints = isPoint
  ): ts.Node | undefined => {
    for (const one of nodes) {
      const found = once(src, 'point', one, undefined, () =>
        fixedPoint(src, one, arePoints)
      )
      if (found != null) return found
    }
  }
  if (isFn(node) || ts.isGetAccessor(node)) return first(returned(node))
  if (!ts.isExpression(node)) return
  if (ts.isArrayLiteralExpression(node)) return first(node.elements)
  const sides = sidesOf(node)
  if (sides != null) return first(sides)
  if (ts.isObjectLiteralExpression(node)) {
    const values = new Map<string, ts.Expression>()
    for (const property of node.properties) {
      if (ts.isPropertyAssignment(property)) {
        const { name } = property
        const key = ts.isComputedPropertyName(name)
          ? constantString(src, name.expression)
          : name.getText().replace(/^['"`]|['"`]$/g, '')
        values.set(key ?? '', property.initializer)
      } else if (ts.isShorthandPropertyAssignment(property)) {
        values.set(property.name.text, property.name)
      } else if (ts.isSpreadAssignment(property)) {
        const spread = first([property.expression])
        if (spread != null) return spread
      }
    }
    // A box is a region of the screen, which nothing taps:
    const isBox = values.has('width') && values.has('height')
    for (const [key, value] of values) {
      const isGiven = key === 'point' || (!isBox && /^[xy]$/.test(key))
      const isFixed = isGiven
        ? !fromBounds(src, value)
        : first([value], key === 'points') != null
      if (isFixed) return value
    }
    return
  }
  if (fromBounds(src, node)) return
  const values = valuesOf(src, declarationOf(src, node))
  if (values.length > 0) return first(values)
  if (ts.isElementAccessExpression(node)) {
    // `KEYS[i]`, which is one of the list's:
    const listed = first([node.expression])
    if (listed != null) return listed
  }
  if (isPoint) return node
  if (ts.isLiteralExpression(node)) return
  // What its type says it holds:
  const type = src.checker.getTypeAtLocation(node)
  const has = (name: string): boolean => type.getProperty(name) != null
  return has('point') || (has('x') && has('y') && !has('width'))
    ? node
    : undefined
}

/**
 * Every fixed point the file exports, as a value or as what a function
 * answers: a spec that hands it to a device could not see what it is.
 */
function exportedPoints(src: Source): ts.Node[] {
  return exportedValues(src).flatMap(value =>
    held(src, value, node => fixedPoint(src, node))
  )
}

// ---------------------------------------------------------------------
// The rules
// ---------------------------------------------------------------------

/** Resolves one file's names, without its imports or TypeScript's library. */
function readSource(file: string, text: string): Source {
  const name = `/${file.split(sep).join('/')}`
  const options: ts.CompilerOptions = {
    allowJs: true,
    noLib: true,
    noResolve: true,
    target: ts.ScriptTarget.ESNext,
    types: []
  }
  const root = ts.createSourceFile(name, text, ts.ScriptTarget.ESNext, true)
  const program = ts.createProgram([name], options, {
    fileExists: path => path === name,
    getCanonicalFileName: path => path,
    getCurrentDirectory: () => '/',
    getDefaultLibFileName: () => '',
    getNewLine: () => '\n',
    getSourceFile: path => (path === name ? root : undefined),
    readFile: () => undefined,
    useCaseSensitiveFileNames: () => true,
    writeFile: () => {}
  })
  const src: Source = {
    file,
    root,
    checker: program.getTypeChecker(),
    waiters: new Map(),
    asking: new Set(),
    calls: new Map(),
    assigned: new Map()
  }
  const add = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
    map.set(key, [...(map.get(key) ?? []), value])
  }
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const fn = calledFunction(src, node)
      if (fn != null) add(src.calls, fn, node)
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      const decl = declarationOf(src, node.left)
      if (decl != null) add(src.assigned, decl, node.right)
    }
    ts.forEachChild(node, visit)
  }
  visit(root)
  return src
}

/** Whether a name is read here for its value, not declared or only spelled. */
function isRead(node: ts.Identifier): boolean {
  const { parent } = node
  if (ts.isShorthandPropertyAssignment(parent)) return true
  if (ts.isPropertyAccessExpression(parent)) return parent.expression === node
  if (ts.isBindingElement(parent)) return parent.initializer === node
  return (
    !ts.isImportSpecifier(parent) &&
    !ts.isImportClause(parent) &&
    !ts.isNamespaceImport(parent) &&
    !ts.isExportSpecifier(parent) &&
    !ts.isNamespaceExport(parent) &&
    !ts.isTypeQueryNode(parent) &&
    !ts.isTypeReferenceNode(parent) &&
    !ts.isQualifiedName(parent) &&
    (parent as ts.NamedDeclaration).name !== node
  )
}

/** The member a call sends, also one that was destructured or named first. */
function calledMember(
  src: Source,
  call: ts.CallExpression
): string | undefined {
  const callee = bare(call.expression)
  if (isAccess(callee)) return accessName(src, callee) ?? ''
  if (!ts.isIdentifier(callee)) return
  const found = declarationOf(src, callee)
  if (found == null) return
  if (ts.isBindingElement(found)) return boundName(src, found)
  if (ts.isVariableDeclaration(found) && found.initializer != null) {
    const value = bare(found.initializer)
    if (isAccess(value)) return accessName(src, value)
  }
}

/** Whether an expression is a device: `ctx.device(…)`, or a name for one. */
function isDevice(src: Source, raw: ts.Expression): boolean {
  const node = bare(raw)
  if (ts.isCallExpression(node)) {
    const callee = bare(node.expression)
    return isAccess(callee) && accessName(src, callee) === 'device'
  }
  if (isAccess(node)) return accessName(src, node) === 'device'
  if (!ts.isIdentifier(node)) return false
  if (node.text === 'device') return true
  const found = declarationOf(src, node)
  if (
    found == null ||
    !(ts.isVariableDeclaration(found) || ts.isParameter(found))
  ) {
    return false
  }
  const { initializer, type } = found
  return (
    type?.getText() === 'EdgeDevice' ||
    (initializer != null &&
      once(src, 'device', initializer, false, () => isDevice(src, initializer)))
  )
}

/**
 * Whether a member's call reaches a device: it is one of Mason's commands,
 * also one kept under another member's name, it is a device's or is handed a
 * device, or the file does not say which member it is.
 */
function reachesDevice(
  src: Source,
  call: ts.CallExpression,
  member: string
): boolean {
  if (member === '' || COMMAND_NAMES.has(member)) return true
  if (call.arguments.some(arg => isDevice(src, arg))) return true
  const callee = bare(call.expression)
  if (!ts.isPropertyAccessExpression(callee)) return false
  if (isDevice(src, callee.expression)) return true
  const found = declarationOf(src, callee.name)
  const given =
    found != null && ts.isPropertyAssignment(found)
      ? bare(found.initializer)
      : undefined
  return (
    given != null &&
    isAccess(given) &&
    COMMAND_NAMES.has(accessName(src, given) ?? '')
  )
}

/** Checks the steps of one file a spec is made of: the spec, a rig or the harness. */
export function lintSteps(file: string, text: string): LintViolation[] {
  const src = readSource(file, text)
  const out = new Map<string, LintViolation>()
  const report = (rule: string, node: ts.Node): void => {
    const start = node.getStart()
    const line = src.root.getLineAndCharacterOfPosition(start).line + 1
    const said = node.getText().replace(/\s+/g, ' ').slice(0, 80)
    out.set(`${rule} ${start}`, { file, line, rule, text: said })
  }
  for (const node of exportedWaits(src)) report('fixed-sleep', node)
  for (const node of exportedPoints(src)) report('coordinate-tap', node)

  const checkMember = (name: string | undefined, node: ts.Node): void => {
    if (name == null) return
    if (CLIPBOARD.has(name)) report('clipboard', node)
    if (NESTED.has(name)) report('nested-steps', node)
  }
  /** A string's own `repeat`, which is given a number, as Mason's never is. */
  const isTextRepeat = (node: Access): boolean => {
    const isA = (e: ts.Node, flags: ts.TypeFlags): boolean =>
      (src.checker.getTypeAtLocation(e).flags & flags) !== 0
    const { parent } = node
    return (
      accessName(src, node) === 'repeat' &&
      (isA(node.expression, ts.TypeFlags.StringLike) ||
        (ts.isCallExpression(parent) &&
          parent.arguments.some(arg => isA(arg, ts.TypeFlags.NumberLike))))
    )
  }

  const visitCall = (node: ts.CallExpression): void => {
    if (isWait(src, node.expression)) {
      const root = waitRoot(node)
      const fn = functionOf(root)
      const isDefinition = isFn(fn) && wrapsWait(src, fn)
      if (!isDefinition && !isPolling(src, root)) report('fixed-sleep', root)
    }
    let member = calledMember(src, node)
    if (member == null) return
    let args: readonly ts.Expression[] = node.arguments
    const isNamed = member === 'command'
    if (isNamed) {
      member = args[0] == null ? undefined : constantString(src, args[0])
      if (member == null) report('command-name', node)
      checkMember(member, node)
      args = args.slice(1)
    }
    if (member === POINT_EXEMPT) return
    if (!isNamed && !reachesDevice(src, node, member ?? '')) return
    const isPoint = member === 'tapOnPoint' || POINT_COMMANDS.has(member ?? '')
    for (const arg of args) {
      if (fixedPoint(src, arg, isPoint) != null) {
        report('coordinate-tap', node)
      }
    }
  }

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) visitCall(node)
    if (isAccess(node)) {
      const name = accessName(src, node)
      if (!isTextRepeat(node)) checkMember(name, node)
      let outer: ts.Node = node
      while (isCover(outer.parent)) outer = outer.parent
      const isCalled =
        ts.isCallExpression(outer.parent) && outer.parent.expression === outer
      // Under another name, a device's calls could not be read:
      if (name === 'command' && !isCalled && isDevice(src, node.expression)) {
        report('command-name', node)
      }
    }
    if (ts.isBindingElement(node) && ts.isObjectBindingPattern(node.parent)) {
      checkMember(boundName(src, node), node)
    }
    const isValue =
      (ts.isIdentifier(node) && isRead(node)) ||
      isAccess(node) ||
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node)
    const waits = isValue
      ? isWait(src, node as ts.Expression)
      : ts.isMethodDeclaration(node) && wrapsWait(src, node)
    if (waits && !isFollowed(src, node)) report('fixed-sleep', node)
    ts.forEachChild(node, visit)
  }
  visit(src.root)
  return [...out.values()].sort((a, b) => a.line - b.line)
}
