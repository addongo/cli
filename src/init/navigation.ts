import { parse } from '@babel/parser';
import * as t from '@babel/types';
import { printFile } from '../core/print';

/** Hooks of next/navigation that next-intl's createNavigation() replaces one for one. */
const LOCALE_AWARE_HOOKS = new Set(['usePathname', 'useRouter']);

export interface NavigationRewrite {
  code: string;
  /** What changed, for the summary: "Link", "usePathname", "Route"… */
  changed: string[];
}

const importedName = (specifier: t.ImportSpecifier): string => (t.isIdentifier(specifier.imported) ? specifier.imported.name : specifier.imported.value);

/**
 * Makes a file's navigation locale-aware: next/link and usePathname/useRouter from next/navigation come from
 * the project's i18n/navigation module, so links keep the current language and usePathname returns "/pricing"
 * instead of "/fr/pricing". With typed routes, `Route` from "next" (which now describes "/[locale]/…" paths)
 * becomes the `Pathname` type of that module. Returns null when the file has nothing to change.
 *
 * redirect() is left alone: next-intl's version takes `{ href, locale }`, not a plain path.
 */
export function localizeNavigation(source: string, navigationModule: string, typedRoutes: boolean): NavigationRewrite | null {
  if (!/next\/link|next\/navigation|from\s+['"]next['"]/.test(source)) return null;
  let ast: t.File;
  try {
    ast = parse(source, { sourceType: 'module', plugins: ['jsx', 'typescript'] });
  } catch {
    return null; // the scan reports files it cannot parse
  }

  const body = ast.program.body;
  const values: t.ImportSpecifier[] = [];
  const types: t.ImportSpecifier[] = [];
  const changed: string[] = [];

  for (let index = body.length - 1; index >= 0; index--) {
    const statement = body[index];
    if (!t.isImportDeclaration(statement)) continue;
    const from = statement.source.value;
    const typeOnly = statement.importKind === 'type';

    if (from === 'next/link' && !typeOnly) {
      const link = statement.specifiers.find((specifier) => t.isImportDefaultSpecifier(specifier));
      if (!link) continue;
      values.unshift(t.importSpecifier(t.identifier(link.local.name), t.identifier('Link')));
      statement.specifiers = statement.specifiers.filter((specifier) => specifier !== link);
      changed.push('Link');
    } else if (from === 'next/navigation' && !typeOnly) {
      const moved = statement.specifiers.filter((specifier): specifier is t.ImportSpecifier => t.isImportSpecifier(specifier) && specifier.importKind !== 'type' && LOCALE_AWARE_HOOKS.has(importedName(specifier)));
      values.unshift(...moved.map((specifier) => t.importSpecifier(t.identifier(specifier.local.name), t.identifier(importedName(specifier)))));
      statement.specifiers = statement.specifiers.filter((specifier) => !moved.includes(specifier as t.ImportSpecifier));
      changed.push(...moved.map(importedName));
    } else if (from === 'next' && typedRoutes) {
      const route = statement.specifiers.find((specifier): specifier is t.ImportSpecifier => t.isImportSpecifier(specifier) && importedName(specifier) === 'Route' && (typeOnly || specifier.importKind === 'type'));
      if (!route) continue;
      types.unshift(t.importSpecifier(t.identifier(route.local.name), t.identifier('Pathname')));
      statement.specifiers = statement.specifiers.filter((specifier) => specifier !== route);
      changed.push('Route');
    } else continue;

    if (statement.specifiers.length === 0) body.splice(index, 1);
  }
  if (changed.length === 0) return null;

  // One import from the navigation module, merged with an existing one.
  const lastImport = body.reduce((last, node, index) => (t.isImportDeclaration(node) ? index : last), -1);
  const addImport = (specifiers: t.ImportSpecifier[], kind: 'value' | 'type'): void => {
    if (specifiers.length === 0) return;
    const existing = body.find((node): node is t.ImportDeclaration => t.isImportDeclaration(node) && node.source.value === navigationModule && (node.importKind ?? 'value') === kind);
    if (existing) {
      for (const specifier of specifiers) {
        if (!existing.specifiers.some((item) => item.local.name === specifier.local.name)) existing.specifiers.push(specifier);
      }
      return;
    }
    const declaration = t.importDeclaration(specifiers, t.stringLiteral(navigationModule));
    declaration.importKind = kind;
    body.splice(lastImport + 1, 0, declaration);
  };
  addImport(types, 'type');
  addImport(values, 'value');

  return { code: printFile(ast, source), changed: [...new Set(changed)] };
}

/** `typedRoutes: true` in next.config (Next.js ≥ 15.5; experimental before). */
export function usesTypedRoutes(nextConfigSource: string | null): boolean {
  return !!nextConfigSource && /\btypedRoutes\s*:\s*true\b/.test(nextConfigSource);
}
