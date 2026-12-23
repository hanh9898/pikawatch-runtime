export function getUser(id: string) {
  return db.find(id);
}
