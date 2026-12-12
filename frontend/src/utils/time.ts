let serverClockOffsetMs = 0;

export function syncServerTime(serverTime: number | undefined): void {
  if (typeof serverTime === 'number' && Number.isFinite(serverTime) && serverTime > 0) {
    serverClockOffsetMs = serverTime - Date.now();
  }
}

export function syncedNow(): number {
  return Date.now() + serverClockOffsetMs;
}

export function resetServerTimeSync(): void {
  serverClockOffsetMs = 0;
}

export function formatElapsed(startMs: number, endMs: number): string {
  const totalSec = Math.max(0, Math.floor((endMs - startMs) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

export function formatClockTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}
