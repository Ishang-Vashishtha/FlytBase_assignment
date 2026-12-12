import { config } from '../config';

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: unknown;
  headers?: Record<string, string>;
}

export async function apiFetch<T = unknown>(path: string, opts: ApiOptions = {}): Promise<T> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${config.apiUrl}${path}`, {
    method: opts.method ?? 'GET',
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  let json: (T & { error?: string; code?: string }) | undefined;
  try {
    json = (await res.json()) as T & { error?: string; code?: string };
  } catch {
    json = undefined;
  }
  if (!res.ok) {
    const err = new Error(json?.error ?? `request failed (${res.status})`) as Error & { code?: string };
    if (json?.code) err.code = json.code;
    throw err;
  }
  return json as T;
}
