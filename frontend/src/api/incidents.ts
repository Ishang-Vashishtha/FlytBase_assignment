import type {
  CreateAnnotationRequest,
  CreateChatMessageRequest,
  CreateIncidentRequest,
  CreateIncidentResponse,
  CreateObservationRequest,
  DeviceTracksResponse,
  FieldObservation,
  Incident,
  IncidentAccessResponse,
  IncidentActivityEvent,
  IncidentAnnotation,
  IncidentBriefReport,
  IncidentChatMessage,
  IncidentHistoryItem,
  IncidentInvites,
  IncidentLogReport,
  IncidentParticipant,
  InviteRoleTarget,
  JoinIncidentRequest,
  JoinIncidentResponse,
  RotateInviteTarget,
  SetParticipantReadOnlyRequest,
  UpdateAnnotationRequest,
  UpdateIncidentRequest,
  UpdateLiveStreamRequest,
  UpdateParticipantLocationRequest,
} from '@cockpit/protocol';
import { apiFetch } from './client';
import { config } from '../config';
import { syncServerTime } from '../utils/time';

export interface IncidentAuthHeaders {
  ownerToken?: string | null;
  participantToken?: string | null;
}

function authHeaders(auth: IncidentAuthHeaders): Record<string, string> | undefined {
  const headers: Record<string, string> = {};
  if (auth.ownerToken) headers['x-owner-token'] = auth.ownerToken;
  if (auth.participantToken) headers['x-participant-token'] = auth.participantToken;
  return Object.keys(headers).length > 0 ? headers : undefined;
}

export async function fetchActiveIncident(
  ownerToken?: string | null,
): Promise<{ active: Incident | null; invites?: IncidentInvites; serverTime?: number }> {
  const res = await apiFetch<{ active: Incident | null; invites?: IncidentInvites; serverTime?: number }>('/api/incidents', {
    headers: ownerToken ? { 'x-owner-token': ownerToken } : undefined,
  });
  syncServerTime(res.serverTime);
  return res;
}

export async function fetchIncident(
  id: string,
  creds: {
    token?: string | null;
    ownerToken?: string | null;
    participantToken?: string | null;
    clientId?: string | null;
  } = {},
): Promise<IncidentAccessResponse> {
  const params = new URLSearchParams();
  if (creds.token) params.set('token', creds.token);
  if (creds.clientId) params.set('clientId', creds.clientId);
  const qs = params.toString() ? `?${params.toString()}` : '';
  const res = await apiFetch<IncidentAccessResponse>(`/api/incidents/${encodeURIComponent(id)}${qs}`, {
    headers: authHeaders(creds),
  });
  syncServerTime(res.serverTime);
  return res;
}

export function createIncident(body: CreateIncidentRequest): Promise<CreateIncidentResponse> {
  return apiFetch<CreateIncidentResponse>('/api/incidents', {
    method: 'POST',
    body,
  });
}

export async function joinIncident(id: string, body: JoinIncidentRequest): Promise<JoinIncidentResponse> {
  const res = await apiFetch<JoinIncidentResponse>(`/api/incidents/${encodeURIComponent(id)}/join`, {
    method: 'POST',
    body,
  });
  syncServerTime(res.serverTime);
  return res;
}

export function updateIncident(
  id: string,
  ownerToken: string,
  patch: UpdateIncidentRequest,
): Promise<{ incident: Incident }> {
  return apiFetch<{ incident: Incident }>(`/api/incidents/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'x-owner-token': ownerToken },
    body: patch,
  });
}

export function endIncident(id: string, ownerToken: string): Promise<{ incident: Incident }> {
  return apiFetch<{ incident: Incident }>(`/api/incidents/${encodeURIComponent(id)}/end`, {
    method: 'POST',
    headers: { 'x-owner-token': ownerToken },
  });
}

export function rotateInvites(
  id: string,
  auth: string | IncidentAuthHeaders,
  target: RotateInviteTarget = 'all',
): Promise<{ invites: IncidentInvites }> {
  const creds = typeof auth === 'string' ? { ownerToken: auth } : auth;
  return apiFetch<{ invites: IncidentInvites }>(`/api/incidents/${encodeURIComponent(id)}/invites/rotate`, {
    method: 'POST',
    headers: authHeaders(creds),
    body: { target },
  });
}

export function createInvite(
  id: string,
  auth: IncidentAuthHeaders,
  target: InviteRoleTarget,
): Promise<{ invites: IncidentInvites }> {
  return apiFetch<{ invites: IncidentInvites }>(
    `/api/incidents/${encodeURIComponent(id)}/invites/${encodeURIComponent(target)}`,
    {
      method: 'POST',
      headers: authHeaders(auth),
    },
  );
}

export function deleteInvite(
  id: string,
  auth: IncidentAuthHeaders,
  target: RotateInviteTarget,
): Promise<{ invites: IncidentInvites }> {
  return apiFetch<{ invites: IncidentInvites }>(
    `/api/incidents/${encodeURIComponent(id)}/invites/${encodeURIComponent(target)}`,
    {
      method: 'DELETE',
      headers: authHeaders(auth),
    },
  );
}

export function fetchParticipants(
  id: string,
  auth: string | IncidentAuthHeaders,
): Promise<{ participants: IncidentParticipant[] }> {
  const creds = typeof auth === 'string' ? { ownerToken: auth } : auth;
  return apiFetch<{ participants: IncidentParticipant[] }>(
    `/api/incidents/${encodeURIComponent(id)}/participants`,
    { headers: authHeaders(creds) },
  );
}

export function fetchActivity(
  id: string,
  auth: IncidentAuthHeaders,
): Promise<{ activity: IncidentActivityEvent[] }> {
  return apiFetch<{ activity: IncidentActivityEvent[] }>(
    `/api/incidents/${encodeURIComponent(id)}/activity`,
    { headers: authHeaders(auth) },
  );
}

export function kickParticipant(
  id: string,
  auth: string | IncidentAuthHeaders,
  participantId: string,
  cascade = true,
): Promise<{ participants: IncidentParticipant[] }> {
  const creds = typeof auth === 'string' ? { ownerToken: auth } : auth;
  return apiFetch<{ participants: IncidentParticipant[] }>(
    `/api/incidents/${encodeURIComponent(id)}/participants/${encodeURIComponent(participantId)}/kick`,
    {
      method: 'POST',
      headers: authHeaders(creds),
      body: { cascade },
    },
  );
}

export function leaveIncident(
  id: string,
  participantToken: string,
  cascade = false,
): Promise<{ participants: IncidentParticipant[] }> {
  return apiFetch<{ participants: IncidentParticipant[] }>(
    `/api/incidents/${encodeURIComponent(id)}/leave`,
    {
      method: 'POST',
      headers: { 'x-participant-token': participantToken },
      body: { cascade },
    },
  );
}

export function fetchIncidentHistory(): Promise<{ history: IncidentHistoryItem[] }> {
  return apiFetch<{ history: IncidentHistoryItem[] }>('/api/incidents/history');
}

export function fetchIncidentLog(id: string, ownerToken?: string | null): Promise<IncidentLogReport> {
  return apiFetch<IncidentLogReport>(`/api/incidents/${encodeURIComponent(id)}/log`, {
    headers: ownerToken ? { 'x-owner-token': ownerToken } : undefined,
  });
}

export function fetchDeviceTracks(opts?: {
  incidentId?: string;
  deviceIds?: string[];
  ownerToken?: string | null;
  participantToken?: string | null;
}): Promise<DeviceTracksResponse> {
  const params = new URLSearchParams();
  if (opts?.incidentId) params.set('incidentId', opts.incidentId);
  else if (opts?.deviceIds && opts.deviceIds.length > 0) {
    params.set('deviceIds', opts.deviceIds.join(','));
  }
  const qs = params.toString() ? `?${params.toString()}` : '';
  return apiFetch<DeviceTracksResponse>(`/api/tracks${qs}`, {
    headers: opts ? authHeaders(opts) : undefined,
  });
}

export function updateParticipantLocation(
  id: string,
  auth: IncidentAuthHeaders,
  body: UpdateParticipantLocationRequest,
): Promise<{ participants: IncidentParticipant[] }> {
  return apiFetch<{ participants: IncidentParticipant[] }>(`/api/incidents/${encodeURIComponent(id)}/location`, {
    method: 'POST',
    headers: authHeaders(auth),
    body,
  });
}

export function stopParticipantLocation(
  id: string,
  auth: IncidentAuthHeaders,
): Promise<{ participants: IncidentParticipant[] }> {
  return apiFetch<{ participants: IncidentParticipant[] }>(`/api/incidents/${encodeURIComponent(id)}/location`, {
    method: 'DELETE',
    headers: authHeaders(auth),
  });
}

export function fetchObservations(
  id: string,
  auth: IncidentAuthHeaders,
): Promise<{ observations: FieldObservation[] }> {
  return apiFetch<{ observations: FieldObservation[] }>(`/api/incidents/${encodeURIComponent(id)}/observations`, {
    headers: authHeaders(auth),
  });
}

export function createObservation(
  id: string,
  auth: IncidentAuthHeaders,
  body: CreateObservationRequest,
): Promise<{ observation: FieldObservation }> {
  return apiFetch<{ observation: FieldObservation }>(`/api/incidents/${encodeURIComponent(id)}/observations`, {
    method: 'POST',
    headers: authHeaders(auth),
    body,
  });
}

export function updateLiveStream(
  id: string,
  auth: IncidentAuthHeaders,
  body: UpdateLiveStreamRequest,
): Promise<{ participants: IncidentParticipant[] }> {
  return apiFetch<{ participants: IncidentParticipant[] }>(`/api/incidents/${encodeURIComponent(id)}/live-stream`, {
    method: 'POST',
    headers: authHeaders(auth),
    body,
  });
}

export function fetchAnnotations(
  id: string,
  auth: IncidentAuthHeaders,
): Promise<{ annotations: IncidentAnnotation[] }> {
  return apiFetch<{ annotations: IncidentAnnotation[] }>(`/api/incidents/${encodeURIComponent(id)}/annotations`, {
    headers: authHeaders(auth),
  });
}

export function createAnnotation(
  id: string,
  auth: IncidentAuthHeaders,
  body: CreateAnnotationRequest,
): Promise<{ annotation: IncidentAnnotation }> {
  return apiFetch<{ annotation: IncidentAnnotation }>(`/api/incidents/${encodeURIComponent(id)}/annotations`, {
    method: 'POST',
    headers: authHeaders(auth),
    body,
  });
}

export function updateAnnotation(
  id: string,
  auth: IncidentAuthHeaders,
  annId: string,
  body: UpdateAnnotationRequest,
): Promise<{ annotation: IncidentAnnotation }> {
  return apiFetch<{ annotation: IncidentAnnotation }>(
    `/api/incidents/${encodeURIComponent(id)}/annotations/${encodeURIComponent(annId)}`,
    {
      method: 'PATCH',
      headers: authHeaders(auth),
      body,
    },
  );
}

export function deleteAnnotation(
  id: string,
  auth: IncidentAuthHeaders,
  annId: string,
): Promise<{ annotations: IncidentAnnotation[] }> {
  return apiFetch<{ annotations: IncidentAnnotation[] }>(
    `/api/incidents/${encodeURIComponent(id)}/annotations/${encodeURIComponent(annId)}`,
    {
      method: 'DELETE',
      headers: authHeaders(auth),
    },
  );
}

export function fetchMessages(
  id: string,
  auth: IncidentAuthHeaders,
): Promise<{ messages: IncidentChatMessage[] }> {
  return apiFetch<{ messages: IncidentChatMessage[] }>(`/api/incidents/${encodeURIComponent(id)}/messages`, {
    headers: authHeaders(auth),
  });
}

export function createMessage(
  id: string,
  auth: IncidentAuthHeaders,
  body: CreateChatMessageRequest,
): Promise<{ message: IncidentChatMessage }> {
  return apiFetch<{ message: IncidentChatMessage }>(`/api/incidents/${encodeURIComponent(id)}/messages`, {
    method: 'POST',
    headers: authHeaders(auth),
    body,
  });
}

export function acknowledgeMessage(
  id: string,
  auth: IncidentAuthHeaders,
  msgId: string,
): Promise<{ message: IncidentChatMessage }> {
  return apiFetch<{ message: IncidentChatMessage }>(
    `/api/incidents/${encodeURIComponent(id)}/messages/${encodeURIComponent(msgId)}/ack`,
    {
      method: 'POST',
      headers: authHeaders(auth),
      body: {},
    },
  );
}

export function fetchIncidentBrief(
  id: string,
  auth: IncidentAuthHeaders,
): Promise<IncidentBriefReport> {
  return apiFetch<IncidentBriefReport>(`/api/incidents/${encodeURIComponent(id)}/brief`, {
    headers: authHeaders(auth),
  });
}

export function setParticipantReadOnly(
  id: string,
  auth: IncidentAuthHeaders,
  participantId: string,
  body: SetParticipantReadOnlyRequest,
): Promise<{ participants: IncidentParticipant[] }> {
  return apiFetch<{ participants: IncidentParticipant[] }>(
    `/api/incidents/${encodeURIComponent(id)}/participants/${encodeURIComponent(participantId)}/read-only`,
    {
      method: 'POST',
      headers: authHeaders(auth),
      body,
    },
  );
}

export function reportClientEvent(
  id: string,
  auth: IncidentAuthHeaders,
  body: { category?: string; source?: string; event: string; details?: string },
): Promise<{ ok: boolean }> {
  return apiFetch<{ ok: boolean }>(`/api/incidents/${encodeURIComponent(id)}/client-event`, {
    method: 'POST',
    headers: authHeaders(auth),
    body,
  });
}

export function observationMediaUrl(relUrl: string, auth: IncidentAuthHeaders | null): string {
  const base = relUrl.startsWith('http') ? relUrl : `${config.apiUrl}${relUrl}`;
  const params = new URLSearchParams();
  if (auth?.ownerToken) params.set('ownerToken', auth.ownerToken);
  else if (auth?.participantToken) params.set('participantToken', auth.participantToken);
  const qs = params.toString();
  return qs ? `${base}${base.includes('?') ? '&' : '?'}${qs}` : base;
}
