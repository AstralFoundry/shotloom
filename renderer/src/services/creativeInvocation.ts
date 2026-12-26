import { creativeEntry, creativePlugins } from '../store/creativePluginStore';
import { pluginFrameOrigin } from '../utils/creativeFrameOrigin';

/** Live plugin session frames, keyed by plugin id and bound canvas node id. */
const sessionFrames = new Map<string, HTMLIFrameElement>();

export function registerCreativeSessionFrame(pluginId: string, nodeId: string, frame: HTMLIFrameElement) {
  const key = `${pluginId}:${nodeId}`;
  sessionFrames.set(key, frame);
  return () => {
    if (sessionFrames.get(key) === frame) sessionFrames.delete(key);
  };
}

export function hasCreativeSessionFrame(pluginId: string, nodeId: string) {
  return Boolean(sessionFrames.get(`${pluginId}:${nodeId}`));
}

export type CreativeHostCapability = (payload: Record<string, unknown>) => Promise<unknown>;

export interface CreativeToolInvocationOptions {
  /** Invoke the live plugin workspace bound to this canvas node instead of the headless agent page. */
  nodeId?: string;
  /** Generic host capabilities the plugin may request during this invocation. */
  host?: Record<string, CreativeHostCapability>;
  timeoutMs?: number;
}

export interface CreativeToolEnvelope {
  result: unknown;
  /** New value for the tool's declared node state path, when the plugin wrote one. */
  state?: unknown;
}

export async function invokeCreativeToolEnvelope<Result = unknown>(
  id: string,
  method: string,
  args: unknown[],
  options: CreativeToolInvocationOptions = {},
): Promise<CreativeToolEnvelope & { result: Result }> {
  const plugin = creativePlugins.records.find((record) => record.manifest.id === id);
  if (!plugin || !plugin.manifest.permissions.includes('agent.tools')) throw new Error(`Tool unavailable: ${id}`);
  const live = options.nodeId ? sessionFrames.get(`${id}:${options.nodeId}`) : undefined;
  const entry = creativeEntry(id, 'agent');
  if (!live && !entry) throw new Error(`Tool unavailable: ${id}`);
  const frame = live ?? document.createElement('iframe');
  if (!live) {
    frame.hidden = true;
    frame.sandbox.add('allow-scripts', 'allow-same-origin');
  }
  const { port1, port2 } = new MessageChannel();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const hostCalls: Array<Promise<void>> = [];
  try {
    return await new Promise((resolve, reject) => {
      const limit = options.timeoutMs ?? 30000;
      if (limit > 0) timer = setTimeout(() => reject(new Error(`Plugin timeout: ${id}`)), limit);
      port1.onmessage = ({ data }) => {
        if (creativeEntry(id, 'agent') !== entry && !live) return reject(new Error(`Plugin changed: ${id}`));
        if (data?.type === 'host-call') {
          const call = (async () => {
            try {
              if (typeof data.method !== 'string') throw new Error('Unsupported host capability');
              const capability = options.host?.[data.method];
              if (!capability) throw new Error('Unsupported host capability');
              const callArgs = data.args && typeof data.args === 'object' && !Array.isArray(data.args) ? data.args : {};
              const result = await capability(callArgs);
              port1.postMessage({ type: 'host-result', id: data.id, ok: true, result });
            } catch (error) {
              port1.postMessage({
                type: 'host-result',
                id: data.id,
                ok: false,
                error: error instanceof Error ? error.message : String(error),
              });
            }
          })();
          hostCalls.push(call);
          return;
        }
        if (data?.ok === true)
          resolve({
            result: data.result as Result,
            ...(Object.hasOwn(data, 'state') ? { state: data.state } : {}),
          });
        else reject(new Error(data?.error ?? 'Plugin invocation failed'));
      };
      const send = () => {
        try {
          frame.contentWindow?.postMessage(
            { type: 'creative:invoke', method, args: JSON.parse(JSON.stringify(args)) },
            pluginFrameOrigin(frame),
            [port2],
          );
        } catch (error) {
          reject(error);
        }
      };
      if (live) send();
      else {
        frame.onload = send;
        frame.src = entry!;
        document.body.append(frame);
      }
    });
  } finally {
    clearTimeout(timer);
    await Promise.allSettled(hostCalls);
    port1.close();
    port2.close();
    if (!live) frame.remove();
  }
}

export async function invokeCreativeTool<Result>(
  id: string,
  method: string,
  args: unknown[],
  options: CreativeToolInvocationOptions = {},
): Promise<Result> {
  return (await invokeCreativeToolEnvelope<Result>(id, method, args, options)).result;
}
