import generateModule from '@babel/generator';
import { parse } from '@babel/parser';
import * as t from '@babel/types';

// @babel/generator is a CommonJS module with a `default` export.
const generate = ((generateModule as unknown as { default?: typeof generateModule }).default ?? generateModule) as typeof generateModule;

const OPTIONS = { jsescOption: { minimal: true } } as const;
const PARSER_PLUGINS: NonNullable<Parameters<typeof parse>[1]>['plugins'] = ['jsx', 'typescript', 'decorators-legacy', 'importAttributes', 'explicitResourceManagement'];

/** Code of a statement without its comments, to tell whether a transform changed it. */
const fingerprint = (node: t.Node): string => generate(node, { ...OPTIONS, comments: false }).code;

/** Fingerprint of each top-level statement of the original source, by start offset. */
function originalStatements(source: string): Map<number, string> {
  const statements = new Map<number, string>();
  try {
    for (const node of parse(source, { sourceType: 'module', plugins: PARSER_PLUGINS }).program.body) {
      if (node.start != null) statements.set(node.start, fingerprint(node));
    }
  } catch {
    // unparsable: every statement is printed by Babel
  }
  return statements;
}

// ── Printing changed statements in the project's style ──────────────────
//
// Babel's generator prints every object (and object type) over several lines and drops blank lines. Prettier (run afterwards)
// keeps an object expanded when its input has a line break after "{", and never brings blank lines back.
// So, only for the statements Babel prints: objects that were on one line (or are new) are printed on one
// line, and the blank lines of the source are marked before printing and restored after.

const INLINE = Symbol('alinea.inline');
const BLANK_MARK = '__ALINEA_BLANK_LINE__';

type PrinterLike = {
  tokenChar(code: number): void;
  token(value: string): void;
  space(): void;
  printList(items: t.Node[], trailing: boolean, statement: boolean, indent: boolean): void;
  printJoin(items: t.Node[], statement: boolean, indent: boolean, separator: (this: PrinterLike) => void): void;
  rightBrace(node: t.Node): void;
};

type Inline<N> = N & { [INLINE]?: boolean };
type NodePrinter<N> = (this: PrinterLike, node: Inline<N>) => void;

/** { a: 1, b } on one line when the object was on one line in the source (or is new). */
const inlineObject = (original: NodePrinter<t.ObjectExpression>): NodePrinter<t.ObjectExpression> =>
  function (this: PrinterLike, node) {
    if (!node[INLINE] || node.properties.length === 0 || typeof this.printList !== 'function') return original.call(this, node);
    this.tokenChar(123); // {
    this.space();
    this.printList(node.properties, false, false, false);
    this.space();
    this.rightBrace(node);
  };

/** { label: string; tone: Tone } on one line, same rule (each member prints its own ";"). */
const inlineTypeLiteral = (original: NodePrinter<t.TSTypeLiteral>): NodePrinter<t.TSTypeLiteral> =>
  function (this: PrinterLike, node) {
    if (!node[INLINE] || node.members.length === 0 || typeof this.printJoin !== 'function') return original.call(this, node);
    this.token('{');
    this.space();
    this.printJoin(node.members, false, false, function (this: PrinterLike) {
      this.space();
    });
    this.space();
    this.rightBrace(node);
  };

const PATCHES: Record<string, (original: NodePrinter<never>) => NodePrinter<never>> = {
  ObjectExpression: inlineObject as never,
  TSTypeLiteral: inlineTypeLiteral as never,
};

(() => {
  for (const [type, patch] of Object.entries(PATCHES)) {
    try {
      // @babel/generator ≥ 7.27 dispatches through a table of [printer, id, needsParens]…
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const table = require('@babel/generator/lib/nodes').generatorInfosMap as Map<string, [NodePrinter<never>, ...unknown[]]> | undefined;
      const info = table?.get(type);
      if (info && typeof info[0] === 'function') info[0] = patch(info[0]);
    } catch {
      // older layout, see below
    }
    try {
      // …older versions call the printer's prototype methods.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const prototype = require('@babel/generator/lib/printer').default?.prototype as Record<string, unknown> | undefined;
      if (typeof prototype?.[type] === 'function') prototype[type] = patch(prototype[type] as NodePrinter<never>);
    } catch {
      // another layout: Babel's default printing
    }
  }
})();

/** Marks what Babel should print on one line, and the statements a blank line came before in the source. */
function prepareForPrinting(statement: t.Node, blankBefore: (line: number) => boolean): void {
  t.traverseFast(statement, (node) => {
    const oneLine = !node.loc || node.loc.start.line === node.loc.end.line;
    if (t.isObjectExpression(node) && oneLine && node.properties.every((property) => !t.isObjectMethod(property) && !node.loc === !property.loc)) (node as Inline<t.ObjectExpression>)[INLINE] = true;
    if (t.isTSTypeLiteral(node) && oneLine) (node as Inline<t.TSTypeLiteral>)[INLINE] = true;
    const statements = t.isBlockStatement(node) || t.isStaticBlock(node) ? node.body : t.isSwitchCase(node) ? node.consequent : t.isClassBody(node) ? node.body : null;
    statements?.forEach((inner, index) => {
      const line = startLine(inner);
      if (index > 0 && line !== null && blankBefore(line)) t.addComment(inner, 'leading', BLANK_MARK, false);
    });
  });
}

const restoreBlankLines = (code: string): string => code.replace(new RegExp(`^([ \\t]*)/\\*${BLANK_MARK}\\*/[ \\t]*(\\r?\\n[ \\t]*)?`, 'gm'), '\n$1');

/** First line of a statement in the original source, comments included; null for a node the CLI created. */
function startLine(node: t.Node): number | null {
  const first = node.leadingComments?.[0] ?? node;
  return first.loc?.start.line ?? null;
}

/**
 * Prints a modified file and keeps its layout. Statements the transform did not touch are copied from the
 * source as they were (Babel's generator would reformat them: blank lines dropped, objects spread over several
 * lines). Changed and new statements are printed by Babel, with the blank lines of the original source back in
 * place; new ones get the usual spacing: imports grouped together, a blank line around everything else.
 */
export function printFile(ast: t.File, source: string): string {
  const lines = source.split(/\r?\n/);
  const blankBefore = (line: number): boolean => line > 1 && lines[line - 2].trim() === '';

  const parts: string[] = [];
  const { directives, interpreter, body } = ast.program;
  if (directives.length || interpreter) parts.push(generate(t.program([], directives, 'module', interpreter), OPTIONS, source).code);

  // A comment between two statements is attached to both (even once new imports sit between them):
  // keep it only before the statement it introduces.
  // A comment on the same line as the end of a statement stays its trailing comment.
  const sameLine = (comment: t.Comment, node: t.Node): boolean => !!node.loc && comment.loc?.start.line === node.loc.end.line;
  const trailingOnLine = new Set(body.flatMap((node) => (node.trailingComments ?? []).filter((comment) => sameLine(comment, node)).map((comment) => comment.start)));
  for (const node of body) {
    if (node.leadingComments?.length) node.leadingComments = node.leadingComments.filter((comment) => !trailingOnLine.has(comment.start));
  }
  const leading = new Set(body.flatMap((node) => (node.leadingComments ?? []).map((comment) => comment.start)));
  for (const node of body) {
    if (node.trailingComments?.length) node.trailingComments = node.trailingComments.filter((comment) => !leading.has(comment.start));
  }

  const original = originalStatements(source);
  const print = (node: t.Statement): string => {
    if (node.start != null && node.end != null && original.get(node.start) === fingerprint(node)) {
      const start = Math.min(node.start, ...(node.leadingComments ?? []).map((comment) => comment.start ?? node.start!));
      const end = Math.max(node.end, ...(node.trailingComments ?? []).map((comment) => comment.end ?? node.end!));
      return source.slice(start, end);
    }
    prepareForPrinting(node, blankBefore);
    return restoreBlankLines(generate(node, OPTIONS, source).code);
  };

  body.forEach((node, index) => {
    const code = print(node);
    if (!parts.length) return void parts.push(code);
    if (index === 0) {
      // First statement after the directives: keep the blank line that followed 'use client'.
      const end = directives.at(-1)?.loc?.end.line ?? interpreter?.loc?.end.line;
      const blankAfterDirectives = end !== undefined && lines[end]?.trim() === '';
      return void parts.push(blankAfterDirectives ? `\n${code}` : code);
    }
    const prev = index > 0 ? body[index - 1] : null;
    const line = startLine(node);
    const isImport = t.isImportDeclaration(node);
    const prevIsImport = prev ? t.isImportDeclaration(prev) : false;
    let blank: boolean;
    if (line !== null) {
      // Original statement: as in the source, plus the gap a new statement right before it needs.
      blank = blankBefore(line) || (!!prev && startLine(prev) === null && (!prevIsImport || !isImport));
    } else {
      blank = !(isImport && (prevIsImport || !prev)); // new import next to imports stays in the group
    }
    parts.push(`${blank ? '\n' : ''}${code}`);
  });
  return `${parts.join('\n')}\n`;
}
