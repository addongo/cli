import { createRequire } from 'module';
import path from 'path';
import bundled from 'prettier';

type Prettier = typeof bundled;

const projectPrettier = new Map<string, Prettier | null>();

/** The project's own Prettier (same version and plugins as its `npm run format`), else null. */
function prettierOf(file: string): Prettier | null {
  const dir = path.dirname(file);
  if (!projectPrettier.has(dir)) {
    let found: Prettier | null = null;
    try {
      found = createRequire(path.join(dir, 'noop.js'))('prettier') as Prettier;
    } catch {
      found = null;
    }
    projectPrettier.set(dir, found);
  }
  return projectPrettier.get(dir) ?? null;
}

/** Plugins named in the config, resolved from the project (the bundled Prettier would look in the CLI's folder). */
function resolvePlugins(plugins: unknown[] | undefined, file: string): unknown[] {
  const require = createRequire(path.join(path.dirname(file), 'noop.js'));
  return (plugins ?? []).flatMap((plugin) => {
    if (typeof plugin !== 'string') return [plugin];
    try {
      return [require.resolve(plugin)];
    } catch {
      return []; // not installed in the project: format without it
    }
  });
}

/**
 * Formats code with the project's Prettier config. Never returns unformatted code because of a plugin
 * that cannot be loaded: it falls back to the bundled Prettier, then to the config without that plugin.
 */
export async function formatSource(code: string, file: string): Promise<string> {
  const own = prettierOf(file);
  if (own) {
    try {
      const config = (await own.resolveConfig(file)) ?? {};
      return await own.format(code, { ...config, filepath: file });
    } catch {
      // fall through to the bundled Prettier
    }
  }
  try {
    const config = (await bundled.resolveConfig(file)) ?? {};
    const resolved = resolvePlugins(config.plugins as unknown[] | undefined, file);
    try {
      return await bundled.format(code, { ...config, plugins: resolved as typeof config.plugins, filepath: file });
    } catch {
      return await bundled.format(code, { ...config, plugins: [], filepath: file });
    }
  } catch {
    return code;
  }
}
