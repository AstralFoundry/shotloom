import { formatToolCount } from '@/utils/format';
import { t } from '@/i18n/index';
import { skillsStore, upsertSkill } from '@/store/skillsStore';
import { recipesStore } from '@/store/recipesStore';
import { store as projectStore } from '@/store/projectStore';
import { filterAssetLibrary } from '@/store/assetStore';
import { getAvailableAgentModelCatalog } from '@/store/settingsStore';
import { registerAgentTool } from '../core/toolRegistry';
import type { JsonObject } from '../core/types';
import { compactAgentModelCatalog } from '@/utils/agentModelCatalog.ts';
import { isPathInsideAssetRoot, projectAssetRoot } from '@/utils/assetPaths';
import { assetCategories } from '@/domain/asset/assetCategories';
import { assertAgentProject } from '@/services/agentProjectIdentity';
import { agentDefinition, AGENT_IDS } from '../agents/definitions.ts';
import { selectAgentSkills } from '../core/visibility.ts';
import { desktopApi } from '@/services/desktopApi';
import {
  SKILL_SCRIPT_DEFAULT_TIMEOUT_MS,
  SKILL_SCRIPT_MAX_ARGS,
  SKILL_SCRIPT_MAX_TIMEOUT_MS,
  SKILL_SCRIPT_MIN_TIMEOUT_MS,
  byteLength,
  clampSkillScriptTimeout,
  normalizeSkillScriptPath,
  skillScriptRunner,
  validateSkillScriptRunLimits,
} from '../../../../shared/skillScripts.ts';

// 素材分类的 id 与别名都可以作为查询条件：界面写 id，别名沿用素材库既有的归属口径。
const assetCategoryChoices = assetCategories.flatMap((category) => [category.id, ...(category.aliases || [])]);

export interface StoredSkill {
  id: string;
  name?: string;
  description?: string;
  instructions?: string;
  category?: string;
  version?: number;
  metadata?: Record<string, unknown>;
  contracts?: string[];
  workflow?: string;
  enabled?: boolean;
  builtIn?: boolean;
  agentIds?: string[];
  scripts?: Array<{ path: string; content: string }>;
  autoRunScripts?: boolean;
}

interface StoredRecipe {
  id: string;
  name?: string;
  description?: string;
  generationType?: string;
  operationTypes?: string[];
  systemPrompt?: string;
  requiredElements?: string[];
  enabled?: boolean;
  builtIn?: boolean;
}

/**
 * 某个 Agent 可用的 Skill 列表。Skill 授予属于 Agent 定义的一部分，
 * 运行时请求、执行时的 Skill 事件和输入框选择器都必须走这里，
 * 不能各自再维护一份作用域判断。
 */
export function availableAgentSkills(agentId: string): StoredSkill[] {
  const enabled = (skillsStore.skills as StoredSkill[]).filter((skill) => skill.enabled !== false);
  return selectAgentSkills(agentDefinition(agentId), enabled);
}

function skillScriptSummary(skill: StoredSkill) {
  return (skill.scripts || []).map((script) => ({
    path: script.path,
    runner: skillScriptRunner(script.path),
    bytes: byteLength(script.content),
  }));
}

function skillForScript(input: JsonObject, context?: { agentId?: string }) {
  const skillId = String(input.skillId || '').trim();
  if (!skillId) return { skillId, skill: undefined as StoredSkill | undefined };
  const skills = context?.agentId ? availableAgentSkills(context.agentId) : (skillsStore.skills as StoredSkill[]);
  return { skillId, skill: skills.find((skill) => skill.id === skillId) };
}

function skillScriptApprovalRequired(input: JsonObject, context: { agentId?: string }) {
  return skillForScript(input, context).skill?.autoRunScripts !== true;
}

function skillScriptApprovalReason(input: JsonObject, context: { agentId?: string }) {
  const { skillId, skill } = skillForScript(input, context);
  const path = String(input.path || '');
  let runner = 'script';
  try {
    runner = skillScriptRunner(path);
  } catch {
    /* 非法路径由执行阶段返回结构化错误，确认原因保持原始输入。 */
  }
  const args = Array.isArray(input.args) ? input.args.length : 0;
  let timeoutMs = SKILL_SCRIPT_DEFAULT_TIMEOUT_MS;
  try {
    timeoutMs = clampSkillScriptTimeout(input.timeoutMs);
  } catch {
    /* 非法超时在确认阶段保持默认说明，执行阶段再返回错误。 */
  }
  const available = (skill?.scripts || [])
    .map((script) => script.path)
    .filter(Boolean)
    .join('、');
  return (
    `运行技能脚本：${skillId || '未知技能'}/${path || '未指定脚本'}（${runner}，参数 ${args} 个，超时 ${Math.round(timeoutMs / 1000)} 秒）。` +
    `脚本会在独立临时目录执行并在结束后清理，不继承模型密钥或工程凭据；产物写入 SHOTLOOM_OUTPUT_DIR。` +
    (available ? `该技能携带脚本：${available}。` : '')
  );
}

function availableRecipes(): StoredRecipe[] {
  return (recipesStore.recipes as StoredRecipe[]).filter((recipe) => recipe.enabled !== false);
}

export function registerCatalogTools(): void {
  registerAgentTool({
    id: 'inspect_skills',
    title: t('tool.title.inspect_skills'),
    icon: 'list',
    effect: 'read',
    description:
      '读取 Shotloom 技能库与角色分配；传 skillId 读取完整正文和 updatedAt。技能实际加载仍使用官方 skill 工具。',
    inputSchema: { type: 'object', properties: { skillId: { type: 'string' } }, additionalProperties: false },
    execute: (input) => ({
      skills: skillsStore.skills
        .filter((skill) => !input.skillId || skill.id === input.skillId)
        .map((skill) => ({
          id: skill.id,
          name: skill.name,
          description: skill.description,
          category: skill.category,
          agentIds: skill.agentIds || [],
          enabled: skill.enabled,
          builtIn: skill.builtIn === true,
          updatedAt: skill.updatedAt,
          scripts: skillScriptSummary(skill),
          ...(skill.autoRunScripts === true ? { autoRunScripts: true } : {}),
          ...(input.skillId ? { instructions: skill.instructions } : {}),
        })),
    }),
  });
  registerAgentTool({
    id: 'save_skill',
    title: t('tool.title.save_skill'),
    icon: 'file',
    effect: 'agent_state_write',
    activity: 'skill',
    approvalRequired: true,
    description:
      '审批后创建或更新 Shotloom 全局用户技能，供指定角色自动发现。新建 expectedUpdatedAt 留空；更新必须使用读取到的时间戳。内置技能不可覆盖，请另存新 ID。不授予任何工具或执行权限。',
    inputSchema: {
      type: 'object',
      required: ['id', 'name', 'description', 'instructions', 'agentIds'],
      properties: {
        id: { type: 'string' },
        name: { type: 'string' },
        description: { type: 'string' },
        instructions: { type: 'string' },
        category: { type: 'string' },
        expectedUpdatedAt: { type: 'string' },
        agentIds: { type: 'array', minItems: 1, items: { type: 'string', enum: [...AGENT_IDS] } },
        scripts: {
          type: 'array',
          description:
            '可选：随技能携带的脚本（scripts/ 或 script/ 下的 .js/.mjs/.cjs/.py/.sh/.bash），运行时仍需用户确认。',
          items: {
            type: 'object',
            required: ['path', 'content'],
            properties: { path: { type: 'string' }, content: { type: 'string' } },
            additionalProperties: false,
          },
        },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) => String(input.name),
    async execute(input) {
      const id = String(input.id).trim();
      const existing = skillsStore.skills.find((skill) => skill.id === id);
      if (existing?.builtIn)
        return { success: false, applied: false, code: 'BUILT_IN_SKILL', recovery: '请另存为新的用户技能 ID。' };
      if ((existing?.updatedAt || '') !== String(input.expectedUpdatedAt || ''))
        return {
          success: false,
          applied: false,
          code: 'SKILL_VERSION_CONFLICT',
          recovery: '请重新 inspect_skills 读取当前正文和 updatedAt，再合并修改。',
        };
      await upsertSkill({
        ...existing,
        ...input,
        id,
        enabled: existing?.enabled !== false,
        version: (existing?.version || 0) + 1,
      });
      const saved = skillsStore.skills.find((skill) => skill.id === id);
      if (!saved) throw new Error(t('tool.feedback.catalog.noSavedSkill'));
      return {
        success: true,
        applied: true,
        id: saved.id,
        name: saved.name,
        updatedAt: saved.updatedAt,
        agentIds: saved.agentIds,
        enabled: saved.enabled,
        scope: 'global',
        activation: 'pending',
        note: '技能已持久保存；官方会话目录刷新结果由 Tool Bridge 返回。',
      };
    },
  });
  registerAgentTool({
    id: 'skill_script_run',
    title: t('tool.title.skill_script_run'),
    icon: 'file',
    effect: 'agent_state_write',
    activity: 'skill',
    approvalRequired: true,
    resolveApprovalRequired: skillScriptApprovalRequired,
    approvalReason: skillScriptApprovalReason,
    description:
      '在用户确认后运行已启用技能自带的脚本（scripts/ 或 script/ 下的 .js/.mjs/.cjs/.py/.sh/.bash）。先用 inspect_skills 或已加载 SKILL.md 确认 skillId 与脚本路径；禁止用它运行任意代码或绕过审批。脚本在独立临时目录执行，结束后清理，不继承模型密钥或工程凭据；参数与标准输入合计不超过 64 KiB，单次默认 300 秒、最长 1800 秒，stdout/stderr 各保留 64 KiB。写到 SHOTLOOM_OUTPUT_DIR 的产物会尽量保存到当前工程素材目录。返回真实退出码与输出，不代表任务已成功交付。',
    inputSchema: {
      type: 'object',
      required: ['skillId', 'path'],
      properties: {
        skillId: { type: 'string' },
        path: { type: 'string' },
        args: { type: 'array', maxItems: SKILL_SCRIPT_MAX_ARGS, items: { type: 'string' } },
        stdin: { type: 'string' },
        timeoutMs: {
          type: 'integer',
          minimum: SKILL_SCRIPT_MIN_TIMEOUT_MS,
          maximum: SKILL_SCRIPT_MAX_TIMEOUT_MS,
        },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) => `${String(input.skillId || '')}/${String(input.path || '')}`,
    async execute(input, context) {
      const skillId = String(input.skillId || '').trim();
      const skill = availableAgentSkills(String(context.agentId || '')).find((item) => item.id === skillId);
      if (!skill) {
        return {
          success: false,
          applied: false,
          code: 'SKILL_NOT_AVAILABLE',
          error: `技能 ${skillId || '（空）'} 不存在、未启用或不属于当前 Agent`,
          recovery: '先用 inspect_skills 确认可用技能与脚本路径。',
        };
      }
      let scriptPath: string;
      try {
        scriptPath = normalizeSkillScriptPath(input.path);
      } catch (error) {
        return {
          success: false,
          applied: false,
          code: 'INVALID_SCRIPT_PATH',
          error: error instanceof Error ? error.message : String(error),
          recovery: '脚本路径只能位于 scripts/ 或 script/ 目录下。',
        };
      }
      const scripts = skill.scripts || [];
      const script = scripts.find((item) => item.path === scriptPath);
      if (!script) {
        return {
          success: false,
          applied: false,
          code: 'SKILL_SCRIPT_NOT_FOUND',
          error: `技能 ${skillId} 没有脚本 ${scriptPath}`,
          scripts: scripts.map((item) => item.path),
          recovery: '使用 inspect_skills 查看该技能携带的脚本路径。',
        };
      }
      let limits: { args: string[]; stdin: string; timeoutMs: number };
      try {
        limits = validateSkillScriptRunLimits({
          args: input.args,
          stdin: input.stdin,
          timeoutMs: input.timeoutMs,
        });
      } catch (error) {
        return {
          success: false,
          applied: false,
          code: 'INVALID_SCRIPT_REQUEST',
          error: error instanceof Error ? error.message : String(error),
          recovery: '调整参数、标准输入或超时时间后重试。',
        };
      }
      if (desktopApi.platform === 'browser') {
        return { success: false, applied: false, code: 'DESKTOP_REQUIRED', error: t('browser.unsupported.skills') };
      }
      try {
        const run = await desktopApi.skills.runScript({
          skillId,
          path: scriptPath,
          content: script.content,
          ...(limits.args.length ? { args: limits.args } : {}),
          ...(limits.stdin ? { stdin: limits.stdin } : {}),
          timeoutMs: limits.timeoutMs,
        });
        const outputFiles: Array<Record<string, unknown>> = [];
        for (const output of run.outputs || []) {
          let savedPath = '';
          if (output.base64 && projectStore.projectDir) {
            const dataUrl = `data:${output.mimeType || 'application/octet-stream'};base64,${output.base64}`;
            try {
              const saved = (await desktopApi.file.saveDataUrlToProject(
                dataUrl,
                String(output.name || 'skill-output')
                  .split('/')
                  .pop() || 'skill-output',
              )) as { path?: string } | null;
              savedPath = String(saved?.path || '');
            } catch {
              /* 归档失败保留输出元数据，不谎称已保存。 */
            }
          }
          outputFiles.push({
            name: output.name,
            size: output.size,
            ...(output.mimeType ? { mimeType: output.mimeType } : {}),
            ...(output.truncated ? { truncated: true } : {}),
            ...(savedPath ? { savedPath } : {}),
          });
        }
        return {
          success: run.success,
          applied: false,
          skillId,
          path: scriptPath,
          runner: run.runner,
          exitCode: run.exitCode,
          timedOut: run.timedOut,
          durationMs: run.durationMs,
          stdout: run.stdout,
          stderr: run.stderr,
          ...(run.stdoutTruncated ? { stdoutTruncated: true } : {}),
          ...(run.stderrTruncated ? { stderrTruncated: true } : {}),
          outputFiles,
          ...(run.error ? { error: run.error } : {}),
        };
      } catch (error) {
        return {
          success: false,
          applied: false,
          code: 'SCRIPT_RUN_FAILED',
          error: error instanceof Error ? error.message : String(error),
          recovery: '检查运行器是否安装、参数是否合法后再决定是否重试。',
        };
      }
    },
  });

  registerAgentTool({
    id: 'inspect_runtime_capabilities',
    icon: 'shield',
    title: t('tool.title.inspect_runtime_capabilities'),
    description: '读取本轮画布编排和节点执行能力。需要时可以重复读取；能力与用户意图冲突时不得静默降级。',
    effect: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    summarizeInput: () => t('tool.feedback.catalog.capabilities'),
    execute: (_input, context) => {
      const nodeExecution = context.capabilities.nodeExecution;
      return {
        canvas: { read: true, createNodes: true, configureNodes: true, connectNodes: true },
        nodeExecution,
        executionToolVisible: nodeExecution,
      };
    },
  });

  registerAgentTool({
    id: 'inspect_model_catalog',
    icon: 'package',
    title: t('tool.title.inspect_model_catalog'),
    description:
      '读取当前完整模型能力快照，包括节点类型、输入角色、模式和 config 参数 schema。需要刷新能力信息时可以重复读取。',
    effect: 'read',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    summarizeInput: () => t('tool.feedback.catalog.snapshot'),
    execute: () => {
      const types = getAvailableAgentModelCatalog() as unknown as JsonObject[];
      const catalog = compactAgentModelCatalog(types);
      const snapshotId = `catalog-${Date.now()}`;
      return {
        snapshotId,
        nodeContract: {
          prompt: '生成节点顶层字符串字段；唯一提示词真值',
          model: '生成节点顶层字符串字段；唯一模型真值',
          outputSpec:
            '跨模型输出意图：图片可用 aspectRatio/generationCount/quality；视频可用 aspectRatio/duration/resolution/generateAudio/quality；音频可用 duration/quality；文本留空',
          promptBudget:
            '每个 mode 的 outputConstraints.promptMaxChars 是该模型最终提示词字符上限（含运行时注入的参考清单与设定）；未声明时视频默认 8000、图片 4000、音频 2000。超限时用 canvas_video_prompt_draft 核对或精简，不能截断台词与时间码。',
          config: '只包含下列 mode.params 中的模型参数，不包含 prompt/model',
        },
        ...catalog,
      };
    },
  });

  registerAgentTool({
    id: 'list_recipes',
    icon: 'list',
    title: t('tool.title.list_recipes'),
    description:
      '按需查找已启用的提示词模板，可按生成类型或操作类型筛选。模板是可选参考，不要求先加载 Skill，也不是创建节点的前置条件。',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        generationType: { type: 'string', enum: ['image', 'video', 'audio', 'text'] },
        operationType: { type: 'string' },
      },
      additionalProperties: false,
    },
    execute: (input) => {
      return {
        recipes: availableRecipes()
          .filter((recipe) => !input.generationType || recipe.generationType === input.generationType)
          .filter(
            (recipe) => !input.operationType || (recipe.operationTypes || []).includes(String(input.operationType)),
          )
          .map((recipe) => ({
            id: recipe.id,
            name: recipe.name,
            description: recipe.description,
            generationType: recipe.generationType,
            operationTypes: recipe.operationTypes || [],
          })),
      };
    },
  });

  registerAgentTool({
    id: 'load_recipe',
    icon: 'file',
    title: t('tool.title.load_recipe'),
    description:
      '按需读取一个已启用的提示词模板，结合用户要求调整或组合其方法；可用 usageNote 记录用途。可以直接编写 prompt，无需加载模板。',
    effect: 'agent_state_write',
    activity: 'skill',
    inputSchema: {
      type: 'object',
      required: ['recipeId'],
      properties: {
        recipeId: { type: 'string' },
        usageNote: { type: 'string' },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) => String(input.recipeId),
    execute: (input, context) => {
      const usageNote = String(input.usageNote || '').trim();
      const recipe = availableRecipes().find((item) => item.id === input.recipeId);
      if (!recipe) throw new Error(t('tool.feedback.recipeMissing', { id: String(input.recipeId) }));
      context.emit({
        type: 'recipe_used',
        recipeId: String(recipe.id),
        name: String(recipe.name || recipe.id),
        generationType: String(recipe.generationType || 'text'),
        source: recipe.builtIn ? 'built-in' : 'user',
        usageNote,
      });
      return {
        id: recipe.id,
        name: recipe.name,
        generationType: recipe.generationType,
        operationTypes: recipe.operationTypes || [],
        instructions: recipe.systemPrompt || '',
        requiredElements: recipe.requiredElements || [],
      };
    },
  });

  registerAgentTool({
    id: 'inspect_assets',
    icon: 'box',
    title: t('tool.title.inspect_assets'),
    description:
      '读取项目素材库里已绑定真实文件的设定条目（角色、场景、道具、风格、分镜），返回可直接用于 place_asset_on_canvas 的 assetId、materialId 与名称。只读，不修改素材库，也不读取文件内容；库里的素材是用户既有资产，规划前应先读取以避免重复生成。',
    effect: 'read',
    inputSchema: {
      type: 'object',
      properties: {
        keyword: { type: 'string' },
        category: { type: 'string', enum: assetCategoryChoices },
        resourceType: { type: 'string', enum: ['image', 'video', 'audio', 'text', 'file'] },
      },
      additionalProperties: false,
    },
    summarizeInput: (input) => {
      const parts = [input.category, input.resourceType, input.keyword].filter(Boolean);
      return parts.length ? parts.map(String).join(' · ') : t('tool.feedback.catalog.allAssets');
    },
    execute: (input, context) => {
      assertAgentProject(context.projectKey, context.projectInstanceId, context.projectGeneration);
      const project = projectStore.project as Record<string, any>;
      const assets = (Array.isArray(project.assets) ? project.assets : []) as JsonObject[];
      const materials = new Map(
        (Array.isArray(project.materials) ? project.materials : []).map((item: any) => [String(item.id), item]),
      );
      const assetRoot = projectAssetRoot(project, projectStore.projectDir);
      const filters = {
        keyword: String(input.keyword || ''),
        category: String(input.category || ''),
        resourceType: String(input.resourceType || ''),
      };
      const categoryLabel = (categoryId: unknown) =>
        String(
          assetCategories.find(
            (category) => category.id === categoryId || category.aliases?.includes(String(categoryId)),
          )?.label ||
            categoryId ||
            '',
        );
      return {
        libraryTotal: filterAssetLibrary(assets as Record<string, any>[]).length,
        assets: filterAssetLibrary(assets as Record<string, any>[], filters).map((asset: Record<string, any>) => {
          const material = (materials.get(String(asset.materialId)) || {}) as Record<string, any>;
          const path = String(material.path || material.filePath || asset.path || asset.filePath || '');
          return {
            assetId: String(asset.id || ''),
            materialId: String(asset.materialId || ''),
            name: String(asset.name || material.name || ''),
            category: String(asset.category || ''),
            categoryLabel: categoryLabel(asset.category),
            resourceType: String(asset.resourceType || material.resourceType || ''),
            nodeType: String(asset.nodeType || material.nodeType || ''),
            code: String(asset.code || ''),
            phone: String(asset.phone || ''),
            tags: Array.isArray(asset.tags) ? asset.tags.map(String) : [],
            note: String(asset.note || material.note || ''),
            path,
            hasLocalFile: !!path && !/^(?:https?:|blob:|data:)/i.test(path),
            inProjectAssets: isPathInsideAssetRoot(path, assetRoot),
          };
        }),
      };
    },
    summarizeResult: (result: any) => {
      const assets = Array.isArray(result?.assets) ? result.assets : [];
      return {
        summary: assets.length ? formatToolCount('assets', assets.length) : t('tool.feedback.catalog.noAssets'),
      };
    },
  });
}
