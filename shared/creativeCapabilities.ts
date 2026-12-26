export const creativeCapabilitySpecs = {
  'assets.inputs': { permission: 'assets.read', surfaces: ['panel', 'node', 'workspace', 'task'] },
  'assets.selection': { permission: 'assets.read', surfaces: ['panel', 'task'] },
  'assets.publish': { permission: 'assets.create', surfaces: ['panel', 'node', 'workspace'] },
  'project.state': { permission: 'project.storage', surfaces: ['node', 'workspace'] },
  'project.storage': { permission: 'project.storage', surfaces: ['panel', 'node', 'workspace', 'task'] },
  'models.read': { permission: 'models.read', surfaces: ['panel', 'node', 'workspace', 'task'] },
  'models.invoke': { permission: 'models.invoke', surfaces: ['panel', 'node', 'workspace', 'task'] },
  'media.read': { permission: 'assets.read', surfaces: ['panel', 'node', 'workspace'] },
  'media.write': { permission: 'assets.create', surfaces: ['panel', 'node', 'workspace'] },
  'native.export': { permission: 'native.export', surfaces: ['panel', 'node', 'workspace'] },
  'tasks.start': { permission: 'assets.create', surfaces: ['panel', 'node', 'workspace'], taskEntry: true },
  'tasks.section': { permission: 'assets.create', surfaces: ['panel', 'node', 'workspace'], taskEntry: true },
  'tasks.receipt': { permission: 'assets.create', surfaces: ['task'], taskEntry: true },
  'tasks.imageOutputs': { permission: 'assets.create', surfaces: ['task'], taskEntry: true },
} as const;

export type CreativeCapability = keyof typeof creativeCapabilitySpecs;
type Surface = 'panel' | 'node' | 'workspace' | 'task';
type Manifest = {
  permissions: string[];
  entries: Record<string, string>;
  capabilities?: { required?: string[]; optional?: string[] };
};

export function missingCreativeCapabilities(manifest: Manifest) {
  return (manifest.capabilities?.required ?? []).filter((name) => {
    if (!Object.hasOwn(creativeCapabilitySpecs, name)) return true;
    const spec = creativeCapabilitySpecs[name as CreativeCapability];
    return !manifest.permissions.includes(spec.permission) || ('taskEntry' in spec && !manifest.entries.task);
  });
}

export function creativeSessionCapabilities(
  manifest: Manifest,
  surface: Surface,
  options: {
    section?: boolean;
    imageOutputs?: boolean;
    nativeExport?: boolean;
    selection?: boolean;
  } = {},
) {
  return (Object.keys(creativeCapabilitySpecs) as CreativeCapability[]).filter((name) => {
    const spec = creativeCapabilitySpecs[name];
    return (
      (spec.surfaces as readonly Surface[]).includes(surface) &&
      manifest.permissions.includes(spec.permission) &&
      (!('taskEntry' in spec) || Boolean(manifest.entries.task)) &&
      (name !== 'tasks.section' || options.section === true) &&
      (name !== 'tasks.imageOutputs' || options.imageOutputs === true) &&
      (name !== 'assets.selection' || options.selection === true) &&
      (name !== 'native.export' || options.nativeExport === true)
    );
  });
}

export function creativeError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const code = message.startsWith('Missing plugin permission:')
    ? 'PERMISSION_DENIED'
    : ['Plugin session unavailable', 'Task session unavailable', 'Task source unavailable'].includes(message)
      ? 'SESSION_UNAVAILABLE'
      : [
            'Unknown SDK method',
            'Unsupported SDK method',
            'Unknown task method',
            'Unsupported toolbar operation',
            'Unsupported task operation',
            'Native export is unavailable',
            'Workspace unavailable',
            'Unknown plugin capability',
          ].includes(message)
        ? 'UNSUPPORTED'
        : 'OPERATION_FAILED';
  return { error: message, code };
}
