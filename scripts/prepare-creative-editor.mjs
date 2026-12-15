import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';

export async function stageSdkPlugin(parent, source) {
  const root = await mkdtemp(join(parent, 'sdk-'));
  try {
    await cp(source, root, { recursive: true });
    await cp('creative-plugins/sdk/index.js', join(root, 'sdk.js'), { force: false, errorOnExist: true });
    return root;
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

export async function stageEditor(parent, source = 'renderer/public/openreel') {
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, 'editor-'));
  try {
    await cp(source, root, { recursive: true });
    await cp('creative-plugins/editor/ui', root, { recursive: true });
    return root;
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}
