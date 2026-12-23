export function pageOffset(page: number, limit: number): number {
  return page * limit + 1;
}
