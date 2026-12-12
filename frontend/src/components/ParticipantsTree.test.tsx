import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { IncidentActivityEvent, IncidentParticipant } from '@cockpit/protocol';
import { ParticipantsTree } from './ParticipantsTree';

const SAMPLE_PARTICIPANTS: IncidentParticipant[] = [
  {
    id: 'owner',
    name: 'Incident Owner',
    label: 'Owner',
    hasCustomName: true,
    role: 'owner',
    invitedBy: null,
    inviteTokenId: null,
    joinedAt: 1000,
    connected: true,
    presence: 'online',
  },
  {
    id: 'part-rA',
    name: 'Alpha',
    label: 'Responder 1',
    hasCustomName: true,
    role: 'responder',
    responderType: 'fire',
    invitedBy: { participantId: 'owner', name: 'Incident Owner', role: 'owner' },
    inviteTokenId: 'inv-1',
    joinedAt: 2000,
    connected: true,
    presence: 'online',
  },
  {
    id: 'part-rB',
    name: 'Bravo',
    label: 'Responder 2',
    hasCustomName: true,
    role: 'responder',
    responderType: 'hazmat',
    invitedBy: { participantId: 'part-rA', name: 'Alpha', role: 'responder' },
    inviteTokenId: 'inv-2',
    joinedAt: 2500,
    connected: true,
    presence: 'online',
  },
  {
    id: 'part-oC',
    name: 'Charlie',
    label: 'Observer 1',
    hasCustomName: true,
    role: 'observer',
    invitedBy: { participantId: 'part-rB', name: 'Bravo', role: 'responder' },
    inviteTokenId: 'inv-3',
    joinedAt: 3000,
    connected: false,
    presence: 'left',
    leftAt: 3500,
  },
  {
    id: 'part-rD',
    name: 'Delta',
    label: 'Responder 3',
    hasCustomName: true,
    role: 'responder',
    responderType: 'police',
    invitedBy: { participantId: 'owner', name: 'Incident Owner', role: 'owner' },
    inviteTokenId: 'inv-4',
    joinedAt: 3200,
    connected: true,
    presence: 'online',
  },
];

const SAMPLE_ACTIVITY: IncidentActivityEvent[] = [
  {
    id: 'act-1',
    kind: 'joined',
    participantId: 'part-rA',
    participantName: 'Alpha',
    role: 'responder',
    actorName: 'Incident Owner',
    timestamp: 2000,
  },
  {
    id: 'act-2',
    kind: 'left',
    participantId: 'part-oC',
    participantName: 'Charlie',
    role: 'observer',
    timestamp: 3500,
  },
];

describe('ParticipantsTree', () => {
  it('renders hierarchical tree, collapse controls, activity tab, and owner kicks', () => {
    const onKick = vi.fn();
    render(
      <ParticipantsTree
        participants={SAMPLE_PARTICIPANTS}
        activity={SAMPLE_ACTIVITY}
        viewerRole="owner"
        viewerParticipantId="owner"
        kickingId={null}
        onKick={onKick}
        onClose={vi.fn()}
      />,
    );

    const ownerChildren = screen.getByTestId('participant-children-owner');
    expect(within(ownerChildren).getByText('Alpha')).toBeInTheDocument();
    expect(within(ownerChildren).getByText('Fire Crew')).toBeInTheDocument();
    // Departed ('left') participants are omitted from the Roster tree & count
    expect(screen.queryByTestId('participant-row-part-oC')).not.toBeInTheDocument();
    expect(screen.getByTestId('participants-tab-roster')).toHaveTextContent('Roster (4)');
    // Self row is highlighted with YOU badge
    const ownerRow = screen.getByTestId('participant-row-owner').querySelector('.tree-row');
    expect(ownerRow).toHaveClass('tree-row-self');
    expect(within(screen.getByTestId('participant-row-owner')).getByText('YOU')).toBeInTheDocument();

    const alphaChildren = screen.getByTestId('participant-children-part-rA');
    expect(within(alphaChildren).getByText('Bravo')).toBeInTheDocument();

    // "Main Only" collapses sub-sub-levels while keeping sub-level visible
    fireEvent.click(screen.getByTestId('participants-toggle-sublevels'));
    expect(screen.queryByTestId('participant-children-part-rA')).not.toBeInTheDocument();
    expect(screen.getByText('Alpha')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('participants-toggle-sublevels'));
    expect(screen.getByTestId('participant-children-part-rA')).toBeInTheDocument();

    // Owner can kick Alpha and Bravo (not Charlie who already left)
    expect(screen.getByTestId('kick-participant-part-rA')).toBeInTheDocument();
    expect(screen.getByTestId('kick-participant-part-rB')).toBeInTheDocument();
    expect(screen.queryByTestId('kick-participant-part-oC')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('kick-participant-part-rA'));
    expect(onKick).toHaveBeenCalledWith('part-rA');

    // Activity tab renders join/left events
    fireEvent.click(screen.getByTestId('participants-tab-activity'));
    expect(screen.getByText(/left the incident/i)).toBeInTheDocument();
  });

  it('scopes Kick buttons strictly to responder invite subtree and hides all kicks for observers', () => {
    const { rerender } = render(
      <ParticipantsTree
        participants={SAMPLE_PARTICIPANTS}
        viewerRole="responder"
        viewerParticipantId="part-rA"
        kickingId={null}
        onKick={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    // Alpha can kick Bravo (active descendant), NOT Alpha self or Delta (sibling branch)
    expect(screen.getByTestId('kick-participant-part-rB')).toBeInTheDocument();
    expect(screen.queryByTestId('kick-participant-part-rA')).not.toBeInTheDocument();
    expect(screen.queryByTestId('kick-participant-part-rD')).not.toBeInTheDocument();

    // Observer sees full tree with zero Kick buttons
    rerender(
      <ParticipantsTree
        participants={SAMPLE_PARTICIPANTS}
        viewerRole="observer"
        viewerParticipantId="part-oC"
        kickingId={null}
        onKick={vi.fn()}
        onClose={vi.fn()}
      />,
    );

    expect(screen.getByText('Alpha')).toBeInTheDocument();
    expect(screen.getByText('Bravo')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Kick' })).not.toBeInTheDocument();
  });

  it('shows green/yellow/gray status dots, last-seen metadata, and Locate button in roster (FR-2.2)', () => {
    const now = Date.now();
    const onLocate = vi.fn();
    const list: IncidentParticipant[] = [
      {
        id: 'owner',
        name: 'Owner',
        label: 'Owner',
        hasCustomName: true,
        role: 'owner',
        invitedBy: null,
        inviteTokenId: null,
        joinedAt: now - 60_000,
        connected: true,
        presence: 'online',
        location: {
          latitude: 18.52,
          longitude: 73.85,
          source: 'gps',
          updatedAt: now - 2000,
          lastMovedAt: now - 2000,
        },
      },
      {
        id: 'part-disc',
        name: 'Crew Yellow',
        label: 'Crew Yellow',
        hasCustomName: true,
        role: 'responder',
        responderType: 'fire',
        invitedBy: { participantId: 'owner', name: 'Owner', role: 'owner' },
        inviteTokenId: 'i1',
        joinedAt: now - 60_000,
        connected: false,
        presence: 'disconnected',
        disconnectedAt: now - 15_000,
        location: {
          latitude: 18.521,
          longitude: 73.851,
          source: 'gps',
          updatedAt: now - 15_000,
          lastMovedAt: now - 15_000,
        },
      },
      {
        id: 'part-off',
        name: 'Obs Gray',
        label: 'Obs Gray',
        hasCustomName: true,
        role: 'observer',
        invitedBy: { participantId: 'owner', name: 'Owner', role: 'owner' },
        inviteTokenId: 'i2',
        joinedAt: now - 120_000,
        connected: false,
        presence: 'disconnected',
        disconnectedAt: now - 90_000,
        location: {
          latitude: 18.522,
          longitude: 73.852,
          source: 'gps',
          updatedAt: now - 90_000,
          lastMovedAt: now - 90_000,
        },
      },
    ];

    render(
      <ParticipantsTree
        participants={list}
        viewerRole="owner"
        kickingId={null}
        onKick={vi.fn()}
        onLocate={onLocate}
        onClose={vi.fn()}
      />,
    );

    const ownerRow = screen.getByTestId('participant-row-owner');
    expect(ownerRow.querySelector('.presence-dot')).toHaveClass('online');
    expect(ownerRow).toHaveTextContent(/GPS just now/i);

    const discRow = screen.getByTestId('participant-row-part-disc');
    expect(discRow.querySelector('.presence-dot')).toHaveClass('disconnected');
    expect(discRow).toHaveTextContent(/Disconnected · Last seen/i);

    const offRow = screen.getByTestId('participant-row-part-off');
    expect(offRow.querySelector('.presence-dot')).toHaveClass('offline');
    expect(offRow).toHaveTextContent(/Offline · Last seen/i);

    fireEvent.click(screen.getByTestId('locate-participant-part-disc'));
    expect(onLocate).toHaveBeenCalledWith(expect.objectContaining({ id: 'part-disc', name: 'Crew Yellow' }));
  });
});
