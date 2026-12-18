// Types come from the shared contract: if the server's schema changes, this stops compiling.
import type { CreatedList, Item, ShoppingList } from '@shoplist/contract';
export type { Item, ShoppingList };

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data.message ?? data.error ?? `Request failed (${res.status})`);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

const base = (code: string) => `/api/lists/${encodeURIComponent(code)}`;

export const api = {
  createList: (name: string) => request<CreatedList>('POST', '/api/lists', { name }),
  getList: (code: string) => request<ShoppingList>('GET', base(code)),
  addItem: (code: string, item: { name: string; quantity: number; note: string }) =>
    request<Item>('POST', `${base(code)}/items`, item),
  updateItem: (code: string, id: number, patch: Partial<Omit<Item, 'id'>>) =>
    request<Item>('PATCH', `${base(code)}/items/${id}`, patch),
  deleteItem: (code: string, id: number) => request<void>('DELETE', `${base(code)}/items/${id}`),
  clearChecked: (code: string) => request<{ removed: number }>('DELETE', `${base(code)}/checked`),
};
