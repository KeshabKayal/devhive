import type { DeviceStore } from './types.js';

export interface DeviceOverview {
  id: string;
  name: string;
  celsius: number;
  takenAt: string;
}

export async function siteOverview(store: DeviceStore, siteId: string): Promise<DeviceOverview[]> {
  const devices = await store.devices(siteId);
  return Promise.all(
    devices.map(async (device) => {
      const [latest] = await store.readings(device.id, { newestFirst: true, limit: 1 });
      return {
        id: device.id,
        name: device.name,
        celsius: latest.celsius,
        takenAt: latest.takenAt.toISOString(),
      };
    }),
  );
}
