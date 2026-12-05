/** Existing translators, helpers that receive t, special Next.js files, edge cases. */
export const CORPUS3: Record<string, string> = {
  'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',

  'src/app/[locale]/team/page.tsx': `import { useTranslations } from 'next-intl';
import { useForm } from 'react-hook-form';
import { MEMBERS } from '@/constants/members';
import * as fmt from '@/lib/fmt';
import { renderRole, memberCount } from '@/lib/render';

export default function TeamPage({ count, loading, error }: { count: number; loading: boolean; error?: string }) {
  const t = useTranslations('Team');
  const form = useForm({ defaultValues: { name: 'John Doe', role: 'Editor' } });
  return (
    <main>
      <meta name="description" content="Meet the team behind Addongo" />
      <h1>{t('title')}</h1>
      <p>Invite people to collaborate.</p>
      <p>{count === 1 ? 'member' : 'members'}</p>
      <p>{loading && 'loading…'}</p>
      <p>{error ?? 'no error'}</p>
      <p>{memberCount(count)}</p>
      <ul>{MEMBERS.map((m) => <li key={m.id}>{m.name} — {renderRole(m.role)}</li>)}</ul>
      <p>{fmt.joinedSince(2020)}</p>
      <div dangerouslySetInnerHTML={{ __html: 'Read our <b>terms</b>' }} />
      <form onSubmit={form.handleSubmit(() => {})}><button type="submit">Save member</button></form>
    </main>
  );
}`,

  'src/constants/members.ts': `export const MEMBERS = [
  { id: 'ana', name: 'Ana', role: 'owner', bio: 'Founder and designer' },
];`,

  'src/lib/render.tsx': `export function renderRole(role: string, compact?: boolean) {
  if (role === 'owner') return <strong>{compact ? 'Owner' : 'Project owner'}</strong>;
  return <span>Member</span>;
}

export const memberCount = (n: number) => \`\${n} people in your team\`;

export function emailSubject(name: string) {
  return \`Welcome, \${name}!\`;
}`,

  'src/lib/fmt.ts': `export function joinedSince(year: number) {
  return \`Member since \${year}\`;
}`,

  'src/app/api/welcome/route.ts': `import { emailSubject } from '@/lib/render';
export async function POST() {
  return Response.json({ subject: emailSubject('Ana') });
}`,

  'src/components/LegacyI18n.tsx': `import { useTranslation } from 'react-i18next';
export function LegacyI18n() {
  const { t } = useTranslation();
  return <p>{t('legacy.key')} Plain text here</p>;
}`,

  'src/app/[locale]/opengraph-image.tsx': `import { ImageResponse } from 'next/og';
export default function Image() {
  return new ImageResponse(<div style={{ fontSize: 64 }}>Addongo — Translate faster</div>);
}`,

  'src/app/manifest.ts': `export default function manifest() {
  return { name: 'Addongo', short_name: 'Addongo', description: 'Translate your app', start_url: '/', display: 'standalone' };
}`,
};
