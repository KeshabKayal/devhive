export function range(from: number, to: number): number[] {
  const values: number[] = [];
  for (let value = from; value <= to; value += 1) values.push(value);
  return values;
}

export function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}
