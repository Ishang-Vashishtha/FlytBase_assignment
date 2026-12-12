import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useTelemetryStore } from '../store/telemetry.store';
import { VideoTile } from './VideoTile';

const mockPlayWhep = vi.fn(
  (_url: string, _el: HTMLVideoElement, onState: (s: 'playing') => void, _delay?: number) => {
    onState('playing');
    return () => undefined;
  },
);

vi.mock('./whep', () => ({
  playWhep: (url: string, el: HTMLVideoElement, onState: (s: 'playing') => void, delay?: number) =>
    mockPlayWhep(url, el, onState, delay),
}));

describe('VideoTile (FR-2.3)', () => {
  beforeEach(() => {
    localStorage.clear();
    mockPlayWhep.mockClear();
    useTelemetryStore.getState().reset();
    useTelemetryStore.getState().setDevices([
      { id: 'drone-1', type: 'drone', name: 'Drone 1', dockId: 'dock-1' },
      { id: 'drone-2', type: 'drone', name: 'Drone 2', dockId: 'dock-2' },
      { id: 'drone-3', type: 'drone', name: 'Drone 3', dockId: 'dock-3' },
    ]);
    useTelemetryStore.getState().applyPayload('drone-1', 'video', {
      enabled: true,
      url: 'http://localhost:8889/drone-1/whep',
    });
    useTelemetryStore.getState().applyPayload('drone-2', 'video', {
      enabled: true,
      url: 'http://localhost:8889/drone-2/whep',
    });
  });

  it('supports quick switching, All Feeds grid scoped by visibleDroneIds, and Expand toggle', () => {
    render(<VideoTile visibleDroneIds={['drone-1', 'drone-2']} />);

    // Single feed initially on selected drone-1; drone-3 is scoped out
    expect(screen.getByText('FPV · Drone 1')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Drone 3' })).not.toBeInTheDocument();

    // Quick-switch pill selects and pans to Drone 2
    fireEvent.click(screen.getByRole('button', { name: 'Drone 2' }));
    expect(useTelemetryStore.getState().selectedDeviceId).toBe('drone-2');
    expect(useTelemetryStore.getState().panRequest?.deviceId).toBe('drone-2');

    // Expand / Shrink toggle
    const expandBtn = screen.getByTestId('video-expand-btn');
    fireEvent.click(expandBtn);
    expect(expandBtn).toHaveTextContent('Shrink');
    expect(expandBtn.closest('.video-tile')).toHaveClass('expanded');

    // All (2) opens grid showing both assigned drone feeds at once
    fireEvent.click(screen.getByTestId('video-mode-toggle'));
    const grid = screen.getByTestId('video-grid');
    expect(grid).toBeInTheDocument();
    expect(screen.getByTestId('video-feed-drone-1')).toBeInTheDocument();
    expect(screen.getByTestId('video-feed-drone-2')).toBeInTheDocument();

    // Clicking Drone 1 tile inside grid selects & pans to Drone 1
    fireEvent.click(screen.getByTestId('video-feed-drone-1'));
    expect(useTelemetryStore.getState().selectedDeviceId).toBe('drone-1');
    expect(useTelemetryStore.getState().panRequest?.deviceId).toBe('drone-1');
    // Staggered delays applied in All mode (0ms, 250ms)
    expect(mockPlayWhep).toHaveBeenCalledWith(expect.any(String), expect.any(Object), expect.any(Function), 0);
    expect(mockPlayWhep).toHaveBeenCalledWith(expect.any(String), expect.any(Object), expect.any(Function), 250);
  });

  it('persists All vs Single mode and selected single drone across reloads', () => {
    const { unmount } = render(<VideoTile visibleDroneIds={['drone-1', 'drone-2']} />);

    // Select Drone 2 in Single mode and verify reload stays on Single + Drone 2
    fireEvent.click(screen.getByRole('button', { name: 'Drone 2' }));
    expect(useTelemetryStore.getState().selectedDeviceId).toBe('drone-2');
    unmount();

    const r1 = render(<VideoTile visibleDroneIds={['drone-1', 'drone-2']} />);
    expect(screen.getByText('FPV · Drone 2')).toBeInTheDocument();
    expect(screen.queryByTestId('video-grid')).not.toBeInTheDocument();

    // Switch to All, unmount (reload), and verify All mode stays active
    fireEvent.click(screen.getByTestId('video-mode-toggle'));
    expect(screen.getByTestId('video-grid')).toBeInTheDocument();
    r1.unmount();

    render(<VideoTile visibleDroneIds={['drone-1', 'drone-2']} />);
    expect(screen.getByTestId('video-grid')).toBeInTheDocument();
  });

  it('pauses secondary grid feeds under low bandwidth while keeping selected FPV live (NFR-3.2)', () => {
    localStorage.setItem('flytbase_video_mode', 'all');
    useTelemetryStore.setState((prev) => ({
      signalHealth: {
        ...prev.signalHealth,
        'drone-2': { delayMs: 2400, dropPct: 30, posArrivals: [] },
      },
    }));

    render(<VideoTile visibleDroneIds={['drone-1', 'drone-2']} />);

    expect(screen.getByTestId('low-bandwidth-banner')).toBeInTheDocument();
    expect(screen.getByTestId('video-feed-drone-1')).toHaveTextContent('live');
    expect(screen.getByTestId('video-feed-drone-2')).toHaveTextContent('paused (low-bw)');

    // Operator can override manually if needed
    fireEvent.click(screen.getByRole('button', { name: 'Override' }));
    expect(screen.queryByTestId('low-bandwidth-banner')).not.toBeInTheDocument();
    expect(screen.getByTestId('video-feed-drone-2')).toHaveTextContent('live');
  });
});
