const counters = new Map<string, number>();
const timings = new Map<string, number[]>();
const MAX_SAMPLES = 1_000;

export const metrics = {
  increment(name: string): void {
    counters.set(name, (counters.get(name) ?? 0) + 1);
  },
  timing(name: string, ms: number): void {
    const samples = timings.get(name) ?? [];
    samples.push(ms);
    if (samples.length > MAX_SAMPLES) samples.shift();
    timings.set(name, samples);
  },
};
