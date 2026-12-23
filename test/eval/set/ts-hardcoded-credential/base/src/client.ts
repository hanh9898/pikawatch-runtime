export function client() {
  const apiKey = process.env.API_KEY;
  return new Client(apiKey);
}
