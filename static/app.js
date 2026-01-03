// /static/app.js
document.addEventListener("DOMContentLoaded", () => {
  let chartInstance = null;

  // ---------- Helpers ----------
  function money(n) {
    return Number(n || 0).toFixed(2);
  }

  function escapeHtml(s) {
    return String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function yyyyMmFromDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    return `${y}-${m}`;
  }

  function todayIso() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, "0");
    const day = String(d.getDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }

  // ---------- API (safe JSON handling) ----------
  async function apiRequest(url, options = {}) {
    const res = await fetch(url, {
      cache: "no-store",
      ...options,
    });

    const ct = (res.headers.get("content-type") || "").toLowerCase();

    // Handle empty responses (e.g., DELETE might return 204)
    if (res.status === 204) return null;

    // Parse JSON if possible; otherwise read as text (likely HTML error page)
    let payload;
    if (ct.includes("application/json")) {
      try {
        payload = await res.json();
      } catch {
        payload = null;
      }
    } else {
      payload = await res.text(); // HTML or plain text
    }

    if (!res.ok) {
      // Build a helpful error message
      let msg = `Request failed (${res.status}) for ${url}`;

      if (typeof payload === "string") {
        // Usually an HTML error page -> show the key clue
        if (payload.trim().startsWith("<!doctype") || payload.includes("<html")) {
          msg +=
            "\nServer returned HTML instead of JSON. This usually means the API route is missing, redirected, or errors.\n" +
            "Check Flask route for this endpoint (URL/method).";
        } else {
          msg += `\n${payload}`;
        }
      } else if (payload && payload.error) {
        msg += `\n${payload.error}`;
      }

      throw new Error(msg);
    }

    return payload;
  }

  async function apiGet(url) {
    return apiRequest(url);
  }

  async function apiSend(url, method, body) {
    return apiRequest(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  // ---------- Tabs ----------
  function setActiveScreen(screenId, pushHash = true) {
    document.querySelectorAll(".tab").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".screen").forEach((s) => s.classList.remove("active"));

    const btn = document.querySelector(`.tab[data-screen="${screenId}"]`);
    const screenEl = document.getElementById(screenId);

    if (btn) btn.classList.add("active");
    if (screenEl) screenEl.classList.add("active");

    if (pushHash) history.replaceState(null, "", `#${screenId}`);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  document.querySelectorAll(".tab").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      setActiveScreen(btn.dataset.screen);
    });
  });

  // open correct tab from URL hash (if present)
  const initialScreen = (location.hash || "").replace("#", "");
  if (initialScreen && document.getElementById(initialScreen)) {
    setActiveScreen(initialScreen, false);
  }

  // ---------- Elements ----------
  const filterMonth = document.getElementById("filterMonth");
  const filterCategory = document.getElementById("filterCategory");
  const btnRefresh = document.getElementById("btnRefresh");
  const txList = document.getElementById("txList");

  const txForm = document.getElementById("txForm");
  const txType = document.getElementById("txType");
  const txAmount = document.getElementById("txAmount");
  const txCategory = document.getElementById("txCategory");
  const txDate = document.getElementById("txDate");
  const txNote = document.getElementById("txNote");

  const catForm = document.getElementById("catForm");
  const catName = document.getElementById("catName");
  const catKind = document.getElementById("catKind");

  const reportMonth = document.getElementById("reportMonth");
  const btnLoadReport = document.getElementById("btnLoadReport");
  const repIncome = document.getElementById("repIncome");
  const repExpense = document.getElementById("repExpense");
  const repSavings = document.getElementById("repSavings");
  const topCats = document.getElementById("topCats");
  const chartCanvas = document.getElementById("chart");

  const budgetMonth = document.getElementById("budgetMonth");
  const btnLoadBudgets = document.getElementById("btnLoadBudgets");
  const budgetList = document.getElementById("budgetList");
  const budgetSummary = document.getElementById("budgetSummary");

  // ---------- Startup defaults ----------
  const now = new Date();
  const defaultMonth = yyyyMmFromDate(now);

  if (filterMonth) filterMonth.value = defaultMonth;
  if (reportMonth) reportMonth.value = defaultMonth;
  if (budgetMonth) budgetMonth.value = defaultMonth;

  if (txDate) {
    txDate.value = todayIso();
    txDate.max = todayIso();
  }

  // ---------- Load categories ----------
  async function loadCategories() {
    const cats = await apiGet("/api/categories");

    // Filters (all categories)
    if (filterCategory) {
      filterCategory.innerHTML =
        `<option value="">All</option>` +
        cats.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("");
    }

    // Add form categories: depends on type (income/expense)
    refreshTxCategoryOptions(cats);

    // Save for reuse
    window.__CATS__ = cats;
  }

  function refreshTxCategoryOptions(cats) {
    if (!txCategory || !txType) return;
    const t = txType.value; // income/expense
    const filtered = cats.filter((c) => c.kind === "both" || c.kind === t);

    txCategory.innerHTML = filtered.length
      ? filtered.map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`).join("")
      : `<option value="">No categories</option>`;
  }

  if (txType) {
    txType.addEventListener("change", () => {
      refreshTxCategoryOptions(window.__CATS__ || []);
    });
  }

  // ---------- Transactions ----------
  async function loadTransactions() {
    if (!filterMonth || !filterCategory || !txList) return;

    const month = filterMonth.value;
    const catId = filterCategory.value;

    const params = new URLSearchParams();
    if (month) params.set("month", month);
    if (catId) params.set("category_id", catId);

    const txs = await apiGet("/api/transactions?" + params.toString());
    renderTransactions(txs);
  }

  function renderTransactions(txs) {
    if (!txList) return;

    if (!Array.isArray(txs) || txs.length === 0) {
      txList.innerHTML = `<div class="item"><div class="meta">No transactions</div></div>`;
      return;
    }

    txList.innerHTML =
      `
      <div class="item" style="background: rgba(255,255,255,0.75);">
        <div class="txMain" style="font-weight: 950; color: var(--muted);">
          <div>Date</div>
          <div>Type</div>
          <div>Category</div>
          <div style="text-align:right;">Amount</div>
          <div style="text-align:right;">Action</div>
        </div>
      </div>
    ` +
      txs
        .map((tx) => {
          const badgeClass = tx.type === "income" ? "income" : "expense";
          const signedAmount = (tx.type === "income" ? "+" : "-") + money(tx.amount);
          const note = tx.note ? `<div class="txNote">${escapeHtml(tx.note)}</div>` : "";

          return `
        <div class="item">
          <div class="txMain">
            <div class="txDate">${escapeHtml(tx.date)}</div>
            <div class="txType"><span class="badge ${badgeClass}">${escapeHtml(tx.type)}</span></div>
            <div class="txCat">${escapeHtml(tx.category_name)}</div>
            <div class="txAmount ${badgeClass}">${escapeHtml(signedAmount)}</div>
            <button class="btnDanger" data-del="${tx.id}" type="button">Delete</button>
          </div>
          ${note}
        </div>
      `;
        })
        .join("");

    txList.querySelectorAll("button[data-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.getAttribute("data-del");
        if (!confirm("Delete this transaction?")) return;

        // delete might return 204 or JSON; we don't need to parse
        await fetch(`/api/transactions/${id}`, { method: "DELETE", cache: "no-store" });

        await loadTransactions();
        await loadReport();
        await loadBudgets();
      });
    });
  }

  if (btnRefresh) {
    btnRefresh.addEventListener("click", async () => {
      await loadTransactions();
    });
  }

  // ---------- Add transaction ----------
  if (txForm) {
    txForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const payload = {
          type: txType?.value,
          amount: txAmount?.value,
          category_id: txCategory?.value,
          date: txDate?.value,
          note: txNote?.value,
        };

        const today = todayIso();
        if (!payload.date) payload.date = today;
        if (payload.date > today) throw new Error("Date cannot be in the future.");

        await apiSend("/api/transactions", "POST", payload);

        if (txAmount) txAmount.value = "";
        if (txNote) txNote.value = "";

        await loadTransactions();
        await loadReport();
        await loadBudgets();

        alert("Transaction added!");
      } catch (err) {
        alert(err.message);
      }
    });
  }

  // ---------- Add category ----------
  if (catForm) {
    catForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      try {
        const name = (catName?.value || "").trim();
        const kind = catKind?.value;

        if (!name) return alert("Category name required");

        await apiSend("/api/categories", "POST", { name, kind });
        if (catName) catName.value = "";

        await loadCategories();
        await loadTransactions();
        await loadBudgets();

        alert("Category added!");
      } catch (err) {
        alert(err.message);
      }
    });
  }

  // ---------- Monthly report ----------
  async function loadReport() {
    if (!reportMonth || !repIncome || !repExpense || !repSavings) return;

    const month = reportMonth.value;
    const data = await apiGet(`/api/report?month=${encodeURIComponent(month)}`);

    repIncome.textContent = money(data?.totals?.income);
    repExpense.textContent = money(data?.totals?.expense);
    repSavings.textContent = money(data?.totals?.savings);

    // Top categories list
    if (topCats) {
      if (!data.top_categories || data.top_categories.length === 0) {
        topCats.innerHTML = `<div class="item"><div class="meta">No expense categories this month</div></div>`;
      } else {
        topCats.innerHTML = data.top_categories
          .map(
            (r) => `
          <div class="item">
            <div class="meta"><strong>${escapeHtml(r.category)}</strong></div>
            <div>${money(r.total)}</div>
          </div>
        `
          )
          .join("");
      }
    }

    // Chart
    if (chartCanvas && window.Chart) {
      const labels = (data.expense_by_category || []).map((r) => r.category);
      const values = (data.expense_by_category || []).map((r) => r.total);

      if (chartInstance) chartInstance.destroy();
      chartInstance = new Chart(chartCanvas, {
        type: "pie",
        data: {
          labels,
          datasets: [{ data: values }],
        },
        options: {
          responsive: true,
          plugins: {
            legend: { position: "bottom" },
          },
        },
      });
    }
  }

  if (btnLoadReport) btnLoadReport.addEventListener("click", loadReport);
  if (reportMonth) reportMonth.addEventListener("change", loadReport);

  // ---------- Budgets ----------
  async function loadBudgets() {
    if (!budgetMonth || !budgetList) return;
    const month = budgetMonth.value;
    const rows = await apiGet(`/api/budgets?month=${encodeURIComponent(month)}`);
    renderBudgets(rows);
  }

  function renderBudgets(rows) {
    if (!budgetList) return;

    if (!Array.isArray(rows) || rows.length === 0) {
      if (budgetSummary) budgetSummary.innerHTML = "";
      budgetList.innerHTML = `<div class="item"><div class="meta">No budget categories</div></div>`;
      return;
    }

    // summary (total budget vs total spent)
    const totalBudget = rows.reduce((a, r) => a + Number(r.budget_amount || 0), 0);
    const totalSpent = rows.reduce((a, r) => a + Number(r.spent || 0), 0);
    const remaining = totalBudget - totalSpent;

    const totalPct = totalBudget > 0 ? Math.round((totalSpent / totalBudget) * 100) : 0;
    const totalStatus =
      totalBudget === 0 ? "No budget set" : totalPct >= 100 ? "Over" : totalPct >= 80 ? "Warning" : "OK";

    if (budgetSummary) {
      budgetSummary.innerHTML = `
        <div class="stat">
          <div class="label">Total Budget</div>
          <div class="value">${money(totalBudget)}</div>
        </div>
        <div class="stat">
          <div class="label">Total Spent</div>
          <div class="value">${money(totalSpent)}</div>
        </div>
        <div class="stat">
          <div class="label">Remaining</div>
          <div class="value">${money(remaining)}</div>
          <div style="margin-top:8px;">
            <span class="pill ${totalPct >= 100 ? "over" : totalPct >= 80 ? "warning" : ""}">${totalStatus}</span>
          </div>
        </div>
      `;
    }

    budgetList.innerHTML =
      `
      <div class="item">
        <div class="budgetRow" style="font-weight:900;">
          <div>Category</div>
          <div>Budget</div>
          <div style="text-align:right;">Spent</div>
          <div>% Used</div>
          <div>Status</div>
        </div>
      </div>
    ` +
      rows
        .map((r) => {
          const budget = Number(r.budget_amount || 0);
          const spent = Number(r.spent || 0);
          const pct = budget > 0 ? Math.round((spent / budget) * 100) : 0;

          const pillClass = r.status === "over" ? "over" : r.status === "warning" ? "warning" : "";
          const barClass = r.status === "over" ? "over" : r.status === "warning" ? "warning" : "";
          const barWidth = Math.min(100, Math.max(0, pct));

          const statusLabel = r.status === "over" ? "Over" : r.status === "warning" ? "Warning" : "OK";
          const pctLabel = budget > 0 ? `${pct}%` : "—";

          return `
        <div class="item">
          <div class="budgetRow">
            <div><strong>${escapeHtml(r.category_name)}</strong></div>

            <div>
              <input type="number" step="0.01" min="0"
                data-budget="${r.category_id}"
                value="${money(budget)}" />
            </div>

            <div class="num" style="text-align:right;">${money(spent)}</div>

            <div>
              <div class="progress"><div class="bar ${barClass}" style="width:${barWidth}%"></div></div>
              <div style="margin-top:6px; color: var(--muted); font-size: 12px; font-weight: 800;">${pctLabel}</div>
            </div>

            <div><span class="pill ${pillClass}">${statusLabel}</span></div>
          </div>
        </div>
      `;
        })
        .join("");

    budgetList.querySelectorAll("input[data-budget]").forEach((inp) => {
      inp.addEventListener("change", async () => {
        const categoryId = inp.getAttribute("data-budget");
        const amount = inp.value;
        try {
          await apiSend("/api/budgets", "POST", {
            month: budgetMonth.value,
            category_id: categoryId,
            amount: amount,
          });
          await loadBudgets();
        } catch (err) {
          alert(err.message);
        }
      });
    });
  }

  if (btnLoadBudgets) btnLoadBudgets.addEventListener("click", loadBudgets);
  if (budgetMonth) budgetMonth.addEventListener("change", loadBudgets);

  // ---------- Initial load ----------
  (async function boot() {
    try {
      await loadCategories();
      await loadTransactions();
      await loadReport();
      await loadBudgets();
    } catch (err) {
      alert(err.message);
    }
  })();
});
