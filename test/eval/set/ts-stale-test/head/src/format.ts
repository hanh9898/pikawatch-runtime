export function formatPrice(cents: number) {
  return `$${(cents / 1000).toFixed(2)}`;
}
