import { localizeNavigation, usesTypedRoutes } from '../src/init/navigation';

const NAV = '@/i18n/navigation';

describe('localizeNavigation', () => {
  it('takes Link, usePathname and useRouter from the navigation module, and leaves the rest', () => {
    const source = [
      "'use client';",
      '',
      "import Link from 'next/link';",
      "import { notFound, usePathname, useRouter, useSearchParams } from 'next/navigation';",
      "import { cn } from '@/lib/utils';",
      '',
      'export function Nav() {',
      '  const pathname = usePathname();',
      '  return <Link href="/pricing">{pathname}</Link>;',
      '}',
      '',
    ].join('\n');
    const result = localizeNavigation(source, NAV, false);
    expect(result?.changed.sort()).toEqual(['Link', 'usePathname', 'useRouter']);
    expect(result?.code).toContain("import { notFound, useSearchParams } from 'next/navigation';");
    expect(result?.code).toContain('import { Link, usePathname, useRouter } from "@/i18n/navigation";');
    expect(result?.code).not.toContain('next/link');
    expect(result?.code).toMatch(/^'use client';\n\n/);
    expect(result?.code).toMatch(/navigation";\n\nexport function Nav/);
  });

  it('keeps a renamed Link import and merges into an existing import', () => {
    const source = "import NextLink from 'next/link';\nimport { redirect } from '@/i18n/navigation';\nexport const A = () => <NextLink href=\"/\">Home</NextLink>;\n";
    const result = localizeNavigation(source, NAV, false);
    expect(result?.code).toContain("import { redirect, Link as NextLink } from '@/i18n/navigation';");
    expect(result?.code).not.toContain('next/link');
  });

  it('never moves redirect, whose next-intl version takes { href, locale }', () => {
    expect(localizeNavigation("import { redirect } from 'next/navigation';\nredirect('/login');\n", NAV, false)).toBeNull();
  });

  it('with typed routes, turns Route from "next" into the Pathname type', () => {
    const source = "import type { Metadata, Route } from 'next';\nexport type NavItem = { href: Route; label: string };\nexport const metadata: Metadata = {};\n";
    const result = localizeNavigation(source, NAV, true);
    expect(result?.code).toContain("import type { Metadata } from 'next';");
    expect(result?.code).toContain('import type { Pathname as Route } from "@/i18n/navigation";');
    expect(localizeNavigation(source, NAV, false)).toBeNull();
  });

  it('detects typed routes in next.config', () => {
    expect(usesTypedRoutes('const nextConfig = { typedRoutes: true };')).toBe(true);
    expect(usesTypedRoutes('const nextConfig = { typedRoutes: false };')).toBe(false);
    expect(usesTypedRoutes(null)).toBe(false);
  });
});
