import { useState, type FormEvent } from 'react';
import { api, ApiError } from './api';
import { navigate } from './nav';
import { getRecent, rememberList } from './recent';

export function Home() {
  const [name, setName] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');
  const recent = getRecent();

  async function create(e: FormEvent) {
    e.preventDefault();
    setError('');
    try {
      const list = await api.createList(name);
      rememberList(list);
      navigate(`/list/${list.code}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function join(e: FormEvent) {
    e.preventDefault();
    setError('');
    const trimmed = code.trim().toUpperCase();
    if (!trimmed) return setError('Enter a code');
    try {
      const list = await api.getList(trimmed);
      rememberList({ code: list.code, name: list.name });
      navigate(`/list/${list.code}`);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 404 ? 'No list with that code' : (err as Error).message);
    }
  }

  return (
    <>
      <header className="hero center">
        <div className="logo">🛒</div>
        <h1>ShopList</h1>
        <p className="muted">Make a list. Share a code. Shop together.</p>
      </header>
      {error && (
        <p className="error" role="alert" data-testid="home-error">
          {error}
        </p>
      )}

      <section className="card">
        <h2>Start a new list</h2>
        <form onSubmit={create} className="row">
          <input
            data-testid="new-list-name"
            placeholder="List name (optional)"
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
          />
          <button data-testid="create-list" type="submit" className="primary">
            Create
          </button>
        </form>
      </section>

      <section className="card">
        <h2>Join with a code</h2>
        <form onSubmit={join} className="row">
          <input
            data-testid="join-code"
            placeholder="e.g. K7M2QX"
            value={code}
            maxLength={12}
            onChange={(e) => setCode(e.target.value)}
          />
          <button data-testid="join-list" type="submit" className="primary">
            Open
          </button>
        </form>
      </section>

      {recent.length > 0 && (
        <section className="card" data-testid="recent-lists">
          <h2>Recent lists</h2>
          <ul className="plain">
            {recent.map((r) => (
              <li key={r.code}>
                <a
                  href={`/list/${r.code}`}
                  data-testid={`recent-${r.code}`}
                  onClick={(e) => {
                    e.preventDefault();
                    navigate(`/list/${r.code}`);
                  }}
                >
                  {r.name} <code>{r.code}</code>
                </a>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
