import { parse } from '@babel/parser';
import * as t from '@babel/types';
import path from 'path';
import { printFile } from '../core/print';
import { aliasImport, loadAliases } from '../scan/resolve';

function relativeImport(fromFile: string, absoluteTarget: string): string {
  let result = path.relative(path.dirname(fromFile), absoluteTarget).replace(/\\/g, '/');
  if (!result.startsWith('.')) result = `./${result}`;
  return result;
}

function addImport(ast: t.File, source: string, name: string, isDefault = false): void {
  const body = ast.program.body;
  const existing = body.find((node): node is t.ImportDeclaration => t.isImportDeclaration(node) && node.source.value === source && node.importKind !== 'type');
  const specifier = isDefault ? t.importDefaultSpecifier(t.identifier(name)) : t.importSpecifier(t.identifier(name), t.identifier(name));
  if (existing) {
    if (!existing.specifiers.some((item) => item.local.name === name)) existing.specifiers.push(specifier);
    return;
  }
  let index = 0;
  while (index < body.length && t.isImportDeclaration(body[index])) index++;
  body.splice(index, 0, t.importDeclaration([specifier], t.stringLiteral(source)));
}

function jsxName(node: t.JSXOpeningElement): string | null {
  return t.isJSXIdentifier(node.name) ? node.name.name : null;
}

function findElement(node: t.Node, name: string): t.JSXElement | null {
  if (t.isJSXElement(node) && jsxName(node.openingElement) === name) return node;
  for (const key of t.VISITOR_KEYS[node.type] ?? []) {
    const child = (node as unknown as Record<string, unknown>)[key];
    const children = Array.isArray(child) ? child : [child];
    for (const item of children) {
      if (item && typeof item === 'object' && 'type' in item) {
        const found = findElement(item as t.Node, name);
        if (found) return found;
      }
    }
  }
  return null;
}

/**
 * Turns the existing app/layout.tsx into app/[locale]/layout.tsx (the new root layout):
 * relative imports are fixed, <html lang> uses the current locale, <body> content is wrapped in
 * NextIntlClientProvider and generateStaticParams is added. Returns null if the layout has an unusual shape.
 */
export function convertRootLayout(source: string, oldFile: string, newFile: string, routingFile: string, fromParams = false): string | null {
  let ast: t.File;
  try {
    ast = parse(source, { sourceType: 'module', plugins: ['jsx', 'typescript'] });
  } catch {
    return null;
  }

  // Default-exported layout function
  let fn: t.FunctionDeclaration | t.FunctionExpression | t.ArrowFunctionExpression | null = null;
  for (const statement of ast.program.body) {
    if (!t.isExportDefaultDeclaration(statement)) continue;
    const declaration = statement.declaration;
    if (t.isFunctionDeclaration(declaration) || t.isArrowFunctionExpression(declaration) || t.isFunctionExpression(declaration)) fn = declaration;
    else if (t.isIdentifier(declaration)) {
      for (const other of ast.program.body) {
        if (t.isFunctionDeclaration(other) && other.id?.name === declaration.name) fn = other;
        if (t.isVariableDeclaration(other)) {
          for (const declarator of other.declarations) {
            if (t.isIdentifier(declarator.id) && declarator.id.name === declaration.name && (t.isArrowFunctionExpression(declarator.init) || t.isFunctionExpression(declarator.init))) fn = declarator.init;
          }
        }
      }
    }
  }
  if (!fn) return null;

  const html = findElement(fn.body, 'html');
  const body = findElement(fn.body, 'body');
  if (!html || !body) return null;

  // Relative imports now start one folder deeper
  for (const statement of ast.program.body) {
    if ((t.isImportDeclaration(statement) || t.isExportNamedDeclaration(statement) || t.isExportAllDeclaration(statement)) && statement.source?.value.startsWith('.')) {
      statement.source.value = relativeImport(newFile, path.resolve(path.dirname(oldFile), statement.source.value));
    }
  }

  // <html lang={locale}>
  html.openingElement.attributes = html.openingElement.attributes.filter((attribute) => !(t.isJSXAttribute(attribute) && t.isJSXIdentifier(attribute.name) && attribute.name.name === 'lang'));
  html.openingElement.attributes.unshift(t.jsxAttribute(t.jsxIdentifier('lang'), t.jsxExpressionContainer(t.identifier('locale'))));

  // <body><NextIntlClientProvider>…</NextIntlClientProvider></body>
  const provider = t.jsxIdentifier('NextIntlClientProvider');
  if (!findElement(body, 'NextIntlClientProvider')) {
    body.children = [t.jsxText('\n'), t.jsxElement(t.jsxOpeningElement(provider, []), t.jsxClosingElement(t.jsxIdentifier('NextIntlClientProvider')), body.children), t.jsxText('\n')];
  }

  fn.async = true;
  const prepend = (statements: t.Statement[]): void => {
    if (t.isBlockStatement(fn!.body)) fn!.body.body.unshift(...statements);
    else fn!.body = t.blockStatement([...statements, t.returnStatement(fn!.body)]);
  };
  // const locale = await getLocale();
  const declaration = t.variableDeclaration('const', [t.variableDeclarator(t.identifier('locale'), t.awaitExpression(t.callExpression(t.identifier('getLocale'), [])))]);
  if (fromParams) {
    // Next.js < 16.3: the locale comes from the route params, and setRequestLocale keeps the pages static.
    const props = fn.params[0];
    if (!t.isObjectPattern(props) || props.properties.some((item) => t.isRestElement(item) || (t.isIdentifier(item.key) && item.key.name === 'params'))) return null;
    props.properties.push(t.objectProperty(t.identifier('params'), t.identifier('params'), false, true));
    if (t.isTSTypeAnnotation(props.typeAnnotation)) {
      props.typeAnnotation.typeAnnotation = t.tsIntersectionType([props.typeAnnotation.typeAnnotation, t.cloneNode((parse('type P = { params: Promise<{ locale: string }> }', { plugins: ['typescript'] }).program.body[0] as t.TSTypeAliasDeclaration).typeAnnotation, true, true)]);
    }
    prepend(parse('const { locale } = await params;\nif (!hasLocale(routing.locales, locale)) notFound();\nsetRequestLocale(locale);', { sourceType: 'module', allowAwaitOutsideFunction: true }).program.body.map((node) => t.cloneNode(node, true, true)));
    addImport(ast, 'next-intl', 'hasLocale');
    addImport(ast, 'next/navigation', 'notFound');
  } else {
    prepend([declaration]);
  }

  addImport(ast, 'next-intl', 'NextIntlClientProvider');
  addImport(ast, 'next-intl/server', fromParams ? 'setRequestLocale' : 'getLocale');
  addImport(ast, aliasImport(routingFile, loadAliases()) ?? relativeImport(newFile, routingFile).replace(/\.(t|j)sx?$/, ''), 'routing');

  // export function generateStaticParams() { return routing.locales.map((locale) => ({ locale })); }
  const hasStaticParams = ast.program.body.some((node) => t.isExportNamedDeclaration(node) && t.isFunctionDeclaration(node.declaration) && node.declaration.id?.name === 'generateStaticParams');
  if (!hasStaticParams) {
    const staticParams = t.exportNamedDeclaration(
      t.functionDeclaration(
        t.identifier('generateStaticParams'),
        [],
        t.blockStatement([
          t.returnStatement(
            t.callExpression(t.memberExpression(t.memberExpression(t.identifier('routing'), t.identifier('locales')), t.identifier('map')), [
              t.arrowFunctionExpression([t.identifier('locale')], t.objectExpression([t.objectProperty(t.identifier('locale'), t.identifier('locale'), false, true)])),
            ]),
          ),
        ]),
      ),
    );
    const firstNonImport = ast.program.body.findIndex((node) => !t.isImportDeclaration(node));
    ast.program.body.splice(firstNonImport === -1 ? ast.program.body.length : firstNonImport, 0, staticParams);
  }

  return printFile(ast, source);
}
