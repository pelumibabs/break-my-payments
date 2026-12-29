// Reads the map of the app that Claude writes after finding the payment code.
import fs from 'node:fs';
import path from 'node:path';

export function loadMap(file, { provider } = {}) {
  const map = JSON.parse(fs.readFileSync(file, 'utf8'));
  map.dir = path.resolve(path.dirname(file), map.dir ?? '.');
  if (provider) map.provider = provider;
  const problems = [];
  const need = (ok, message) => { if (!ok) problems.push(message); };
  need(fs.existsSync(map.dir), `dir: ${map.dir} does not exist`);
  need(['stripe', 'paystack'].includes(map.provider), 'provider: must be "stripe" or "paystack"');
  need(Array.isArray(map.app?.start) && map.app.start.length, 'app.start: must be a list, such as ["node", "server.js"]');
  need(map.database?.type, 'database.type: must be "json", "sqlite" or "postgres"');
  need(Number.isInteger(map.price?.amount) && map.price?.currency, 'price: needs a whole number amount in the smallest unit, and a currency');
  need(map.flow?.pay?.method && map.flow?.pay?.path, 'flow.pay: needs the request that pays');
  need(!map.rounding || Number.isInteger(map.rounding.amount), 'rounding: needs a whole number amount in the smallest unit');
  if (map.confine) { map.confine = path.resolve(path.dirname(file), map.confine); need(fs.existsSync(map.confine), `confine: ${map.confine} does not exist`); }
  if (problems.length) throw new Error(`The map has problems:\n  ${problems.join('\n  ')}`);

  map.name ??= path.basename(map.dir);
  map.price.currency = map.price.currency.toLowerCase();
  if (map.database.type !== 'postgres' && map.database.source) map.database.source = path.resolve(map.dir, map.database.source);
  if (map.database.source?.startsWith('env:')) map.database.source = findSetting(map.dir, map.database.source.slice(4));
  map.code = Object.fromEntries(Object.entries(map.code ?? {}).map(([id, spot]) => [id, locate(map.dir, spot)]));
  return map;
}

// Finds the real line for a snippet, so a report can only point at code that is there.
function locate(dir, spot) {
  const file = path.join(dir, spot.file);
  if (!fs.existsSync(file)) return { ...spot, line: null };
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const at = lines.findIndex((line) => line.includes(spot.find));
  return { ...spot, line: at === -1 ? null : at + 1, text: lines[at]?.trim() };
}

function findSetting(dir, name) {
  if (process.env[name]) return process.env[name];
  for (const file of ['.env.local', '.env.development', '.env']) {
    const full = path.join(dir, file);
    const line = fs.existsSync(full) && fs.readFileSync(full, 'utf8').split('\n').find((l) => l.replace(/^export\s+/, '').startsWith(`${name}=`));
    if (line) return line.slice(line.indexOf('=') + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
  }
  throw new Error(`database.source: ${name} is not set in the environment or in a .env file`);
}

// Fills {{name}} everywhere in a value.
export function fill(value, vars) {
  if (typeof value === 'string') {
    return value.replace(/\{\{(\w+)\}\}/g, (_, name) => {
      if (vars[name] === undefined) throw new Error(`{{${name}}} is not known at this point`);
      return vars[name];
    });
  }
  if (Array.isArray(value)) return value.map((v) => fill(v, vars));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v, vars)]));
  return value;
}
