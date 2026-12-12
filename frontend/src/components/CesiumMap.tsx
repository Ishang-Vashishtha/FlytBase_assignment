import { useEffect, useRef, useState } from 'react';
import * as Cesium from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import type {
  AnnotationCategory,
  AnnotationShapeKind,
  DeviceInfo,
  FieldObservation,
  GeoPoint,
  Incident,
  IncidentAnnotation,
  IncidentParticipant,
} from '@cockpit/protocol';
import { config, type MapTerrain, type MapTiles } from '../config';
import { useIncidentStore } from '../store/incident.store';
import { useTelemetryStore, type TelemetryState } from '../store/telemetry.store';
import { getParticipantVisualStatus } from '../utils/participantState';
import { syncedNow } from '../utils/time';
import { TESTIDS } from '../testids';

const HOME_FLY_HEIGHT_M = 1500;
const PAN_MIN_HEIGHT_M = 400;

/* Cockpit palette (libs/shared/configs/colors.ts) */
const COLOR_TRACK = Cesium.Color.fromCssColorString('#6D8AD3');
const COLOR_RETURN_TRACK = Cesium.Color.fromCssColorString('#78cea7');

/* Cockpit map assets (apps/cockpit/public/assets), copied into public/assets. */
const DOCK_ICON = {
  onlineSelected: '/assets/docks/online-selected-dock.svg',
  onlineUnselected: '/assets/docks/online-unselected-dock.svg',
  offlineSelected: '/assets/docks/offline-selected-dock.svg',
  offlineUnselected: '/assets/docks/offline-unselected-dock.svg',
};
const DRONE_MODEL = { selected: '/assets/models/drone-model.glb', unselected: '/assets/models/unSelected-drone.glb' };
/* DEFAULT_DRONE_MODEL_STYLE in libs/shared/map devices-entities-sytles.ts */
const DRONE_MODEL_STYLE = { minimumPixelSize: 86, maximumScale: 300, scale: 1.0 };
const DOCK_SCALE_BY_DISTANCE = new Cesium.NearFarScalar(500, 0.9, 8000, 0.4);
const STALE_AFTER_MS = 5000;
/* Height reference: dotted drop line to the ground plus a height label beside the device. */
const HEIGHT_LINE_MATERIAL = new Cesium.PolylineDashMaterialProperty({
  color: Cesium.Color.WHITE.withAlpha(0.8),
  gapColor: Cesium.Color.TRANSPARENT,
  dashLength: 10,
});
const MIN_HEIGHT_LINE_M = 0.5;
/* Camera pitch for the 2D (top-down) and 3D (oblique) views. */
const PITCH_2D = -Cesium.Math.PI_OVER_TWO;
const PITCH_3D = Cesium.Math.toRadians(-45);
export type MapView = '2d' | '3d';

function dockIcon(online: boolean, selected: boolean): string {
  if (online) return selected ? DOCK_ICON.onlineSelected : DOCK_ICON.onlineUnselected;
  return selected ? DOCK_ICON.offlineSelected : DOCK_ICON.offlineUnselected;
}

function droneOrientation(lon: number, lat: number, alt: number, headingDeg: number): Cesium.Quaternion {
  const position = Cesium.Cartesian3.fromDegrees(lon, lat, alt);
  const hpr = new Cesium.HeadingPitchRoll(Cesium.Math.toRadians(headingDeg), 0, 0);
  return Cesium.Transforms.headingPitchRollQuaternion(position, hpr);
}

function createImageryProvider(kind: MapTiles): Cesium.UrlTemplateImageryProvider {
  if (kind === 'osm') {
    return new Cesium.UrlTemplateImageryProvider({
      url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      credit: '© OpenStreetMap contributors',
    });
  }
  return new Cesium.UrlTemplateImageryProvider({
    url: 'https://mt{s}.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
    subdomains: ['0', '1', '2', '3'],
    credit: 'Google',
  });
}

async function applyTerrain(viewer: Cesium.Viewer, kind: MapTerrain): Promise<void> {
  if (kind !== 'world') return;
  try {
    if (config.ionToken) Cesium.Ion.defaultAccessToken = config.ionToken;
    const terrain = await Cesium.createWorldTerrainAsync();
    if (viewer.isDestroyed()) return;
    viewer.scene.terrainProvider = terrain;
    viewer.scene.globe.depthTestAgainstTerrain = true;
    viewer.scene.requestRender();
  } catch (e) {
    // Keep the flat ellipsoid so the map still works offline or without Cesium ion access.
    console.warn('[map] Cesium World Terrain unavailable, using flat terrain', e);
  }
}

/** Ground height (m, ellipsoid) under a point, from the loaded globe tiles; remembers the last value per key. */
function groundHeight(viewer: Cesium.Viewer, cache: Map<string, number>, key: string, lon: number, lat: number): number {
  const h = viewer.scene.globe.getHeight(Cesium.Cartographic.fromDegrees(lon, lat));
  if (h !== undefined && Number.isFinite(h)) cache.set(key, h);
  return cache.get(key) ?? 0;
}

/** Viewer options mirrored from the monorepo's cesium-map-service defaults. */
function viewerOptions(): Cesium.Viewer.ConstructorOptions {
  return {
    animation: false,
    timeline: false,
    homeButton: false,
    infoBox: false,
    sceneModePicker: false,
    navigationHelpButton: false,
    fullscreenButton: false,
    shouldAnimate: false,
    sceneMode: Cesium.SceneMode.SCENE3D,
    selectionIndicator: false,
    useBrowserRecommendedResolution: true,
    baseLayerPicker: false,
    requestRenderMode: true,
    maximumRenderTimeChange: Infinity,
    scene3DOnly: true,
    showRenderLoopErrors: false,
    targetFrameRate: 30,
    geocoder: false,
    orderIndependentTranslucency: false,
    msaaSamples: 1,
    skyAtmosphere: false,
    skyBox: false,
    shadows: false,
    contextOptions: {
      allowTextureFilterAnisotropic: false,
      webgl: { powerPreference: 'high-performance', alpha: false, failIfMajorPerformanceCaveat: false },
    },
    baseLayer: new Cesium.ImageryLayer(createImageryProvider(config.mapTiles)),
  };
}

function tuneScene(viewer: Cesium.Viewer): void {
  const { scene } = viewer;
  scene.terrainProvider = new Cesium.EllipsoidTerrainProvider();
  scene.globe.tileCacheSize = 1000;
  scene.globe.maximumScreenSpaceError = 2;
  scene.highDynamicRange = false;
  scene.fog.enabled = false;
  scene.globe.enableLighting = false;
  scene.globe.showGroundAtmosphere = false;
  if (scene.sun) scene.sun.show = false;
  if (scene.moon) scene.moon.show = false;
  const ctrl = scene.screenSpaceCameraController;
  ctrl.minimumZoomDistance = 20;
  ctrl.maximumZoomDistance = 50000;
  ctrl.enableLook = false;
}

const trackId = (id: string) => `track:${id}`;
const returnTrackId = (id: string) => `rtrack:${id}`;
const heightLineId = (id: string) => `hline:${id}`;
const heightLabelId = (id: string) => `hlabel:${id}`;
const DERIVED_PREFIXES = ['track:', 'rtrack:', 'hline:', 'hlabel:'];
const INCIDENT_PREFIX = 'inc:';
const PARTICIPANT_PREFIX = 'part:';
const OBS_PREFIX = 'obs:';
const ANN_PREFIX = 'ann:';
const COLOR_INCIDENT = Cesium.Color.fromCssColorString('#f8473a');
const COLOR_OBSERVATION = Cesium.Color.fromCssColorString('#38bdf8');
const COLOR_PREV_INCIDENT = Cesium.Color.fromCssColorString('#fbbf24');
const COLOR_DRAFT = Cesium.Color.fromCssColorString('#fdb022');
const ANN_COLOR_MAP: Record<AnnotationCategory, Cesium.Color> = {
  hazard: Cesium.Color.fromCssColorString('#ef4444'),
  person: Cesium.Color.fromCssColorString('#f59e0b'),
  staging: Cesium.Color.fromCssColorString('#10b981'),
  structure: Cesium.Color.fromCssColorString('#a855f7'),
  drone_request: Cesium.Color.fromCssColorString('#06b6d4'),
  perimeter: Cesium.Color.fromCssColorString('#f97316'),
  search_sector: Cesium.Color.fromCssColorString('#6366f1'),
  general: Cesium.Color.fromCssColorString('#38bdf8'),
};
const COLOR_PARTICIPANT_ONLINE = Cesium.Color.fromCssColorString('#22c55e');
const COLOR_PARTICIPANT_DISCONNECTED = Cesium.Color.fromCssColorString('#eab308');
const COLOR_PARTICIPANT_OFFLINE = Cesium.Color.fromCssColorString('#71717a').withAlpha(0.75);
const COLOR_PARTICIPANT_LABEL_BG = Cesium.Color.fromCssColorString('#1e1e20').withAlpha(0.85);
const COLOR_PARTICIPANT_OFFLINE_TEXT = Cesium.Color.fromCssColorString('#a1a1aa');

/** Device id an entity belongs to (strips track/height-line/height-label prefixes). */
function ownerId(entityId: string): string {
  const prefix = DERIVED_PREFIXES.find((p) => entityId.startsWith(p));
  return prefix ? entityId.slice(prefix.length) : entityId;
}

function formatHeight(m: number): string {
  return `${Math.round(m)} m`;
}

/** Dotted line from `top` straight down to `groundH`, plus a height label beside `top`. Hidden when on the ground. */
function syncHeightReference(
  viewer: Cesium.Viewer,
  deviceId: string,
  lon: number,
  lat: number,
  topH: number,
  groundH: number,
  labelText: string,
): void {
  const line = viewer.entities.getOrCreateEntity(heightLineId(deviceId));
  if (!line.polyline) {
    line.polyline = new Cesium.PolylineGraphics({ width: 1.5, material: HEIGHT_LINE_MATERIAL, arcType: Cesium.ArcType.NONE });
  }
  line.polyline.positions = new Cesium.ConstantProperty(Cesium.Cartesian3.fromDegreesArrayHeights([lon, lat, topH, lon, lat, groundH]));
  line.show = topH - groundH > MIN_HEIGHT_LINE_M;

  const label = viewer.entities.getOrCreateEntity(heightLabelId(deviceId));
  if (!label.label) {
    label.label = new Cesium.LabelGraphics({
      font: '12px Inter, sans-serif',
      fillColor: Cesium.Color.WHITE,
      showBackground: true,
      backgroundColor: Cesium.Color.fromCssColorString('#1e1e20').withAlpha(0.8),
      backgroundPadding: new Cesium.Cartesian2(6, 3),
      horizontalOrigin: Cesium.HorizontalOrigin.LEFT,
      verticalOrigin: Cesium.VerticalOrigin.CENTER,
      pixelOffset: new Cesium.Cartesian2(30, 0),
      disableDepthTestDistance: Number.POSITIVE_INFINITY,
    });
  }
  label.position = new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(lon, lat, topH));
  label.label.text = new Cesium.ConstantProperty(labelText);
}

function panToDevice(viewer: Cesium.Viewer, state: TelemetryState, lastSeq: { current: number }, ground: Map<string, number>): void {
  const req = state.panRequest;
  if (!req || req.seq === lastSeq.current) return;
  lastSeq.current = req.seq;
  const dd = state.data[req.deviceId];
  const pos = dd?.global_position?.position;
  const dock = dd?.dock?.dock_location;
  const target = pos
    ? { lon: pos.longitude, lat: pos.latitude }
    : dock
      ? { lon: dock.longitude, lat: dock.latitude }
      : null;
  if (!target) return;
  const groundH = groundHeight(viewer, ground, `pan:${req.deviceId}`, target.lon, target.lat);
  const height = Math.max(viewer.camera.positionCartographic.height, groundH + PAN_MIN_HEIGHT_M);
  viewer.camera.flyTo({
    destination: Cesium.Cartesian3.fromDegrees(target.lon, target.lat, height),
    orientation: { heading: 0, pitch: -Cesium.Math.PI_OVER_TWO, roll: 0 },
    duration: 0.8,
  });
}

function panToCoord(viewer: Cesium.Viewer, state: TelemetryState, lastSeq: { current: number }, ground: Map<string, number>): void {
  const req = state.panCoordRequest;
  if (!req || req.seq === lastSeq.current) return;
  lastSeq.current = req.seq;
  const groundH = groundHeight(viewer, ground, `pancoord:${req.seq}`, req.longitude, req.latitude);
  const height = Math.max(viewer.camera.positionCartographic.height, groundH + PAN_MIN_HEIGHT_M);
  viewer.camera.flyTo({
    destination: Cesium.Cartesian3.fromDegrees(req.longitude, req.latitude, height),
    orientation: { heading: 0, pitch: -Cesium.Math.PI_OVER_TWO, roll: 0 },
    duration: 0.8,
  });
}

function syncParticipantEntities(
  viewer: Cesium.Viewer,
  participants: IncidentParticipant[],
  now: number,
  ground: Map<string, number>,
): void {
  const keep = new Set<string>();

  for (const p of participants) {
    if (p.presence === 'left' || !p.location) continue;
    const entityId = `${PARTICIPANT_PREFIX}${p.id}`;
    keep.add(entityId);

    const status = getParticipantVisualStatus(p, now);
    const pointColor =
      status === 'online'
        ? COLOR_PARTICIPANT_ONLINE
        : status === 'disconnected'
          ? COLOR_PARTICIPANT_DISCONNECTED
          : COLOR_PARTICIPANT_OFFLINE;
    const outlineColor =
      status === 'offline' ? Cesium.Color.fromCssColorString('#52525b') : Cesium.Color.WHITE;

    const h = groundHeight(viewer, ground, entityId, p.location.longitude, p.location.latitude);
    const e = viewer.entities.getOrCreateEntity(entityId);
    e.position = new Cesium.ConstantPositionProperty(
      Cesium.Cartesian3.fromDegrees(p.location.longitude, p.location.latitude, h + 2),
    );
    if (!e.point) {
      e.point = new Cesium.PointGraphics({
        pixelSize: 13,
        outlineWidth: 2,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
    }
    e.point.color = new Cesium.ConstantProperty(pointColor);
    e.point.outlineColor = new Cesium.ConstantProperty(outlineColor);

    if (!e.label) {
      e.label = new Cesium.LabelGraphics({
        font: '600 12px Inter, sans-serif',
        showBackground: true,
        backgroundColor: COLOR_PARTICIPANT_LABEL_BG,
        backgroundPadding: new Cesium.Cartesian2(6, 3),
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        pixelOffset: new Cesium.Cartesian2(0, -14),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
    }
    e.label.text = new Cesium.ConstantProperty(p.name);
    e.label.fillColor = new Cesium.ConstantProperty(
      status === 'offline' ? COLOR_PARTICIPANT_OFFLINE_TEXT : Cesium.Color.WHITE,
    );
  }

  for (const entity of viewer.entities.values.slice()) {
    const id = String(entity.id);
    if (id.startsWith(PARTICIPANT_PREFIX) && !keep.has(id)) {
      viewer.entities.remove(entity);
    }
  }
  viewer.scene.requestRender();
}

function syncObservationEntities(
  viewer: Cesium.Viewer,
  observations: FieldObservation[],
  ground: Map<string, number>,
): void {
  const keep = new Set<string>();
  for (const obs of observations) {
    if (!obs.location) continue;
    const entityId = `${OBS_PREFIX}${obs.id}`;
    keep.add(entityId);
    const h = groundHeight(viewer, ground, entityId, obs.location.longitude, obs.location.latitude);
    const e = viewer.entities.getOrCreateEntity(entityId);
    e.position = new Cesium.ConstantPositionProperty(
      Cesium.Cartesian3.fromDegrees(obs.location.longitude, obs.location.latitude, h + 3),
    );
    if (!e.point) {
      e.point = new Cesium.PointGraphics({
        pixelSize: 11,
        color: COLOR_OBSERVATION,
        outlineColor: Cesium.Color.WHITE,
        outlineWidth: 2,
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
    }
    if (!e.label) {
      e.label = new Cesium.LabelGraphics({
        font: '600 11px Inter, sans-serif',
        fillColor: Cesium.Color.WHITE,
        showBackground: true,
        backgroundColor: Cesium.Color.fromCssColorString('#0c4a6e').withAlpha(0.9),
        backgroundPadding: new Cesium.Cartesian2(6, 3),
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        pixelOffset: new Cesium.Cartesian2(0, -12),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
    }
    e.label.text = new Cesium.ConstantProperty(`Site: ${obs.authorName}`);
  }

  for (const entity of viewer.entities.values.slice()) {
    const id = String(entity.id);
    if (id.startsWith(OBS_PREFIX) && !keep.has(id)) {
      viewer.entities.remove(entity);
    }
  }
  viewer.scene.requestRender();
}

function syncAnnotationEntities(
  viewer: Cesium.Viewer,
  annotations: IncidentAnnotation[],
  drawMode: AnnotationShapeKind | null | undefined,
  draftPoints: GeoPoint[],
  ground: Map<string, number>,
): void {
  const keep = new Set<string>();

  for (const ann of annotations) {
    if (ann.points.length === 0) continue;
    const baseColor = ANN_COLOR_MAP[ann.category] ?? ANN_COLOR_MAP.general;
    const isResolved = ann.status === 'resolved';
    const strokeColor = isResolved ? baseColor.withAlpha(0.42) : baseColor.withAlpha(0.95);
    const fillColor = isResolved ? baseColor.withAlpha(0.08) : baseColor.withAlpha(0.22);
    const labelText = isResolved ? `[Resolved] ${ann.label}` : ann.label;

    if (ann.kind === 'point') {
      const p = ann.points[0];
      const entityId = `${ANN_PREFIX}${ann.id}`;
      keep.add(entityId);
      const h = groundHeight(viewer, ground, entityId, p.longitude, p.latitude);
      const e = viewer.entities.getOrCreateEntity(entityId);
      e.position = new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(p.longitude, p.latitude, h + 3));
      if (!e.point) {
        e.point = new Cesium.PointGraphics({
          pixelSize: 13,
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 2,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
      }
      e.point.color = new Cesium.ConstantProperty(strokeColor);
      if (!e.label) {
        e.label = new Cesium.LabelGraphics({
          font: '600 11px Inter, sans-serif',
          fillColor: Cesium.Color.WHITE,
          showBackground: true,
          backgroundColor: Cesium.Color.fromCssColorString('#1e1e20').withAlpha(0.88),
          backgroundPadding: new Cesium.Cartesian2(6, 3),
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
          pixelOffset: new Cesium.Cartesian2(0, -13),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
      }
      e.label.text = new Cesium.ConstantProperty(`📍 ${labelText}`);
    } else if (ann.kind === 'line' && ann.points.length >= 2) {
      const lineId = `${ANN_PREFIX}${ann.id}:outline`;
      keep.add(lineId);
      const heights = ann.points.flatMap((pt, idx) => [
        pt.longitude,
        pt.latitude,
        groundHeight(viewer, ground, `${ANN_PREFIX}${ann.id}:l:${idx}`, pt.longitude, pt.latitude) + 2,
      ]);
      const line = viewer.entities.getOrCreateEntity(lineId);
      if (!line.polyline) {
        line.polyline = new Cesium.PolylineGraphics({
          width: 4,
          clampToGround: true,
        });
      }
      line.polyline.material = isResolved
        ? new Cesium.PolylineDashMaterialProperty({ color: strokeColor, dashLength: 10 })
        : new Cesium.ColorMaterialProperty(strokeColor);
      line.polyline.positions = new Cesium.ConstantProperty(Cesium.Cartesian3.fromDegreesArrayHeights(heights));

      const center = locationCenter(ann.points);
      if (center) {
        const lblId = `${ANN_PREFIX}${ann.id}:label`;
        keep.add(lblId);
        const h = groundHeight(viewer, ground, lblId, center.longitude, center.latitude);
        const lbl = viewer.entities.getOrCreateEntity(lblId);
        lbl.position = new Cesium.ConstantPositionProperty(
          Cesium.Cartesian3.fromDegrees(center.longitude, center.latitude, h + 3),
        );
        if (!lbl.label) {
          lbl.label = new Cesium.LabelGraphics({
            font: '600 11px Inter, sans-serif',
            fillColor: Cesium.Color.WHITE,
            showBackground: true,
            backgroundColor: Cesium.Color.fromCssColorString('#1e1e20').withAlpha(0.88),
            backgroundPadding: new Cesium.Cartesian2(6, 3),
            verticalOrigin: Cesium.VerticalOrigin.CENTER,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          });
        }
        lbl.label.text = new Cesium.ConstantProperty(`━ ${labelText}`);
      }
    } else if (ann.kind === 'polygon' && ann.points.length >= 3) {
      const polyId = `${ANN_PREFIX}${ann.id}:poly`;
      keep.add(polyId);
      const poly = viewer.entities.getOrCreateEntity(polyId);
      if (!poly.polygon) {
        poly.polygon = new Cesium.PolygonGraphics({
          outline: false,
          perPositionHeight: false,
        });
      }
      poly.polygon.material = new Cesium.ColorMaterialProperty(fillColor);
      poly.polygon.hierarchy = new Cesium.ConstantProperty(
        new Cesium.PolygonHierarchy(
          Cesium.Cartesian3.fromDegreesArray(ann.points.flatMap((pt) => [pt.longitude, pt.latitude])),
        ),
      );

      const lineId = `${ANN_PREFIX}${ann.id}:outline`;
      keep.add(lineId);
      const ring = [...ann.points, ann.points[0]];
      const ringHeights = ring.flatMap((pt, idx) => [
        pt.longitude,
        pt.latitude,
        groundHeight(viewer, ground, `${ANN_PREFIX}${ann.id}:p:${idx}`, pt.longitude, pt.latitude) + 2,
      ]);
      const line = viewer.entities.getOrCreateEntity(lineId);
      if (!line.polyline) {
        line.polyline = new Cesium.PolylineGraphics({
          width: 2.5,
          clampToGround: true,
        });
      }
      line.polyline.material = new Cesium.ColorMaterialProperty(strokeColor);
      line.polyline.positions = new Cesium.ConstantProperty(Cesium.Cartesian3.fromDegreesArrayHeights(ringHeights));

      const center = locationCenter(ann.points);
      if (center) {
        const lblId = `${ANN_PREFIX}${ann.id}:label`;
        keep.add(lblId);
        const h = groundHeight(viewer, ground, lblId, center.longitude, center.latitude);
        const lbl = viewer.entities.getOrCreateEntity(lblId);
        lbl.position = new Cesium.ConstantPositionProperty(
          Cesium.Cartesian3.fromDegrees(center.longitude, center.latitude, h + 3),
        );
        if (!lbl.label) {
          lbl.label = new Cesium.LabelGraphics({
            font: '600 11px Inter, sans-serif',
            fillColor: Cesium.Color.WHITE,
            showBackground: true,
            backgroundColor: Cesium.Color.fromCssColorString('#1e1e20').withAlpha(0.88),
            backgroundPadding: new Cesium.Cartesian2(6, 3),
            verticalOrigin: Cesium.VerticalOrigin.CENTER,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          });
        }
        lbl.label.text = new Cesium.ConstantProperty(`⬠ ${labelText}`);
      }
    }
  }

  if (drawMode && draftPoints.length > 0) {
    draftPoints.forEach((pt, idx) => {
      const id = `${ANN_PREFIX}draft:v:${idx}`;
      keep.add(id);
      const h = groundHeight(viewer, ground, id, pt.longitude, pt.latitude);
      const e = viewer.entities.getOrCreateEntity(id);
      e.position = new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(pt.longitude, pt.latitude, h + 3));
      if (!e.point) {
        e.point = new Cesium.PointGraphics({
          pixelSize: 10,
          color: Cesium.Color.CYAN,
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 2,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
      }
    });
    if (draftPoints.length >= 2) {
      const id = `${ANN_PREFIX}draft:line`;
      keep.add(id);
      const pts = drawMode === 'polygon' && draftPoints.length >= 3 ? [...draftPoints, draftPoints[0]] : draftPoints;
      const line = viewer.entities.getOrCreateEntity(id);
      if (!line.polyline) {
        line.polyline = new Cesium.PolylineGraphics({
          width: 3,
          material: Cesium.Color.CYAN.withAlpha(0.9),
          clampToGround: true,
        });
      }
      line.polyline.positions = new Cesium.ConstantProperty(
        Cesium.Cartesian3.fromDegreesArrayHeights(
          pts.flatMap((pt, idx) => [
            pt.longitude,
            pt.latitude,
            groundHeight(viewer, ground, `${ANN_PREFIX}draft:lp:${idx}`, pt.longitude, pt.latitude) + 2,
          ]),
        ),
      );
    }
  }

  for (const entity of viewer.entities.values.slice()) {
    const id = String(entity.id);
    if (id.startsWith(ANN_PREFIX) && !keep.has(id)) {
      viewer.entities.remove(entity);
    }
  }
  viewer.scene.requestRender();
}

function locationCenter(points: GeoPoint[]): GeoPoint | null {
  if (points.length === 0) return null;
  const lat = points.reduce((s, p) => s + p.latitude, 0) / points.length;
  const lon = points.reduce((s, p) => s + p.longitude, 0) / points.length;
  return { latitude: lat, longitude: lon };
}

function buildCircleRing(center: GeoPoint, radiusM = 55, segments = 24): GeoPoint[] {
  const latRad = (center.latitude * Math.PI) / 180;
  const dLat = radiusM / 111_320;
  const dLon = radiusM / (111_320 * Math.max(0.2, Math.cos(latRad)));
  const ring: GeoPoint[] = [];
  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    ring.push({
      latitude: center.latitude + Math.sin(theta) * dLat,
      longitude: center.longitude + Math.cos(theta) * dLon,
    });
  }
  return ring;
}

function syncIncidentEntities(
  viewer: Cesium.Viewer,
  incident: Incident | null,
  drawingMode: boolean,
  draftPoints: GeoPoint[],
  flownHome: { current: boolean },
  ground: Map<string, number>,
  showPreviousZone: boolean,
): void {
  const keep = new Set<string>();

  if (incident) {
    const { location } = incident;
    const center = locationCenter(location.points);
    if (location.kind === 'point' && location.points.length >= 1) {
      const p = location.points[0];
      const h = groundHeight(viewer, ground, 'inc:point', p.longitude, p.latitude);
      const id = `${INCIDENT_PREFIX}point`;
      keep.add(id);
      const e = viewer.entities.getOrCreateEntity(id);
      e.position = new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(p.longitude, p.latitude, h));
      if (!e.point) {
        e.point = new Cesium.PointGraphics({
          pixelSize: 16,
          color: COLOR_INCIDENT,
          outlineColor: Cesium.Color.WHITE,
          outlineWidth: 3,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
      }
      if (!e.label) {
        e.label = new Cesium.LabelGraphics({
          font: '600 13px Inter, sans-serif',
          fillColor: Cesium.Color.WHITE,
          showBackground: true,
          backgroundColor: COLOR_INCIDENT.withAlpha(0.9),
          backgroundPadding: new Cesium.Cartesian2(8, 4),
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
          pixelOffset: new Cesium.Cartesian2(0, -14),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
      }
      e.label.text = new Cesium.ConstantProperty(`INCIDENT: ${incident.title}`);
    } else if (location.kind === 'polygon' && location.points.length >= 3) {
      const polyId = `${INCIDENT_PREFIX}poly`;
      const ring = [...location.points, location.points[0]];
      const ringHeights = ring.flatMap((pt, idx) => [
        pt.longitude,
        pt.latitude,
        groundHeight(viewer, ground, `inc:v:${idx}`, pt.longitude, pt.latitude) + 1.5,
      ]);
      keep.add(polyId);
      const poly = viewer.entities.getOrCreateEntity(polyId);
      if (!poly.polygon) {
        poly.polygon = new Cesium.PolygonGraphics({
          material: COLOR_INCIDENT.withAlpha(0.24),
          outline: false,
          perPositionHeight: false,
        });
      }
      poly.polygon.hierarchy = new Cesium.ConstantProperty(
        new Cesium.PolygonHierarchy(
          Cesium.Cartesian3.fromDegreesArray(location.points.flatMap((pt) => [pt.longitude, pt.latitude])),
        ),
      );

      const lineId = `${INCIDENT_PREFIX}outline`;
      keep.add(lineId);
      const line = viewer.entities.getOrCreateEntity(lineId);
      if (!line.polyline) {
        line.polyline = new Cesium.PolylineGraphics({
          width: 3,
          material: COLOR_INCIDENT,
          clampToGround: true,
        });
      }
      line.polyline.positions = new Cesium.ConstantProperty(Cesium.Cartesian3.fromDegreesArrayHeights(ringHeights));

      if (center) {
        const labelId = `${INCIDENT_PREFIX}label`;
        keep.add(labelId);
        const h = groundHeight(viewer, ground, 'inc:center', center.longitude, center.latitude);
        const lbl = viewer.entities.getOrCreateEntity(labelId);
        lbl.position = new Cesium.ConstantPositionProperty(
          Cesium.Cartesian3.fromDegrees(center.longitude, center.latitude, h + 4),
        );
        if (!lbl.label) {
          lbl.label = new Cesium.LabelGraphics({
            font: '600 13px Inter, sans-serif',
            fillColor: Cesium.Color.WHITE,
            showBackground: true,
            backgroundColor: COLOR_INCIDENT.withAlpha(0.9),
            backgroundPadding: new Cesium.Cartesian2(8, 4),
            verticalOrigin: Cesium.VerticalOrigin.CENTER,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          });
        }
        lbl.label.text = new Cesium.ConstantProperty(`INCIDENT: ${incident.title}`);
      }
    }

    if (center && !flownHome.current) {
      flownHome.current = true;
      const h = groundHeight(viewer, ground, 'inc:home', center.longitude, center.latitude);
      viewer.camera.flyTo({
        destination: Cesium.Cartesian3.fromDegrees(center.longitude, center.latitude, h + HOME_FLY_HEIGHT_M),
        duration: 1.2,
      });
    }

    const hist = incident.locationHistory ?? [];
    const origEntry =
      showPreviousZone &&
      hist.length >= 2 &&
      JSON.stringify(hist[0].location) !== JSON.stringify(incident.location)
        ? hist[0]
        : null;
    if (origEntry) {
      const prevLoc = origEntry.location;
      const prevCenter = locationCenter(prevLoc.points);
      const prevRing =
        prevLoc.kind === 'polygon' && prevLoc.points.length >= 3
          ? [...prevLoc.points, prevLoc.points[0]]
          : prevLoc.kind === 'point' && prevLoc.points[0]
            ? buildCircleRing(prevLoc.points[0])
            : null;

      if (prevRing && prevRing.length >= 2) {
        const prevLineId = `${INCIDENT_PREFIX}prev-outline`;
        keep.add(prevLineId);
        const prevHeights = prevRing.flatMap((pt, idx) => [
          pt.longitude,
          pt.latitude,
          groundHeight(viewer, ground, `inc:pv:${idx}`, pt.longitude, pt.latitude) + 1.2,
        ]);
        const prevLine = viewer.entities.getOrCreateEntity(prevLineId);
        if (!prevLine.polyline) {
          prevLine.polyline = new Cesium.PolylineGraphics({
            width: 2.5,
            material: new Cesium.PolylineDashMaterialProperty({
              color: COLOR_PREV_INCIDENT.withAlpha(0.9),
              gapColor: Cesium.Color.TRANSPARENT,
              dashLength: 14,
            }),
            clampToGround: true,
          });
        }
        prevLine.polyline.positions = new Cesium.ConstantProperty(
          Cesium.Cartesian3.fromDegreesArrayHeights(prevHeights),
        );
      }

      if (prevLoc.kind === 'polygon' && prevLoc.points.length >= 3) {
        const prevPolyId = `${INCIDENT_PREFIX}prev-poly`;
        keep.add(prevPolyId);
        const prevPoly = viewer.entities.getOrCreateEntity(prevPolyId);
        if (!prevPoly.polygon) {
          prevPoly.polygon = new Cesium.PolygonGraphics({
            material: COLOR_PREV_INCIDENT.withAlpha(0.08),
            outline: false,
            perPositionHeight: false,
          });
        }
        prevPoly.polygon.hierarchy = new Cesium.ConstantProperty(
          new Cesium.PolygonHierarchy(
            Cesium.Cartesian3.fromDegreesArray(prevLoc.points.flatMap((pt) => [pt.longitude, pt.latitude])),
          ),
        );
      } else if (prevLoc.kind === 'point' && prevLoc.points[0]) {
        const p = prevLoc.points[0];
        const prevPtId = `${INCIDENT_PREFIX}prev-point`;
        keep.add(prevPtId);
        const h = groundHeight(viewer, ground, 'inc:prevpt', p.longitude, p.latitude);
        const ptEnt = viewer.entities.getOrCreateEntity(prevPtId);
        ptEnt.position = new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(p.longitude, p.latitude, h));
        if (!ptEnt.point) {
          ptEnt.point = new Cesium.PointGraphics({
            pixelSize: 10,
            color: COLOR_PREV_INCIDENT.withAlpha(0.75),
            outlineColor: Cesium.Color.BLACK,
            outlineWidth: 2,
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          });
        }
      }

      if (prevCenter) {
        const prevLabelId = `${INCIDENT_PREFIX}prev-label`;
        keep.add(prevLabelId);
        const h = groundHeight(viewer, ground, 'inc:prevcenter', prevCenter.longitude, prevCenter.latitude);
        const lbl = viewer.entities.getOrCreateEntity(prevLabelId);
        lbl.position = new Cesium.ConstantPositionProperty(
          Cesium.Cartesian3.fromDegrees(prevCenter.longitude, prevCenter.latitude, h + 3),
        );
        if (!lbl.label) {
          lbl.label = new Cesium.LabelGraphics({
            font: '600 11px Inter, sans-serif',
            fillColor: Cesium.Color.fromCssColorString('#fef3c7'),
            showBackground: true,
            backgroundColor: Cesium.Color.fromCssColorString('#1e1e20').withAlpha(0.85),
            backgroundPadding: new Cesium.Cartesian2(6, 3),
            verticalOrigin: Cesium.VerticalOrigin.TOP,
            pixelOffset: new Cesium.Cartesian2(0, 10),
            disableDepthTestDistance: Number.POSITIVE_INFINITY,
          });
        }
        lbl.label.text = new Cesium.ConstantProperty('ORIGINAL ZONE');
      }
    }
  }

  if (drawingMode && draftPoints.length > 0) {
    draftPoints.forEach((pt, idx) => {
      const ptId = `${INCIDENT_PREFIX}draft-pt:${idx}`;
      keep.add(ptId);
      const h = groundHeight(viewer, ground, ptId, pt.longitude, pt.latitude);
      const e = viewer.entities.getOrCreateEntity(ptId);
      e.position = new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(pt.longitude, pt.latitude, h + 1));
      if (!e.point) {
        e.point = new Cesium.PointGraphics({
          pixelSize: 11,
          color: COLOR_DRAFT,
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 2,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
      }
      if (!e.label) {
        e.label = new Cesium.LabelGraphics({
          font: '600 11px Inter, sans-serif',
          fillColor: Cesium.Color.BLACK,
          showBackground: true,
          backgroundColor: COLOR_DRAFT,
          backgroundPadding: new Cesium.Cartesian2(4, 2),
          verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
          pixelOffset: new Cesium.Cartesian2(0, -10),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
      }
      e.label.text = new Cesium.ConstantProperty(String(idx + 1));
    });

    if (draftPoints.length >= 2) {
      const lineId = `${INCIDENT_PREFIX}draft-line`;
      keep.add(lineId);
      const pts = draftPoints.length >= 3 ? [...draftPoints, draftPoints[0]] : draftPoints;
      const e = viewer.entities.getOrCreateEntity(lineId);
      if (!e.polyline) {
        e.polyline = new Cesium.PolylineGraphics({
          width: 2.5,
          material: new Cesium.PolylineDashMaterialProperty({ color: COLOR_DRAFT, dashLength: 12 }),
          clampToGround: true,
        });
      }
      e.polyline.positions = new Cesium.ConstantProperty(
        Cesium.Cartesian3.fromDegreesArray(pts.flatMap((p) => [p.longitude, p.latitude])),
      );
    }

    if (draftPoints.length >= 3) {
      const polyId = `${INCIDENT_PREFIX}draft-poly`;
      keep.add(polyId);
      const e = viewer.entities.getOrCreateEntity(polyId);
      if (!e.polygon) {
        e.polygon = new Cesium.PolygonGraphics({
          material: COLOR_DRAFT.withAlpha(0.22),
          outline: false,
        });
      }
      e.polygon.hierarchy = new Cesium.ConstantProperty(
        new Cesium.PolygonHierarchy(
          Cesium.Cartesian3.fromDegreesArray(draftPoints.flatMap((p) => [p.longitude, p.latitude])),
        ),
      );
    }
  }

  for (const entity of viewer.entities.values.slice()) {
    const id = String(entity.id);
    if (id.startsWith(INCIDENT_PREFIX) && !keep.has(id)) {
      viewer.entities.remove(entity);
    }
  }
  viewer.scene.requestRender();
}

function syncEntities(
  viewer: Cesium.Viewer,
  state: TelemetryState,
  flownHome: { current: boolean },
  ground: Map<string, number>,
  visibleDeviceIds?: string[],
): void {
  const visibleSet = visibleDeviceIds ? new Set(visibleDeviceIds) : null;
  const visibleDevices = visibleSet ? state.devices.filter((d) => visibleSet.has(d.id)) : state.devices;
  const byId = new Map<string, DeviceInfo>(visibleDevices.map((d) => [d.id, d]));

  for (const device of visibleDevices) {
    const dd = state.data[device.id];

    if (device.type === 'dock') {
      const loc = dd?.dock?.dock_location;
      if (!loc) continue;
      const entity = viewer.entities.getOrCreateEntity(device.id);
      // Docks stand on the ground; their reported altitude is shown in the height label.
      const dockGround = groundHeight(viewer, ground, device.id, loc.longitude, loc.latitude);
      entity.position = new Cesium.ConstantPositionProperty(
        Cesium.Cartesian3.fromDegrees(loc.longitude, loc.latitude, dockGround),
      );
      syncHeightReference(viewer, device.id, loc.longitude, loc.latitude, dockGround, dockGround, `${formatHeight(loc.altitude)} ASL`);
      const online = Date.now() - (dd?.heartbeat?.device_heartbeat_timestamp ?? 0) < STALE_AFTER_MS;
      const dockSelected = byId.get(device.droneId ?? '')?.id === state.selectedDeviceId;
      if (!entity.billboard) {
        entity.billboard = new Cesium.BillboardGraphics({
          width: 44,
          height: 44,
          verticalOrigin: Cesium.VerticalOrigin.CENTER,
          scaleByDistance: DOCK_SCALE_BY_DISTANCE,
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
        entity.label = new Cesium.LabelGraphics({
          text: device.name,
          font: '13px Inter, sans-serif',
          fillColor: Cesium.Color.WHITE,
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 2,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          verticalOrigin: Cesium.VerticalOrigin.TOP,
          pixelOffset: new Cesium.Cartesian2(0, 24),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        });
      }
      entity.billboard!.image = new Cesium.ConstantProperty(dockIcon(online, dockSelected));
      if (!flownHome.current) {
        flownHome.current = true;
        viewer.camera.flyTo({
          destination: Cesium.Cartesian3.fromDegrees(loc.longitude, loc.latitude, dockGround + HOME_FLY_HEIGHT_M),
          duration: 1.5,
        });
      }
      continue;
    }

    const pos = dd?.global_position?.position;
    if (!pos) continue;
    const selected = state.selectedDeviceId === device.id;
    const status = dd?.flight_status?.flight_status ?? '';
    const heading = dd?.attitude?.yaw ?? 0;
    // Heights are drawn relative to the ground at the take-off point: take-off ASL maps to that ground.
    const home = dd?.global_position?.home_position;
    const homeGround = home ? groundHeight(viewer, ground, `home:${device.id}`, home.longitude, home.latitude) : 0;
    const offset = homeGround - (pos.elevation - pos.height);
    const droneH = pos.elevation + offset;
    const groundBelow = groundHeight(viewer, ground, `below:${device.id}`, pos.longitude, pos.latitude);
    const entity = viewer.entities.getOrCreateEntity(device.id);
    entity.position = new Cesium.ConstantPositionProperty(Cesium.Cartesian3.fromDegrees(pos.longitude, pos.latitude, droneH));
    entity.orientation = new Cesium.ConstantProperty(droneOrientation(pos.longitude, pos.latitude, droneH, heading));
    syncHeightReference(viewer, device.id, pos.longitude, pos.latitude, droneH, groundBelow, formatHeight(pos.height));
    if (!entity.model) {
      entity.model = new Cesium.ModelGraphics({
        scale: DRONE_MODEL_STYLE.scale,
        minimumPixelSize: DRONE_MODEL_STYLE.minimumPixelSize,
        maximumScale: DRONE_MODEL_STYLE.maximumScale,
        heightReference: Cesium.HeightReference.NONE,
      });
      entity.label = new Cesium.LabelGraphics({
        font: '13px Inter, sans-serif',
        fillColor: Cesium.Color.WHITE,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 2,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        verticalOrigin: Cesium.VerticalOrigin.TOP,
        pixelOffset: new Cesium.Cartesian2(0, 28),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      });
    }
    entity.model!.uri = new Cesium.ConstantProperty(selected ? DRONE_MODEL.selected : DRONE_MODEL.unselected);
    entity.label!.text = new Cesium.ConstantProperty(`${device.name} ${status}`.trim());

    const track = state.track[device.id];
    const lineEntity = viewer.entities.getById(trackId(device.id));
    if (track && track.length >= 2) {
      const line = lineEntity ?? viewer.entities.getOrCreateEntity(trackId(device.id));
      const positions = Cesium.Cartesian3.fromDegreesArrayHeights(track.flatMap(([lon, lat, asl]) => [lon, lat, asl + offset]));
      if (!line.polyline) {
        line.polyline = new Cesium.PolylineGraphics({ width: 2, material: COLOR_TRACK });
      }
      line.polyline.positions = new Cesium.ConstantProperty(positions);
      line.show = true;
    } else if (lineEntity) {
      lineEntity.show = false;
    }

    const rtrack = state.returnTrack[device.id];
    const rlineEntity = viewer.entities.getById(returnTrackId(device.id));
    if (rtrack && rtrack.length >= 2) {
      const rline = rlineEntity ?? viewer.entities.getOrCreateEntity(returnTrackId(device.id));
      const positions = Cesium.Cartesian3.fromDegreesArrayHeights(rtrack.flatMap(([lon, lat, asl]) => [lon, lat, asl + offset + 0.3]));
      if (!rline.polyline) {
        rline.polyline = new Cesium.PolylineGraphics({
          width: 3,
          material: new Cesium.PolylineDashMaterialProperty({ color: COLOR_RETURN_TRACK, dashLength: 10 }),
        });
      }
      rline.polyline.positions = new Cesium.ConstantProperty(positions);
      rline.show = true;
    } else if (rlineEntity) {
      rlineEntity.show = false;
    }
  }

  for (const entity of viewer.entities.values.slice()) {
    const id = String(entity.id);
    if (
      id.startsWith(INCIDENT_PREFIX) ||
      id.startsWith(PARTICIPANT_PREFIX) ||
      id.startsWith(OBS_PREFIX) ||
      id.startsWith(ANN_PREFIX)
    ) {
      continue;
    }
    if (!byId.has(ownerId(id))) viewer.entities.remove(entity);
  }

  viewer.scene.requestRender();
}

/** Orbit the camera around the point at the centre of the screen to a top-down (2D) or oblique (3D) pitch. */
function setView(viewer: Cesium.Viewer, view: MapView): void {
  const { scene, camera } = viewer;
  const canvas = scene.canvas;
  const centre = new Cesium.Cartesian2(canvas.clientWidth / 2, canvas.clientHeight / 2);
  const target =
    scene.globe.pick(camera.getPickRay(centre)!, scene) ?? camera.pickEllipsoid(centre, scene.globe.ellipsoid);
  scene.screenSpaceCameraController.enableTilt = view === '3d';
  if (!target) return;
  const range = Math.max(Cesium.Cartesian3.distance(camera.positionWC, target), 200);
  camera.flyToBoundingSphere(new Cesium.BoundingSphere(target, 0), {
    offset: new Cesium.HeadingPitchRange(camera.heading, view === '2d' ? PITCH_2D : PITCH_3D, range),
    duration: 0.8,
  });
}

export interface CesiumMapProps {
  visibleDeviceIds?: string[];
  incidentOverride?: Incident | null;
  participantsOverride?: IncidentParticipant[];
  observationsOverride?: FieldObservation[];
  annotationsOverride?: IncidentAnnotation[];
  annotationDrawMode?: AnnotationShapeKind | null;
  annotationDraftPoints?: GeoPoint[];
  onAnnotationMapClick?: (pt: GeoPoint) => void;
  onAnnotationEntityClick?: (ann: IncidentAnnotation) => void;
  enableDrawing?: boolean;
  showPreviousZone?: boolean;
}

export function CesiumMap({
  visibleDeviceIds,
  incidentOverride,
  participantsOverride,
  observationsOverride,
  annotationsOverride,
  annotationDrawMode = null,
  annotationDraftPoints = [],
  onAnnotationMapClick,
  onAnnotationEntityClick,
  enableDrawing = true,
  showPreviousZone = true,
}: CesiumMapProps = {}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<Cesium.Viewer | null>(null);
  const flownHomeRef = useRef(false);
  const [view, setViewState] = useState<MapView>('3d');
  const visibleRef = useRef(visibleDeviceIds);
  visibleRef.current = visibleDeviceIds;
  const incidentRef = useRef(incidentOverride);
  incidentRef.current = incidentOverride;
  const participantsRef = useRef(participantsOverride ?? []);
  participantsRef.current = participantsOverride ?? [];
  const observationsRef = useRef(observationsOverride ?? []);
  observationsRef.current = observationsOverride ?? [];
  const annotationsRef = useRef(annotationsOverride ?? []);
  annotationsRef.current = annotationsOverride ?? [];
  const annDrawModeRef = useRef(annotationDrawMode);
  annDrawModeRef.current = annotationDrawMode;
  const annDraftRef = useRef(annotationDraftPoints);
  annDraftRef.current = annotationDraftPoints;
  const onAnnClickRef = useRef(onAnnotationMapClick);
  onAnnClickRef.current = onAnnotationMapClick;
  const onAnnEntityRef = useRef(onAnnotationEntityClick);
  onAnnEntityRef.current = onAnnotationEntityClick;
  const drawingEnabledRef = useRef(enableDrawing);
  drawingEnabledRef.current = enableDrawing;
  const showPrevZoneRef = useRef(showPreviousZone);
  showPrevZoneRef.current = showPreviousZone;
  const drawingMode = useIncidentStore((s) => s.drawingMode);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const viewer = new Cesium.Viewer(container, viewerOptions());
    viewerRef.current = viewer;
    tuneScene(viewer);
    void applyTerrain(viewer, config.mapTerrain);
    const ground = new Map<string, number>();
    flownHomeRef.current = false;
    const flownHome = flownHomeRef;
    const lastPanSeq = { current: 0 };
    const lastCoordSeq = { current: 0 };

    const handler = new Cesium.ScreenSpaceEventHandler(viewer.scene.canvas);
    handler.setInputAction((movement: Cesium.ScreenSpaceEventHandler.PositionedEvent) => {
      if (annDrawModeRef.current && onAnnClickRef.current) {
        const ray = viewer.camera.getPickRay(movement.position);
        const cartesian =
          (ray ? viewer.scene.globe.pick(ray, viewer.scene) : undefined) ??
          viewer.camera.pickEllipsoid(movement.position, viewer.scene.globe.ellipsoid);
        if (!cartesian) return;
        const carto = Cesium.Cartographic.fromCartesian(cartesian);
        onAnnClickRef.current({
          latitude: Number(Cesium.Math.toDegrees(carto.latitude).toFixed(6)),
          longitude: Number(Cesium.Math.toDegrees(carto.longitude).toFixed(6)),
        });
        return;
      }

      const incState = useIncidentStore.getState();
      if (drawingEnabledRef.current && incState.drawingMode) {
        const ray = viewer.camera.getPickRay(movement.position);
        const cartesian =
          (ray ? viewer.scene.globe.pick(ray, viewer.scene) : undefined) ??
          viewer.camera.pickEllipsoid(movement.position, viewer.scene.globe.ellipsoid);
        if (!cartesian) return;
        const carto = Cesium.Cartographic.fromCartesian(cartesian);
        incState.addDraftPoint({
          latitude: Number(Cesium.Math.toDegrees(carto.latitude).toFixed(6)),
          longitude: Number(Cesium.Math.toDegrees(carto.longitude).toFixed(6)),
        });
        return;
      }

      const picked = viewer.scene.pick(movement.position);
      const entityId = picked?.id instanceof Cesium.Entity ? String(picked.id.id) : null;
      if (!entityId) return;
      if (entityId.startsWith(ANN_PREFIX) && onAnnEntityRef.current) {
        const rawAnnId = entityId.slice(ANN_PREFIX.length).split(':')[0];
        const found = annotationsRef.current.find((a) => a.id === rawAnnId);
        if (found) onAnnEntityRef.current(found);
        return;
      }
      const deviceId = ownerId(entityId);
      if (entityId.startsWith('track:') || entityId.startsWith(INCIDENT_PREFIX)) return;
      const { devices, select } = useTelemetryStore.getState();
      if (devices.some((d) => d.id === deviceId && d.type === 'drone')) select(deviceId);
    }, Cesium.ScreenSpaceEventType.LEFT_CLICK);

    const renderIncident = () => {
      const incState = useIncidentStore.getState();
      const inc = incidentRef.current !== undefined ? incidentRef.current : incState.activeIncident;
      syncIncidentEntities(
        viewer,
        inc,
        drawingEnabledRef.current && incState.drawingMode,
        incState.draftPoints,
        flownHome,
        ground,
        showPrevZoneRef.current,
      );
    };

    syncEntities(viewer, useTelemetryStore.getState(), flownHome, ground, visibleRef.current);
    renderIncident();
    syncParticipantEntities(viewer, participantsRef.current, syncedNow(), ground);
    syncObservationEntities(viewer, observationsRef.current, ground);
    syncAnnotationEntities(viewer, annotationsRef.current, annDrawModeRef.current, annDraftRef.current, ground);
    const unsubscribe = useTelemetryStore.subscribe((state) => {
      syncEntities(viewer, state, flownHome, ground, visibleRef.current);
      panToDevice(viewer, state, lastPanSeq, ground);
      panToCoord(viewer, state, lastCoordSeq, ground);
    });
    const unsubscribeInc = useIncidentStore.subscribe(() => {
      renderIncident();
    });
    const offlineTimer = setInterval(() => {
      if (!viewer.isDestroyed()) {
        syncParticipantEntities(viewer, participantsRef.current, syncedNow(), ground);
      }
    }, 10_000);

    return () => {
      clearInterval(offlineTimer);
      unsubscribe();
      unsubscribeInc();
      handler.destroy();
      viewerRef.current = null;
      viewer.destroy();
    };
  }, []);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer || viewer.isDestroyed()) return;
    const ground = new Map<string, number>();
    syncEntities(viewer, useTelemetryStore.getState(), flownHomeRef, ground, visibleDeviceIds);
    const incState = useIncidentStore.getState();
    const inc = incidentOverride !== undefined ? incidentOverride : incState.activeIncident;
    syncIncidentEntities(
      viewer,
      inc,
      enableDrawing && incState.drawingMode,
      incState.draftPoints,
      flownHomeRef,
      ground,
      showPreviousZone,
    );
    syncParticipantEntities(viewer, participantsOverride ?? [], syncedNow(), ground);
    syncObservationEntities(viewer, observationsOverride ?? [], ground);
    syncAnnotationEntities(viewer, annotationsOverride ?? [], annotationDrawMode, annotationDraftPoints, ground);
  }, [
    visibleDeviceIds,
    incidentOverride,
    participantsOverride,
    observationsOverride,
    annotationsOverride,
    annotationDrawMode,
    annotationDraftPoints,
    enableDrawing,
    showPreviousZone,
  ]);

  const choose = (next: MapView) => {
    const viewer = viewerRef.current;
    if (!viewer || next === view) return;
    setViewState(next);
    setView(viewer, next);
  };

  return (
    <>
      <div
        ref={containerRef}
        className={`map-container${(enableDrawing && drawingMode) || annotationDrawMode ? ' map-drawing' : ''}`}
        data-testid={TESTIDS.mapCanvas}
      />
      <div className="map-view-toggle" role="group" aria-label="Map view" data-testid={TESTIDS.mapViewToggle}>
        {(['2d', '3d'] as const).map((v) => (
          <button
            key={v}
            type="button"
            className={v === view ? 'active' : undefined}
            aria-pressed={v === view}
            data-testid={v === '2d' ? TESTIDS.mapView2d : TESTIDS.mapView3d}
            onClick={() => choose(v)}
          >
            {v.toUpperCase()}
          </button>
        ))}
      </div>
    </>
  );
}
