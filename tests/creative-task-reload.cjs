const { app, BrowserWindow } = require('electron');
const { readFileSync, mkdtempSync, rmSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const assert = require('node:assert/strict');
const ts = require('typescript');

const profile = mkdtempSync(join(tmpdir(), 'shotloom-task-'));
app.setPath('userData', profile);
app.on('window-all-closed', () => {});
const source = ts.transpileModule(
  readFileSync(join(__dirname, '../renderer/src/app/canvas/creativeTaskJournal.ts'), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
).outputText;

async function open() {
  const win = new BrowserWindow({ show: false });
  await win.loadFile(join(__dirname, '../creative-plugins/layers/ui/index.html'));
  const run = (code) => win.webContents.executeJavaScript(code);
  await run(`var exports = {}; ${source}\nvoid 0;`);
  return { run, win };
}

app
  .whenReady()
  .then(async () => {
    const first = await open();
    await first.run(
      `exports.saveTask({ id:'test', projectKey:'original', created:Date.now(), input:new Uint8Array([42]) })`,
    );
    await first.run(`exports.lockTask('test').then(unlock => { window.unlock = unlock })`);
    const second = await open();
    assert.equal(await second.run(`exports.lockTask('test').then(Boolean)`), false);
    first.win.destroy();
    assert.deepEqual(await second.run(`exports.pendingIds('other')`), []);
    assert.deepEqual(await second.run(`exports.pendingIds('original')`), ['test']);
    assert.equal(await second.run(`exports.lockTask('test').then(Boolean)`), true);
    assert.equal(await second.run(`exports.readTask('test').then(task => task.input[0])`), 42);
    await second.run(`exports.forgetTask('test')`);
    assert.deepEqual(await second.run(`exports.pendingIds('original')`), []);
    second.win.destroy();
    console.log('Task persistence and lock checks passed');
  })
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    rmSync(profile, { recursive: true, force: true });
    app.exit(process.exitCode || 0);
  });
