import { useState } from 'react';
import type { DeviceInfo } from '@cockpit/protocol';
import { useTelemetryStore } from '../store/telemetry.store';
import { deviceRowTestId } from '../testids';

export interface DeviceListProps {
  visibleDeviceIds?: string[];
  title?: string;
  collapsible?: boolean;
  defaultCollapsed?: boolean;
}

/** One row per drone, with its dock folded in: this is what an operator thinks of as "a site". */
export function DeviceList({
  visibleDeviceIds,
  title = 'Devices',
  collapsible = false,
  defaultCollapsed = false,
}: DeviceListProps = {}) {
  const [open, setOpen] = useState(!defaultCollapsed);
  const allDevices = useTelemetryStore((s) => s.devices);
  const visibleSet = visibleDeviceIds ? new Set(visibleDeviceIds) : null;
  const devices = visibleSet ? allDevices.filter((d) => visibleSet.has(d.id)) : allDevices;
  const selected = useTelemetryStore((s) => s.selectedDeviceId);
  const select = useTelemetryStore((s) => s.select);
  const panTo = useTelemetryStore((s) => s.panTo);
  const data = useTelemetryStore((s) => s.data);
  const docks = new Map<string, DeviceInfo>(devices.filter((d) => d.type === 'dock').map((d) => [d.id, d]));
  const drones = devices.filter((d) => d.type === 'drone');

  return (
    <section className="panel">
      {collapsible ? (
        <h2 className="panel-title">
          <button
            type="button"
            className="panel-collapse-trigger"
            onClick={() => setOpen((v) => !v)}
            aria-expanded={open}
            data-testid="devices-panel-toggle"
          >
            <span>{open ? '▾' : '▸'} {title} ({drones.length})</span>
          </button>
        </h2>
      ) : (
        <h2>{title}</h2>
      )}
      {open && (
        <ul className="device-list">
        {drones.map((drone) => {
          const dock = drone.dockId ? docks.get(drone.dockId) : undefined;
          const dd = data[drone.id];
          const dockData = dock ? data[dock.id] : undefined;
          const flight = dd?.flight_status?.flight_status;
          const returnReason = dd?.flight_status?.return_reason;
          const batteryPct = dd?.battery?.percent;
          const isLowBattRth =
            flight === 'landing' && (returnReason === 'low_battery' || (batteryPct !== undefined && batteryPct <= 20));
          const dockStatus = dockData?.dock?.status;
          return (
            <li
              key={drone.id}
              data-testid={deviceRowTestId(drone.id)}
              className={`device-row ${selected === drone.id ? 'selected' : ''}`}
              onClick={() => {
                select(drone.id);
                panTo(drone.id);
              }}
            >
              <div className="device-main">
                <span className="device-name">{drone.name}</span>
                {dock && <span className="device-sub">{dock.name}</span>}
              </div>
              <div className="device-pills">
                {isLowBattRth && (
                  <span
                    className="pill pill-low-battery-rth"
                    title="Battery low — heading back to dock station"
                    data-testid={`low-battery-rth-${drone.id}`}
                  >
                    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <rect x="2" y="7" width="18" height="10" rx="2" />
                      <line x1="22" y1="11" x2="22" y2="13" />
                      <line x1="6" y1="10" x2="6" y2="14" />
                    </svg>
                    <span>Low Batt · RTH</span>
                  </span>
                )}
                {dock && <span className={`pill pill-${dockStatus ?? 'unknown'}`}>dock {dockStatus ?? '—'}</span>}
                <span className={`pill pill-${flight ?? 'unknown'}`}>{flight ?? '—'}</span>
              </div>
            </li>
          );
        })}
        {drones.length === 0 && (
          <li className="muted">
            {visibleDeviceIds ? 'No drones assigned to this incident' : 'No drones yet — add one from the control dashboard'}
          </li>
        )}
        </ul>
      )}
    </section>
  );
}
