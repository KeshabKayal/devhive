const flags = new Map<string, boolean>([
  ['bulk-edit', false],
  ['new-editor', false],
]);

export const flagStore = {
  all: (): Record<string, boolean> => Object.fromEntries(flags),
  has: (name: string): boolean => flags.has(name),
  set: (name: string, enabled: boolean): void => void flags.set(name, enabled),
};
