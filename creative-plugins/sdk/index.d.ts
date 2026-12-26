export type Capability =
  | 'assets.inputs'
  | 'assets.selection'
  | 'assets.publish'
  | 'project.state'
  | 'project.storage'
  | 'models.read'
  | 'models.invoke'
  | 'media.read'
  | 'media.write'
  | 'native.export'
  | 'tasks.start'
  | 'tasks.section'
  | 'tasks.receipt'
  | 'tasks.imageOutputs';

export type SdkError = Error & {
  code: 'PERMISSION_DENIED' | 'SESSION_UNAVAILABLE' | 'UNSUPPORTED' | 'OPERATION_FAILED' | 'REQUEST_TIMEOUT';
};
export interface AssetInput {
  id: string;
  name: string;
  type?: 'image' | 'audio' | 'video' | 'text';
  mime?: string;
  bytes?: ArrayBuffer;
  dataUrl?: string;
}
export type Media = string | Blob;
export interface Layer {
  data?: Media;
  dataUrl?: string;
  blob?: Blob;
  name?: string;
  description?: string;
  zIndex?: number;
  metadata?: Record<string, unknown>;
}
export interface GroupReceipt {
  sectionId: string;
  nodeIds: string[];
}
export interface TaskReceipt {
  taskId: string;
  output?: string;
  group?: GroupReceipt;
  partial?: boolean;
}
export interface TaskSection {
  title: string;
  label?: string;
  failureLabel?: string;
}
export interface TaskStatus {
  id: string;
  status: 'running' | 'saving' | 'completed' | 'failed' | 'cancelled';
  progress: number;
  error?: string;
  output?: string;
  group?: GroupReceipt;
}
interface Assets {
  inputs(): Promise<AssetInput[]>;
  selection(): Promise<AssetInput[]>;
  publishLayers(title: string, layers: Layer[]): Promise<GroupReceipt>;
}
interface ModelRequest {
  model: string;
  prompt: string;
  parameters?: Record<string, unknown>;
  requestId?: string;
}
interface ModelFiles {
  files: Array<{ dataUrl: string; mime: string; name: string; metadata?: Record<string, unknown> }>;
}
interface CommonContext {
  capabilities: { has(name: Capability): boolean; list(): Capability[] };
  storage: {
    get(key: string): Promise<unknown>;
    set(key: string, value: unknown): Promise<unknown>;
    delete(key: string): Promise<unknown>;
  };
  models: {
    list(): Promise<{
      planners: Array<{ id: string; name: string }>;
      images: Array<{ id: string; name: string }>;
      layers: Array<{
        key: string;
        connectionId: string;
        title: string;
        modelId: string;
        modelName: string;
        pluginName: string;
      }>;
    }>;
    text(input: ModelRequest): Promise<{ text: string }>;
    image(input: ModelRequest): Promise<ModelFiles>;
    layerDecompose(
      input: Omit<ModelRequest, 'model' | 'prompt'> & { key: string; connectionId: string; prompt?: string },
    ): Promise<ModelFiles>;
    cancel(requestId: string): Promise<{ cancelled: boolean }>;
  };
}
export interface InteractiveContext extends CommonContext {
  ui: {
    theme: Record<string, string>;
    form: typeof renderForm;
    surface: string;
    nodeType?: string;
    canExpand: boolean;
    expand(): Promise<void>;
    close(): void;
  };
  tasks: {
    start(input: { section?: TaskSection; [key: string]: unknown }): Promise<string>;
    list(): Promise<TaskStatus[]>;
    cancel(id: string): Promise<string>;
  };
  project: {
    load(): Promise<{ state: unknown; revision: number }>;
    save(state: unknown, revision: number): Promise<number>;
  };
  assets: Assets & {
    publish(media: Media): Promise<{ nodeId: string }>;
    publishGroup(title: string, media: Media[]): Promise<GroupReceipt>;
    onChange(listener: () => void): () => void;
  };
  media: {
    listIncoming(): Promise<unknown[]>;
    read(candidate: unknown): Promise<unknown>;
    fetch(url: string): Promise<unknown>;
    saveFile(filename: string, bytes: ArrayBuffer): Promise<unknown>;
    removeOwned(key: string): Promise<unknown>;
  };
  nativeExport: {
    start(settings: Record<string, unknown>): Promise<unknown>;
    write(jobId: string, kind: 'audio' | 'video', bytes: ArrayBuffer, position: number): Promise<unknown>;
    finish(jobId: string): Promise<unknown>;
    cancel(jobId: string): Promise<unknown>;
  };
}
export interface TaskContext extends CommonContext {
  assets: Assets;
  task: {
    id: string;
    input: unknown;
    attempt: number;
    progress(value: number): void;
    report(message: string): void;
    reserveImageOutputs(titles: string[], prompts?: string[]): Promise<GroupReceipt>;
    writeLayer(index: number, layer: Layer): Promise<{ nodeId: string }>;
    failImageOutput(index: number, error: unknown): Promise<{ nodeId: string }>;
    finishImageOutputs(): Promise<TaskReceipt>;
    complete(media: Media): Promise<TaskReceipt | void>;
    completeGroup(title: string, media: Media[]): Promise<TaskReceipt | void>;
    completeLayers(title: string, layers: Layer[]): Promise<TaskReceipt | void>;
    fail(error: unknown): void;
  };
}
export function connect(): Promise<InteractiveContext | TaskContext>;
export function registerTools(tools: Record<string, (...args: never[]) => unknown>): void;
export function renderForm(
  root: HTMLElement,
  fields: Record<string, unknown>[],
  change?: (value: Record<string, unknown>) => void,
): { read(): Record<string, unknown> };
