import { find } from './lookup';
export function handle(id: string) {
  return find(id).name;
}
