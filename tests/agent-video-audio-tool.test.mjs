import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import * as productFacts from './helpers/productFacts.mjs';
import { createRendererEnv } from './helpers/rendererSsr.mjs';
import { readSource } from './helpers/sourceContract.mjs';

let env;
let projectStore;
let normalization;
let identity;
let toolRegistry;
let desktopApi;

before(async () => {
  env = await createRendererEnv({ storage: new Map(), withWindow: true });
  projectStore = await env.load('store/projectStore');
  normalization = await env.load('store/projectNormalization');
  identity = await env.load('services/agentProjectIdentity');
  toolRegistry = await env.load('agent/core/toolRegistry');
  desktopApi = (await env.load('services/desktopApi')).desktopApi;
  (await env.load('agent/tools/canvasTools')).registerCanvasTools();
});

after(async () => {
  await env?.dispose();
});

function resetProject() {
  const project = normalization.createProject('音轨分离测试项目');
  projectStore.store.project = project;
  projectStore.store.projectDir = '/proj';
  return project;
}

function contextFor(agentId) {
  const current = identity.getAgentProjectIdentity();
  return {
    requestId: 'req-separate',
    turnId: 'turn-separate',
    conversationId: 'conv-1',
    agentId,
    projectKey: current.projectKey,
    projectInstanceId: current.instanceId,
    projectGeneration: current.generation,
    signal: new AbortController().signal,
    loadedSkillIds: new Set(),
    attachments: [],
    capabilities: { nodeExecution: true },
    run: productFacts.createAgentRunFacts(),
    state: productFacts.createAgentSessionState(),
    emit: () => {},
  };
}

async function call(agentId, toolId, args) {
  const context = contextFor(agentId);
  const prepared = toolRegistry.prepareAgentToolCall(toolId, JSON.stringify(args), context);
  return { result: await prepared.definition.execute(prepared.input, context), prepared };
}

test('画布 Agent 暴露视频音轨分离工具，文本 Agent 不可见，提示词与 Skill 说明对应处理', () => {
  const visible = toolRegistry.listAgentTools(contextFor('canvas-primary')).map((tool) => tool.id);
  assert.ok(visible.includes('canvas_video_separate_audio'));
  assert.ok(
    !toolRegistry.listAgentTools(contextFor('text-primary')).some((tool) => tool.id === 'canvas_video_separate_audio'),
  );
  const canvasPrompt = readSource('renderer/src/agent/content/prompts/canvas-agent.md');
  const skill = readSource('renderer/src/agent/content/skills/video-recreation/SKILL.md');
  assert.match(canvasPrompt, /canvas_video_separate_audio/);
  assert.doesNotMatch(canvasPrompt, /音轨编码不被模型接受/);
  assert.match(skill, /canvas_video_separate_audio/);
  assert.match(skill, /必要流程/);
  assert.doesNotMatch(skill, /AAC\/MP3/);
  const toolSource = readSource('renderer/src/agent/tools/canvasTools.ts');
  assert.doesNotMatch(toolSource, /用于参考视频的音轨编码不被目标模型接受/);
  // 音轨分离仍由 Agent 调用工具完成，不在模型提交链路自动预处理。
  const taskService = readSource('renderer/src/services/modelTaskService.ts');
  assert.doesNotMatch(taskService, /prepareVideoInput|withPreparedVideoInputs/);
});

test('canvas_video_separate_audio 生成无声视频与独立音频节点并返回真实节点与路径', async () => {
  const project = resetProject();
  project.nodes = [
    {
      id: 'video-1',
      type: 'videoGeneration',
      title: '参考片段',
      x: 100,
      y: 80,
      uploadedFile: {
        name: 'reference.mov',
        path: '/proj/assets/reference.mov',
        filePath: '/proj/assets/reference.mov',
        type: 'video/quicktime',
        mimeType: 'video/quicktime',
        size: 2048,
        resourceType: 'video',
        materialId: 'material-1',
      },
    },
  ];
  project.materials = [
    {
      id: 'material-1',
      nodeId: 'video-1',
      name: 'reference.mov',
      path: '/proj/assets/reference.mov',
      filePath: '/proj/assets/reference.mov',
      resourceType: 'video',
    },
  ];
  const calls = [];
  const previous = desktopApi.file.separateAudioToProject;
  desktopApi.file.separateAudioToProject = async (source, audioName, videoName) => {
    calls.push({ source, audioName, videoName });
    return {
      audio: {
        filePath: `/proj/assets/${audioName}`,
        path: `/proj/assets/${audioName}`,
        name: audioName,
        size: 512,
      },
      video: {
        filePath: `/proj/assets/${videoName}`,
        path: `/proj/assets/${videoName}`,
        name: videoName,
        size: 1024,
      },
    };
  };
  try {
    const { result } = await call('canvas-primary', 'canvas_video_separate_audio', {
      nodeId: 'video-1',
      audioTitle: '参考片段 · 原音轨',
      mutedVideoTitle: '参考片段 · 无声',
    });
    assert.equal(result.success, true, result.error);
    assert.deepEqual(calls, [
      {
        source: '/proj/assets/reference.mov',
        audioName: '参考片段-音乐.m4a',
        videoName: '参考片段-无声.mp4',
      },
    ]);
    assert.equal(result.nodeIds.length, 2);
    const silentVideo = project.nodes.find((node) => node.id === result.silentVideoNodeId);
    const audio = project.nodes.find((node) => node.id === result.audioNodeId);
    assert.equal(silentVideo.type, 'videoGeneration');
    assert.equal(silentVideo.title, '参考片段 · 无声');
    assert.equal(silentVideo.uploadedFile.filePath, '/proj/assets/参考片段-无声.mp4');
    assert.equal(audio.type, 'audioGeneration');
    assert.equal(audio.title, '参考片段 · 原音轨');
    assert.equal(audio.uploadedFile.filePath, '/proj/assets/参考片段-音乐.m4a');
    const sourceEdge = project.edges.find((edge) => edge.source === 'video-1' && edge.target === silentVideo.id);
    assert.equal(sourceEdge.data?.skipTaskInput, true);
    assert.equal(sourceEdge.data?.derivation, 'audio-separation');
    assert.equal(result.silentVideo.filePath, '/proj/assets/参考片段-无声.mp4');
    assert.equal(result.audio.mimeType, 'audio/mp4');
  } finally {
    desktopApi.file.separateAudioToProject = previous;
  }
});

test('源视频没有音轨时工具回传真实错误，由 Agent 读取回执后处理', async () => {
  const project = resetProject();
  project.nodes = [
    {
      id: 'video-silent',
      type: 'videoGeneration',
      title: '无声参考',
      uploadedFile: {
        name: 'silent.mp4',
        path: '/proj/assets/silent.mp4',
        filePath: '/proj/assets/silent.mp4',
        type: 'video/mp4',
        mimeType: 'video/mp4',
        size: 1024,
        resourceType: 'video',
        materialId: 'material-silent',
      },
    },
  ];
  project.materials = [
    {
      id: 'material-silent',
      nodeId: 'video-silent',
      name: 'silent.mp4',
      path: '/proj/assets/silent.mp4',
      filePath: '/proj/assets/silent.mp4',
      resourceType: 'video',
    },
  ];
  const previous = desktopApi.file.separateAudioToProject;
  desktopApi.file.separateAudioToProject = async () => {
    throw new Error('当前视频不包含可分离的音轨');
  };
  try {
    const before = project.nodes.length;
    const { result } = await call('canvas-primary', 'canvas_video_separate_audio', { nodeId: 'video-silent' });
    assert.equal(result.success, false);
    assert.match(result.error, /不包含可分离的音轨/);
    assert.equal(project.nodes.length, before, '失败时不得伪造派生节点');
  } finally {
    desktopApi.file.separateAudioToProject = previous;
  }
});
