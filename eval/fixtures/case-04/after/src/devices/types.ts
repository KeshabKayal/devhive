export interface Device {
  id: string;
  name: string;
}

export interface Reading {
  celsius: number;
  takenAt: Date;
}

export interface DeviceStore {
  devices(siteId: string): Promise<Device[]>;
  readings(deviceId: string, options: { newestFirst: true; limit: number }): Promise<Reading[]>;
}
