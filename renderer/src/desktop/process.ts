import { desktopBridge } from './core.ts';

/** 重启应用（安装更新后调用）。 */
export async function relaunch(): Promise<void> {
  await desktopBridge()?.update.relaunch();
}
