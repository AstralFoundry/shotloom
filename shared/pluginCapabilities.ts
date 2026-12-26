/** Versioned, data-only contract shared by package validation and canvas execution. */
export type CapabilityMediaType = 'image' | 'video' | 'audio';
export interface CapabilitySlot {
  id: string;
  label: string;
  labelKey?: string;
  type: CapabilityMediaType;
  required?: boolean;
  multiple?: boolean;
}
export interface CapabilityParameter {
  id: string;
  label: string;
  labelKey?: string;
  type: 'string' | 'number' | 'boolean';
  required?: boolean;
  default?: string | number | boolean;
  enum?: Array<string | number | boolean>;
  minimum?: number;
  maximum?: number;
  visibleWhen?: { parameter: string; equals: string | number | boolean };
}
export interface ProcessingView {
  title: string;
  modelLabel: string;
  submit: string;
  pending: string;
  icon: 'layers' | 'waveform' | 'blocks';
  preview: 'image' | 'audio';
  width: number;
  rows: number;
  extractAudio?: boolean;
  result: 'tracks' | 'grid';
  labels?: Record<string, string>;
}
export interface PluginCapability {
  view?: ProcessingView;
  capability?: string;
  modelId?: string;
  layerOutput?: { transparency?: boolean; backgroundCompletion?: boolean; metadata?: boolean };
  id: string;
  name: string;
  nameKey?: string;
  description: string;
  descriptionKey?: string;
  operation: string;
  inputs: CapabilitySlot[];
  outputs: CapabilitySlot[];
  parameters: CapabilityParameter[];
  surfaces: Array<'toolbar' | 'contextMenu'>;
  supportsCancel?: boolean;
}
export type ModelProcessingMode = Omit<PluginCapability, 'name' | 'modelId'>;

export function modelProcessingCapabilities(manifest: unknown): PluginCapability[] {
  if (!object(manifest) || manifest.kind !== 'vendor' || !Array.isArray(manifest.defaultConnections)) return [];
  return manifest.defaultConnections.flatMap((connection) =>
    !Array.isArray(connection?.models)
      ? []
      : connection.models.flatMap((model: any) =>
          !Array.isArray(model?.processingModes)
            ? []
            : model.processingModes.map((mode: ModelProcessingMode) => ({
                ...mode,
                name: model.name,
                modelId: model.upstreamModel || model.id,
                ...(mode.capability && manifest.processingViews?.[mode.capability]
                  ? { view: manifest.processingViews[mode.capability] }
                  : {}),
              })),
        ),
  );
}
export const capabilityIdValid = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,95}$/.test(value);
const object = (v: unknown): v is Record<string, any> => Boolean(v && typeof v === 'object' && !Array.isArray(v));
const mediaTypes = ['image', 'video', 'audio'];
const primitive = (v: unknown) =>
  ['string', 'number', 'boolean'].includes(typeof v) && (typeof v !== 'number' || Number.isFinite(v));

export function capabilityParameterErrors(
  parameters: CapabilityParameter[],
  values: Record<string, unknown>,
  requireValues = true,
): string[] {
  const errors: string[] = [];
  for (const key of Object.keys(values))
    if (!parameters.some((p) => p.id === key)) errors.push(`Unknown parameter: ${key}`);
  for (const p of parameters) {
    const value = values[p.id];
    const visible = !p.visibleWhen || values[p.visibleWhen.parameter] === p.visibleWhen.equals;
    if (value === undefined || value === '') {
      if (requireValues && visible && p.required) errors.push(`Required parameter: ${p.label}`);
      continue;
    }
    if (typeof value !== p.type || !primitive(value)) errors.push(`Invalid parameter type: ${p.label}`);
    else if (p.enum && !p.enum.includes(value as string | number | boolean))
      errors.push(`Unsupported parameter value: ${p.label}`);
    else if (
      typeof value === 'number' &&
      ((p.minimum !== undefined && value < p.minimum) || (p.maximum !== undefined && value > p.maximum))
    )
      errors.push(`Parameter out of range: ${p.label}`);
  }
  return errors;
}

export function pluginCapabilityErrors(manifest: unknown): string[] {
  if (!object(manifest)) return ['Invalid capability manifest'];
  if (manifest.apiVersion === 1)
    return manifest.capabilities !== undefined ? ['Capabilities require apiVersion 2'] : [];
  if (manifest.apiVersion !== 2) return ['Unsupported plugin apiVersion'];
  const errors: string[] = [];
  const modelModes = modelProcessingCapabilities(manifest);
  if (manifest.kind === 'vendor' && manifest.capabilities === undefined && !modelModes.length) return errors;
  if (manifest.kind === 'vendor' ? !manifest.runtime : manifest.kind !== 'protocol' || manifest.engine !== 'module')
    errors.push('Capability packages require a plugin runtime');
  const tools = manifest.capabilities ?? [];
  if (!Array.isArray(tools) || (!tools.length && !modelModes.length))
    return [...errors, 'apiVersion 2 requires capabilities'];
  const ids = new Set<string>();
  for (const c of [...tools, ...modelModes]) {
    if (!object(c)) {
      errors.push('Invalid capability');
      continue;
    }
    if (!capabilityIdValid(c.id) || ids.has(c.id)) errors.push('Invalid or duplicate capability id');
    ids.add(c.id);
    if (c.capability !== undefined && (typeof c.capability !== 'string' || !c.capability.trim()))
      errors.push('Invalid capability identifier');
    if (c.view !== undefined) {
      const view = c.view;
      if (
        !object(view) ||
        !/^[a-z0-9][a-z0-9._-]{0,95}$/i.test(c.capability ?? '') ||
        ![view.title, view.modelLabel, view.submit, view.pending].every(
          (value) => typeof value === 'string' && value.trim(),
        ) ||
        !['layers', 'waveform', 'blocks'].includes(view.icon) ||
        !['tracks', 'grid'].includes(view.result) ||
        !['image', 'audio'].includes(view.preview) ||
        view.preview !== c.inputs?.[0]?.type ||
        !Number.isInteger(view.width) ||
        view.width < 320 ||
        view.width > 960 ||
        !Number.isInteger(view.rows) ||
        view.rows < 1 ||
        view.rows > 5 ||
        (view.extractAudio !== undefined &&
          (typeof view.extractAudio !== 'boolean' || view.preview !== 'audio' || c.inputs?.length !== 1)) ||
        (view.labels !== undefined &&
          (!object(view.labels) || Object.values(view.labels).some((label) => typeof label !== 'string')))
      )
        errors.push('Invalid processing view');
    }
    if (c.capability === 'audio.stemSeparation') {
      if (
        !c.modelId ||
        c.inputs?.length !== 1 ||
        c.inputs[0]?.type !== 'audio' ||
        !c.inputs[0].required ||
        c.inputs[0].multiple ||
        c.outputs?.length !== 1 ||
        c.outputs[0]?.id !== 'stems' ||
        c.outputs[0].type !== 'audio' ||
        !c.outputs[0].required ||
        !c.outputs[0].multiple
      )
        errors.push('Stem separation requires a model, one audio input and multiple audio outputs named stems');
    }
    if (c.capability === 'image.layerDecomposition') {
      if (typeof c.modelId !== 'string' || !c.modelId.trim()) errors.push('Layer decomposition requires a modelId');
      if (
        !Array.isArray(c.inputs) ||
        c.inputs.length !== 1 ||
        c.inputs[0]?.type !== 'image' ||
        !c.inputs[0].required ||
        c.inputs[0].multiple
      )
        errors.push('Layer decomposition requires one image input');
      if (
        !Array.isArray(c.outputs) ||
        c.outputs.length !== 1 ||
        c.outputs[0]?.id !== 'layers' ||
        c.outputs[0].type !== 'image' ||
        !c.outputs[0].multiple ||
        !c.outputs[0].required
      )
        errors.push('Layer decomposition requires a multiple image output named layers');
      if (
        c.layerOutput !== undefined &&
        (!object(c.layerOutput) || Object.values(c.layerOutput).some((value) => typeof value !== 'boolean'))
      )
        errors.push('Invalid layer output features');
    }
    if (typeof c.name !== 'string' || !c.name.trim() || typeof c.description !== 'string' || !c.description.trim())
      errors.push('Capability needs name and description');
    if (!manifest.protocols?.some((p: any) => p.id === c.operation))
      errors.push(`Unknown capability operation: ${c.operation}`);
    if (c.supportsCancel !== undefined && typeof c.supportsCancel !== 'boolean')
      errors.push('Invalid cancellation support');
    if (!Array.isArray(c.surfaces) || c.surfaces.some((s: unknown) => !['toolbar', 'contextMenu'].includes(String(s))))
      errors.push('Invalid capability surfaces');
    for (const key of ['inputs', 'outputs']) {
      if (!Array.isArray(c[key]) || !c[key].length) {
        errors.push(`Capability needs ${key}`);
        continue;
      }
      const slots = new Set<string>();
      for (const slot of c[key]) {
        if (
          !object(slot) ||
          !capabilityIdValid(slot.id) ||
          slots.has(slot.id) ||
          typeof slot.label !== 'string' ||
          !slot.label.trim() ||
          !mediaTypes.includes(slot.type) ||
          (slot.required !== undefined && typeof slot.required !== 'boolean') ||
          (slot.multiple !== undefined && typeof slot.multiple !== 'boolean')
        )
          errors.push(`Invalid ${key} slot`);
        if (object(slot)) slots.add(slot.id);
      }
    }
    if (!Array.isArray(c.parameters)) {
      errors.push('Capability parameters must be an array');
      continue;
    }
    const params = new Set<string>();
    for (const p of c.parameters) {
      if (
        !object(p) ||
        !capabilityIdValid(p.id) ||
        params.has(p.id) ||
        typeof p.label !== 'string' ||
        !p.label.trim() ||
        !['string', 'number', 'boolean'].includes(p.type)
      ) {
        errors.push('Invalid capability parameter');
        continue;
      }
      params.add(p.id);
      if (p.required !== undefined && typeof p.required !== 'boolean') errors.push(`Invalid required flag: ${p.id}`);
      if (
        p.enum !== undefined &&
        (!Array.isArray(p.enum) || !p.enum.length || p.enum.some((v: unknown) => typeof v !== p.type || !primitive(v)))
      )
        errors.push(`Invalid parameter choices: ${p.id}`);
      for (const key of ['minimum', 'maximum'])
        if (p[key] !== undefined && (p.type !== 'number' || !Number.isFinite(p[key])))
          errors.push(`Invalid parameter bound: ${p.id}`);
      if (p.minimum !== undefined && p.maximum !== undefined && p.minimum > p.maximum)
        errors.push(`Invalid parameter range: ${p.id}`);
      if (p.default !== undefined)
        errors.push(...capabilityParameterErrors([p as unknown as CapabilityParameter], { [p.id]: p.default }, false));
      if (
        p.visibleWhen !== undefined &&
        (!object(p.visibleWhen) ||
          !c.parameters.some(
            (other: any) =>
              other.id === p.visibleWhen.parameter && other.id !== p.id && typeof p.visibleWhen.equals === other.type,
          ))
      )
        errors.push(`Invalid parameter condition: ${p.id}`);
    }
  }
  return errors;
}
