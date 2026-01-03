PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS categories (
  id   INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'expense'
       CHECK (kind IN ('income','expense','both'))
);

CREATE TABLE IF NOT EXISTS transactions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  amount      REAL NOT NULL CHECK (amount > 0),
  type        TEXT NOT NULL CHECK (type IN ('income','expense')),
  category_id INTEGER NOT NULL,
  date        TEXT NOT NULL,  -- ISO: YYYY-MM-DD
  note        TEXT,
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE RESTRICT
);

CREATE TABLE IF NOT EXISTS budgets (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  month       TEXT NOT NULL,  -- YYYY-MM
  category_id INTEGER NOT NULL,
  amount      REAL NOT NULL CHECK (amount >= 0),
  UNIQUE(month, category_id),
  FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE
);
