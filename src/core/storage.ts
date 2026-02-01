import { promises as fs } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = resolve(__dirname, '../../data');

export async function readJSON<T>(relativePath: string): Promise<T | null> {
  const fullPath = resolve(DATA_DIR, relativePath);
  try {
    const content = await fs.readFile(fullPath, 'utf-8');
    return JSON.parse(content) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw err;
  }
}

export async function writeJSON<T>(relativePath: string, data: T): Promise<void> {
  const fullPath = resolve(DATA_DIR, relativePath);
  await fs.mkdir(dirname(fullPath), { recursive: true });
  await fs.writeFile(fullPath, JSON.stringify(data, null, 2), 'utf-8');
}

export async function appendJSON<T>(relativePath: string, item: T): Promise<void> {
  const existing = await readJSON<T[]>(relativePath);
  const arr = existing ?? [];
  arr.push(item);
  await writeJSON(relativePath, arr);
}

export async function listFiles(relativePath: string): Promise<string[]> {
  const fullPath = resolve(DATA_DIR, relativePath);
  try {
    return await fs.readdir(fullPath);
  } catch {
    return [];
  }
}
