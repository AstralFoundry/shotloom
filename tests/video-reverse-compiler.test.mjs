import assert from 'node:assert/strict';
import test from 'node:test';
import { createRendererEnv } from './helpers/rendererSsr.mjs';
import {
  compileVideoReverseFacts,
  inferVideoReverseDialect,
  precheckVideoReversePrompt,
  sanitizePromptTrademarks,
} from '../renderer/src/domain/graph/VideoReverseCompiler.ts';
import { parseVideoReverseFacts } from '../renderer/src/domain/graph/VideoReverseFacts.ts';

const V2_FACTS = {
  schema: 'shotloom.video-facts.v2',
  videoPrompt: '一只小蜗牛把信送到邮筒',
  openingFramePrompt: '蜗牛停在红色邮筒前',
  entities: [
    { id: 'e1', role: '主角', appearance: '迷你蜗牛', costumeAndProps: '背着一封白色信封' },
    { id: 'e2', role: '场景道具', appearance: '红色邮筒' },
  ],
  locations: [{ id: 'l1', name: '旧街角', details: '青苔石板路，暖色灯光' }],
  shots: [
    {
      start: 0,
      end: 3,
      visual: '蜗牛驮着信停在邮筒前',
      framing: '中景',
      camera: '固定机位',
      cameraAngle: '平视',
      motion: '缓慢前移',
      blocking: '画面左侧进入',
      startPose: '停在石板路上',
      endPose: '抬头看向邮筒',
      subjects: '蜗牛',
      setting: '旧街角',
      locationId: 'l1',
      dialogue: '',
      sound: '夜晚虫鸣',
      audioCue: '信封摩擦声',
      imagePrompt: '中景，迷你蜗牛停在红色邮筒前',
      videoPrompt: '蜗牛缓慢前移并抬头',
    },
    {
      start: 3,
      end: 7,
      visual: '蜗牛把信放入投信口',
      framing: '特写',
      camera: '轻微推近',
      cameraAngle: '俯拍',
      motion: '抬头把信送入口',
      subjects: '蜗牛',
      locationId: 'l1',
      dialogue: '“邀请到了”',
      sound: '虫鸣',
      audioCue: '投信声',
      imagePrompt: '特写，信封贴近红色投信口',
      videoPrompt: '蜗牛把信送进投信口',
    },
    {
      start: 7,
      end: 12,
      visual: '蜗牛转身离开',
      framing: '全景',
      camera: '固定机位',
      subjects: '蜗牛',
      locationId: 'l1',
      sound: '虫鸣',
      imagePrompt: '全景，蜗牛转身离开邮筒',
      videoPrompt: '蜗牛转身爬向画面左侧',
    },
  ],
  style: {
    palette: '暖黄与暗青对比',
    lighting: '暖色街灯逆光',
    texture: '定格动画黏土质感',
    composition: '低机位中心构图',
    camera: '稳定平视',
    editing: '硬切',
    prompt: '暖色定格动画质感，固定机位与轻推镜头',
  },
  audio: {
    dialogue: '“邀请到了”',
    music: '无配乐',
    effects: '虫鸣与信封声',
    hasSpeech: true,
    speechLanguage: '中文',
    voiceProfile: '轻柔童声',
  },
  textOverlays: { hasHardSubtitles: false, hasWatermark: true, notes: '右下角水印' },
  limitations: '投信后的动作不可见',
};

test('解析拉片事实的实体、场景、机位与声音字段，拒绝其它 schema', () => {
  const legacy = parseVideoReverseFacts(
    JSON.stringify({
      schema: 'shotloom.video-facts.v1',
      shots: [{ start: 0, end: 2, visual: '旧镜头' }],
    }),
  );
  assert.equal(legacy, null);

  const facts = parseVideoReverseFacts(JSON.stringify(V2_FACTS));
  assert.ok(facts);
  assert.equal(facts.schema, 'shotloom.video-facts.v2');
  assert.equal(facts.entities.length, 2);
  assert.equal(facts.locations[0].name, '旧街角');
  assert.equal(facts.shots[0].cameraAngle, '平视');
  assert.equal(facts.shots[0].blocking, '画面左侧进入');
  assert.equal(facts.audio.hasSpeech, true);
  assert.equal(facts.audio.speechLanguage, '中文');
  assert.equal(facts.textOverlays.hasWatermark, true);
  assert.equal(parseVideoReverseFacts('{"schema":"other","shots":[]}'), null);
});

test('模型方言识别与各输出形态的确定性编译', () => {
  assert.equal(inferVideoReverseDialect('vendor.minimax/minimax-h3'), 'minimax-h3');
  assert.equal(inferVideoReverseDialect('minimax::MiniMax-H3'), 'minimax-h3');
  assert.equal(inferVideoReverseDialect('doubao-seedance-2-5'), 'seedance-2.5');
  assert.equal(inferVideoReverseDialect('seedance-1.0'), 'seedance-2.0');
  assert.equal(inferVideoReverseDialect('happywan-prime'), 'happywan');
  assert.equal(inferVideoReverseDialect('kling-4.5-preview'), 'kling-4.5');
  assert.equal(inferVideoReverseDialect('wan3.0-video'), 'wan-3.0');
  assert.equal(inferVideoReverseDialect('some-other-model'), 'generic');

  const facts = parseVideoReverseFacts(JSON.stringify(V2_FACTS));
  const generic = compileVideoReverseFacts(facts, { targetModel: 'generic-model' });
  assert.equal(generic.dialect, 'generic');
  assert.match(generic.videoPrompt, /^一只小蜗牛把信送到邮筒/);
  assert.match(generic.parts[0].prompt, /【风格锁定】/);
  assert.match(generic.parts[0].prompt, /【主角锁定】/);
  assert.match(generic.parts[0].prompt, /【场景锁定】/);
  assert.match(generic.parts[0].prompt, /【逐拍时序镜头】/);
  assert.match(generic.parts[0].prompt, /0-3s：中景；运镜：固定机位，平视；缓慢前移/);
  assert.match(generic.parts[0].prompt, /【声音设计】/);
  assert.match(generic.parts[0].prompt, /负向与合规约束/);

  const h3Ref = compileVideoReverseFacts(facts, {
    targetModel: 'minimax::MiniMax-H3',
    outputMode: 'video_prompt',
    replacementSubject: '背着书包的小刺猬',
    includeAudio: false,
  });
  assert.equal(h3Ref.dialect, 'minimax-h3');
  assert.equal(h3Ref.maxClipSeconds, 14.8);
  assert.match(h3Ref.parts[0].prompt, /subject_definitions:/);
  assert.match(h3Ref.parts[0].prompt, /<Subject 1> is 背着书包的小刺猬/);
  assert.match(h3Ref.parts[0].prompt, /detailed_description:/);
  assert.match(h3Ref.parts[0].prompt, /[Shot 1]/);
  assert.match(h3Ref.parts[0].prompt, /overall_soundscape:/);
  assert.match(h3Ref.parts[0].prompt, /non_diegetic_music:\nN\/A/);
  assert.doesNotMatch(h3Ref.parts[0].prompt, /no background music|无背景音乐/i);
  assert.match(h3Ref.parts[0].prompt, /Silent \(generateAudio disabled/);

  const h3I2va = compileVideoReverseFacts(facts, {
    targetModel: 'minimax::MiniMax-H3',
    preserveComposition: true,
    replacementSubject: '背着书包的小刺猬',
  });
  assert.match(h3I2va.parts[0].prompt, /<Picture 1> \(from \[Shot 1\]\) is fully referenced/);
  assert.match(h3I2va.parts[0].prompt, /integrated_multimodal_description:/);
  assert.match(h3I2va.framePrompt, /同机位重绘/);
  assert.match(h3I2va.framePrompt, /背着书包的小刺猬/);

  const seedance = compileVideoReverseFacts(facts, {
    targetModel: 'seedance-2.5',
    replacementSubject: '小刺猬',
  });
  assert.equal(seedance.dialect, 'seedance-2.5');
  assert.equal(seedance.partCount, 1);
  assert.match(seedance.parts[0].prompt, /【全能参考替换指令】/);
  assert.match(seedance.parts[0].prompt, /【保留摄影与节奏】/);
  assert.match(seedance.parts[0].prompt, /0-3s：中景/);
  assert.match(seedance.parts[0].prompt, /3-7s：特写/);

  const seedance20 = compileVideoReverseFacts(facts, { targetModel: 'seedance-1.0' });
  assert.equal(seedance20.dialect, 'seedance-2.0');
  assert.match(seedance20.parts[0].prompt, /【分镜动作序列（按镜头顺序衔接，不含时间戳）】/);
  assert.match(seedance20.parts[0].prompt, /镜头 1：中景/);
  assert.doesNotMatch(seedance20.parts[0].prompt, /0-3s|\[0-3秒\]/);

  const kling = compileVideoReverseFacts(facts, { targetModel: 'kling-4.5-preview' });
  assert.equal(kling.dialect, 'kling-4.5');
  assert.match(kling.parts[0].prompt, /【多镜分拍（Kling multi_prompt 物理运镜结构）】/);
  assert.match(kling.parts[0].prompt, /Shot 1 \(3s\): 中景/);
  assert.match(kling.parts[0].prompt, /Shot 3 \(5s\): 全景/);

  const wan = compileVideoReverseFacts(facts, { targetModel: 'wan3.0-video' });
  assert.equal(wan.dialect, 'wan-3.0');
  assert.match(wan.parts[0].prompt, /【连贯镜头动作序列】/);

  const happywan = compileVideoReverseFacts(facts, {
    targetModel: 'happywan',
    replacementSubject: '小刺猬',
    replacementSetting: '皮克斯风格的森林',
  });
  assert.match(happywan.text, /小刺猬/);
  assert.match(happywan.text, /细腻质感 3D 动画电影风/);
  assert.doesNotMatch(happywan.text, /皮克斯/);
  assert.match(happywan.text, /1\. 世界观与主体全替换（reference_to_video）/);
  assert.match(happywan.text, /3\. 彻底清除原片视觉残留/);
  assert.match(happywan.text, /4\. 声音与节奏落点/);
  assert.match(happywan.text, /5\. 负向兜底/);
  assert.doesNotMatch(happywan.text, /【风格锁定】/);

  const happywanCharacter = compileVideoReverseFacts(facts, {
    targetModel: 'happywan',
    replacementSubject: '小刺猬',
  });
  assert.match(happywanCharacter.text, /1\. 替换主体与清除原特征/);
  assert.match(happywanCharacter.text, /2\. 锁定环境、背景群像与特效/);
  assert.doesNotMatch(happywanCharacter.text, /世界观与主体全替换/);

  const styleOnly = compileVideoReverseFacts(facts, { outputMode: 'style_dna' });
  assert.match(styleOnly.text, /暖色定格动画质感/);
  assert.doesNotMatch(styleOnly.text, /蜗牛/);

  const rows = compileVideoReverseFacts(facts, { outputMode: 'storyboard_table' });
  assert.equal(rows.storyboardRows.length, 3);
  assert.equal(rows.storyboardRows[1].timeRange, '3.00–7.00s');
  assert.match(rows.text, /\| 镜号 \| 时间段 \| 时长 \| 景别 \| 运镜 \| 画面与动作描述 \| 声音与音效 \|/);
  assert.match(rows.text, /\| 2 \| 3\.00–7\.00s \| 4\.0s \| 特写 \|/);

  const frameAndVideo = compileVideoReverseFacts(facts, { outputMode: 'frame_and_video' });
  assert.match(frameAndVideo.text, /【首帧静态图提示词（先锁定画面与角色）】/);
  assert.match(frameAndVideo.text, /【动态视频提示词（图生视频动画指令）】/);
  assert.match(frameAndVideo.text, /蜗牛停在红色邮筒前/);
  assert.match(frameAndVideo.text, /一只小蜗牛把信送到邮筒/);

  const json = compileVideoReverseFacts(facts, { outputMode: 'fact_json' });
  assert.deepEqual(JSON.parse(json.text).schema, 'shotloom.video-facts.v2');
});

test('长片按模型上限分段，预检给出非阻断提醒', () => {
  const longFacts = parseVideoReverseFacts(
    JSON.stringify({
      schema: 'shotloom.video-facts.v2',
      shots: Array.from({ length: 6 }, (_, index) => ({
        start: index * 4,
        end: index * 4 + 4,
        visual: `镜头 ${index + 1}`,
        framing: '中景',
      })),
      style: { prompt: '写实' },
      audio: { dialogue: '你好', hasSpeech: true },
      textOverlays: { hasHardSubtitles: true },
    }),
  );
  assert.ok(longFacts);
  const h3 = compileVideoReverseFacts(longFacts, {
    targetModel: 'minimax::MiniMax-H3',
    replacementSubject: '新主角',
  });
  assert.equal(h3.partCount, 2);
  assert.ok(h3.parts.every((part) => part.endSec - part.startSec <= 14.8));

  const h3WithMusicNegative = compileVideoReverseFacts(
    parseVideoReverseFacts(
      JSON.stringify({ ...JSON.parse(JSON.stringify(longFacts)), audio: { music: 'no background music' } }),
    ),
    { targetModel: 'minimax::MiniMax-H3', replacementSubject: '新主角' },
  );
  assert.ok(
    precheckVideoReversePrompt(longFacts, h3, { targetModel: 'minimax::MiniMax-H3' }).some(
      (warning) => warning.code === 'split-required',
    ),
  );
  assert.ok(
    precheckVideoReversePrompt(longFacts, h3WithMusicNegative, { targetModel: 'minimax::MiniMax-H3' }).length > 0,
  );
  assert.ok(
    precheckVideoReversePrompt(longFacts, h3, { includeAudio: false }).some(
      (warning) => warning.code === 'audio-dropped',
    ),
  );
  assert.equal(sanitizePromptTrademarks('Disney-style 3D'), 'classic expressive 3D animated 3D');
});

test('一键搭好复刻分组创建锚点图、首帧与视频草稿并完成连线，不提交任务', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { store } = await env.load('store/projectStore');
  const { addNode } = await env.load('store/nodeStore');
  const { settingsStore } = await env.load('store/settingsStore');
  const { createVideoReverseCloneGroup } = await env.load('app/adapters/canvas/videoReverseCloneGroup');
  store.projectDir = '/sample-project';
  const video = addNode('videoGeneration');
  video.filePath = '/sample-project/assets/source.mp4';
  const review = addNode('textGeneration');
  review.textContent = JSON.stringify(V2_FACTS);
  review.videoReversePrompt = { sourceNodeId: video.id };
  store.project.edges.push({
    id: 'source-edge',
    source: video.id,
    target: review.id,
    data: { derivation: 'video-review-source', sourceMediaPath: video.filePath, skipTaskInput: true },
  });
  settingsStore.providerConfigs.minimax = { apiKey: 'test-key' };
  settingsStore.providerConfigs.bytedance = { apiKey: 'test-key' };
  const facts = parseVideoReverseFacts(review.textContent);
  const ids = createVideoReverseCloneGroup(review.id, facts, {
    targetModel: 'minimax::MiniMax-H3',
    replacementSubject: '背着书包的小刺猬',
  });
  const nodes = ids.map((id) => store.project.nodes.find((item) => item.id === id));
  const section = nodes[0];
  assert.equal(section.type, 'canvasSection');
  const images = nodes.filter((item) => item.type === 'imageGeneration');
  const drafts = nodes.filter((item) => item.type === 'videoGeneration' && item.id !== video.id);
  assert.equal(images.length, 3); // 2 entities + 1 location anchor
  assert.equal(drafts.length, 1);
  assert.match(images[0].prompt, /角色定妆照/);
  assert.match(images[0].prompt, /迷你蜗牛/);
  assert.match(images[2].prompt, /纯空景场景/);
  assert.match(drafts[0].prompt, /<Picture 1>/);
  assert.equal(drafts[0].canvasSectionId, section.id);
  assert.equal(drafts[0].inputMode, 'reference');
  assert.ok(images.every((item) => item.canvasSectionId === section.id));
  assert.equal(store.project.tasks.length, 0);
  // Reference mode: source clip (inputVideo) first, then every anchor as reference image.
  const edges = store.project.edges.filter((edge) => edge.target === drafts[0].id);
  assert.equal(edges.filter((edge) => edge.data?.inputSlot === 'reference').length, 3);
  assert.equal(edges.filter((edge) => edge.data?.inputSlot === 'firstFrame').length, 0);
  // Reference dialect attaches the source clip as the video input for a single part.
  assert.equal(edges.filter((edge) => edge.data?.inputSlot === 'inputVideo').length, 1);
  assert.equal(edges.find((edge) => edge.data?.inputSlot === 'inputVideo')?.source, video.id);
  const { generationUpstreamReadiness } = await env.load('domain/graph/generationPayload');
  const readiness = generationUpstreamReadiness(drafts[0], store.project);
  assert.ok(!readiness.issues.some((issue) => /槽位/.test(issue)), readiness.issues.join('; '));
});

test('路径 A 的复刻草稿会把原视频接成视频模型的 inputVideo 输入', async (context) => {
  const env = await createRendererEnv({ storage: new Map(), withWindow: true });
  context.after(() => env.dispose());
  const { store } = await env.load('store/projectStore');
  const { addNode } = await env.load('store/nodeStore');
  const { settingsStore } = await env.load('store/settingsStore');
  const { createVideoReverseCloneGroup } = await env.load('app/adapters/canvas/videoReverseCloneGroup');
  const { buildGenerationPayload } = await env.load('domain/graph/generationPayload');
  store.projectDir = '/sample-project';
  const video = addNode('videoGeneration');
  video.filePath = '/sample-project/assets/source.mp4';
  video.resourceType = 'video';
  video.uploadedFile = {
    name: 'source.mp4',
    path: '/sample-project/assets/source.mp4',
    name: 'source.mp4',
    type: 'video/mp4',
    mimeType: 'video/mp4',
    resourceType: 'video',
  };
  const review = addNode('textGeneration');
  review.textContent = JSON.stringify(V2_FACTS);
  review.videoReversePrompt = { sourceNodeId: video.id };
  store.project.edges.push({
    id: 'source-edge',
    source: video.id,
    target: review.id,
    data: { derivation: 'video-review-source', sourceMediaPath: video.filePath, skipTaskInput: true },
  });
  settingsStore.providerConfigs.minimax = { apiKey: 'test-key' };
  settingsStore.providerConfigs.bytedance = { apiKey: 'test-key' };
  const facts = parseVideoReverseFacts(review.textContent);
  const ids = createVideoReverseCloneGroup(review.id, facts, {
    targetModel: 'minimax::MiniMax-H3',
    replacementSubject: '背着书包的小刺猬',
  });
  const section = store.project.nodes.find((item) => item.id === ids[0]);
  const draft = store.project.nodes.find(
    (item) => item.type === 'videoGeneration' && item.id !== video.id && item.canvasSectionId === section.id,
  );
  assert.ok(draft);
  const edges = store.project.edges.filter((edge) => edge.target === draft.id);
  const sourceEdge = edges.find((edge) => edge.source === video.id && edge.data?.inputSlot === 'inputVideo');
  assert.ok(sourceEdge);
  assert.equal(sourceEdge.data?.inputRole, 'inputVideo');
  const payload = buildGenerationPayload(draft, store.project);
  assert.equal(payload.modelInputs.videos.length, 1);
  assert.equal(payload.modelInputs.videos[0].nodeId, video.id);
  assert.match(draft.prompt, /<Video 1>/);
});
