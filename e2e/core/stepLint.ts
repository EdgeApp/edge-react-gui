/**
 * The step rules: a spec or a rig may not pass by sleeping, by tapping fixed
 * coordinates, or by handing a value over through the phone's clipboard.
 * They read the syntax tree, since a line of text tells neither a loop from
 * what bounds it nor a literal from a value read off the screen.
 *
 * Each file is read alone: an imported name is followed to its module's name
 * and no further. What another file could hide is refused in that file
 * instead, as an exported wait or a tap at a function's own parameters.
 */
import { posix, sep } from 'node:path'

import ts from 'typescript'

import type { LintViolation } from './lint'

/** Mason's commands that carry a value through the phone's clipboard. */
const CLIPBOARD = new Set(['setClipboard', 'copyTextFrom', 'pasteText'])
/** Mason's commands that take steps, which no rule here would read. */
const NESTED = new Set(['repeat', 'retry', 'runFlow'])
/** The one command that scrolls at a point and presses nothing. */
const POINT_EXEMPT = 'scrollAt'

/** The app's own waits, under `src/`, beside everything in `src/util/sleep`. */
const APP_WAITS = new Set(['sleep', 'snooze'])
const APP_SLEEP_MODULE = 'src/util/sleep'

/** Names that say a function taking one argument is a wait. */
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
  const key = `${question} ${node.pos} ${node.end}`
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

function bare(node: ts.Expression): ts.Expression {
  let out = node
  while (isCover(out)) out = out.expression
  return out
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

/** The statements of a block or of a `case`. */
function statementsOf(node: ts.Node): readonly ts.Statement[] | undefined {
  return ts.isBlock(node) || ts.isCaseOrDefaultClause(node)
    ? node.statements
    : undefined
}

function declarationOf(src: Source, name: ts.Node): ts.Declaration | undefined {
  const { checker } = src
  const symbol = ts.isShorthandPropertyAssignment(name.parent)
    ? checker.getShorthandAssignmentValueSymbol(name.parent)
    : ts.isExportSpecifier(name.parent)
    ? checker.getExportSpecifierLocalTargetSymbol(name.parent)
    : checker.getSymbolAtLocation(name)
  return symbol?.declarations?.[0]
}

/** A string literal, or a constant that holds one. */
function constantString(src: Source, raw: ts.Node): string | undefined {
  const node = ts.isExpression(raw) ? bare(raw) : raw
  if (ts.isStringLiteralLike(node)) return node.text
  if (!ts.isIdentifier(node)) return
  const found = declarationOf(src, node)
  if (
    found != null &&
    ts.isVariableDeclaration(found) &&
    found.initializer != null &&
    (ts.getCombinedNodeFlags(found) & ts.NodeFlags.Const) !== 0
  ) {
    const { initializer } = found
    return once(src, 'string', initializer, undefined, () =>
      constantString(src, initializer)
    )
  }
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
  if (plain === 'timers') return name === 'setTimeout'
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

/** Whether a declared type is a wait's: `(ms: number) => Promise<void>`. */
function waitType(
  decl: ts.NamedDeclaration,
  type: ts.TypeNode | undefined
): boolean {
  if (type == null || !ts.isFunctionTypeNode(type)) return false
  const [time] = type.parameters
  return (
    time != null &&
    /^Promise\b/.test(type.type.getText()) &&
    (TIME_NAME.test(time.name.getText()) ||
      WAIT_NAME.test(decl.name?.getText() ?? ''))
  )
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
  if (ts.isShorthandPropertyAssignment(decl)) return isWait(src, decl.name)
  if (ts.isPropertySignature(decl)) return waitType(decl, decl.type)
  if (ts.isPropertyAssignment(decl)) return isWait(src, decl.initializer)
  if (ts.isVariableDeclaration(decl) || ts.isPropertyDeclaration(decl)) {
    return decl.initializer != null
      ? isWait(src, decl.initializer)
      : waitType(decl, decl.type)
  }
  if (ts.isBindingElement(decl)) {
    if (decl.initializer != null && isWait(src, decl.initializer)) return true
    const name = boundName(src, decl)
    if (name == null) return false
    const { initializer } = patternRoot(decl)
    const module = initializer == null ? undefined : moduleOf(src, initializer)
    if (module != null) return importedWait(src, module, name)
    const member = src.checker.getTypeAtLocation(decl.parent).getProperty(name)
      ?.declarations?.[0]
    return member != null && member !== decl && declaredWait(src, member)
  }
  if (ts.isParameter(decl)) {
    if (waitType(decl, decl.type)) return true
    if (decl.initializer != null && isWait(src, decl.initializer)) return true
    // Or what a call in this file hands over:
    const at = decl.parent.parameters.indexOf(decl)
    const calls = isFn(decl.parent) ? src.calls.get(decl.parent) ?? [] : []
    return calls.some(
      call => call.arguments[at] != null && isWait(src, call.arguments[at])
    )
  }
  return false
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
  if (ts.isConditionalExpression(node)) {
    return isWait(src, node.whenTrue) || isWait(src, node.whenFalse)
  }
  if (isFallback(node)) return isWait(src, node.left) || isWait(src, node.right)
  if (ts.isIdentifier(node)) {
    const found = declarationOf(src, node)
    return found == null ? node.text === 'setTimeout' : declaredWait(src, found)
  }
  if (!isAccess(node)) return false
  const name = accessName(src, node)
  if (name == null) return false
  const module = moduleOf(src, node.expression)
  if (module != null) return importedWait(src, module, name)
  const found = declarationOf(
    src,
    ts.isPropertyAccessExpression(node) ? node.name : node.argumentExpression
  )
  if (found != null) return declaredWait(src, found)
  return (
    name === 'setTimeout' &&
    /^(?:globalThis|global|window)$/.test(bare(node.expression).getText())
  )
}

/** `a ?? b`, `a || b` or `a && b`. */
function isFallback(node: ts.Node): node is ts.BinaryExpression {
  return (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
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
  const node = ts.isExpression(raw) ? bare(raw) : raw
  if (isFn(node)) {
    const call = wrappedCall(src, node)
    if (call == null) return false
    const inPromise = functionOf(call) !== node
    const time = call.arguments[inPromise ? 1 : 0]
    if (time == null || !ts.isIdentifier(time)) return false
    const found = declarationOf(src, time)
    return found != null && ts.isParameter(found) && found.parent === node
  }
  if (!ts.isIdentifier(node)) return isAccess(node as ts.Expression)
  const found = declarationOf(src, node)
  if (found == null) return false
  if (ts.isVariableDeclaration(found) && found.initializer != null) {
    const { initializer } = found
    return once(src, 'duration', initializer, false, () =>
      takesDuration(src, initializer)
    )
  }
  return isFn(found) ? takesDuration(src, found) : true
}

// ---------------------------------------------------------------------
// Where a wait goes
// ---------------------------------------------------------------------

/**
 * Whether the rules still follow a wait's value where it goes: into a name of
 * this file, or to a callee that is told how long to wait. One that goes
 * anywhere else could be called from where nothing here looks.
 */
function isFollowed(src: Source, wait: ts.Node, at: ts.Node = wait): boolean {
  let node = at
  while (
    isCover(node.parent) ||
    isFallback(node.parent) ||
    (ts.isConditionalExpression(node.parent) && node.parent.condition !== node)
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
    // Read as one by `exportedWaits`:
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

/** Which way an assignment moves a variable, or undefined when neither. */
function stepOf(
  src: Source,
  node: ts.Node,
  decl: ts.Declaration
): { step?: number } | undefined {
  const isIt = (e: ts.Node): boolean =>
    ts.isIdentifier(e) && declarationOf(src, e) === decl
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) {
    if (!isIt(node.operand)) return
    if (node.operator === ts.SyntaxKind.PlusPlusToken) return { step: 1 }
    if (node.operator === ts.SyntaxKind.MinusMinusToken) return { step: -1 }
    return
  }
  if (!ts.isBinaryExpression(node) || !isIt(node.left)) return
  const sign = (op: ts.Node, by: ts.Node): number | undefined =>
    ts.isNumericLiteral(by) && Number(by.text) === 0
      ? undefined
      : op.getText().startsWith('+')
      ? 1
      : op.getText().startsWith('-')
      ? -1
      : undefined
  const op = node.operatorToken
  if (op.kind !== ts.SyntaxKind.EqualsToken) {
    return op.kind >= ts.SyntaxKind.FirstCompoundAssignment &&
      op.kind <= ts.SyntaxKind.LastCompoundAssignment
      ? { step: sign(op, node.right) }
      : undefined
  }
  const value = bare(node.right)
  return ts.isBinaryExpression(value) && isIt(bare(value.left))
    ? { step: sign(value.operatorToken, value.right) }
    : {}
}

const isEndless = (node: ts.Node): boolean =>
  /\b(?:Infinity|POSITIVE_INFINITY|MAX_SAFE_INTEGER|MAX_VALUE)\b/.test(
    node.getText()
  )

/**
 * Which way an expression moves as a loop goes round: up (1), as the clock
 * does, down (-1), or not at all (0); undefined when it cannot be told.
 */
function trend(
  src: Source,
  raw: ts.Expression,
  loop: Loop
): number | undefined {
  const node = bare(raw)
  if (isClock(node)) return 1
  if (isEndless(node)) return
  if (ts.isNumericLiteral(node)) return 0
  if (ts.isPrefixUnaryExpression(node)) {
    const inner = trend(src, node.operand, loop)
    if (node.operator === ts.SyntaxKind.MinusToken) {
      return inner == null ? undefined : -inner
    }
    return node.operator === ts.SyntaxKind.PlusToken
      ? inner
      : counterTrend(src, node.operand, loop)
  }
  if (ts.isPostfixUnaryExpression(node)) {
    return counterTrend(src, node.operand, loop)
  }
  if (ts.isBinaryExpression(node)) {
    const left = trend(src, node.left, loop)
    const right = trend(src, node.right, loop)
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
      return trend(src, callee.expression, loop)
    }
    if (callee.expression.getText() !== 'Math') return
    const trends = node.arguments.map(arg => trend(src, arg, loop))
    const moving = [...new Set(trends.filter(one => one !== 0))]
    return moving.length === 0 ? 0 : moving.length === 1 ? moving[0] : undefined
  }
  if (ts.isPropertyAccessExpression(node)) return 0
  return counterTrend(src, node, loop)
}

/** A variable's trend: by its assignments in the loop, else by its value there. */
function counterTrend(
  src: Source,
  raw: ts.Expression,
  loop: Loop
): number | undefined {
  const node = bare(raw)
  if (!ts.isIdentifier(node)) return
  const decl = declarationOf(src, node)
  if (decl == null) return
  const steps: Array<number | undefined> = []
  const visit = (at: ts.Node): void => {
    const moved = stepOf(src, at, decl)
    if (moved != null) steps.push(moved.step)
    ts.forEachChild(at, visit)
  }
  visit(loop)
  if (steps.length > 0) {
    return steps.every(step => step === steps[0]) ? steps[0] : undefined
  }
  if (!ts.isVariableDeclaration(decl) || decl.initializer == null) return 0
  const { initializer } = decl
  // Made anew on each round, it moves as what it is made from; made before
  // the loop, it holds still:
  return ts.findAncestor(decl, at => at === loop) != null
    ? once(src, 'trend', initializer, undefined, () =>
        trend(src, initializer, loop)
      )
    : isEndless(initializer)
    ? undefined
    : 0
}

/**
 * Whether a condition sets an end to a loop: it compares the clock with a
 * deadline, or a counter with a limit. `exits` is true for the condition of
 * a guarded exit, and false for the loop's own, which keeps it going.
 */
function setsEnd(
  src: Source,
  raw: ts.Expression,
  loop: Loop,
  exits: boolean
): boolean {
  const node = bare(raw)
  const ask = (e: ts.Expression, flip = false): boolean =>
    once(src, 'end', e, false, () =>
      setsEnd(src, e, loop, flip ? !exits : exits)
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
    const left = trend(src, node.left, loop)
    const right = trend(src, node.right, loop)
    if (left == null || right == null || left === right) return false
    const grows = left > right
    if (/^<=?$/.test(op)) return grows !== exits
    if (/^>=?$/.test(op)) return grows === exits
    // A counter meets its limit exactly; the clock can step over one:
    return !hasClock(node) && (exits ? /^===?$/.test(op) : /^!==?$/.test(op))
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
    ts.findAncestor(decl, at => at === loop) != null &&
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

/** Whether a throw leaves the loop, as one the loop catches does not. */
function throwLeaves(at: ts.ThrowStatement, loop: Loop): boolean {
  return (
    ts.findAncestor(
      at,
      node =>
        ts.isBlock(node) &&
        ts.isTryStatement(node.parent) &&
        node.parent.catchClause != null &&
        node.parent.tryBlock === node &&
        contains(loop, node.parent)
    ) == null
  )
}

/** How a run of statements always ends: out of the loop, or on its next round. */
function endOf(
  statements: readonly ts.Statement[],
  loop: Loop
): 'exit' | 'next' | undefined {
  for (const statement of statements) {
    const end = endOfOne(statement, loop)
    if (end != null) return end
  }
}

function endOfOne(node: ts.Statement, loop: Loop): 'exit' | 'next' | undefined {
  if (ts.isReturnStatement(node)) return 'exit'
  if (ts.isThrowStatement(node)) {
    return throwLeaves(node, loop) ? 'exit' : undefined
  }
  if (ts.isBreakStatement(node)) {
    return contains(jumpTarget(node) ?? node, loop) ? 'exit' : undefined
  }
  if (ts.isContinueStatement(node)) {
    return contains(jumpTarget(node) ?? node, loop) ? 'next' : undefined
  }
  if (ts.isBlock(node)) return endOf(node.statements, loop)
  if (ts.isIfStatement(node) && node.elseStatement != null) {
    const end = endOfOne(node.thenStatement, loop)
    return end === endOfOne(node.elseStatement, loop) ? end : undefined
  }
  if (ts.isTryStatement(node)) {
    const last =
      node.finallyBlock == null ? undefined : endOfOne(node.finallyBlock, loop)
    if (last != null) return last
    const end = endOfOne(node.tryBlock, loop)
    const caught = node.catchClause
    return caught == null || endOfOne(caught.block, loop) === end
      ? end
      : undefined
  }
}

/**
 * How the round goes on after a wait, as far as it is certain: out of the
 * loop, to the next round, or to `until`, a later statement of the loop.
 */
function afterWait(
  wait: ts.Node,
  loop: Loop,
  until?: ts.Statement
): 'exit' | 'next' | 'until' | undefined {
  for (let node = wait; node !== loop; node = node.parent) {
    const list = statementsOf(node.parent)
    if (list == null) {
      // The statement the wait is part of, as `return await sleep(…)`:
      const own = node as ts.Statement
      if (ts.isReturnStatement(own) || ts.isThrowStatement(own)) {
        return endOfOne(own, loop)
      }
      continue
    }
    for (const statement of list.slice(list.indexOf(node as ts.Statement))) {
      if (statement === until) return 'until'
      const end = endOfOne(statement, loop)
      if (end != null) return end
    }
  }
}

/** Whether each round that waits passes a guarded exit that ends the loop. */
function hasGuard(src: Source, wait: ts.Node, loop: Loop): boolean {
  const isGuard = (node: ts.IfStatement): boolean => {
    const { elseStatement, expression, thenStatement } = node
    const ends =
      (endOfOne(thenStatement, loop) === 'exit' &&
        setsEnd(src, expression, loop, true)) ||
      (elseStatement != null &&
        endOfOne(elseStatement, loop) === 'exit' &&
        setsEnd(src, expression, loop, false))
    if (!ends) return false
    let top: ts.Statement = node
    while (ts.isIfStatement(top.parent) && top.parent.elseStatement === top) {
      top = top.parent
    }
    // On the way to the wait, or after it with nothing in between that goes
    // round again first:
    return (
      contains(top.parent, wait) &&
      (top.pos < wait.pos || afterWait(wait, loop, top) === 'until')
    )
  }
  const visit = (node: ts.Node): boolean =>
    !ts.isFunctionLike(node) &&
    ((ts.isIfStatement(node) && isGuard(node)) ||
      ts.forEachChild(node, visit) === true)
  return visit(loop.statement)
}

/** Whether a wait is one of a bounded loop's, and not its last step. */
function isPolling(src: Source, wait: ts.Node): boolean {
  for (
    let child = wait, node = wait.parent;
    node != null && !ts.isFunctionLike(node);
    child = node, node = node.parent
  ) {
    if (!isLoop(node)) continue
    if (ts.isForStatement(node) && node.initializer === child) continue
    const each = ts.isForOfStatement(node) || ts.isForInStatement(node)
    const condition = ts.isForStatement(node)
      ? node.condition
      : each
      ? undefined
      : (node as ts.DoStatement | ts.WhileStatement).expression
    const bounded =
      (condition != null && setsEnd(src, condition, node, false)) ||
      hasGuard(src, wait, node)
    if (bounded) return afterWait(wait, node) !== 'exit'
    // A list ends by itself, so the loop around it is what must be bounded:
    if (!each) return false
  }
  return false
}

// ---------------------------------------------------------------------
// Waits that leave the file
// ---------------------------------------------------------------------

/** The waits an exported value is or holds. */
function heldWaits(src: Source, raw: ts.Expression): ts.Node[] {
  const node = bare(raw)
  if (isWait(src, node)) return [node]
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.flatMap(property =>
      ts.isSpreadAssignment(property)
        ? heldWaits(src, property.expression)
        : ts.isPropertyAssignment(property)
        ? heldWaits(src, property.initializer)
        : ts.isShorthandPropertyAssignment(property)
        ? heldWaits(src, property.name)
        : ts.isMethodDeclaration(property) && wrapsWait(src, property)
        ? [property]
        : []
    )
  }
  if (ts.isCallExpression(node)) {
    // `Object.freeze({ … })`:
    return node.expression.getText().startsWith('Object.')
      ? node.arguments.flatMap(arg => heldWaits(src, arg))
      : []
  }
  if (ts.isNewExpression(node)) return heldWaits(src, node.expression)
  if (!ts.isIdentifier(node)) return []
  const found = declarationOf(src, node)
  return found == null ? [] : declaredWaits(src, found)
}

/** The waits an exported declaration is or holds. */
function declaredWaits(src: Source, decl: ts.Declaration): ts.Node[] {
  if (ts.isClassLike(decl)) {
    return decl.members.filter(member => declaredWait(src, member))
  }
  if (ts.isVariableDeclaration(decl)) {
    if (!ts.isIdentifier(decl.name)) {
      return decl.name.elements.filter(
        element => ts.isBindingElement(element) && declaredWait(src, element)
      )
    }
    if (decl.initializer != null) {
      const value = bare(decl.initializer)
      return once(src, 'held', value, [], () => heldWaits(src, value))
    }
  }
  return declaredWait(src, decl) ? [decl] : []
}

/** Every wait the file exports, where the spec that calls it could not see it. */
function exportedWaits(src: Source): ts.Node[] {
  return src.root.statements.flatMap((node): ts.Node[] => {
    if (ts.isExportAssignment(node)) return heldWaits(src, node.expression)
    if (ts.isExportDeclaration(node)) {
      const module = textOf(node.moduleSpecifier)
      const { exportClause } = node
      if (exportClause == null || ts.isNamespaceExport(exportClause)) {
        // `export *` names nothing, so only a module of waits is known:
        return importedWait(src, module, '') ? [node] : []
      }
      return exportClause.elements.filter(element => {
        const name = element.propertyName ?? element.name
        if (module !== '') return importedWait(src, module, name.text)
        const found = declarationOf(src, name)
        return found != null && declaredWaits(src, found).length > 0
      })
    }
    const isExported =
      ts.canHaveModifiers(node) &&
      ts
        .getModifiers(node)
        ?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)
    if (isExported !== true) return []
    if (ts.isVariableStatement(node)) {
      return node.declarationList.declarations.flatMap(decl =>
        declaredWaits(src, decl)
      )
    }
    return ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)
      ? declaredWaits(src, node)
      : []
  })
}

// ---------------------------------------------------------------------
// Points
// ---------------------------------------------------------------------

/** Whether a value is worked out from an element's `bounds` in this function. */
function fromBounds(src: Source, raw: ts.Expression): boolean {
  const node = awaited(raw)
  const ask = (e: ts.Expression | undefined): boolean =>
    e != null && once(src, 'bounds', e, false, () => fromBounds(src, e))
  if (isFallback(node)) return ask(node.left) && ask(node.right)
  if (ts.isConditionalExpression(node)) {
    return ask(node.whenTrue) && ask(node.whenFalse)
  }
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

  const found = declarationOf(src, node)
  if (found == null) return false
  if (ts.isBindingElement(found)) {
    for (
      let element: ts.Node = found;
      ts.isBindingElement(element);
      element = element.parent.parent
    ) {
      if (boundName(src, element) === 'bounds') return true
    }
    const { initializer } = patternRoot(found)
    return ask(initializer)
  }
  // A parameter is the caller's, and a constant of the file nobody's screen:
  if (!ts.isVariableDeclaration(found) || functionOf(found) == null) {
    return false
  }
  const { parent: list } = found
  if (ts.isForOfStatement(list.parent)) return ask(list.parent.expression)
  const values = [...(src.assigned.get(found) ?? [])]
  if (found.initializer != null) values.push(found.initializer)
  return values.length > 0 && values.every(ask)
}

/** The parts a chain of `+` joins. */
function joined(raw: ts.Expression): ts.Expression[] {
  const node = bare(raw)
  return ts.isBinaryExpression(node) &&
    node.operatorToken.kind === ts.SyntaxKind.PlusToken
    ? [...joined(node.left), ...joined(node.right)]
    : [node]
}

/** The first point in a command's argument that no element gave. */
function fixedPoint(
  src: Source,
  raw: ts.Expression,
  command: string
): ts.Node | undefined {
  const node = bare(raw)
  const first = (nodes: readonly ts.Expression[]): ts.Node | undefined => {
    for (const one of nodes) {
      const found = fixedPoint(src, one, '')
      if (found != null) return found
    }
  }
  if (ts.isArrayLiteralExpression(node)) return first(node.elements)
  if (ts.isConditionalExpression(node)) {
    return first([node.whenTrue, node.whenFalse])
  }
  if (isFallback(node)) return first([node.left, node.right])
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
        const spread = fixedPoint(src, property.expression, '')
        if (spread != null) return spread
      }
    }
    // A box is a region of the screen, which nothing taps:
    const isBox = values.has('width') && values.has('height')
    for (const [key, value] of values) {
      const isPoint = key === 'point' || (!isBox && /^[xy]$/.test(key))
      if (isPoint ? !fromBounds(src, value) : first([value]) != null) {
        return value
      }
    }
    return
  }
  if (fromBounds(src, node)) return
  if (ts.isIdentifier(node)) {
    const found = declarationOf(src, node)
    const value =
      found != null && ts.isVariableDeclaration(found)
        ? found.initializer
        : undefined
    if (value != null) {
      return once(src, 'point', value, undefined, () =>
        fixedPoint(src, value, command)
      )
    }
  }
  if (ts.isLiteralExpression(node) || isFn(node)) return
  // What its type says it holds, or what the command needs:
  const type = src.checker.getTypeAtLocation(node)
  const has = (name: string): boolean => type.getProperty(name) != null
  const isPoint = has('point') || (has('x') && has('y') && !has('width'))
  return isPoint || command === 'tapOnPoint' ? node : undefined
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

/**
 * Checks a spec's or a rig's steps. With `exportsOnly`, only that it exports
 * no wait, which is all `e2e/core` is held to.
 */
export function lintSteps(
  file: string,
  text: string,
  exportsOnly = false
): LintViolation[] {
  const src = readSource(file, text)
  const out = new Map<string, LintViolation>()
  const report = (rule: string, node: ts.Node): void => {
    const start = node.getStart()
    const line = src.root.getLineAndCharacterOfPosition(start).line + 1
    const said = node.getText().replace(/\s+/g, ' ').slice(0, 80)
    out.set(`${rule} ${start}`, { file, line, rule, text: said })
  }
  for (const node of exportedWaits(src)) report('fixed-sleep', node)

  const checkMember = (name: string | undefined, node: ts.Node): void => {
    if (name == null) return
    if (CLIPBOARD.has(name)) report('clipboard', node)
    if (NESTED.has(name)) report('nested-steps', node)
  }
  /** A string's own `repeat`, which is no command. */
  const isTextRepeat = (node: Access): boolean =>
    accessName(src, node) === 'repeat' &&
    (src.checker.getTypeAtLocation(node.expression).flags &
      ts.TypeFlags.StringLike) !==
      0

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
    if (member === 'command') {
      member = args[0] == null ? undefined : constantString(src, args[0])
      if (member == null) report('command-name', node)
      checkMember(member, node)
      args = args.slice(1)
    }
    if (member === POINT_EXEMPT) return
    for (const arg of args) {
      if (fixedPoint(src, arg, member ?? '') != null) {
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
      // Under another name, its calls could not be read:
      if (name === 'command' && !isCalled) report('command-name', node)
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
  if (!exportsOnly) visit(src.root)
  return [...out.values()].sort((a, b) => a.line - b.line)
}
