import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createRendererEnv } from './helpers/rendererSsr.mjs';

const env = await createRendererEnv();
after(() => env.dispose());

test('素材稿按分镜行编译出连续时间码、逐字台词、参考标签与上镜承接', async () => {
  const { compileVideoPromptDraft, compileVideoPromptShotRecord, formatShotClock, videoPromptTimeline } =
    await env.load('domain/graph/VideoPromptDraft');
  const shots = [
    {
      shotNumber: 1,
      durationSeconds: 4,
      plot: '女主推门进入便利店',
      shotSize: '中景',
      camera: '固定机位',
      motion: '缓慢推近',
      imagePrompt: '雨夜便利店门口',
      videoPrompt: '女主推门，风铃晃动',
      dialogue: '有人吗？',
      sound: '雨声与风铃',
    },
    { shotNumber: 2, durationSeconds: 6, plot: '男主从货架后转身', dialogue: '你终于来了。' },
  ];
  const timeline = videoPromptTimeline(shots);
  assert.deepEqual(
    timeline.shots.map((entry) => [entry.shotNumber, entry.startSeconds, entry.endSeconds]),
    [
      [1, 0, 4],
      [2, 4, 10],
    ],
  );
  assert.equal(timeline.totalSeconds, 10);

  const draft = compileVideoPromptDraft({
    title: '雨夜便利店',
    aspectRatio: '9:16',
    shots,
    references: [
      { label: '@图片1', title: '女主', detail: 'reference' },
      { label: '@音频1', title: '女主音色', detail: 'referenceAudio' },
    ],
    previousEnding: compileVideoPromptShotRecord({
      shotNumber: 0,
      durationSeconds: 4,
      plot: '车停在门口',
      videoPrompt: '刹车停稳',
    }),
  });
  assert.match(draft, /^# 视频提示词素材稿：雨夜便利店/);
  assert.match(draft, /参数：10秒｜9:16｜2个镜头/);
  assert.match(draft, /@图片1：女主（reference）/);
  assert.match(draft, /@音频1：女主音色（referenceAudio）/);
  assert.match(draft, /【上镜段尾承接】[\s\S]*车停在门口/);
  assert.match(draft, /【00\.00—04\.00秒｜镜头 1｜4秒】/);
  assert.match(draft, /【04\.00—10\.00秒｜镜头 2｜6秒】/);
  assert.match(draft, /台词\/旁白（逐字保留，不得改写）：有人吗？/);
  assert.match(draft, /台词\/旁白（逐字保留，不得改写）：你终于来了。/);
  assert.match(draft, /【时长核对】镜头时间码从 0\.00 秒连续覆盖到 10\.00 秒/);
  assert.equal(formatShotClock(4), '04.00');
});

test('没有真实媒体输入时素材稿明确禁止写参考编号', async () => {
  const { compileVideoPromptDraft } = await env.load('domain/graph/VideoPromptDraft');
  const draft = compileVideoPromptDraft({ shots: [{ shotNumber: 1, durationSeconds: 5, plot: '空镜' }] });
  assert.match(draft, /没有真实媒体输入，正文不得写 @图片N/);
  assert.doesNotMatch(draft, /- @图片/);
});

test('字符预算只省略低优先级可选字段，保留时间码、台词与承接', async () => {
  const { compileVideoPromptDraft, compileVideoPromptDraftWithBudget, videoPromptDraftBudget } = await env.load(
    'domain/graph/VideoPromptDraft',
  );
  const input = {
    title: '预算',
    previousEnding: '上一镜结尾：女主停在门口',
    references: [{ label: '@图片1', title: '女主身份板' }],
    shots: [
      {
        shotNumber: 1,
        durationSeconds: 5,
        plot: '女主推门',
        shotSize: '中景',
        camera: '手持跟拍',
        motion: '轻微推近',
        imagePrompt: '起幅描述',
        videoPrompt: '推门进入并停下',
        dialogue: '别回头。',
        sound: '雨声',
        characters: '女主',
        negativePrompt: '不要换脸',
      },
    ],
  };
  const full = compileVideoPromptDraft(input);
  assert.equal(videoPromptDraftBudget(8000), 7200);
  assert.ok(videoPromptDraftBudget(0) === 0);
  const limit = full.length - 1;
  const budgeted = compileVideoPromptDraftWithBudget(input, limit);
  assert.ok(budgeted.chars <= limit, `${budgeted.chars} <= ${limit}`);
  assert.ok(budgeted.omitted.includes('避免'));
  // 省略到最低限度仍放不下时如实返回当前正文与已省略字段，不截断内容
  const tight = compileVideoPromptDraftWithBudget(input, 10);
  assert.ok(tight.chars > 10);
  assert.ok(tight.omitted.length >= budgeted.omitted.length);
  assert.match(budgeted.draft, /00\.00—05\.00 秒|00\.00—05\.00秒/);
  assert.match(budgeted.draft, /别回头。/);
  assert.match(budgeted.draft, /上一镜结尾：女主停在门口/);
  assert.match(budgeted.draft, /@图片1/);
  // 不超预算时原样返回
  const untouched = compileVideoPromptDraftWithBudget(input, full.length + 100);
  assert.equal(untouched.draft, full);
  assert.deepEqual(untouched.omitted, []);
});

test('校验报告代码围栏、外部占位符、引用越界、台词缺失和篇幅超限', async () => {
  const { validateVideoPrompt } = await env.load('domain/graph/VideoPromptDraft');
  const prompt = [
    '```text',
    '@图片3 作为主角，{{Image 1}} 作为场景。',
    '【00.00—04.00秒｜镜头 1｜4秒】',
    '画面：女主冲出门口。',
    '```',
  ].join('\n');
  const result = validateVideoPrompt({
    prompt,
    shots: [
      { shotNumber: 1, dialogue: '别回头' },
      { shotNumber: 2, dialogue: '快走' },
    ],
    referenceCounts: { image: 2 },
    durationSeconds: 6,
    maxChars: 40,
  });
  const codes = new Set(result.issues.map((issue) => issue.code));
  assert.equal(result.ok, false);
  assert.ok(codes.has('code_fence'));
  assert.ok(codes.has('external_placeholder'));
  assert.ok(codes.has('reference_out_of_range'));
  assert.ok(codes.has('dialogue_missing'));
  assert.ok(codes.has('timeline_end'));
  assert.ok(codes.has('over_budget'));
  assert.match(result.issues.find((issue) => issue.code === 'reference_out_of_range').message, /@图片3/);
  assert.match(result.issues.find((issue) => issue.code === 'dialogue_missing').message, /别回头/);
});

test('校验通过合法提示词并检查时间码连续覆盖', async () => {
  const { validateVideoPrompt } = await env.load('domain/graph/VideoPromptDraft');
  const prompt = [
    '# 雨夜便利店',
    '参数：10秒｜9:16｜2个镜头',
    '@图片1 = 女主：锁定脸型与服装，不继承站姿。',
    '【00.00—04.00秒｜镜头 1｜4秒｜推门】',
    '台词：女主：“有人吗？”',
    '【04.00—10.00秒｜镜头 2｜6秒｜转身】',
    '台词：男主：“你终于来了。”',
  ].join('\n');
  const ok = validateVideoPrompt({
    prompt,
    shots: [
      { shotNumber: 1, dialogue: '有人吗？' },
      { shotNumber: 2, dialogue: '你终于来了。' },
    ],
    referenceCounts: { image: 1 },
    durationSeconds: 10,
    maxChars: 5000,
  });
  assert.equal(ok.ok, true, ok.issues.map((issue) => issue.message).join('；'));

  const gap = validateVideoPrompt({
    prompt: '【00.00—04.00秒｜镜头 1｜4秒】\n【05.00—10.00秒｜镜头 2｜5秒】\n尾',
    durationSeconds: 10,
  });
  assert.ok(gap.issues.some((issue) => issue.code === 'timeline_gap'));
  const lateStart = validateVideoPrompt({ prompt: '【01.00—05.00秒｜镜头 1｜4秒】\n尾', durationSeconds: 5 });
  assert.ok(lateStart.issues.some((issue) => issue.code === 'timeline_start'));

  // 没有可识别时间码标题时不误报时间码问题
  const plain = validateVideoPrompt({ prompt: '一镜到底的固定画面。' });
  assert.equal(plain.ok, true);
});

test('精简指令包含上限与保留规则，清洗只去围栏和前缀', async () => {
  const { buildVideoCondenseInstruction, normalizeVideoPrompt, parseVideoCondenseResult } = await env.load(
    'domain/graph/VideoPromptDraft',
  );
  const instruction = buildVideoCondenseInstruction('原正文', 1000);
  assert.match(instruction.system, /只输出精简后的提示词正文/);
  assert.match(instruction.user, /上限为 1000 个字符/);
  assert.match(instruction.user, /逐字留在原镜头/);
  assert.match(instruction.user, /<prompt>\n原正文\n<\/prompt>/);
  assert.equal(normalizeVideoPrompt('```text\n第一行：正文\n```'), '正文');
  assert.equal(parseVideoCondenseResult('  ```\n精简后正文\n```  '), '精简后正文');
});

test('模型目录声明提示词上限并按类型提供默认预算', async () => {
  const catalog = await env.load('domain/catalog/ModelCatalog');
  const { DEFAULT_PROMPT_MAX_CHARS, defaultPromptMaxChars, catalogModelValidationErrors } = catalog;
  assert.equal(DEFAULT_PROMPT_MAX_CHARS.videoGeneration, 8000);
  assert.equal(defaultPromptMaxChars('videoGeneration'), 8000);
  assert.equal(defaultPromptMaxChars('imageGeneration'), 4000);
  assert.equal(defaultPromptMaxChars('audioGeneration'), 2000);
  assert.equal(defaultPromptMaxChars('textGeneration'), 0);

  const model = {
    id: 'example-video',
    name: 'Example Video',
    type: 'videoGeneration',
    provider: 'example',
    defaultMode: 'text-to-video',
    modes: [
      {
        id: 'text-to-video',
        endpoint: { method: 'POST', path: '/v1/video', scope: 'v1' },
        requestTemplate: { model: '{{model}}', prompt: '{{prompt}}' },
        inputConstraints: {},
        outputConstraints: { durations: [5], defaultDuration: 5, promptMaxChars: 3000 },
        params: [],
        resultUrlPath: 'data.url',
      },
    ],
  };
  const errors = catalogModelValidationErrors(model, { requireProvider: true });
  assert.equal(
    errors.some((message) => /promptMaxChars/.test(message)),
    false,
    errors.join('\n'),
  );
  const bad = catalogModelValidationErrors(
    {
      ...model,
      modes: [{ ...model.modes[0], outputConstraints: { promptMaxChars: 0 } }],
    },
    { requireProvider: true },
  );
  assert.ok(bad.some((message) => /promptMaxChars/.test(message)));

  const contract = catalog.buildRuntimeContractForModel(model, 'text-to-video');
  assert.equal(contract.outputConstraints.promptMaxChars, 3000);
  assert.equal(contract.promptMaxChars, 3000);
  assert.equal(contract.outputConstraints.durations[0], 5);
});

test('超长视频提示词最多自动精简两次，保留台词与时间码后通过校验', async () => {
  const svcEnv = await createRendererEnv({ includeStarrouter: true, storage: new Map(), withWindow: true });
  try {
    const { desktopApi } = await svcEnv.load('services/desktopApi');
    const { settingsStore } = await svcEnv.load('store/settingsStore');
    const { condenseVideoPrompt } = await svcEnv.load('services/videoPromptCondenseService');
    const { validateVideoPrompt } = await svcEnv.load('domain/graph/VideoPromptDraft');
    settingsStore.agentPreferredTextModel = 'starrouter-deepseek-flash';
    settingsStore.providerConfigs.starrouter = { apiKey: 'fixture-key', baseUrl: 'https://starrouter.io/v1' };
    const original = desktopApi.model.chatCompletion;
    let calls = 0;
    const longPrompt = ['【00.00—04.00秒｜镜头 1｜4秒】', '台词：女主：“别回头。”', '重复的画风描述。'.repeat(30)].join(
      '\n',
    );
    desktopApi.model.chatCompletion = async (body) => {
      calls += 1;
      const text = JSON.stringify(body?.messages || []);
      assert.match(text, /最多 120 个字符/);
      return {
        choices: [
          {
            message: {
              content: '【00.00—04.00秒｜镜头 1｜4秒】\n台词：女主：“别回头。”\n雨夜门口，女主停步回头。',
            },
          },
        ],
      };
    };
    try {
      const result = await condenseVideoPrompt({
        prompt: `\`\`\`text\n${longPrompt}\n\`\`\``,
        maxChars: 120,
        model: 'starrouter-deepseek-flash',
        shots: [{ shotNumber: 1, dialogue: '别回头。' }],
        durationSeconds: 4,
      });
      assert.equal(calls, 1);
      assert.equal(result.ok, true, result.issues.join('；'));
      assert.ok(result.chars <= 120);
      assert.match(result.prompt, /别回头。/);
      assert.match(result.prompt, /00\.00—04\.00/);
      assert.equal(result.attempts, 1);
      assert.equal(validateVideoPrompt({ prompt: result.prompt, maxChars: 120 }).ok, true);

      // 模型精简后仍超过上限：最多尝试两次并如实返回失败
      calls = 0;
      desktopApi.model.chatCompletion = async () => {
        calls += 1;
        return { choices: [{ message: { content: longPrompt } }] };
      };
      const failed = await condenseVideoPrompt({
        prompt: longPrompt,
        maxChars: 120,
        model: 'starrouter-deepseek-flash',
      });
      assert.equal(calls, 2);
      assert.equal(failed.ok, false);
      assert.equal(failed.attempts, 2);
      assert.ok(failed.issues.some((message) => /超过当前模型上限/.test(message)));
    } finally {
      desktopApi.model.chatCompletion = original;
    }
  } finally {
    await svcEnv.dispose();
  }
});

test('视频节点就绪检查拦截超上限、引用越界与缺失台词，写入回执返回可修正 warning', async () => {
  const env2 = await createRendererEnv({ includeStarrouter: true, storage: new Map(), withWindow: true });
  try {
    const { store } = await env2.load('store/projectStore');
    const { createProject } = await env2.load('store/projectNormalization');
    const { settingsStore } = await env2.load('store/settingsStore');
    const { buildGenerationPayload, generationUpstreamReadiness } = await env2.load('domain/graph/generationPayload');
    store.project = createProject('Video readiness');
    settingsStore.providerConfigs = { openai: { apiKey: 'fixture-key', baseUrl: 'http://127.0.0.1:1' } };
    const videoModel = (await env2.load('store/settingsStore')).getAvailableModelIdsByType('videoGeneration')[0];
    const node = {
      id: 'video-1',
      type: 'videoGeneration',
      title: '镜头 1',
      model: videoModel,
      prompt: '【00.00—05.00秒｜镜头 1｜5秒】\n@图片2 作为主角，画面推进。',
      outputSpec: { duration: 5 },
      config: { duration: 5 },
    };
    store.project.nodes.push(node);
    const readiness = generationUpstreamReadiness(node, store.project);
    assert.equal(readiness.ready, false);
    assert.ok(readiness.issues.some((message) => /@图片2/.test(message)));

    // 超长提示词被拦截
    const long = {
      ...node,
      id: 'video-long',
      prompt: '雨夜门口女主停步回头。'.repeat(900),
    };
    store.project.nodes.push(long);
    const payload = buildGenerationPayload(long, store.project);
    assert.ok(payload.prompt.length > 8000);
    const longReadiness = generationUpstreamReadiness(long, store.project);
    assert.ok(longReadiness.issues.some((message) => /超过当前模型上限/.test(message)));
  } finally {
    await env2.dispose();
  }
});
