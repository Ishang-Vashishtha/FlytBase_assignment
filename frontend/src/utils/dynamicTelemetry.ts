import type { DeviceData } from '../store/telemetry.store';

export interface DynamicTelemetryField {
  id: string;
  attribute: string;
  label: string;
  value: string;
  updatedAt?: number;
}

const KNOWN_KEYS: Record<string, Set<string>> = {
  heartbeat: new Set(['connected', 'system_time', 'device_heartbeat_timestamp', 'link_quality']),
  global_position: new Set(['position', 'speed', 'home_position', 'timestamp']),
  attitude: new Set(['roll', 'pitch', 'yaw']),
  battery: new Set(['percent', 'voltage', 'temperature', 'remaining_flight_time']),
  flight_status: new Set(['flight_status', 'mode', 'in_air', 'armed', 'return_reason', 'rth_prompt']),
  video: new Set(['enabled', 'url', 'mode']),
  dock: new Set(['status', 'dock_location', 'weather', 'timestamp']),
};

const SKIP_META_KEYS = new Set(['timestamp', 'system_time', 'updatedAt']);

function humanizeKey(raw: string): string {
  return raw
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function formatPrimitive(v: unknown): string {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '—';
    return Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/\.?0+$/, '');
  }
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (v === null || v === undefined) return '—';
  return String(v);
}

function flattenEntries(
  attribute: string,
  value: unknown,
  prefix: string,
  updatedAt: number | undefined,
  out: DynamicTelemetryField[],
  depth = 0,
): void {
  if (value === null || value === undefined) return;
  if (typeof value !== 'object') {
    out.push({
      id: `${attribute}:${prefix || 'value'}`,
      attribute,
      label: prefix ? `${humanizeKey(attribute)} · ${humanizeKey(prefix)}` : humanizeKey(attribute),
      value: formatPrimitive(value),
      updatedAt,
    });
    return;
  }
  if (Array.isArray(value)) {
    const rendered = value.map((item) => (typeof item === 'object' ? JSON.stringify(item) : formatPrimitive(item))).join(', ');
    out.push({
      id: `${attribute}:${prefix || 'list'}`,
      attribute,
      label: prefix ? `${humanizeKey(attribute)} · ${humanizeKey(prefix)}` : humanizeKey(attribute),
      value: rendered || '[]',
      updatedAt,
    });
    return;
  }

  const obj = value as Record<string, unknown>;
  for (const [k, v] of Object.entries(obj)) {
    if (SKIP_META_KEYS.has(k)) continue;
    const nextPrefix = prefix ? `${prefix} ${k}` : k;
    if (v !== null && typeof v === 'object' && !Array.isArray(v) && depth < 2) {
      flattenEntries(attribute, v, nextPrefix, updatedAt, out, depth + 1);
    } else {
      out.push({
        id: `${attribute}:${nextPrefix}`,
        attribute,
        label: `${humanizeKey(attribute)} · ${humanizeKey(nextPrefix)}`,
        value: Array.isArray(v)
          ? v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : formatPrimitive(x))).join(', ')
          : typeof v === 'object' && v !== null
            ? JSON.stringify(v)
            : formatPrimitive(v),
        updatedAt,
      });
    }
  }
}

export function extractDynamicTelemetryFields(drone: DeviceData | undefined): DynamicTelemetryField[] {
  if (!drone) return [];
  const fields: DynamicTelemetryField[] = [];
  const timestamps = drone.updatedAt ?? {};

  // 1. Any extra unexpected keys inside built-in drone attributes
  for (const [attr, known] of Object.entries(KNOWN_KEYS)) {
    if (attr === 'dock') continue;
    const payload = (drone as unknown as Record<string, unknown>)[attr];
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) continue;
    for (const [k, v] of Object.entries(payload as Record<string, unknown>)) {
      if (known.has(k) || SKIP_META_KEYS.has(k)) continue;
      flattenEntries(attr, v, k, timestamps[attr], fields, 1);
    }
  }

  // 2. Completely custom dynamic telemetry attributes
  for (const [attr, payload] of Object.entries(drone.custom ?? {})) {
    flattenEntries(attr, payload, '', timestamps[attr], fields, 0);
  }

  return fields;
}
