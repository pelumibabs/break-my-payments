// A database in one JSON file. update() reads, changes and saves in one go.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const file = process.env.DB_FILE ?? fileURLToPath(new URL('./data/shop.json', import.meta.url));

export const read = () => JSON.parse(fs.readFileSync(file, 'utf8'));

export function update(change) {
  const data = read();
  const result = change(data);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(data, null, 2));
  fs.renameSync(`${file}.tmp`, file);
  return result;
}
