export function find(id: string): User | null {
  return users.get(id) ?? null;
}
