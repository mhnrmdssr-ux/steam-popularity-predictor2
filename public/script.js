/**
 * Steam Game Popularity Predictor — Vanilla JS Dashboard Controller
 *
 * Organized cleanly into:
 *   1. Constants & Presets
 *   2. Application State
 *   3. API Client (fetchMeta, fetchMetrics, postPredict with AbortController)
 *   4. Validation & Payload Builder
 *   5. Render Functions (Theme, Tabs, Chips, Gauge, Bars, What-If, History, Metrics)
 *   6. Event Wiring & Initialization
 */

(() => {
  "use strict";

  /* ------------------------------------------------------------------------
     1. Constants & Presets
     ------------------------------------------------------------------------ */
  const TIER_ORDER = ["Low", "Medium", "High"];
  const TIER_EXPLANATIONS = {
    Low: "Under 20,000 estimated SteamSpy owners",
    Medium: "20,000 to 100,000 estimated SteamSpy owners",
    High: "100,000+ estimated SteamSpy owners",
  };
  const MONTH_NAMES = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const GAUGE_ARC_LENGTH = 251.33; // Half-circumference of r=80 arc
  const DEBOUNCE_MS = 400;
  const MAX_HISTORY = 5;
  const THEME_KEY = "steam_predictor_theme";

  const DEFAULT_INPUTS = {
    price: 9.99,
    lastPaidPrice: 9.99,
    release_year: 2018,
    release_month: 10,
    achievements: 20,
    required_age: 0,
    platforms: { windows: true, mac: false, linux: false },
    english: true,
    genres: ["Indie", "Action"],
    categories: ["Single-player", "Steam Achievements"],
  };

  const PRESETS = {
    indie: {
      price: 9.99,
      release_year: 2018,
      release_month: 8,
      achievements: 15,
      required_age: 0,
      platforms: { windows: true, mac: false, linux: false },
      english: true,
      genres: ["Indie", "Adventure"],
      categories: ["Single-player", "Steam Achievements"],
    },
    f2p: {
      price: 0,
      release_year: 2017,
      release_month: 5,
      achievements: 40,
      required_age: 0,
      platforms: { windows: true, mac: true, linux: true },
      english: true,
      genres: ["Action", "Free to Play", "Massively Multiplayer"],
      categories: ["Multi-player", "Online Multi-Player", "Co-op", "Steam Achievements", "Steam Trading Cards"],
    },
    aaa: {
      price: 49.99,
      release_year: 2016,
      release_month: 11,
      achievements: 60,
      required_age: 18,
      platforms: { windows: true, mac: true, linux: false },
      english: true,
      genres: ["Action", "RPG", "Adventure"],
      categories: ["Single-player", "Steam Achievements", "Steam Cloud", "Full controller support", "Steam Trading Cards"],
    },
  };

  /* ------------------------------------------------------------------------
     2. Application State
     ------------------------------------------------------------------------ */
  const state = {
    theme: "dark",
    activeTab: "predict",
    meta: { genres: [], categories: [], tier_cutoffs: {} },
    metrics: null,
    inputs: cloneInputs(DEFAULT_INPUTS),
    genreQuery: "",
    categoryQuery: "",
    currentResult: null,
    previousResult: null,
    displayedProbs: { Low: 0, Medium: 0, High: 0 },
    history: [], // In-memory session array (max 5 items)
    isLoading: false,
    hasLoadedOnce: false,
    lastRequestFailed: false,
    metaLoaded: false,
    metricsLoaded: false,
    debounceTimer: null,
    abortController: null,
    animFrameId: null,
  };

  function cloneInputs(src) {
    return {
      price: src.price,
      lastPaidPrice: src.lastPaidPrice ?? (src.price > 0 ? src.price : 9.99),
      release_year: src.release_year,
      release_month: src.release_month,
      achievements: src.achievements,
      required_age: src.required_age,
      platforms: { ...src.platforms },
      english: src.english,
      genres: [...src.genres],
      categories: [...src.categories],
    };
  }

  function prefersReducedMotion() {
    return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  /* ------------------------------------------------------------------------
     3. DOM Element References
     ------------------------------------------------------------------------ */
  const el = {
    html: document.documentElement,
    themeToggle: document.getElementById("theme-toggle"),
    themeLabel: document.getElementById("theme-label"),

    tabButtons: document.querySelectorAll(".tab-btn"),
    tabPanels: {
      predict: document.getElementById("panel-predict"),
      how: document.getElementById("panel-how"),
      perf: document.getElementById("panel-perf"),
    },

    presetButtons: document.querySelectorAll(".preset-btn"),
    resetBtn: document.getElementById("reset-btn"),
    inputCards: document.querySelectorAll(".input-card"),

    priceInput: document.getElementById("price-input"),
    priceSlider: document.getElementById("price-slider"),
    priceLiveLabel: document.getElementById("price-live-label"),
    priceError: document.getElementById("price-error"),
    f2pToggle: document.getElementById("f2p-toggle"),

    yearInput: document.getElementById("release-year-input"),
    yearDec: document.getElementById("year-dec"),
    yearInc: document.getElementById("year-inc"),
    yearError: document.getElementById("year-error"),

    monthPicker: document.getElementById("month-picker"),
    monthLiveLabel: document.getElementById("month-live-label"),

    ageSelect: document.getElementById("required-age-select"),

    achievementsInput: document.getElementById("achievements-input"),
    achievementsSlider: document.getElementById("achievements-slider"),
    achievementsLiveLabel: document.getElementById("achievements-live-label"),
    achievementsError: document.getElementById("achievements-error"),

    platformButtons: document.querySelectorAll("[data-platform]"),
    englishChip: document.getElementById("english-chip"),
    platformError: document.getElementById("platform-error"),

    genresSearch: document.getElementById("genres-search"),
    genresChips: document.getElementById("genres-chips"),
    genresCount: document.getElementById("genres-count"),
    genresClear: document.getElementById("genres-clear"),
    genresEmptyHint: document.getElementById("genres-empty-hint"),

    categoriesSearch: document.getElementById("categories-search"),
    categoriesChips: document.getElementById("categories-chips"),
    categoriesCount: document.getElementById("categories-count"),
    categoriesClear: document.getElementById("categories-clear"),
    categoriesEmptyHint: document.getElementById("categories-empty-hint"),

    predictNowBtn: document.getElementById("predict-now-btn"),
    btnSpinner: document.getElementById("btn-spinner"),
    statusIndicator: document.getElementById("status-indicator"),
    errorBanner: document.getElementById("api-error-banner"),
    errorMessage: document.getElementById("api-error-message"),
    retryBtn: document.getElementById("retry-btn"),

    resultsSkeleton: document.getElementById("results-skeleton"),
    resultsContent: document.getElementById("results-content"),
    tierBadge: document.getElementById("predicted-tier-badge"),
    tierDesc: document.getElementById("predicted-tier-desc"),
    gaugeArc: document.getElementById("gauge-arc"),
    gaugePercent: document.getElementById("gauge-percent"),
    whatifBox: document.getElementById("whatif-box"),
    whatifDeltas: document.getElementById("whatif-deltas"),
    historyList: document.getElementById("history-list"),

    // Performance tab
    kpiModel: document.getElementById("kpi-model"),
    kpiSample: document.getElementById("kpi-sample"),
    kpiAcc: document.getElementById("kpi-acc"),
    kpiDummyAcc: document.getElementById("kpi-dummy-acc"),
    kpiF1: document.getElementById("kpi-f1"),
    kpiDummyF1: document.getElementById("kpi-dummy-f1"),
    kpiPr: document.getElementById("kpi-pr"),
    kpiSklearn: document.getElementById("kpi-sklearn"),
    cvTableBody: document.getElementById("cv-table-body"),
    perclassTableBody: document.getElementById("perclass-table-body"),
    cmContainer: document.getElementById("cm-container"),
  };

  /* ------------------------------------------------------------------------
     4. API Client
     ------------------------------------------------------------------------ */
  async function parseResponseSafe(res) {
    const rawText = await res.text();
    if (!rawText) {
      return { data: null, rawText: "" };
    }
    try {
      return { data: JSON.parse(rawText), rawText };
    } catch (_err) {
      return { data: null, rawText };
    }
  }

  function extractApiErrorMessage(res, data, rawText, endpoint) {
    if (data && data.detail) {
      if (Array.isArray(data.detail)) {
        return data.detail
          .map((d) => `${Array.isArray(d.loc) ? d.loc.join(".") : "input"}: ${d.msg}`)
          .join("; ");
      }
      if (typeof data.detail === "string") {
        return data.detail;
      }
    }
    const statusText = res.statusText ? ` ${res.statusText}` : "";
    if (rawText && !rawText.trim().startsWith("<")) {
      return `${endpoint} failed (${res.status}${statusText}): ${rawText.trim().slice(0, 140)}`;
    }
    return `${endpoint} failed (${res.status}${statusText}).`;
  }

  function formatNetworkError(err, endpoint) {
    if (window.location.protocol === "file:") {
      return `Cannot reach ${endpoint} from a file:// URL. Run the FastAPI server and open http://127.0.0.1:8000/.`;
    }
    if (err instanceof TypeError) {
      return `Unable to reach ${endpoint}. Ensure the FastAPI server is running at the same origin.`;
    }
    return err.message || `${endpoint} request failed.`;
  }

  function validatePredictResponse(data) {
    if (!data || typeof data !== "object") {
      throw new Error("Invalid JSON response received from /predict.");
    }
    if (!TIER_ORDER.includes(data.predicted_tier)) {
      throw new Error(`Unexpected predicted_tier from /predict: ${String(data.predicted_tier)}`);
    }
    if (!data.probabilities || typeof data.probabilities !== "object") {
      throw new Error("Missing probabilities object in /predict response.");
    }
    for (const tier of TIER_ORDER) {
      const value = data.probabilities[tier];
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
        throw new Error(`Invalid probability value for ${tier} in /predict response.`);
      }
    }
    return data;
  }

  const api = {
    async fetchMeta() {
      let res;
      try {
        res = await fetch("/meta");
      } catch (err) {
        throw new Error(formatNetworkError(err, "/meta"));
      }
      const { data, rawText } = await parseResponseSafe(res);
      if (!res.ok) {
        throw new Error(extractApiErrorMessage(res, data, rawText, "GET /meta"));
      }
      if (!data || typeof data !== "object") {
        throw new Error("GET /meta returned an invalid non-JSON response.");
      }
      return data;
    },

    async fetchMetrics() {
      let res;
      try {
        res = await fetch("/metrics");
      } catch (err) {
        throw new Error(formatNetworkError(err, "/metrics"));
      }
      const { data, rawText } = await parseResponseSafe(res);
      if (!res.ok) {
        throw new Error(extractApiErrorMessage(res, data, rawText, "GET /metrics"));
      }
      if (!data || typeof data !== "object") {
        throw new Error("GET /metrics returned an invalid non-JSON response.");
      }
      return data;
    },

    async postPredict(payload, signal) {
      let res;
      try {
        res = await fetch("/predict", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
          signal,
        });
      } catch (err) {
        if (err.name === "AbortError") throw err;
        throw new Error(formatNetworkError(err, "/predict"));
      }
      const { data, rawText } = await parseResponseSafe(res);
      if (!res.ok) {
        throw new Error(extractApiErrorMessage(res, data, rawText, "POST /predict"));
      }
      return validatePredictResponse(data);
    },
  };

  /* ------------------------------------------------------------------------
     5. Validation & Payload Builder
     ------------------------------------------------------------------------ */
  function validateInputs() {
    let valid = true;
    const { price, release_year, achievements, platforms } = state.inputs;

    if (Number.isNaN(price) || price < 0 || price > 5000) {
      el.priceError.textContent = "Price must be between $0 and $5,000.";
      el.priceError.hidden = false;
      valid = false;
    } else {
      el.priceError.hidden = true;
    }

    if (!Number.isInteger(release_year) || release_year < 1990 || release_year > 2035) {
      el.yearError.textContent = "Year must be between 1990 and 2035.";
      el.yearError.hidden = false;
      valid = false;
    } else {
      el.yearError.hidden = true;
    }

    if (!Number.isInteger(achievements) || achievements < 0 || achievements > 10000) {
      el.achievementsError.textContent = "Achievements must be between 0 and 10,000.";
      el.achievementsError.hidden = false;
      valid = false;
    } else {
      el.achievementsError.hidden = true;
    }

    if (!(platforms.windows || platforms.mac || platforms.linux)) {
      el.platformError.textContent = "Select at least one platform (Windows, macOS, or Linux).";
      el.platformError.hidden = false;
      valid = false;
    } else {
      el.platformError.hidden = true;
    }

    return valid;
  }

  function buildPredictPayload() {
    const inp = state.inputs;
    return {
      price: Number(inp.price),
      genres: [...inp.genres],
      platforms: {
        windows: Boolean(inp.platforms.windows),
        mac: Boolean(inp.platforms.mac),
        linux: Boolean(inp.platforms.linux),
      },
      release_year: Number(inp.release_year),
      release_month: Number(inp.release_month),
      achievements: Number(inp.achievements),
      required_age: Number(inp.required_age),
      categories: [...inp.categories],
      english: Boolean(inp.english),
    };
  }

  /* ------------------------------------------------------------------------
     6. Render Functions
     ------------------------------------------------------------------------ */
  function initTheme() {
    let saved = null;
    try {
      saved = localStorage.getItem(THEME_KEY);
    } catch (_err) {
      saved = null;
    }
    if (saved === "light" || saved === "dark") {
      state.theme = saved;
    } else if (window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches) {
      state.theme = "light";
    } else {
      state.theme = "dark";
    }
    renderTheme();
  }

  function renderTheme() {
    const isDark = state.theme === "dark";
    el.html.setAttribute("data-theme", state.theme);
    el.themeToggle.setAttribute("aria-pressed", String(isDark));
    el.themeLabel.textContent = isDark ? "Dark" : "Light";
  }

  function renderTabs() {
    el.tabButtons.forEach((btn) => {
      const active = btn.dataset.tab === state.activeTab;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", String(active));
    });
    Object.entries(el.tabPanels).forEach(([key, panel]) => {
      const active = key === state.activeTab;
      panel.hidden = !active;
      panel.classList.toggle("is-active", active);
    });
  }

  function renderMonthPicker() {
    el.monthPicker.innerHTML = "";
    MONTH_SHORT.forEach((label, idx) => {
      const monthNum = idx + 1;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "month-pill";
      btn.textContent = label;
      btn.dataset.month = String(monthNum);
      btn.setAttribute("aria-pressed", String(state.inputs.release_month === monthNum));
      el.monthPicker.appendChild(btn);
    });
    el.monthLiveLabel.textContent = `${MONTH_NAMES[state.inputs.release_month - 1]} (${state.inputs.release_month})`;
  }

  function renderAllInputs() {
    const inp = state.inputs;
    const isFree = inp.price === 0;

    el.priceInput.value = String(inp.price);
    el.priceSlider.value = String(Math.min(100, Math.max(0, inp.price)));
    el.priceLiveLabel.textContent = isFree ? "Free ($0)" : `$${inp.price.toFixed(2)}`;
    el.f2pToggle.setAttribute("aria-pressed", String(isFree));

    el.yearInput.value = String(inp.release_year);
    el.ageSelect.value = String(inp.required_age);

    el.achievementsInput.value = String(inp.achievements);
    el.achievementsSlider.value = String(Math.min(200, Math.max(0, inp.achievements)));
    el.achievementsLiveLabel.textContent = String(inp.achievements);

    // Month pills
    el.monthPicker.querySelectorAll(".month-pill").forEach((pill) => {
      pill.setAttribute("aria-pressed", String(Number(pill.dataset.month) === inp.release_month));
    });
    el.monthLiveLabel.textContent = `${MONTH_NAMES[inp.release_month - 1]} (${inp.release_month})`;

    // Platform & English chips
    el.platformButtons.forEach((btn) => {
      const p = btn.dataset.platform;
      btn.setAttribute("aria-pressed", String(Boolean(inp.platforms[p])));
    });
    el.englishChip.setAttribute("aria-pressed", String(Boolean(inp.english)));

    renderSelectableChips("genres");
    renderSelectableChips("categories");
    validateInputs();
  }

  function renderSelectableChips(kind) {
    const isGenres = kind === "genres";
    const container = isGenres ? el.genresChips : el.categoriesChips;
    const options = isGenres ? state.meta.genres : state.meta.categories;
    const selectedSet = new Set(isGenres ? state.inputs.genres : state.inputs.categories);
    const query = (isGenres ? state.genreQuery : state.categoryQuery).trim().toLowerCase();
    const countEl = isGenres ? el.genresCount : el.categoriesCount;
    const hintEl = isGenres ? el.genresEmptyHint : el.categoriesEmptyHint;

    const count = selectedSet.size;
    const noun = isGenres ? (count === 1 ? "genre" : "genres") : (count === 1 ? "category" : "categories");
    countEl.textContent = `${count} ${noun} selected`;

    // Build chips only once or update cleanly
    if (container.childElementCount !== options.length) {
      container.innerHTML = "";
      options.forEach((opt) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "select-chip";
        btn.dataset.value = opt;
        btn.textContent = opt;
        container.appendChild(btn);
      });
    }

    let visibleCount = 0;
    container.querySelectorAll(".select-chip").forEach((chip) => {
      const val = chip.dataset.value;
      const matches = !query || val.toLowerCase().includes(query);
      chip.hidden = !matches;
      if (matches) visibleCount += 1;
      chip.setAttribute("aria-pressed", String(selectedSet.has(val)));
    });

    if (isGenres) {
      if (visibleCount === 0 && options.length > 0) {
        hintEl.textContent = "No matching genres found.";
        hintEl.hidden = false;
      } else if (count === 0) {
        hintEl.textContent = "Pick at least one genre for a stronger prediction.";
        hintEl.hidden = false;
      } else {
        hintEl.hidden = true;
      }
    } else {
      hintEl.hidden = visibleCount > 0 || options.length === 0;
    }
  }

  function setLoadingState(loading) {
    state.isLoading = loading;
    el.predictNowBtn.disabled = loading;
    el.btnSpinner.hidden = !loading;

    if (loading) {
      el.statusIndicator.textContent = "Updating prediction...";
      if (!state.hasLoadedOnce || state.lastRequestFailed) {
        el.resultsSkeleton.hidden = false;
        el.resultsContent.hidden = true;
      } else {
        el.resultsSkeleton.hidden = true;
        el.resultsContent.hidden = false;
        el.resultsContent.classList.add("is-updating");
      }
    } else {
      el.resultsSkeleton.hidden = true;
      el.resultsContent.classList.remove("is-updating");
      if (state.lastRequestFailed) {
        el.statusIndicator.textContent = "Error";
        el.resultsContent.hidden = true;
      } else if (state.currentResult) {
        el.statusIndicator.textContent = "Live";
        el.resultsContent.hidden = false;
      } else {
        el.statusIndicator.textContent = "Ready";
      }
    }
  }

  function showApiError(message) {
    el.errorMessage.textContent = message;
    el.errorBanner.hidden = false;
    el.statusIndicator.textContent = "Error";
  }

  function clearApiError() {
    el.errorBanner.hidden = true;
  }

  function renderPredictionResult(result) {
    state.hasLoadedOnce = true;
    el.resultsSkeleton.hidden = true;
    el.resultsContent.hidden = false;
    el.resultsContent.classList.remove("is-updating");

    // Re-trigger subtle entrance animation
    el.resultsContent.classList.remove("animate-in");
    void el.resultsContent.offsetWidth;
    el.resultsContent.classList.add("animate-in");

    const tier = result.predicted_tier;
    const probs = result.probabilities;

    el.tierBadge.textContent = `${tier} Popularity`;
    el.tierBadge.className = `tier-badge tier-${tier}`;
    el.tierDesc.textContent = TIER_EXPLANATIONS[tier] || "";

    // Update SVG semicircle gauge for predicted tier probability
    const topProb = Math.max(0, Math.min(1, probs[tier] ?? Math.max(...Object.values(probs))));
    el.gaugeArc.setAttribute("class", `gauge-fill tier-stroke-${tier}`);
    el.gaugeArc.style.strokeDashoffset = String(GAUGE_ARC_LENGTH * (1 - topProb));

    // Update bar widths (CSS handles smooth transition)
    TIER_ORDER.forEach((t) => {
      const pct = Math.max(0, Math.min(100, (probs[t] || 0) * 100));
      document.getElementById(`bar-${t}`).style.width = `${pct.toFixed(1)}%`;
    });

    // Smoothly count up percentage text labels
    animatePercentages(topProb * 100, probs);
    renderWhatIf();
    renderHistory();
  }

  function animatePercentages(targetGaugePct, targetProbs) {
    if (state.animFrameId) cancelAnimationFrame(state.animFrameId);

    const startProbs = { ...state.displayedProbs };
    const startGauge = parseFloat(el.gaugePercent.textContent) || 0;

    if (prefersReducedMotion()) {
      el.gaugePercent.textContent = `${targetGaugePct.toFixed(1)}%`;
      TIER_ORDER.forEach((t) => {
        const val = (targetProbs[t] || 0) * 100;
        state.displayedProbs[t] = val;
        document.getElementById(`prob-val-${t}`).textContent = `${val.toFixed(1)}%`;
      });
      return;
    }

    const duration = 320;
    const startTime = performance.now();

    function step(now) {
      const t = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - t, 3);

      const g = startGauge + (targetGaugePct - startGauge) * eased;
      el.gaugePercent.textContent = `${g.toFixed(1)}%`;

      TIER_ORDER.forEach((tier) => {
        const targetVal = (targetProbs[tier] || 0) * 100;
        const currVal = startProbs[tier] + (targetVal - startProbs[tier]) * eased;
        state.displayedProbs[tier] = currVal;
        document.getElementById(`prob-val-${tier}`).textContent = `${currVal.toFixed(1)}%`;
      });

      if (t < 1) {
        state.animFrameId = requestAnimationFrame(step);
      } else {
        state.animFrameId = null;
      }
    }

    state.animFrameId = requestAnimationFrame(step);
  }

  function renderWhatIf() {
    if (!state.previousResult || !state.currentResult) {
      el.whatifBox.hidden = true;
      return;
    }

    el.whatifBox.hidden = false;
    el.whatifDeltas.innerHTML = "";

    TIER_ORDER.forEach((tier) => {
      const prevPct = (state.previousResult.probabilities[tier] || 0) * 100;
      const currPct = (state.currentResult.probabilities[tier] || 0) * 100;
      const diff = currPct - prevPct;

      const span = document.createElement("span");
      if (Math.abs(diff) < 0.05) {
        span.className = "delta-flat";
        span.textContent = `${tier}: 0.0 pp`;
      } else if (diff > 0) {
        span.className = "delta-up";
        span.textContent = `${tier}: ▲ +${diff.toFixed(1)} pp`;
      } else {
        span.className = "delta-down";
        span.textContent = `${tier}: ▼ ${diff.toFixed(1)} pp`;
      }
      el.whatifDeltas.appendChild(span);
    });
  }

  function pushToHistory(inputsSnapshot, result) {
    const signature = JSON.stringify(inputsSnapshot);
    // Avoid duplicating identical consecutive entry
    if (state.history.length > 0 && state.history[0].signature === signature) {
      return;
    }
    state.history.unshift({
      signature,
      inputs: cloneInputs(inputsSnapshot),
      result,
    });
    if (state.history.length > MAX_HISTORY) {
      state.history.length = MAX_HISTORY;
    }
  }

  function renderHistory() {
    el.historyList.innerHTML = "";
    if (state.history.length === 0) {
      const li = document.createElement("li");
      li.className = "history-empty";
      li.textContent = "Predictions made in this session appear here.";
      el.historyList.appendChild(li);
      return;
    }

    state.history.forEach((entry, index) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "history-item-btn";
      btn.dataset.historyIndex = String(index);

      const priceLabel = entry.inputs.price === 0 ? "Free" : `$${entry.inputs.price.toFixed(0)}`;
      const genreText = entry.inputs.genres.slice(0, 2).join(", ") || "No genres";
      const summary = document.createElement("span");
      summary.className = "history-summary";
      summary.textContent = `${priceLabel} · ${entry.inputs.release_year} · ${genreText}`;

      const tier = entry.result.predicted_tier;
      const topPct = ((entry.result.probabilities[tier] || 0) * 100).toFixed(0);
      const tag = document.createElement("span");
      tag.className = `history-tier-tag tier-${tier}`;
      tag.textContent = `${tier} ${topPct}%`;

      btn.appendChild(summary);
      btn.appendChild(tag);
      li.appendChild(btn);
      el.historyList.appendChild(li);
    });
  }

  function renderPerformanceTab(metrics) {
    const tm = metrics.test_metrics || {};
    const dummy = tm.dummy_baseline || {};

    el.kpiModel.textContent = metrics.best_model || "—";
    el.kpiSample.textContent = metrics.sample_size
      ? `Sample: ${metrics.sample_size.toLocaleString()} games (80/20 split)`
      : "";
    el.kpiAcc.textContent = tm.accuracy !== undefined ? `${(tm.accuracy * 100).toFixed(2)}%` : "—";
    el.kpiDummyAcc.textContent = dummy.accuracy !== undefined
      ? `Dummy baseline: ${(dummy.accuracy * 100).toFixed(2)}%`
      : "Dummy baseline: —";
    el.kpiF1.textContent = tm.macro_f1 !== undefined ? `${(tm.macro_f1 * 100).toFixed(2)}%` : "—";
    el.kpiDummyF1.textContent = dummy.macro_f1 !== undefined
      ? `Dummy baseline: ${(dummy.macro_f1 * 100).toFixed(2)}%`
      : "Dummy baseline: —";

    if (tm.macro_precision !== undefined && tm.macro_recall !== undefined) {
      el.kpiPr.textContent = `${(tm.macro_precision * 100).toFixed(1)}% / ${(tm.macro_recall * 100).toFixed(1)}%`;
    }
    el.kpiSklearn.textContent = metrics.sklearn_version
      ? `scikit-learn ${metrics.sklearn_version} · ${metrics.model_size_mb ?? "?"} MB`
      : "";

    // CV Table
    el.cvTableBody.innerHTML = "";
    (metrics.cv_results || []).forEach((row) => {
      const tr = document.createElement("tr");
      if (row.model === metrics.best_model) tr.className = "is-winner";

      const tdModel = document.createElement("td");
      tdModel.textContent = row.model === metrics.best_model ? `${row.model} (Selected)` : row.model;

      const tdScore = document.createElement("td");
      tdScore.textContent = row.cv_macro_f1_formatted || String(row.cv_macro_f1_mean);

      const tdTime = document.createElement("td");
      tdTime.textContent = row.search_time_sec !== undefined ? `${row.search_time_sec.toFixed(1)}s` : "—";

      tr.append(tdModel, tdScore, tdTime);
      el.cvTableBody.appendChild(tr);
    });

    // Per-Class Table
    el.perclassTableBody.innerHTML = "";
    const perClass = tm.per_class || {};
    TIER_ORDER.forEach((tier) => {
      const stats = perClass[tier];
      if (!stats) return;
      const tr = document.createElement("tr");

      const tdTier = document.createElement("td");
      const badge = document.createElement("span");
      badge.className = `history-tier-tag tier-${tier}`;
      badge.textContent = tier;
      tdTier.appendChild(badge);

      const tdP = document.createElement("td");
      tdP.textContent = `${(stats.precision * 100).toFixed(1)}%`;

      const tdR = document.createElement("td");
      tdR.textContent = `${(stats.recall * 100).toFixed(1)}%`;

      const tdF1 = document.createElement("td");
      tdF1.textContent = `${(stats.f1 * 100).toFixed(1)}%`;

      tr.append(tdTier, tdP, tdR, tdF1);
      el.perclassTableBody.appendChild(tr);
    });

    // Confusion Matrix CSS Grid Heatmap
    renderConfusionMatrix(metrics.confusion_matrix);
  }

  function renderConfusionMatrix(cm) {
    el.cmContainer.innerHTML = "";
    if (!cm || !cm.matrix) {
      el.cmContainer.innerHTML = '<p class="empty-hint">Confusion matrix data unavailable.</p>';
      return;
    }

    const axisLabel = document.createElement("div");
    axisLabel.className = "cm-axis-top";
    axisLabel.textContent = "Predicted Popularity Tier";
    el.cmContainer.appendChild(axisLabel);

    const grid = document.createElement("div");
    grid.className = "cm-grid";

    // Top-left corner
    const corner = document.createElement("div");
    corner.className = "cm-row-head";
    corner.textContent = "True \\ Pred";
    grid.appendChild(corner);

    cm.labels.forEach((lbl) => {
      const colHead = document.createElement("div");
      colHead.className = "cm-col-head";
      colHead.textContent = lbl;
      grid.appendChild(colHead);
    });

    cm.matrix.forEach((row, rIdx) => {
      const rowHead = document.createElement("div");
      rowHead.className = "cm-row-head";
      rowHead.textContent = cm.row_labels[rIdx] || cm.labels[rIdx];
      grid.appendChild(rowHead);

      const rowSum = row.reduce((acc, v) => acc + v, 0) || 1;
      row.forEach((count) => {
        const ratio = count / rowSum;
        const alpha = (0.08 + ratio * 0.68).toFixed(2);
        const cell = document.createElement("div");
        cell.className = "cm-cell";
        cell.style.backgroundColor = `rgba(var(--heatmap-rgb), ${alpha})`;

        const countSpan = document.createElement("span");
        countSpan.className = "cm-count";
        countSpan.textContent = String(count);

        const pctSpan = document.createElement("span");
        pctSpan.className = "cm-pct";
        pctSpan.textContent = `${(ratio * 100).toFixed(1)}%`;

        cell.append(countSpan, pctSpan);
        grid.appendChild(cell);
      });
    });

    el.cmContainer.appendChild(grid);
  }

  function flashPresetCards() {
    if (prefersReducedMotion()) return;
    el.inputCards.forEach((card) => {
      card.classList.remove("preset-flash");
      void card.offsetWidth;
      card.classList.add("preset-flash");
      setTimeout(() => card.classList.remove("preset-flash"), 450);
    });
  }

  /* ------------------------------------------------------------------------
     7. Prediction Orchestration (Debounced + AbortController)
     ------------------------------------------------------------------------ */
  function schedulePredict(immediate = false) {
    if (!validateInputs()) {
      el.statusIndicator.textContent = "Check inputs";
      return;
    }

    if (state.debounceTimer) {
      clearTimeout(state.debounceTimer);
      state.debounceTimer = null;
    }

    if (immediate) {
      executePrediction();
    } else {
      el.statusIndicator.textContent = "Pending...";
      state.debounceTimer = setTimeout(() => {
        state.debounceTimer = null;
        executePrediction();
      }, DEBOUNCE_MS);
    }
  }

  async function executePrediction() {
    if (!validateInputs()) return;

    // Cancel any in-flight request so stale responses never overwrite newer ones
    if (state.abortController) {
      state.abortController.abort();
    }
    const controller = new AbortController();
    state.abortController = controller;

    clearApiError();
    setLoadingState(true);

    const inputsSnapshot = cloneInputs(state.inputs);
    const payload = buildPredictPayload();

    try {
      const result = await api.postPredict(payload, controller.signal);
      if (controller.signal.aborted) return;

      state.lastRequestFailed = false;
      if (state.currentResult) {
        state.previousResult = state.currentResult;
      }
      state.currentResult = result;
      pushToHistory(inputsSnapshot, result);
      renderPredictionResult(result);
    } catch (err) {
      if (err.name === "AbortError") return;
      state.lastRequestFailed = true;
      el.resultsSkeleton.hidden = true;
      el.resultsContent.hidden = true;
      showApiError(err.message || "Prediction request failed.");
    } finally {
      if (state.abortController === controller) {
        state.abortController = null;
        setLoadingState(false);
      }
    }
  }

  /* ------------------------------------------------------------------------
     8. Event Wiring & Bootstrapping
     ------------------------------------------------------------------------ */
  function wireEvents() {
    // Theme toggle
    el.themeToggle.addEventListener("click", () => {
      state.theme = state.theme === "dark" ? "light" : "dark";
      try {
        localStorage.setItem(THEME_KEY, state.theme);
      } catch (_err) {
        // Ignore storage errors in restricted contexts
      }
      renderTheme();
    });

    // Tab switching
    el.tabButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        state.activeTab = btn.dataset.tab;
        renderTabs();
      });
    });

    // Presets & Reset
    el.presetButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = PRESETS[btn.dataset.preset];
        if (!preset) return;
        state.inputs = cloneInputs(preset);
        state.genreQuery = "";
        state.categoryQuery = "";
        el.genresSearch.value = "";
        el.categoriesSearch.value = "";
        renderAllInputs();
        flashPresetCards();
        schedulePredict(true);
      });
    });

    el.resetBtn.addEventListener("click", () => {
      state.inputs = cloneInputs(DEFAULT_INPUTS);
      state.genreQuery = "";
      state.categoryQuery = "";
      el.genresSearch.value = "";
      el.categoriesSearch.value = "";
      renderAllInputs();
      flashPresetCards();
      schedulePredict(true);
    });

    // Price slider & input sync + F2P toggle
    el.priceSlider.addEventListener("input", () => {
      const val = parseFloat(el.priceSlider.value);
      state.inputs.price = val;
      if (val > 0) state.inputs.lastPaidPrice = val;
      renderAllInputs();
      schedulePredict();
    });

    el.priceInput.addEventListener("input", () => {
      const val = parseFloat(el.priceInput.value);
      state.inputs.price = Number.isNaN(val) ? -1 : val;
      if (!Number.isNaN(val) && val > 0) state.inputs.lastPaidPrice = val;
      el.priceSlider.value = String(Math.min(100, Math.max(0, Number.isNaN(val) ? 0 : val)));
      el.priceLiveLabel.textContent = val === 0 ? "Free ($0)" : Number.isNaN(val) ? "Invalid" : `$${val.toFixed(2)}`;
      el.f2pToggle.setAttribute("aria-pressed", String(val === 0));
      schedulePredict();
    });

    el.f2pToggle.addEventListener("click", () => {
      if (state.inputs.price === 0) {
        state.inputs.price = state.inputs.lastPaidPrice > 0 ? state.inputs.lastPaidPrice : 9.99;
      } else {
        state.inputs.lastPaidPrice = state.inputs.price;
        state.inputs.price = 0;
      }
      renderAllInputs();
      schedulePredict();
    });

    // Release Year stepper
    el.yearDec.addEventListener("click", () => {
      state.inputs.release_year = Math.max(1990, (state.inputs.release_year || 2018) - 1);
      renderAllInputs();
      schedulePredict();
    });

    el.yearInc.addEventListener("click", () => {
      state.inputs.release_year = Math.min(2035, (state.inputs.release_year || 2018) + 1);
      renderAllInputs();
      schedulePredict();
    });

    el.yearInput.addEventListener("input", () => {
      const val = Number(el.yearInput.value);
      state.inputs.release_year = Number.isInteger(val) ? val : NaN;
      validateInputs();
      schedulePredict();
    });

    // Release Month pill-picker
    el.monthPicker.addEventListener("click", (e) => {
      const pill = e.target.closest(".month-pill");
      if (!pill) return;
      state.inputs.release_month = Number(pill.dataset.month);
      renderAllInputs();
      schedulePredict();
    });

    // Required age
    el.ageSelect.addEventListener("change", () => {
      state.inputs.required_age = Number(el.ageSelect.value);
      schedulePredict();
    });

    // Achievements slider & input sync
    el.achievementsSlider.addEventListener("input", () => {
      const val = parseInt(el.achievementsSlider.value, 10);
      state.inputs.achievements = val;
      renderAllInputs();
      schedulePredict();
    });

    el.achievementsInput.addEventListener("input", () => {
      const val = Number(el.achievementsInput.value);
      state.inputs.achievements = Number.isInteger(val) ? val : NaN;
      el.achievementsSlider.value = String(Math.min(200, Math.max(0, Number.isNaN(val) ? 0 : val)));
      el.achievementsLiveLabel.textContent = Number.isNaN(val) ? "Invalid" : String(val);
      schedulePredict();
    });

    // Platforms & English toggle chips
    el.platformButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const p = btn.dataset.platform;
        state.inputs.platforms[p] = !state.inputs.platforms[p];
        renderAllInputs();
        schedulePredict();
      });
    });

    el.englishChip.addEventListener("click", () => {
      state.inputs.english = !state.inputs.english;
      renderAllInputs();
      schedulePredict();
    });

    // Searchable Genres & Categories chips
    el.genresSearch.addEventListener("input", () => {
      state.genreQuery = el.genresSearch.value;
      renderSelectableChips("genres");
    });

    el.categoriesSearch.addEventListener("input", () => {
      state.categoryQuery = el.categoriesSearch.value;
      renderSelectableChips("categories");
    });

    el.genresClear.addEventListener("click", () => {
      state.inputs.genres = [];
      renderSelectableChips("genres");
      schedulePredict();
    });

    el.categoriesClear.addEventListener("click", () => {
      state.inputs.categories = [];
      renderSelectableChips("categories");
      schedulePredict();
    });

    el.genresChips.addEventListener("click", (e) => {
      const chip = e.target.closest(".select-chip");
      if (!chip) return;
      const val = chip.dataset.value;
      const idx = state.inputs.genres.indexOf(val);
      if (idx >= 0) state.inputs.genres.splice(idx, 1);
      else state.inputs.genres.push(val);
      renderSelectableChips("genres");
      schedulePredict();
    });

    el.categoriesChips.addEventListener("click", (e) => {
      const chip = e.target.closest(".select-chip");
      if (!chip) return;
      const val = chip.dataset.value;
      const idx = state.inputs.categories.indexOf(val);
      if (idx >= 0) state.inputs.categories.splice(idx, 1);
      else state.inputs.categories.push(val);
      renderSelectableChips("categories");
      schedulePredict();
    });

    // Manual Predict & Retry buttons
    el.predictNowBtn.addEventListener("click", () => schedulePredict(true));
    el.retryBtn.addEventListener("click", async () => {
      if (!state.metaLoaded || !state.metricsLoaded) {
        await loadDashboardData();
      } else {
        schedulePredict(true);
      }
    });

    // Session History restore
    el.historyList.addEventListener("click", (e) => {
      const btn = e.target.closest(".history-item-btn");
      if (!btn) return;
      const item = state.history[Number(btn.dataset.historyIndex)];
      if (!item) return;
      state.inputs = cloneInputs(item.inputs);
      renderAllInputs();
      flashPresetCards();
      schedulePredict(true);
    });
  }

  async function loadDashboardData() {
    clearApiError();
    state.lastRequestFailed = false;
    setLoadingState(true);

    try {
      const [metaData, metricsData] = await Promise.all([
        state.metaLoaded ? Promise.resolve(state.meta) : api.fetchMeta(),
        state.metricsLoaded ? Promise.resolve(state.metrics) : api.fetchMetrics(),
      ]);
      state.meta = metaData;
      state.metrics = metricsData;
      state.metaLoaded = true;
      state.metricsLoaded = true;
      renderAllInputs();
      renderPerformanceTab(metricsData);
      await executePrediction();
    } catch (err) {
      state.lastRequestFailed = true;
      renderAllInputs();
      setLoadingState(false);
      showApiError(`Failed to initialize dashboard: ${err.message}`);
    }
  }

  async function init() {
    initTheme();
    renderTabs();
    renderMonthPicker();
    wireEvents();
    await loadDashboardData();
  }

  init();
})();
