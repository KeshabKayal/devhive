export interface Rack {
  aisle: string;
  number: number;
  shelves: number;
}

export function rackName(rack: Rack): string {
  return `${rack.aisle}-${rack.number}`;
}
