import { parse } from '@babel/parser';
import traverseModule, { Binding, NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import fs from 'fs-extra';
import path from 'path';
import { isTechnicalAttribute, isTechnicalContext, isTextAttribute, markHelper, outsideLocaleSegment, placeDescription, setCurrentFile, TECHNICAL_KEYS, translatorFunction, translatorKind } from './context';
import { printFile } from '../core/print';
import { KeyRegistry } from './keys';
import { aliasImport, listSourceFiles, loadAliases, PathAliases, resolveImport } from './resolve';
import { capitalize, isTranslatableText, isUiString, jsxChildText, looksLikeClassNames, normalizeJsxText, toKeyPart, toNamespace } from './text';

// @babel/traverse and @babel/generator are CommonJS modules with a `default` export.
const traverse = ((traverseModule as unknown as { default?: typeof traverseModule }).default ?? traverseModule) as typeof traverseModule;

/** Object properties always treated as text in constants (others are translated when they look like UI text). */
export const DEFAULT_DATA_PROPS = [
  'title', 'subtitle', 'heading', 'label', 'name', 'description', 'text', 'content', 'message',
  'placeholder', 'alt', 'tooltip', 'caption', 'summary', 'question', 'answer', 'cta', 'buttonText',
  'badge', 'note', 'hint', 'helperText', 'errorMessage', 'successMessage', 'emptyText', 'quote',
];

const PARSER_PLUGINS: NonNullable<Parameters<typeof parse>[1]>['plugins'] = ['jsx', 'typescript', 'decorators-legacy', 'importAttributes', 'explicitResourceManagement'];
const TRANSLATOR_CALLEES = new Set(['t', 'localize', 'useTranslations', 'getTranslations']);
const TECHNICAL_CONST_NAME = /(URL|URI|PATH|ROUTE|KEY|_ID$|^ID$|ENDPOINT|REGEX|PATTERN|COLOR|CLASS|STYLE|EMAIL|PHONE|LOCALE|LANG|FORMAT|TOKEN|SECRET|VERSION|ENV|HOST|DOMAIN|PREFIX|SUFFIX|MIME|TYPE$|STATUS$|MODE$)/i;
const METADATA_TEXT_PATHS = /^(title|title\.default|title\.absolute|description|abstract|keywords(\.\d+)?|(openGraph|twitter)\.(title|description|images\.\d+\.alt)|appleWebApp\.title)$/;

export interface ScanOptions {
  /** Files to start from (absolute). */
  entries: string[];
  /** Also scan the files they import. */
  follow: boolean;
  /** Existing messages of the source locale (flattened "a.b.c" → text). */
  existing: Record<string, string>;
  /** When set, only these object properties are translated in constants. */
  dataProps?: string[];
  /** key_1, key_2… instead of keys derived from the text. */
  stableKeys: boolean;
  cwd?: string;
  /** All source files of the project (to find every use of a constant). Default: detected. */
  projectFiles?: string[];
  /** Where the localize() helper lives (absolute, without extension). */
  localizeModule?: string;
}

export interface Leftover {
  line: number;
  text: string;
  reason: string;
}

export interface FileResult {
  file: string;
  /** New source code, or null when the file is unchanged. */
  code: string | null;
  keys: string[];
  /** Texts that stay untranslated, with the reason. */
  leftovers: Leftover[];
  /** Dates, numbers or amounts formatted in a fixed language ('en-US'): the same in every language. */
  formats: Leftover[];
}

export interface ScanResult {
  files: FileResult[];
  /** New messages (flattened key → source text). */
  messages: Record<string, string>;
  errors: Array<{ file: string; message: string }>;
  /** The localize() helper must exist (constants were converted). */
  needsLocalize: boolean;
  /** A Server Action now calls getActionTranslations(): write i18n/action.ts. */
  needsAction: boolean;
}

// ── Namespaces ────────────────────────────────────────────────────────

const ROUTE_FILES = /^(page|layout|template|loading|error|not-found|default|global-error|global-not-found)$/;

/** app/[locale]/pricing/page.tsx → "Pricing", app/[locale]/page.tsx → "Home", components/PlanCard.tsx → "PlanCard". */
export function namespaceFor(file: string, cwd = process.cwd()): string {
  const relative = path.relative(cwd, file).replace(/\\/g, '/');
  const base = path.basename(relative).replace(/\.[cm]?[jt]sx?$/, '');
  if (ROUTE_FILES.test(base)) {
    const appIndex = relative.split('/').indexOf('app');
    const folders = relative.split('/').slice(appIndex + 1, -1);
    const segments = folders.filter((segment) => !/^\(.*\)$/.test(segment) && !/^\[.*\]$/.test(segment) && !segment.startsWith('@'));
    // (app)/error.tsx → AppError; a group's page is still the home page.
    const group = folders.filter((segment) => /^\(.*\)$/.test(segment)).pop()?.slice(1, -1);
    const route = segments.length ? segments.map((segment) => toNamespace(segment)).join('') : group && base !== 'page' ? toNamespace(group) : 'Home';
    return base === 'page' ? route : `${route}${capitalize(toKeyPart(base))}`;
  }
  if (base === 'index') return toNamespace(path.basename(path.dirname(relative)));
  return toNamespace(base);
}

export function isDataFile(file: string): boolean {
  const normalized = file.replace(/\\/g, '/');
  return /\/(constants|data|content|copy|texts?|config|site|navigation|nav|menu)\//.test(normalized) || /(?:^|\/)(constants|data|content|copy|texts?|config|site-config|siteConfig|site|navigation|nav|menu)\.[cm]?[jt]sx?$/.test(normalized);
}

// ── Helpers ───────────────────────────────────────────────────────────

function parseSource(source: string): t.File {
  return parse(source, { sourceType: 'module', plugins: PARSER_PLUGINS });
}

function programOf(ast: t.File): NodePath<t.Program> {
  let program: NodePath<t.Program> | null = null;
  traverse(ast, {
    Program(node) {
      program = node;
      node.stop();
    },
  });
  return program!;
}

function unwrap(node: t.Node | null | undefined): t.Node | null | undefined {
  let current = node;
  while (current && (t.isTSAsExpression(current) || t.isTSSatisfiesExpression(current) || t.isParenthesizedExpression(current) || t.isTSNonNullExpression(current) || t.isTypeCastExpression(current))) {
    current = current.expression;
  }
  return current;
}

function staticString(node: t.Node | null | undefined): string | null {
  const value = unwrap(node);
  if (t.isStringLiteral(value)) return value.value;
  if (t.isTemplateLiteral(value) && value.expressions.length === 0) return value.quasis[0]?.value.cooked ?? null;
  return null;
}

/** Key segment: identifiers keep their case (openGraph, buttonText), other names are normalized. */
function keySegment(value: string): string {
  if (/^[A-Z0-9_]+$/.test(value)) return toKeyPart(value.replace(/_/g, ' ')); // NAV_ITEMS → navItems
  return /^[A-Za-z][A-Za-z0-9]*$/.test(value) ? value : toKeyPart(value);
}

/** Expressions safe to pass as ICU values (strings, numbers, dates), not React elements. */
function isPrimitiveLike(expression: t.Node): boolean {
  const named = (name: string): boolean => !/(children|icon|element|node|component|content|slot|avatar|badge|image|img|logo|svg|render|jsx|button|link|trigger)$/i.test(name);
  if (t.isNumericLiteral(expression)) return true;
  // index + 1, total - done: arithmetic on values is a number.
  if (t.isBinaryExpression(expression) && ['+', '-', '*', '/', '%'].includes(expression.operator)) {
    const side = (node: t.Node): boolean => t.isNumericLiteral(node) || isPrimitiveLike(node);
    return side(expression.left) && side(expression.right) && (t.isNumericLiteral(expression.left) || t.isNumericLiteral(expression.right) || expression.operator !== '+');
  }
  if (t.isIdentifier(expression)) return named(expression.name);
  if ((t.isMemberExpression(expression) || t.isOptionalMemberExpression(expression)) && !expression.computed && t.isIdentifier(expression.property)) return named(expression.property.name);
  if (t.isCallExpression(expression) || t.isOptionalCallExpression(expression)) {
    const callee = expression.callee;
    if (t.isIdentifier(callee)) return /^(format|String|Number)/.test(callee.name);
    if ((t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) && t.isIdentifier(callee.property)) return /^(toLocale\w*|toFixed|toString|format\w*|join|toUpperCase|toLowerCase|trim)$/.test(callee.property.name);
  }
  return false;
}

function propertyName(property: t.ObjectProperty | t.ObjectMethod): string | null {
  if (property.computed) return null;
  if (t.isIdentifier(property.key)) return property.key.name;
  if (t.isStringLiteral(property.key)) return property.key.value;
  return null;
}

function tCall(key: string, values?: Array<[string, t.Expression]>): t.CallExpression {
  const args: t.Expression[] = [t.stringLiteral(key)];
  if (values?.length) {
    args.push(t.objectExpression(values.map(([name, expression]) => t.objectProperty(t.identifier(name), expression, false, t.isIdentifier(expression) && expression.name === name))));
  }
  return t.callExpression(t.identifier('t'), args);
}

/** `name`, or `name2`, `name3`… when already taken; the result is marked as taken. */
function uniqueName(name: string, used: Set<string>): string {
  let unique = name;
  for (let index = 2; used.has(unique); index++) unique = `${name}${index}`;
  used.add(unique);
  return unique;
}

/** n === 1 ? 'member' : 'members' (static words on both sides) → its parts, else null. */
function pluralOf(expression: t.Node): { counted: t.Expression; one: string; other: string } | null {
  const node = unwrap(expression);
  if (!t.isConditionalExpression(node)) return null;
  const parts = pluralParts(node);
  if (!parts) return null;
  const { counted, one, other } = parts;
  if (!isTranslatableText(one) || !isTranslatableText(other) || /[{}#<>]/.test(one + other)) return null;
  return { counted, one: one.trim(), other: other.trim() };
}

/**
 * n === 1 ? a : b, n !== 1 ? b : a, n > 1 ? b : a, n <= 1 ? a : b (also with 1 on the left) → the counted
 * value and the singular / plural strings, which may be empty ('' : 's'). Null for any other condition.
 */
function pluralParts(node: t.ConditionalExpression): { counted: t.Expression; one: string; other: string } | null {
  const { test, consequent, alternate } = node;
  if (!t.isBinaryExpression(test)) return null;
  const oneOnRight = t.isNumericLiteral(test.right, { value: 1 });
  const oneOnLeft = t.isNumericLiteral(test.left, { value: 1 });
  if (!oneOnRight && !oneOnLeft) return null;
  const counted = oneOnRight ? test.left : test.right;
  if (!t.isExpression(counted)) return null;
  // Normalize to "counted <op> 1".
  const flip: Record<string, string> = { '>': '<', '<': '>', '>=': '<=', '<=': '>=' };
  const operator = oneOnRight ? test.operator : (flip[test.operator] ?? test.operator);
  const first = staticString(consequent);
  const second = staticString(alternate);
  if (first === null || second === null) return null;
  if (['===', '==', '<='].includes(operator)) return { counted, one: first, other: second };
  if (['!==', '!=', '>'].includes(operator)) return { counted, one: second, other: first };
  return null;
}

const jsxName = (element: t.JSXElement): string => {
  const name = element.openingElement.name;
  return t.isJSXIdentifier(name) ? name.name : t.isJSXMemberExpression(name) ? name.property.name : '';
};

/** Elements that can sit inside a sentence and become a t.rich() tag. */
const INLINE_TAG = /^(a|Link|NextLink|strong|b|em|i|u|mark|small|span|abbr|sub|sup|s|del|ins|q|cite|time)$/;
const INLINE_TAG_NAME = (element: string): string => (/^(a|Link|NextLink)$/.test(element) ? 'link' : element.toLowerCase());

function placeholderName(expression: t.Node, used: Set<string>): string {
  let name = 'value';
  if (t.isBinaryExpression(expression)) return placeholderName(t.isNumericLiteral(expression.left) ? expression.right : expression.left, used); // index + 1 → {index}
  if (t.isIdentifier(expression)) name = expression.name;
  else if ((t.isMemberExpression(expression) || t.isOptionalMemberExpression(expression)) && t.isIdentifier(expression.property) && !expression.computed) name = expression.property.name;
  else if (t.isCallExpression(expression) && t.isMemberExpression(expression.callee) && t.isIdentifier(expression.callee.property)) {
    const method = expression.callee.property.name;
    const object = expression.callee.object;
    if (/^toLocaleTimeString$/.test(method)) name = 'time';
    else if (/^toLocale(Date)?String$|^toDateString$/.test(method)) name = /date/i.test(method) ? 'date' : t.isIdentifier(object) ? object.name : 'value';
    else if (/^(toFixed|toString|toUpperCase|toLowerCase|trim|join)$/.test(method)) name = t.isIdentifier(object) ? object.name : t.isMemberExpression(object) && t.isIdentifier(object.property) ? object.property.name : 'value';
    else name = method.replace(/^(get|to|format)/, '') || 'value';
  }
  name = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(name) ? keySegment(name) : name.charAt(0).toLowerCase() + name.slice(1); // TEAM_COUNT → teamCount
  if (!/^[A-Za-z_]\w*$/.test(name) || name === 't') name = 'value';
  return uniqueName(name, used);
}

/** `Hello ${user.name}!` or "Hello " + name → { text: "Hello {name}!", values } */
function interpolated(node: t.Node): { text: string; values: Array<[string, t.Expression]> } | null {
  const parts: Array<string | t.Expression> = [];
  const collect = (value: t.Node): boolean => {
    const current = unwrap(value);
    if (!current) return false;
    if (t.isStringLiteral(current)) parts.push(current.value);
    else if (t.isTemplateLiteral(current)) {
      current.quasis.forEach((quasi, index) => {
        parts.push(quasi.value.cooked ?? quasi.value.raw);
        const expression = current.expressions[index];
        if (expression) parts.push(expression as t.Expression);
      });
    } else if (t.isBinaryExpression(current) && current.operator === '+') {
      return collect(current.left) && collect(current.right);
    } else if (t.isExpression(current) && !t.isJSXElement(current) && !t.isJSXFragment(current)) {
      parts.push(current);
    } else return false;
    return true;
  };
  if (!collect(node)) return null;

  const literal = parts.filter((part): part is string => typeof part === 'string').join('');
  if (/[{}]/.test(literal)) return null;
  const values: Array<[string, t.Expression]> = [];
  const used = new Set<string>();
  let text = '';
  for (const part of parts) {
    if (typeof part === 'string') text += part;
    else if (t.isNumericLiteral(part)) text += String(part.value);
    else {
      // `${n} file${n === 1 ? '' : 's'}` → "{n, plural, one {# file} other {# files}}"
      const suffix = t.isConditionalExpression(part) ? pluralParts(part) : null;
      const word = suffix && /^\p{L}{0,4}$/u.test(suffix.one) && /^\p{L}{0,4}$/u.test(suffix.other) ? /(\p{L}+)$/u.exec(text) : null;
      if (suffix && word) {
        text = text.slice(0, word.index);
        let name = values.find(([, value]) => t.isNodesEquivalent(value, suffix.counted))?.[0];
        if (!name) {
          name = placeholderName(suffix.counted, used);
          values.push([name, suffix.counted]);
        }
        const number = new RegExp(`\\{${name}\\}(\\s*)$`).exec(text);
        const hash = number ? `#${number[1] ? ' ' : ''}` : '';
        if (number) text = text.slice(0, number.index);
        text += `{${name}, plural, one {${hash}${word[1]}${suffix.one}} other {${hash}${word[1]}${suffix.other}}}`;
        continue;
      }
      const name = placeholderName(part, used);
      values.push([name, part]);
      text += `{${name}}`;
    }
  }
  return { text: text.replace(/\s+/g, ' ').trim(), values };
}

/** The words of a message, without ICU arguments, plurals or rich-text tags: to judge whether it is text. */
function wordsOf(message: string): string {
  return message
    .replace(/\{\w+, plural, one \{([^{}]*)\} other \{([^{}]*)\}\}/g, ' $1 $2 ')
    .replace(/<\/?\w+>/g, ' ')
    .replace(/\{\w+\}|#/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const insideTranslatorCall = (node: NodePath): boolean =>
  Boolean(node.findParent((parent) => (parent.isCallExpression() || parent.isOptionalCallExpression()) && t.isIdentifier(parent.node.callee) && TRANSLATOR_CALLEES.has(parent.node.callee.name)));

const IGNORED_ELEMENTS = ['Trans', 'FormattedMessage', 'style', 'script', 'code', 'pre', 'kbd', 'samp', 'var', 'math', 'abbr'];

const stringAttribute = (element: t.JSXElement, name: string): string | null => {
  const attribute = element.openingElement.attributes.find((item): item is t.JSXAttribute => t.isJSXAttribute(item) && t.isJSXIdentifier(item.name, { name }));
  return attribute && t.isStringLiteral(attribute.value) ? attribute.value.value : null;
};

/** <option value="fr">Français</option> in a language picker: language names stay in their own language. */
function isLanguageOption(element: NodePath<t.JSXElement>): boolean {
  if (jsxName(element.node) !== 'option' || !/^[a-z]{2,3}([-_][A-Za-z]{2,4})?$/.test(stringAttribute(element.node, 'value') ?? '')) return false;
  const select = element.findParent((parent) => parent.isJSXElement() && jsxName(parent.node) === 'select') as NodePath<t.JSXElement> | null;
  return !!select && ['id', 'name', 'aria-label'].some((name) => /lang|locale/i.test(stringAttribute(select.node, name) ?? ''));
}

const insideIgnoredElement = (node: NodePath): boolean =>
  Boolean(node.findParent((parent) => parent.isJSXElement() && (IGNORED_ELEMENTS.includes(jsxName(parent.node)) || isLanguageOption(parent as NodePath<t.JSXElement>))));

/** The string is displayed as is: a JSX child or text attribute, possibly through ?: / && / || / ??. */
function rendersDirectly(node: NodePath): boolean {
  let child: NodePath = node;
  let parent = node.parentPath;
  while (parent && (parent.isConditionalExpression() || parent.isLogicalExpression() || parent.isParenthesizedExpression() || parent.isTSAsExpression())) {
    if (parent.isConditionalExpression() && child.key === 'test') return false;
    if (parent.isLogicalExpression() && child.key === 'left' && parent.node.operator === '&&') return false;
    child = parent;
    parent = parent.parentPath;
  }
  if (!parent?.isJSXExpressionContainer()) return false;
  const owner = parent.parentPath;
  if (owner?.isJSXElement() || owner?.isJSXFragment()) return true;
  if (owner?.isJSXAttribute()) {
    const name = t.isJSXIdentifier(owner.node.name) ? owner.node.name.name : '';
    return isTextAttribute(owner.parentPath.node as t.JSXOpeningElement, name);
  }
  return false;
}

/** dangerouslySetInnerHTML={{ __html: '…' }}: HTML must be translated with t.raw() / t.markup(). */
function htmlString(node: NodePath): boolean {
  return Boolean(node.findParent((parent) => parent.isObjectProperty() && t.isIdentifier(parent.node.key, { name: '__html' })));
}

/** In a JSX attribute that never holds text (className, href, key…). */
function inTechnicalAttribute(node: NodePath): boolean {
  const attribute = node.findParent((parent) => parent.isJSXAttribute()) as NodePath<t.JSXAttribute> | null;
  if (!attribute) return false;
  const name = t.isJSXIdentifier(attribute.node.name) ? attribute.node.name.name : '';
  const element = attribute.parentPath.node as t.JSXOpeningElement;
  return isTechnicalAttribute(name) || !isTextAttribute(element, name);
}

/**
 * A variable holding a string is used as a value (not only displayed) when it is compared, used as an
 * object key, passed to a technical call/attribute… Truthiness tests (`error && …`, `a ? b : c`) do not count.
 */
function refIsValueUse(ref: NodePath, depth: number): boolean {
  let child: NodePath = ref;
  let parent = ref.parentPath;
  while (parent && (parent.isParenthesizedExpression() || parent.isTSAsExpression() || parent.isTSNonNullExpression() || parent.isLogicalExpression() || parent.isConditionalExpression())) {
    if (parent.isConditionalExpression() && child.key === 'test') return false;
    if (parent.isLogicalExpression() && child.key === 'left' && parent.node.operator !== '??') return false;
    child = parent;
    parent = parent.parentPath;
  }
  if (!parent) return false;
  if (parent.isUnaryExpression({ operator: '!' })) return false;
  if (parent.isBinaryExpression() && parent.node.operator !== '+') return true;
  if (parent.isSwitchStatement()) return true;
  if ((parent.isMemberExpression() || parent.isOptionalMemberExpression()) && child.key === 'property' && parent.node.computed) return true;
  if (parent.isMemberExpression() && child.key === 'object') return false; // label.length, label.toUpperCase()…
  if (parent.isJSXExpressionContainer()) return inTechnicalAttribute(parent);
  if (parent.isVariableDeclarator() && t.isIdentifier(parent.node.id)) return depth < 3 && bindingIsValue(parent.scope.getBinding(parent.node.id.name), depth + 1);
  if (parent.isCallExpression() || parent.isNewExpression() || parent.isObjectProperty() || parent.isArrayExpression()) return isTechnicalContext(child);
  return false;
}

function bindingIsValue(binding: Binding | undefined, depth: number): boolean {
  return realReferences(binding).some((ref) => refIsValueUse(ref, depth));
}

/** Binding of the state variable of `const [x, setX] = useState(…)` from the useState call or the setter. */
function stateBinding(node: NodePath<t.CallExpression>): Binding | undefined {
  const callee = node.node.callee;
  let declarator: NodePath | null | undefined = null;
  if (t.isIdentifier(callee) && /^(useState|useReducer|useRef)$/.test(callee.name)) declarator = node.parentPath;
  else if (t.isIdentifier(callee) && /^set[A-Z]/.test(callee.name)) {
    const setter = node.scope.getBinding(callee.name);
    declarator = setter?.path.isVariableDeclarator() ? setter.path : setter?.path.parentPath;
  }
  if (!declarator?.isVariableDeclarator()) return undefined;
  const pattern = declarator.node.id;
  if (t.isArrayPattern(pattern) && t.isIdentifier(pattern.elements[0])) return node.scope.getBinding(pattern.elements[0].name);
  return undefined;
}

/** True when the string ends up compared, used as a key or passed to a technical attribute (through a variable or React state). */
function usedAsValue(node: NodePath, depth = 0): boolean {
  if (depth > 3) return false;
  let current: NodePath = node;
  let parent = node.parentPath;
  while (parent && (parent.isConditionalExpression() || parent.isLogicalExpression() || parent.isParenthesizedExpression() || parent.isTSAsExpression())) {
    current = parent;
    parent = parent.parentPath;
  }
  if (!parent) return false;

  if (parent.isVariableDeclarator() && t.isIdentifier(parent.node.id) && current.key === 'init') {
    return bindingIsValue(parent.scope.getBinding(parent.node.id.name), depth);
  }
  // useState('All') / setFilter('All') → is `filter` compared somewhere?
  if (parent.isCallExpression() && current.listKey === 'arguments') {
    const state = stateBinding(parent);
    if (state) return bindingIsValue(state, depth);
  }
  // ['A', 'B'] inside a component: only translated when rendered (map / join / JSX)
  if (parent.isArrayExpression()) {
    const array = parent;
    const owner = array.parentPath;
    if (owner?.isMemberExpression() && t.isIdentifier(owner.node.property) && ['map', 'flatMap', 'forEach', 'join'].includes(owner.node.property.name)) return false;
    if (owner?.isVariableDeclarator() && t.isIdentifier(owner.node.id)) {
      const refs = realReferences(owner.scope.getBinding(owner.node.id.name));
      return refs.length === 0 || !refs.every((ref) => {
        const member = ref.parentPath;
        if (member?.isMemberExpression() && t.isIdentifier(member.node.property) && ['map', 'flatMap', 'forEach', 'join', 'slice', 'filter', 'at'].includes(member.node.property.name)) return true;
        return Boolean(ref.parentPath?.isJSXExpressionContainer());
      });
    }
    if (owner?.isObjectProperty() || owner?.isArrayExpression() || owner?.isJSXExpressionContainer()) return false;
    return true;
  }
  return false;
}

/** A string written over several lines in code is an AI prompt, a script or a template, not an interface text. */
const isPromptText = (node: t.Node | null | undefined): boolean =>
  (t.isTemplateLiteral(node) || t.isStringLiteral(node)) && !!node.loc && node.loc.end.line - node.loc.start.line >= 3;
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, 80);

// ── Constants (module level) ──────────────────────────────────────────

interface DataContext {
  keys: KeyRegistry;
  props: Set<string> | null;
  added: string[];
}

function isDataText(text: string, propName: string | null, props: Set<string> | null): boolean {
  if (propName !== null) {
    if (props) return props.has(propName) && isTranslatableText(text);
    // role/position: an ARIA role or a CSS position is one token, a job title is words ("Head of Product").
    if (/^(role|position)$/i.test(propName)) return /\s/.test(text.trim()) && isUiString(text) && !looksLikeClassNames(text);
    if (TECHNICAL_KEYS.test(propName)) return false;
    return DEFAULT_DATA_PROPS.includes(propName) ? isTranslatableText(text) : isUiString(text);
  }
  return isUiString(text);
}

const RECORD_KEYS = /^(id|_id|uuid|slug|key)$/;

/** Fields of a record that hold data rather than UI text: kept as they are (same rule as walkData). */
const isRecordDataField = (object: t.ObjectExpression, name: string): boolean =>
  object.properties.some((property) => t.isObjectProperty(property) && RECORD_KEYS.test(propertyName(property) ?? '')) &&
  !DEFAULT_DATA_PROPS.includes(name) &&
  !/^(role|position)$/i.test(name);

/** The string is the value of such a field. */
function isRecordValue(node: NodePath): boolean {
  const property = node.parentPath;
  if (!property?.isObjectProperty() || node.key !== 'value' || !property.parentPath?.isObjectExpression()) return false;
  const name = propertyName(property.node);
  return !!name && isRecordDataField(property.parentPath.node, name);
}

type CountContext ={ props: Set<string> | null; isKey: (value: string) => boolean; count: { n: number }; textProps?: Set<string>; stack?: string[] };

/** Counts (dry) or converts (with keys) the translatable strings of a constant. */
function walkData(node: t.Node, keyPath: string, ctx: DataContext | CountContext, propName: string | null, replace: (value: t.Expression) => void): void {
  const value = unwrap(node);
  if (!value) return;
  const text = staticString(value);
  if (text !== null) {
    if ('count' in ctx) {
      if (ctx.isKey(text) || isDataText(text, propName, ctx.props)) {
        ctx.count.n++;
        ctx.stack?.forEach((name) => ctx.textProps?.add(name));
      }
      return;
    }
    if (ctx.keys.isKey(text) || !isDataText(text, propName, ctx.props)) return;
    const key = ctx.keys.forPath(keyPath, text.trim());
    ctx.added.push(key);
    replace(t.stringLiteral(key));
    return;
  }
  if (t.isObjectExpression(value)) {
    // A record ({ id: 'inv_1', client: 'Northwind Studio', … }) holds data: only its UI text fields are translated.
    for (const property of value.properties) {
      if (!t.isObjectProperty(property)) continue;
      const name = propertyName(property);
      if (!name) continue;
      if (!ctx.props && staticString(property.value) !== null && isRecordDataField(value, name)) continue;
      if ('count' in ctx) ctx.stack?.push(name);
      walkData(property.value, `${keyPath}.${keySegment(name)}`, ctx, name, (next) => {
        property.value = next;
        property.shorthand = false;
      });
      if ('count' in ctx) ctx.stack?.pop();
    }
    return;
  }
  if (t.isArrayExpression(value)) {
    value.elements.forEach((item, index) => {
      if (!item || t.isSpreadElement(item)) return;
      let segment = String(index);
      const inner = unwrap(item);
      // Readable keys: columns.invoice rather than columns.0, questions.canIChangePlans rather than questions.0.
      if (t.isObjectExpression(inner)) {
        for (const prop of ['id', 'slug', 'key', 'value', 'name', 'title', 'label', ...DEFAULT_DATA_PROPS]) {
          const found = inner.properties.find((p): p is t.ObjectProperty => t.isObjectProperty(p) && propertyName(p) === prop);
          const identity = found ? staticString(found.value) : null;
          if (identity) {
            segment = toKeyPart(identity, 30);
            break;
          }
        }
      } else {
        const text = staticString(inner);
        if (text?.trim()) segment = toKeyPart(text, 30);
      }
      walkData(item, `${keyPath}.${segment}`, ctx, null, (next) => {
        value.elements[index] = next;
      });
    });
  }
}

/** Babel also lists the declaration itself and `export` statements among the references: keep real uses only. */
function realReferences(binding: Binding | undefined): NodePath[] {
  if (!binding) return [];
  return binding.referencePaths.filter((ref) => {
    if (ref.node === binding.identifier || ref.isExportNamedDeclaration() || ref.isExportDefaultDeclaration()) return false;
    const parent = ref.parentPath;
    if (!parent) return false;
    if (parent.isExportSpecifier() || parent.isExportNamedDeclaration() || parent.isExportDefaultDeclaration()) return false;
    if (parent.isVariableDeclarator() && ref.key === 'id') return false;
    if (ref.findParent((item) => item.isTSTypeQuery() || item.isTSTypeReference() || item.isTSQualifiedName())) return false;
    return true;
  });
}

interface Candidate {
  file: string;
  name: string;
  exported: boolean;
  line: number;
  /** null = can be converted; otherwise why not. */
  blocker: string | null;
  derived: boolean;
}

type ConstId = string; // `${file}::${name}`
const constId = (file: string, name: string): ConstId => `${file}::${name}`;

/** Top-level `const X = { … } | [ … ] | "text"` holding translatable strings (or keys from an earlier scan). */
function findCandidates(file: string, ast: t.File, props: Set<string> | null, isKey: (value: string) => boolean): Array<{ name: string; exported: boolean; line: number; declarator: t.VariableDeclarator; textProps: Set<string> }> {
  const found: Array<{ name: string; exported: boolean; line: number; declarator: t.VariableDeclarator; textProps: Set<string> }> = [];
  for (const statement of ast.program.body) {
    const exported = t.isExportNamedDeclaration(statement);
    const declaration = exported ? (statement as t.ExportNamedDeclaration).declaration : statement;
    if (!t.isVariableDeclaration(declaration) || declaration.kind !== 'const') continue;
    for (const declarator of declaration.declarations) {
      if (!t.isIdentifier(declarator.id) || !declarator.init) continue;
      const init = unwrap(declarator.init);
      const isLiteralString = staticString(init) !== null;
      if (!t.isObjectExpression(init) && !t.isArrayExpression(init) && !isLiteralString) continue;
      if (isLiteralString && TECHNICAL_CONST_NAME.test(declarator.id.name)) continue;
      if (declarator.id.name === 'metadata' || declarator.id.name === 'viewport' || declarator.id.name === 'config') continue;
      const count = { n: 0 };
      const textProps = new Set<string>();
      walkData(declarator.init, '', { props, isKey, count, textProps, stack: [] }, null, () => undefined);
      if (count.n > 0) found.push({ name: declarator.id.name, exported, line: declarator.loc?.start.line ?? 0, declarator, textProps });
    }
  }
  return found;
}

const NEXT_EXPORTS = /^(generateMetadata|generateStaticParams|generateViewport|generateImageMetadata|generateSitemaps|middleware|proxy|GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/;

export interface HelperCandidate {
  name: string;
  line: number;
  arity: number;
  path: NodePath<t.Function>;
}

/** Visible text inside a function (JSX text or UI strings outside technical positions). */
function containsText(fn: NodePath<t.Function>): boolean {
  let found = false;
  fn.traverse({
    JSXText(node) {
      if (isTranslatableText(normalizeJsxText(node.node.value)) && !insideIgnoredElement(node)) {
        found = true;
        node.stop();
      }
    },
    'StringLiteral|TemplateLiteral'(pathNode: NodePath) {
      const node = pathNode as NodePath<t.StringLiteral | t.TemplateLiteral>;
      if (node.parentPath?.isTemplateLiteral() || node.parentPath?.isTaggedTemplateExpression()) return;
      const text = t.isStringLiteral(node.node) ? node.node.value : node.node.quasis.map((quasi) => quasi.value.cooked ?? '').join(' ');
      if (!isUiString(text.trim()) || insideTranslatorCall(node) || inTechnicalAttribute(node) || isTechnicalContext(node) || usedAsValue(node)) return;
      if (node.parentPath?.isJSXAttribute()) {
        const attribute = node.parentPath as NodePath<t.JSXAttribute>;
        const name = t.isJSXIdentifier(attribute.node.name) ? attribute.node.name.name : '';
        if (!isTextAttribute(attribute.parentPath.node as t.JSXOpeningElement, name)) return;
      }
      found = true;
      node.stop();
    },
  });
  return found;
}

/**
 * Top-level functions that are not components or hooks but contain visible text
 * (statusText(s), renderRow(x), formatCount(n)…): they can receive `t` from their callers.
 */
export function findHelpers(program: NodePath<t.Program>): HelperCandidate[] {
  const found: HelperCandidate[] = [];
  // Server Actions run on the server for a request: they are reported, not converted.
  if (program.node.directives.some((directive) => directive.value.value === 'use server')) return found;
  for (const statement of program.get('body')) {
    const declaration = statement.isExportNamedDeclaration() ? (statement.get('declaration') as NodePath) : statement;
    const functions: Array<[string, NodePath<t.Function>]> = [];
    if (declaration?.isFunctionDeclaration() && declaration.node.id) functions.push([declaration.node.id.name, declaration]);
    if (declaration?.isVariableDeclaration()) {
      for (const declarator of declaration.get('declarations')) {
        const init = declarator.get('init');
        if (t.isIdentifier(declarator.node.id) && (init.isArrowFunctionExpression() || init.isFunctionExpression())) functions.push([declarator.node.id.name, init as NodePath<t.Function>]);
      }
    }
    for (const [name, fn] of functions) {
      if (/^[A-Z]/.test(name) || /^use[A-Z0-9]/.test(name) || NEXT_EXPORTS.test(name) || fn.node.generator) continue;
      if (translatorKind(fn)) continue;
      if (fn.node.params.some((param) => t.isRestElement(param))) continue;
      if (fn.scope.getOwnBinding('t')) continue; // already receives or declares a translator
      if (!containsText(fn)) continue;
      found.push({ name, line: fn.node.loc?.start.line ?? 0, arity: fn.node.params.length, path: fn });
    }
  }
  return found;
}

/** The top-level function (by name) containing a node, if any. */
function topLevelFunctionName(node: NodePath): string | null {
  let fn = node.getFunctionParent();
  while (fn?.getFunctionParent()) fn = fn.getFunctionParent();
  if (!fn) return null;
  const parent = fn.parentPath;
  if (fn.isFunctionDeclaration() && fn.node.id && (parent?.isProgram() || parent?.isExportNamedDeclaration())) return fn.node.id.name;
  if (parent?.isVariableDeclarator() && t.isIdentifier(parent.node.id) && !parent.getFunctionParent()) return parent.node.id.name;
  return null;
}

type RefKind = { kind: 'ok' } | { kind: 'technical' } | { kind: 'derived'; name: string } | { kind: 'helper'; name: string } | { kind: 'blocked'; reason: string };

const ITERATORS = new Set(['map', 'flatMap', 'forEach', 'some', 'every']);

/**
 * siteConfig.url, NAV_ITEMS.map((item) => item.href): a use that only reads properties holding no translated
 * text sees the same values before and after the conversion, so it needs no translator.
 */
export function readsOnlyTechnical(ref: NodePath, textProps: Set<string>): boolean {
  const member = ref.parentPath;
  if (!member?.isMemberExpression() || ref.key !== 'object' || member.node.computed || !t.isIdentifier(member.node.property)) return false;
  const prop = member.node.property.name;
  if (ITERATORS.has(prop)) {
    const call = member.parentPath;
    if (!call?.isCallExpression() || member.key !== 'callee') return false;
    const callback = call.get('arguments')[0];
    if (!callback || !(callback.isArrowFunctionExpression() || callback.isFunctionExpression())) return false;
    const param = (callback as NodePath<t.Function>).get('params')[0];
    if (!param) return true;
    if (param.isObjectPattern()) return param.node.properties.every((item: t.ObjectProperty | t.RestElement) => t.isObjectProperty(item) && !item.computed && t.isIdentifier(item.key) && !textProps.has(item.key.name));
    if (!param.isIdentifier()) return false;
    return realReferences(callback.scope.getBinding(param.node.name)).every((use) => readsOnlyTechnical(use, textProps));
  }
  // Array and string methods (join, at, find, slice…) hand the texts on.
  if (prop in Array.prototype || prop in String.prototype || prop in Object.prototype) return prop === 'length';
  return !textProps.has(prop);
}

/**
 * Where a reference is: inside a component/hook (fine), inside a helper that may receive `t` (fine if that
 * helper is converted), in another module-level constant (follow it) or elsewhere (blocker).
 */
function classifyReference(ref: NodePath, isHelper: boolean, helperNames: Set<string>, textProps?: Set<string>): RefKind {
  if (ref.findParent((parent) => parent.isTSTypeQuery() || parent.isTSTypeReference())) return { kind: 'ok' };
  if (ref.parentPath?.isExportSpecifier()) return { kind: 'ok' }; // re-export, followed separately
  if (!isHelper && textProps && readsOnlyTechnical(ref, textProps)) return { kind: 'technical' };
  const line = ref.node.loc?.start.line;
  const at = line ? ` (line ${line})` : '';
  if (isHelper) {
    const call = ref.parentPath;
    if (!(call?.isCallExpression() && ref.key === 'callee')) return { kind: 'blocked', reason: `passed as a value${at}` };
    if (call.node.arguments.some((arg) => t.isSpreadElement(arg))) return { kind: 'blocked', reason: `called with ...spread arguments${at}` };
  }
  if (translatorFunction(ref)) return { kind: 'ok' };
  const owner = topLevelFunctionName(ref);
  if (owner && helperNames.has(owner)) return { kind: 'helper', name: owner };
  // export const metadata = { title: siteConfig.name }: read by Next.js, never by your code.
  const nextExport = ref.findParent((parent) => parent.isVariableDeclarator() && t.isIdentifier(parent.node.id) && /^(metadata|viewport|config)$/.test(parent.node.id.name) && parent.parentPath?.parentPath?.isExportNamedDeclaration() === true) as NodePath<t.VariableDeclarator> | null;
  if (nextExport && !ref.getFunctionParent()) {
    const name = (nextExport.node.id as t.Identifier).name;
    if (!isHelper && name === 'metadata' && t.isObjectExpression(unwrap(nextExport.node.init)) && !outsideLocaleSegment()) return { kind: 'ok' }; // becomes generateMetadata()
    return { kind: 'blocked', reason: `read by Next.js in export const ${name}${outsideLocaleSegment() ? ' outside app/[locale]' : ''}${at}` };
  }
  if (!isHelper && !ref.getFunctionParent()) {
    // export const FEATURED = PLANS[0] → FEATURED holds keys too: follow its own uses.
    const declarator = ref.findParent((parent) => {
      if (!parent.isVariableDeclarator()) return false;
      const declaration = parent.parentPath;
      return Boolean(declaration?.parentPath?.isProgram() || declaration?.parentPath?.isExportNamedDeclaration());
    }) as NodePath<t.VariableDeclarator> | null;
    if (declarator && t.isIdentifier(declarator.node.id)) return { kind: 'derived', name: declarator.node.id.name };
  }
  return { kind: 'blocked', reason: `${isHelper ? 'called' : 'used'} ${placeDescription(ref)}${at}` };
}
interface ParsedFile {
  source: string;
  ast: t.File;
  program: NodePath<t.Program>;
}

interface ProjectAnalysis {
  /** Constants converted to keys (and module-level constants derived from them). */
  converted: Set<ConstId>;
  /** Helper functions converted to receive `t`, with their number of parameters. */
  helpers: Map<ConstId, number>;
  /** Files that only need their uses of converted constants / helpers updated. */
  wrapOnly: Set<string>;
  blockers: Map<ConstId, string>;
  /** Properties of each candidate constant that lead to translated texts. */
  textProps: Map<ConstId, Set<string>>;
}

function analyseConstants(transform: string[], parsed: Map<string, ParsedFile>, aliases: PathAliases, cwd: string, props: Set<string> | null, isKey: (value: string) => boolean): ProjectAnalysis {
  const candidates = new Map<ConstId, Candidate>();
  const textProps = new Map<ConstId, Set<string>>();
  const helperCandidates = new Map<ConstId, HelperCandidate>();
  for (const file of transform) {
    const entry = parsed.get(file);
    if (!entry) continue;
    setCurrentFile(file);
    for (const candidate of findCandidates(file, entry.ast, props, isKey)) {
      candidates.set(constId(file, candidate.name), { file, name: candidate.name, exported: candidate.exported, line: candidate.line, blocker: null, derived: false });
      textProps.set(constId(file, candidate.name), candidate.textProps);
    }
    for (const helper of findHelpers(entry.program)) helperCandidates.set(constId(file, helper.name), helper);
  }
  const helperNamesOf = (file: string): Set<string> => new Set([...helperCandidates.keys()].filter((id) => id.startsWith(`${file}::`)).map((id) => id.split('::')[1]));

  // Import graph: which local bindings of which files point to (file, exportName)?
  const importers = new Map<ConstId, Array<{ file: string; local: string; namespace?: string }>>();
  const addImporter = (target: ConstId, entry: { file: string; local: string; namespace?: string }): void => {
    importers.set(target, [...(importers.get(target) ?? []), entry]);
  };
  const reexports: Array<{ from: ConstId; to: ConstId }> = [];
  for (const [file, entry] of parsed) {
    for (const statement of entry.ast.program.body) {
      if (t.isImportDeclaration(statement) && statement.importKind !== 'type') {
        const target = resolveImport(file, statement.source.value, aliases, cwd);
        if (!target) continue;
        for (const specifier of statement.specifiers) {
          if (t.isImportSpecifier(specifier)) {
            const imported = t.isIdentifier(specifier.imported) ? specifier.imported.name : specifier.imported.value;
            addImporter(constId(target, imported), { file, local: specifier.local.name });
          } else if (t.isImportNamespaceSpecifier(specifier)) {
            addImporter(constId(target, '*'), { file, local: specifier.local.name, namespace: specifier.local.name });
          }
        }
      }
      if ((t.isExportNamedDeclaration(statement) || t.isExportAllDeclaration(statement)) && statement.source) {
        const target = resolveImport(file, statement.source.value, aliases, cwd);
        if (!target) continue;
        if (t.isExportAllDeclaration(statement)) reexports.push({ from: constId(target, '*'), to: constId(file, '*') });
        else {
          for (const specifier of statement.specifiers) {
            if (!t.isExportSpecifier(specifier)) continue;
            const local = specifier.local.name;
            const exported = t.isIdentifier(specifier.exported) ? specifier.exported.name : specifier.exported.value;
            reexports.push({ from: constId(target, local), to: constId(file, exported) });
          }
        }
      }
    }
  }

  /** Every (file, name) through which a constant can be imported (barrel files included). */
  const exportNames = (id: ConstId): ConstId[] => {
    const names = [id];
    for (let index = 0; index < names.length; index++) {
      const [file, name] = names[index].split('::');
      for (const reexport of reexports) {
        const [fromFile, fromName] = reexport.from.split('::');
        if (fromFile !== file) continue;
        const to = fromName === '*' ? constId(reexport.to.split('::')[0], name) : fromName === name ? reexport.to : null;
        if (to && !names.includes(to)) names.push(to);
      }
    }
    return names;
  };

  const referencesOf = (id: ConstId): Array<{ file: string; ref: NodePath }> => {
    const [file, name] = id.split('::');
    const refs: Array<{ file: string; ref: NodePath }> = [];
    const own = parsed.get(file);
    for (const ref of realReferences(own?.program.scope.getBinding(name))) refs.push({ file, ref });
    for (const alias of exportNames(id)) {
      const [aliasFile, aliasName] = alias.split('::');
      for (const importer of [...(importers.get(alias) ?? []), ...(importers.get(constId(aliasFile, '*')) ?? [])]) {
        const entry = parsed.get(importer.file);
        const binding = entry?.program.scope.getBinding(importer.local);
        for (const ref of realReferences(binding)) {
          if (importer.namespace) {
            const member = ref.parentPath;
            if (member?.isMemberExpression() && t.isIdentifier(member.node.property, { name: aliasName })) refs.push({ file: importer.file, ref: member });
          } else refs.push({ file: importer.file, ref });
        }
      }
    }
    return refs;
  };

  const rel = (file: string): string => path.relative(cwd, file).replace(/\\/g, '/');
  const blockers = new Map<ConstId, string>();
  const wrapFiles = new Set<string>();

  // 1. Helpers: converted when every call is in a component/hook or in another converted helper.
  const helperRefs = new Map<ConstId, Array<{ file: string; kind: RefKind }>>();
  for (const [id] of helperCandidates) {
    helperRefs.set(id, referencesOf(id).map(({ file, ref }) => {
      setCurrentFile(file);
      return { file, kind: classifyReference(ref, true, helperNamesOf(file)) };
    }));
  }
  const alive = new Set(helperCandidates.keys());
  for (let changed = true; changed;) {
    changed = false;
    for (const id of [...alive]) {
      const refs = helperRefs.get(id) ?? [];
      let reason: string | null = refs.length === 0 ? 'not used in the scanned code' : null;
      for (const { file, kind } of refs) {
        if (reason) break;
        if (kind.kind === 'blocked') reason = `${kind.reason} in ${rel(file)}`;
        if (kind.kind === 'helper' && !alive.has(constId(file, kind.name))) reason = `called by ${kind.name}(), which cannot receive t either`;
      }
      if (reason) {
        alive.delete(id);
        blockers.set(id, reason);
        changed = true;
      }
    }
  }
  const helpers = new Map<ConstId, number>();
  for (const id of alive) {
    helpers.set(id, helperCandidates.get(id)!.arity);
    for (const { file } of helperRefs.get(id) ?? []) wrapFiles.add(file);
  }
  const isConvertedHelper = (file: string, name: string): boolean => alive.has(constId(file, name));

  // 2. Constants, following module-level constants derived from converted ones.
  const converted = new Set<ConstId>();
  const decide = (id: ConstId, seen: Set<ConstId>, files: Set<string>): string | null => {
    if (seen.has(id)) return null;
    seen.add(id);
    const refs = referencesOf(id);
    if (refs.length === 0) return 'not used in the scanned code';
    const derived: ConstId[] = [];
    for (const { file, ref } of refs) {
      setCurrentFile(file);
      const kind = classifyReference(ref, false, helperNamesOf(file), textProps.get(id));
      if (kind.kind === 'technical') continue;
      if (kind.kind === 'blocked') return `${kind.reason} in ${rel(file)}`;
      if (kind.kind === 'helper' && !isConvertedHelper(file, kind.name)) return `used in ${kind.name}(), which cannot receive t (${blockers.get(constId(file, kind.name)) ?? 'see above'})`;
      if (kind.kind === 'derived') derived.push(constId(file, kind.name));
      else files.add(file);
    }
    for (const child of derived) {
      const reason = decide(child, seen, files);
      if (reason && reason !== 'not used in the scanned code') return reason;
    }
    derived.forEach((child) => converted.add(child));
    return null;
  };

  for (const [id] of candidates) {
    const files = new Set<string>();
    const reason = decide(id, new Set(), files);
    if (reason) blockers.set(id, reason);
    else {
      converted.add(id);
      files.forEach((file) => wrapFiles.add(file));
    }
  }

  const wrapOnly = new Set([...wrapFiles].filter((file) => !transform.includes(file)));
  return { converted, helpers, wrapOnly, blockers, textProps };
}

// ── File transform ────────────────────────────────────────────────────

export interface ConvertedName {
  local: string;
  member: string | null;
  fn: boolean;
  arity: number;
  textProps?: Set<string>;
}

export interface ProjectContext {
  keys: KeyRegistry;
  options: ScanOptions & { cwd: string };
  aliases: PathAliases;
  analysis: ProjectAnalysis;
  /** Every name a converted constant is imported under, per file: local name → true */
  importedConverted: (file: string, ast: t.File) => Map<string, ConvertedName>;
}

function importModulePath(fromFile: string, absoluteModule: string, aliases: PathAliases): string {
  const aliased = aliasImport(absoluteModule, aliases);
  if (aliased) return aliased; // "@/i18n/localize", like the rest of the project
  let result = path.relative(path.dirname(fromFile), absoluteModule).replace(/\\/g, '/');
  if (!result.startsWith('.')) result = `./${result}`;
  return result;
}

function ensureImport(ast: t.File, source: string, name: string): void {
  const existing = ast.program.body.find((node): node is t.ImportDeclaration => t.isImportDeclaration(node) && node.source.value === source && node.importKind !== 'type');
  if (existing) {
    const has = existing.specifiers.some((specifier) => t.isImportSpecifier(specifier) && t.isIdentifier(specifier.imported) && specifier.imported.name === name);
    if (!has) existing.specifiers.push(t.importSpecifier(t.identifier(name), t.identifier(name)));
    return;
  }
  const declaration = t.importDeclaration([t.importSpecifier(t.identifier(name), t.identifier(name))], t.stringLiteral(source));
  const body = ast.program.body;
  let index = 0;
  while (index < body.length && t.isImportDeclaration(body[index])) index++;
  body.splice(index, 0, declaration);
}

interface TranslatorInfo {
  /** Namespace of an existing `const t = useTranslations('Home')`: keys are written relative to it. */
  prefix: string | null;
  /** `t` already exists in the function (or is a parameter of a helper). */
  declared: boolean;
  /** Name of a translator without namespace (for localize() and helper calls). */
  root: string;
  conflict?: string;
}

/** Namespace passed to useTranslations('X') / getTranslations('X' | { namespace: 'X' }). */
function translatorNamespace(call: t.CallExpression): string | null | undefined {
  const arg = call.arguments[0];
  if (!arg) return null;
  if (t.isStringLiteral(arg)) return arg.value;
  if (t.isObjectExpression(arg)) {
    const ns = arg.properties.find((p): p is t.ObjectProperty => t.isObjectProperty(p) && t.isIdentifier(p.key, { name: 'namespace' }));
    if (!ns) return null;
    return t.isStringLiteral(ns.value) ? ns.value.value : undefined;
  }
  return undefined; // dynamic namespace: cannot be used safely
}

function translatorInfo(fn: NodePath<t.Function>): TranslatorInfo {
  if (translatorKind(fn) === 'helper') return { prefix: null, declared: true, root: 't' };
  const binding = fn.scope.getOwnBinding('t');
  if (!binding) return { prefix: null, declared: false, root: 't' };
  const declarator = binding.path;
  const init = declarator.isVariableDeclarator() && t.isIdentifier(declarator.node.id) ? unwrap(declarator.node.init) : null;
  const call = t.isAwaitExpression(init) ? init.argument : init;
  if (t.isCallExpression(call) && t.isIdentifier(call.callee) && ['useTranslations', 'getTranslations'].includes(call.callee.name)) {
    const ns = translatorNamespace(call);
    if (ns === undefined) return { prefix: null, declared: true, root: 'tRoot', conflict: 't uses a dynamic namespace' };
    return ns ? { prefix: ns, declared: true, root: 'tRoot' } : { prefix: null, declared: true, root: 't' };
  }
  return { prefix: null, declared: true, root: 't', conflict: 'this component already has its own "t" (another i18n library?): rename it, then scan again' };
}

export function transformFile(file: string, entry: ParsedFile, ctx: ProjectContext, wrapOnly: boolean): FileResult {
  const result: FileResult = { file, code: null, keys: [], leftovers: [], formats: [] };
  const { ast, program } = entry;
  setCurrentFile(file);
  const namespace = namespaceFor(file, ctx.options.cwd);
  const needsT = new Set<NodePath<t.Function>>();
  const needsRoot = new Set<NodePath<t.Function>>();
  const infos = new Map<t.Node, TranslatorInfo>();
  /** Helpers that could not be converted, with the reason (used by the report). */
  const helperBlockers = new Map<t.Node, string>();
  let changed = false;
  let needsLocalize = false;
  const reported = new Set<t.Node>();

  const infoOf = (fn: NodePath<t.Function>): TranslatorInfo => {
    let info = infos.get(fn.node);
    if (!info) {
      info = translatorInfo(fn);
      infos.set(fn.node, info);
    }
    return info;
  };

  const sourceLines = entry.source.split('\n');
  const ignoredFile = /\/[/*].*addongo-ignore-file\b/.test(entry.source);
  /** `addongo-ignore` in a comment on the line or the line above: a reported text that is not for users. */
  const lineIgnored = (line: number): boolean => ignoredFile || [line - 1, line - 2].some((index) => /\/[/*].*addongo-ignore\b/.test(sourceLines[index] ?? ''));

  const leftover = (node: NodePath | t.Node, text: string, reason: string): void => {
    const raw = 'node' in node ? node.node : node;
    if (reported.has(raw)) return;
    reported.add(raw);
    const line = raw.loc?.start.line ?? 0;
    if (isPromptText(raw) || lineIgnored(line)) return;
    result.leftovers.push({ line, text: oneLine(text), reason });
  };

  /** Function providing `t` for this node, or null when `t` cannot be used here (with a leftover). */
  const claim = (node: NodePath, text: string): NodePath<t.Function> | null => {
    const fn = translatorFunction(node);
    if (!fn) {
      leftover(node, text, placeDescription(node));
      return null;
    }
    const info = infoOf(fn);
    if (info.conflict) {
      leftover(node, text, info.conflict);
      return null;
    }
    const binding = node.scope.getBinding('t');
    if (binding && binding.scope !== fn.scope && binding.kind !== 'module') {
      leftover(node, text, 'a variable named "t" is already used here: rename it, then scan again');
      return null;
    }
    return fn;
  };

  /** t('Namespace.key', values) — relative to the namespace of an existing translator. */
  const makeCall = (fn: NodePath<t.Function>, text: string, values?: Array<[string, t.Expression]>, keyHint?: string): t.CallExpression => {
    const info = infoOf(fn);
    const key = ctx.keys.forText(info.prefix ?? namespace, text, keyHint);
    result.keys.push(key);
    needsT.add(fn);
    changed = true;
    return tCall(info.prefix ? key.slice(info.prefix.length + 1) : key, values);
  };

  /** Identifier of a translator without namespace in this function. */
  const rootOf = (fn: NodePath<t.Function>): string => {
    const info = infoOf(fn);
    needsT.add(fn);
    if (info.root !== 't') needsRoot.add(fn);
    return info.root;
  };

  const translate = (node: NodePath, text: string, build: (call: t.CallExpression) => t.Node): boolean => {
    const fn = claim(node, text);
    if (!fn) return false;
    node.replaceWith(build(makeCall(fn, text)));
    return true;
  };

  const translateWithValues = (node: NodePath, text: string, values: Array<[string, t.Expression]>, build: (call: t.CallExpression) => t.Node): boolean => {
    const fn = claim(node, text);
    if (!fn) return false;
    node.replaceWith(build(makeCall(fn, text, values)));
    return true;
  };

  // 1. Constants converted to keys, helpers that receive `t`
  if (!wrapOnly) {
    const data: DataContext = { keys: ctx.keys, props: ctx.options.dataProps ? new Set(ctx.options.dataProps) : null, added: result.keys };
    for (const candidate of findCandidates(file, ast, data.props, (value) => ctx.keys.isKey(value))) {
      const id = constId(file, candidate.name);
      if (ctx.analysis.converted.has(id)) {
        const before = result.keys.length;
        walkData(candidate.declarator.init!, `${namespace}.${keySegment(candidate.name)}`, data, null, (next) => {
          candidate.declarator.init = next;
        });
        if (result.keys.length > before) changed = true;
      } else {
        const reason = ctx.analysis.blockers.get(id) ?? 'not converted';
        const preview = staticString(candidate.declarator.init) ?? candidate.name;
        if (!isPromptText(candidate.declarator.init) && !lineIgnored(candidate.line)) result.leftovers.push({ line: candidate.line, text: oneLine(preview), reason: `constant ${candidate.name} kept: ${reason}` });
      }
    }
  }
  program.scope.crawl();
  let helperTyped = false;
  for (const helper of findHelpers(program)) {
    const id = constId(file, helper.name);
    if (!ctx.analysis.helpers.has(id)) {
      const reason = ctx.analysis.blockers.get(id);
      if (!wrapOnly && reason && reason !== 'not used in the scanned code') helperBlockers.set(helper.path.node, `in ${helper.name}(), which cannot receive t: ${reason}`);
      continue;
    }
    markHelper(helper.path.node);
    const param = t.identifier('t');
    if (/\.tsx?$/.test(file)) {
      // next-intl's own translator type: accepts useTranslations() and await getTranslations(), no `any`.
      param.typeAnnotation = t.tsTypeAnnotation(t.tsTypeReference(t.identifier('ReturnType'), t.tsTypeParameterInstantiation([t.tsTypeQuery(t.identifier('useTranslations'))])));
      helperTyped = true;
    }
    helper.path.node.params.unshift(param); // first: works with optional parameters and keeps calls simple
    changed = true;
  }
  program.scope.crawl();

  // 2. Uses of converted constants → localize(t, X); calls of converted helpers → helper(…, t)
  const localNames = new Map(ctx.importedConverted(file, ast));
  for (const id of ctx.analysis.converted) {
    const [owner, name] = id.split('::');
    if (owner === file) localNames.set(name, { local: name, member: null, fn: false, arity: 0, textProps: ctx.analysis.textProps.get(id) });
  }
  for (const [id, arity] of ctx.analysis.helpers) {
    const [owner, name] = id.split('::');
    if (owner === file) localNames.set(`${name}()`, { local: name, member: null, fn: true, arity });
  }
  /** Inside `export const metadata = {…}` that step 3 turns into generateMetadata(). */
  const inMetadataExport = (node: NodePath): boolean => {
    if (outsideLocaleSegment()) return false;
    const declarator = node.findParent((parent) => parent.isVariableDeclarator() && t.isIdentifier(parent.node.id, { name: 'metadata' }));
    return !!declarator?.parentPath?.parentPath?.isExportNamedDeclaration() && t.isObjectExpression(unwrap((declarator.node as t.VariableDeclarator).init));
  };
  for (const { local, member, fn: isHelper, arity, textProps } of localNames.values()) {
    const binding = program.scope.getBinding(local);
    for (const ref of realReferences(binding)) {
      let target: NodePath = ref;
      if (member) {
        const parent = ref.parentPath;
        if (!parent?.isMemberExpression() || !t.isIdentifier(parent.node.property, { name: member })) continue;
        target = parent;
      }
      if (target.findParent((parent) => parent.isTSTypeQuery() || parent.isTSTypeReference()) || target.parentPath?.isExportSpecifier()) continue;
      if (!isHelper && textProps && readsOnlyTechnical(target, textProps)) continue; // siteConfig.url: same value, no t needed
      const fn = translatorFunction(target);
      if (!fn) {
        if (inMetadataExport(target)) continue; // step 3 turns it into generateMetadata()
        // A module-level constant derived from a converted one holds keys too: its own uses are wrapped.
        if (isHelper || target.findParent((parent) => parent.isVariableDeclarator() && parent.parentPath?.parentPath?.isProgram() === true)) continue;
        const line = target.node.loc?.start.line ?? 0;
        result.leftovers.push({ line, text: local + (member ? `.${member}` : ''), reason: 'converted constant used outside a component, hook or generateMetadata: it would show the key' });
        continue;
      }
      if (isHelper) {
        // statusText(x) → statusText(t, x)
        const call = target.parentPath;
        if (!call?.isCallExpression() || target.key !== 'callee') continue;
        const args = call.node.arguments;
        if (t.isIdentifier(args[0], { name: 't' }) || t.isIdentifier(args[0], { name: 'tRoot' })) continue; // already receives t
        args.unshift(t.identifier(rootOf(fn)));
        changed = true;
        continue;
      }
      const call = target.parentPath;
      if (call?.isCallExpression() && t.isIdentifier(call.node.callee, { name: 'localize' })) continue;
      needsLocalize = true;
      target.replaceWith(t.callExpression(t.identifier('localize'), [t.identifier(rootOf(fn)), target.node as t.Expression]));
      changed = true;
    }
  }
  {
    // 3. export const metadata = {...} → generateMetadata() (only the converted constants in files just updated)
    for (const [index, statement] of ast.program.body.entries()) {
      if (!t.isExportNamedDeclaration(statement) || !t.isVariableDeclaration(statement.declaration)) continue;
      const declarator = statement.declaration.declarations.find((item) => t.isIdentifier(item.id, { name: 'metadata' }));
      const object = unwrap(declarator?.init);
      if (!declarator || !t.isObjectExpression(object) || outsideLocaleSegment()) continue; // reported by the audit
      let translated = 0;
      const visit = (node: t.Node, keyPath: string, replace: (value: t.Expression) => void): void => {
        const value = unwrap(node);
        const text = staticString(value);
        if (text !== null) {
          if (METADATA_TEXT_PATHS.test(keyPath) && isTranslatableText(text)) {
            const key = ctx.keys.forPath(`${namespace}.metadata.${keyPath.replace(/\.(\d+)/g, '$1').split('.').map((part) => keySegment(part)).join('.')}`, text.trim());
            result.keys.push(key);
            replace(tCall(key));
            translated++;
          }
          return;
        }
        if (t.isObjectExpression(value)) {
          for (const property of value.properties) {
            if (!t.isObjectProperty(property)) continue;
            const name = propertyName(property);
            if (name) visit(property.value, keyPath ? `${keyPath}.${name}` : name, (next) => (property.value = next));
          }
        } else if (t.isArrayExpression(value)) {
          value.elements.forEach((item, itemIndex) => {
            if (item && !t.isSpreadElement(item)) visit(item, `${keyPath}.${itemIndex}`, (next) => (value.elements[itemIndex] = next));
          });
        }
      };
      if (!wrapOnly) visit(object, '', () => undefined);
      // siteConfig.name in metadata now holds a key: translate it in generateMetadata().
      for (const { local, member, fn: isHelper } of localNames.values()) {
        if (isHelper) continue;
        for (const ref of realReferences(program.scope.getBinding(local))) {
          let target: NodePath = ref;
          if (member) {
            if (!ref.parentPath?.isMemberExpression() || !t.isIdentifier(ref.parentPath.node.property, { name: member })) continue;
            target = ref.parentPath;
          }
          if (!target.findParent((parent) => parent.node === declarator)) continue;
          target.replaceWith(t.callExpression(t.identifier('localize'), [t.identifier('t'), target.node as t.Expression]));
          needsLocalize = true;
          translated++;
        }
      }
      if (!translated) continue;
      const typeAnnotation = t.isIdentifier(declarator.id) && t.isTSTypeAnnotation(declarator.id.typeAnnotation) ? declarator.id.typeAnnotation.typeAnnotation : null;
      const fn = t.functionDeclaration(
        t.identifier('generateMetadata'),
        [],
        t.blockStatement([
          t.variableDeclaration('const', [t.variableDeclarator(t.identifier('t'), t.awaitExpression(t.callExpression(t.identifier('getTranslations'), [])))]),
          t.returnStatement(object),
        ]),
        false,
        true,
      );
      if (typeAnnotation) fn.returnType = t.tsTypeAnnotation(t.tsTypeReference(t.identifier('Promise'), t.tsTypeParameterInstantiation([typeAnnotation])));
      ast.program.body[index] = t.exportNamedDeclaration(fn);
      ensureImport(ast, 'next-intl/server', 'getTranslations');
      changed = true;
    }
    program.scope.crawl();
  }
  if (!wrapOnly) {
    // 4. JSX
    if (/\.[jt]sx$/.test(file)) {
      traverse(ast, {
        // <p>© {year} Addongo. All rights reserved.</p> → one message with {year}
        'JSXElement|JSXFragment'(pathNode: NodePath) {
          const node = pathNode as NodePath<t.JSXElement | t.JSXFragment>;
          if (insideIgnoredElement(node) || (node.isJSXElement() && insideIgnoredElement(node.get('openingElement') as NodePath))) return;
          const children = node.node.children.filter((child) => !(t.isJSXText(child) && !child.value.trim() && child.value.includes('\n')));
          // {'Copyright'} counts as text, like plain JSX text.
          const literalText = (child: t.JSXExpressionContainer): string | null => staticString(child.expression);
          const isValue = (child: t.Node): child is t.JSXExpressionContainer =>
            t.isJSXExpressionContainer(child) && !t.isJSXEmptyExpression(child.expression) && (literalText(child) !== null || isPrimitiveLike(child.expression) || pluralOf(child.expression) !== null);
          // <a>, <strong>, <Link>… inside a sentence: a rich-text tag, if it only holds text and values.
          const isLineBreak = (child: t.Node): boolean => t.isJSXElement(child) && jsxName(child) === 'br' && child.children.length === 0;
          const isInline = (child: t.Node): child is t.JSXElement =>
            isLineBreak(child) || (t.isJSXElement(child) && INLINE_TAG.test(jsxName(child)) && child.children.length > 0 && child.children.every((inner) => t.isJSXText(inner) || isValue(inner)));
          if (!children.every((child) => t.isJSXText(child) || isValue(child) || isInline(child))) return;
          const containers = children.filter((child): child is t.JSXExpressionContainer => t.isJSXExpressionContainer(child));
          const elements = children.filter(isInline);
          if (!children.some((child) => t.isJSXText(child) && child.value.trim())) return;
          if (elements.length === 0 && containers.every((child) => literalText(child) !== null)) return; // plain text: handled piece by piece

          const used = new Set<string>();
          const values: Array<[string, t.Expression]> = [];
          const tags = new Set<string>();
          const textOf = (items: t.Node[]): string => {
            let raw = '';
            for (const child of items) {
              if (t.isJSXText(child)) raw += jsxChildText(child.value);
              else if (t.isJSXElement(child) && isLineBreak(child)) {
                // First line<br />Second line → "First line<br></br>Second line" with br: () => <br />
                if (!tags.has('br')) {
                  tags.add('br'); // every line break uses the same tag
                  values.push(['br', t.arrowFunctionExpression([], child)]);
                }
                raw += '<br></br>';
              } else if (t.isJSXElement(child)) {
                const tag = uniqueName(INLINE_TAG_NAME(jsxName(child)), tags);
                const chunks = t.identifier('chunks');
                const element = t.jsxElement(child.openingElement, child.closingElement, [t.jsxExpressionContainer(chunks)], false);
                values.push([tag, t.arrowFunctionExpression([chunks], element)]);
                raw += `<${tag}>${textOf(child.children).trim()}</${tag}>`;
              } else if (literalText(child as t.JSXExpressionContainer) !== null) raw += literalText(child as t.JSXExpressionContainer);
              else {
                const expression = (child as t.JSXExpressionContainer).expression as t.Expression;
                const plural = pluralOf(expression);
                if (plural) {
                  // "Up to {seats} {seats === 1 ? 'seat' : 'seats'}" → "Up to {seats, plural, one {# seat} other {# seats}}"
                  let name = values.find(([, value]) => t.isNodesEquivalent(value, plural.counted))?.[0];
                  if (!name) {
                    name = placeholderName(plural.counted, used);
                    if (name === 'value') name = uniqueName('count', used);
                    values.push([name, plural.counted]);
                  }
                  const number = new RegExp(`\\{${name}\\}(\\s*)$`).exec(raw);
                  const hash = number ? `#${number[1] ? ' ' : ''}` : '';
                  if (number) raw = raw.slice(0, number.index);
                  raw += `{${name}, plural, one {${hash}${plural.one}} other {${hash}${plural.other}}}`;
                } else {
                  const name = placeholderName(expression, used);
                  values.push([name, expression]);
                  raw += `{${name}}`;
                }
              }
            }
            return raw;
          };
          const text = normalizeJsxText(textOf(children));
          const literal = wordsOf(text);
          if (/[{}<>]/.test(literal) || !isTranslatableText(literal)) return;
          const fn = claim(node, text);
          if (!fn) return;
          // Key from the words only: "Click <link>here</link> now" → clickHereNow
          const keyText = text.replace(/\{\w+, plural, one \{[^{}]*\} other \{([^{}]*)\}\}/g, '$1').replace(/<\/?\w+>|#/g, ' ');
          const call = makeCall(fn, text, values, keyText);
          if (elements.length > 0) call.callee = t.memberExpression(call.callee as t.Expression, t.identifier('rich')); // t.rich() renders the tags
          node.node.children = [t.jsxExpressionContainer(call)];
        },

        JSXText(node) {
          const raw = node.node.value;
          const text = normalizeJsxText(raw);
          if (!isTranslatableText(text) || insideTranslatorCall(node) || insideIgnoredElement(node)) return;
          const fn = claim(node, text);
          if (!fn) return;
          // Keep spaces that separate the text from neighbouring elements on the same line.
          const before = /^[ \t]+\S/.test(raw) && !/^\s*\n/.test(raw) ? [t.jsxText(' ')] : [];
          const after = /\S[ \t]+$/.test(raw) && !/\n\s*$/.test(raw) ? [t.jsxText(' ')] : [];
          node.replaceWithMultiple([...before, t.jsxExpressionContainer(makeCall(fn, text)), ...after]);
        },

        JSXAttribute(node) {
          const name = t.isJSXIdentifier(node.node.name) ? node.node.name.name : '';
          const value = node.node.value;
          if (!name || !t.isStringLiteral(value) || insideTranslatorCall(node)) return;
          const element = node.parentPath.node as t.JSXOpeningElement;
          if (!isTextAttribute(element, name)) return;
          const text = normalizeJsxText(value.value);
          const dom = /^[a-z]/.test(t.isJSXIdentifier(element.name) ? element.name.name : 'X');
          if (!(dom ? isTranslatableText(text) : isUiString(text))) return;
          translate(node.get('value') as NodePath, text, (call) => t.jsxExpressionContainer(call));
        },

        JSXExpressionContainer(node) {
          if (insideTranslatorCall(node) || insideIgnoredElement(node) || t.isJSXEmptyExpression(node.node.expression)) return;
          const parent = node.parentPath;
          let isChild = parent.isJSXElement() || parent.isJSXFragment();
          if (parent.isJSXAttribute()) {
            const name = t.isJSXIdentifier(parent.node.name) ? parent.node.name.name : '';
            if (!isTextAttribute(parent.parentPath.node as t.JSXOpeningElement, name)) return;
            isChild = true;
          }
          if (!isChild) return;
          const expression = node.get('expression') as NodePath<t.Expression>;
          const inner = unwrap(expression.node);
          if (t.isStringLiteral(inner) || t.isTemplateLiteral(inner) || (t.isBinaryExpression(inner) && inner.operator === '+')) {
            const found = interpolated(inner);
            if (found && !looksLikeClassNames(found.text) && isTranslatableText(wordsOf(found.text))) {
              translateWithValues(expression, found.text, found.values, (call) => call);
            }
          }
        },
      });
    }

    // 5. Strings in the code of components, hooks and generateMetadata
    program.scope.crawl();
    const handleCode = (node: NodePath<t.StringLiteral | t.TemplateLiteral | t.BinaryExpression>): void => {
      if (node.isBinaryExpression() && (node.node.operator !== '+' || (node.parentPath?.isBinaryExpression() && node.parentPath.node.operator === '+'))) return;
      if ((node.isStringLiteral() || node.isTemplateLiteral()) && node.parentPath?.isBinaryExpression({ operator: '+' })) return;
      if (node.isTemplateLiteral() && node.parentPath?.isTaggedTemplateExpression()) return;
      if (node.parentPath?.isJSXAttribute() || node.parentPath?.isTemplateLiteral()) return;
      if (insideTranslatorCall(node) || insideIgnoredElement(node) || inTechnicalAttribute(node)) return;
      // Default values of parameters are handled in step 6 (t does not exist yet in the parameter list).
      const owner = node.getFunctionParent();
      if (owner && owner.get('params').some((param) => node.isDescendant(param))) return;
      if (node.parentPath?.isImportDeclaration() || node.parentPath?.isExportDeclaration() || node.parentPath?.isTSLiteralType()) return;
      if (htmlString(node)) return; // reported by the audit (needs t.raw / t.markup)
      const found = node.isStringLiteral() ? { text: node.node.value.trim(), values: [] as Array<[string, t.Expression]> } : interpolated(node.node);
      if (!found || !found.text) return;
      const literal = wordsOf(found.text);
      // Shown directly ({ok ? 'saved' : 'error'}, aria-label={…}): any text counts, even one lowercase word.
      const shown = rendersDirectly(node);
      const looksLikeText = shown ? isTranslatableText(literal) && !looksLikeClassNames(literal) : isUiString(literal) || (found.values.length > 0 && isTranslatableText(literal) && /\s/.test(found.text));
      if (!looksLikeText) return;
      if (ctx.keys.isKey(found.text)) return;
      if (!shown && (isTechnicalContext(node) || usedAsValue(node))) return;
      if (shown && isTechnicalContext(node)) return;
      if (!translatorFunction(node)) return; // reported by the audit below
      translateWithValues(node, found.text, found.values, (call) => call);
    };
    traverse(ast, {
      // n === 1 ? 'member' : 'members' → t('key', { n }) with "{n, plural, one {member} other {members}}"
      ConditionalExpression(node) {
        const plural = pluralOf(node.node);
        if (!plural) return;
        const { counted, one, other } = plural;
        if (!(rendersDirectly(node) || (isUiString(one) && isUiString(other)))) return;
        if (insideTranslatorCall(node) || isTechnicalContext(node) || usedAsValue(node)) return;
        const name = placeholderName(counted, new Set()) === 'value' ? 'count' : placeholderName(counted, new Set());
        const message = `{${name}, plural, one {${one}} other {${other}}}`;
        const fn = claim(node, message);
        if (!fn) return;
        node.replaceWith(makeCall(fn, message, [[name, counted]], other));
      },
      StringLiteral: (node) => handleCode(node),
      TemplateLiteral: (node) => handleCode(node),
      BinaryExpression: (node) => handleCode(node),
    });

    // 6. Default values of component props: function Button({ label = 'Submit' })
    for (const fn of [...needsT, ...collectComponents(program)]) {
      const param = fn.node.params[0];
      if (!t.isObjectPattern(param) || translatorKind(fn) !== 'component') continue;
      for (const property of param.properties) {
        if (!t.isObjectProperty(property) || !t.isAssignmentPattern(property.value) || !t.isIdentifier(property.value.left)) continue;
        const text = staticString(property.value.right);
        if (text === null || !isUiString(text)) continue;
        const name = property.value.left.name;
        if (infoOf(fn).conflict) continue;
        const call = makeCall(fn, text.trim());
        property.value = t.identifier(name);
        if (property.shorthand === false && t.isIdentifier(property.key, { name })) property.shorthand = true;
        const assign = t.ifStatement(t.binaryExpression('===', t.identifier(name), t.identifier('undefined')), t.expressionStatement(t.assignmentExpression('=', t.identifier(name), call)));
        const body = fn.node.body;
        if (t.isBlockStatement(body)) body.body.unshift(assign);
        else fn.node.body = t.blockStatement([assign, t.returnStatement(body)]);
        needsT.add(fn);
        changed = true;
      }
    }
  }

  // 7. Declare `t` where it is used.
  if (changed) {
    let needsHook = false;
    let needsServer = false;
    let needsAction = false;
    const actionModule = ctx.options.localizeModule ? path.join(path.dirname(ctx.options.localizeModule), 'action') : null;
    for (const fn of needsT) {
      const kind = translatorKind(fn);
      if (kind === 'helper') continue; // receives t as a parameter
      const info = infoOf(fn);
      // Server Actions have no [locale] segment: getActionTranslations() reads the caller's locale.
      const action = kind === 'action' && !!actionModule;
      const server = fn.node.async || kind === 'metadata' || kind === 'action';
      if (kind === 'metadata') fn.node.async = true;
      const getter = action ? 'getActionTranslations' : 'getTranslations';
      const translator = (name: string): t.VariableDeclaration =>
        server
          ? t.variableDeclaration('const', [t.variableDeclarator(t.identifier(name), t.awaitExpression(t.callExpression(t.identifier(getter), [])))])
          : t.variableDeclaration('const', [t.variableDeclarator(t.identifier(name), t.callExpression(t.identifier('useTranslations'), []))]);
      const declarations: t.Statement[] = [];
      if (!info.declared) declarations.push(translator('t'));
      if (needsRoot.has(fn) && !fn.scope.getOwnBinding(info.root)) declarations.push(translator(info.root));
      if (declarations.length === 0) continue;
      if (action) needsAction = true;
      else if (server) needsServer = true;
      else needsHook = true;
      const body = fn.node.body;
      if (t.isBlockStatement(body)) body.body.unshift(...declarations);
      else fn.node.body = t.blockStatement([...declarations, t.returnStatement(body)]);
    }
    if (needsHook) ensureImport(ast, 'next-intl', 'useTranslations');
    if (needsServer) ensureImport(ast, 'next-intl/server', 'getTranslations');
    if (needsAction && actionModule) ensureImport(ast, importModulePath(file, actionModule, ctx.aliases), 'getActionTranslations');
    if (needsLocalize && ctx.options.localizeModule) ensureImport(ast, importModulePath(file, ctx.options.localizeModule, ctx.aliases), 'localize');
  }
  // ReturnType<typeof useTranslations> in helper signatures: a type-only import unless the hook is imported.
  if (helperTyped) {
    const hasHook = ast.program.body.some((node) => t.isImportDeclaration(node) && node.source.value === 'next-intl' && node.specifiers.some((specifier) => t.isImportSpecifier(specifier) && specifier.local.name === 'useTranslations'));
    if (!hasHook) {
      const declaration = t.importDeclaration([t.importSpecifier(t.identifier('useTranslations'), t.identifier('useTranslations'))], t.stringLiteral('next-intl'));
      declaration.importKind = 'type';
      const firstCode = ast.program.body.findIndex((node) => !t.isImportDeclaration(node));
      ast.program.body.splice(firstCode === -1 ? ast.program.body.length : firstCode, 0, declaration);
    }
  }

  // 8. Audit: every visible-looking text still in the file, with the reason.
  if (!wrapOnly) {
    program.scope.crawl();
    traverse(ast, {
      JSXText(node) {
        const text = normalizeJsxText(node.node.value);
        if (!node.node.loc || !isTranslatableText(text) || insideIgnoredElement(node)) return;
        let outer = node.getFunctionParent();
        while (outer?.getFunctionParent()) outer = outer.getFunctionParent();
        leftover(node, text, (outer ? helperBlockers.get(outer.node) : undefined) ?? placeDescription(node));
      },
      'StringLiteral|TemplateLiteral'(pathNode: NodePath) {
        const node = pathNode as NodePath<t.StringLiteral | t.TemplateLiteral>;
        if (!node.node.loc) return;
        if (node.parentPath?.isTemplateLiteral() || node.parentPath?.isTaggedTemplateExpression()) return;
        const text = t.isStringLiteral(node.node) ? node.node.value : interpolated(node.node)?.text ?? node.node.quasis.map((quasi) => quasi.value.cooked ?? '').join(' ');
        const words = wordsOf(text);
        if (!(isUiString(words) || (/\{\w+\}/.test(text) && /\s/.test(words) && isTranslatableText(words))) || ctx.keys.isKey(text) || insideTranslatorCall(node) || insideIgnoredElement(node)) return;
        if (htmlString(node)) return leftover(node, text.trim(), 'HTML string (dangerouslySetInnerHTML): move it to the messages and use t.raw() or t.markup()');
        if (isRecordValue(node)) return; // { id, client: 'Northwind Studio' }: data, not UI text
        if (node.parentPath?.isJSXAttribute()) {
          const attribute = node.parentPath as NodePath<t.JSXAttribute>;
          const name = t.isJSXIdentifier(attribute.node.name) ? attribute.node.name.name : '';
          if (!isTextAttribute(attribute.parentPath.node as t.JSXOpeningElement, name)) return;
        } else if (inTechnicalAttribute(node) || isTechnicalContext(node)) return;
        const inMetadata = node.findParent((parent) => parent.isVariableDeclarator() && t.isIdentifier(parent.node.id) && /^(metadata|viewport)$/.test(parent.node.id.name));
        if (inMetadata && !outsideLocaleSegment()) return;
        if (translatorFunction(node) && usedAsValue(node)) return;
        const inConstant = node.findParent((parent) => parent.isVariableDeclarator() && !parent.getFunctionParent()) as NodePath<t.VariableDeclarator> | null;
        if (inConstant && t.isIdentifier(inConstant.node.id) && result.leftovers.some((item) => item.reason.startsWith(`constant ${(inConstant.node.id as t.Identifier).name} kept`))) return;
        let outer = node.getFunctionParent();
        while (outer?.getFunctionParent()) outer = outer.getFunctionParent();
        const blocked = outer ? helperBlockers.get(outer.node) : undefined;
        leftover(node, text.trim(), blocked ?? (translatorFunction(node) ? 'kept: looks like a value used by the program' : placeDescription(node)));
      },
    });
  }

  if (!wrapOnly) result.formats = fixedLocaleFormats(ast);
  if (changed) result.code = printFile(ast, entry.source);
  result.leftovers.sort((a, b) => a.line - b.line);
  return result;
}

const LOCALE_TAG = /^[a-z]{2,3}(?:-[A-Za-z]{2,4})?$/;
const INTL_FORMATS = /^(NumberFormat|DateTimeFormat|RelativeTimeFormat|ListFormat|PluralRules|DisplayNames)$/;
const FIXED_LOCALE = "formatted in a fixed language: pass the current locale (useLocale() / await getLocale()) or use next-intl's useFormatter()";

/**
 * new Intl.NumberFormat('en-US'), date.toLocaleDateString('en-GB'), formatMoney(cents, locale = 'en-GB'):
 * dates, numbers and amounts that look the same in every language. Reported, never changed.
 */
export function fixedLocaleFormats(ast: t.File): Leftover[] {
  const found: Leftover[] = [];
  const localeOf = (node: t.Node | undefined): string | null => (t.isStringLiteral(node) && LOCALE_TAG.test(node.value) ? node.value : null);
  const report = (node: t.Node, text: string): void => {
    found.push({ line: node.loc?.start.line ?? 0, text, reason: FIXED_LOCALE });
  };
  traverse(ast, {
    NewExpression(path) {
      const { callee, arguments: args } = path.node;
      const name = t.isMemberExpression(callee) && t.isIdentifier(callee.object, { name: 'Intl' }) && t.isIdentifier(callee.property) ? callee.property.name : null;
      const locale = localeOf(args[0]);
      if (name && INTL_FORMATS.test(name) && locale) report(path.node, `new Intl.${name}('${locale}')`);
    },
    CallExpression(path) {
      const { callee, arguments: args } = path.node;
      const method = t.isMemberExpression(callee) && t.isIdentifier(callee.property) ? callee.property.name : null;
      const locale = localeOf(args[0]);
      if (method && /^toLocale(Date|Time)?String$/.test(method) && locale) report(path.node, `.${method}('${locale}')`);
    },
    AssignmentPattern(path) {
      const { left, right } = path.node;
      const locale = localeOf(right);
      if (t.isIdentifier(left) && /^(locale|lang|language)$/i.test(left.name) && locale && path.parentPath.isFunction()) report(path.node, `${left.name} = '${locale}'`);
    },
  });
  return found.sort((a, b) => a.line - b.line);
}

function collectComponents(program: NodePath<t.Program>): Array<NodePath<t.Function>> {
  const found: Array<NodePath<t.Function>> = [];
  program.traverse({
    Function(fn) {
      if (translatorKind(fn) === 'component') found.push(fn);
    },
  });
  return found;
}

// ── Project ───────────────────────────────────────────────────────────

/** Files reachable from the entries through imports. */
export function collectFiles(entries: string[], follow: boolean, aliases: PathAliases, cwd: string): { files: string[]; errors: Array<{ file: string; message: string }> } {
  const seen = new Set<string>();
  const order: string[] = [];
  const errors: Array<{ file: string; message: string }> = [];
  const queue = [...entries.map((entry) => path.resolve(entry))];

  while (queue.length) {
    const file = queue.shift()!;
    if (seen.has(file)) continue;
    seen.add(file);
    order.push(file);
    if (!follow) continue;
    try {
      const ast = parseSource(fs.readFileSync(file, 'utf8'));
      for (const statement of ast.program.body) {
        const specifier = t.isImportDeclaration(statement) || t.isExportNamedDeclaration(statement) || t.isExportAllDeclaration(statement) ? statement.source?.value : undefined;
        if (!specifier) continue;
        if (t.isImportDeclaration(statement) && statement.importKind === 'type') continue;
        const target = resolveImport(file, specifier, aliases, cwd);
        if (target && !seen.has(target) && !target.includes(`${path.sep}node_modules${path.sep}`)) queue.push(target);
      }
    } catch (error) {
      errors.push({ file, message: (error as Error).message.split('\n')[0] });
    }
  }
  return { files: order, errors };
}

/** Source files of the project (src/, or app/, components/, lib/… at the root). */
export function projectSourceFiles(cwd: string): string[] {
  const src = path.join(cwd, 'src');
  if (fs.existsSync(src)) return listSourceFiles(src);
  return ['app', 'components', 'lib', 'hooks', 'constants', 'data', 'content', 'config', 'utils', 'features', 'modules', 'ui']
    .flatMap((dir) => listSourceFiles(path.join(cwd, dir)));
}

export function scanProject(options: ScanOptions): ScanResult {
  const cwd = options.cwd ?? process.cwd();
  const aliases = loadAliases(cwd);
  const { files: transform, errors } = collectFiles(options.entries, options.follow, aliases, cwd);
  const keys = new KeyRegistry(options.existing, options.stableKeys);
  const props = options.dataProps ? new Set(options.dataProps) : null;

  // Parse the scanned files and the rest of the project (to find every use of a constant).
  setCurrentFile('', ['src/app/[locale]', 'app/[locale]'].some((dir) => fs.existsSync(path.join(cwd, dir))));
  const universe = [...new Set([...transform, ...(options.projectFiles ?? projectSourceFiles(cwd))])];
  const parsed = new Map<string, ParsedFile>();
  for (const file of universe) {
    try {
      const source = fs.readFileSync(file, 'utf8');
      const ast = parseSource(source);
      parsed.set(file, { source, ast, program: programOf(ast) });
    } catch (error) {
      if (transform.includes(file) && !errors.some((item) => item.file === file)) errors.push({ file, message: (error as Error).message.split('\n')[0] });
    }
  }

  const analysis = analyseConstants(transform, parsed, aliases, cwd, props, (value) => keys.isKey(value));

  /** Converted entry behind (file, name), following re-exports (barrel files). */
  const resolveConverted = (file: string, name: string, depth = 0): ConstId | null => {
    const id = constId(file, name);
    if (analysis.converted.has(id) || analysis.helpers.has(id)) return id;
    if (depth > 5) return null;
    for (const statement of parsed.get(file)?.ast.program.body ?? []) {
      if (!(t.isExportNamedDeclaration(statement) || t.isExportAllDeclaration(statement)) || !statement.source) continue;
      const target = resolveImport(file, statement.source.value, aliases, cwd);
      if (!target) continue;
      if (t.isExportAllDeclaration(statement)) {
        const found = resolveConverted(target, name, depth + 1);
        if (found) return found;
      } else {
        for (const specifier of statement.specifiers) {
          if (!t.isExportSpecifier(specifier)) continue;
          const exported = t.isIdentifier(specifier.exported) ? specifier.exported.name : specifier.exported.value;
          if (exported !== name) continue;
          const found = resolveConverted(target, specifier.local.name, depth + 1);
          if (found) return found;
        }
      }
    }
    return null;
  };

  const importedConverted = (file: string, ast: t.File): Map<string, ConvertedName> => {
    const names = new Map<string, ConvertedName>();
    for (const statement of ast.program.body) {
      if (!t.isImportDeclaration(statement) || statement.importKind === 'type') continue;
      const target = resolveImport(file, statement.source.value, aliases, cwd);
      if (!target) continue;
      for (const specifier of statement.specifiers) {
        if (t.isImportSpecifier(specifier)) {
          const imported = t.isIdentifier(specifier.imported) ? specifier.imported.name : specifier.imported.value;
          const id = resolveConverted(target, imported);
          if (id) names.set(specifier.local.name, { local: specifier.local.name, member: null, fn: analysis.helpers.has(id), arity: analysis.helpers.get(id) ?? 0, textProps: analysis.textProps.get(id) });
        } else if (t.isImportNamespaceSpecifier(specifier)) {
          for (const id of [...analysis.converted, ...analysis.helpers.keys()]) {
            const [owner, name] = id.split('::');
            if (owner === target) names.set(`${specifier.local.name}.${name}`, { local: specifier.local.name, member: name, fn: analysis.helpers.has(id), arity: analysis.helpers.get(id) ?? 0, textProps: analysis.textProps.get(id) });
          }
        }
      }
    }
    return names;
  };
  const ctx: ProjectContext = { keys, options: { ...options, cwd }, aliases, analysis, importedConverted };
  const results: FileResult[] = [];
  let needsLocalize = false;
  let needsAction = false;

  for (const file of [...transform, ...analysis.wrapOnly]) {
    const entry = parsed.get(file);
    if (!entry) continue;
    try {
      // Re-parse: the analysis traversed this AST.
      const ast = parseSource(entry.source);
      const fresh = { source: entry.source, ast, program: programOf(ast) };
      const fileResult = transformFile(file, fresh, ctx, analysis.wrapOnly.has(file));
      if (fileResult.code && /\blocalize\(t,/.test(fileResult.code)) needsLocalize = true;
      if (fileResult.code && /\bgetActionTranslations\(\)/.test(fileResult.code)) needsAction = true;
      results.push(fileResult);
    } catch (error) {
      errors.push({ file, message: (error as Error).message.split('\n')[0] });
    }
  }

  return { files: results, messages: keys.added, errors, needsLocalize, needsAction };
}

/** Content of the localize() helper written into the project. */
export const LOCALIZE_SOURCE = `/**
 * Translates the message keys stored in constants by \`addongo scan\`:
 * localize(t, PLANS) returns PLANS with every key replaced by its translation.
 */
export function localize<T>(translator: unknown, value: T): T {
  const t = translator as { (key: string): string; has(key: string): boolean };
  if (typeof value === 'string') return (t.has(value) ? t(value) : value) as T;
  if (Array.isArray(value)) return value.map((item) => localize(t, item)) as T;
  if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, localize(t, item)])) as T;
  }
  return value;
}
`;

/** Content of the Server Action translator written into the project (next to routing.ts). */
export const ACTION_SOURCE = `import { cookies, headers } from 'next/headers';
import { hasLocale } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { routing } from './routing';

/**
 * Translator for Server Actions, written by addongo scan. Actions have no [locale] segment, so the locale comes
 * from the page that called the action (Referer), then the NEXT_LOCALE cookie, then the browser languages.
 */
export async function getActionTranslations() {
  const requestHeaders = await headers();
  const fromPage = new URL(requestHeaders.get('referer') ?? 'http://localhost/').pathname.split('/')[1];
  const fromCookie = (await cookies()).get('NEXT_LOCALE')?.value;
  const fromBrowser = (requestHeaders.get('accept-language') ?? '').split(',').map((part) => part.split(';')[0].trim());
  const candidates = [fromPage, fromCookie, ...fromBrowser, ...fromBrowser.map((tag) => tag.split('-')[0])];
  const locale = candidates.find((value) => hasLocale(routing.locales, value)) ?? routing.defaultLocale;
  return getTranslations({ locale });
}
`;
