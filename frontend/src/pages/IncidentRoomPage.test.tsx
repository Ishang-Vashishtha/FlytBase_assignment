import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { INCIDENT_TOPIC, type Incident } from '@cockpit/protocol';

const mockFetchIncident = vi.fn();
const mockJoinIncident = vi.fn();
const mockFetchParticipants = vi.fn().mockResolvedValue({ participants: [] });
const mockLeaveIncident = vi.fn();
const mockEndIncident = vi.fn();
const mockFetchIncidentLog = vi.fn();
const mockUpdateIncident = vi.fn();
const mockUpdateParticipantLocation = vi.fn().mockResolvedValue({ participants: [] });
const mockStopParticipantLocation = vi.fn().mockResolvedValue({ participants: [] });
const mockFetchObservations = vi.fn().mockResolvedValue({ observations: [] });
const mockCreateObservation = vi.fn();
const mockUpdateLiveStream = vi.fn().mockResolvedValue({ participants: [] });
const mockFetchAnnotations = vi.fn().mockResolvedValue({ annotations: [] });
const mockCreateAnnotation = vi.fn();
const mockUpdateAnnotation = vi.fn();
const mockDeleteAnnotation = vi.fn();
const mockFetchMessages = vi.fn().mockResolvedValue({ messages: [] });
const mockCreateMessage = vi.fn();
const mockAcknowledgeMessage = vi.fn();
const mockFetchIncidentBrief = vi.fn().mockResolvedValue({
  incident: {
    id: 'inc-1',
    title: 'Warehouse Fire',
    status: 'active',
    location: { kind: 'point', points: [{ latitude: 18.5, longitude: 73.8 }] },
    droneIds: ['drone-1'],
    ownerName: 'Ops Lead',
    startedAt: 1000,
    endedAt: null,
    updatedAt: 1000,
  },
  serverTime: 5000,
  activeParticipantsCount: 2,
  entries: [],
  observations: [],
  annotations: [],
  messages: [],
});
const mockSetParticipantReadOnly = vi.fn().mockResolvedValue({ participants: [] });

vi.mock('../api/client', () => ({
  apiFetch: vi.fn().mockResolvedValue({
    devices: [
      { id: 'drone-1', type: 'drone', name: 'Drone 1', dockId: 'dock-1' },
      { id: 'drone-2', type: 'drone', name: 'Drone 2', dockId: 'dock-2' },
    ],
  }),
}));

vi.mock('../api/incidents', () => ({
  fetchIncident: (...args: unknown[]) => mockFetchIncident(...args),
  joinIncident: (...args: unknown[]) => mockJoinIncident(...args),
  fetchParticipants: (...args: unknown[]) => mockFetchParticipants(...args),
  fetchActivity: vi.fn().mockResolvedValue({ activity: [] }),
  createInvite: vi.fn(),
  deleteInvite: vi.fn(),
  rotateInvites: vi.fn(),
  updateIncident: (...args: unknown[]) => mockUpdateIncident(...args),
  kickParticipant: vi.fn(),
  leaveIncident: (...args: unknown[]) => mockLeaveIncident(...args),
  endIncident: (...args: unknown[]) => mockEndIncident(...args),
  fetchIncidentLog: (...args: unknown[]) => mockFetchIncidentLog(...args),
  fetchDeviceTracks: vi.fn().mockResolvedValue({ track: {}, returnTrack: {} }),
  updateParticipantLocation: (...args: unknown[]) => mockUpdateParticipantLocation(...args),
  stopParticipantLocation: (...args: unknown[]) => mockStopParticipantLocation(...args),
  fetchObservations: (...args: unknown[]) => mockFetchObservations(...args),
  createObservation: (...args: unknown[]) => mockCreateObservation(...args),
  updateLiveStream: (...args: unknown[]) => mockUpdateLiveStream(...args),
  fetchAnnotations: (...args: unknown[]) => mockFetchAnnotations(...args),
  createAnnotation: (...args: unknown[]) => mockCreateAnnotation(...args),
  updateAnnotation: (...args: unknown[]) => mockUpdateAnnotation(...args),
  deleteAnnotation: (...args: unknown[]) => mockDeleteAnnotation(...args),
  fetchMessages: (...args: unknown[]) => mockFetchMessages(...args),
  createMessage: (...args: unknown[]) => mockCreateMessage(...args),
  acknowledgeMessage: (...args: unknown[]) => mockAcknowledgeMessage(...args),
  fetchIncidentBrief: (...args: unknown[]) => mockFetchIncidentBrief(...args),
  setParticipantReadOnly: (...args: unknown[]) => mockSetParticipantReadOnly(...args),
  observationMediaUrl: (url: string) => url,
}));

const mockSocketSubscribe = vi.fn((..._args: unknown[]): (() => void) => () => undefined);

vi.mock('../socket/socket-client', () => ({
  socketClient: {
    status: 'connected',
    fault: null,
    connect: vi.fn(),
    disconnect: vi.fn(),
    subscribe: (topic: string, handler: (payload: unknown) => void) => mockSocketSubscribe(topic, handler),
    emit: vi.fn(),
    onEvent: vi.fn(() => () => undefined),
    onError: vi.fn(() => () => undefined),
    onStatus: vi.fn(() => () => undefined),
    onFault: vi.fn(() => () => undefined),
  },
}));

vi.mock('../components/CesiumMap', () => ({
  CesiumMap: () => <div data-testid="mock-map" />,
}));

import { IncidentRoomPage, extractInviteToken } from './IncidentRoomPage';
import { useIncidentStore } from '../store/incident.store';
import { useTelemetryStore } from '../store/telemetry.store';

const INCIDENT: Incident = {
  id: 'inc-1',
  title: 'Warehouse Fire',
  status: 'active',
  location: { kind: 'point', points: [{ latitude: 18.5, longitude: 73.8 }] },
  droneIds: ['drone-1'],
  ownerName: 'Ops Lead',
  startedAt: 1000,
  endedAt: null,
  updatedAt: 1000,
};

function renderRoom(initialEntry: string) {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/incident/:id" element={<IncidentRoomPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('IncidentRoomPage (FR-1.3 onboarding & recovery)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    useIncidentStore.getState().reset();
    useTelemetryStore.getState().reset();
  });

  it('extracts tokens from full URLs, query fragments, or raw tokens', () => {
    expect(extractInviteToken('http://localhost:4010/incident/inc-1?token=abc-123')).toBe('abc-123');
    expect(extractInviteToken('/incident/inc-1?token=xyz_99')).toBe('xyz_99');
    expect(extractInviteToken('  raw-tok-1  ')).toBe('raw-tok-1');
  });

  it('pre-fills remembered name and responder type from localStorage and blocks double-submit', async () => {
    localStorage.setItem('flytbase_participant_name', 'Chief Rao');
    localStorage.setItem('flytbase_responder_type', 'hazmat');

    mockFetchIncident.mockResolvedValue({
      incident: INCIDENT,
      role: 'responder',
      invitedBy: { participantId: 'owner', name: 'Ops Lead', role: 'owner' },
    });

    let resolveJoin!: (value: unknown) => void;
    mockJoinIncident.mockImplementation(
      () =>
        new Promise((r) => {
          resolveJoin = r;
        }),
    );

    renderRoom('/incident/inc-1?token=resp-tok');

    const nameInput = (await screen.findByTestId('join-name-input')) as HTMLInputElement;
    const typeSelect = screen.getByTestId('join-responder-type-select') as HTMLSelectElement;
    expect(nameInput.value).toBe('Chief Rao');
    expect(typeSelect.value).toBe('hazmat');

    // Update name and click Join twice rapidly before request settles
    fireEvent.change(nameInput, { target: { value: 'Maya' } });
    fireEvent.change(typeSelect, { target: { value: 'fire' } });
    const submitBtn = screen.getByTestId('join-submit-btn');
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);

    expect(mockJoinIncident).toHaveBeenCalledTimes(1);
    expect(mockJoinIncident).toHaveBeenCalledWith('inc-1', {
      token: 'resp-tok',
      name: 'Maya',
      responderType: 'fire',
      clientId: expect.any(String),
    });

    resolveJoin({
      incident: INCIDENT,
      role: 'responder',
      participantToken: 'pt-1',
      participant: {
        id: 'part-1',
        name: 'Maya',
        label: 'Responder 1',
        hasCustomName: true,
        role: 'responder',
        responderType: 'fire',
        invitedBy: { participantId: 'owner', name: 'Ops Lead', role: 'owner' },
        inviteTokenId: 'inv-1',
        joinedAt: 2000,
        connected: true,
      },
      invites: { responderToken: 'r2', observerToken: 'o2', inviteLocked: false },
    });

    await screen.findByTestId('incident-room-title');
    expect(localStorage.getItem('flytbase_participant_name')).toBe('Maya');
    expect(localStorage.getItem('flytbase_responder_type')).toBe('fire');

    // Mobile left-panel toggle defaults collapsed and expands on click
    const toggleBtn = screen.getByTestId('mobile-panel-toggle');
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute('aria-expanded', 'true');
  });

  it('recovers from locked joins on Retry and allows pasting an invite link when token is missing', async () => {
    // Case 1: Missing token shows recovery box, pasting URL opens join screen
    renderRoom('/incident/inc-1');
    const recoveryInput = await screen.findByTestId('recovery-token-input');

    mockFetchIncident.mockRejectedValueOnce(new Error('New joins are currently locked by the incident owner'));
    fireEvent.change(recoveryInput, {
      target: { value: 'http://localhost:4010/incident/inc-1?token=obs-tok' },
    });
    fireEvent.click(screen.getByTestId('recovery-token-submit'));

    expect(await screen.findByText('Joins Currently Locked')).toBeInTheDocument();

    // Case 2: Owner unlocks joins -> Retry Access loads the Observer join card (no responder type dropdown)
    mockFetchIncident.mockResolvedValueOnce({
      incident: INCIDENT,
      role: 'observer',
      invitedBy: { participantId: 'owner', name: 'Ops Lead', role: 'owner' },
    });
    fireEvent.click(screen.getByTestId('retry-access-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('join-name-input')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('join-responder-type-select')).not.toBeInTheDocument();
  });

  it('prompts responder with cascade confirmation when leaving with active invitees', async () => {
    const respA = {
      id: 'part-a',
      name: 'RespA',
      label: 'Responder 1',
      hasCustomName: true,
      role: 'responder' as const,
      responderType: 'fire' as const,
      invitedBy: { participantId: 'owner', name: 'Ops Lead', role: 'owner' as const },
      inviteTokenId: 'inv-1',
      joinedAt: 2000,
      connected: true,
      presence: 'online' as const,
    };
    const obsB = {
      id: 'part-b',
      name: 'ObsB',
      label: 'Observer 1',
      hasCustomName: true,
      role: 'observer' as const,
      invitedBy: { participantId: 'part-a', name: 'RespA', role: 'responder' as const },
      inviteTokenId: 'inv-2',
      joinedAt: 2500,
      connected: true,
      presence: 'online' as const,
    };

    sessionStorage.setItem('flytbase_incident_participant_inc-1', 'pt-a');
    mockFetchIncident.mockResolvedValueOnce({
      incident: INCIDENT,
      role: 'responder',
      participant: respA,
      invites: { responderToken: 'r2', observerToken: 'o2', inviteLocked: false },
    });
    mockFetchParticipants.mockResolvedValueOnce({ participants: [respA, obsB] });
    mockLeaveIncident.mockResolvedValueOnce({ participants: [{ ...respA, presence: 'left' }] });

    renderRoom('/incident/inc-1');

    const leaveBtn = await screen.findByTestId('leave-incident-btn');
    await waitFor(() => {
      expect(screen.getByTestId('participants-toggle')).toHaveTextContent('2');
    });

    fireEvent.click(leaveBtn);
    expect(await screen.findByTestId('leave-cascade-modal')).toBeInTheDocument();
    expect(
      screen.getByText(/Do you also want to remove everyone you invited \(and their invitees\) from the incident\?/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('leave-cascade-yes'));
    await waitFor(() => {
      expect(mockLeaveIncident).toHaveBeenCalledWith('inc-1', 'pt-a', true);
    });
    expect(await screen.findByText('You have left this incident.')).toBeInTheDocument();
  });

  it('hides retry & recovery UI when user was kicked from incident', async () => {
    const kickedErr = Object.assign(
      new Error('You were removed from this incident and cannot rejoin with the same device.'),
      { code: 'kicked' },
    );
    mockFetchIncident.mockRejectedValueOnce(kickedErr);

    renderRoom('/incident/inc-1?token=resp-tok');

    expect(await screen.findByText('Removed from Incident')).toBeInTheDocument();
    expect(screen.queryByTestId('retry-access-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('recovery-token-input')).not.toBeInTheDocument();
  });

  it('allows owner to end incident from room and transitions to read-only closed summary view', async () => {
    useIncidentStore.getState().setOwnerSession(INCIDENT, 'owner-sec', {
      responderToken: 'r1',
      observerToken: 'o1',
      inviteLocked: false,
    });
    mockFetchIncident.mockResolvedValueOnce({
      incident: INCIDENT,
      role: 'owner',
      invites: { responderToken: 'r1', observerToken: 'o1', inviteLocked: false },
    });
    mockEndIncident.mockResolvedValueOnce({
      incident: { ...INCIDENT, status: 'closed', endedAt: 9000, updatedAt: 9000 },
    });

    renderRoom('/incident/inc-1');

    const endBtn = await screen.findByTestId('end-incident-room-btn');
    fireEvent.click(endBtn);
    expect(await screen.findByTestId('end-incident-modal')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('end-incident-confirm-btn'));
    await waitFor(() => {
      expect(mockEndIncident).toHaveBeenCalledWith('inc-1', 'owner-sec');
    });

    expect(await screen.findByTestId('closed-summary-panel')).toBeInTheDocument();
    expect(screen.getByTestId('incident-role-badge')).toHaveTextContent('OWNER · READ-ONLY SUMMARY');
    expect(screen.queryByTestId('room-invites-toggle')).not.toBeInTheDocument();
    expect(screen.queryByTestId('end-incident-room-btn')).not.toBeInTheDocument();
    expect(useIncidentStore.getState().activeIncident).toBeNull();
  });

  it('shows Incident Ended screen without retry/recovery when closed for non-owner', async () => {
    const closedErr = Object.assign(new Error('This incident has ended. Live access is closed.'), {
      code: 'closed',
    });
    mockFetchIncident.mockRejectedValueOnce(closedErr);

    renderRoom('/incident/inc-1?token=obs-tok');

    expect(await screen.findByText('Incident Ended')).toBeInTheDocument();
    expect(screen.queryByTestId('retry-access-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId('recovery-token-input')).not.toBeInTheDocument();
  });

  it('shows View Log File only after closing for owner and renders full drone/participant log without download', async () => {
    const closedIncident = {
      ...INCIDENT,
      category: 'fire' as const,
      severity: 'high' as const,
      description: 'Warehouse perimeter check',
      status: 'closed' as const,
      endedAt: 9000,
      updatedAt: 9000,
    };
    useIncidentStore.getState().setOwnerSession(INCIDENT, 'owner-sec', {
      responderToken: 'r1',
      observerToken: 'o1',
      inviteLocked: false,
    });
    mockFetchIncident.mockResolvedValueOnce({
      incident: INCIDENT,
      role: 'owner',
      invites: { responderToken: 'r1', observerToken: 'o1', inviteLocked: false },
    });
    mockEndIncident.mockResolvedValueOnce({ incident: closedIncident });
    mockFetchIncidentLog.mockResolvedValueOnce({
      incident: closedIncident,
      participants: [
        {
          id: 'p1',
          name: 'Alex',
          label: 'Alex',
          hasCustomName: true,
          role: 'responder',
          responderType: 'fire',
          invitedBy: { participantId: 'owner', name: 'Owner', role: 'owner' },
          inviteTokenId: 'inv-1',
          joinedAt: 2000,
          connected: false,
          presence: 'disconnected',
        },
      ],
      entries: [
        {
          id: 'log-1',
          timestamp: 1500,
          category: 'incident',
          source: 'Owner',
          event: 'Incident started',
        },
        {
          id: 'log-1b',
          timestamp: 1800,
          category: 'incident',
          source: 'Ops Lead',
          event: 'Incident settings updated',
          details: 'Severity: UNSET -> HIGH',
        },
        {
          id: 'log-2',
          timestamp: 2000,
          category: 'participant',
          source: 'Alex',
          event: 'Joined incident',
          details: 'responder via Owner',
        },
        {
          id: 'log-3',
          timestamp: 3000,
          category: 'drone',
          source: 'Drone 1',
          event: 'Position update (active)',
          drone: {
            deviceId: 'drone_1',
            deviceName: 'Drone 1',
            flightStatus: 'active',
            headingDeg: 135,
            batteryPct: 82,
            distanceM: 120,
            altitudeM: 45,
            latitude: 18.521,
            longitude: 73.856,
          },
        },
      ],
    });

    renderRoom('/incident/inc-1');

    const endBtn = await screen.findByTestId('end-incident-room-btn');
    expect(screen.queryByTestId('view-log-file-btn')).not.toBeInTheDocument();

    fireEvent.click(endBtn);
    fireEvent.click(await screen.findByTestId('end-incident-confirm-btn'));

    const viewLogBtn = await screen.findByTestId('view-log-file-btn');
    fireEvent.click(viewLogBtn);

    await waitFor(() => {
      expect(mockFetchIncidentLog).toHaveBeenCalledWith('inc-1', 'owner-sec');
    });

    const modal = await screen.findByTestId('incident-log-modal');
    expect(modal).toBeInTheDocument();
    expect(modal).toHaveTextContent('Heading: 135°');
    expect(modal).toHaveTextContent('Battery: 82%');
    expect(modal).toHaveTextContent('Distance: 120 m');
    expect(modal).toHaveTextContent('Joined incident');
    expect(modal).toHaveTextContent('Incident settings updated');
    expect(modal).toHaveTextContent('Severity: UNSET -> HIGH');
    expect(modal).not.toHaveTextContent(/download/i);
    expect(screen.getByRole('button', { name: 'All (3)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Drone (1)' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Participant (1)' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Incident \(/ })).not.toBeInTheDocument();
  });

  it('shows ACTIVE & running timer on join screen and room header, and lets owner edit settings inside room', async () => {
    const startedAt = Date.now() - 75_000;
    const liveInc = { ...INCIDENT, startedAt, severity: 'critical' as const };
    mockFetchIncident.mockResolvedValueOnce({
      incident: liveInc,
      role: 'observer',
      invitedBy: { participantId: 'owner', name: 'Owner', role: 'owner' },
    });

    renderRoom('/incident/inc-1?token=obs-tok');
    const joinTimer = await screen.findByTestId('join-incident-timer');
    expect(joinTimer).toHaveTextContent(/Running 01:1[56]/);
    expect(screen.getByTestId('join-incident-severity')).toHaveTextContent('Severity: CRITICAL');
    expect(screen.getByText('ACTIVE')).toBeInTheDocument();
    expect(screen.queryByTestId('room-settings-btn')).not.toBeInTheDocument();

    useIncidentStore.getState().setOwnerSession(liveInc, 'owner-sec', {
      responderToken: 'r1',
      observerToken: 'o1',
      inviteLocked: false,
    });
    mockFetchIncident.mockResolvedValueOnce({
      incident: liveInc,
      role: 'owner',
      invites: { responderToken: 'r1', observerToken: 'o1', inviteLocked: false },
    });
    mockUpdateIncident.mockResolvedValueOnce({
      incident: { ...liveInc, title: 'Updated Fire Title', category: 'fire', severity: 'high' },
    });

    renderRoom('/incident/inc-1');
    expect(await screen.findByTestId('incident-status-badge')).toHaveTextContent('ACTIVE');
    expect(screen.getByTestId('incident-room-timer')).toHaveTextContent(/Started .* · Running 01:1/);

    const settingsBtn = await screen.findByTestId('room-settings-btn');
    fireEvent.click(settingsBtn);
    expect(await screen.findByTestId('room-settings-drawer')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('incident-title-input'), {
      target: { value: 'Updated Fire Title' },
    });
    fireEvent.click(screen.getByTestId('incident-submit-btn'));

    await waitFor(() => {
      expect(mockUpdateIncident).toHaveBeenCalledWith(
        'inc-1',
        'owner-sec',
        expect.objectContaining({ title: 'Updated Fire Title' }),
      );
    });
    expect(screen.getByTestId('incident-room-title')).toHaveTextContent('Updated Fire Title');
  });

  it('lets observer/responder share and stop live browser GPS location (FR-2.2)', async () => {
    let watchCb: ((pos: GeolocationPosition) => void) | undefined;
    const mockClearWatch = vi.fn();
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        watchPosition: vi.fn((cb) => {
          watchCb = cb;
          return 42;
        }),
        clearWatch: mockClearWatch,
      },
    });

    sessionStorage.setItem('flytbase_incident_participant_inc-1', 'obs-pt');
    mockFetchIncident.mockResolvedValueOnce({
      incident: INCIDENT,
      role: 'observer',
      participant: {
        id: 'p-obs',
        name: 'Observer 1',
        label: 'Observer 1',
        hasCustomName: false,
        role: 'observer',
        invitedBy: { participantId: 'owner', name: 'Ops Lead', role: 'owner' },
        inviteTokenId: 'i1',
        joinedAt: 2000,
        connected: true,
        presence: 'online',
      },
    });

    renderRoom('/incident/inc-1');

    const gpsBtn = await screen.findByTestId('share-location-btn');
    expect(gpsBtn).toHaveTextContent('Share GPS');
    fireEvent.click(gpsBtn);

    expect(watchCb).toBeDefined();
    watchCb!({
      coords: {
        latitude: 18.5234,
        longitude: 73.8543,
        accuracy: 8,
        heading: 90,
        speed: 1.5,
        altitude: null,
        altitudeAccuracy: null,
      },
      timestamp: Date.now(),
    } as GeolocationPosition);

    await waitFor(() => {
      expect(mockUpdateParticipantLocation).toHaveBeenCalledWith(
        'inc-1',
        { participantToken: 'obs-pt' },
        expect.objectContaining({
          latitude: 18.5234,
          longitude: 73.8543,
          source: 'gps',
        }),
      );
    });
    expect(gpsBtn).toHaveTextContent('GPS Live');

    fireEvent.click(gpsBtn);
    expect(mockClearWatch).toHaveBeenCalledWith(42);
    await waitFor(() => {
      expect(mockStopParticipantLocation).toHaveBeenCalledWith('inc-1', { participantToken: 'obs-pt' });
    });
  });

  it('defaults GPS ON automatically for responder and owner, and keeps it OFF by default for observer', async () => {
    const watchSpy = vi.fn(() => 99);
    Object.defineProperty(navigator, 'geolocation', {
      configurable: true,
      value: {
        watchPosition: watchSpy,
        clearWatch: vi.fn(),
      },
    });

    sessionStorage.setItem('flytbase_incident_participant_inc-1', 'resp-pt');
    mockFetchIncident.mockResolvedValueOnce({
      incident: INCIDENT,
      role: 'responder',
      participant: {
        id: 'p-resp',
        name: 'Responder 1',
        label: 'Responder 1',
        hasCustomName: false,
        role: 'responder',
        responderType: 'fire',
        invitedBy: { participantId: 'owner', name: 'Ops Lead', role: 'owner' },
        inviteTokenId: 'i1',
        joinedAt: 2000,
        connected: true,
        presence: 'online',
      },
    });

    const first = renderRoom('/incident/inc-1');
    const respGpsBtn = await screen.findByTestId('share-location-btn');
    await waitFor(() => {
      expect(watchSpy).toHaveBeenCalledTimes(1);
    });
    expect(respGpsBtn).toHaveTextContent('GPS Live');
    first.unmount();

    // Observer defaults to OFF
    watchSpy.mockClear();
    sessionStorage.setItem('flytbase_incident_participant_inc-1', 'obs-pt');
    mockFetchIncident.mockResolvedValueOnce({
      incident: INCIDENT,
      role: 'observer',
      participant: {
        id: 'p-obs',
        name: 'Observer 1',
        label: 'Observer 1',
        hasCustomName: false,
        role: 'observer',
        invitedBy: { participantId: 'owner', name: 'Ops Lead', role: 'owner' },
        inviteTokenId: 'i2',
        joinedAt: 2000,
        connected: true,
        presence: 'online',
      },
    });
    renderRoom('/incident/inc-1');
    const obsGpsBtn = await screen.findByTestId('share-location-btn');
    expect(obsGpsBtn).toHaveTextContent('Share GPS');
    expect(watchSpy).not.toHaveBeenCalled();
  });

  it('shows Jump to Incident toast alert & previous-zone toggle when owner updates location (FR-2.4)', async () => {
    const subs = new Map<string, (payload: unknown) => void>();
    mockSocketSubscribe.mockImplementation((...args: unknown[]) => {
      const [topicName, handler] = args as [string, (payload: unknown) => void];
      subs.set(topicName, handler);
      return () => {
        subs.delete(topicName);
      };
    });

    useTelemetryStore.setState({ alerts: [], panCoordRequest: null });
    sessionStorage.setItem('flytbase_incident_participant_inc-1', 'obs-pt');
    mockFetchIncident.mockResolvedValueOnce({
      incident: INCIDENT,
      role: 'observer',
      participant: {
        id: 'p-obs',
        name: 'Observer 1',
        label: 'Observer 1',
        hasCustomName: false,
        role: 'observer',
        invitedBy: { participantId: 'owner', name: 'Ops Lead', role: 'owner' },
        inviteTokenId: 'i2',
        joinedAt: 2000,
        connected: true,
        presence: 'online',
      },
    });

    renderRoom('/incident/inc-1');
    expect(await screen.findByTestId('jump-incident-btn')).toBeInTheDocument();
    expect(screen.queryByTestId('toggle-prev-zone-btn')).not.toBeInTheDocument();

    const incCb = subs.get(INCIDENT_TOPIC);
    expect(incCb).toBeDefined();

    const nextLoc = {
      kind: 'polygon' as const,
      points: [
        { latitude: 18.53, longitude: 73.86 },
        { latitude: 18.532, longitude: 73.862 },
        { latitude: 18.528, longitude: 73.864 },
      ],
    };
    const updatedIncident: Incident = {
      ...INCIDENT,
      location: nextLoc,
      locationHistory: [
        { location: INCIDENT.location, changedAt: 1000, changedBy: 'Ops Lead' },
        { location: nextLoc, changedAt: 5000, changedBy: 'Ops Lead' },
      ],
      updatedAt: 5000,
    };

    fireEvent(window, new Event('focus'));
    incCb!(updatedIncident);

    const jumpToastBtn = await screen.findByTestId('toast-jump-incident-btn');
    expect(jumpToastBtn).toHaveTextContent('Jump to Incident');
    expect(await screen.findByTestId('toggle-prev-zone-btn')).toHaveTextContent('Hide Original Zone');

    fireEvent.click(jumpToastBtn);
    const req = useTelemetryStore.getState().panCoordRequest;
    expect(req).not.toBeNull();
    expect(req!.latitude).toBeCloseTo(18.53, 3);
    expect(req!.longitude).toBeCloseTo(73.862, 3);
  });

  it('hides numeric drone telemetry for observers by default and lets them toggle it on', async () => {
    sessionStorage.setItem('flytbase_incident_participant_inc-1', 'obs-pt');
    useTelemetryStore.setState({
      devices: [
        { id: 'drone-1', type: 'drone', name: 'Drone 1', dockId: 'dock-1' },
      ],
      selectedDeviceId: 'drone-1',
      data: {
        'drone-1': {
          battery: { percent: 77, voltage: 23.1, temperature: 30, remaining_flight_time: 900 },
          flight_status: { flight_status: 'in_flight', mode: 'auto', in_air: true, armed: true },
        },
      },
    });
    mockFetchIncident.mockResolvedValueOnce({
      incident: INCIDENT,
      role: 'observer',
      participant: {
        id: 'p-obs',
        name: 'Observer 1',
        label: 'Observer 1',
        hasCustomName: false,
        role: 'observer',
        invitedBy: { participantId: 'owner', name: 'Ops Lead', role: 'owner' },
        inviteTokenId: 'i2',
        joinedAt: 2000,
        connected: true,
        presence: 'online',
      },
    });

    renderRoom('/incident/inc-1');
    const toggleBtn = await screen.findByTestId('observer-telemetry-toggle');
    expect(toggleBtn).toHaveTextContent('Show Telemetry');
    expect(screen.getByTestId('telemetry-hidden-notice')).toBeInTheDocument();
    expect(screen.queryByTestId('telemetry-battery')).not.toBeInTheDocument();

    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveTextContent('Hide Telemetry');
    expect(await screen.findByTestId('telemetry-battery')).toHaveTextContent('77 %');
  });

  it('opens Field Feed beside roster, lets participant share observation note, and locates on map (FR-4.1)', async () => {
    sessionStorage.setItem('flytbase_incident_participant_inc-1', 'obs-pt');
    useTelemetryStore.setState({ panCoordRequest: null });
    mockCreateObservation.mockResolvedValueOnce({
      observation: {
        id: 'obs-1',
        incidentId: 'inc-1',
        authorId: 'p-obs',
        authorName: 'Observer 1',
        authorRole: 'observer',
        note: 'Spotted flare near east gate',
        location: { latitude: 18.51, longitude: 73.81 },
        createdAt: 4000,
      },
    });
    mockFetchIncident.mockResolvedValueOnce({
      incident: INCIDENT,
      role: 'observer',
      participant: {
        id: 'p-obs',
        name: 'Observer 1',
        label: 'Observer 1',
        hasCustomName: false,
        role: 'observer',
        invitedBy: { participantId: 'owner', name: 'Ops Lead', role: 'owner' },
        inviteTokenId: 'i2',
        joinedAt: 2000,
        connected: true,
        presence: 'online',
        location: { latitude: 18.51, longitude: 73.81, source: 'gps', updatedAt: 3000, lastMovedAt: 3000 },
      },
    });
    mockFetchParticipants.mockResolvedValueOnce({
      participants: [
        {
          id: 'p-obs',
          name: 'Observer 1',
          label: 'Observer 1',
          hasCustomName: false,
          role: 'observer',
          invitedBy: { participantId: 'owner', name: 'Ops Lead', role: 'owner' },
          inviteTokenId: 'i2',
          joinedAt: 2000,
          connected: true,
          presence: 'online',
          location: { latitude: 18.51, longitude: 73.81, source: 'gps', updatedAt: 3000, lastMovedAt: 3000 },
        },
      ],
    });

    renderRoom('/incident/inc-1');
    const feedFab = await screen.findByTestId('field-feed-toggle-btn');
    fireEvent.click(feedFab);

    expect(await screen.findByTestId('field-feed-panel')).toBeInTheDocument();
    expect(screen.getByTestId('field-feed-snap-btn')).toBeInTheDocument();

    fireEvent.change(screen.getByTestId('field-feed-note-input'), {
      target: { value: 'Spotted flare near east gate' },
    });
    fireEvent.click(screen.getByTestId('field-feed-submit-btn'));

    await waitFor(() => {
      expect(mockCreateObservation).toHaveBeenCalledWith(
        'inc-1',
        { participantToken: 'obs-pt' },
        expect.objectContaining({
          note: 'Spotted flare near east gate',
          location: { latitude: 18.51, longitude: 73.81 },
        }),
      );
    });

    const card = await screen.findByTestId('observation-card-obs-1');
    expect(card).toHaveTextContent('Spotted flare near east gate');
    fireEvent.click(card.querySelector('.btn-locate') as HTMLButtonElement);
    expect(useTelemetryStore.getState().panCoordRequest).toMatchObject({ latitude: 18.51, longitude: 73.81 });
  });

  it('shows LIVE video icon in front of live streaming participant in roster and opens viewer modal', async () => {
    useIncidentStore.getState().setOwnerSession(INCIDENT, 'owner-tok', {
      responderToken: 'r-tok',
      observerToken: 'o-tok',
      inviteLocked: false,
    });
    mockFetchIncident.mockResolvedValue({ incident: INCIDENT, role: 'owner' });
    mockFetchParticipants.mockResolvedValue({
      participants: [
        {
          id: 'owner',
          name: 'Ops Lead',
          label: 'Ops Lead',
          hasCustomName: true,
          role: 'owner',
          connected: true,
          presence: 'online',
          joinedAt: 1000,
          invitedBy: null,
          inviteTokenId: null,
        },
        {
          id: 'p-resp',
          name: 'Scout Bravo',
          label: 'Scout Bravo',
          hasCustomName: true,
          role: 'responder',
          responderType: 'fire',
          connected: true,
          presence: 'online',
          joinedAt: 2000,
          invitedBy: { participantId: 'owner', name: 'Ops Lead', role: 'owner' },
          inviteTokenId: 'i-resp',
          liveStream: { active: true, kind: 'camera', startedAt: 2500 },
        },
      ],
    });
    (globalThis as unknown as { RTCPeerConnection?: unknown }).RTCPeerConnection = vi.fn(() => ({
      addTransceiver: vi.fn(),
      createAnswer: vi.fn().mockResolvedValue({ type: 'answer', sdp: 'v=0' }),
      setLocalDescription: vi.fn().mockResolvedValue(undefined),
      setRemoteDescription: vi.fn().mockResolvedValue(undefined),
      addIceCandidate: vi.fn().mockResolvedValue(undefined),
      close: vi.fn(),
      ontrack: null,
      onicecandidate: null,
      onconnectionstatechange: null,
    }));

    renderRoom('/incident/inc-1');
    const rosterFab = await screen.findByTestId('participants-toggle');
    fireEvent.click(rosterFab);

    const liveBtn = await screen.findByTestId('watch-stream-p-resp');
    expect(liveBtn).toHaveTextContent('LIVE');
    fireEvent.click(liveBtn);

    expect(await screen.findByTestId('live-stream-modal')).toBeInTheDocument();
  });

  it('supports Roster @Tag -> Chat prefill, message acknowledge, and role-scoped annotation edit buttons (FR-4.2, FR-4.3)', async () => {
    sessionStorage.setItem('flytbase_incident_participant_inc-1', 'obs-pt');
    mockFetchIncident.mockResolvedValue({
      incident: INCIDENT,
      role: 'observer',
      participant: {
        id: 'p-obs',
        name: 'Observer One',
        label: 'Observer One',
        hasCustomName: true,
        role: 'observer',
        connected: true,
        presence: 'online',
        joinedAt: 2000,
        invitedBy: { participantId: 'owner', name: 'Ops Lead', role: 'owner' },
        inviteTokenId: 'i2',
      },
    });
    mockFetchParticipants.mockResolvedValue({
      participants: [
        {
          id: 'owner',
          name: 'Ops Lead',
          label: 'Ops Lead',
          hasCustomName: true,
          role: 'owner',
          connected: true,
          presence: 'online',
          joinedAt: 1000,
          invitedBy: null,
          inviteTokenId: null,
        },
        {
          id: 'p-obs',
          name: 'Observer One',
          label: 'Observer One',
          hasCustomName: true,
          role: 'observer',
          connected: true,
          presence: 'online',
          joinedAt: 2000,
          invitedBy: { participantId: 'owner', name: 'Ops Lead', role: 'owner' },
          inviteTokenId: 'i2',
        },
      ],
    });
    mockFetchMessages.mockResolvedValue({
      messages: [
        {
          id: 'm-1',
          incidentId: 'inc-1',
          senderId: 'owner',
          senderName: 'Ops Lead',
          senderRole: 'owner',
          text: '@all Pull back from north wall',
          priority: true,
          tags: [{ raw: '@all', kind: 'all', label: 'Everyone' }],
          targetParticipantIds: ['p-obs'],
          acks: [],
          createdAt: 3000,
        },
      ],
    });
    mockAcknowledgeMessage.mockResolvedValue({
      message: {
        id: 'm-1',
        incidentId: 'inc-1',
        senderId: 'owner',
        senderName: 'Ops Lead',
        senderRole: 'owner',
        text: '@all Pull back from north wall',
        priority: true,
        tags: [{ raw: '@all', kind: 'all', label: 'Everyone' }],
        targetParticipantIds: ['p-obs'],
        acks: [{ participantId: 'p-obs', participantName: 'Observer One', ackedAt: 4000 }],
        createdAt: 3000,
      },
    });
    mockFetchAnnotations.mockResolvedValue({
      annotations: [
        {
          id: 'ann-owner',
          incidentId: 'inc-1',
          authorId: 'owner',
          authorName: 'Ops Lead',
          authorRole: 'owner',
          kind: 'point',
          category: 'hazard',
          label: 'Main Tank',
          points: [{ latitude: 18.51, longitude: 73.81 }],
          status: 'active',
          createdAt: 2500,
          updatedAt: 2500,
        },
        {
          id: 'ann-own',
          incidentId: 'inc-1',
          authorId: 'p-obs',
          authorName: 'Observer One',
          authorRole: 'observer',
          kind: 'point',
          category: 'general',
          label: 'Gate View',
          points: [{ latitude: 18.52, longitude: 73.82 }],
          status: 'active',
          createdAt: 2600,
          updatedAt: 2600,
        },
      ],
    });

    renderRoom('/incident/inc-1');
    const rosterFab = await screen.findByTestId('participants-toggle');
    fireEvent.click(rosterFab);

    // Click @Tag on owner row -> switches to Chat with @Ops Lead prefilled & shows Ack button
    const tagBtn = await screen.findByTestId('tag-participant-owner');
    fireEvent.click(tagBtn);
    const chatInput = await screen.findByTestId('chat-input');
    expect((chatInput as HTMLTextAreaElement).value).toContain('@Ops Lead');

    const ackBtn = await screen.findByTestId('chat-ack-btn-m-1');
    fireEvent.click(ackBtn);
    await waitFor(() => {
      expect(mockAcknowledgeMessage).toHaveBeenCalledWith('inc-1', { participantToken: 'obs-pt' }, 'm-1');
    });

    // Switch to Pins tab -> Observer can edit/delete own annotation, NOT owner's annotation
    fireEvent.click(screen.getByTestId('participants-tab-annotations'));
    expect(await screen.findByTestId('ann-card-ann-owner')).toBeInTheDocument();
    expect(screen.queryByTestId('ann-edit-btn-ann-owner')).toBeNull();
    expect(screen.getByTestId('ann-edit-btn-ann-own')).toBeInTheDocument();
    expect(screen.getByTestId('ann-delete-btn-ann-own')).toBeInTheDocument();

    // Clicking active tab again closes the whole popover on desktop & mobile
    fireEvent.click(screen.getByTestId('participants-tab-annotations'));
    expect(screen.queryByTestId('participants-panel')).toBeNull();

    // Re-open Pins and click Locate -> pans map AND auto-closes popover
    fireEvent.click(screen.getByTestId('annotations-toggle-btn'));
    const pinCard = await screen.findByTestId('ann-card-ann-owner');
    fireEvent.click(pinCard.querySelector('.btn-locate') as HTMLButtonElement);
    expect(screen.queryByTestId('participants-panel')).toBeNull();
    expect(useTelemetryStore.getState().panCoordRequest).toMatchObject({ latitude: 18.51, longitude: 73.81 });
  });

  it('opens Situation Brief modal on click (FR-5.1) and supports right-click Read-Only toggle on Observer in Roster', async () => {
    useIncidentStore.getState().setOwnerSession(INCIDENT, 'owner-tok', {
      responderToken: 'r-tok',
      observerToken: 'o-tok',
      inviteLocked: false,
    });
    mockFetchIncident.mockResolvedValue({
      incident: { ...INCIDENT, startedAt: Date.now() },
      role: 'owner',
    });
    mockFetchParticipants.mockResolvedValue({
      participants: [
        {
          id: 'owner',
          name: 'Ops Lead',
          label: 'Ops Lead',
          hasCustomName: true,
          role: 'owner',
          connected: true,
          presence: 'online',
          joinedAt: 1000,
          invitedBy: null,
          inviteTokenId: null,
        },
        {
          id: 'p-obs',
          name: 'Guest Viewer',
          label: 'Guest Viewer',
          hasCustomName: true,
          role: 'observer',
          connected: true,
          presence: 'online',
          joinedAt: 2000,
          invitedBy: { participantId: 'owner', name: 'Ops Lead', role: 'owner' },
          inviteTokenId: 'i2',
        },
      ],
    });
    mockFetchIncidentBrief.mockResolvedValue({
      incident: INCIDENT,
      serverTime: 5000,
      activeParticipantsCount: 2,
      entries: [
        {
          id: 'l-1',
          timestamp: 2000,
          category: 'simulator',
          source: 'Fault Injector',
          event: 'Injected fault: socket-delay',
        },
      ],
      observations: [],
      annotations: [],
      messages: [],
    });

    renderRoom('/incident/inc-1');
    const briefBtn = await screen.findByTestId('brief-btn');
    fireEvent.click(briefBtn);
    const briefModal = await screen.findByTestId('brief-modal');
    expect(briefModal).toHaveTextContent('Injected fault: socket-delay');
    fireEvent.click(briefModal.querySelector('.log-modal-header button') as HTMLButtonElement);

    const rosterFab = await screen.findByTestId('participants-toggle');
    fireEvent.click(rosterFab);
    const obsRow = await screen.findByTestId('participant-row-p-obs');
    fireEvent.contextMenu(obsRow.querySelector('.tree-row') as HTMLElement);
    const toggleBtn = await screen.findByTestId('context-toggle-readonly-p-obs');
    expect(toggleBtn).toHaveTextContent('Enable Read-Only Mode');
    fireEvent.click(toggleBtn);

    await waitFor(() => {
      expect(mockSetParticipantReadOnly).toHaveBeenCalledWith(
        'inc-1',
        { ownerToken: 'owner-tok' },
        'p-obs',
        { readOnly: true },
      );
    });
  });
});
