import { NodePath } from '@babel/traverse';
import * as t from '@babel/types';

/**
 * Functions where a translator is available: React components, hooks, Next.js metadata functions, and helper
 * functions that receive `t` as a parameter (converted by the scan).
 */
export type TranslatorKind = 'component' | 'hook' | 'metadata' | 'action' | 'helper';

const helperFunctions = new WeakSet<t.Node>();
let currentFile = '';

let localeRouting = false;

/** File being analysed (some rules depend on the file name), and whether the app uses an app/[locale] segment. */
export function setCurrentFile(file: string, usesLocaleSegment = localeRouting): void {
  currentFile = file;
  localeRouting = usesLocaleSegment;
}

/**
 * Server-only files (metadata, opengraph-image, manifest…) outside app/[locale] cannot know the language:
 * getTranslations() needs an explicit locale there.
 */
export function outsideLocaleSegment(): boolean {
  return localeRouting && /[\\/]app[\\/]/.test(currentFile) && !/[\\/]\[locale\][\\/]/.test(currentFile);
}

/** Marks a helper function that receives `t` from its callers. */
export function markHelper(fn: t.Node): void {
  helperFunctions.add(fn);
}

/** Special Next.js files whose default export may use `await getTranslations()`. */
export const SERVER_DEFAULT_EXPORT_FILES = /(?:^|[\\/])(opengraph-image|twitter-image|icon|apple-icon|manifest|sitemap|robots)\.[jt]sx?$/;

export function functionName(fn: NodePath<t.Function>): string | null {
  const node = fn.node;
  if ((t.isFunctionDeclaration(node) || t.isFunctionExpression(node)) && node.id) return node.id.name;
  let parent: NodePath | null = fn.parentPath;
  // memo(() => …), forwardRef(function …)
  while (parent?.isCallExpression()) parent = parent.parentPath;
  if (parent?.isVariableDeclarator() && t.isIdentifier(parent.node.id)) return parent.node.id.name;
  return null;
}

function rendersJsx(fn: NodePath<t.Function>): boolean {
  if (t.isJSXElement(fn.node.body) || t.isJSXFragment(fn.node.body)) return true;
  let found = false;
  fn.traverse({
    'JSXElement|JSXFragment'(inner: NodePath) {
      found = true;
      inner.stop();
    },
  });
  return found;
}

function isDefaultExport(fn: NodePath<t.Function>): boolean {
  let parent: NodePath | null = fn.parentPath;
  while (parent?.isCallExpression()) parent = parent.parentPath;
  return Boolean(parent?.isExportDefaultDeclaration());
}

export function translatorKind(fn: NodePath<t.Function>): TranslatorKind | null {
  if (helperFunctions.has(fn.node)) return 'helper';
  if (fn.isObjectMethod() || fn.isClassMethod() || fn.isClassPrivateMethod()) return null;
  const name = functionName(fn);
  if (name === 'generateMetadata' && fn.parentPath?.isExportNamedDeclaration()) return outsideLocaleSegment() ? null : 'metadata';
  // opengraph-image.tsx, manifest.ts…: their default export runs on the server and can await getTranslations().
  if (isDefaultExport(fn) && SERVER_DEFAULT_EXPORT_FILES.test(currentFile) && !outsideLocaleSegment()) return 'metadata';
  // Server Actions ('use server' file): top-level async functions, translated with the caller's locale.
  if (fn.node.async && !fn.findParent((parent) => parent.isFunction()) && fn.findParent((parent) => parent.isProgram() && (parent.node as t.Program).directives.some((directive) => directive.value.value === 'use server'))) return 'action';
  if (name && /^use[A-Z0-9]/.test(name) && !fn.findParent((parent) => parent.isFunction())) return 'hook';
  if ((name && /^[A-Z]/.test(name)) || isDefaultExport(fn)) {
    if (rendersJsx(fn)) return 'component';
  }
  return null;
}

/** Outermost component / hook / metadata function containing the node: where `t` is declared. */
export function translatorFunction(node: NodePath): NodePath<t.Function> | null {
  let found: NodePath<t.Function> | null = null;
  let current: NodePath | null = node.parentPath;
  while (current) {
    if (current.isFunction() && translatorKind(current)) found = current;
    current = current.parentPath;
  }
  return found;
}

/** Describes where a node is, for the "left as is" report. */
export function placeDescription(node: NodePath): string {
  const inZod = node.findParent((parent) => {
    if (!parent.isCallExpression()) return false;
    let callee: t.Node = parent.node.callee;
    while (t.isMemberExpression(callee) || t.isCallExpression(callee)) callee = t.isMemberExpression(callee) ? callee.object : callee.callee;
    return t.isIdentifier(callee, { name: 'z' }) || t.isIdentifier(callee, { name: 'yup' });
  });
  if (inZod && !node.getFunctionParent()) return 'validation message in a schema at module level: create the schema inside your component (with t) or translate the error where it is shown';
  if (outsideLocaleSegment() && (SERVER_DEFAULT_EXPORT_FILES.test(currentFile) || node.findParent((parent) => parent.isVariableDeclarator() && t.isIdentifier(parent.node.id, { name: 'metadata' })) || node.findParent((parent) => parent.isFunction() && functionName(parent as NodePath<t.Function>) === 'generateMetadata'))) {
    return 'outside app/[locale], where the language is unknown: use getTranslations({ locale }) with an explicit locale';
  }
  const program = node.findParent((parent) => parent.isProgram()) as NodePath<t.Program> | null;
  if (program?.node.directives.some((directive) => directive.value.value === 'use server')) return 'in a Server Action: use `const t = await getTranslations({ locale })` there';
  const fn = node.getFunctionParent();
  if (!fn) return 'at module level (no translator available there)';
  if (fn.isClassMethod() || fn.findParent((parent) => parent.isClassBody())) return 'in a class component (use a function component)';
  const name = functionName(fn);
  const outer = fn.findParent((parent) => parent.isFunction()) as NodePath<t.Function> | null;
  const named = name ?? (outer ? functionName(outer) : null);
  if (fn.node.async && !fn.findParent((parent) => parent.isFunction()) && /^(GET|POST|PUT|PATCH|DELETE)$/.test(name ?? '')) return `in the route handler ${name} (pass a locale to getTranslations)`;
  return `in ${named ? `${named}()` : 'a function'}, which is not a React component or hook`;
}

const TECHNICAL_CALLEES = new Set([
  'require', 'fetch', 'cn', 'clsx', 'classnames', 'classNames', 'twMerge', 'twJoin', 'cva', 'tv', 'cx', 'styled', 'css', 'keyframes',
  'redirect', 'permanentRedirect', 'notFound', 'useTranslations', 'getTranslations', 't', 'useLocale', 'getLocale',
  'Symbol', 'String', 'Number', 'Boolean', 'BigInt', 'parseInt', 'parseFloat', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI',
  'atob', 'btoa', 'setTimeout', 'setInterval', 'structuredClone', 'useQuery', 'useMutation', 'useSWR', 'useSearchParams', 'usePathname',
  'useRouter', 'cookies', 'headers', 'revalidatePath', 'revalidateTag', 'unstable_cache', 'cacheTag', 'cacheLife', 'import', 'gql', 'graphql', 'sql',
  'describe', 'it', 'test', 'expect', 'z', 'format', 'dayjs', 'moment', 'track', 'trackEvent', 'gtag', 'emit', 'dispatch', 'invariant', 'assert',
]);
const TECHNICAL_OBJECTS = new Set([
  'console', 'JSON', 'Object', 'Array', 'Math', 'Reflect', 'Promise', 'localStorage', 'sessionStorage', 'document', 'window', 'navigator', 'location',
  'history', 'router', 'Router', 'searchParams', 'params', 'formData', 'url', 'URL', 'process', 'crypto', 'Intl', 'axios', 'api', 'http', 'client',
  'supabase', 'prisma', 'db', 'redis', 'cookies', 'cookieStore', 'headersList', 'res', 'req', 'request', 'response', 'z', 'path', 'fs', 'analytics',
  'posthog', 'Sentry', 'logger', 'log', 'queryClient', 'socket', 'ws', 'stripe', 'event', 'e', 'el', 'element', 'ref', 'style', 'classList', 'dataset',
]);
const UI_CALLS_ON_TECHNICAL_OBJECTS = new Set(['alert', 'confirm', 'prompt']);
const TECHNICAL_METHODS = new Set([
  'includes', 'startsWith', 'endsWith', 'indexOf', 'lastIndexOf', 'split', 'replace', 'replaceAll', 'match', 'matchAll', 'test', 'exec', 'search',
  'padStart', 'padEnd', 'join', 'get', 'set', 'has', 'delete', 'append', 'getAll', 'add', 'remove', 'toggle', 'contains', 'querySelector',
  'querySelectorAll', 'getElementById', 'getElementsByClassName', 'closest', 'matches', 'addEventListener', 'removeEventListener', 'dispatchEvent',
  'getAttribute', 'setAttribute', 'removeAttribute', 'hasAttribute', 'setProperty', 'getPropertyValue', 'toLocaleString', 'toLocaleDateString',
  'toLocaleTimeString', 'localeCompare', 'push', 'replace', 'prefetch', 'refresh', 'on', 'off', 'once', 'emit', 'subscribe', 'invalidateQueries',
  'setQueryData', 'getQueryData', 'from', 'select', 'eq', 'neq', 'order', 'where', 'findUnique', 'findMany', 'create', 'update', 'upsert', 'channel',
  'mark', 'measure', 'setItem', 'getItem', 'removeItem', 'format', 'parse', 'register', 'watch', 'setValue', 'getValues', 'trigger', 'resetField',
  'animate', 'to', 'fromTo', 'play', 'scrollTo', 'scrollIntoView', 'focus', 'capture', 'identify', 'track', 'reset', 'group', 'createElement',
]);
const TECHNICAL_CONSTRUCTORS = new Set(['Error', 'TypeError', 'RangeError', 'URL', 'URLSearchParams', 'RegExp', 'Date', 'Event', 'CustomEvent', 'Request', 'Response', 'Headers', 'FormData', 'Blob', 'File', 'Map', 'Set', 'WeakMap', 'Worker', 'BroadcastChannel', 'EventSource', 'WebSocket', 'IntersectionObserver', 'Intl.DateTimeFormat', 'Intl.NumberFormat']);

/** Object keys whose values are never shown to users. */
export const TECHNICAL_KEYS = /^(?:@.*|cache-control|(?:content|accept|x)-[a-z-]+|defaultValues|initialValues|initialState|values|data|payload|body|params|query|variables|searchParams|filters|id|_id|key|slug|href|url|uri|src|path|pathname|route|to|as|icon|image|img|avatar|logo|className|class|style|color|bg|variant|size|type|kind|mode|method|headers|status|state|role|value|field|code|locale|lang|language|currency|unit|format|pattern|regex|mime|accept|target|rel|ref|align|side|position|placement|direction|orientation|theme|tone|intent|event|action|endpoint|queryKey|mutationKey|cacheKey|storageKey|cookie|domain|email|phone|tel|ext|extension|file|filename|fileName|font|weight|width|height|x|y|z|cx|cy|r|d|fill|stroke|viewBox|transform|animation|transition|easing|duration|delay|timezone|timeZone|dateFormat|sort|order|orderBy|filter|scope|permission|permissions|env|provider|strategy|template|layout|component|element|ns|namespace|testId|dataTestId)$/i;

function calleeInfo(callee: t.Node): { name?: string; object?: string; method?: string } {
  if (t.isIdentifier(callee)) return { name: callee.name };
  if ((t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) && !callee.computed && t.isIdentifier(callee.property)) {
    let object = callee.object;
    while ((t.isMemberExpression(object) || t.isOptionalMemberExpression(object)) && !object.computed) object = object.object;
    while (t.isCallExpression(object) && t.isIdentifier(object.callee)) object = object.callee; // cookies().get
    return { object: t.isIdentifier(object) ? object.name : t.isThisExpression(object) ? 'this' : undefined, method: callee.property.name };
  }
  return {};
}

/**
 * True when a string sits where the program uses it as a value (comparison, key, URL, class, event name,
 * API call, storage, type…) rather than as text shown to a person.
 */
/** Rules whose `{ value, message }` object carries a message shown to the user. */
const VALIDATION_RULES = /^(required|pattern|min|max|minLength|maxLength|validate)$/;

export function isTechnicalContext(node: NodePath): boolean {
  let child: NodePath = node;
  let parent: NodePath | null = node.parentPath;

  // Climb through expressions that just pass the value along.
  while (parent && (parent.isConditionalExpression() || parent.isLogicalExpression() || parent.isTSAsExpression() || parent.isTSSatisfiesExpression() || parent.isParenthesizedExpression() || parent.isTSNonNullExpression() || (parent.isBinaryExpression() && parent.node.operator === '+') || parent.isTemplateLiteral() || parent.isSequenceExpression())) {
    if (parent.isConditionalExpression() && child.key === 'test') return true;
    if (parent.isLogicalExpression() && child.key === 'left' && parent.node.operator !== '??') return true;
    child = parent;
    parent = parent.parentPath;
  }
  if (!parent) return true;

  if (parent.isImportDeclaration() || parent.isExportNamedDeclaration() || parent.isExportAllDeclaration() || parent.isImportExpression()) return true;
  if (parent.isDirective() || parent.isDirectiveLiteral() || parent.isTaggedTemplateExpression()) return true;
  if (parent.node.type.startsWith('TS') && !parent.isTSAsExpression() && !parent.isTSSatisfiesExpression()) return true;
  if (parent.isBinaryExpression() && parent.node.operator !== '+') return true; // ===, !==, in, instanceof…
  if (parent.isSwitchCase() || parent.isSwitchStatement()) return true;
  if ((parent.isObjectProperty() || parent.isObjectMethod() || parent.isClassProperty()) && child.key === 'key') return true;
  if ((parent.isMemberExpression() || parent.isOptionalMemberExpression()) && child.key === 'property') return true;
  if (parent.isObjectProperty()) {
    const key = parent.node.key;
    const name = t.isIdentifier(key) ? key.name : t.isStringLiteral(key) ? key.value : null;
    if (name && TECHNICAL_KEYS.test(name)) return true;
    const object = parent.parentPath; // the object literal: check where it goes
    // Validation rules: { pattern: { value: /@/, message: 'Enter a valid email' } } (react-hook-form, …).
    const rule = object?.parentPath;
    if (name === 'message' && rule?.isObjectProperty()) {
      const ruleKey = t.isIdentifier(rule.node.key) ? rule.node.key.name : t.isStringLiteral(rule.node.key) ? rule.node.key.value : '';
      if (VALIDATION_RULES.test(ruleKey)) return !!rule.parentPath && isTechnicalContext(rule.parentPath);
    }
    if (object && isTechnicalContext(object)) return true;
  }
  if (parent.isArrayExpression()) {
    return isTechnicalContext(parent);
  }
  if (parent.isAssignmentExpression()) {
    const left = parent.node.left;
    if (t.isMemberExpression(left) && t.isIdentifier(left.object, { name: 'document' }) && t.isIdentifier(left.property, { name: 'title' })) return false;
    if (t.isMemberExpression(left)) return true; // el.className = …, location.href = …
  }
  if (parent.isNewExpression()) {
    const callee = parent.node.callee;
    const name = t.isIdentifier(callee) ? callee.name : t.isMemberExpression(callee) && t.isIdentifier(callee.object) && t.isIdentifier(callee.property) ? `${callee.object.name}.${callee.property.name}` : '';
    // new Error('…'), new URL('…'), new Date('…')… never hold UI text (errors are for developers).
    return TECHNICAL_CONSTRUCTORS.has(name) || name !== '';
  }
  if ((parent.isCallExpression() || parent.isOptionalCallExpression()) && child.key !== 'callee') {
    const info = calleeInfo(parent.node.callee);
    if (info.name && TECHNICAL_CALLEES.has(info.name)) return true;
    if (info.method && UI_CALLS_ON_TECHNICAL_OBJECTS.has(info.method)) return false; // window.alert / window.confirm
    if (info.object && TECHNICAL_OBJECTS.has(info.object)) return true;
    if (info.method && TECHNICAL_METHODS.has(info.method)) return true;
  }
  return false;
}

/** JSX element name: "Button", "Dialog.Title", "div". */
export function elementName(node: t.JSXOpeningElement): string {
  const name = node.name;
  if (t.isJSXIdentifier(name)) return name.name;
  if (t.isJSXMemberExpression(name)) {
    const parts: string[] = [];
    let current: t.JSXMemberExpression | t.JSXIdentifier = name;
    while (t.isJSXMemberExpression(current)) {
      parts.unshift(current.property.name);
      current = current.object as t.JSXMemberExpression | t.JSXIdentifier;
    }
    parts.unshift((current as t.JSXIdentifier).name);
    return parts.join('.');
  }
  return `${name.namespace.name}:${name.name.name}`;
}

/** DOM attributes whose value people see or hear. */
const DOM_TEXT_ATTRIBUTES = new Set(['placeholder', 'title', 'alt', 'aria-label', 'aria-description', 'aria-placeholder', 'aria-roledescription', 'aria-valuetext', 'label', 'summary', 'abbr']);
/** Props of your own components that never hold text. */
const COMPONENT_TECHNICAL_PROPS = /^(?:className|class|style|key|ref|id|href|src|srcSet|to|as|asChild|variant|size|color|type|name|value|defaultValue|icon|side|align|sideOffset|alignOffset|orientation|position|placement|direction|dir|lang|locale|slug|path|route|method|action|target|rel|htmlFor|form|role|mode|theme|layout|width|height|fill|sizes|priority|quality|loading|decoding|fetchPriority|crossOrigin|referrerPolicy|sandbox|allow|accept|autoComplete|autoFocus|inputMode|pattern|step|min|max|minLength|maxLength|rows|cols|tabIndex|data-.*|aria-(?!label|description|placeholder|roledescription|valuetext).*|on[A-Z].*|.*ClassName|.*Id|.*Url|.*Href|.*Src|.*Key|.*Icon|.*Variant|.*Size|.*Color|.*Mode|.*Type)$/;

/** Whether a JSX attribute holds visible text. */
export function isTextAttribute(element: t.JSXOpeningElement, attribute: string): boolean {
  const name = elementName(element);
  const isDom = /^[a-z]/.test(name) && !name.includes('.');
  if (isDom) {
    if (DOM_TEXT_ATTRIBUTES.has(attribute)) return true;
    if (attribute === 'content' && name === 'meta') {
      const kind = element.attributes.find((item): item is t.JSXAttribute => t.isJSXAttribute(item) && t.isJSXIdentifier(item.name) && /^(name|property)$/.test(item.name.name));
      return Boolean(kind && t.isStringLiteral(kind.value) && /^(description|keywords|application-name|apple-mobile-web-app-title|og:(title|description|site_name|image:alt)|twitter:(title|description|image:alt))$/.test(kind.value.value));
    }
    if (attribute === 'value' && name === 'input') {
      const type = element.attributes.find((item): item is t.JSXAttribute => t.isJSXAttribute(item) && t.isJSXIdentifier(item.name, { name: 'type' }));
      return Boolean(type && t.isStringLiteral(type.value) && /^(submit|button|reset)$/.test(type.value.value));
    }
    return false;
  }
  return !COMPONENT_TECHNICAL_PROPS.test(attribute);
}

const TECHNICAL_ATTRIBUTE_PATTERN = /^(?:className|class|style|key|id|href|src|srcSet|to|type|name|htmlFor|rel|target|method|action|as|ref|lang|dir|xmlns.*|viewBox|d|fill|stroke.*|data-.*|on[A-Z].*)$/;

/** Attribute whose value is never text (whatever the element). */
export function isTechnicalAttribute(attribute: string): boolean {
  return TECHNICAL_ATTRIBUTE_PATTERN.test(attribute);
}
