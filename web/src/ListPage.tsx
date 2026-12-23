import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { api, ApiError, photoUrl, UNITS, type Item, type ShoppingList, type Unit } from './api';
import { formatQuantity } from './format';
import { shrinkImage } from './photo';
import { navigate } from './nav';
import { rememberList } from './recent';
import { CameraIcon, CheckIcon, LinkIcon, PencilIcon, PlusIcon, TrashIcon } from './icons';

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

      <AddItemForm
        onAdd={(item, photo) =>
          run(async () => {
            const created = await api.addItem(code, item);
            const blob = photo ? await photo.catch(() => null) : null;
            if (blob) await api.uploadPhoto(code, created.id, blob);
          })
        }
      />

      <h2>
        To buy <span data-testid="todo-count">({todo.length})</span>
      </h2>
      {todo.length === 0 && <p className="empty" data-testid="empty-todo">🎉 All done — nothing left to buy</p>}
      <ul className="plain" data-testid="todo-items">
        {todo.map((item) => (
          <ItemRow
            key={item.id}
            item={item}
            code={code}
            onPatch={(patch) => run(() => api.updateItem(code, item.id, patch))}
            onDelete={() => run(() => api.deleteItem(code, item.id))}
            onPhoto={(file) =>
              run(async () => {
                await api.uploadPhoto(code, item.id, await shrinkImage(file));
              })
            }
            onRemovePhoto={() => run(() => api.deletePhoto(code, item.id))}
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
                code={code}
                onPatch={(patch) => run(() => api.updateItem(code, item.id, patch))}
                onDelete={() => run(() => api.deleteItem(code, item.id))}
                onPhoto={(file) =>
                  run(async () => {
                    await api.uploadPhoto(code, item.id, await shrinkImage(file));
                  })
                }
                onRemovePhoto={() => run(() => api.deletePhoto(code, item.id))}
              />
            ))}
          </ul>
        </>
      )}
    </>
  );
}

type NewItem = { name: string; quantity: number; unit: Unit; note: string };

function AddItemForm({ onAdd }: { onAdd: (item: NewItem, photo: Promise<Blob> | null) => void }) {
  const qtyRef = useRef<HTMLInputElement>(null);
  const photoRef = useRef<Promise<Blob> | null>(null);
  const [photoName, setPhotoName] = useState('');
  const [photoError, setPhotoError] = useState('');

  // Pieces are whole numbers up to 999; measured units take decimals. Native validation does the blocking.
  function onUnit(e: ChangeEvent<HTMLSelectElement>) {
    const q = qtyRef.current;
    if (!q) return;
    const pcs = e.target.value === 'pcs';
    q.min = pcs ? '1' : '0.001';
    q.max = pcs ? '999' : '99999';
    q.step = pcs ? '1' : 'any';
  }

  function onPick(e: ChangeEvent<HTMLInputElement>) {
    const input = e.target;
    const file = input.files?.[0];
    photoRef.current = null;
    setPhotoError('');
    setPhotoName(file ? file.name : '');
    if (!file) return;
    // Shrinks in the background; submit awaits this promise, so a quick submit cannot lose the photo.
    const work = shrinkImage(file);
    photoRef.current = work;
    work.catch((err: Error) => {
      if (photoRef.current !== work) return;
      photoRef.current = null;
      setPhotoName('');
      setPhotoError(err.message);
      input.value = '';
    });
  }

  function clearPhoto(form: HTMLFormElement | null) {
    photoRef.current = null;
    setPhotoName('');
    setPhotoError('');
    const input = form?.elements.namedItem('photo');
    if (input instanceof HTMLInputElement) input.value = '';
  }

  // Uncontrolled on purpose: values are read from the DOM form at submit time. With controlled
  // inputs a submit that fired before React re-rendered saw a stale empty name and was silently
  // dropped (found by the rapid-fire e2e test, ~1 in 3000 adds, far more often under CPU load).
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    const name = String(data.get('name') ?? '').trim();
    if (!name) return;
    const unit = (UNITS as readonly string[]).includes(String(data.get('unit'))) ? (String(data.get('unit')) as Unit) : 'pcs';
    const raw = parseFloat(String(data.get('quantity')));
    const quantity =
      unit === 'pcs'
        ? Math.min(999, Math.max(1, Math.round(raw) || 1))
        : Math.min(99999, Math.max(0.001, Math.round((Number.isFinite(raw) ? raw : 1) * 1000) / 1000));
    const photo = photoRef.current;
    photoRef.current = null;
    onAdd({ name, quantity, unit, note: String(data.get('note') ?? '').trim() }, photo);
    form.reset(); // back to the defaults: empty name, quantity 1, pcs, empty note, no photo
    setPhotoName('');
    setPhotoError('');
    if (qtyRef.current) Object.assign(qtyRef.current, { min: '1', max: '999', step: '1' });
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
        ref={qtyRef}
        name="quantity"
        data-testid="add-quantity"
        type="number"
        min={1}
        max={999}
        step={1}
        defaultValue="1"
        aria-label="Quantity"
        className="qty"
      />
      <select name="unit" data-testid="add-unit" aria-label="Unit" defaultValue="pcs" onChange={onUnit} className="unit">
        {UNITS.map((u) => (
          <option key={u} value={u}>
            {u}
          </option>
        ))}
      </select>
      <input
        name="note"
        data-testid="add-note"
        placeholder="Note (optional)"
        maxLength={200}
        aria-label="Note"
        autoComplete="off"
      />
      <label className="photo-pick">
        <CameraIcon />
        <span>{photoName ? 'Change photo' : 'Photo'}</span>
        <input
          type="file"
          name="photo"
          accept="image/*"
          data-testid="add-photo"
          aria-label="Attach a photo"
          className="visually-hidden"
          onChange={onPick}
        />
      </label>
      <button data-testid="add-submit" type="submit" className="primary">
        <PlusIcon /> Add
      </button>
      {photoName && (
        <p className="photo-chip" data-testid="add-photo-chip">
          <span className="photo-name">{photoName}</span>
          <button type="button" className="icon" data-testid="add-photo-clear" aria-label="Remove attached photo" onClick={(e) => clearPhoto(e.currentTarget.form)}>
            <TrashIcon />
          </button>
        </p>
      )}
      {photoError && (
        <p className="error photo-error" role="alert" data-testid="add-photo-error">
          {photoError}
        </p>
      )}
    </form>
  );
}

function ItemRow({
  item,
  code,
  onPatch,
  onDelete,
  onPhoto,
  onRemovePhoto,
}: {
  item: Item;
  code: string;
  onPatch: (patch: Partial<Omit<Item, 'id' | 'photoRev'>>) => void;
  onDelete: () => void;
  onPhoto: (file: File) => void;
  onRemovePhoto: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [name, setName] = useState(item.name);
  const fileRef = useRef<HTMLInputElement>(null);

  function save() {
    const trimmed = name.trim();
    setEditing(false);
    if (trimmed && trimmed !== item.name) onPatch({ name: trimmed });
    else setName(item.name);
  }

  function picked(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // picking the same file again must still fire change
    if (file) onPhoto(file);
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
      {item.photoRev !== null && (
        <button type="button" className="thumb" data-testid="item-photo" aria-label={`View photo of ${item.name}`} onClick={() => setViewing(true)}>
          <img src={photoUrl(code, item)} alt="" width={44} height={44} loading="lazy" />
        </button>
      )}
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
        {formatQuantity(item)}
      </span>
      {item.photoRev === null && (
        <button data-testid="item-photo-add" className="icon" onClick={() => fileRef.current?.click()} aria-label={`Add photo to ${item.name}`}>
          <CameraIcon />
        </button>
      )}
      <input ref={fileRef} type="file" accept="image/*" data-testid="item-photo-input" aria-label={`Photo file for ${item.name}`} className="visually-hidden" tabIndex={-1} onChange={picked} />
      <button data-testid="item-edit" className="icon" onClick={() => setEditing(true)} aria-label={`Edit ${item.name}`}>
        <PencilIcon />
      </button>
      <button data-testid="item-delete" className="icon danger" onClick={onDelete} aria-label={`Delete ${item.name}`}>
        <TrashIcon />
      </button>
      {viewing && item.photoRev !== null && (
        <PhotoDialog
          name={item.name}
          src={photoUrl(code, item)}
          onClose={() => setViewing(false)}
          onReplace={() => fileRef.current?.click()}
          onRemove={() => {
            setViewing(false);
            onRemovePhoto();
          }}
        />
      )}
    </li>
  );
}

function PhotoDialog({
  name,
  src,
  onClose,
  onReplace,
  onRemove,
}: {
  name: string;
  src: string;
  onClose: () => void;
  onReplace: () => void;
  onRemove: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal(); // StrictMode runs effects twice in dev
    closeRef.current?.focus(); // React's autoFocus runs before showModal(), which then focuses the first button instead
  }, []);
  return (
    <dialog
      ref={ref}
      className="photo-dialog"
      data-testid="photo-dialog"
      aria-label={`Photo of ${name}`}
      onClose={onClose}
      onClick={(e) => e.target === ref.current && ref.current?.close()}
    >
      <img src={src} alt={`Photo of ${name}`} />
      <div className="dialog-actions">
        <button type="button" data-testid="photo-replace" className="ghost" onClick={() => { ref.current?.close(); onReplace(); }}>
          <CameraIcon /> Replace
        </button>
        <button type="button" data-testid="photo-remove" className="ghost danger" onClick={onRemove}>
          <TrashIcon /> Remove
        </button>
        <button ref={closeRef} type="button" data-testid="photo-close" className="primary" onClick={() => ref.current?.close()}>
          Close
        </button>
      </div>
    </dialog>
  );
}
