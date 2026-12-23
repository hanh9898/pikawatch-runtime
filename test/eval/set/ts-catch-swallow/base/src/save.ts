export function save(path: string, data: string) {
  try {
    writeFileSync(path, data);
  } catch (error) {
    throw error;
  }
}
