import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, open, readdir, readFile, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { createGunzip, gzipSync } from 'node:zlib';
import { isValidWorkspaceBridgeProtocol, type WorkspaceBridgeProtocol } from '../../shared/workspaceCapabilities.ts';
import { isCreativeAgentToolCatalog } from '../../shared/creativeAgentTools.ts';
import { agentPetCatalogPaths, isAgentPetCatalog, type AgentPetCatalog } from '../../shared/agentPets.ts';

export interface CreativeManifest {
  shotloom?: string;
  icon?: string;
  id: string;
  name: string;
  version: string;
  api: 1 | 2;
  schema: number;
  permissions: string[];
  capabilities?: { required?: string[]; optional?: string[] };
  canvasNodeTypes?: string[];
  workspaceBridge?: WorkspaceBridgeProtocol;
  /** Built-in animated Agent pets shipped as plugin assets. */
  agentPets?: AgentPetCatalog;
  entries: Record<string, string>;
  contributes?: Partial<
    Record<
      'toolbar' | 'contextMenu',
      Array<{
        target: string;
        title: string;
        entry: string;
        icon?: string;
        surface?: string;
        shortcut?: string;
        width?: number;
        height?: number;
      }>
    >
  > & {
    nodes?: Array<{ id: string; title: string; entry: string; width?: number; height?: number; agentTools?: string[] }>;
  };
  agent?: { skill: string; tools: Record<string, string> };
}

interface Asset {
  path: string;
  bytes: number;
  packed: number;
  sha256: string;
}
interface Index {
  manifest: CreativeManifest;
  files: Asset[];
}
const mib = 1024 ** 2;
const headerSize = 72;
const permissions = new Set([
  'assets.read',
  'assets.create',
  'project.storage',
  'agent.tools',
  'native.export',
  'models.read',
  'models.invoke',
]);

function validate(index: Index) {
  const { manifest, files } = index;
  if (
    !manifest ||
    (manifest.api !== 1 && manifest.api !== 2) ||
    !Number.isSafeInteger(manifest.schema) ||
    manifest.schema < 1 ||
    typeof manifest.name !== 'string' ||
    !manifest.name.trim() ||
    typeof manifest.id !== 'string' ||
    !/^[a-z][a-z0-9-]{0,63}\.[a-z][a-z0-9-]{0,63}$/.test(manifest.id) ||
    typeof manifest.version !== 'string' ||
    !/^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(manifest.version) ||
    !Array.isArray(manifest.permissions) ||
    manifest.permissions.some((value) => !permissions.has(value)) ||
    !Array.isArray(files) ||
    !files.length ||
    files.length > 2048
  )
    throw new Error('Invalid creative plugin metadata');
  const names = new Set<string>();
  if (manifest.capabilities !== undefined) {
    const declaration = manifest.capabilities;
    if (
      !declaration ||
      typeof declaration !== 'object' ||
      Array.isArray(declaration) ||
      Object.keys(declaration).some((key) => key !== 'required' && key !== 'optional') ||
      [declaration.required, declaration.optional].some(
        (list) =>
          list !== undefined &&
          (!Array.isArray(list) ||
            list.some((name) => typeof name !== 'string' || !/^[a-z][a-zA-Z]*(\.[a-z][a-zA-Z]*)+$/.test(name))),
      )
    ) {
      throw new Error('Invalid creative capability declaration');
    }
    const all = [...(declaration.required ?? []), ...(declaration.optional ?? [])];
    if (new Set(all).size !== all.length) throw new Error('Duplicate creative capability declaration');
    if (manifest.api === 1 && declaration.required?.length)
      throw new Error('Required capabilities need creative API 2');
  }
  if (manifest.agent !== undefined) {
    const agent = manifest.agent;
    if (
      !agent?.tools ||
      typeof agent.tools !== 'object' ||
      Array.isArray(agent.tools) ||
      !manifest.entries?.agent ||
      typeof agent.skill !== 'string' ||
      !manifest.permissions.includes('project.storage') ||
      !manifest.permissions.includes('agent.tools') ||
      Object.entries(agent.tools).some(
        ([name, description]) => !/^[a-z][a-z0-9_]*$/.test(name) || typeof description !== 'string',
      )
    )
      throw new Error('Invalid Agent contribution');
  }
  if (
    manifest.canvasNodeTypes !== undefined &&
    (!Array.isArray(manifest.canvasNodeTypes) ||
      !manifest.canvasNodeTypes.length ||
      manifest.canvasNodeTypes.length > 16 ||
      manifest.canvasNodeTypes.some((type) => typeof type !== 'string' || !/^[a-z][a-zA-Z0-9]{0,63}$/.test(type)) ||
      new Set(manifest.canvasNodeTypes).size !== manifest.canvasNodeTypes.length)
  )
    throw new Error('Invalid canvas node binding');
  if (manifest.workspaceBridge !== undefined && !isValidWorkspaceBridgeProtocol(manifest.workspaceBridge)) {
    throw new Error('Invalid workspace bridge contribution');
  }
  let expanded = 0;
  let packed = 0;
  for (const file of files) {
    if (
      typeof file.path !== 'string' ||
      file.path.length > 240 ||
      names.has(file.path.toLowerCase()) ||
      file.path
        .split('/')
        .some(
          (part) =>
            !/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*$/.test(part) ||
            part.endsWith('.') ||
            /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part),
        ) ||
      !Number.isSafeInteger(file.bytes) ||
      file.bytes < 0 ||
      file.bytes > 64 * mib ||
      !Number.isSafeInteger(file.packed) ||
      file.packed < 1 ||
      !/^[a-f0-9]{64}$/.test(file.sha256)
    ) {
      throw new Error(`Invalid creative asset: ${file.path}`);
    }
    names.add(file.path.toLowerCase());
    expanded += file.bytes;
    packed += file.packed;
  }
  if (expanded > 192 * mib || packed > 96 * mib) throw new Error('Creative plugin too large');
  const toolbar = manifest.contributes?.toolbar ?? [];
  const menu = manifest.contributes?.contextMenu ?? [];
  if (!Array.isArray(menu) || menu.some((tool) => !tool || tool.target === 'canvas'))
    throw new Error('Invalid contextMenu contribution');
  if (manifest.entries?.task !== undefined && !manifest.entries.task.endsWith('.html'))
    throw new Error('Invalid task entry');
  if (
    manifest.entries?.agentTools !== undefined &&
    (!manifest.entries.agentTools.endsWith('.json') || !manifest.permissions.includes('agent.tools'))
  )
    throw new Error('Invalid Agent tool catalog');
  const hasAsset = (path: string) => files.some((file) => file.path === path);
  if (
    manifest.agentPets !== undefined &&
    (!isAgentPetCatalog(manifest.agentPets) || agentPetCatalogPaths(manifest.agentPets).some((path) => !hasAsset(path)))
  )
    throw new Error('Invalid Agent pet catalog');
  const nodes = manifest.contributes?.nodes ?? [];
  if (
    !Array.isArray(nodes) ||
    nodes.some(
      (node) =>
        !node ||
        typeof node.id !== 'string' ||
        !/^[a-z][a-z0-9-]{0,63}$/.test(node.id) ||
        typeof node.title !== 'string' ||
        !node.title.trim() ||
        !hasAsset(node.entry) ||
        !node.entry.endsWith('.html') ||
        (node.agentTools !== undefined &&
          (!Array.isArray(node.agentTools) ||
            node.agentTools.some(
              (method) => typeof method !== 'string' || !Object.hasOwn(manifest.agent?.tools ?? {}, method),
            ))) ||
        [node.width, node.height].some(
          (size) => size !== undefined && (!Number.isSafeInteger(size) || size < 1 || size > 8192),
        ),
    ) ||
    new Set(nodes.map((node) => node.id)).size !== nodes.length
  )
    throw new Error('Invalid creative node contribution');
  if (
    !Array.isArray(toolbar) ||
    [...toolbar, ...menu].some(
      (tool) =>
        !tool ||
        !['image', 'video', 'audio', 'canvas'].includes(tool.target) ||
        (tool.surface !== undefined && !['modal', 'left', 'right', 'workspace'].includes(tool.surface)) ||
        [tool.width, tool.height].some(
          (size) => size !== undefined && (!Number.isSafeInteger(size) || size < 1 || size > 8192),
        ) ||
        (tool.shortcut !== undefined &&
          (!toolbar.includes(tool) || typeof tool.shortcut !== 'string' || !/^Mod\+Alt\+[A-Z]$/.test(tool.shortcut))) ||
        typeof tool.title !== 'string' ||
        !tool.title.trim() ||
        !hasAsset(tool.entry) ||
        !tool.entry.endsWith('.html') ||
        (tool.icon !== undefined && !hasAsset(tool.icon)),
    )
  )
    throw new Error('Invalid toolbar contribution');
  if (
    !manifest.entries ||
    (!manifest.entries.node && !nodes.length && !toolbar.length && !menu.length && manifest.agentPets === undefined) ||
    Object.values(manifest.entries).some((path) => !hasAsset(path))
  ) {
    throw new Error('Missing creative plugin entry');
  }
  return { expanded, packed };
}

export async function packCreative(
  root: string,
  manifest: CreativeManifest,
  target: string,
  checkManifest?: (manifest: CreativeManifest) => void,
) {
  if (manifest.entries?.agentTools !== undefined) {
    const catalog = await readFile(join(root, manifest.entries.agentTools), 'utf8').catch(() => undefined);
    if (catalog === undefined || !isCreativeAgentToolCatalog(JSON.parse(catalog)))
      throw new Error('Invalid Agent tool catalog');
  }
  const files: Asset[] = [];
  const payload: Buffer[] = [];
  async function visit(prefix: string) {
    for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
      const path = prefix + entry.name;
      if (entry.isSymbolicLink()) throw new Error(`Link not allowed: ${path}`);
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory()) await visit(`${path}/`);
      else {
        if (!entry.isFile()) throw new Error(`Not a file: ${path}`);
        const data = await readFile(join(root, path));
        const compressed = gzipSync(data);
        files.push({
          path,
          bytes: data.length,
          packed: compressed.length,
          sha256: createHash('sha256').update(data).digest('hex'),
        });
        payload.push(compressed);
      }
    }
  }
  await visit('');
  const sizes = validate({ manifest, files });
  checkManifest?.(manifest);
  const index = Buffer.from(JSON.stringify({ manifest, files }));
  if (index.length > mib) throw new Error('Index too large');
  const header = Buffer.alloc(headerSize);
  header.write('SLC2');
  header.writeUInt32BE(index.length, 4);
  createHash('sha512').update(index).digest().copy(header, 8);
  await pipeline([header, index, ...payload], createWriteStream(target, { flags: 'wx' }));
  return { ...sizes, count: files.length };
}

async function readIndex(handle: FileHandle, receipt = false) {
  const header = Buffer.alloc(headerSize);
  if (
    (await handle.read(header, 0, headerSize, 0)).bytesRead !== headerSize ||
    !['SLC1', 'SLC2'].includes(header.toString('latin1', 0, 4)) ||
    header.readUInt32BE(4) > mib
  )
    throw new Error('Invalid archive header');
  const data = Buffer.alloc(header.readUInt32BE(4));
  if (
    (await handle.read(data, 0, data.length, headerSize)).bytesRead !== data.length ||
    (header.toString('latin1', 0, 4) === 'SLC2' &&
      !createHash('sha512').update(data).digest().equals(header.subarray(8)))
  )
    throw new Error('Invalid creative plugin checksum');
  const index: Index = JSON.parse(data.toString());
  const sizes = validate(index);
  const offset = headerSize + data.length;
  if ((await handle.stat()).size !== offset + (receipt ? 0 : sizes.packed)) throw new Error('Incorrect archive size');
  return {
    ...index,
    ...sizes,
    offset,
    proof: Buffer.concat([header, data]),
    digest: createHash('sha256').update(data).digest('hex'),
  };
}

export async function installedCreative(directory: string) {
  const handle = await open(join(directory, '.receipt'), 'r');
  try {
    return await readIndex(handle, true);
  } finally {
    await handle.close();
  }
}

export async function inspectCreative(path: string) {
  const handle = await open(path, 'r');
  try {
    return await readIndex(handle);
  } finally {
    await handle.close();
  }
}

async function* readAsset(handle: FileHandle, offset: number, length: number) {
  while (length > 0) {
    const buffer = Buffer.allocUnsafe(Math.min(length, 64 * 1024));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
    if (!bytesRead) throw new Error('Truncated creative asset');
    yield buffer.subarray(0, bytesRead);
    offset += bytesRead;
    length -= bytesRead;
  }
}

export async function stageCreative(path: string, root: string, digest: string, signal?: AbortSignal) {
  const handle = await open(path, 'r');
  let stage: string | undefined;
  try {
    const index = await readIndex(handle);
    if (index.digest !== digest) throw new Error('Package changed after confirmation');
    await mkdir(root, { recursive: true });
    stage = await mkdtemp(join(root, '.stage-'));
    let start = index.offset;
    for (const file of index.files) {
      signal?.throwIfAborted();
      const output = join(stage, file.path);
      await mkdir(dirname(output), { recursive: true });
      const hash = createHash('sha256');
      let remaining = file.bytes;
      const meter = new Transform({
        transform(chunk, _encoding, done) {
          remaining -= chunk.length;
          if (remaining < 0) return done(new Error('Asset exceeds declared size'));
          hash.update(chunk);
          done(null, chunk);
        },
      });
      await pipeline(
        readAsset(handle, start, file.packed),
        createGunzip(),
        meter,
        createWriteStream(output, { flags: 'wx' }),
        { signal },
      );
      if (remaining || hash.digest('hex') !== file.sha256) throw new Error(`Damaged asset: ${file.path}`);
      start += file.packed;
    }
    await writeFile(join(stage, '.receipt'), index.proof, { flag: 'wx' });
    return { stage, index };
  } catch (error) {
    if (stage) await rm(stage, { recursive: true, force: true });
    throw error;
  } finally {
    await handle.close();
  }
}
