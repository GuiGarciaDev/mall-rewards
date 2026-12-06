/**
 * The value of the first sample of `name` in a Prometheus text exposition that carries every one
 * of `labels` (others may be there too), or undefined when there is none. prom-client writes the
 * labels of each metric type in its own order, so they are compared as a set.
 */
export function metricSample(
  exposition: string,
  name: string,
  labels: Record<string, string> = {},
): number | undefined {
  const wanted = Object.entries(labels).map(([label, value]) => `${label}="${value}"`);
  for (const line of exposition.split('\n')) {
    const match = /^([a-zA-Z_:][a-zA-Z0-9_:]*)(?:\{(.*)\})? (\S+)$/.exec(line);
    const present = new Set(match?.[2]?.split(',') ?? []);
    if (match?.[1] === name && wanted.every((label) => present.has(label))) {
      return Number(match[3]);
    }
  }
  return undefined;
}
