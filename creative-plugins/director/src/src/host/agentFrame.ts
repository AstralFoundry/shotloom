import { parentOrigin } from './parentOrigin';
import { applyAgentPrevisPatch, createAgentPrevisScene, previsAgentCatalog } from './agent';

const tools = { applyAgentPrevisPatch, createAgentPrevisScene, previsAgentCatalog };
window.addEventListener('message', event => {
  if (event.source !== window.parent || event.origin !== parentOrigin()) return;
  const port = event.ports[0];
  if (!port || event.data?.type !== 'creative:invoke') return;
  const { method, args } = event.data;
  try {
    if (!Object.hasOwn(tools, method) || !Array.isArray(args)) throw new Error('Invalid director command');
    const result = Reflect.apply(tools[method as keyof typeof tools], undefined, args);
    port.postMessage({ ok: true, result });
  } catch (error) {
    port.postMessage({ ok: false, error: String(error) });
  } finally { port.close(); }
});
