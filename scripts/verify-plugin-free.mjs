import { listPackage } from '@electron/asar';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function assertPluginFree(paths) {
  const forbidden =
    /(?:^|[/\\])(?:provider-plugins|plugin-packages|creative-plugins|previs-world-app|openreel|director-desk-app)(?:[/\\]|$)|\.(?:slc|shotloom-plugin)$|(?:^|[/\\])(?:embedded-runtime|previs-agent)\.js$/i;
  const violations = paths.filter((path) => forbidden.test(path));
  if (violations.length) throw new Error(`Bundled plugin payload: ${violations.slice(0, 8).join(', ')}`);
}

export function verifyPluginFree(resources) {
  const archive = listPackage(join(resources, 'app.asar'));
  const loose = readdirSync(resources, { recursive: true });
  assertPluginFree([...archive, ...loose]);
  console.log(`Plugin-free check passed: ${archive.length} archive entries and ${loose.length} resources`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) verifyPluginFree(process.argv[2]);
