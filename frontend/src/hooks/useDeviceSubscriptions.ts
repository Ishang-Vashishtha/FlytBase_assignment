import { useEffect, useMemo } from 'react';
import { DOCK_ATTRIBUTES, DRONE_ATTRIBUTES, topic } from '@cockpit/protocol';
import type { DeviceInfo, TelemetryAttribute } from '@cockpit/protocol';
import { socketClient } from '../socket/socket-client';
import { useTelemetryStore } from '../store/telemetry.store';

export function useDeviceSubscriptions(devices: DeviceInfo[], orgId: string): void {
  const applyPayload = useTelemetryStore((s) => s.applyPayload);

  const subscriptionKey = useMemo(
    () =>
      devices
        .map((d) => {
          const base = d.type === 'drone' ? DRONE_ATTRIBUTES : DOCK_ATTRIBUTES;
          const attrs = Array.from(new Set([...base, ...(d.telemetryAttributes ?? [])])).sort();
          return `${d.id}:${attrs.join(',')}`;
        })
        .join('|'),
    [devices],
  );

  useEffect(() => {
    const unsubs: Array<() => void> = [];
    for (const d of devices) {
      const base: readonly string[] = d.type === 'drone' ? DRONE_ATTRIBUTES : DOCK_ATTRIBUTES;
      const attrs = Array.from(new Set([...base, ...(d.telemetryAttributes ?? [])]));
      for (const attr of attrs) {
        unsubs.push(
          socketClient.subscribe(topic(orgId, d.id, attr as TelemetryAttribute), (payload) =>
            applyPayload(d.id, attr as TelemetryAttribute, payload),
          ),
        );
      }
    }
    return () => {
      for (const u of unsubs) u();
    };
  }, [subscriptionKey, orgId, applyPayload]);
}
