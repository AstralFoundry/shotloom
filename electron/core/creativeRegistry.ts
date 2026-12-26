import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { installedCreative, stageCreative } from './creativeArchive.ts';
import { satisfies } from 'semver';
import { missingCreativeCapabilities } from '../../shared/creativeCapabilities.ts';

type Index = Awaited<ReturnType<typeof installedCreative>>;
type Version = { directory: string; index: Index };
type RecordState = { active: Version; previous: Version | undefined; enabled: boolean };
type Pointer = { active: string; previous: string | undefined; enabled: boolean };

async function readAsset(version: Version, path: string) {
  const asset = version.index.files.find((file) => file.path === path);
  if (!asset) throw new Error('Unknown plugin asset');
  const data = await readFile(join(version.directory, asset.path));
  if (data.length !== asset.bytes || createHash('sha256').update(data).digest('hex') !== asset.sha256) {
    throw new Error(`Plugin asset integrity failure: ${path}`);
  }
  return data;
}

export class CreativeRegistry {
  private records = new Map<string, RecordState>();
  private leases = new Map<string, number>();
  private changes = Promise.resolve();
  private root: string;

  private readonly hostVersion: string | undefined;

  constructor(root: string, hostVersion?: string) {
    this.root = root;
    this.hostVersion = hostVersion;
  }

  assertCompatible({ manifest }: Pick<Index, 'manifest'>) {
    const missing = missingCreativeCapabilities(manifest);
    if (missing.length) throw new Error(`${manifest.id} requires unavailable capabilities: ${missing.join(', ')}`);
    const range = manifest.shotloom;
    if (range === undefined) return;
    if (
      !this.hostVersion ||
      typeof range !== 'string' ||
      !range.trim() ||
      !satisfies(this.hostVersion, range.replaceAll(',', ' '), { includePrerelease: true })
    ) {
      throw new Error(`${manifest.id} requires Shotloom ${range}; current: ${this.hostVersion ?? 'unknown'}`);
    }
  }

  private serialize<Result>(operation: () => Promise<Result>) {
    const result = this.changes.then(operation);
    this.changes = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  async restore() {
    await mkdir(this.root, { recursive: true });
    const failures: string[] = [];
    for (const name of await readdir(this.root)) {
      if (name.startsWith('.stage-') || name.endsWith('.tmp')) {
        await rm(join(this.root, name), { recursive: true, force: true });
        continue;
      }
      if (!/^[a-z][a-z0-9-]{0,63}\.[a-z][a-z0-9-]{0,63}\.json$/.test(name)) continue;
      const id = name.slice(0, -5);
      const load = async (digest: string) => {
        if (!/^[a-f0-9]{64}$/.test(digest)) throw new Error('Invalid plugin pointer');
        const directory = join(this.root, digest);
        const index = await installedCreative(directory);
        this.assertCompatible(index);
        if (index.digest !== digest || index.manifest.id !== id) throw new Error('Plugin identity mismatch');
        return { directory, index };
      };
      try {
        const pointer: Pointer = JSON.parse(await readFile(join(this.root, name), 'utf8'));
        const previous = pointer.previous ? await load(pointer.previous).catch(() => undefined) : undefined;
        const active = await load(pointer.active).catch(() => previous);
        if (!active) throw new Error('Missing plugin');
        this.records.set(id, {
          active,
          previous: previous === active ? undefined : previous,
          enabled: pointer.enabled === true,
        });
      } catch {
        failures.push(id);
      }
    }
    return failures;
  }

  list() {
    return [...this.records.values()].map(({ active, previous, enabled }) => ({
      manifest: structuredClone(active.index.manifest),
      digest: active.index.digest,
      enabled,
      previousVersion: previous?.index.manifest.version,
      bytes: active.index.expanded,
    }));
  }

  private switching = new Set<string>();

  acquire(id: string, digest: string) {
    const record = this.records.get(id);
    if (!record?.enabled || record.active.index.digest !== digest || this.switching.has(id))
      throw new Error('Plugin unavailable');
    this.leases.set(id, (this.leases.get(id) ?? 0) + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (this.leases.get(id) ?? 1) - 1;
      if (count) this.leases.set(id, count);
      else this.leases.delete(id);
    };
  }

  async asset(id: string, digest: string, path: string) {
    const release = this.acquire(id, digest);
    try {
      return await readAsset(this.records.get(id)!.active, path);
    } finally {
      release();
    }
  }

  private async commit(id: string, next?: RecordState) {
    if (this.leases.has(id)) throw new Error('Plugin in use; retry when the task finishes');
    this.switching.add(id);
    const target = join(this.root, `${id}.json`);
    const temporary = `${target}.${randomUUID()}.tmp`;
    const old = this.records.get(id);
    try {
      if (next) {
        const pointer: Pointer = {
          active: next.active.index.digest,
          previous: next.previous?.index.digest,
          enabled: next.enabled,
        };
        await writeFile(temporary, JSON.stringify(pointer), { flag: 'wx', flush: true });
        await rename(temporary, target);
        this.records.set(id, next);
      } else {
        await rm(target);
        this.records.delete(id);
      }
      for (const version of [old?.active, old?.previous]) {
        if (
          version &&
          version.directory !== next?.active.directory &&
          version.directory !== next?.previous?.directory
        ) {
          await rm(version.directory, { recursive: true, force: true }).catch(() => {});
        }
      }
    } finally {
      this.switching.delete(id);
      await rm(temporary, { force: true }).catch(() => {});
    }
    return this.list();
  }

  install(path: string, digest: string, signal?: AbortSignal) {
    return this.serialize(async () => {
      const { stage, index } = await stageCreative(path, this.root, digest, signal);
      const id = index.manifest.id;
      const directory = join(this.root, digest);
      const current = this.records.get(id);
      let moved = false;
      try {
        this.assertCompatible(index);
        if (current?.active.index.digest === digest) return this.list();
        if (current?.previous?.index.digest === digest) {
          return await this.swap(id, current);
        }
        signal?.throwIfAborted();
        await rm(directory, { recursive: true, force: true });
        await rename(stage, directory);
        moved = true;
        const active = { directory, index };
        for (const entry of Object.values(index.manifest.entries)) await readAsset(active, entry);
        signal?.throwIfAborted();
        return await this.commit(id, { active, previous: current?.active, enabled: current?.enabled ?? true });
      } catch (error) {
        if (moved) await rm(directory, { recursive: true, force: true });
        throw error;
      } finally {
        if (!moved) await rm(stage, { recursive: true, force: true });
      }
    });
  }

  private async swap(id: string, current: RecordState) {
    if (!current.previous) throw new Error('No previous version');
    this.assertCompatible(current.previous.index);
    for (const file of current.previous.index.files) await readAsset(current.previous, file.path);
    return this.commit(id, { ...current, active: current.previous, previous: current.active });
  }

  change(id: string, action: 'enable' | 'disable' | 'rollback' | 'uninstall') {
    return this.serialize(async () => {
      const current = this.records.get(id);
      if (!current) throw new Error('Plugin not installed');
      if (action === 'rollback') return this.swap(id, current);
      if (action === 'uninstall') return this.commit(id);
      if (action !== 'enable' && action !== 'disable') throw new Error('Unknown action');
      return this.commit(id, { ...current, enabled: action === 'enable' });
    });
  }
}
