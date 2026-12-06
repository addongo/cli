import chalk from 'chalk';
import { cliVersion } from '../core/version';

const b = chalk.bold;
const d = chalk.dim;

export const COMMAND_HELP: Record<string, string> = {
  init: `${b('addongo init')} — set up next-intl in a Next.js (App Router) project

Creates what is missing and never overwrites your files: i18n/routing.ts, i18n/request.ts,
i18n/navigation.ts, proxy.ts (middleware.ts before Next 16), app/[locale]/layout.tsx,
messages/<locale>.json, and adds the next-intl plugin to next.config. Installs next-intl
with your package manager (npm, pnpm, yarn or bun).

Options
  --locales <list>     languages of the site, e.g. en,fr,es (first = default)
  --default <locale>   default language (default: first of --locales)
  --dir <folder>       messages folder (default: messages)
  --no-install         do not install next-intl
  --dry-run            show what would change, change nothing
  -y, --yes            do not ask for confirmation`,

  scan: `${b('addongo scan')} [file or folder...] — move every visible text of your app into messages/<locale>.json

Replaces texts with t('Namespace.key') (next-intl) and adds them to the messages file of the
source language, following the imports of the scanned files:
  • JSX text, sentences with {variables}, placeholder/title/alt/aria-label, text props of your components
  • texts in component and hook code: toast(), setError(), confirm(), local labels and lists
  • metadata (title, description, Open Graph) → generateMetadata()
  • constants (through localize(t, …)) and helper functions (they receive t), wherever they are used
  • plurals: n === 1 ? 'item' : 'items', \`\${n} file\${n === 1 ? '' : 's'}\` → {n, plural, one {…} other {…}}
  • rich text: a link, bold text or <br /> inside a sentence stays one message (t.rich)
  • Server Actions: their messages are translated in the language of the calling page
  • existing useTranslations('Namespace') calls are respected
Dynamic values, comparisons, CSS classes, URLs, ids and API calls are left untouched.
Ends with the list of texts that could not be translated automatically, with file, line and reason.

Options
  --locale <code>      language the texts are written in (default: defaultLocale of i18n/routing.ts)
  --dir <folder>       messages folder (default: messages)
  --no-follow          scan only the given files, not their imports
  --props <list>       only translate these object properties in constants
  --stable-keys        keys key_1, key_2… instead of keys made from the text
  --strict             exit with an error if texts are left untranslated; with --dry-run,
                       also while texts are not extracted yet (CI)
  --dry-run            show the texts found, change nothing
  -y, --yes            do not ask for confirmation`,

  translate: `${b('addongo translate')} — translate messages/<source>.json into the other languages

Only missing keys, and keys whose source text changed, are translated (use --force to redo everything);
obsolete keys are removed. messages/.addongo.json remembers the source texts: commit it.
Variables, plurals ({count, plural, …}) and tags (<b>…</b>) are preserved. Names stay as written:
the site, brand, company and people names found in the messages, plus --keep.

Options
  --from <locale>      source language (default: defaultLocale of i18n/routing.ts)
  --to <list>          target languages, e.g. es,de (default: every other file; new files are created)
  --engine <name>      deepl, openai, ollama or addongo (default: the one whose key is in .env, else addongo)
  --dir <folder>       messages folder (default: messages)
  --force              retranslate keys that already have a translation
  --keep <list>        other names to keep as written, e.g. "Northwind,Acme" (also TRANSLATION_KEEP)
  --dry-run            show what would be translated and the characters needed
  -y, --yes            do not ask for confirmation

Engines (your own key is free and unlimited on our side)
  deepl     DEEPL_API_KEY (the DeepL API Free plan covers 500,000 characters a month)
  openai    OPENAI_API_KEY, model OPENAI_TRANSLATION_MODEL (default gpt-4o-mini);
            OPENAI_BASE_URL for any OpenAI-compatible API (Mistral, Groq, OpenRouter…)
  ollama    a model on your machine, nothing leaves it: OLLAMA_TRANSLATION_MODEL (default qwen2.5:7b), OLLAMA_HOST
  addongo   TRANSLATION_API_KEY from https://addongo.com — open translation models hosted by Addongo, no other account needed`,

  check: `${b('addongo check')} <url> — find the language problems of a live site, whatever it is built with

Reads the page and its other languages as a crawler does (no JavaScript) and reports: wrong or missing
<html lang>, missing or invalid hreflang tags, canonical pointing to another language, titles and texts
left in the first language, pages with almost no text in the HTML. No account, nothing to install on the site.

Options
  --strict             exit with an error when a problem marked with a cross is found (for CI)`,

  status: `${b('addongo status')} — check your API key, quota and translation progress

Options
  --from <locale>      source language (default: defaultLocale of i18n/routing.ts)
  --dir <folder>       messages folder
  --check              exit with an error when translations are missing or outdated (for CI)`,
};

export function showHelp(command?: string): void {
  if (command && COMMAND_HELP[command]) {
    console.log(`\n${COMMAND_HELP[command]}\n`);
    return;
  }
  console.log(`
${b('Addongo')} ${d(`v${cliVersion()}`)} — make your Next.js app multilingual with next-intl

${b('Usage')}
  addongo <command> [options]

${b('Commands')}
  init         set up next-intl in your project
  scan         move the texts of your pages and components into messages/<locale>.json
  translate    translate the messages into your other languages
  check        find the language problems of a live site: ${d('addongo check example.com')}
  status       API key, quota and translation progress
  help         this help; ${d('addongo help <command>')} for details
  version      installed version

${b('Typical workflow')}
  npx addongo init --locales en,fr,es
  npx addongo scan src/app
  npx addongo translate

${b('Configuration')} ${d('(.env at the root of your project)')}
  TRANSLATION_API_KEY   your Addongo API key (https://addongo.com/dashboard)
  TRANSLATION_ENGINE    default engine: deepl, openai, ollama or addongo
  DEEPL_API_KEY / OPENAI_API_KEY   use your own engine (picked automatically)
`);
}
