export async function api<T>(url: string, method = 'GET', body?: unknown, csrf?: string): Promise<T> {
  const response = await fetch(url, {
    method, credentials: 'same-origin',
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(csrf ? { 'X-CSRF-Token': csrf } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json().catch(() => undefined);
  if (!response.ok) throw new Error(result?.error ?? `Ошибка запроса (${response.status})`);
  return result as T;
}
export const message = (error: unknown) => error instanceof Error ? error.message : 'Не удалось выполнить действие';
export const date = (value: string | number) => new Date(value).toLocaleString('ru-RU', { dateStyle: 'medium', timeStyle: 'short' });
export function safeUrl(url: string) {
  if (/^\/(?!\/)[a-zA-Z0-9/_-]*(?:#[a-zA-Z0-9_-]+)?$/.test(url)) return url;
  try { const parsed = new URL(url); return parsed.protocol === 'https:' ? parsed.href : undefined; } catch { return undefined; }
}
