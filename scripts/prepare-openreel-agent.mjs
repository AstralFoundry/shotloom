import { build } from 'esbuild';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, rm, mkdir, readdir, access, lstat, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const root = resolve(import.meta.dirname, '..');
const vendor = join(root, 'creative-plugins/editor/src');

export function runOpenReelPnpm(args, env = {}) {
  const version = JSON.parse(readFileSync(join(vendor, 'package.json'), 'utf8')).packageManager.split('@')[1];
  // npx respects the vendored pin without relying on the runner's Corepack trust store.
  const command = process.env.SHOTLOOM_PNPM || 'npx';
  const prefix = process.env.SHOTLOOM_PNPM ? [] : ['--yes', `pnpm@${version}`];
  const result = spawnSync(command, [...prefix, ...args], {
    cwd: vendor,
    shell: process.platform === 'win32',
    stdio: 'inherit',
    env: { ...process.env, OPENREEL_DESKTOP: '1', ...env },
  });
  if (result.status !== 0) throw new Error(`OpenReel pnpm ${args.join(' ')} failed (${result.status})`);
}

async function workspaceManifests(directory) {
  const manifests = [join(directory, 'package.json')];
  for (const group of ['apps', 'packages']) {
    for (const entry of await readdir(join(directory, group), { withFileTypes: true }).catch(() => [])) {
      if (!entry.isDirectory()) continue;
      const file = join(directory, group, entry.name, 'package.json');
      if (
        await access(file).then(
          () => true,
          () => false,
        )
      )
        manifests.push(file);
    }
  }
  return manifests.sort();
}

async function installedDependency(directory, name) {
  // pnpm links dependencies beside each workspace package. A root node_modules
  // link alone does not provide those links in a separate Git worktree.
  for (let parent = directory; ; parent = dirname(parent)) {
    if (
      await access(join(parent, 'node_modules', name, 'package.json')).then(
        () => true,
        () => false,
      )
    )
      return true;
    if (parent === dirname(parent)) return false;
  }
}

export async function ensureOpenReelDependencies({
  directory = vendor,
  install = () => runOpenReelPnpm(['install', '--frozen-lockfile']),
} = {}) {
  const manifests = await workspaceManifests(directory);
  const hash = createHash('sha256').update(`${process.platform}:${process.arch}:${process.version}`);
  for (const file of [...manifests, join(directory, 'pnpm-lock.yaml'), join(directory, 'pnpm-workspace.yaml')]) {
    hash.update(file.slice(directory.length));
    hash.update(await readFile(file));
  }
  const key = hash.digest('hex');
  const modules = join(directory, 'node_modules');
  const stamp = join(modules, '.shotloom-dependencies');
  const missingDependencies = async () => {
    const missing = [];
    for (const file of manifests) {
      const pkg = JSON.parse(await readFile(file, 'utf8'));
      for (const name of Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })) {
        if (!(await installedDependency(dirname(file), name))) missing.push(`${pkg.name || file}: ${name}`);
      }
    }
    return missing;
  };
  const missing = await missingDependencies();
  if ((await readFile(stamp, 'utf8').catch(() => '')) === key && !missing.length) return;
  if (missing.length) console.log(`[openreel] Repairing missing workspace dependencies: ${missing.join(', ')}`);
  // Detach only this checkout's symlink; never purge another checkout's modules.
  if (
    await lstat(modules).then(
      (stat) => stat.isSymbolicLink(),
      () => false,
    )
  )
    await unlink(modules);
  await install();
  const unresolved = await missingDependencies();
  if (unresolved.length)
    throw new Error(`OpenReel dependencies are still missing after install: ${unresolved.join(', ')}`);
  await mkdir(modules, { recursive: true });
  await writeFile(stamp, key);
}

// Catalog shipped with the editor plugin. The host only knows the generic Agent
// tool boundaries; each plugin owns its product tools, native tool discovery and
// desktop-only policy as data next to its other entries.
export function buildEditorAgentTools(tools, policy, coreNames) {
  const core = new Set(coreNames);
  const desktopOnly = new Set(policy.desktopProjectTools);
  const emptySchema = { type: 'object', properties: {}, additionalProperties: false };
  const product = [
    {
      id: 'video_project_media',
      agent: 'editor-primary',
      method: 'video_project_media',
      transport: 'session',
      title: '列出可导入剪辑的媒体',
      titleKey: 'tool.title.video_project_media',
      description:
        '列出可导入当前剪辑工程的项目素材与画布节点产物。返回的 id 可直接传给 video_project_import_media 的 assetId；alreadyAdded 表示该产物已在工程媒体库内。不修改任何内容。',
      icon: 'film',
      inputSchema: emptySchema,
      effect: 'read',
      capabilities: ['media.candidates'],
    },
    {
      id: 'video_project_get',
      agent: 'editor-primary',
      method: 'video_project_get',
      transport: 'session',
      title: '读取剪辑项目',
      titleKey: 'tool.title.video_project_get',
      description:
        '读取当前 OpenReel 工程的真实设置、媒体、轨道、片段、文字/图形、播放头、选择与撤销状态。所有 id 都是 OpenReel 原生 id；修改前必须先用它定位目标。',
      icon: 'search',
      inputSchema: emptySchema,
      effect: 'read',
    },
    {
      id: 'video_project_action_catalog',
      agent: 'editor-primary',
      method: 'video_project_action_catalog',
      transport: 'session',
      title: '读取剪辑动作目录',
      titleKey: 'tool.title.video_project_action_catalog',
      description:
        '返回当前 OpenReel 允许 Agent 调用的全部剪辑动作、中文说明和参数提示。先读目录，再用 video_project_actions 提交。',
      icon: 'list-bullet',
      inputSchema: emptySchema,
      effect: 'read',
    },
    {
      id: 'video_project_actions',
      agent: 'editor-primary',
      method: 'video_project_actions',
      transport: 'session',
      title: '执行剪辑动作',
      titleKey: 'tool.title.video_project_actions',
      description:
        '把 1–50 个 OpenReel 原生动作按顺序作为一次可撤销修改提交。先调用 video_project_get 获取真实 id，并调用 video_project_action_catalog 查看允许的动作与参数。validateOnly 只校验不写入。动作最终由 OpenReel 的 ActionExecutor 校验；失败时整批不提交。',
      icon: 'scissors',
      effect: 'project_write',
      activity: 'editor',
      readOnlyWhen: { input: 'validateOnly', equals: true },
      inputSchema: {
        type: 'object',
        required: ['description', 'actions'],
        properties: {
          description: { type: 'string' },
          validateOnly: { type: 'boolean' },
          actions: {
            type: 'array',
            minItems: 1,
            maxItems: 50,
            items: {
              type: 'object',
              required: ['type'],
              properties: { type: { type: 'string' }, params: { type: 'object' } },
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    },
    {
      id: 'video_project_import_media',
      agent: 'editor-primary',
      method: 'video_project_import_media',
      transport: 'session',
      title: '导入素材到剪辑工程',
      titleKey: 'tool.title.video_project_import_media',
      description:
        '把 video_project_media 返回的 assetId 导入当前剪辑工程，返回 OpenReel mediaId；随后用 video_project_actions 的 clip/add 把 mediaId 放到目标轨道。与剪辑台"添加媒体"走同一个解析与导入入口，不要凭文件名或路径猜来源。',
      icon: 'upload',
      effect: 'project_write',
      activity: 'editor',
      capabilities: ['media.payload'],
      inputSchema: {
        type: 'object',
        required: ['assetId'],
        properties: { assetId: { type: 'string' } },
        additionalProperties: false,
      },
    },
    {
      id: 'video_project_view',
      agent: 'editor-primary',
      method: 'video_project_view',
      transport: 'session',
      title: '定位剪辑播放头',
      titleKey: 'tool.title.video_project_view',
      description: '将播放头定位到指定项目时间（秒），便于用户预览和核验；不修改剪辑项目。',
      icon: 'image',
      effect: 'read',
      inputSchema: {
        type: 'object',
        required: ['timeSec'],
        properties: { timeSec: { type: 'number' } },
        additionalProperties: false,
      },
    },
    {
      id: 'video_project_diagnostics',
      agent: 'editor-primary',
      method: 'video_project_diagnostics',
      transport: 'session',
      title: '检查剪辑时间线',
      titleKey: 'tool.title.video_project_diagnostics',
      description: '核验时间线上每条轨道的空隙、重叠和缺失素材。修改剪辑后调用，依据真实项目状态判断是否达到用户要求。',
      icon: 'warning',
      inputSchema: emptySchema,
      effect: 'read',
    },
    {
      id: 'video_project_frame',
      agent: 'editor-primary',
      method: 'video_project_frame',
      transport: 'session',
      title: '查看剪辑素材帧',
      titleKey: 'tool.title.video_project_frame',
      description:
        '按真实片段 ID 和该片段内的项目时间读取源视频帧，作为画面内容与剪点判断的证据。返回图片附件；只代表源素材，不包含文字、特效、叠层或转场的合成结果。',
      icon: 'camera',
      effect: 'read',
      requiresDesktopProject: true,
      capabilities: ['media.frame'],
      inputSchema: {
        type: 'object',
        required: ['clipId', 'timeSec'],
        properties: { clipId: { type: 'string' }, timeSec: { type: 'number' } },
        additionalProperties: false,
      },
    },
    {
      id: 'video_project_export',
      agent: 'editor-primary',
      method: 'video_project_export',
      transport: 'session',
      title: '导出剪辑成片',
      titleKey: 'tool.title.video_project_export',
      description:
        '仅在用户明确要求导出时调用。调用 OpenReel 渲染 MP4 并写入当前项目素材，同时在画布创建视频节点；只有返回真实 filePath 才可报告导出成功。',
      icon: 'download',
      effect: 'project_write',
      activity: 'editor',
      timeoutMs: 0,
      requiresDesktopProject: true,
      capabilities: ['node.export'],
      inputSchema: emptySchema,
    },
    {
      id: 'video_project_history',
      agent: 'editor-primary',
      method: 'video_project_history',
      transport: 'session',
      title: '剪辑撤销与重做',
      titleKey: 'tool.title.video_project_history',
      description: '对当前剪辑项目执行一次撤销或重做。每个 video_project_actions 批次是一条历史记录。',
      icon: 'clock',
      effect: 'project_write',
      activity: 'editor',
      inputSchema: {
        type: 'object',
        required: ['action'],
        properties: { action: { type: 'string', enum: ['undo', 'redo'] } },
        additionalProperties: false,
      },
    },
    {
      id: 'editor_find_tools',
      agent: 'editor-primary',
      method: 'editor_find_tools',
      transport: 'session',
      title: '检索原生剪辑工具',
      titleKey: 'tool.title.editor_find_tools',
      description:
        '在原生 OpenReel 工具目录中按关键词检索不在当前上下文里的专用工具（Motion 合成、Creation 三维场景、调色、变速曲线、多机位等），匹配到的工具会在本次会话内解锁并可立即调用。用能力或对象命名，例如 "motion composition"、"creation material"、"color correction"、"multicam"。返回为空表示当前接入目录没有该能力，不要凭历史记忆假定存在其他工具。',
      icon: 'search',
      effect: 'read',
      activity: 'editor',
      unlocksTools: true,
      inputSchema: {
        type: 'object',
        required: ['query'],
        properties: {
          query: { type: 'string' },
          limit: { type: 'integer', minimum: 1, maximum: 40 },
        },
        additionalProperties: false,
      },
    },
  ];
  const native = tools
    .filter((tool) => !Object.hasOwn(policy.excludedTools, tool.name))
    .map((tool) => {
      const savesModelFile = tool.name === 'export_creation_scene_gltf';
      return {
        id: `openreel_${tool.name}`,
        agent: 'editor-primary',
        method: tool.name,
        transport: 'session',
        title: tool.title,
        titleKey: `tool.openreel.${tool.name}`,
        description:
          tool.description +
          (['bake_creation_asset', 'export_creation_scene_gltf'].includes(tool.name)
            ? ' Shotloom only delivers supported generated geometry; model/text3d placeholder meshes are rejected.'
            : ''),
        inputSchema: tool.inputSchema,
        effect: tool.readOnly && !savesModelFile ? 'read' : 'project_write',
        activity: 'editor',
        approvalRequired: tool.destructive || tool.expensive,
        timeoutMs: tool.expensive ? 0 : 120000,
        ...(savesModelFile ? { readOnlyWhen: { input: 'includeGltf', equals: false } } : {}),
        ...(desktopOnly.has(tool.name) ? { requiresDesktopProject: true } : {}),
        ...(core.has(tool.name) ? {} : { locked: true }),
      };
    });
  return { tools: [...product, ...native] };
}

// Generate from the executable native registry, including its real schemas.
// This bundle never imports OpenReel's Agent loop or LLM transport.
export async function prepareOpenReelAgent() {
  await ensureOpenReelDependencies();
  const temp = await mkdtemp(join(tmpdir(), 'shotloom-openreel-tools-'));
  try {
    const outfile = join(temp, 'registry.mjs');
    await build({
      stdin: {
        contents: `export { toolDefs } from './creative-plugins/editor/src/packages/agent/src/registry.ts'; export { buildSystemPrompt } from './creative-plugins/editor/src/packages/agent/src/system-prompt.ts';`,
        resolveDir: root,
      },
      bundle: true,
      platform: 'node',
      format: 'esm',
      outfile,
      logLevel: 'error',
    });
    const { toolDefs, buildSystemPrompt } = await import(pathToFileURL(outfile).href);
    const tools = toolDefs();
    if (new Set(tools.map((tool) => tool.name)).size !== tools.length) throw new Error('Duplicate OpenReel tool');
    const writeChanged = async (file, text) => {
      if ((await readFile(file, 'utf8').catch(() => '')) !== text) await writeFile(file, text);
    };
    const policy = JSON.parse(await readFile(join(root, 'creative-plugins/editor/agent-policy.json'), 'utf8'));
    const excluded = Object.keys(policy.excludedTools);
    for (const name of [...excluded, ...policy.desktopProjectTools]) {
      if (!tools.some((tool) => tool.name === name)) throw new Error(`Unknown OpenReel policy tool: ${name}`);
    }
    const coreNames = JSON.parse(await readFile(join(root, 'creative-plugins/editor/agent-core.json'), 'utf8'));
    if (new Set(coreNames).size !== coreNames.length) throw new Error('Duplicate OpenReel core tool');
    for (const name of coreNames) {
      if (!tools.some((tool) => tool.name === name)) throw new Error(`Unknown OpenReel core tool: ${name}`);
      if (Object.hasOwn(policy.excludedTools, name)) throw new Error(`Excluded OpenReel core tool: ${name}`);
    }
    const agentTools = buildEditorAgentTools(tools, policy, coreNames);
    await writeChanged(
      join(root, 'creative-plugins/editor/ui/agent-tools.json'),
      JSON.stringify(agentTools, null, 2) + '\n',
    );
    let guidance = buildSystemPrompt(
      {
        getProject() {
          throw new Error('Read real state through tools');
        },
      },
      [],
    );
    guidance = guidance.split('\nCurrent editor state:')[0];
    // Drop upstream workflow instructions for tools the product cannot execute.
    guidance = guidance
      .split('\n')
      .filter((line) => !excluded.some((name) => line.includes(name)))
      .join('\n');
    // Prefix only names in the native registry; preserve the upstream guidance.
    guidance = guidance.replace(/\b[a-z][a-z0-9_]*\b/g, (name) =>
      tools.some((tool) => tool.name === name) ? `openreel_${name}` : name,
    );
    await writeChanged(
      join(root, 'renderer/src/agent/content/prompts/openreel-editor-reference.md'),
      '# OpenReel native editing reference\n\nGenerated by scripts/prepare-openreel-agent.mjs from the vendored official system prompt and product support policy. Shotloom binding, permissions and Harness contracts take precedence. All native tools use the openreel_ prefix. Only tools in the current request are available; do not infer optional backend support from upstream documentation or previous sessions.\n\n' +
        guidance.trimEnd() +
        '\n',
    );
    return tools;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  console.log(`Prepared ${(await prepareOpenReelAgent()).length} OpenReel tools`);
}
