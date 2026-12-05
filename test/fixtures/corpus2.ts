/** Harder patterns: wrappers, server code, lookups, tables, validation, class components. */
export const CORPUS2: Record<string, string> = {
  'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',

  'src/app/[locale]/projects/page.tsx': `import { z } from 'zod';
import { forwardRef, memo, useEffect } from 'react';
import Image from 'next/image';
import { toast } from '@/components/ui/use-toast';
import { formatStatus } from '@/lib/format';
import { createProject } from './actions';
import { Legacy } from './legacy';

const schema = z.object({ name: z.string().min(1, 'Name is required') });

const STATUS_LABELS = { active: 'Active', archived: 'Archived' } as const;

const columns = [
  { accessorKey: 'name', header: 'Project name' },
  { accessorKey: 'updatedAt', header: 'Last update' },
];

const SearchInput = forwardRef<HTMLInputElement, { onSearch: (q: string) => void }>(function SearchInput(props, ref) {
  return <input ref={ref} placeholder="Search projects…" aria-label={\`Search in \${props.onSearch.name}\`} />;
});

const EmptyState = memo(() => <p>No projects yet. Create your first one!</p>);

function statusText(status: string) {
  switch (status) {
    case 'active':
      return 'In progress';
    default:
      return 'Unknown';
  }
}

export default async function ProjectsPage() {
  const projects = await getProjects();
  return (
    <section>
      <h1>FAQ</h1>
      <h2>{projects.length} projects</h2>
      <Image src="/hero.png" alt="Product screenshot" width={400} height={300} />
      <Table columns={columns} data={projects} />
      {projects.length === 0 ? <EmptyState /> : null}
      <p>🚀 Launch your next idea</p>
      <Legacy />
    </section>
  );
}

function Table({ columns, data }: any) {
  return <table>{columns.map((c: any) => <th key={c.accessorKey}>{c.header}</th>)}</table>;
}

export function ProjectRow({ project }: { project: { status: 'active' | 'archived'; name: string } }) {
  useEffect(() => {
    document.title = 'Projects';
  }, []);
  const label = STATUS_LABELS[project.status];
  const onDelete = () => toast({ title: 'Project deleted', description: \`\${project.name} was removed.\`, variant: 'destructive' });
  return (
    <tr>
      <td>{label}</td>
      <td>{statusText(project.status)}</td>
      <td>{formatStatus(project.status)}</td>
      <td><button onClick={onDelete} aria-label={\`Delete \${project.name}\`}>Delete</button></td>
    </tr>
  );
}

async function getProjects(): Promise<Array<{ name: string }>> {
  return [];
}`,

  'src/app/[locale]/projects/actions.ts': `'use server';
export async function createProject(formData: FormData) {
  const name = formData.get('name');
  if (!name) return { error: 'Please enter a project name.' };
  return { ok: true };
}`,

  'src/app/[locale]/projects/legacy.tsx': `import { Component } from 'react';
export class Legacy extends Component {
  render() {
    return <p>Old widget</p>;
  }
}`,

  'src/lib/format.ts': `export function formatStatus(status: string) {
  return status === 'active' ? 'Active project' : 'Paused project';
}`,

  'src/components/ui/use-toast.ts': `export function toast(options: { title: string; description?: string; variant?: string }) {
  console.log('[toast]', options.title);
}`,
};
