import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { namespaceFor, scanProject, ScanResult } from '../src/scan/scanner';
import { CORPUS } from './fixtures/corpus';
import { CORPUS2 } from './fixtures/corpus2';
import { CORPUS3 } from './fixtures/corpus3';

let dir: string;

function project(files: Record<string, string>): void {
  for (const [name, content] of Object.entries(files)) fs.outputFileSync(path.join(dir, name), content);
}

function scan(entries: string | string[], existing: Record<string, string> = {}, extra: Partial<Parameters<typeof scanProject>[0]> = {}): ScanResult {
  return scanProject({
    entries: (Array.isArray(entries) ? entries : [entries]).map((entry) => path.join(dir, entry)),
    follow: true,
    existing,
    stableKeys: false,
    cwd: dir,
    localizeModule: path.join(dir, 'src/i18n/localize'),
    ...extra,
  });
}

const fileOf = (result: ScanResult, file: string) => result.files.find((item) => item.file === path.join(dir, file));
const codeOf = (result: ScanResult, file: string): string => fileOf(result, file)?.code ?? '';
const leftoversOf = (result: ScanResult, file: string): string[] => (fileOf(result, file)?.leftovers ?? []).map((item) => `${item.text} — ${item.reason}`);

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'alinea-scan-'));
  project({ 'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }' });
});
afterEach(() => fs.removeSync(dir));

describe('namespaces', () => {
  it('derives namespaces from routes and file names', () => {
    expect(namespaceFor(path.join(dir, 'src/app/[locale]/page.tsx'), dir)).toBe('Home');
    expect(namespaceFor(path.join(dir, 'src/app/[locale]/(marketing)/pricing/page.tsx'), dir)).toBe('Pricing');
    expect(namespaceFor(path.join(dir, 'src/app/[locale]/blog/[slug]/layout.tsx'), dir)).toBe('BlogLayout');
    expect(namespaceFor(path.join(dir, 'src/components/pricing-table.tsx'), dir)).toBe('PricingTable');
    expect(namespaceFor(path.join(dir, 'src/components/PlanCard.tsx'), dir)).toBe('PlanCard');
    expect(namespaceFor(path.join(dir, 'src/components/Hero/index.tsx'), dir)).toBe('Hero');
    expect(namespaceFor(path.join(dir, 'src/app/[locale]/(app)/error.tsx'), dir)).toBe('AppError');
    expect(namespaceFor(path.join(dir, 'src/app/[locale]/(marketing)/page.tsx'), dir)).toBe('Home');
  });

  it('builds readable keys for lists of texts', () => {
    project({ 'src/components/Table.tsx': "const COLUMNS = ['Invoice', 'Due date'] as const;\nconst FAQ = [{ question: 'Can I cancel?', answer: 'Anytime.' }];\nexport function Table() { return <div>{COLUMNS.map((c) => <b key={c}>{c}</b>)}{FAQ.map((q) => <p key={q.question}>{q.answer}</p>)}</div>; }" });
    expect(Object.keys(scan('src/components/Table.tsx').messages)).toEqual(['Table.columns.invoice', 'Table.columns.dueDate', 'Table.faq.canICancel.question', 'Table.faq.canICancel.answer']);
  });
});

describe('layout of rewritten files', () => {
  it('keeps the blank lines of the source and spaces out new statements', () => {
    project({
      'src/config/site.ts': "export const siteConfig = { name: 'Addongo Demo' } as const;\n\nexport type SiteConfig = typeof siteConfig;\n",
      'src/components/Header.tsx': [
        "'use client';",
        '',
        "import Link from 'next/link';",
        "import { siteConfig } from '@/config/site';",
        '',
        '// The top bar.',
        'export function Header() {',
        '  return <Link href="/">{siteConfig.name} home</Link>;',
        '}',
        '',
        'export const HEIGHT = 64;',
        '',
      ].join('\n'),
    });
    const result = scan('src/components/Header.tsx');
    expect(codeOf(result, 'src/config/site.ts')).toMatch(/\} as const;\n\nexport type SiteConfig/);
    const header = codeOf(result, 'src/components/Header.tsx');
    expect(header).toContain("export const HEIGHT = 64;"); // untouched statements are copied as written
    expect(header).toMatch(/^'use client';\n\nimport Link from 'next\/link';\nimport \{ siteConfig \} from '@\/config\/site';\nimport \{ useTranslations \} from "next-intl";\nimport \{ localize \} from "@\/i18n\/localize";\n\n\/\/ The top bar\.\nexport function Header\(\) \{/);
    expect(header).toMatch(/\n\}\n\nexport const HEIGHT = 64;\n$/);
  });
});

describe('untouched code', () => {
  it('copies the statements it did not change exactly as written', () => {
    const helpers = 'const INITIAL_STATE = { status: "idle" }; // first render\n\nfunction styles(variant: string) {\n  return cls({ variant, size: "md" });\n}';
    project({ 'src/components/Form.tsx': `${helpers}\n\nexport function Form() {\n  return <p>Send message</p>;\n}\n` });
    const code = codeOf(scan('src/components/Form.tsx'), 'src/components/Form.tsx');
    expect(code).toContain(helpers);
    expect(code).toContain('t("Form.sendMessage")');
  });
});

describe('changed code keeps its layout', () => {
  it('keeps blank lines and one-line objects inside a component it rewrites', () => {
    const source = [
      'export function Panel({ name }: { name: string }) {',
      "  const style = { color: 'red', size: 2 };",
      '',
      '  function warn() {',
      '    alert(`Delete ${name}?`);',
      '  }',
      '',
      '  return <p style={style} onClick={warn}>Danger zone</p>;',
      '}',
      '',
    ].join('\n');
    project({ 'src/components/Panel.tsx': source });
    const code = codeOf(scan('src/components/Panel.tsx'), 'src/components/Panel.tsx');
    expect(code).toContain("const style = { color: 'red', size: 2 };\n\n  function warn() {");
    expect(code).toContain('alert(t("Panel.delete", { name }));');
    expect(code).toContain('  }\n\n  return <p');
  });

  it('keeps one-line object types of a converted constant on one line', () => {
    project({
      'src/components/Status.tsx': "type Tone = 'info' | 'danger';\nconst DISPLAY: Record<'sent' | 'late', { label: string; tone: Tone }> = { sent: { label: 'Awaiting payment', tone: 'info' }, late: { label: 'Overdue', tone: 'danger' } };\nexport function Status({ status }: { status: 'sent' | 'late' }) { return <span>{DISPLAY[status].label}</span>; }",
    });
    const code = codeOf(scan('src/components/Status.tsx'), 'src/components/Status.tsx');
    expect(code).toContain("const DISPLAY: Record<'sent' | 'late', { label: string; tone: Tone; }> = {");
    expect(code).toContain('label: "Status.display.sent.label"');
  });
});

describe('JSX', () => {
  it('replaces text, attributes, templates and conditions — and nothing technical', () => {
    project({
      'src/app/[locale]/page.tsx': `
import Link from 'next/link';
export default function Page({ user, open }: { user: { name: string }; open: boolean }) {
  return (
    <main className="flex items-center gap-2">
      <h1>Welcome to Addongo</h1>
      <p>Click <Link href="/pricing">here</Link> now</p>
      <input placeholder="Search..." type="text" name="query" />
      <p>{\`Hello \${user.name}!\`}</p>
      <span>{user.name}</span>
      <button className={open ? "bg-indigo-600 text-white" : "bg-slate-800"}>{open ? "Close" : "Open"}</button>
      <img src="/logo.svg" alt="Addongo logo" />
      <p>Status: ready</p>
      <code>npm install</code>
    </main>
  );
}`,
    });
    const result = scan('src/app/[locale]/page.tsx');
    const code = codeOf(result, 'src/app/[locale]/page.tsx');

    expect(result.messages).toEqual({
      'Home.welcomeToAddongo': 'Welcome to Addongo',
      'Home.clickHereNow': 'Click <link>here</link> now',
      'Home.search': 'Search...',
      'Home.hello': 'Hello {name}!',
      'Home.close': 'Close',
      'Home.open': 'Open',
      'Home.addongoLogo': 'Addongo logo',
      'Home.statusReady': 'Status: ready',
    });
    expect(code).toContain('import { useTranslations } from "next-intl";');
    expect(code).toContain('const t = useTranslations();');
    // One message for the whole sentence: the link is a rich-text tag.
    expect(code).toContain('t.rich("Home.clickHereNow", {');
    expect(code).toContain('link: chunks => <Link href="/pricing">{chunks}</Link>');
    expect(code).toContain('placeholder={t("Home.search")}');
    expect(code).toContain('{user.name}</span>');
    expect(code).toContain('className={open ? "bg-indigo-600 text-white" : "bg-slate-800"}');
    expect(code).toContain('open ? t("Home.close") : t("Home.open")');
    expect(code).toContain('<code>npm install</code>');
    expect(leftoversOf(result, 'src/app/[locale]/page.tsx')).toEqual([]);
  });

  it('keeps sentences with variables in one message, but never passes React elements as values', () => {
    project({ 'src/components/Footer.tsx': 'export function Footer({ year, user, icon }: any) { return <footer><p>© {year} Addongo. All rights reserved.</p><p>Signed in as {user.email}</p><p>{icon} Settings</p><p>{year}</p></footer>; }' });
    const result = scan('src/components/Footer.tsx');
    expect(result.messages).toEqual({ 'Footer.addongoAllRightsReserved': '© {year} Addongo. All rights reserved.', 'Footer.signedInAs': 'Signed in as {email}', 'Footer.settings': 'Settings' });
    const code = codeOf(result, 'src/components/Footer.tsx');
    expect(code).toContain('email: user.email');
    expect(code).toContain('{icon} {t("Footer.settings")}');
    expect(code).toContain('<p>{year}</p>');
  });

  it('treats {"literal"} children as text when building a sentence', () => {
    project({ 'src/components/Copy.tsx': "export function Copy({ year }: { year: number }) { return <p>{'Copyright'} {year} Addongo</p>; }" });
    const result = scan('src/components/Copy.tsx');
    expect(result.messages).toEqual({ 'Copy.copyrightAddongo': 'Copyright {year} Addongo' });
    expect(codeOf(result, 'src/components/Copy.tsx')).toContain('<p>{t("Copy.copyrightAddongo", {');
  });

  it('translates the text props of your own components, not their technical props', () => {
    project({ 'src/components/Hero.tsx': 'import { Card } from "./Card";\nexport function Hero() { return <Card heading="Ship faster" variant="outline" icon="rocket" href="/start" label="Start now" name="hero" size="lg" />; }' });
    const result = scan('src/components/Hero.tsx', {}, { follow: false });
    expect(result.messages).toEqual({ 'Hero.shipFaster': 'Ship faster', 'Hero.startNow': 'Start now' });
    expect(codeOf(result, 'src/components/Hero.tsx')).toContain('variant="outline" icon="rocket" href="/start"');
  });

  it('uses getTranslations in async server components and handles expression bodies', () => {
    project({
      'src/app/[locale]/about/page.tsx': 'export default async function About() { const data = await load(); return <h1>About us</h1>; }\nasync function load() { return 1; }',
      'src/components/Badge.tsx': 'export const Badge = () => <span>New feature</span>;',
    });
    const about = codeOf(scan('src/app/[locale]/about/page.tsx'), 'src/app/[locale]/about/page.tsx');
    expect(about).toContain('import { getTranslations } from "next-intl/server";');
    expect(about).toContain('const t = await getTranslations();');
    const badge = codeOf(scan('src/components/Badge.tsx'), 'src/components/Badge.tsx');
    expect(badge).toMatch(/const Badge = \(\) => \{\s*const t = useTranslations\(\);\s*return <span>\{t\("Badge.newFeature"\)\}<\/span>;\s*\}/);
  });

  it('never uses a callback parameter named t, and reports it', () => {
    project({ 'src/components/List.tsx': 'export function List({ tags }: { tags: string[] }) { return <ul>{tags.map((t) => <li key={t}>Tag {t}</li>)}</ul>; }' });
    const result = scan('src/components/List.tsx');
    expect(result.files[0].code).toBeNull();
    expect(leftoversOf(result, 'src/components/List.tsx')[0]).toContain('"t" is already used');
  });

  it('is idempotent and reuses existing keys', () => {
    project({ 'src/components/Nav.tsx': 'export function Nav() { return <nav><a>Home</a><a>Pricing</a><a>Home</a></nav>; }' });
    const first = scan('src/components/Nav.tsx', { 'Nav.home': 'Home', 'Nav.pricing': 'Other text' });
    expect(first.messages).toEqual({ 'Nav.pricing2': 'Pricing' });
    expect(codeOf(first, 'src/components/Nav.tsx').match(/t\("Nav.home"\)/g)).toHaveLength(2);
    fs.writeFileSync(path.join(dir, 'src/components/Nav.tsx'), codeOf(first, 'src/components/Nav.tsx'));
    const second = scan('src/components/Nav.tsx', { 'Nav.home': 'Home', 'Nav.pricing': 'Other text', ...first.messages });
    expect(second.files[0].code).toBeNull();
    expect(second.messages).toEqual({});
  });

  it('keeps a count and its plural word in one ICU message', () => {
    project({ 'src/components/Seats.tsx': 'export function Seats({ plan }: { plan: { seats: number } }) { return <p>Up to {plan.seats} {plan.seats === 1 ? "seat" : "seats"}</p>; }' });
    const result = scan('src/components/Seats.tsx');
    expect(result.messages).toEqual({ 'Seats.upToSeats': 'Up to {seats, plural, one {# seat} other {# seats}}' });
    expect(codeOf(result, 'src/components/Seats.tsx')).toContain('seats: plan.seats');
  });

  it('turns a link with a value inside a sentence into one rich message', () => {
    project({
      'src/components/Contact.tsx': 'export function Contact({ email }: { email: string }) { return <p>Write to <a href={`mailto:${email}`} className="underline">{email}</a> today.</p>; }',
    });
    const result = scan('src/components/Contact.tsx');
    expect(result.messages).toEqual({ 'Contact.writeToToday': 'Write to <link>{email}</link> today.' });
    const code = codeOf(result, 'src/components/Contact.tsx');
    expect(code).toContain('t.rich("Contact.writeToToday", {');
    expect(code).toContain('link: chunks => <a href={`mailto:${email}`} className="underline">{chunks}</a>, email })');
  });

  it('follows JSX whitespace: a line break between a link and the next text adds no space', () => {
    project({ 'src/components/Mail.tsx': 'export function Mail({ email }: { email: string }) {\n  return (\n    <p>\n      Email us at{" "}\n      <a href="#">{email}</a>\n      .\n    </p>\n  );\n}\n' });
    expect(scan('src/components/Mail.tsx').messages).toEqual({ 'Mail.emailUsAt': 'Email us at <link>{email}</link>.' });
  });

  it('keeps "{index + 1} of {total} stories" in one message', () => {
    project({ 'src/components/Pager.tsx': 'export function Pager({ index, total }: { index: number; total: number }) { return <span>{index + 1} of {total} {total === 1 ? "story" : "stories"}</span>; }' });
    const result = scan('src/components/Pager.tsx');
    expect(result.messages).toEqual({ 'Pager.ofStories': '{index} of {total, plural, one {# story} other {# stories}}' });
    expect(codeOf(result, 'src/components/Pager.tsx')).toContain('index: index + 1');
  });

  it('translates job titles in a "role" property, never ARIA roles', () => {
    project({
      'src/components/Team.tsx': "const PEOPLE = [{ name: 'Maya', role: 'Head of Product', bio: 'Leads the roadmap.' }];\nconst ITEMS = [{ role: 'menuitem', label: 'Open the menu' }];\nexport function Team() { return <ul>{PEOPLE.map((p) => <li key={p.name}>{p.role}: {p.bio}</li>)}{ITEMS.map((i) => <li key={i.label} role={i.role}>{i.label}</li>)}</ul>; }",
    });
    const result = scan('src/components/Team.tsx');
    expect(result.messages).toMatchObject({ 'Team.people.maya.role': 'Head of Product', 'Team.items.openTheMenu.label': 'Open the menu' });
    expect(codeOf(result, 'src/components/Team.tsx')).toContain("role: 'menuitem'");
  });

  it('names placeholders of SCREAMING_CASE constants in camelCase', () => {
    project({ 'src/components/Hero.tsx': 'const TEAM_COUNT = 1200;\nexport function Hero() { return <p>Trusted by {TEAM_COUNT.toLocaleString()} teams</p>; }' });
    expect(scan('src/components/Hero.tsx').messages).toEqual({ 'Hero.trustedByTeams': 'Trusted by {teamCount} teams' });
  });

  it('stable keys mode numbers the keys', () => {
    project({ 'src/components/A.tsx': 'export function A() { return <p>First text<b>Second text</b></p>; }' });
    expect(scan('src/components/A.tsx', { 'A.key_1': 'Old' }, { stableKeys: true }).messages).toEqual({ 'A.key_2': 'First text<b>Second text</b>' });
  });

  it('reports files it cannot parse', () => {
    project({ 'src/components/Broken.tsx': 'export function Broken() { return <div>; }' });
    expect(scan('src/components/Broken.tsx').errors).toHaveLength(1);
  });
});

describe('realistic dashboard (corpus 1)', () => {
  let result: ScanResult;
  beforeEach(() => {
    project(CORPUS);
    result = scan(['src/app/[locale]/dashboard/page.tsx', 'src/app/[locale]/layout.tsx']);
  });

  it('translates the texts in component code', () => {
    const code = codeOf(result, 'src/app/[locale]/dashboard/page.tsx');
    expect(code).toContain('setError(t("Dashboard.couldNotSaveTheProject"))');
    expect(code).toContain('toast.error(t("Dashboard.somethingWentWrong"))');
    expect(code).toContain('toast.success(t("Dashboard.projectSavedAt", { time: new Date().toLocaleTimeString() })');
    expect(code).toContain('window.confirm(t("Dashboard.leaveThePage"))');
    expect(code).toContain('const steps = [t("Dashboard.createAProject"), t("Dashboard.inviteYourTeam")];');
    expect(code).toContain('tooltip={t("Dashboard.saveYourChanges")}');
    expect(code).toContain('<Button label={t("Dashboard.cancel")} icon="x" size="sm" />');
    expect(code).toContain('<input type="submit" value={t("Dashboard.send")} />');
    expect(code).toContain('{t("Dashboard.status", { statusLabel })}');
  });

  it('leaves the values the program relies on untouched', () => {
    const code = codeOf(result, 'src/app/[locale]/dashboard/page.tsx');
    expect(code).toContain("useState('All')"); // compared with filter === 'All'
    expect(code).toContain("setFilter('All')");
    expect(code).toContain("const variant = tab === 'overview' ? 'Primary' : 'Secondary';"); // goes to variant=
    expect(code).toContain("method: 'POST'");
    expect(code).toContain("'Content-Type': 'application/json'");
    expect(code).toContain("localStorage.setItem('last-tab', tab)");
    expect(code).toContain('placeholder="you@company.com"');
    expect(code).toContain('data-testid="dashboard"');
    expect(code).toContain("type Status = 'active' | 'paused';");
  });

  it('converts constants used by components and localizes every use', () => {
    const page = codeOf(result, 'src/app/[locale]/dashboard/page.tsx');
    expect(page).toContain('import { localize } from "@/i18n/localize";'); // tsconfig alias, like the project's own imports
    expect(page).toContain('localize(t, NAV_ITEMS).map(');
    expect(page).toContain('localize(t, TABS).map(');
    expect(page).toContain('<Select options={localize(t, STATUS_OPTIONS)}');
    expect(page).toContain('label: "Dashboard.tabs.overview.label"');
    const constants = codeOf(result, 'src/constants/navigation.ts');
    expect(constants).toContain('label: "Navigation.navItems.home.label"');
    expect(constants).toContain("href: '/'");
    expect(constants).toContain("value: 'active'");
    expect(constants).toContain("export const API_URL = 'https://api.addongo.com';");
    expect(result.needsLocalize).toBe(true);
  });

  it('handles hooks, default props and metadata', () => {
    expect(codeOf(result, 'src/hooks/useStatusLabel.ts')).toContain('status === \'active\' ? t("UseStatusLabel.running") : t("UseStatusLabel.stopped")');
    const button = codeOf(result, 'src/components/ui/button.tsx');
    expect(button).toMatch(/const t = useTranslations\(\);\s*if \(label === undefined\) label = t\("Button.submit"\);/);
    expect(button).not.toMatch(/label = t\(.*\),\n\s*children/); // never t() in the parameter list
    const layout = codeOf(result, 'src/app/[locale]/layout.tsx');
    expect(layout).toContain('export async function generateMetadata(): Promise<Metadata> {');
    expect(layout).toContain('default: t("HomeLayout.metadata.title.default")');
    expect(layout).toContain("template: '%s | Addongo'");
    expect(layout).toContain('description: t("HomeLayout.metadata.openGraph.description")');
    expect(layout).toContain("url: 'https://addongo.com'");
  });

  it('leaves nothing untranslated in this corpus', () => {
    expect(result.files.flatMap((file) => file.leftovers)).toEqual([]);
  });
});

describe('harder patterns (corpus 2)', () => {
  let result: ScanResult;
  beforeEach(() => {
    project(CORPUS2);
    result = scan('src/app/[locale]/projects/page.tsx');
  });

  it('handles forwardRef, memo, async server components, toast objects and document.title', () => {
    const code = codeOf(result, 'src/app/[locale]/projects/page.tsx');
    expect(code).toContain('placeholder={t("Projects.searchProjects")}');
    expect(code).toContain('<p>{t("Projects.noProjectsYetCreateYourFirstOne")}</p>');
    expect(code).toContain('const t = await getTranslations();');
    expect(code).toContain('document.title = t("Projects.projects2");');
    expect(code).toContain('title: t("Projects.projectDeleted")');
    expect(code).toContain("variant: 'destructive'");
    expect(code).toContain('alt={t("Projects.productScreenshot")}');
    expect(code).toContain('<Table columns={localize(t, columns)}');
    expect(code).toContain('localize(t, STATUS_LABELS)[project.status]');
    expect(code).toContain("case 'active':");
  });

  it('passes t to helper functions that return labels, and to every call', () => {
    const code = codeOf(result, 'src/app/[locale]/projects/page.tsx');
    expect(code).toContain('function statusText(t: ReturnType<typeof useTranslations>, status: string) {');
    expect(code).toContain('return t("Projects.inProgress");');
    expect(code).toContain('{statusText(t, project.status)}');
    expect(code).toContain('{formatStatus(t, project.status)}');
    const format = codeOf(result, 'src/lib/format.ts');
    expect(format).toContain('export function formatStatus(t: ReturnType<typeof useTranslations>, status: string) {');
    expect(format).toContain(`status === 'active' ? t("Format.activeProject") : t("Format.pausedProject")`);
    expect(format).toContain('import type { useTranslations } from "next-intl";'); // types only: no hook in a helper file
    expect(format).not.toContain('useTranslations()');
  });

  it('reports what needs a manual change, with the reason', () => {
    expect(leftoversOf(result, 'src/app/[locale]/projects/page.tsx')).toEqual([expect.stringMatching(/^Name is required — validation message in a schema at module level/)]);
    // Server Actions are translated in the caller's locale.
    const action = codeOf(result, 'src/app/[locale]/projects/actions.ts');
    expect(action).toContain('const t = await getActionTranslations();');
    expect(action).toContain('error: t("Actions.pleaseEnterAProjectName")');
    expect(action).toMatch(/import \{ getActionTranslations \} from "@\/i18n\/action";/);
    expect(leftoversOf(result, 'src/app/[locale]/projects/actions.ts')).toEqual([]);
    expect(result.needsAction).toBe(true);
    expect(leftoversOf(result, 'src/app/[locale]/projects/legacy.tsx')).toEqual([expect.stringMatching(/^Old widget — in a class component/)]);
  });
});

describe('existing translators, helpers and special files (corpus 3)', () => {
  let result: ScanResult;
  beforeEach(() => {
    project(CORPUS3);
    result = scan(['src/app/[locale]/team/page.tsx', 'src/components/LegacyI18n.tsx', 'src/app/[locale]/opengraph-image.tsx', 'src/app/manifest.ts']);
    fs.ensureDirSync(path.join(dir, 'src/app/[locale]'));
  });

  it('writes keys relative to an existing useTranslations("Team") and adds a root translator when needed', () => {
    const code = codeOf(result, 'src/app/[locale]/team/page.tsx');
    expect(code).toContain("const t = useTranslations('Team');");
    expect(code).toContain('const tRoot = useTranslations();');
    expect(code).toContain('<p>{t("invitePeopleToCollaborate")}</p>');
    expect(code).toContain("<h1>{t('title')}</h1>");
    expect(code).toContain('localize(tRoot, MEMBERS)');
    expect(result.messages['Team.invitePeopleToCollaborate']).toBe('Invite people to collaborate.');
  });

  it('translates words shown through conditions, with real plurals', () => {
    const code = codeOf(result, 'src/app/[locale]/team/page.tsx');
    expect(code).toContain('{t("members", { count })}');
    expect(result.messages['Team.members']).toBe('{count, plural, one {member} other {members}}');
    expect(code).toContain('{loading && t("loading")}');
    expect(code).toContain('{error ?? t("noError")}');
    expect(code).toContain('content={t("meetTheTeamBehindAddongo")}');
    expect(code).toContain("name: 'John Doe'"); // form default values are data
  });

  it('passes t as first argument to helpers, across files and namespace imports', () => {
    const page = codeOf(result, 'src/app/[locale]/team/page.tsx');
    expect(page).toContain('{memberCount(tRoot, count)}');
    expect(page).toContain('{renderRole(tRoot, m.role)}');
    expect(page).toContain('{fmt.joinedSince(tRoot, 2020)}');
    const render = codeOf(result, 'src/lib/render.tsx');
    expect(render).toContain('export function renderRole(t: ReturnType<typeof useTranslations>, role: string, compact?: boolean) {');
    expect(render).toContain('{compact ? t("Render.owner") : t("Render.projectOwner")}');
    expect(render).toContain('<span>{t("Render.member")}</span>');
    expect(render).toContain('t("Render.peopleInYourTeam", {');
    expect(codeOf(result, 'src/lib/fmt.ts')).toContain('return t("Fmt.memberSince", {');
  });

  it('keeps and reports what cannot be translated automatically', () => {
    expect(codeOf(result, 'src/lib/render.tsx')).toContain('return `Welcome, ${name}!`;');
    expect(leftoversOf(result, 'src/lib/render.tsx')).toEqual([expect.stringMatching(/^Welcome, \{name\}! — in emailSubject\(\), which cannot receive t: called in the route handler POST/)]);
    expect(leftoversOf(result, 'src/app/[locale]/team/page.tsx')).toEqual([expect.stringMatching(/^Read our <b>terms<\/b> — HTML string/)]);
    expect(codeOf(result, 'src/components/LegacyI18n.tsx')).toBe('');
    expect(leftoversOf(result, 'src/components/LegacyI18n.tsx')[0]).toMatch(/already has its own "t"/);
  });

  it('handles special Next.js files inside [locale] and reports them outside', () => {
    const og = codeOf(result, 'src/app/[locale]/opengraph-image.tsx');
    expect(og).toContain('export default async function Image() {');
    expect(og).toContain('const t = await getTranslations();');
    expect(codeOf(result, 'src/app/manifest.ts')).toBe('');
    expect(leftoversOf(result, 'src/app/manifest.ts')[0]).toMatch(/outside app\/\[locale\]/);
  });
});

describe('constants safety', () => {
  it('keeps a constant used outside components and reports why', () => {
    project({
      'src/constants/plans.ts': "export const PLANS = [{ id: 'pro', title: 'Pro plan' }];",
      'src/components/Plans.tsx': "import { PLANS } from '@/constants/plans';\nexport function Plans() { return <ul>{PLANS.map((p) => <li key={p.id}>{p.title}</li>)}</ul>; }",
      'src/app/api/plans/route.ts': "import { PLANS } from '@/constants/plans';\nexport function GET() { return Response.json(PLANS.map((p) => p.title)); }",
    });
    const result = scan('src/components/Plans.tsx');
    expect(codeOf(result, 'src/constants/plans.ts')).toBe('');
    expect(leftoversOf(result, 'src/constants/plans.ts')[0]).toMatch(/constant PLANS kept: .*GET\(\).*src\/app\/api\/plans\/route\.ts/);
  });

  it('also wraps uses in files that were not scanned, and follows barrel files and derived constants', () => {
    project({
      'src/constants/menu.ts': "export const MENU = [{ id: 'home', label: 'Home page' }];\nexport const FIRST = MENU[0];",
      'src/constants/index.ts': "export * from './menu';",
      'src/components/A.tsx': "import { MENU } from '@/constants';\nexport function A() { return <nav>{MENU.map((m) => <a key={m.id}>{m.label}</a>)}</nav>; }",
      'src/components/B.tsx': "import { FIRST } from '@/constants/menu';\nexport function B() { return <b>{FIRST.label}</b>; }",
    });
    const result = scan('src/components/A.tsx');
    expect(codeOf(result, 'src/constants/menu.ts')).toContain('label: "Menu.menu.home.label"');
    expect(codeOf(result, 'src/components/A.tsx')).toContain('localize(t, MENU).map(');
    expect(codeOf(result, 'src/components/B.tsx')).toContain('{localize(t, FIRST).label}');
    expect(fileOf(result, 'src/components/B.tsx')?.leftovers).toEqual([]);
  });

  const SITE = "export const siteConfig = { name: 'Addongo Demo', description: 'A production-ready starter.', url: 'https://example.com' };";
  const HEADER = "import { siteConfig } from '@/config/site';\nexport function Header() { return <a>{siteConfig.name}</a>; }";
  const LAYOUT = `import type { Metadata } from 'next';
import { siteConfig } from '@/config/site';
import { Header } from '@/components/Header';
export const metadata: Metadata = {
  metadataBase: new URL(siteConfig.url),
  title: { default: siteConfig.name, template: \`%s | \${siteConfig.name}\` },
  description: siteConfig.description,
};
export default function Layout({ children }: { children: React.ReactNode }) { return <body><Header />{children}</body>; }`;

  it('translates converted constants read by export const metadata (generateMetadata)', () => {
    project({ 'src/config/site.ts': SITE, 'src/components/Header.tsx': HEADER, 'src/app/[locale]/layout.tsx': LAYOUT });
    const result = scan('src/app/[locale]/layout.tsx');
    const layout = codeOf(result, 'src/app/[locale]/layout.tsx');
    expect(codeOf(result, 'src/config/site.ts')).toContain('name: "Site.siteConfig.name"');
    expect(layout).toContain('export async function generateMetadata(): Promise<Metadata>');
    expect(layout).toContain('const t = await getTranslations();');
    expect(layout).toContain('default: localize(t, siteConfig).name');
    expect(layout).toContain('%s | ${localize(t, siteConfig).name}');
    expect(layout).toContain('description: localize(t, siteConfig).description');
    expect(layout).toMatch(/import \{ localize \} from "[^"]*i18n\/localize"/);
    expect(layout).not.toMatch(/export const metadata/);
    expect(fileOf(result, 'src/app/[locale]/layout.tsx')?.leftovers).toEqual([]);
  });

  it('also converts the metadata of a layout that was not scanned', () => {
    project({ 'src/config/site.ts': SITE, 'src/components/Header.tsx': HEADER, 'src/app/[locale]/layout.tsx': LAYOUT });
    const result = scan('src/components/Header.tsx');
    expect(codeOf(result, 'src/config/site.ts')).toContain('name: "Site.siteConfig.name"');
    expect(codeOf(result, 'src/app/[locale]/layout.tsx')).toContain('default: localize(t, siteConfig).name');
  });

  it('keeps a constant read by metadata outside app/[locale], and says why', () => {
    project({ 'src/config/site.ts': SITE, 'src/components/Header.tsx': HEADER, 'src/app/layout.tsx': LAYOUT, 'src/app/[locale]/page.tsx': 'export default function Page() { return null; }' });
    const result = scan(['src/components/Header.tsx', 'src/app/[locale]/page.tsx']);
    expect(codeOf(result, 'src/config/site.ts')).toBe('');
    expect(leftoversOf(result, 'src/config/site.ts')[0]).toMatch(/constant siteConfig kept: read by Next\.js in export const metadata outside app\/\[locale\]/);
  });

  it('ignores uses that only read technical properties, even outside app/[locale]', () => {
    project({
      'src/config/site.ts': "export const siteConfig = { name: 'Orbit', tagline: 'Plan, ship and celebrate', url: 'https://orbit.example', links: { status: 'https://status.orbit.example' } };",
      'src/config/navigation.ts': "export const NAV_ITEMS = [{ href: '/', label: 'Product' }, { href: '/pricing', label: 'Pricing' }];",
      'src/app/robots.ts': "import { siteConfig } from '@/config/site';\nexport default function robots() { return { sitemap: new URL('/sitemap.xml', siteConfig.url).toString() }; }",
      'src/app/sitemap.ts': "import { NAV_ITEMS } from '@/config/navigation';\nimport { siteConfig } from '@/config/site';\nexport default function sitemap() { return NAV_ITEMS.map((item) => ({ url: new URL(item.href, siteConfig.url).toString() })); }",
      'src/components/Header.tsx': "import { siteConfig } from '@/config/site';\nimport { NAV_ITEMS } from '@/config/navigation';\nexport function Header() { return <header><a href={siteConfig.links.status}>{siteConfig.tagline}</a>{NAV_ITEMS.map((item) => <a key={item.href} href={item.href}>{item.label}</a>)}</header>; }",
      'src/app/[locale]/page.tsx': "import { Header } from '@/components/Header';\nexport default function Page() { return <Header />; }",
    });
    const result = scan('src/app/[locale]/page.tsx');
    expect(codeOf(result, 'src/config/site.ts')).toContain('tagline: "Site.siteConfig.tagline"');
    expect(codeOf(result, 'src/config/site.ts')).toContain("url: 'https://orbit.example'");
    expect(codeOf(result, 'src/config/navigation.ts')).toContain('label: "Navigation.navItems');
    const header = codeOf(result, 'src/components/Header.tsx');
    expect(header).toContain('href={siteConfig.links.status}'); // nothing to translate there
    expect(header).toContain('{localize(t, siteConfig).tagline}');
    expect(header).toContain('localize(t, NAV_ITEMS).map(');
    expect(codeOf(result, 'src/app/robots.ts')).toBe('');
    expect(codeOf(result, 'src/app/sitemap.ts')).toBe('');
    expect(result.files.flatMap((file) => file.leftovers)).toEqual([]);
  });

  it('still keeps a constant whose texts are read outside app/[locale]', () => {
    project({
      'src/config/site.ts': "export const siteConfig = { name: 'Orbit', tagline: 'Plan, ship and celebrate', url: 'https://orbit.example' };",
      'src/app/manifest.ts': "import { siteConfig } from '@/config/site';\nexport default function manifest() { return { name: siteConfig.tagline, start_url: siteConfig.url }; }",
      'src/app/[locale]/page.tsx': "import { siteConfig } from '@/config/site';\nexport default function Page() { return <h1>{siteConfig.tagline}</h1>; }",
    });
    const result = scan('src/app/[locale]/page.tsx');
    expect(codeOf(result, 'src/config/site.ts')).toBe('');
    expect(leftoversOf(result, 'src/config/site.ts')[0]).toMatch(/constant siteConfig kept: used outside app\/\[locale\]/);
  });

  it('treats records ({ id, client, … }) as data: only their UI text fields are translated, nothing is reported', () => {
    project({
      'src/data/invoices.ts': "const INVOICES = [{ id: 'inv_1', client: 'Northwind Studio', amount: 2400, status: 'paid' }];\nexport async function getInvoices() { return INVOICES; }",
      'src/data/plans.ts': "export const PLANS = [{ id: 'team', name: 'Team plan', owner: 'Ada Lovelace', description: 'For growing teams.' }];",
      'src/app/[locale]/page.tsx': "import { PLANS } from '@/data/plans';\nexport default function Page() { return <ul>{PLANS.map((plan) => <li key={plan.id}>{plan.name}: {plan.description} ({plan.owner})</li>)}</ul>; }",
    });
    const result = scan('src/app/[locale]/page.tsx');
    expect(result.messages).toEqual({ 'Plans.plans.team.name': 'Team plan', 'Plans.plans.team.description': 'For growing teams.' });
    expect(codeOf(result, 'src/data/plans.ts')).toContain("owner: 'Ada Lovelace'");
    expect(result.files.flatMap((file) => file.leftovers)).toEqual([]);
  });

  it('still tracks constants converted by an earlier scan', () => {
    project({
      'src/constants/menu.ts': "export const MENU = [{ id: 'home', label: 'Menu.menu.home.label' }];",
      'src/components/B.tsx': "import { MENU } from '../constants/menu';\nexport function B() { return <ul>{MENU.map((m) => <li key={m.id}>{m.label}</li>)}</ul>; }",
    });
    const result = scan('src/components/B.tsx', { 'Menu.menu.home.label': 'Home page' });
    expect(result.messages).toEqual({});
    expect(codeOf(result, 'src/constants/menu.ts')).toBe('');
    expect(codeOf(result, 'src/components/B.tsx')).toContain('localize(t, MENU).map(');
  });
});

describe('formats fixed to one language', () => {
  it('finds Intl formats, toLocale*String and locale defaults with a fixed language', () => {
    project({
      'src/lib/format.ts': "export function money(cents: number, locale = 'en-GB') { return new Intl.NumberFormat(locale, { style: 'currency', currency: 'EUR' }).format(cents / 100); }\nexport const day = (d: Date) => new Intl.DateTimeFormat('en-US').format(d);\nexport const ok = (d: Date, locale: string) => d.toLocaleDateString(locale);",
      'src/app/[locale]/page.tsx': "import { money, day } from '@/lib/format';\nexport default function Page() { return <p>{money(100)} {day(new Date(0))}</p>; }",
    });
    const result = scan(['src/app/[locale]/page.tsx', 'src/lib/format.ts']);
    expect(fileOf(result, 'src/lib/format.ts')?.formats.map((item) => item.text)).toEqual(["locale = 'en-GB'", "new Intl.DateTimeFormat('en-US')"]);
  });
});

describe('texts that are not for users', () => {
  it('keeps JSON-LD types, and does not report headers, prompts and ignored lines', () => {
    project({
      'src/app/[locale]/page.tsx': "export default function Page() { const data = { '@type': 'Product', description: 'A nice mug' }; return <p>{JSON.stringify(data)}</p>; }",
      'src/app/api/route.ts': "const PROMPT = `You are an assistant.\\nBe brief.\n\n\nAnswer now.`;\nexport async function GET() {\n  // addongo-ignore\n  const a = { error: 'Not for users' };\n  return run({ prompt: PROMPT, a, b: { error: 'Shown to users' }, c: { 'Cache-Control': 'public, max-age=10' } });\n}",
    });
    const result = scan(['src/app/[locale]/page.tsx', 'src/app/api/route.ts']);
    expect(Object.values(result.messages)).not.toContain('Product');
    expect(fileOf(result, 'src/app/api/route.ts')?.leftovers.map((item) => item.text)).toEqual(['Shown to users']);
  });
});
