const KEY = 'shoplist.recent';
export interface Recent {
  code: string;
  name: string;
}

export function getRecent(): Recent[] {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '[]');
  } catch {
    return [];
  }
}

export function rememberList(entry: Recent) {
  const rest = getRecent().filter((r) => r.code !== entry.code);
  localStorage.setItem(KEY, JSON.stringify([entry, ...rest].slice(0, 10)));
}
