// The rules come from agentskills.io/specification and code.claude.com/docs/en/plugins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { root } from './helpers/attack.mjs';

const skill = path.join(root, 'skills/break-my-payments');
const text = fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8');
const front = Object.fromEntries(text.split('---\n')[1].trim().split('\n').map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 2)]));
const read = (file) => JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));

test('SKILL.md follows the skill format', () => {
  assert.equal(front.name, 'break-my-payments');
  assert.ok(front.description.length <= 1024, `${front.description.length} characters`);
  assert.ok(front.compatibility.length <= 500);
  // An unquoted ": " or " #" would break the YAML.
  for (const value of Object.values(front)) assert.doesNotMatch(value, /: | #/);
  for (const phrase of ['test my checkout', 'is my webhook safe', 'am I double charging']) assert.ok(front.description.includes(phrase), phrase);
});
test('every link in the docs goes to a file that exists', () => {
  const pages = [path.join(root, 'README.md'), path.join(skill, 'SKILL.md'), ...fs.readdirSync(path.join(skill, 'references')).map((f) => path.join(skill, 'references', f))];
  for (const page of pages) {
    for (const [, link] of fs.readFileSync(page, 'utf8').matchAll(/\]\((?!https?:)([^)#]+)/g)) assert.ok(fs.existsSync(path.join(path.dirname(page), link)), `${path.basename(page)} links to ${link}`);
  }
});
test('plugin and marketplace names match the README', () => {
  const plugin = read('.claude-plugin/plugin.json'), market = read('.claude-plugin/marketplace.json');
  assert.equal(market.plugins[0].name, plugin.name);
  assert.ok(fs.readFileSync(path.join(root, 'README.md'), 'utf8').includes(`/plugin install ${plugin.name}@${market.name}`));
});
test('the README picture shows the hand-worked total', () => {
  assert.match(fs.readFileSync(path.join(root, 'docs/leaky-shop.svg'), 'utf8'), /419\.02 USD wrong/);
  assert.match(fs.readFileSync(path.join(root, 'docs/leaky-shop.svg'), 'utf8'), /50\.00 NGN/);
});
test('no file holds anything that looks like a whole key, not even a fake one', () => {
  const skip = new Set(['.git', 'node_modules']);
  const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (skip.has(e.name) ? [] : e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const found = files(root).filter((file) => /\b((sk|rk|pk)_(test|live)|whsec)_\w/.test(fs.readFileSync(file, 'utf8')));
  assert.deepEqual(found.map((file) => path.relative(root, file)), []);
});
