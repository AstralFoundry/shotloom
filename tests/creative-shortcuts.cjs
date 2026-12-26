const { app, BrowserWindow } = require('electron');
const { buildSync } = require('esbuild');
const { join } = require('node:path');

const bundle = buildSync({
  entryPoints: [join(__dirname, '../renderer/src/app/canvas/creativeShortcuts.ts')],
  bundle: true,
  write: false,
  globalName: 'shortcuts',
  format: 'iife',
}).outputFiles[0].text;

function verify() {
  const opened = [];
  const register = (key, eligible = () => true) =>
    shortcuts.registerCreativeShortcuts({
      tools: [{ key, shortcut: 'Mod+Alt+K' }],
      eligible,
      open: (value) => opened.push(value),
    });
  function press(expected, options = {}) {
    const event = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      altKey: true,
      code: 'KeyK',
      ...options,
    });
    document.activeElement.dispatchEvent(event);
    if (
      event.defaultPrevented !== Boolean(expected) ||
      opened.length !== Number(Boolean(expected)) ||
      opened.pop() !== expected
    )
      throw new Error(`Unexpected shortcut: ${JSON.stringify(options)} ${document.body.innerHTML}`);
  }
  let selected = false;
  const removeNode = register('node', () => selected);
  press();
  const removeCanvas = register('canvas');
  press('canvas');
  press('canvas', { ctrlKey: false, metaKey: true });
  for (const options of [
    { repeat: true },
    { isComposing: true },
    { shiftKey: true },
    { ctrlKey: false },
    { altKey: false },
    { metaKey: true },
    { code: 'KeyJ' },
  ])
    press(undefined, options);
  for (const html of [
    '<input>',
    '<textarea></textarea>',
    '<select></select>',
    '<div contenteditable></div>',
    '<div role="textbox" tabindex="0"></div>',
    '<div role="dialog"></div>',
    '<div role="menu"></div>',
  ]) {
    document.body.innerHTML = html;
    document.body.firstChild.focus();
    press();
  }
  document.body.firstChild.hidden = true;
  press('canvas');
  selected = true;
  press();
  removeCanvas();
  press('node');
  removeNode();
  press();
}

app
  .whenReady()
  .then(async () => {
    const win = new BrowserWindow({ show: false });
    await win.loadURL('about:blank');
    await win.webContents.executeJavaScript(`${bundle}\n(${verify})();`);
    console.log('Creative shortcut checks passed');
    app.exit(0);
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
