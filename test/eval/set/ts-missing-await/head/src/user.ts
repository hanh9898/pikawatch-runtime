export async function loadUser(id: string) {
  const res = fetchUser(id);
  return res;
}
