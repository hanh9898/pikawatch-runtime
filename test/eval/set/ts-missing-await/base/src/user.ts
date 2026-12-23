export async function loadUser(id: string) {
  const res = await fetchUser(id);
  return res;
}
