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
test('the plugin and its marketplace are both break-my-payments, at the root of this repo', () => {
  const plugin = read('.claude-plugin/plugin.json'), market = read('.claude-plugin/marketplace.json');
  assert.equal(plugin.name, 'break-my-payments');
  assert.equal(plugin.displayName, 'Break My Payments');
  assert.match(plugin.version, /^\d+\.\d+\.\d+$/);
  assert.equal(plugin.repository, 'https://github.com/pelumibabs/break-my-payments');
  assert.equal(market.name, plugin.name);
  assert.deepEqual(market.plugins.map((p) => [p.name, p.source]), [[plugin.name, './']]);
});
test('the icon is a square PNG of the size the plugin directory takes', () => {
  const icon = fs.readFileSync(path.join(root, '.claude-plugin/icon.png'));
  assert.equal(icon.toString('latin1', 1, 4), 'PNG');
  const width = icon.readUInt32BE(16), height = icon.readUInt32BE(20);
  assert.equal(width, height);
  assert.ok(width >= 512 && width <= 2048, `${width} px`);
  assert.ok(icon.length < 2_000_000, `${icon.length} bytes`);
});
test('the README gives the real install commands', () => {
  const lines = fs.readFileSync(path.join(root, 'README.md'), 'utf8').split('\n');
  for (const line of [
    'git clone https://github.com/pelumibabs/break-my-payments && cd break-my-payments && node demo/run.mjs leaky-shop',
    '/plugin install break-my-payments --marketplace pelumibabs/break-my-payments',
    'npx skills add pelumibabs/break-my-payments',
  ]) assert.ok(lines.includes(line), line);
});
test('the messages the README explains are the ones the tool prints', () => {
  const section = fs.readFileSync(path.join(root, 'README.md'), 'utf8').split('## If something goes wrong\n')[1]?.split('\n## ')[0] ?? '';
  const quoted = [...section.matchAll(/^\| "([^"]+)"/gm)].map((m) => m[1]);
  assert.equal(quoted.length, 5);
  const scripts = fs.readdirSync(path.join(skill, 'scripts')).map((f) => fs.readFileSync(path.join(skill, 'scripts', f), 'utf8')).join('\n').replaceAll("\\'", "'");
  for (const message of quoted) assert.ok(scripts.includes(message), message);
});
test('the README picture shows the hand-worked total', () => {
  assert.match(fs.readFileSync(path.join(root, 'docs/leaky-shop.svg'), 'utf8'), /419\.02 USD wrong/);
  assert.match(fs.readFileSync(path.join(root, 'docs/leaky-shop.svg'), 'utf8'), /50\.00 NGN/);
});
const skip = new Set(['.git', 'node_modules']);
const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (skip.has(e.name) ? [] : e.isDirectory() ? files(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const holding = (pattern) => files(root).filter((file) => pattern.test(fs.readFileSync(file, 'utf8'))).map((file) => path.relative(root, file));

test('no file holds anything that looks like a whole key, not even a fake one', () => {
  assert.deepEqual(holding(/\b((sk|rk|pk)_(test|live)|whsec)_\w/), []);
});
test('the old name of this repo is gone', () => {
  // The brackets keep this line from finding itself.
  assert.deepEqual(holding(/pelumibabs[/]skills|pelumibabs-[s]kills|\bcd [s]kills\b/), []);
});
