import { join } from 'node:path';
export function resolveFile(base: string, name: string) {
  const safe = name.replace(/[^a-z0-9.]/gi, '');
  return join(base, safe);
}
