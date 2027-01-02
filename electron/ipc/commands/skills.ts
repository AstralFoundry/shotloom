import { defineCommand } from '../registry';
import { appDataDir } from '../../core/paths';
import { runSkillScript, type SkillScriptRunInput } from '../../core/skillScripts';
import { join } from 'node:path';

/** 技能脚本运行：独立临时目录 + 最小环境变量；校验与执行都在主进程完成。 */
defineCommand('skills_run_script', (args) =>
  runSkillScript(args as unknown as SkillScriptRunInput, { rootDir: join(appDataDir(), 'tmp') }),
);
