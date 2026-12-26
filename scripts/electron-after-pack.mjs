import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { verifyPluginFree } from './verify-plugin-free.mjs';

/**
 * electron-builder 的 extraResources 会沿用默认的忽略规则，把 agent-host 的
 * node_modules 丢掉，导致打包后的 Agent Host 起不来。这里在打完后按目录原样
 * 拷一次已由 prepare-harness 精简的生产资源闭包（node 运行时 + 依赖 + content）。
 */
export default async function afterPack(context) {
  const rootDir = context.packager.projectDir;
  const source = join(rootDir, 'electron', 'resources', 'agent-host');
  if (!existsSync(source)) {
    throw new Error('Missing packaged Agent Host resources');
  }
  const resourcesDir =
    process.platform === 'darwin'
      ? join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, 'Contents', 'Resources')
      : join(context.appOutDir, 'resources');
  const target = join(resourcesDir, 'resources', 'agent-host');
  if (context.electronPlatformName === 'darwin') {
    cpSync(join(rootDir, 'dist', 'shotloom-image-layers'), join(resourcesDir, 'shotloom-image-layers'));
  }
  mkdirSync(dirname(target), { recursive: true });
  rmSync(target, { recursive: true, force: true });
  cpSync(source, target, { recursive: true, dereference: true });
  verifyPluginFree(resourcesDir);
  console.log(`[electron] copied agent-host resources to ${target}`);
}
