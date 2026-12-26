import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

for (const plugin of ['editor', 'director']) {
  test(`${plugin} layout matches host bindings`, () => {
    const { $states, ...templates } = JSON.parse(readFileSync(`creative-plugins/${plugin}/ui/layout.json`, 'utf8'));
    const used = new Set();
    const hosts = new Set(Object.keys(templates).map((name) => name.split('.')[0]));
    for (const host of hosts) {
      const directory = ['ClipStudioNode', 'PrevisWorldNode'].includes(host)
        ? 'canvas'
        : ['ClipStudioRuntimeHost', 'OpenReelAgentPanel'].includes(host)
          ? 'editor/openReel'
          : 'editor';
      const file = `renderer/src/app/${directory}/${host}.tsx`;
      const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
      function visit(node) {
        if (
          ts.isCallExpression(node) &&
          ts.isIdentifier(node.expression) &&
          node.expression.text === 'useCreativeState'
        ) {
          const machine = $states[node.arguments[0].text];
          assert.ok(machine?.initial, `${host}: missing initial state`);
          const dispatch = node.parent.name.elements[1].name.text;
          function checkEvent(call) {
            if (ts.isCallExpression(call) && call.expression.text === dispatch) {
              assert.ok(machine.events[call.arguments[0].text], `${host}: ${call.getText(source)}`);
            }
            ts.forEachChild(call, checkEvent);
          }
          checkEvent(source);
        }
        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'layout') {
          const [name, bindings] = node.arguments;
          const template = templates[name.text];
          assert.ok(template, `Missing template: ${name.text}`);
          used.add(name.text);
          const slots = new Set();
          JSON.stringify(template, (key, value) => {
            if (typeof value === 'string' && value.startsWith('$')) slots.add(value.slice(1));
            return value;
          });
          assert.deepEqual(new Set(bindings.properties.map((prop) => prop.name.text)), slots, name.text);
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
    assert.deepEqual(used, new Set(Object.keys(templates)));
  });
}
