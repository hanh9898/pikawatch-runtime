export function find(id: string): User {
  return users.get(id) as User;
}
