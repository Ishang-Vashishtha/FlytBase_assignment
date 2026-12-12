import type {
  AlertPayload,
  AttitudePayload,
  BatteryPayload,
  Command,
  CommandAck,
  DroneSnapshot,
  FlightReturnReason,
  FlightRthPrompt,
  FlightStatus,
  FlightStatusPayload,
  GlobalPositionPayload,
  HeartbeatPayload,
} from '@cockpit/protocol';
import { bearingDeg, destination, distanceM, type LatLon } from './geo.js';

export const CRUISE_SPEED = 10;
export const CLIMB_RATE = 3;
export const CRUISE_HEIGHT = 30;
export const BATTERY_DRAIN_PER_SEC = 0.1;
export const AUTO_LAND_BATTERY = 5;
export const LOW_BATTERY_WARN = 20;
/** Reserve percentage kept on top of calculated return consumption so the drone reaches dock cleanly. */
export const RTH_BATTERY_RESERVE = 2;
/** Default wall-clock decision window before low-battery drone automatically returns to dock. */
export const RTH_PROMPT_TIMEOUT_MS = 15_000;
/** Within this distance of the dock a returning drone slows to APPROACH_SPEED. */
export const APPROACH_RADIUS = 30;
export const APPROACH_SPEED = 2;
/** Closer than this, the drone snaps onto the dock and starts descending. */
export const ARRIVE_DISTANCE = 1;

export interface DroneOptions {
  id: string;
  name: string;
  dockId: string;
  home: LatLon;
  homeElevation: number;
  heading: number;
}

export class Drone {
  readonly id: string;
  readonly name: string;
  readonly dockId: string;
  readonly home: LatLon;
  readonly homeElevation: number;
  readonly heading: number;

  status: FlightStatus = 'standby';
  latitude: number;
  longitude: number;
  height = 0;
  hSpeed = 0;
  vSpeed = 0;
  battery = 100;
  gpsSats = 18;
  roll = 0;
  pitch = 0;
  landedAtSimTime: number | null = null;
  /** Current yaw. Equals `heading` outbound; points at the dock while returning. */
  yaw: number;
  /** True for a critical-battery landing: descend where the drone is instead of returning. */
  landInPlace = false;
  returnReason?: FlightReturnReason;
  rthPrompt: FlightRthPrompt | null = null;

  private simTime = 0;
  private lowBatteryWarned = false;
  private rthTriggered = false;
  private rthContinueOverride = false;
  private pendingAlerts: AlertPayload[] = [];

  constructor(opts: DroneOptions) {
    this.id = opts.id;
    this.name = opts.name;
    this.dockId = opts.dockId;
    this.home = { ...opts.home };
    this.homeElevation = opts.homeElevation;
    this.heading = opts.heading;
    this.latitude = opts.home.latitude;
    this.longitude = opts.home.longitude;
    this.yaw = opts.heading;
  }

  get inAir(): boolean {
    return this.status !== 'standby';
  }

  command(cmd: Command): CommandAck {
    if (cmd.type === 'takeoff') {
      if (this.status !== 'standby') return { ok: false, error: 'not_on_ground' };
      this.status = 'taking_off';
      this.landedAtSimTime = null;
      this.landInPlace = false;
      this.returnReason = undefined;
      this.rthTriggered = false;
      this.rthContinueOverride = false;
      this.rthPrompt = null;
      this.yaw = this.heading;
      this.alert('info', 'TAKEOFF', `${this.name} taking off`);
      return { ok: true };
    }
    if (cmd.type === 'land') {
      if (this.status !== 'taking_off' && this.status !== 'in_flight') return { ok: false, error: 'not_in_air' };
      this.status = 'landing';
      this.landInPlace = false;
      this.rthPrompt = null;
      this.returnReason = 'manual';
      return { ok: true };
    }
    if (cmd.type === 'rth_confirm') {
      if (!this.inAir || this.status === 'landing') return { ok: false, error: 'not_in_air' };
      this.rthPrompt = null;
      this.status = 'landing';
      this.landInPlace = false;
      this.returnReason = 'low_battery';
      this.alert('warning', 'LOW_BATTERY_RTH', `${this.name} returning to dock (owner confirmed)`);
      return { ok: true };
    }
    if (cmd.type === 'rth_continue') {
      if (!this.inAir || this.status === 'landing') return { ok: false, error: 'not_in_air' };
      this.rthPrompt = null;
      this.rthContinueOverride = true;
      this.alert('info', 'RTH_DEFERRED', `${this.name} continuing flight on low battery (owner override)`);
      return { ok: true };
    }
    return { ok: false, error: 'unknown command' };
  }

  tick(dtSec: number, now = Date.now()): void {
    this.simTime += dtSec;
    this.hSpeed = 0;
    this.vSpeed = 0;

    if (this.rthPrompt) {
      if (now >= this.rthPrompt.expiresAt) {
        this.rthPrompt = null;
        this.status = 'landing';
        this.landInPlace = false;
        this.returnReason = 'low_battery';
        this.alert('warning', 'LOW_BATTERY_RTH', `${this.name} returning to dock (timer expired)`);
      } else {
        // Hold steady in air during decision timer so high sim speeds don't burn battery before owner clicks.
        this.roll = 2 * Math.sin(this.simTime * 0.7);
        this.pitch = Math.sin(this.simTime * 0.9);
        return;
      }
    }

    switch (this.status) {
      case 'taking_off': {
        this.vSpeed = CLIMB_RATE;
        this.height = Math.min(CRUISE_HEIGHT, this.height + CLIMB_RATE * dtSec);
        if (this.height >= CRUISE_HEIGHT) this.status = 'in_flight';
        break;
      }
      case 'in_flight': {
        this.hSpeed = CRUISE_SPEED;
        const next = destination({ latitude: this.latitude, longitude: this.longitude }, this.heading, CRUISE_SPEED * dtSec);
        this.latitude = next.latitude;
        this.longitude = next.longitude;
        break;
      }
      case 'landing': {
        if (!this.landInPlace && !this.atDock()) {
          this.returnToDock(dtSec);
          break;
        }
        this.vSpeed = -CLIMB_RATE;
        this.height = Math.max(0, this.height - CLIMB_RATE * dtSec);
        if (this.height <= 0) {
          this.status = 'standby';
          this.returnReason = undefined;
          this.landedAtSimTime = this.simTime;
          this.alert('info', 'LANDED', `${this.name} landed`);
        }
        break;
      }
      case 'standby':
        break;
    }

    if (this.inAir) {
      this.battery = Math.max(0, this.battery - BATTERY_DRAIN_PER_SEC * dtSec);
      if (this.battery <= LOW_BATTERY_WARN && !this.lowBatteryWarned) {
        this.lowBatteryWarned = true;
        this.alert('warning', 'LOW_BATTERY', `${this.name} battery at ${Math.round(this.battery)}%`);
      }
      const dist = distanceM({ latitude: this.latitude, longitude: this.longitude }, this.home);
      const minReq = this.requiredBatteryToDockPct();
      if (
        this.status !== 'landing' &&
        dist > ARRIVE_DISTANCE &&
        this.battery <= minReq &&
        !this.rthTriggered &&
        !this.rthContinueOverride
      ) {
        this.rthTriggered = true;
        this.rthPrompt = {
          requestedAt: now,
          expiresAt: now + RTH_PROMPT_TIMEOUT_MS,
          batteryPct: Math.round(this.battery * 10) / 10,
          requiredPct: Math.round(minReq * 10) / 10,
        };
        this.alert(
          'warning',
          'LOW_BATTERY_RTH_PROMPT',
          `${this.name} at minimum dock battery (${Math.round(this.battery)}%) — return to dock in 15s unless overridden`,
        );
      }
      if (this.battery <= AUTO_LAND_BATTERY && this.status !== 'landing') {
        this.rthPrompt = null;
        this.status = 'landing';
        this.landInPlace = true;
        this.returnReason = 'critical_battery';
        this.alert('error', 'CRITICAL_BATTERY', `${this.name} critical battery, auto-landing`);
      }
      this.roll = 2 * Math.sin(this.simTime * 0.7);
      this.pitch = this.status === 'in_flight' ? -5 + Math.sin(this.simTime * 0.5) : Math.sin(this.simTime * 0.9);
    } else {
      this.roll = 0;
      this.pitch = 0;
    }
  }

  requiredBatteryToDockPct(): number {
    const dist = distanceM({ latitude: this.latitude, longitude: this.longitude }, this.home);
    const cruiseDist = Math.max(0, dist - APPROACH_RADIUS);
    const approachDist = Math.min(dist, APPROACH_RADIUS);
    const returnSec = cruiseDist / CRUISE_SPEED + approachDist / APPROACH_SPEED + this.height / CLIMB_RATE;
    return Math.min(100, returnSec * BATTERY_DRAIN_PER_SEC + RTH_BATTERY_RESERVE);
  }

  reset(): void {
    this.status = 'standby';
    this.latitude = this.home.latitude;
    this.longitude = this.home.longitude;
    this.height = 0;
    this.hSpeed = 0;
    this.vSpeed = 0;
    this.battery = 100;
    this.roll = 0;
    this.pitch = 0;
    this.landedAtSimTime = null;
    this.landInPlace = false;
    this.returnReason = undefined;
    this.rthPrompt = null;
    this.yaw = this.heading;
    this.lowBatteryWarned = false;
    this.rthTriggered = false;
    this.rthContinueOverride = false;
    this.pendingAlerts = [];
  }

  heartbeat(now = Date.now()): HeartbeatPayload {
    const away = distanceM(this.home, {
      latitude: this.latitude,
      longitude: this.longitude,
    });
    return {
      connected: true,
      system_time: now,
      device_heartbeat_timestamp: now,
      link_quality: Math.max(0, Math.round(100 - away / 50)),
    };
  }

  globalPosition(now = Date.now()): GlobalPositionPayload {
    return {
      position: {
        latitude: this.latitude,
        longitude: this.longitude,
        height: this.height,
        elevation: this.homeElevation + this.height,
        gps_satellites: this.gpsSats,
      },
      speed: { horizontal: this.hSpeed, vertical: this.vSpeed },
      home_position: {
        latitude: this.home.latitude,
        longitude: this.home.longitude,
        distance: distanceM(this.home, { latitude: this.latitude, longitude: this.longitude }),
      },
      timestamp: now,
    };
  }

  attitude(): AttitudePayload {
    return { roll: this.roll, pitch: this.pitch, yaw: this.yaw };
  }

  batteryPayload(): BatteryPayload {
    return {
      percent: Math.round(this.battery * 10) / 10,
      voltage: Math.round((22.2 + (this.battery / 100) * 3) * 100) / 100,
      temperature: 30,
      remaining_flight_time: Math.round(this.battery / BATTERY_DRAIN_PER_SEC),
    };
  }

  flightStatus(): FlightStatusPayload {
    return {
      flight_status: this.status,
      mode: 'auto',
      in_air: this.inAir,
      armed: this.inAir,
      ...(this.status === 'landing' && this.returnReason ? { return_reason: this.returnReason } : {}),
      ...(this.rthPrompt ? { rth_prompt: this.rthPrompt } : {}),
    };
  }

  drainAlerts(): AlertPayload[] {
    const out = this.pendingAlerts;
    this.pendingAlerts = [];
    return out;
  }

  snapshot(): DroneSnapshot {
    return {
      id: this.id,
      status: this.status,
      latitude: this.latitude,
      longitude: this.longitude,
      height: this.height,
      heading: this.yaw,
      battery: Math.round(this.battery * 10) / 10,
    };
  }

  private atDock(): boolean {
    return this.latitude === this.home.latitude && this.longitude === this.home.longitude;
  }

  /** Fly level towards the dock, slowing inside APPROACH_RADIUS; snap onto it on arrival. */
  private returnToDock(dtSec: number): void {
    const here = { latitude: this.latitude, longitude: this.longitude };
    const dist = distanceM(here, this.home);
    const speed = dist > APPROACH_RADIUS ? CRUISE_SPEED : APPROACH_SPEED;
    const step = speed * dtSec;
    if (dist <= ARRIVE_DISTANCE || step >= dist) {
      this.latitude = this.home.latitude;
      this.longitude = this.home.longitude;
      this.hSpeed = Math.min(speed, dist / dtSec);
      return;
    }
    this.yaw = Math.round(bearingDeg(here, this.home) * 10) / 10;
    this.hSpeed = speed;
    const next = destination(here, this.yaw, step);
    this.latitude = next.latitude;
    this.longitude = next.longitude;
  }

  private alert(level: AlertPayload['level'], code: string, message: string): void {
    this.pendingAlerts.push({ level, code, message, timestamp: Date.now() });
  }
}
