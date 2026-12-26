import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const [slug, template = 'toolbar'] = process.argv.slice(2);
const usage = 'npm run creative:new -- <name> [toolbar|node|task]';
if (slug === '--help') {
  console.log(usage);
  process.exit(0);
}
if (
  !slug ||
  !/^[a-z][a-z0-9-]{0,63}$/.test(slug) ||
  process.argv.length > 4 ||
  !['toolbar', 'node', 'task'].includes(template) ||
  ['editor', 'director', 'sdk', 'color', 'layers', 'pets'].includes(slug)
) {
  throw new Error(`Invalid plugin name or template. Usage: ${usage}`);
}
const root = join('creative-plugins', slug);
const source = join(root, 'ui');
await mkdir('creative-plugins', { recursive: true });
await mkdir(root);
const manifest = {
  id: `shotloom.${slug}`,
  name: slug,
  version: '1.0.0',
  api: 1,
  sdk: 1,
  schema: 1,
  permissions: [],
  entries: {},
};
if (template === 'task') {
  const example = fileURLToPath(new URL('../creative-plugins/color/', import.meta.url));
  const color = JSON.parse(await readFile(join(example, 'manifest.json'), 'utf8'));
  Object.assign(manifest, { entries: color.entries, permissions: color.permissions, contributes: color.contributes });
  for (const tools of Object.values(manifest.contributes)) for (const tool of tools) tool.title = slug;
  await cp(join(example, 'ui'), source, { recursive: true });
} else {
  const node = template === 'node';
  if (node) {
    manifest.entries.node = 'index.html';
    manifest.permissions.push('project.storage');
  } else {
    manifest.contributes = { toolbar: [{ target: 'canvas', title: slug, entry: 'index.html', surface: 'modal' }] };
  }
  await mkdir(source);
  await writeFile(
    join(source, 'index.html'),
    `<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<title>${slug}</title>
<style>
body { font: 14px system-ui; margin: 16px; }
label, input { display: block; }
input { width: 100%; box-sizing: border-box; padding: 8px; margin: 8px 0; }
button { padding: 6px 12px; }
</style>
<main></main>
<button disabled>${node ? '保存' : '关闭'}</button>
<p role="status"></p>
<script type="module" src="index.js"></script>
</html>
`,
  );
  const action = node
    ? `  const saved = await sdk.project.load();
  const form = sdk.ui.form(root, [{ name: 'note', type: 'text', label: '备注', value: saved.state?.note ?? '' }]);
  button.onclick = async () => {
    button.disabled = true;
    try {
      saved.revision = await sdk.project.save(form.read(), saved.revision);
      status.textContent = '已保存';
    } catch (error) {
      status.textContent = String(error);
    } finally {
      button.disabled = false;
    }
  };`
    : `  document.body.style.color = sdk.ui.theme.text;
  sdk.ui.form(root, [{ name: 'message', type: 'text', label: '输入文字' }], values => {
    status.textContent = values.message;
  });
  button.onclick = () => sdk.ui.close();`;
  await writeFile(
    join(source, 'index.js'),
    `import { connect } from './sdk.js';

const root = document.querySelector('main');
const button = document.querySelector('button');
const status = document.querySelector('[role=status]');
try {
  const sdk = await connect();
${action}
  button.disabled = false;
} catch (error) {
  status.textContent = String(error);
}
`,
  );
}
await writeFile(join(root, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`Created ${manifest.id} (${template})\nNext: npm run creative:local -- ${root}`);
