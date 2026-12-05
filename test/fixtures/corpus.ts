/** Realistic Next.js files used to check that every visible text is extracted (and nothing else). */
export const CORPUS: Record<string, string> = {
  'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',

  'src/app/[locale]/layout.tsx': `import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Addongo — Translate your app', template: '%s | Addongo' },
  description: 'Translate your Next.js app in minutes.',
  openGraph: { title: 'Addongo', description: 'Ship in every language.', url: 'https://addongo.com', type: 'website' },
  keywords: ['translation', 'i18n'],
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en"><body className="min-h-screen antialiased">{children}</body></html>;
}`,

  'src/app/[locale]/dashboard/page.tsx': `'use client';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/select';
import { NAV_ITEMS, STATUS_OPTIONS } from '@/constants/navigation';
import { useStatusLabel } from '@/hooks/useStatusLabel';

const TABS = [
  { id: 'overview', label: 'Overview' },
  { id: 'billing', label: 'Billing' },
];

type Status = 'active' | 'paused';

export default function DashboardPage() {
  const [tab, setTab] = useState('overview');
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState('All');
  const [status] = useState<Status>('active');
  const statusLabel = useStatusLabel(status);
  const steps = ['Create a project', 'Invite your team'];
  const variant = tab === 'overview' ? 'Primary' : 'Secondary';

  async function save() {
    const res = await fetch('/api/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    if (!res.ok) {
      setError('Could not save the project.');
      toast.error('Something went wrong');
      return;
    }
    toast.success(\`Project saved at \${new Date().toLocaleTimeString()}\`);
    localStorage.setItem('last-tab', tab);
    if (window.confirm('Leave the page?')) window.location.href = '/';
  }

  return (
    <div className="flex flex-col gap-4" data-testid="dashboard">
      <nav aria-label="Main navigation">
        {NAV_ITEMS.map((item) => <a key={item.href} href={item.href} title={item.description}>{item.label}</a>)}
      </nav>
      {TABS.map((item) => (
        <button key={item.id} onClick={() => setTab(item.id)} className={tab === item.id ? 'font-bold' : ''}>{item.label}</button>
      ))}
      <Select options={STATUS_OPTIONS} placeholder="Choose a status" />
      <ol>{steps.map((step) => <li key={step}>{step}</li>)}</ol>
      {error && <p role="alert">{error}</p>}
      <p>{filter === 'All' ? 'Showing all projects' : 'Filtered'}</p>
      <p>Status: {statusLabel}</p>
      <Button variant={variant} onClick={save} tooltip="Save your changes">Save</Button>
      <Button label="Cancel" icon="x" size="sm" />
      <input type="submit" value="Send" />
      <input type="email" name="email" placeholder="you@company.com" />
      {filter !== 'All' && <button onClick={() => setFilter('All')}>Reset filters</button>}
    </div>
  );
}`,

  'src/constants/navigation.ts': `export const NAV_ITEMS = [
  { href: '/', label: 'Home', description: 'Back to the start page' },
  { href: '/pricing', label: 'Pricing', description: 'Plans and prices' },
] as const;

export const STATUS_OPTIONS = [
  { value: 'active', label: 'Active' },
  { value: 'paused', label: 'Paused' },
];

export const API_URL = 'https://api.addongo.com';
export const SUPPORT_EMAIL = 'help@addongo.com';`,

  'src/hooks/useStatusLabel.ts': `export function useStatusLabel(status: 'active' | 'paused') {
  return status === 'active' ? 'Running' : 'Stopped';
}`,

  'src/components/ui/button.tsx': `export function Button({ label = 'Submit', children, variant, onClick, tooltip, icon, size }: any) {
  return <button title={tooltip} data-variant={variant} onClick={onClick}>{children ?? label}</button>;
}`,

  'src/components/ui/select.tsx': `export function Select({ options, placeholder }: { options: { value: string; label: string }[]; placeholder: string }) {
  return <select aria-label={placeholder}>{options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>;
}`,

  'src/lib/format.ts': `export function formatStatus(status: string) {
  return status === 'active' ? 'Active project' : 'Paused project';
}`,
};
