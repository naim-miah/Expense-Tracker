from __future__ import annotations

import sqlite3
from datetime import date, datetime
from pathlib import Path
from typing import Any, List

from flask import Flask, jsonify, request, g
from werkzeug.exceptions import HTTPException

APP_DIR = Path(__file__).parent
DB_PATH = APP_DIR / "expense_tracker.sqlite"
SCHEMA_PATH = APP_DIR / "schema.sql"

app = Flask(__name__, static_folder="static", static_url_path="/static")


# ---------- JSON errors for API only ----------
@app.errorhandler(Exception)
def handle_exception(e):
    # Only force JSON for /api routes (keeps normal browser pages normal)
    if request.path.startswith("/api/"):
        code = 500
        if isinstance(e, HTTPException):
            code = e.code
        app.logger.exception(e)
        return jsonify({"error": str(e)}), code

    # Non-API routes: let Flask handle HTTP errors normally
    if isinstance(e, HTTPException):
        return e
    # For unexpected errors on non-api pages
    app.logger.exception(e)
    return "Internal Server Error", 500


# ---------- DB helpers ----------
def get_db() -> sqlite3.Connection:
    if "db" not in g:
        conn = sqlite3.connect(DB_PATH)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON;")
        g.db = conn
    return g.db


@app.teardown_appcontext
def close_db(exception=None):
    db = g.pop("db", None)
    if db is not None:
        db.close()


def init_db():
    if not SCHEMA_PATH.exists():
        raise RuntimeError(f"schema.sql not found at: {SCHEMA_PATH}")

    db = sqlite3.connect(DB_PATH)
    db.row_factory = sqlite3.Row
    db.execute("PRAGMA foreign_keys = ON;")
    db.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))

    # Seed default categories (only if empty)
    existing = db.execute("SELECT COUNT(*) AS c FROM categories").fetchone()["c"]
    if existing == 0:
        defaults = [
            ("Salary", "income"),
            ("Freelance", "income"),
            ("Food", "expense"),
            ("Transport", "expense"),
            ("Rent", "expense"),
            ("Utilities", "expense"),
            ("Entertainment", "expense"),
            ("Health", "expense"),
            ("Other", "both"),
        ]
        db.executemany("INSERT INTO categories(name, kind) VALUES(?, ?)", defaults)
        db.commit()

    db.close()


def month_bounds(month_yyyy_mm: str) -> tuple[str, str]:
    # "2026-01" -> ("2026-01-01", "2026-02-01")
    y, m = month_yyyy_mm.split("-")
    y_i, m_i = int(y), int(m)
    start = date(y_i, m_i, 1)
    end = date(y_i + 1, 1, 1) if m_i == 12 else date(y_i, m_i + 1, 1)
    return start.isoformat(), end.isoformat()


def current_month() -> str:
    t = date.today()
    return f"{t.year:04d}-{t.month:02d}"


# ---------- Static ----------
@app.get("/")
def serve_index():
    # Your index.html is in static/index.html
    return app.send_static_file("index.html")


# ---------- API: Categories ----------
@app.route("/api/categories", methods=["GET", "POST"])
def api_categories():
    db = get_db()

    if request.method == "GET":
        rows = db.execute(
            "SELECT id, name, kind FROM categories ORDER BY name ASC"
        ).fetchall()
        return jsonify([dict(r) for r in rows])

    payload = request.get_json(silent=True) or {}
    name = (payload.get("name") or "").strip()
    kind = (payload.get("kind") or "expense").strip().lower()

    if not name:
        return jsonify({"error": "Category name is required"}), 400
    if kind not in ("income", "expense", "both"):
        return jsonify({"error": "kind must be income, expense, or both"}), 400

    try:
        db.execute("INSERT INTO categories(name, kind) VALUES(?, ?)", (name, kind))
        db.commit()
    except sqlite3.IntegrityError:
        return jsonify({"error": "Category already exists"}), 409

    row = db.execute(
        "SELECT id, name, kind FROM categories WHERE name = ?",
        (name,),
    ).fetchone()
    return jsonify(dict(row)), 201


# ---------- API: Transactions ----------
@app.get("/api/transactions")
def api_get_transactions():
    month = (request.args.get("month") or "").strip()
    category_id = (request.args.get("category_id") or "").strip()

    db = get_db()
    where = []
    params: List[Any] = []

    if month:
        start, end = month_bounds(month)
        where.append("t.date >= ? AND t.date < ?")
        params.extend([start, end])

    if category_id:
        where.append("t.category_id = ?")
        params.append(int(category_id))

    where_sql = ("WHERE " + " AND ".join(where)) if where else ""
    rows = db.execute(
        f"""
        SELECT
          t.id, t.amount, t.type, t.category_id,
          c.name AS category_name,
          t.date, t.note
        FROM transactions t
        JOIN categories c ON c.id = t.category_id
        {where_sql}
        ORDER BY t.date DESC, t.id DESC
        """,
        params,
    ).fetchall()

    return jsonify([dict(r) for r in rows])


@app.post("/api/transactions")
def api_create_transaction():
    payload = request.get_json(silent=True) or {}

    try:
        amount = float(payload.get("amount"))
    except (TypeError, ValueError):
        return jsonify({"error": "amount must be a number"}), 400

    tx_type = (payload.get("type") or "").strip().lower()
    category_id = payload.get("category_id")
    tx_date = (payload.get("date") or "").strip()
    note = (payload.get("note") or "").strip()

    if amount <= 0:
        return jsonify({"error": "amount must be > 0"}), 400
    if tx_type not in ("income", "expense"):
        return jsonify({"error": "type must be income or expense"}), 400

    try:
        category_id = int(category_id)
    except (TypeError, ValueError):
        return jsonify({"error": "category_id must be an integer"}), 400

    try:
        tx_dt = datetime.strptime(tx_date, "%Y-%m-%d").date()
    except ValueError:
        return jsonify({"error": "date must be YYYY-MM-DD"}), 400

    if tx_dt > datetime.utcnow().date():
        return jsonify({"error": "date cannot be in the future"}), 400

    db = get_db()
    cat = db.execute("SELECT id FROM categories WHERE id = ?", (category_id,)).fetchone()
    if not cat:
        return jsonify({"error": "category_id not found"}), 404

    db.execute(
        "INSERT INTO transactions(amount, type, category_id, date, note) VALUES(?, ?, ?, ?, ?)",
        (amount, tx_type, category_id, tx_date, note),
    )
    db.commit()

    row = db.execute(
        """
        SELECT t.id, t.amount, t.type, t.category_id,
               c.name AS category_name,
               t.date, t.note
        FROM transactions t
        JOIN categories c ON c.id = t.category_id
        WHERE t.id = last_insert_rowid()
        """
    ).fetchone()

    return jsonify(dict(row)), 201


@app.delete("/api/transactions/<int:tx_id>")
def api_delete_transaction(tx_id: int):
    db = get_db()
    exists = db.execute("SELECT id FROM transactions WHERE id = ?", (tx_id,)).fetchone()
    if not exists:
        return jsonify({"error": "transaction not found"}), 404

    db.execute("DELETE FROM transactions WHERE id = ?", (tx_id,))
    db.commit()
    return jsonify({"ok": True})


# ---------- API: Budgets ----------
@app.get("/api/budgets")
def api_get_budgets():
    month = (request.args.get("month") or current_month()).strip()
    start, end = month_bounds(month)
    db = get_db()

    rows = db.execute(
        """
        SELECT
          c.id AS category_id,
          c.name AS category_name,
          COALESCE(b.amount, 0) AS budget_amount,
          COALESCE((
            SELECT SUM(t.amount)
            FROM transactions t
            WHERE t.type='expense'
              AND t.category_id = c.id
              AND t.date >= ?
              AND t.date < ?
          ), 0) AS spent
        FROM categories c
        LEFT JOIN budgets b
          ON b.category_id = c.id AND b.month = ?
        WHERE c.kind IN ('expense','both')
        ORDER BY c.name ASC
        """,
        (start, end, month),
    ).fetchall()

    out = []
    for r in rows:
        budget = float(r["budget_amount"])
        spent = float(r["spent"])
        pct = (spent / budget * 100.0) if budget > 0 else 0.0
        status = "ok"
        if budget > 0 and pct >= 100:
            status = "over"
        elif budget > 0 and pct >= 80:
            status = "warning"

        out.append(
            {
                "month": month,
                "category_id": r["category_id"],
                "category_name": r["category_name"],
                "budget_amount": budget,
                "spent": spent,
                "percent_used": round(pct, 2),
                "status": status,
            }
        )

    return jsonify(out)


@app.post("/api/budgets")
def api_set_budget():
    payload = request.get_json(silent=True) or {}
    month = (payload.get("month") or "").strip() or current_month()

    try:
        category_id = int(payload.get("category_id"))
    except (TypeError, ValueError):
        return jsonify({"error": "category_id must be an integer"}), 400

    try:
        amount = float(payload.get("amount"))
    except (TypeError, ValueError):
        return jsonify({"error": "amount must be a number"}), 400

    if amount < 0:
        return jsonify({"error": "amount must be >= 0"}), 400
    if len(month) != 7 or month[4] != "-":
        return jsonify({"error": "month must be YYYY-MM"}), 400

    db = get_db()
    cat = db.execute("SELECT id FROM categories WHERE id = ?", (category_id,)).fetchone()
    if not cat:
        return jsonify({"error": "category_id not found"}), 404

    db.execute(
        """
        INSERT INTO budgets(month, category_id, amount)
        VALUES(?, ?, ?)
        ON CONFLICT(month, category_id)
        DO UPDATE SET amount=excluded.amount
        """,
        (month, category_id, amount),
    )
    db.commit()

    return jsonify({"ok": True, "month": month, "category_id": category_id, "amount": amount}), 200


# ---------- API: Monthly report ----------
@app.get("/api/report")
def api_monthly_report():
    month = (request.args.get("month") or current_month()).strip()
    start, end = month_bounds(month)
    db = get_db()

    income = db.execute(
        """
        SELECT COALESCE(SUM(amount), 0) AS total
        FROM transactions
        WHERE type='income' AND date >= ? AND date < ?
        """,
        (start, end),
    ).fetchone()["total"]

    expense = db.execute(
        """
        SELECT COALESCE(SUM(amount), 0) AS total
        FROM transactions
        WHERE type='expense' AND date >= ? AND date < ?
        """,
        (start, end),
    ).fetchone()["total"]

    savings = float(income) - float(expense)

    by_cat = db.execute(
        """
        SELECT c.name AS category, COALESCE(SUM(t.amount), 0) AS total
        FROM transactions t
        JOIN categories c ON c.id = t.category_id
        WHERE t.type='expense' AND t.date >= ? AND t.date < ?
        GROUP BY c.id
        ORDER BY total DESC
        """,
        (start, end),
    ).fetchall()

    return jsonify(
        {
            "month": month,
            "totals": {
                "income": round(float(income), 2),
                "expense": round(float(expense), 2),
                "savings": round(float(savings), 2),
            },
            "expense_by_category": [dict(r) for r in by_cat],
            "top_categories": [dict(r) for r in by_cat[:5]],
        }
    )


if __name__ == "__main__":
    init_db()
    app.run(debug=True)
