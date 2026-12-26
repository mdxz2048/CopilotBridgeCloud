export class RemoteError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function request<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  const res = await fetch('/api/v1/remote' + path, {
    method: body ? 'POST' : 'GET',
    headers: body ? {'Content-Type': 'application/json'} : undefined,
    body: body ? JSON.stringify(body) : undefined, cache: 'no-store', signal,
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json) throw new RemoteError(json?.error?.message ?? '远程服务暂不可用，请稍后重试。', res.status);
  return json as T;
}
