import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError, type Item, type ShoppingList } from './api';
import { navigate } from './nav';
import { rememberList } from './recent';
import { CheckIcon, LinkIcon, PencilIcon, PlusIcon, TrashIcon } from './icons';

const POLL_MS = 3000;

export function ListPage({ code }: { code: string }) {
  const [list, setList] = useState<ShoppingList | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const data = await api.getList(code);
      setList(data);
      setNotFound(false);
      rememberList({ code: data.code, name: data.name });
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) setNotFound(true);
      // transient network errors: keep showing the last data, retry on next poll
    }
  }, [code]);

  useEffect(() => {
    refresh();
    const id = setInterval(refresh, POLL_MS);
    return () => clearInterval(id);
  }, [refresh]);

  // Run a mutation, then re-sync from the server.
  async function run(action: () => Promise<unknown>) {
    setError('');
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
    }
    await refresh();
  }

  if (notFound) {
    return (
      <>
        <p className="error" data-testid="list-not-found">
          List <code>{code}</code> was not found.
        </p>
        <button data-testid="back-home" onClick={() => navigate('/')}>
          Back
        </button>
      </>
    );
  }
  if (!list) return <p data-testid="loading">Loading…</p>;

  const todo = list.items.filter((i) => !i.checked);
  const done = list.items.filter((i) => i.checked);

  async function copyLink() {
    await navigator.clipboard?.writeText(window.location.href).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  return (
    <>
      <a
        href="/"
        className="back"
        data-testid="back-home"
        onClick={(e) => {
          e.preventDefault();
          navigate('/');
        }}
      >
        ← All lists
      </a>
      <header className="hero">
        <h1 data-testid="list-name">{list.name}</h1>
        <div className="share">
          <span className="muted">Share code</span>
          <code data-testid="list-code">{list.code}</code>
          <button data-testid="copy-link" className="small ghost" onClick={copyLink}>
            {copied ? <><CheckIcon /> Copied</> : <><LinkIcon /> Copy link</>}
          </button>
        </div>
        <div className="progress" aria-hidden="true">
          <div className="bar" style={{ width: `${list.items.length ? (done.length / list.items.length) * 100 : 0}%` }} />
        </div>
        <p className="muted small-text" data-testid="progress-text">
          {done.length} of {list.items.length} in basket
        </p>
      </header>

      {error && (
        <p className="error" role="alert" data-testid="list-error">
          {error}
        </p>
      )}

      <AddItemForm onAdd={(item) => run(() => api.addItem(code, item))} />

      <h2>
        To buy <span data-testid="todo-count">({todo.length})</span>
      </h2>
      {todo.length === 0 && <p className="empty" data-testid="empty-todo">🎉 All done — nothing left to buy</p>}
      <ul className="plain" data-testid="todo-items">
        {todo.map((item) => (
          <ItemRow
            key={item.id}
            item={item}
            onPatch={(patch) => run(() => api.updateItem(code, item.id, patch))}
            onDelete={() => run(() => api.deleteItem(code, item.id))}
          />
        ))}
      </ul>

      {done.length > 0 && (
        <>
          <h2>
            In basket <span data-testid="done-count">({done.length})</span>{' '}
            <button
              data-testid="clear-checked"
              className="small ghost danger"
              onClick={() => run(() => api.clearChecked(code))}
            >
              Clear checked
            </button>
          </h2>
          <ul className="plain" data-testid="done-items">
            {done.map((item) => (
              <ItemRow
                key={item.id}
                item={item}
                onPatch={(patch) => run(() => api.updateItem(code, item.id, patch))}
                onDelete={() => run(() => api.deleteItem(code, item.id))}
              />
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function AddItemForm({
  onAdd,
}: {
  onAdd: (item: { name: string; quantity: number; note: string }) => void;
}) {
  // Uncontrolled on purpose: values are read from the DOM form at submit time. With controlled
  // inputs a submit that fired before React re-rendered saw a stale empty name and was silently
  // dropped (found by the rapid-fire e2e test, ~1 in 3000 adds, far more often under CPU load).
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const name = String(data.get('name') ?? '').trim();
    if (!name) return;
    const qty = Math.min(999, Math.max(1, parseInt(String(data.get('quantity')), 10) || 1));
    onAdd({ name, quantity: qty, note: String(data.get('note') ?? '').trim() });
    form.reset(); // back to the defaults: empty name, quantity 1, empty note
  }

  return (
    <form onSubmit={submit} className="card add-form" data-testid="add-form">
      <input
        name="name"
        data-testid="add-name"
        placeholder="Add item…"
        maxLength={100}
        aria-label="Item name"
        autoComplete="off"
      />
      <input
        name="quantity"
        data-testid="add-quantity"
        type="number"
        min={1}
        max={999}
        defaultValue="1"
        aria-label="Quantity"
        className="qty"
      />
      <input
        name="note"
        data-testid="add-note"
        placeholder="Note (optional)"
        maxLength={200}
        aria-label="Note"
        autoComplete="off"
      />
      <button data-testid="add-submit" type="submit" className="primary">
        <PlusIcon /> Add
      </button>
    </form>
  );
}

function ItemRow({
  item,
  onPatch,
  onDelete,
}: {
  item: Item;
  onPatch: (patch: Partial<Omit<Item, 'id'>>) => void;
  onDelete: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(item.name);

  function save() {
    const trimmed = name.trim();
    setEditing(false);
    if (trimmed && trimmed !== item.name) onPatch({ name: trimmed });
    else setName(item.name);
  }

  return (
    <li className={item.checked ? 'item checked' : 'item'} data-testid="item" data-item-name={item.name}>
      <input
        type="checkbox"
        className="check"
        data-testid="item-check"
        checked={item.checked}
        onChange={(e) => onPatch({ checked: e.target.checked })}
        aria-label={`Mark ${item.name} as bought`}
      />
      <div className="grow">
        {editing ? (
          <input
            data-testid="item-edit-input"
            aria-label={`Rename ${item.name}`}
            autoFocus
            value={name}
            maxLength={100}
            onChange={(e) => setName(e.target.value)}
            onBlur={save}
            onKeyDown={(e) => {
              if (e.key === 'Enter') save();
              if (e.key === 'Escape') {
                setName(item.name);
                setEditing(false);
              }
            }}
          />
        ) : (
          <span data-testid="item-name" className="name">
            {item.name}
          </span>
        )}
        {item.note && (
          <div className="note" data-testid="item-note">
            {item.note}
          </div>
        )}
      </div>
      <span className="badge" data-testid="item-quantity">
        ×{item.quantity}
      </span>
      <button data-testid="item-edit" className="icon" onClick={() => setEditing(true)} aria-label={`Edit ${item.name}`}>
        <PencilIcon />
      </button>
      <button data-testid="item-delete" className="icon danger" onClick={onDelete} aria-label={`Delete ${item.name}`}>
        <TrashIcon />
      </button>
    </li>
  );
}
