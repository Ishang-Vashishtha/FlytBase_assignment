import { describe, expect, it } from 'vitest';
import { APPROACH_RADIUS, APPROACH_SPEED, AUTO_LAND_BATTERY, CRUISE_HEIGHT, CRUISE_SPEED, Drone } from '../src/drone';
import { distanceM } from '../src/geo';

const home = { latitude: 18.5613, longitude: 73.6944 };
const make = () => new Drone({ id: 'drone-1', name: 'Drone 1', dockId: 'dock-1', home, homeElevation: 560, heading: 45 });

describe('Drone', () => {
  it('takes off, reaches cruise height, then flies away on its fixed heading', () => {
    const d = make();
    expect(d.command({ deviceId: 'drone-1', type: 'takeoff' })).toEqual({ ok: true });
    expect(d.status).toBe('taking_off');
    for (let i = 0; i < 20; i++) d.tick(0.5);
    expect(d.height).toBe(CRUISE_HEIGHT);
    expect(d.status).toBe('in_flight');

    let last = 0;
    for (let i = 0; i < 10; i++) {
      d.tick(0.5);
      const dist = distanceM(home, { latitude: d.latitude, longitude: d.longitude });
      expect(dist).toBeGreaterThan(last);
      last = dist;
    }
    expect(last).toBeCloseTo(50, 0);
    expect(d.attitude().yaw).toBe(45);
    expect(d.globalPosition().home_position.distance).toBeCloseTo(last, 6);
  });

  it('refuses takeoff while airborne and land while on the ground', () => {
    const d = make();
    expect(d.command({ deviceId: 'drone-1', type: 'land' })).toEqual({ ok: false, error: 'not_in_air' });
    d.command({ deviceId: 'drone-1', type: 'takeoff' });
    expect(d.command({ deviceId: 'drone-1', type: 'takeoff' })).toEqual({ ok: false, error: 'not_on_ground' });
  });

  it('on land, flies back to the dock at cruise height, slows on approach, then descends', () => {
    const d = make();
    d.command({ deviceId: 'drone-1', type: 'takeoff' });
    for (let i = 0; i < 40; i++) d.tick(0.5);
    const away = distanceM(home, { latitude: d.latitude, longitude: d.longitude });
    expect(away).toBeGreaterThan(APPROACH_RADIUS * 2);
    expect(d.command({ deviceId: 'drone-1', type: 'land' })).toEqual({ ok: true });
    expect(d.status).toBe('landing');

    // Return leg: level flight towards the dock, facing it (outbound heading 45 -> ~225 back).
    d.tick(0.5);
    expect(d.height).toBe(CRUISE_HEIGHT);
    expect(d.hSpeed).toBe(CRUISE_SPEED);
    expect(d.attitude().yaw).toBeCloseTo(225, 0);
    expect(distanceM(home, { latitude: d.latitude, longitude: d.longitude })).toBeLessThan(away);

    // Approach: slows down inside the approach radius, still at cruise height.
    let sawApproach = false;
    for (let i = 0; i < 200 && (d.latitude !== home.latitude || d.longitude !== home.longitude); i++) {
      d.tick(0.5);
      if (d.hSpeed === APPROACH_SPEED) sawApproach = true;
      expect(d.height).toBe(CRUISE_HEIGHT);
    }
    expect(sawApproach).toBe(true);
    expect(d.latitude).toBe(home.latitude);
    expect(d.longitude).toBe(home.longitude);

    // Descent on the dock.
    for (let i = 0; i < 25 && d.status !== 'standby'; i++) d.tick(0.5);
    expect(d.status).toBe('standby');
    expect(d.height).toBe(0);
    expect(d.latitude).toBe(home.latitude);
    expect(d.longitude).toBe(home.longitude);
    expect(d.flightStatus().in_air).toBe(false);
    expect(d.drainAlerts().map((a) => a.code)).toEqual(['TAKEOFF', 'LANDED']);
  });

  it('landing during takeoff descends straight onto the dock', () => {
    const d = make();
    d.command({ deviceId: 'drone-1', type: 'takeoff' });
    for (let i = 0; i < 4; i++) d.tick(0.5);
    d.command({ deviceId: 'drone-1', type: 'land' });
    for (let i = 0; i < 20 && d.status !== 'standby'; i++) d.tick(0.5);
    expect(d.status).toBe('standby');
    expect(d.latitude).toBe(home.latitude);
    expect(d.longitude).toBe(home.longitude);
  });

  it('prompts owner at minimum required battery, returns to dock on timeout/confirm, and allows continue until critical battery', () => {
    let now = 1_000_000;
    const d = make();
    d.command({ deviceId: 'drone-1', type: 'takeoff' });
    for (let i = 0; i < 60; i++) d.tick(0.5, now); // ~200m from dock
    expect(d.status).toBe('in_flight');
    const minReq = d.requiredBatteryToDockPct();
    expect(minReq).toBeGreaterThan(2);

    // Drop battery to threshold -> triggers RTH decision prompt and pauses outbound motion
    d.battery = minReq + 0.2;
    for (let i = 0; i < 20 && !d.rthPrompt; i++) d.tick(0.5, now);
    expect(d.rthPrompt).not.toBeNull();
    expect(d.status).toBe('in_flight');
    const latBeforeWait = d.latitude;
    d.tick(0.5, now + 5_000);
    expect(d.rthPrompt).not.toBeNull();
    expect(d.latitude).toBe(latBeforeWait);
    const promptAlerts = d.drainAlerts();
    expect(promptAlerts.some((a) => a.code === 'LOW_BATTERY_RTH_PROMPT')).toBe(true);

    // Timeout (15s elapsed without owner reply) defaults to Return to Dock
    d.tick(0.5, now + 15_001);
    expect(d.rthPrompt).toBeNull();
    expect(d.status).toBe('landing');
    expect(d.landInPlace).toBe(false);
    expect(d.flightStatus().return_reason).toBe('low_battery');
    expect(d.drainAlerts().some((a) => a.code === 'LOW_BATTERY_RTH')).toBe(true);

    // Completes return flight all the way back to the dock
    for (let i = 0; i < 200 && d.status !== 'standby'; i++) d.tick(0.5, now + 20_000);
    expect(d.status).toBe('standby');
    expect(d.latitude).toBe(home.latitude);
    expect(d.longitude).toBe(home.longitude);

    // Owner choosing "Keep Flying" continues outbound until critical battery (5%) lands in place
    const d2 = make();
    d2.command({ deviceId: 'drone-1', type: 'takeoff' });
    for (let i = 0; i < 60; i++) d2.tick(0.5, now);
    d2.battery = d2.requiredBatteryToDockPct() + 0.2;
    for (let i = 0; i < 20 && !d2.rthPrompt; i++) d2.tick(0.5, now);
    expect(d2.rthPrompt).not.toBeNull();

    d2.command({ deviceId: 'drone-1', type: 'rth_continue' });
    expect(d2.rthPrompt).toBeNull();
    expect(d2.status).toBe('in_flight');
    d2.tick(0.5, now + 1_000);
    expect(d2.rthPrompt).toBeNull();
    expect(d2.status).toBe('in_flight');

    d2.battery = AUTO_LAND_BATTERY;
    d2.tick(0.5, now + 2_000);
    expect(d2.status).toBe('landing');
    expect(d2.landInPlace).toBe(true);
    expect(d2.drainAlerts().some((a) => a.code === 'CRITICAL_BATTERY')).toBe(true);
  });

  it('reset puts the drone back on the dock with a full battery', () => {
    const d = make();
    d.command({ deviceId: 'drone-1', type: 'takeoff' });
    for (let i = 0; i < 40; i++) d.tick(0.5);
    d.reset();
    expect(d.status).toBe('standby');
    expect(d.battery).toBe(100);
    expect(d.latitude).toBe(home.latitude);
    expect(d.longitude).toBe(home.longitude);
    expect(d.height).toBe(0);
    expect(d.attitude().yaw).toBe(45);
  });
});
