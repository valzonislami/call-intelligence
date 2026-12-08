export function toTimestamp(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;

  return [hours, minutes, secs].map((part) => String(part).padStart(2, '0')).join(':');
}

export function fromTimestamp(timestamp: string): number {
  const parts = timestamp.split(':').map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) {
    throw new Error(`Invalid timestamp: ${timestamp}`);
  }
  const [hours = 0, minutes = 0, seconds = 0] = parts;
  if (!parts.every(Number.isInteger) || hours < 0 || minutes < 0 || minutes > 59 || seconds < 0 || seconds > 59) {
    throw new Error(`Invalid timestamp: ${timestamp}`);
  }
  return hours * 3600 + minutes * 60 + seconds;
}

export async function timed<T>(
  label: string,
  timings: Record<string, number>,
  fn: () => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  try {
    return await fn();
  } finally {
    timings[label] = Date.now() - startedAt;
  }
}
