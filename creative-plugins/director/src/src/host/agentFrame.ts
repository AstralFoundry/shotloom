import { parentOrigin } from './parentOrigin';
import { invokeDirectorAgentTool } from './agentTools';

window.addEventListener('message', event => {
  if (event.source !== window.parent || event.origin !== parentOrigin()) return;
  const port = event.ports[0];
  if (!port || event.data?.type !== 'creative:invoke') return;
  const { method, args } = event.data;
  let sequence = 0;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  port.onmessage = ({ data }) => {
    if (data?.type !== 'host-result') return;
    const request = pending.get(data.id);
    if (!request) return;
    pending.delete(data.id);
    if (data.ok === true) request.resolve(data.result);
    else request.reject(new Error(data.error || 'Host capability failed'));
  };
  const callHost = (name: string, payload: Record<string, unknown>) => new Promise<unknown>((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    port.postMessage({ type: 'host-call', id, method: name, args: payload });
  });
  Promise.resolve()
    .then(() => invokeDirectorAgentTool(String(method || ''), args, callHost))
    .then(outcome => {
      port.postMessage({
        ok: true,
        result: outcome.result,
        ...(Object.hasOwn(outcome, 'state') ? { state: outcome.state } : {}),
      });
    }, error => {
      port.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) });
    })
    .finally(() => {
      for (const request of pending.values()) request.reject(new Error('Tool invocation finished'));
      pending.clear();
      port.close();
    });
});
