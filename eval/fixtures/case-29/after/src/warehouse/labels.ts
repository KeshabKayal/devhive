import { pad, range } from '../lib/numbers.js';
import { rackName, type Rack } from './racks.js';

export function shelfLabels(rack: Rack): string[] {
  return range(1, rack.shelves).map((shelf) => `${rackName(rack)}-${pad(shelf, 2)}`);
}

export function labelSheet(racks: Rack[]): string {
  return racks.flatMap(shelfLabels).join('\n');
}
