import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer as createHttpServer } from 'node:http';
import { build } from 'esbuild';
import { createRequire } from 'node:module';

const root = mkdtempSync(join(tmpdir(), 'shotloom-object-storage-'));
test.after(() => rmSync(root, { recursive: true, force: true }));

const bundled = await build({
  stdin: {
    contents: `export * from './electron/core/objectStorage'; export * from './electron/core/db'; export * from './electron/core/storage';`,
    resolveDir: process.cwd(),
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  write: false,
});
const bundleFile = join(root, 'object-storage.cjs');
writeFileSync(bundleFile, bundled.outputFiles[0].text);
const core = createRequire(import.meta.url)(bundleFile);

const shared = await import('../shared/objectStorage.ts');

test('S3 配置校验：缺少字段、非法桶名、非 HTTPS 端点与公网地址', () => {
  const valid = {
    endpoint: 'https://s3.example.com',
    bucket: 'shotloom-media',
    region: 'auto',
    accessKeyId: 'ak',
    secretAccessKey: 'sk',
    publicBaseUrl: 'https://cdn.example.com/media',
  };
  assert.deepEqual(shared.objectStorageConfigErrors(shared.normalizeObjectStorageConfig(valid)), []);
  assert.equal(shared.objectStorageConfigured(shared.normalizeObjectStorageConfig(valid)), true);
  // 完全空白的配置表示未配置（可用于停用），部分填写则必须补全
  assert.deepEqual(shared.objectStorageConfigErrors(shared.defaultObjectStorageConfig()), []);
  assert.equal(shared.objectStorageConfigured(shared.defaultObjectStorageConfig()), false);
  assert.ok(shared.objectStorageConfigErrors({ ...valid, bucket: '' }).includes('fieldsRequired'));
  // HTTP 只允许本机 / 局域网
  assert.ok(
    shared.objectStorageConfigErrors({ ...valid, endpoint: 'http://s3.example.com' }).includes('insecureEndpoint'),
  );
  assert.deepEqual(
    shared.objectStorageConfigErrors({ ...valid, endpoint: 'http://127.0.0.1:9000', publicBaseUrl: '' }),
    [],
  );
  assert.deepEqual(
    shared.objectStorageConfigErrors({ ...valid, endpoint: 'http://192.168.1.20:9000', publicBaseUrl: '' }),
    [],
  );
  // 字段缺失与非法值
  const missing = shared.objectStorageConfigErrors({ ...valid, accessKeyId: '', secretAccessKey: '' });
  assert.ok(missing.includes('fieldsRequired'));
  assert.ok(shared.objectStorageConfigErrors({ ...valid, bucket: 'Bad_Bucket' }).includes('invalidBucket'));
  assert.ok(
    shared
      .objectStorageConfigErrors({ ...valid, endpoint: 'https://user:pass@s3.example.com' })
      .includes('invalidEndpoint'),
  );
  assert.ok(
    shared
      .objectStorageConfigErrors({ ...valid, publicBaseUrl: 'ftp://cdn.example.com' })
      .includes('invalidPublicBaseUrl'),
  );
});

test('对象地址：路径风格、OSS/COS 虚拟主机与可选公网域名', () => {
  const config = shared.normalizeObjectStorageConfig({
    endpoint: 'http://127.0.0.1:9000',
    bucket: 'media',
    accessKeyId: 'ak',
    secretAccessKey: 'sk',
  });
  assert.equal(
    shared.objectStorageObjectUrl(config, 'shotloom/references/a.png'),
    'http://127.0.0.1:9000/media/shotloom/references/a.png',
  );
  assert.equal(
    shared.objectStorageObjectUrl(
      { ...config, endpoint: 'https://oss-cn-hangzhou.aliyuncs.com' },
      'shotloom/references/a.png',
    ),
    'https://media.oss-cn-hangzhou.aliyuncs.com/shotloom/references/a.png',
  );
  assert.equal(
    shared.objectStorageObjectUrl(
      { ...config, endpoint: 'https://cos.ap-guangzhou.myqcloud.com' },
      'shotloom/references/a.png',
    ),
    'https://media.cos.ap-guangzhou.myqcloud.com/shotloom/references/a.png',
  );
  // 端点里已带桶名时不再重复拼接
  assert.equal(
    shared.objectStorageObjectUrl({ ...config, endpoint: 'https://media.s3.example.com' }, 'shotloom/references/a.png'),
    'https://media.s3.example.com/shotloom/references/a.png',
  );
  // 配置了公网地址时优先使用公网地址
  assert.equal(
    shared.objectStoragePublicUrl(
      { ...config, publicBaseUrl: 'https://cdn.example.com/assets/' },
      'shotloom/references/a.png',
    ),
    'https://cdn.example.com/assets/shotloom/references/a.png',
  );
  assert.equal(shared.objectStoragePublicUrl(config, 'k.png'), 'http://127.0.0.1:9000/media/k.png');
  assert.deepEqual(shared.objectStoragePublicConfig({ ...config, secretAccessKey: 'sk' }), {
    endpoint: 'http://127.0.0.1:9000',
    bucket: 'media',
    region: 'auto',
    accessKeyId: 'ak',
    hasSecretAccessKey: true,
    publicBaseUrl: '',
  });
  assert.equal(shared.isEmptyObjectStorageConfig(shared.defaultObjectStorageConfig()), true);
  assert.equal(shared.isEmptyObjectStorageConfig({ ...config }), false);
});

function s3Server() {
  const objects = new Map();
  const requests = [];
  const server = createHttpServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      requests.push({ method: req.method, url: req.url, headers: req.headers, body });
      if (req.method === 'PUT') {
        objects.set(req.url, body);
        res.writeHead(200);
        res.end();
        return;
      }
      if (req.method === 'GET') {
        const value = objects.get(req.url);
        if (!value) {
          res.writeHead(404);
          res.end('not found');
          return;
        }
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        res.end(value);
        return;
      }
      if (req.method === 'DELETE') {
        objects.delete(req.url);
        res.writeHead(204);
        res.end();
        return;
      }
      res.writeHead(405);
      res.end();
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({
        endpoint: `http://127.0.0.1:${address.port}`,
        objects,
        requests,
        close: () =>
          new Promise((done) => {
            server.close(done);
            server.closeAllConnections();
          }),
      });
    });
  });
}

function storageEnvironment(name, s3, overrides = {}) {
  const settingsFile = join(root, `${name}.sqlite`);
  const rawAppData = join(root, `${name}-data`);
  mkdirSync(rawAppData, { recursive: true });
  const appData = realpathSync(rawAppData);
  const config = {
    endpoint: s3.endpoint,
    bucket: 'media',
    region: 'auto',
    accessKeyId: 'test-access-key',
    secretAccessKey: 'test-secret-key',
    publicBaseUrl: '',
    ...overrides,
  };
  core.withDatabase(settingsFile, (db) => core.saveSettings(db, { objectStorage: config }));
  return { appData, settingsFile };
}

test('对象存储：签名上传、公开读取校验、内容去重与删除清理', async (context) => {
  const s3 = await s3Server();
  context.after(() => s3.close());
  const environment = storageEnvironment('upload', s3);
  const file = join(environment.appData, 'reference.png');
  core.withDatabase(join(root, 'placeholder.sqlite'), () => {});
  // 素材必须位于 appData/home 边界内
  writeFileSync(file, Buffer.from('fake-png-bytes-for-object-storage'));

  const first = await core.uploadToStoredObjectStorage(environment, {
    filePath: file,
    fileName: 'reference.png',
    mimeType: 'image/png',
  });
  assert.match(first.url, /^http:\/\/127\.0\.0\.1:\d+\/media\/shotloom\/references\/[0-9a-f]{64}\.png$/);
  assert.equal(s3.objects.size, 1);
  const put = s3.requests.find((item) => item.method === 'PUT');
  assert.equal(put.headers['content-type'], 'image/png');
  assert.match(
    put.headers.authorization,
    /^AWS4-HMAC-SHA256 Credential=test-access-key\/\d{8}\/auto\/s3\/aws4_request/,
  );
  assert.match(put.headers.authorization, /SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date/);
  assert.equal(put.headers['x-amz-content-sha256'].length, 64);
  assert.equal(s3.requests.filter((item) => item.method === 'GET').length, 1, '上传后会验证公网读取');

  // 同一内容再次上传直接命中缓存，不重复 PUT
  const second = await core.uploadToStoredObjectStorage(environment, { filePath: file, fileName: 'renamed.png' });
  assert.equal(second.url, first.url);
  assert.equal(s3.requests.filter((item) => item.method === 'PUT').length, 1);

  // 连接测试：上传测试图片、公开读取并删除测试对象
  const tested = await core.testObjectStorage(environment);
  assert.match(tested.key, /^shotloom\/references\/check-[0-9a-f]{16}\.png$/);
  assert.equal(s3.objects.has(`/media/${tested.key}`), false, '测试对象已清理');
  assert.ok(s3.requests.some((item) => item.method === 'DELETE'));
});

test('对象存储：公开地址不可读、内容不一致与缺失配置都给出具体错误', async (context) => {
  const s3 = await s3Server();
  context.after(() => s3.close());
  const environment = storageEnvironment('errors', s3);
  const file = join(environment.appData, 'clip.mp4');
  writeFileSync(file, Buffer.from('fake-video-bytes'));

  // 公网地址指向不存在的前缀：上传成功但读取 404
  const wrongPublic = storageEnvironment('wrong-public', s3, {
    publicBaseUrl: `${s3.endpoint}/wrong-prefix`,
  });
  const wrongFile = join(wrongPublic.appData, 'a.png');
  writeFileSync(wrongFile, Buffer.from('wrong-prefix-bytes'));
  await assert.rejects(
    () => core.uploadToStoredObjectStorage(wrongPublic, { filePath: wrongFile }),
    /公网地址无法读取（HTTP 404）|native\.objectStorage\.publicRead/,
  );

  // 空白配置（未配置）
  const unconfigured = storageEnvironment('unconfigured', s3, {
    endpoint: '',
    bucket: '',
    accessKeyId: '',
    secretAccessKey: '',
  });
  await assert.rejects(
    () => core.uploadToStoredObjectStorage(unconfigured, { filePath: file }),
    /native\.objectStorage\.fieldsRequired|请填写对象存储端点/,
  );

  // 端点拒绝上传（403 + AccessDenied XML）→ 可诊断错误
  const denied = createHttpServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      res.writeHead(403, { 'content-type': 'application/xml' });
      res.end('<Error><Code>AccessDenied</Code><Message>secret upstream detail</Message></Error>');
    });
  });
  await new Promise((resolve) => denied.listen(0, '127.0.0.1', resolve));
  context.after(
    () =>
      new Promise((done) => {
        denied.close(done);
        denied.closeAllConnections();
      }),
  );
  const deniedEndpoint = `http://127.0.0.1:${denied.address().port}`;
  const deniedEnv = storageEnvironment('denied', s3, { endpoint: deniedEndpoint });
  const deniedFile = join(deniedEnv.appData, 'b.png');
  writeFileSync(deniedFile, Buffer.from('denied-bytes'));
  await assert.rejects(
    () => core.uploadToStoredObjectStorage(deniedEnv, { filePath: deniedFile }),
    (error) => {
      assert.match(String(error.message), /AccessDenied/);
      assert.doesNotMatch(String(error.message), /secret upstream detail/, '不透传上游原始响应');
      return true;
    },
  );
});

test('启用对象存储后，生成提交前上传本地参考素材并改用公网地址；内嵌模型与上传失败有明确边界', async () => {
  const { createRendererEnv } = await import('./helpers/rendererSsr.mjs');
  const env = await createRendererEnv({ includeStarrouter: true, storage: new Map(), withWindow: true });
  try {
    const { desktopApi } = await env.load('services/desktopApi');
    const { settingsStore } = await env.load('store/settingsStore');
    const { submitRemoteGenerationTask } = await env.load('services/modelTaskService');
    const { resolveModelRuntimeContract } = await env.load('domain/catalog/ModelCatalog');
    settingsStore.objectStorage = {
      endpoint: 'https://s3.example.com',
      bucket: 'media',
      region: 'auto',
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
      publicBaseUrl: '',
    };
    settingsStore.providerConfigs = {
      ...settingsStore.providerConfigs,
      minimax: { apiKey: 'fixture-key', baseUrl: 'https://api.minimax.io' },
    };
    const contract = resolveModelRuntimeContract(
      'videoGeneration',
      'MiniMax-H3',
      ['referenceImage'],
      'omni-reference-to-video',
    );
    assert.ok(contract);
    const uploaded = [];
    const originalUpload = desktopApi.objectStorage.upload;
    const originalVideo = desktopApi.model.videoGeneration;
    let sentBody = null;
    desktopApi.objectStorage.upload = async (input) => {
      uploaded.push(input);
      return { url: 'https://media.s3.example.com/shotloom/references/abc.png', key: 'shotloom/references/abc.png' };
    };
    desktopApi.model.videoGeneration = async (body) => {
      sentBody = body;
      return { task_id: 'task-1' };
    };
    try {
      const task = await submitRemoteGenerationTask({
        task: { id: 'task-row', type: 'videoGeneration', timeoutMs: 30000 },
        payload: {
          model: 'MiniMax-H3',
          modelContract: contract,
          prompt: '镜头推进',
          modelInputs: {
            images: [
              {
                filePath: '/project/assets/hero.png',
                fileName: 'hero.png',
                mimeType: 'image/png',
                inputSlot: 'reference',
                title: 'hero',
              },
            ],
            videos: [],
            audios: [],
          },
          params: { duration: 5, resolution: '768P' },
        },
        signal: new AbortController().signal,
      });
      assert.equal(task.remoteTaskId, 'task-1');
      assert.equal(uploaded.length, 1);
      assert.equal(uploaded[0].filePath, '/project/assets/hero.png');
      const content = JSON.stringify(sentBody);
      assert.match(content, /https:\/\/media\.s3\.example\.com\/shotloom\/references\/abc\.png/);
      assert.doesNotMatch(content, /hero\.png/);

      // 旧素材带着厂商临时 remoteUrl 时，仍以本地文件上传到自己的桶
      uploaded.length = 0;
      sentBody = null;
      await submitRemoteGenerationTask({
        task: { id: 'task-row-2', type: 'videoGeneration', timeoutMs: 30000 },
        payload: {
          model: 'MiniMax-H3',
          modelContract: contract,
          prompt: '镜头推进',
          modelInputs: {
            images: [
              {
                filePath: '/project/assets/hero.png',
                remoteUrl: 'https://provider-cdn.example.com/temp/hero.png?expires=1',
                inputSlot: 'reference',
              },
            ],
            videos: [],
            audios: [],
          },
          params: { duration: 5, resolution: '768P' },
        },
        signal: new AbortController().signal,
      });
      assert.equal(uploaded.length, 1);
      assert.match(JSON.stringify(sentBody), /https:\/\/media\.s3\.example\.com\/shotloom\/references\/abc\.png/);
      assert.doesNotMatch(JSON.stringify(sentBody), /provider-cdn/);

      // 已经是本功能对象存储地址的素材不重复上传
      uploaded.length = 0;
      await submitRemoteGenerationTask({
        task: { id: 'task-row-2b', type: 'videoGeneration', timeoutMs: 30000 },
        payload: {
          model: 'MiniMax-H3',
          modelContract: contract,
          prompt: '镜头推进',
          modelInputs: {
            images: [
              {
                filePath: '/project/assets/hero.png',
                remoteUrl: 'https://media.s3.example.com/shotloom/references/abc.png',
                inputSlot: 'reference',
              },
            ],
            videos: [],
            audios: [],
          },
          params: { duration: 5, resolution: '768P' },
        },
        signal: new AbortController().signal,
      });
      assert.equal(uploaded.length, 0);

      // 上传失败时不提交付费生成请求
      desktopApi.objectStorage.upload = async () => {
        throw new Error('对象存储拒绝访问（HTTP 403，AccessDenied）');
      };
      uploaded.length = 0;
      sentBody = null;
      await assert.rejects(
        () =>
          submitRemoteGenerationTask({
            task: { id: 'task-row-3', type: 'videoGeneration', timeoutMs: 30000 },
            payload: {
              model: 'MiniMax-H3',
              modelContract: contract,
              prompt: '镜头推进',
              modelInputs: {
                images: [{ filePath: '/project/assets/hero.png', inputSlot: 'reference' }],
                videos: [],
                audios: [],
              },
              params: { duration: 5, resolution: '768P' },
            },
            signal: new AbortController().signal,
          }),
        /AccessDenied/,
      );
      assert.equal(sentBody, null, '上传失败不得发起厂商请求');
    } finally {
      desktopApi.objectStorage.upload = originalUpload;
      desktopApi.model.videoGeneration = originalVideo;
    }
  } finally {
    await env.dispose();
  }
});
