/**
 * Coverage corpus: everyday Next.js code (TS and JS) with every place a user-visible text can hide.
 * VISIBLE lists what must end up in the messages; TECHNICAL what must stay exactly as written.
 */
export const CORPUS4: Record<string, string> = {
  'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',

  'src/app/[locale]/settings/page.tsx': `import type { Metadata } from 'next';
import { UploadForm } from '@/components/upload-form';
import LegacyBanner from '@/components/legacy-banner';
import { greeting } from '@/lib/greeting';

export const dynamic = 'force-dynamic';

export async function generateMetadata(): Promise<Metadata> {
  return { title: 'Account settings', description: 'Manage your profile, language and notifications.' };
}

export default async function SettingsPage() {
  const count = 3;
  const files = 2;
  const updatedAt = new Date('2026-01-01');
  return (
    <main id="settings" data-state="open" className="mx-auto max-w-3xl">
      <h1>{greeting('Ada')}</h1>
      <LegacyBanner />
      <label htmlFor="language">Interface language</label>
      <select id="language" name="language" defaultValue="en">
        <option value="en">English</option>
        <optgroup label="Other languages">
          <option value="fr">Français</option>
        </optgroup>
      </select>
      <input type="button" value="Reset filters" />
      <abbr title="Coordinated Universal Time">UTC</abbr>
      <p>First line of the notice<br />Second line of the notice</p>
      <p>You have {count} new {count !== 1 ? 'notifications' : 'notification'}</p>
      <p>{\`\${files} file\${files === 1 ? '' : 's'} uploaded\`}</p>
      <button aria-description="Opens the billing portal in a new tab">Billing</button>
      <table>
        <thead>
          <tr><th abbr="Qty">Quantity</th><th scope="col">Price</th></tr>
        </thead>
      </table>
      <p>Last update: {updatedAt.toLocaleDateString('en-US')}</p>
      <a href="#faq">Jump to the FAQ</a>
      <UploadForm />
    </main>
  );
}`,

  'src/components/upload-form.tsx': `'use client';

import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { toast } from 'sonner';
import { Tooltip } from '@/components/tooltip';
import { saveProfile } from '@/app/[locale]/actions';

type Status = 'draft' | 'live';

const STATUS_LABELS: Record<Status, string> = { draft: 'Draft version', live: 'Published version' };

export function UploadForm({ status = 'draft' }: { status?: Status }) {
  const [message, setMessage] = useState('Drop your file here');
  const [open, setOpen] = useState(false);
  const { register } = useForm();

  async function upload(file: File) {
    setMessage('Uploading your file…');
    const response = await fetch('/api/upload', { method: 'POST', body: file, headers: { 'Content-Type': 'application/octet-stream' } });
    if (!response.ok) {
      alert('The upload failed, please try again.');
      return;
    }
    localStorage.setItem('last-upload', file.name);
    console.log('upload done', file.name);
    await toast.promise(saveProfile(), { loading: 'Saving your profile…', success: 'Profile saved', error: 'Could not save your profile' });
  }

  return (
    <form encType="multipart/form-data" onSubmit={(event) => event.preventDefault()}>
      <p>{message}</p>
      <p>{STATUS_LABELS[status]}</p>
      <input type="email" autoComplete="email" {...register('email', { required: 'Your email is required', pattern: { value: /@/, message: 'Enter a valid email address' } })} />
      <input type="file" name="file" accept="image/*" aria-label={\`Upload a file for \${status}\`} onChange={(event) => event.target.files?.[0] && upload(event.target.files[0])} />
      <ul>
        {['Fast uploads', 'Secure storage', 'Private by default'].map((feature) => (
          <li key={feature}>{feature}</li>
        ))}
      </ul>
      <Tooltip content="Copy the share link">
        <button type="button" onClick={() => setOpen(!open)}>
          {open ? <span>Hide details</span> : 'Show details'}
        </button>
      </Tooltip>
    </form>
  );
}`,

  'src/components/tooltip.tsx': `import type { ReactNode } from 'react';

export function Tooltip({ content, children }: { content: string; children: ReactNode }) {
  return <span title={content}>{children}</span>;
}`,

  'src/components/legacy-banner.jsx': `export default function LegacyBanner({ title = 'Update now' }) {
  return (
    <div role="alert" className="banner">
      <strong>{title}</strong> Your browser is out of date.
    </div>
  );
}`,

  'src/lib/greeting.ts': `export function greeting(name: string) {
  return \`Welcome back, \${name}\`;
}`,

  'src/app/[locale]/actions.ts': `'use server';

export async function saveProfile() {
  const taken = Math.random() > 0.5;
  if (taken) return { ok: false, error: 'This email is already registered' };
  return { ok: true, message: 'Welcome aboard!' };
}`,
};

export const CORPUS4_ENTRIES = ['src/app/[locale]/settings/page.tsx'];

/** Every text a visitor can see or hear (screen readers included). */
export const VISIBLE = [
  'Account settings',
  'Manage your profile, language and notifications.',
  'Interface language',
  'Other languages',
  'Reset filters',
  'Coordinated Universal Time',
  'First line of the notice',
  'Second line of the notice',
  'notifications',
  'uploaded',
  'Opens the billing portal in a new tab',
  'Billing',
  'Quantity',
  'Price',
  'Last update:',
  'Jump to the FAQ',
  'Welcome back,',
  'Update now',
  'Your browser is out of date.',
  'Drop your file here',
  'Uploading your file…',
  'Draft version',
  'Published version',
  'The upload failed, please try again.',
  'Saving your profile…',
  'Profile saved',
  'Could not save your profile',
  'Your email is required',
  'Enter a valid email address',
  'Upload a file for',
  'Fast uploads',
  'Secure storage',
  'Private by default',
  'Copy the share link',
  'Hide details',
  'Show details',
  'This email is already registered',
  'Welcome aboard!',
];

/** Values the program relies on: they must stay exactly as written. */
export const TECHNICAL = [
  "'force-dynamic'",
  'id="settings"',
  'data-state="open"',
  'value="en"',
  'value="fr"',
  'defaultValue="en"',
  'scope="col"',
  'href="#faq"',
  "method: 'POST'",
  "'/api/upload'",
  "'Content-Type': 'application/octet-stream'",
  "localStorage.setItem('last-upload', file.name)",
  "console.log('upload done', file.name)",
  'type="email"',
  'autoComplete="email"',
  'encType="multipart/form-data"',
  'accept="image/*"',
  "register('email'",
  "useState(false)",
  'role="alert"',
  "status = 'draft'",
  // a language picker shows each language in its own language; an abbreviation stays as written
  '<option value="en">English</option>',
  '<option value="fr">Français</option>',
  '>UTC</abbr>',
];

/** Second wave: JavaScript pages, existing generateMetadata, ternary chains, inline data, browser APIs. */
export const CORPUS5: Record<string, string> = {
  'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',

  'src/app/[locale]/about/page.jsx': `import { Team } from '@/components/team';

export const metadata = {
  title: 'About us',
  description: 'The people building Orbit.',
};

export default function AboutPage() {
  return (
    <main>
      <h1>Built by a small team</h1>
      <svg role="img" aria-labelledby="logo-title"><title id="logo-title">Orbit logo</title></svg>
      <Team />
    </main>
  );
}`,

  'src/app/[locale]/blog/[slug]/page.tsx': `import type { Metadata } from 'next';

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { slug } = await params;
  return {
    title: \`\${slug} | Orbit blog\`,
    openGraph: { images: [{ url: \`/og/\${slug}.png\`, alt: 'Cover image of the article' }] },
  };
}

export default async function PostPage({ params }: Props) {
  const { slug } = await params;
  return <article data-slug={slug}><p>Reading time: 5 minutes</p></article>;
}`,

  'src/components/team.jsx': `'use client';

import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { IconButton } from './icon-button';

const ROLES = { admin: 'Administrator', editor: 'Editor', viewer: 'Read-only member' };

export function Team({ members = [] }) {
  const [unread, setUnread] = useState(0);
  const level = members.length > 10 ? 'large' : 'small';

  useEffect(() => {
    document.title = \`(\${unread}) Team inbox\`;
  }, [unread]);

  function remove(name) {
    if (!confirm(\`Remove \${name} from the team?\`)) return;
    navigator.clipboard.writeText(name).then(() => toast('Name copied to the clipboard'));
  }

  return (
    <section>
      <p>{level === 'large' ? 'A large team' : members.length === 0 ? 'Nobody yet' : 'A small team'}</p>
      <ul>
        {Object.entries(ROLES).map(([id, label]) => (
          <li key={id}>{label}</li>
        ))}
      </ul>
      {[{ value: 'week', label: 'This week' }, { value: 'month', label: 'This month' }].map((option) => (
        <button key={option.value} type="button" onClick={() => setUnread(0)}>{option.label}</button>
      ))}
      <label><input type="checkbox" name="notify" /> Notify me about new members</label>
      <IconButton label="Close the panel" icon="x" onClick={() => remove('Ada')} />
    </section>
  );
}`,

  'src/components/icon-button.jsx': `export function IconButton({ label, icon, onClick }) {
  return <button type="button" aria-label={label} data-icon={icon} onClick={onClick} />;
}`,
};

export const CORPUS5_ENTRIES = ['src/app/[locale]/about/page.jsx', 'src/app/[locale]/blog/[slug]/page.tsx'];

export const VISIBLE5 = [
  'About us',
  'The people building Orbit.',
  'Built by a small team',
  'Orbit logo',
  'Orbit blog',
  'Cover image of the article',
  'Reading time: 5 minutes',
  'Administrator',
  'Editor',
  'Read-only member',
  'Team inbox',
  'from the team?',
  'Name copied to the clipboard',
  'A large team',
  'Nobody yet',
  'A small team',
  'This week',
  'This month',
  'Notify me about new members',
  'Close the panel',
];

export const TECHNICAL5 = [
  "level === 'large'",
  "? 'large' : 'small'",
  "value: 'week'",
  "value: 'month'",
  'id="logo-title"',
  'aria-labelledby="logo-title"',
  'role="img"',
  'icon="x"',
  'name="notify"',
  'type="checkbox"',
  'data-slug={slug}',
  'url: `/og/${slug}.png`',
];
