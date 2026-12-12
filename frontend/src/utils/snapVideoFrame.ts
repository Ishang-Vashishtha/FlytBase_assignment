export interface CapturedDroneFrame {
  dataBase64: string;
  mimeType: string;
  fileName: string;
  previewUrl: string;
  width: number;
  height: number;
}

/**
 * Captures the currently decoded frame from an active WebRTC <video class="video-player"> element.
 */
export function captureActiveDroneFrame(preferredDroneId?: string | null): CapturedDroneFrame | null {
  if (typeof document === 'undefined') return null;
  const candidates = Array.from(document.querySelectorAll<HTMLVideoElement>('video.video-player'));
  const preferred = preferredDroneId
    ? candidates.find((el) => el.dataset.droneId === preferredDroneId && el.videoWidth > 16 && el.videoHeight > 16)
    : undefined;
  const fallback = candidates.find((el) => el.videoWidth > 16 && el.videoHeight > 16);
  const video = preferred ?? fallback;
  if (!video) return null;

  const width = video.videoWidth;
  const height = video.videoHeight;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  ctx.drawImage(video, 0, 0, width, height);
  const dataUrl = canvas.toDataURL('image/jpeg', 0.85);
  const base64 = dataUrl.split(',')[1] ?? '';
  if (!base64) return null;

  const droneTag = video.dataset.droneId ?? preferredDroneId ?? 'drone';
  const ts = new Date().toISOString().replace(/[:.]/g, '-');
  return {
    dataBase64: base64,
    mimeType: 'image/jpeg',
    fileName: `${droneTag}-frame-${ts}.jpg`,
    previewUrl: dataUrl,
    width,
    height,
  };
}
