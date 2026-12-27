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
  const AUDIO_PREFS_KEY = "steam_predictor_audio";

  const AUDIO_BASE_PATH = "/Assets/audio/";
  const AUDIO_FILES = {
    hover: "hover-soft-ceramic.wav",
    click: "click-warm-tactile.wav",
    tab: "tab-airy-chime.wav",
    processing: "prediction-soft-whoosh.wav",
    success: "success-warm-four-note.wav",
    ambience: "background-luxury-piano-ambient.wav",
  };
  const SFX_BASE_GAINS = {
    hover: 0.08,
    click: 0.12,
    tab: 0.12,
    processing: 0.10,
    success: 0.14,
  };
  const MAX_SFX_GAIN = 0.25;
  const MAX_AMBIENCE_GAIN = 0.10; // Slider 0..100 maps to 0%..10% (default 50 -> 5%)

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
    activePreset: null,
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

    // Sound Settings
    soundControl: document.getElementById("sound-control"),
    soundToggleBtn: document.getElementById("sound-toggle-btn"),
    soundPopover: document.getElementById("sound-popover"),
    soundBtnLabel: document.getElementById("sound-btn-label"),
    sfxToggle: document.getElementById("sfx-toggle"),
    sfxVolume: document.getElementById("sfx-volume"),
    sfxVolumeVal: document.getElementById("sfx-volume-val"),
    ambienceToggle: document.getElementById("ambience-toggle"),
    ambienceVolume: document.getElementById("ambience-volume"),
    ambienceVolumeVal: document.getElementById("ambience-volume-val"),
    ambienceStatusSub: document.getElementById("ambience-status-sub"),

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
    perclassChart: document.getElementById("perclass-chart"),
    cmContainer: document.getElementById("cm-container"),
  };

  /* ------------------------------------------------------------------------
     3b. Centralized Sound Manager (Local WAV Assets, No External Libraries)
     ------------------------------------------------------------------------ */
  const soundManager = (() => {
    const prefs = {
      sfxEnabled: false,
      sfxVolume: 100,     // 0..100 scale applied to each SFX base gain
      ambienceEnabled: false,
      ambienceVolume: 50, // 0..100 scale mapped to 0..10% (50 => 5%)
    };

    const sfxPool = {};
    let ambienceAudio = null;
    let ambiencePendingGesture = false;
    let lastPlayTime = {};
    let lastHoverTarget = null;
    const activeSfx = new Set();

    const COOLDOWNS_MS = {
      hover: 140,
      click: 70,
      tab: 120,
      processing: 250,
      success: 350,
    };

    function clamp(val, min, max) {
      return Math.min(max, Math.max(min, val));
    }

    function loadPrefs() {
      try {
        const raw = localStorage.getItem(AUDIO_PREFS_KEY);
        if (!raw) return;
        const saved = JSON.parse(raw);
        if (typeof saved.sfxEnabled === "boolean") prefs.sfxEnabled = saved.sfxEnabled;
        if (typeof saved.sfxVolume === "number" && Number.isFinite(saved.sfxVolume)) {
          prefs.sfxVolume = clamp(Math.round(saved.sfxVolume), 0, 100);
        }
        if (typeof saved.ambienceEnabled === "boolean") prefs.ambienceEnabled = saved.ambienceEnabled;
        if (typeof saved.ambienceVolume === "number" && Number.isFinite(saved.ambienceVolume)) {
          prefs.ambienceVolume = clamp(Math.round(saved.ambienceVolume), 0, 100);
        }
      } catch (_err) {
        // Ignore corrupt or blocked localStorage
      }
    }

    function savePrefs() {
      try {
        localStorage.setItem(AUDIO_PREFS_KEY, JSON.stringify(prefs));
      } catch (_err) {
        // Ignore storage errors
      }
    }

    function getSfxAudio(key) {
      if (sfxPool[key] !== undefined) return sfxPool[key];
      const file = AUDIO_FILES[key];
      if (!file || typeof Audio === "undefined") {
        sfxPool[key] = null;
        return null;
      }
      try {
        const audio = new Audio(AUDIO_BASE_PATH + file);
        audio.preload = "auto";
        audio.addEventListener("ended", () => activeSfx.delete(audio));
        audio.addEventListener("error", () => {
          activeSfx.delete(audio);
          sfxPool[key] = null;
        });
        sfxPool[key] = audio;
        return audio;
      } catch (_err) {
        sfxPool[key] = null;
        return null;
      }
    }

    function getAmbienceAudio() {
      if (ambienceAudio !== undefined && ambienceAudio !== null) return ambienceAudio;
      if (typeof Audio === "undefined") return null;
      try {
        const audio = new Audio(AUDIO_BASE_PATH + AUDIO_FILES.ambience);
        audio.loop = true;
        audio.preload = "none";
        audio.volume = computeAmbienceGain();
        audio.addEventListener("error", () => {
          if (el.ambienceStatusSub) {
            el.ambienceStatusSub.textContent = "Ambience file unavailable";
          }
        });
        ambienceAudio = audio;
        return ambienceAudio;
      } catch (_err) {
        return null;
      }
    }

    function computeSfxGain(key) {
      const base = SFX_BASE_GAINS[key] ?? 0.1;
      const raw = base * (prefs.sfxVolume / 100);
      return clamp(raw, 0, MAX_SFX_GAIN);
    }

    function computeAmbienceGain() {
      return clamp((prefs.ambienceVolume / 100) * MAX_AMBIENCE_GAIN, 0, MAX_AMBIENCE_GAIN);
    }

    function stopAllSfx() {
      activeSfx.forEach((audio) => {
        try {
          audio.pause();
          audio.currentTime = 0;
        } catch (_err) {
          // Ignore pause errors
        }
      });
      activeSfx.clear();
    }

    function playSfx(key) {
      if (!prefs.sfxEnabled || prefs.sfxVolume <= 0) return;
      if (!(key in SFX_BASE_GAINS)) return;

      const now = performance.now();
      const minGap = COOLDOWNS_MS[key] ?? 80;
      if (lastPlayTime[key] && now - lastPlayTime[key] < minGap) return;

      const audio = getSfxAudio(key);
      if (!audio) return;

      lastPlayTime[key] = now;
      try {
        // Restart cleanly to prevent overlapping duplicate instances
        audio.pause();
        audio.currentTime = 0;
        audio.volume = computeSfxGain(key);
        activeSfx.add(audio);
        const promise = audio.play();
        if (promise && typeof promise.catch === "function") {
          promise.catch(() => {
            activeSfx.delete(audio);
          });
        }
      } catch (_err) {
        activeSfx.delete(audio);
      }
    }

    function startAmbience() {
      if (!prefs.ambienceEnabled) return;
      const audio = getAmbienceAudio();
      if (!audio) return;

      audio.volume = computeAmbienceGain();
      try {
        const promise = audio.play();
        if (promise && typeof promise.then === "function") {
          promise
            .then(() => {
              ambiencePendingGesture = false;
              syncUI();
            })
            .catch(() => {
              // Browser autoplay policy blocked playback until next user gesture
              ambiencePendingGesture = true;
              syncUI();
            });
        }
      } catch (_err) {
        ambiencePendingGesture = true;
        syncUI();
      }
    }

    function stopAmbience() {
      ambiencePendingGesture = false;
      if (!ambienceAudio) return;
      try {
        ambienceAudio.pause();
        ambienceAudio.currentTime = 0;
      } catch (_err) {
        // Ignore pause errors
      }
    }

    function syncUI() {
      const anyOn = prefs.sfxEnabled || prefs.ambienceEnabled;
      if (el.soundToggleBtn) {
        el.soundToggleBtn.classList.toggle("is-active", anyOn);
      }
      if (el.sfxToggle) {
        el.sfxToggle.setAttribute("aria-checked", String(prefs.sfxEnabled));
      }
      if (el.sfxVolume) {
        el.sfxVolume.value = String(prefs.sfxVolume);
        updateSliderTrack(el.sfxVolume);
      }
      if (el.sfxVolumeVal) {
        el.sfxVolumeVal.textContent = `${prefs.sfxVolume}%`;
      }

      if (el.ambienceToggle) {
        el.ambienceToggle.setAttribute("aria-checked", String(prefs.ambienceEnabled));
      }
      if (el.ambienceVolume) {
        el.ambienceVolume.value = String(prefs.ambienceVolume);
        updateSliderTrack(el.ambienceVolume);
      }
      if (el.ambienceVolumeVal) {
        el.ambienceVolumeVal.textContent = `${(computeAmbienceGain() * 100).toFixed(1).replace(/\.0$/, "")}%`;
      }
      if (el.ambienceStatusSub) {
        if (prefs.ambienceEnabled && ambiencePendingGesture) {
          el.ambienceStatusSub.textContent = "Click anywhere to resume";
        } else if (prefs.ambienceEnabled) {
          el.ambienceStatusSub.textContent = "Playing piano loop";
        } else {
          el.ambienceStatusSub.textContent = "Soft luxury piano loop";
        }
      }
    }

    function setSfxEnabled(enabled) {
      prefs.sfxEnabled = Boolean(enabled);
      if (!prefs.sfxEnabled) {
        stopAllSfx();
      } else {
        // Preload lightweight UI sounds after explicit opt-in
        Object.keys(SFX_BASE_GAINS).forEach((k) => getSfxAudio(k));
        playSfx("click");
      }
      savePrefs();
      syncUI();
    }

    function setSfxVolume(val) {
      prefs.sfxVolume = clamp(Math.round(Number(val) || 0), 0, 100);
      if (prefs.sfxVolume === 0) {
        stopAllSfx();
      } else {
        activeSfx.forEach((audio) => {
          const entry = Object.entries(sfxPool).find(([, a]) => a === audio);
          if (entry) audio.volume = computeSfxGain(entry[0]);
        });
      }
      savePrefs();
      syncUI();
    }

    function setAmbienceEnabled(enabled) {
      prefs.ambienceEnabled = Boolean(enabled);
      if (prefs.ambienceEnabled) {
        startAmbience();
      } else {
        stopAmbience();
      }
      savePrefs();
      syncUI();
    }

    function setAmbienceVolume(val) {
      prefs.ambienceVolume = clamp(Math.round(Number(val) || 0), 0, 100);
      if (ambienceAudio) {
        ambienceAudio.volume = computeAmbienceGain();
      }
      savePrefs();
      syncUI();
    }

    function handleHover(target) {
      if (!prefs.sfxEnabled || prefs.sfxVolume <= 0) return;
      if (!target || target === lastHoverTarget || target.disabled) return;
      lastHoverTarget = target;
      playSfx("hover");
    }

    function clearHover(target) {
      if (lastHoverTarget === target) {
        lastHoverTarget = null;
      }
    }

    function unlockAmbienceOnGesture(e) {
      if (e && e.target && el.ambienceToggle && el.ambienceToggle.contains(e.target)) {
        return;
      }
      if (prefs.ambienceEnabled && ambiencePendingGesture) {
        startAmbience();
      }
    }

    function init() {
      loadPrefs();
      if (prefs.ambienceEnabled) {
        // Mark pending gesture rather than attempting autoplay before user interaction
        ambiencePendingGesture = true;
      }
      syncUI();
      document.addEventListener("pointerdown", unlockAmbienceOnGesture, { passive: true });
      document.addEventListener("keydown", unlockAmbienceOnGesture, { passive: true });
    }

    return {
      init,
      play: playSfx,
      handleHover,
      clearHover,
      setSfxEnabled,
      setSfxVolume,
      setAmbienceEnabled,
      setAmbienceVolume,
      getPrefs: () => ({ ...prefs }),
    };
  })();

  function updateSliderTrack(input) {
    if (!input) return;
    const min = parseFloat(input.min) || 0;
    const max = parseFloat(input.max) || 100;
    const val = parseFloat(input.value);
    const pct = max > min ? Math.min(100, Math.max(0, ((val - min) / (max - min)) * 100)) : 0;
    input.style.setProperty("--slider-pct", `${pct.toFixed(1)}%`);
  }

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
    updateSliderTrack(el.priceSlider);
    el.priceLiveLabel.textContent = isFree ? "Free ($0)" : `$${inp.price.toFixed(2)}`;
    el.f2pToggle.setAttribute("aria-pressed", String(isFree));

    el.yearInput.value = String(inp.release_year);
    el.ageSelect.value = String(inp.required_age);

    el.achievementsInput.value = String(inp.achievements);
    el.achievementsSlider.value = String(Math.min(200, Math.max(0, inp.achievements)));
    updateSliderTrack(el.achievementsSlider);
    el.achievementsLiveLabel.textContent = String(inp.achievements);

    // Selected preset highlight
    el.presetButtons.forEach((btn) => {
      btn.classList.toggle("is-selected", btn.dataset.preset === state.activePreset);
    });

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

    // Per-Class Metrics SVG Chart & Confusion Matrix CSS Grid Heatmap
    renderPerClassChart(perClass);
    renderConfusionMatrix(metrics.confusion_matrix);
  }

  function renderPerClassChart(perClass) {
    if (!el.perclassChart) return;
    el.perclassChart.innerHTML = "";

    const rows = TIER_ORDER.filter((t) => perClass && perClass[t]);
    if (rows.length === 0) {
      el.perclassChart.innerHTML = '<p class="empty-hint">Chart data unavailable.</p>';
      return;
    }

    const svgNS = "http://www.w3.org/2000/svg";
    const mk = (tag, attrs = {}) => {
      const node = document.createElementNS(svgNS, tag);
      Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, String(v)));
      return node;
    };

    const W = 680;
    const H = 230;
    const padL = 46;
    const padR = 24;
    const padT = 22;
    const padB = 40;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;

    const svg = mk("svg", {
      viewBox: `0 0 ${W} ${H}`,
      class: "perf-chart-svg",
      role: "img",
      "aria-label": "Per-class F1, Precision, and Recall chart",
    });

    // Horizontal gridlines (0%, 25%, 50%, 75%, 100%)
    [0, 25, 50, 75, 100].forEach((tick) => {
      const y = padT + plotH - (tick / 100) * plotH;
      svg.appendChild(mk("line", {
        x1: padL,
        x2: W - padR,
        y1: y,
        y2: y,
        class: tick === 0 ? "chart-baseline" : "chart-gridline",
      }));
      const lbl = mk("text", {
        x: padL - 10,
        y: y + 4,
        "text-anchor": "end",
        class: "chart-axis-label",
      });
      lbl.textContent = `${tick}%`;
      svg.appendChild(lbl);
    });

    const series = [
      { key: "f1", label: "F1", cls: "chart-bar-primary" },
      { key: "precision", label: "Precision", cls: "chart-bar-secondary" },
      { key: "recall", label: "Recall", cls: "chart-bar-tertiary" },
    ];

    const groupW = plotW / rows.length;
    const barW = 36;
    const barGap = 10;
    const clusterW = series.length * barW + (series.length - 1) * barGap;

    rows.forEach((tier, gIdx) => {
      const stats = perClass[tier];
      const gx = padL + gIdx * groupW + (groupW - clusterW) / 2;

      series.forEach((s, sIdx) => {
        const valPct = Math.max(0, Math.min(100, (stats[s.key] || 0) * 100));
        const bh = (valPct / 100) * plotH;
        const bx = gx + sIdx * (barW + barGap);
        const by = padT + plotH - bh;

        const rect = mk("rect", {
          x: bx,
          y: by,
          width: barW,
          height: Math.max(2, bh),
          rx: 4,
          ry: 4,
          class: s.cls,
        });
        const title = mk("title");
        title.textContent = `${tier} ${s.label}: ${valPct.toFixed(1)}%`;
        rect.appendChild(title);
        svg.appendChild(rect);

        const vText = mk("text", {
          x: bx + barW / 2,
          y: Math.max(12, by - 6),
          "text-anchor": "middle",
          class: "chart-val-label",
        });
        vText.textContent = `${valPct.toFixed(0)}%`;
        svg.appendChild(vText);
      });

      const gLabel = mk("text", {
        x: padL + gIdx * groupW + groupW / 2,
        y: H - 14,
        "text-anchor": "middle",
        class: "chart-group-label",
      });
      gLabel.textContent = `${tier} Tier`;
      svg.appendChild(gLabel);
    });

    el.perclassChart.appendChild(svg);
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
        const alpha = (0.06 + ratio * 0.42).toFixed(2);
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
      executePrediction({ playAudio: true });
    } else {
      el.statusIndicator.textContent = "Pending...";
      state.debounceTimer = setTimeout(() => {
        state.debounceTimer = null;
        executePrediction({ playAudio: true });
      }, DEBOUNCE_MS);
    }
  }

  async function executePrediction(options = {}) {
    const { playAudio = false } = options;
    if (!validateInputs()) return;

    // Cancel any in-flight request so stale responses never overwrite newer ones
    if (state.abortController) {
      state.abortController.abort();
    }
    const controller = new AbortController();
    state.abortController = controller;

    clearApiError();
    setLoadingState(true);
    if (playAudio) {
      soundManager.play("processing");
    }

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
      if (playAudio) {
        soundManager.play("success");
      }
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
      soundManager.play("click");
    });

    // Sound Settings Popover & Independent Controls
    if (el.soundToggleBtn && el.soundPopover) {
      el.soundToggleBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const willOpen = el.soundPopover.hidden;
        el.soundPopover.hidden = !willOpen;
        el.soundToggleBtn.setAttribute("aria-expanded", String(willOpen));
        soundManager.play("click");
      });

      document.addEventListener("click", (e) => {
        if (!el.soundPopover.hidden && !el.soundControl.contains(e.target)) {
          el.soundPopover.hidden = true;
          el.soundToggleBtn.setAttribute("aria-expanded", "false");
        }
      });

      document.addEventListener("keydown", (e) => {
        if (e.key === "Escape" && !el.soundPopover.hidden) {
          el.soundPopover.hidden = true;
          el.soundToggleBtn.setAttribute("aria-expanded", "false");
          el.soundToggleBtn.focus();
        }
      });
    }

    if (el.sfxToggle) {
      el.sfxToggle.addEventListener("click", () => {
        const next = el.sfxToggle.getAttribute("aria-checked") !== "true";
        soundManager.setSfxEnabled(next);
      });
    }

    if (el.sfxVolume) {
      el.sfxVolume.addEventListener("input", () => {
        soundManager.setSfxVolume(el.sfxVolume.value);
      });
    }

    if (el.ambienceToggle) {
      el.ambienceToggle.addEventListener("click", () => {
        const next = el.ambienceToggle.getAttribute("aria-checked") !== "true";
        soundManager.setAmbienceEnabled(next);
        soundManager.play("click");
      });
    }

    if (el.ambienceVolume) {
      el.ambienceVolume.addEventListener("input", () => {
        soundManager.setAmbienceVolume(el.ambienceVolume.value);
      });
    }

    // Subtle soft ceramic hover tick on primary interactive elements (no repeated triggers)
    const hoverTargets = document.querySelectorAll(
      ".tab-btn, .btn-primary, .preset-btn, #reset-btn, .theme-toggle, .sound-toggle-btn, .icon-chip"
    );
    hoverTargets.forEach((node) => {
      node.addEventListener("pointerenter", () => soundManager.handleHover(node));
      node.addEventListener("pointerleave", () => soundManager.clearHover(node));
    });

    // Tab switching
    el.tabButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const nextTab = btn.dataset.tab;
        if (nextTab === state.activeTab) return;
        state.activeTab = nextTab;
        renderTabs();
        soundManager.play("tab");
      });
    });

    // Presets & Reset
    el.presetButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const presetKey = btn.dataset.preset;
        const preset = PRESETS[presetKey];
        if (!preset) return;
        state.activePreset = presetKey;
        state.inputs = cloneInputs(preset);
        state.genreQuery = "";
        state.categoryQuery = "";
        el.genresSearch.value = "";
        el.categoriesSearch.value = "";
        renderAllInputs();
        flashPresetCards();
        soundManager.play("click");
        schedulePredict(true);
      });
    });

    el.resetBtn.addEventListener("click", () => {
      state.activePreset = null;
      state.inputs = cloneInputs(DEFAULT_INPUTS);
      state.genreQuery = "";
      state.categoryQuery = "";
      el.genresSearch.value = "";
      el.categoriesSearch.value = "";
      renderAllInputs();
      flashPresetCards();
      soundManager.play("click");
      schedulePredict(true);
    });

    // Price slider & input sync + F2P toggle
    el.priceSlider.addEventListener("input", () => {
      const val = parseFloat(el.priceSlider.value);
      state.activePreset = null;
      state.inputs.price = val;
      if (val > 0) state.inputs.lastPaidPrice = val;
      renderAllInputs();
      schedulePredict();
    });

    el.priceInput.addEventListener("input", () => {
      const val = parseFloat(el.priceInput.value);
      state.activePreset = null;
      state.inputs.price = Number.isNaN(val) ? -1 : val;
      if (!Number.isNaN(val) && val > 0) state.inputs.lastPaidPrice = val;
      el.priceSlider.value = String(Math.min(100, Math.max(0, Number.isNaN(val) ? 0 : val)));
      updateSliderTrack(el.priceSlider);
      el.priceLiveLabel.textContent = val === 0 ? "Free ($0)" : Number.isNaN(val) ? "Invalid" : `$${val.toFixed(2)}`;
      el.f2pToggle.setAttribute("aria-pressed", String(val === 0));
      el.presetButtons.forEach((b) => b.classList.remove("is-selected"));
      schedulePredict();
    });

    el.f2pToggle.addEventListener("click", () => {
      state.activePreset = null;
      if (state.inputs.price === 0) {
        state.inputs.price = state.inputs.lastPaidPrice > 0 ? state.inputs.lastPaidPrice : 9.99;
      } else {
        state.inputs.lastPaidPrice = state.inputs.price;
        state.inputs.price = 0;
      }
      renderAllInputs();
      soundManager.play("click");
      schedulePredict();
    });

    // Release Year stepper
    el.yearDec.addEventListener("click", () => {
      state.activePreset = null;
      state.inputs.release_year = Math.max(1990, (state.inputs.release_year || 2018) - 1);
      renderAllInputs();
      soundManager.play("click");
      schedulePredict();
    });

    el.yearInc.addEventListener("click", () => {
      state.activePreset = null;
      state.inputs.release_year = Math.min(2035, (state.inputs.release_year || 2018) + 1);
      renderAllInputs();
      soundManager.play("click");
      schedulePredict();
    });

    el.yearInput.addEventListener("input", () => {
      const val = Number(el.yearInput.value);
      state.activePreset = null;
      state.inputs.release_year = Number.isInteger(val) ? val : NaN;
      el.presetButtons.forEach((b) => b.classList.remove("is-selected"));
      validateInputs();
      schedulePredict();
    });

    // Release Month pill-picker
    el.monthPicker.addEventListener("click", (e) => {
      const pill = e.target.closest(".month-pill");
      if (!pill) return;
      state.activePreset = null;
      state.inputs.release_month = Number(pill.dataset.month);
      renderAllInputs();
      soundManager.play("click");
      schedulePredict();
    });

    // Required age
    el.ageSelect.addEventListener("change", () => {
      state.activePreset = null;
      state.inputs.required_age = Number(el.ageSelect.value);
      el.presetButtons.forEach((b) => b.classList.remove("is-selected"));
      soundManager.play("click");
      schedulePredict();
    });

    // Achievements slider & input sync
    el.achievementsSlider.addEventListener("input", () => {
      const val = parseInt(el.achievementsSlider.value, 10);
      state.activePreset = null;
      state.inputs.achievements = val;
      renderAllInputs();
      schedulePredict();
    });

    el.achievementsInput.addEventListener("input", () => {
      const val = Number(el.achievementsInput.value);
      state.activePreset = null;
      state.inputs.achievements = Number.isInteger(val) ? val : NaN;
      el.achievementsSlider.value = String(Math.min(200, Math.max(0, Number.isNaN(val) ? 0 : val)));
      updateSliderTrack(el.achievementsSlider);
      el.achievementsLiveLabel.textContent = Number.isNaN(val) ? "Invalid" : String(val);
      el.presetButtons.forEach((b) => b.classList.remove("is-selected"));
      schedulePredict();
    });

    // Platforms & English toggle chips
    el.platformButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        const p = btn.dataset.platform;
        state.activePreset = null;
        state.inputs.platforms[p] = !state.inputs.platforms[p];
        renderAllInputs();
        soundManager.play("click");
        schedulePredict();
      });
    });

    el.englishChip.addEventListener("click", () => {
      state.activePreset = null;
      state.inputs.english = !state.inputs.english;
      renderAllInputs();
      soundManager.play("click");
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
      state.activePreset = null;
      state.inputs.genres = [];
      el.presetButtons.forEach((b) => b.classList.remove("is-selected"));
      renderSelectableChips("genres");
      soundManager.play("click");
      schedulePredict();
    });

    el.categoriesClear.addEventListener("click", () => {
      state.activePreset = null;
      state.inputs.categories = [];
      el.presetButtons.forEach((b) => b.classList.remove("is-selected"));
      renderSelectableChips("categories");
      soundManager.play("click");
      schedulePredict();
    });

    el.genresChips.addEventListener("click", (e) => {
      const chip = e.target.closest(".select-chip");
      if (!chip) return;
      const val = chip.dataset.value;
      state.activePreset = null;
      const idx = state.inputs.genres.indexOf(val);
      if (idx >= 0) state.inputs.genres.splice(idx, 1);
      else state.inputs.genres.push(val);
      el.presetButtons.forEach((b) => b.classList.remove("is-selected"));
      renderSelectableChips("genres");
      soundManager.play("click");
      schedulePredict();
    });

    el.categoriesChips.addEventListener("click", (e) => {
      const chip = e.target.closest(".select-chip");
      if (!chip) return;
      const val = chip.dataset.value;
      state.activePreset = null;
      const idx = state.inputs.categories.indexOf(val);
      if (idx >= 0) state.inputs.categories.splice(idx, 1);
      else state.inputs.categories.push(val);
      el.presetButtons.forEach((b) => b.classList.remove("is-selected"));
      renderSelectableChips("categories");
      soundManager.play("click");
      schedulePredict();
    });

    // Manual Predict & Retry buttons (Predict plays processing whoosh via executePrediction)
    el.predictNowBtn.addEventListener("click", () => schedulePredict(true));
    el.retryBtn.addEventListener("click", async () => {
      soundManager.play("click");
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
      state.activePreset = null;
      state.inputs = cloneInputs(item.inputs);
      renderAllInputs();
      flashPresetCards();
      soundManager.play("click");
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
    soundManager.init();
    renderTabs();
    renderMonthPicker();
    wireEvents();
    await loadDashboardData();
  }

  init();
})();
