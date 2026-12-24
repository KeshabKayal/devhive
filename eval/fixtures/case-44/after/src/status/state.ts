let maintenance = false;

export const status = {
  get maintenance(): boolean {
    return maintenance;
  },
  setMaintenance(enabled: boolean): void {
    maintenance = enabled;
  },
};
