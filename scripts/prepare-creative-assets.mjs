import { cp, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';

export async function stageSdkPlugin(parent, source, sdkPath = 'creative-plugins/sdk/index.js') {
  const root = await mkdtemp(join(parent, 'sdk-'));
  try {
    await cp(source, root, { recursive: true });
    await cp(sdkPath, join(root, 'sdk.js'), { force: false, errorOnExist: true });
    return root;
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}

export async function stageCreativeAssets(
  parent,
  source,
  ui,
  withSdk = false,
  sdkPath = 'creative-plugins/sdk/index.js',
) {
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(join(parent, 'creative-assets-'));
  try {
    await cp(source, root, { recursive: true });
    await cp(ui, root, { recursive: true });
    if (withSdk) await cp(sdkPath, join(root, 'sdk.js'), { force: false, errorOnExist: true });
    return root;
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
}
