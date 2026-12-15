import { creativeEntry, creativePlugins } from '../store/creativePluginStore';

export async function invokeCreativeTool<Result>(id: string, method: string, args: unknown[]): Promise<Result> {
  const entry = creativeEntry(id, 'agent');
  const plugin = creativePlugins.records.find(record => record.manifest.id === id);
  if (!entry || !plugin?.manifest.permissions.includes('agent.tools')) throw new Error(`Tool unavailable: ${id}`);
  const frame = document.createElement('iframe');
  frame.hidden = true;
  frame.sandbox.add('allow-scripts', 'allow-same-origin');
  const { port1, port2 } = new MessageChannel();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await new Promise<Result>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`Plugin timeout: ${id}`)), 30000);
      port1.onmessage = ({ data }) => {
        if (creativeEntry(id, 'agent') !== entry) return reject(new Error(`Plugin changed: ${id}`));
        if (data?.ok === true) resolve(data.result);
        else reject(new Error(data?.error ?? 'Plugin invocation failed'));
      };
      frame.onload = () => {
        try {
          frame.contentWindow?.postMessage({ type: 'creative:invoke', method, args: JSON.parse(JSON.stringify(args)) },
            `shotloom-plugin://${plugin.digest}`, [port2]);
        } catch (error) { reject(error); }
      };
      frame.src = entry;
      document.body.append(frame);
    });
  } finally {
    clearTimeout(timer);
    port1.close();
    port2.close();
    frame.remove();
  }
}
