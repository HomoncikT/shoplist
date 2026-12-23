import Database from 'better-sqlite3';

export type Db = Database.Database;

export function openDb(path: string): Db {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS lists (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      list_code TEXT NOT NULL REFERENCES lists(code) ON DELETE CASCADE,
      name TEXT NOT NULL,
      quantity REAL NOT NULL DEFAULT 1,
      unit TEXT NOT NULL DEFAULT 'pcs',
      note TEXT NOT NULL DEFAULT '',
      checked INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_items_list ON items(list_code);
    CREATE TABLE IF NOT EXISTS item_photos (
      item_id INTEGER PRIMARY KEY REFERENCES items(id) ON DELETE CASCADE,
      list_code TEXT NOT NULL,
      mime TEXT NOT NULL,
      data BLOB NOT NULL,
      rev INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_photos_list ON item_photos(list_code);
  `);
  // Migration for databases created before units existed (SQLite cannot IF NOT EXISTS a column).
  const cols = db.prepare("SELECT name FROM pragma_table_info('items')").all() as { name: string }[];
  if (!cols.some((c) => c.name === 'unit')) db.exec("ALTER TABLE items ADD COLUMN unit TEXT NOT NULL DEFAULT 'pcs'");
  return db;
}
