# addongo

Make your Next.js app multilingual in three commands. `addongo` sets up [next-intl](https://next-intl.dev), moves the hard-coded texts of your pages and components into message files, and translates the missing keys with **your own DeepL or OpenAI key, a local Ollama model**, or the Addongo engine.

```bash
npx addongo init --locales en,fr,es   # set up next-intl
npx addongo scan src/app              # move texts into messages/en.json
npx addongo translate                 # fill messages/fr.json and messages/es.json
```

Not sure your site needs it? Check any live site first, whatever it is built with:

```bash
npx addongo check example.com         # wrong lang, missing hreflang, texts left untranslated…
```

Free and open source (MIT). Requirements: Node.js 20 or newer, a Next.js project using the App Router.

## Why not just ask your coding assistant?

You can, and for ten strings you should. On a whole app, the difference is that `addongo` is a program, not a prompt:

- **Same input, same output.** `scan` is a code transform (Babel AST), not a model: running it twice changes nothing, and two developers get the same keys.
- **Nothing is skipped silently.** Every text it cannot extract is listed with file, line and the reason. An assistant that forgets a toast message does not tell you.
- **Plurals and variables are checked, not hoped for.** `count === 1 ? 'item' : 'items'` becomes an ICU plural; a translation that damaged a `{variable}`, a plural or a tag is never written.
- **Only missing keys are sent**, so the tenth run costs the new texts, not the whole app.
- **It runs in CI**: a pull request that adds a hard-coded text fails (see [CI](#ci)).
- **Your code never leaves your machine.** Only the message texts go to the engine you choose, and with Ollama nothing leaves at all.

## Translation engines

`translate` picks the engine whose key is in your `.env`: DeepL, then OpenAI, else Addongo. `--engine` or `TRANSLATION_ENGINE` overrides it.

| Engine | Setup | Cost |
| --- | --- | --- |
| `deepl` | `DEEPL_API_KEY=...` | DeepL API Free covers 500,000 characters a month |
| `openai` | `OPENAI_API_KEY=...`, `OPENAI_TRANSLATION_MODEL` (default `gpt-4o-mini`). `OPENAI_BASE_URL` works with any OpenAI-compatible API (Mistral, Groq, OpenRouter, a vLLM server…) | your provider's price |
| `ollama` | [Ollama](https://ollama.com) running locally, `ollama pull qwen2.5:7b` (`OLLAMA_TRANSLATION_MODEL`, `OLLAMA_HOST`) | free, nothing leaves your machine |
| `addongo` | `TRANSLATION_API_KEY` from [addongo.com](https://addongo.com) | free plan; open translation models (OPUS-MT, M2M-100) hosted by Addongo, no other account needed |

For the best quality on short interface texts, use DeepL or a recent LLM. The Addongo engine is the quickest way to try without any other account.

Your keys stay in `.env` (keep it out of git). `addongo status` checks the Addongo key and the translation progress.

## Commands

### `init` — set up next-intl

```bash
addongo init --locales en,fr,es
```

Creates what is missing and **never overwrites an existing file**:

- `i18n/routing.ts`, `i18n/request.ts`, `i18n/navigation.ts` (in `src/` when your app uses it)
- `proxy.ts` (`middleware.ts` before Next.js 16)
- `app/[locale]/layout.tsx` — your existing root layout is moved there (fonts, CSS and metadata kept), so each language has its own `<html lang>`. With Next.js 16.3+ the locale is read with `next/root-params`, so pages stay statically rendered, including with `cacheComponents`
- moves your pages into `app/[locale]/` and fixes the imports, theirs and those that point to them (API routes, icons, `robots`, `sitemap` stay in place)
- adds the next-intl plugin to `next.config`
- makes navigation locale-aware: `next/link`, `usePathname` and `useRouter` now come from `i18n/navigation`, so links keep the language and active links still work; with `typedRoutes`, `Route` from `next` becomes the `Pathname` type of that module
- `messages/<locale>.json` for each language
- installs `next-intl` with your package manager (npm, pnpm, yarn or bun)

Run it again later to add languages: `addongo init --locales de`.

| Option | |
| --- | --- |
| `--locales <list>` | languages of the site; the first one is the default |
| `--default <locale>` | default language |
| `--dir <folder>` | messages folder (default `messages`) |
| `--no-install` | do not install next-intl |
| `--dry-run` | show the plan, change nothing |
| `-y, --yes` | no confirmation |

### `scan` — extract texts

```bash
addongo scan src/app                 # every page and the components they import
addongo scan src/components/Hero.tsx  # one file and its imports
addongo scan --dry-run                # preview
```

Replaces visible texts with `t('Namespace.key')` and adds them to the messages file of your source language:

```tsx
// before
<h1>Welcome back</h1>
<input placeholder="Search…" />
<p>{`Hello ${user.name}!`}</p>
<p>© {year} Addongo. All rights reserved.</p>
<button>{open ? 'Close' : 'Open'}</button>
<Select options={STATUS_OPTIONS} />

// after
const t = useTranslations();
<h1>{t('Home.welcomeBack')}</h1>
<input placeholder={t('Home.search')} />
<p>{t('Home.hello', { name: user.name })}</p>
<p>{t('Home.addongoAllRightsReserved', { year })}</p>
<button>{open ? t('Home.close') : t('Home.open')}</button>
<Select options={localize(t, STATUS_OPTIONS)} />
```

What is translated:

- **JSX**: text, sentences mixing text and values (`© {year} Addongo` stays one message), `placeholder` / `title` / `alt` / `aria-*`, `<option>` / `<optgroup label>`, `<input type="submit" value>`, and the text props of your own components (`<Card heading="…" />`, `<Button label="…" />`).
- **Rich text**: a sentence with a link, bold text or a line break stays one message, rendered with `t.rich()`: `Read our <link>terms</link>.`, `First line<br></br>Second line`.
- **Component and hook code**: `toast.success("Saved")`, `toast.promise(…, { loading, success, error })`, `setError("Invalid email")`, `alert` / `confirm(…)`, `document.title`, validation messages (`register('email', { required: '…', pattern: { value, message: '…' } })`), local lists and objects, `cond ? "a" : "b"`, template strings (as `{variables}`), default prop values (`label = "Submit"`).
- **Server Actions** (`'use server'` files): returned messages are translated in the language of the page that called the action, through the small `i18n/action.ts` helper added to your project (`next/root-params` is not available in Server Actions).
- **Metadata**: `export const metadata = { title, description, openGraph… }` becomes `generateMetadata()` with translated values; existing `generateMetadata` functions are translated too.
- **Constants**, in any file: their texts become keys and **every use** is wrapped with `localize(t, …)`, so the translation follows the data everywhere — `.map()`, props, third-party components (`<Select options={localize(t, OPTIONS)} />`). The small `i18n/localize.ts` helper is added to your project.
- **Helper functions** with text (`statusText(status)`, `renderRow(item)`, `` (n) => `${n} items` ``), in any file: they receive `t` as first parameter and every call is updated (`statusText(t, status)`).
- A constant or helper is only converted when **all** its uses in the project can be updated (inside components, hooks or other converted helpers); otherwise it is kept and reported with the place that blocks it.
- **Existing next-intl code** is respected: with `const t = useTranslations('Home')`, new keys go under `Home` and calls stay relative. A component that uses another library's `t` is left untouched and reported.
- **Plurals**: `count === 1 ? 'member' : 'members'` (also `!== 1`, `> 1`), `Up to {n} {n === 1 ? 'seat' : 'seats'}` and `` `${n} file${n === 1 ? '' : 's'}` `` become ICU plurals such as `{n, plural, one {# file} other {# files}}`.
- **Special files**: `opengraph-image`, `twitter-image`, `icon`, `manifest`… inside `app/[locale]` use `await getTranslations()`; outside `[locale]` (where the language is unknown) they are reported.

What is left untouched: dynamic values (`{user.name}`), values the code compares or stores (`status === 'active'`, `useState('All')` when compared), CSS classes, URLs, ids, e-mails, API calls, storage keys, `<code>`/`<pre>`/`<abbr>`, and the language names of a language picker (`<option value="fr">Français</option>`).

**Nothing is skipped silently**: the scan ends with the list of texts it could not translate automatically, with file, line and what to do (for example a zod schema at module level or a class component). `--strict` makes the command fail while such texts remain; in CI, `addongo scan --strict --dry-run` also fails while texts are not extracted yet. For a reported text that is not meant for users, add a `// addongo-ignore` comment on its line or the line above, or `// addongo-ignore-file` in the file. Strings written over four lines or more (AI prompts, scripts) are not reported.

Other details:

- Adds `useTranslations()` (or `await getTranslations()` in async server components and `generateMetadata`) and the imports.
- Namespaces come from the route or file name: `app/[locale]/pricing/page.tsx` → `Pricing`, `components/PlanCard.tsx` → `PlanCard`.
- Existing keys are reused, identical texts share one key, and running it twice changes nothing.
- Code it does not change is kept exactly as written; changed code keeps its blank lines and is formatted with your Prettier configuration. Commit before scanning to review the changes easily.

| Option | |
| --- | --- |
| `--locale <code>` | language the texts are written in (default: `defaultLocale` of `i18n/routing.ts`) |
| `--no-follow` | do not scan imported files |
| `--props <list>` | only translate these object properties in constants |
| `--stable-keys` | `key_1`, `key_2`… instead of keys made from the text |
| `--strict` | fail when texts are left untranslated; with `--dry-run`, also when texts are not extracted yet (CI) |
| `--dir <folder>` | messages folder |
| `--dry-run` / `-y, --yes` | preview / no confirmation |

### `translate` — translate messages

```bash
addongo translate                    # every language, missing keys only
addongo translate --to de,it         # creates de.json and it.json
addongo translate --engine deepl     # with your own DeepL key
addongo translate --dry-run          # what would be translated, and the characters needed
```

- Only **missing keys** are translated, so running it after each `scan` costs only the new texts.
- **Outdated translations are found**: when you edit a text in the source language, its translations are redone, unless you updated them yourself. `messages/.addongo.json` remembers which text each translation was made from: commit it.
- `--force` retranslates everything.
- Target files follow the structure and key order of the source; keys removed from the source are removed.
- `{variables}`, plurals (`{count, plural, one {# item} other {# items}}`, whose branches are translated) and tags (`<b>…</b>`) are kept intact. A translation whose placeholders were damaged is never written.
- **Names stay as written**: the site, brand, company and people names found in the messages (`name`, `siteName`, `author`… keys) are never sent to the engine, even inside a sentence. Add others with `--keep "Northwind,Acme"` or `TRANSLATION_KEEP`.
- Identical texts are translated once; texts are sent in batches. With the Addongo engine, it first checks that your plan has enough characters left.
- If it stops (quota, network), what was translated is saved; run the same command again to finish.
- A batch that gets no answer is **never sent again** (it may already be counted on the server); each batch carries an `Idempotency-Key`.

| Option | |
| --- | --- |
| `--from <locale>` | source language (default: `defaultLocale` of `i18n/routing.ts`) |
| `--to <list>` | target languages (default: every other file in the messages folder) |
| `--engine <name>` | `deepl`, `openai`, `ollama` or `addongo` (default: the engine whose key is set, else `addongo`) |
| `--force` | retranslate existing translations |
| `--keep <list>` | other names to keep as written (also `TRANSLATION_KEEP`) |
| `--dir <folder>` | messages folder |
| `--dry-run` / `-y, --yes` | preview / no confirmation |

### `check` — audit a live site

```bash
addongo check example.com            # the page and its other languages
addongo check https://preview.example.com --strict   # exit code 1 on errors (CI)
```

Works on any website. Reads one page per language as a crawler does, without running JavaScript, and reports a wrong or missing `<html lang>`, missing, relative or invalid `hreflang` tags, a canonical that points to another language, titles and sentences left in the first language, and pages with almost no text in the HTML. Languages are found through `hreflang` tags or `/fr`-style links.

### `status` — check progress

```bash
addongo status          # API key, characters left, progress per language
addongo status --check  # exit code 1 if translations are missing or outdated (CI)
```

## Configuration

Read from the environment or the `.env` file at the root of your project.

| Variable | |
| --- | --- |
| `TRANSLATION_API_KEY` | Addongo API key |
| `TRANSLATION_ENGINE` | default engine: `deepl`, `openai`, `ollama` or `addongo` |
| `OPENAI_API_KEY`, `OPENAI_TRANSLATION_MODEL` | OpenAI engine (default model `gpt-4o-mini`) |
| `DEEPL_API_KEY` | DeepL engine (`:fx` keys use the free API) |
| `OLLAMA_TRANSLATION_MODEL`, `OLLAMA_HOST` | Ollama engine (default `qwen2.5:7b` on `http://localhost:11434`) |
| `OPENAI_BASE_URL` | any OpenAI-compatible API |
| `TRANSLATION_TIMEOUT_MS`, `TRANSLATION_RETRIES` | timeout (default 600000 for translations: the model may need to load, 60000 otherwise) and retries (default 4) |
| `ADDONGO_API_URL` | other Addongo API address (default `https://api.addongo.com/api/v1`) |

Translations made with OpenAI or DeepL are counted in your Addongo dashboard when `TRANSLATION_API_KEY` is set (the number of characters only, never the texts). Ollama translations are never reported.

## CI

Fail a pull request that adds hard-coded texts or leaves translations missing:

```yaml
# .github/workflows/i18n.yml
on: pull_request
jobs:
  i18n:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: addongo/cli@v1
        with:
          scan-path: src/app
```

Or translate the missing keys on every push to `main` and get a pull request to review:

```yaml
on:
  push:
    branches: [main]
    paths: ['messages/en.json']
permissions:
  contents: write
  pull-requests: write
jobs:
  translate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: addongo/cli@v1
        with:
          mode: translate
        env:
          DEEPL_API_KEY: ${{ secrets.DEEPL_API_KEY }}
```

(Allow GitHub Actions to create pull requests in Settings → Actions → General.)

Without the action: `npx addongo scan src/app --strict --dry-run` and `npx addongo status --check` exit with code 1 when something is missing.

## Formerly Alinea

This CLI was published as `alinea-cli` and `@addongo/alinea-cli` (not related to the Alinea CMS). Replace `npx alinea-cli` with `npx addongo`; commands and options are the same. `localefiles`, `scanfile`, `scan-file-advanced` and `translations` from version 1 still run `init`, `scan` and `translate`.

## License

MIT © 2026 Addongo
