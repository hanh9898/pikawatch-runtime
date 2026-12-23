function sumPrices(items: Item[]) {
  let total = 0;
  for (const item of items) total += item.price;
  return total;
}
export function report(items: Item[]) {
  return sumPrices(items);
}
