import { join } from 'node:path';
export function resolveFile(base: string, name: string) {
  return join(base, name);
}
