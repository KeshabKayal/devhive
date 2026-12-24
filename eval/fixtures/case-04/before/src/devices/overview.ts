import type { DeviceStore } from './types.js';

export interface DeviceOverview {
  id: string;
  name: string;
}

export async function siteOverview(store: DeviceStore, siteId: string): Promise<DeviceOverview[]> {
  const devices = await store.devices(siteId);
  return devices.map((device) => ({ id: device.id, name: device.name }));
}
