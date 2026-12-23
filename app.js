const sb = supabase.createClient(
  window.APP_CONFIG.SUPABASE_URL,
  window.APP_CONFIG.SUPABASE_ANON_KEY
);

let currentUser = null;
let selectedDate = getLogicalToday();
let currentEntry = null;
let allHabits = [];
let allTracks = [];
let allTracksIncludingInactive = [];
let activePenalties = [];
let todayStudyLogs = [];

const CATEGORY_LABELS = {
  thought: "Myśl",
  decision: "Decyzja",
  win: "Sukces",
  fail: "Wpadka",
  study: "Nauka",
  school: "Szkoła",
  game: "Gry"
};

const ROOT_CAUSE_LABELS = {
  fatigue: "Zmęczenie",
  phone_scroll: "Telefon / Scroll",
  no_plan: "Brak planu",
  laziness: "Lenistwo / Odkładanie",
  stress: "Stres / Emocje",
  social: "Towarzystwo",
  other: "Inne"
};

const ROUND_STATUS_LABELS = {
  played: "Zagrano",
  skipped: "Nie zagrano",
  banned_by_penalty: "Zakaz (Kara)",
  exempt: "Siła wyższa"
};

const $ = (id) => document.getElementById(id);

function esc(str) {
  if (str === null || str === undefined) return "";
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getLogicalToday() {
  const now = new Date();
  if (now.getHours() < 3) now.setDate(now.getDate() - 1);
  return formatDateLocal(now);
}

function formatDateLocal(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDays(dateStr, delta) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  dt.setDate(dt.getDate() + delta);
  return formatDateLocal(dt);
}

function getIsoWeekday(dateStr) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dow = new Date(y, m - 1, d).getDay();
  return dow === 0 ? 7 : dow;
}

function toast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(window._toastTimer);
  window._toastTimer = setTimeout(() => el.classList.add("hidden"), 3000);
}

function numOrNull(val) {
  if (val === "" || val === null || val === undefined) return null;
  const n = Number(val);
  return Number.isNaN(n) ? null : n;
}

function strOrNull(val) {
  const t = (val || "").trim();
  return t === "" ? null : t;
}

function getTrackProgress(t) {
  if (t.track_type === "week_day") {
    const label = `Tydzień ${t.primary_value} / Dzień ${t.secondary_value}${t.target_value ? ` z ${t.target_value} tyg.` : ""}`;
    let pct = null;
    if (t.target_value && t.target_value > 0) {
      const doneDays = Math.max(0, (t.primary_value - 1) * 7 + t.secondary_value);
      pct = Math.min(100, Math.round((doneDays / (t.target_value * 7)) * 100));
    }
    return { label, pct };
  }
  if (t.track_type === "counter") {
    const total = t.target_value || (t.primary_value + t.secondary_value);
    const pct = total > 0 ? Math.min(100, Math.round((t.primary_value / total) * 100)) : null;
    const unit = t.unit_label ? ` ${t.unit_label}` : "";
    const label = `Nauczone: ${t.primary_value}${total ? ` / ${total}` : ""}${unit} • Do nauczenia: ${t.secondary_value}`;
    return { label, pct };
  }
  return { label: "Przedmiot ogólny (czas, tematy, oceny)", pct: null };
}

function updateThresholdBadges() {
  const sleep = numOrNull($("sleep-hours").value);
  const cal = numOrNull($("calories").value);

  const sEl = $("sleep-badge");
  if (sleep === null) {
    sEl.className = "pill";
    sEl.textContent = "";
  } else if (sleep >= 8) {
    sEl.className = "pill pill-ok";
    sEl.textContent = "✓ OK";
  } else {
    sEl.className = "pill pill-bad";
    sEl.textContent = "✗ ZA MAŁO";
  }

  const cEl = $("calories-badge");
  if (cal === null) {
    cEl.className = "pill";
    cEl.textContent = "";
  } else if (cal < 2600) {
    cEl.className = "pill pill-ok";
    cEl.textContent = "✓ OK";
  } else {
    cEl.className = "pill pill-bad";
    cEl.textContent = `+${cal - 2600} kcal`;
  }
}

// === START I AUTORYZACJA ===
async function init() {
  const { data: { session } } = await sb.auth.getSession();
  if (session?.user) {
    currentUser = session.user;
    showApp();
  }

  sb.auth.onAuthStateChange((_event, session) => {
    currentUser = session?.user || null;
    if (currentUser) showApp();
    else {
      $("auth-view").classList.remove("hidden");
      $("app-view").classList.add("hidden");
    }
  });

  bindEvents();
}

async function showApp() {
  $("auth-view").classList.add("hidden");
  $("app-view").classList.remove("hidden");
  $("active-date-input").value = selectedDate;
  $("diary-month-filter").value = selectedDate.slice(0, 7);
  await loadMeta();
  await loadDay(selectedDate);
}

async function loadMeta() {
  const [hRes, tRes, pRes] = await Promise.all([
    sb.from("habit_definitions").select("*").order("created_at"),
    sb.from("study_tracks").select("*").order("created_at"),
    sb.from("penalties").select("*").eq("status", "active").order("due_date")
  ]);
  allHabits = hRes.data || [];
  allTracksIncludingInactive = tRes.data || [];
  allTracks = allTracksIncludingInactive.filter((t) => t.is_active);
  activePenalties = pRes.data || [];
  renderPenaltiesBanner();
  renderTracksManage();
  renderHabitsManage();
}

// === ŁADOWANIE I ZAPIS DNIA ===
async function loadDay(dateStr) {
  selectedDate = dateStr;
  $("active-date-input").value = dateStr;
  const yesterdayStr = addDays(dateStr, -1);

  const [entryRes, yestRes, evRes, hlRes, slRes, achRes] = await Promise.all([
    sb.from("daily_entries").select("*").eq("entry_date", dateStr).maybeSingle(),
    sb.from("daily_entries").select("tomorrow_priorities").eq("entry_date", yesterdayStr).maybeSingle(),
    sb.from("day_events").select("*").eq("entry_date", dateStr).order("logged_at"),
    sb.from("habit_logs").select("*").eq("entry_date", dateStr),
    sb.from("study_logs").select("*").eq("entry_date", dateStr).order("created_at"),
    sb.from("game_achievements").select("*").eq("entry_date", dateStr).order("created_at")
  ]);

  currentEntry = entryRes.data;
  todayStudyLogs = slRes.data || [];
  const isLocked = Boolean(currentEntry?.is_locked);

  const yPrio = yestRes.data?.tomorrow_priorities;
  if (yPrio) {
    $("yesterday-priorities-box").innerHTML = `
      <strong>Twoje priorytety na dziś (zadeklarowane wczoraj):</strong>
      <div class="mt-sm" style="white-space:pre-line">${esc(yPrio)}</div>`;
    $("yesterday-priorities-box").classList.remove("hidden");
  } else {
    $("yesterday-priorities-box").classList.add("hidden");
  }

  const draftRaw = !isLocked ? localStorage.getItem("draft_" + dateStr) : null;
  const src = currentEntry || (draftRaw ? JSON.parse(draftRaw) : {});

  $("day-title").value = src.day_title || "";
  $("energy").value = src.energy ?? "";
  $("mood").value = src.mood ?? "";
  $("sleep-start").value = src.sleep_start ? src.sleep_start.slice(0, 5) : "";
  $("wake-time").value = src.wake_time ? src.wake_time.slice(0, 5) : "";
  $("sleep-hours").value = src.sleep_hours ?? "";
  $("calories").value = src.calories ?? "";
  $("wnisze-status").value = src.wnisze_status || "skipped";
  $("wnisze-score").value = src.wnisze_score ?? "";
  $("krillion-status").value = src.krillion_status || "skipped";
  $("krillion-score").value = src.krillion_score ?? "";
  $("school-status").value = src.school_status || "ok";
  $("school-backlog").value = src.school_backlog_count ?? 0;
  $("learning-status").value = src.learning_status || "";
  $("evening-reflection").value = src.evening_reflection || "";
  $("tomorrow-priorities").value = src.tomorrow_priorities || "";
  $("exemption-reason").value = src.exemption_reason || "";
  $("save-status").textContent = currentEntry ? "Zapisano w chmurze ✓" : (draftRaw ? "Szkic lokalny" : "Nowy dzień");

  updateThresholdBadges();
  renderTodayHabits(dateStr, hlRes.data || [], isLocked);
  renderTodayTracks(todayStudyLogs, isLocked);
  renderTodayAchievements(achRes.data || [], isLocked);
  renderEvents(evRes.data || [], isLocked);
  renderMentorPreview(currentEntry);
  applyLockState(isLocked);
}

function applyLockState(isLocked) {
  $("lock-banner").classList.toggle("hidden", !isLocked);
  $("mentor-import-box").classList.toggle("hidden", isLocked);
  $("btn-save-day").disabled = isLocked;
  $("event-form").querySelectorAll("input, select, button").forEach((el) => (el.disabled = isLocked));
  $("today-ach-form").querySelectorAll("input, button").forEach((el) => (el.disabled = isLocked));
  const ids = [
    "day-title", "energy", "mood", "sleep-start", "wake-time", "sleep-hours",
    "calories", "wnisze-status", "wnisze-score", "krillion-status", "krillion-score",
    "school-status", "school-backlog", "learning-status", "evening-reflection",
    "tomorrow-priorities", "exemption-reason"
  ];
  ids.forEach((id) => ($(id).disabled = isLocked));
}

function collectDayForm() {
  return {
    user_id: currentUser.id,
    entry_date: selectedDate,
    day_title: strOrNull($("day-title").value),
    energy: numOrNull($("energy").value),
    mood: numOrNull($("mood").value),
    sleep_start: strOrNull($("sleep-start").value),
    wake_time: strOrNull($("wake-time").value),
    sleep_hours: numOrNull($("sleep-hours").value),
    calories: numOrNull($("calories").value),
    wnisze_status: $("wnisze-status").value,
    wnisze_score: numOrNull($("wnisze-score").value),
    krillion_status: $("krillion-status").value,
    krillion_score: numOrNull($("krillion-score").value),
    school_status: $("school-status").value,
    school_backlog_count: numOrNull($("school-backlog").value) ?? 0,
    learning_status: strOrNull($("learning-status").value),
    evening_reflection: strOrNull($("evening-reflection").value),
    tomorrow_priorities: strOrNull($("tomorrow-priorities").value),
    exemption_reason: strOrNull($("exemption-reason").value)
  };
}

function saveDraftLocal() {
  updateThresholdBadges();
  if (currentEntry?.is_locked) return;
  localStorage.setItem("draft_" + selectedDate, JSON.stringify(collectDayForm()));
  $("save-status").textContent = "Szkic lokalny (niezapisany w chmurze)";
}

async function saveDayToCloud(silent = false) {
  if (currentEntry?.is_locked) return false;
  const payload = collectDayForm();
  const { data, error } = await sb
    .from("daily_entries")
    .upsert(payload, { onConflict: "user_id,entry_date" })
    .select()
    .single();
  if (error) {
    toast("Błąd zapisu: " + error.message);
    return false;
  }
  currentEntry = data;
  localStorage.removeItem("draft_" + selectedDate);
  $("save-status").textContent = "Zapisano w chmurze ✓";
  if (!silent) toast("Dzień zapisany w chmurze");
  return true;
}

function recalcSleep() {
  const s = $("sleep-start").value;
  const w = $("wake-time").value;
  if (!s || !w) return;
  const [sh, sm] = s.split(":").map(Number);
  const [wh, wm] = w.split(":").map(Number);
  let diff = (wh * 60 + wm) - (sh * 60 + sm);
  if (diff < 0) diff += 24 * 60;
  $("sleep-hours").value = (diff / 60).toFixed(2);
  saveDraftLocal();
}

// === OSOBNE RUBRYKI NAUKI NA EKRANIE DZISIAJ ===
function renderTodayTracks(logs, isLocked) {
  const el = $("today-tracks-list");
  if (!allTracks.length) {
    el.innerHTML = `
      <div class="subcard">
        <p class="muted small" style="margin:0">Nie masz jeszcze dodanych rubryk przedmiotów. Kliknij <strong>„+ Zarządzaj przedmiotami”</strong> powyżej, żeby dodać np. Matematykę (Tydzień/Dzień), Angielski słówka (Licznik) czy TryHackMe.</p>
      </div>`;
    return;
  }

  const dis = isLocked ? "disabled" : "";
  el.innerHTML = allTracks.map((t) => {
    const prog = getTrackProgress(t);
    const logsForTrack = logs.filter((l) => l.track_id === t.id);
    const hasToday = logsForTrack.length > 0;
    const totalMinToday = logsForTrack.reduce((sum, l) => sum + (Number(l.minutes_spent) || 0), 0);

    const statusPill = hasToday
      ? `<span class="pill pill-ok">✓ Zrobione dziś${totalMinToday ? ` (${totalMinToday} min)` : ""}</span>`
      : `<span class="pill pill-idle">Brak wpisu dziś</span>`;

    const barHtml = prog.pct !== null
      ? `<div class="progress-track"><div class="progress-fill" style="width:${prog.pct}%"></div></div>`
      : "";

    let inputsHtml = "";
    if (t.track_type === "week_day") {
      inputsHtml = `
        <div class="grid-4 mt-sm">
          <input type="number" id="tp-${t.id}" value="${t.primary_value}" placeholder="Tydzień" ${dis} />
          <input type="number" id="ts-${t.id}" value="${t.secondary_value}" placeholder="Dzień (1-7)" ${dis} />
          <input type="number" id="tm-${t.id}" placeholder="Minuty" ${dis} />
          <input type="text" id="tg-${t.id}" placeholder="Ocena (opcj.)" ${dis} />
        </div>
        <div class="row mt-sm">
          <input type="text" id="tn-${t.id}" placeholder="Co przerobione / zadania / błędy..." ${dis} />
          <button type="button" class="btn secondary small" ${dis} onclick="advanceWeekDay('${t.id}')">+1 dzień</button>
          <button type="button" class="btn primary small" ${dis} onclick="logStudy('${t.id}', 'week_day')">Zapisz</button>
        </div>`;
    } else if (t.track_type === "counter") {
      inputsHtml = `
        <div class="grid-4 mt-sm">
          <input type="number" id="td-${t.id}" placeholder="+Nauczone dziś" ${dis} />
          <input type="number" id="ts-${t.id}" value="${t.secondary_value}" placeholder="Do nauczenia" ${dis} />
          <input type="number" id="tm-${t.id}" placeholder="Minuty" ${dis} />
          <input type="text" id="tg-${t.id}" placeholder="Ocena (opcj.)" ${dis} />
        </div>
        <div class="row mt-sm">
          <input type="text" id="tn-${t.id}" placeholder="Notatka / powtórki..." ${dis} />
          <button type="button" class="btn primary small" ${dis} onclick="logStudy('${t.id}', 'counter')">Zapisz</button>
        </div>`;
    } else {
      inputsHtml = `
        <div class="grid-3 mt-sm">
          <input type="number" id="tm-${t.id}" placeholder="Minuty nauki" ${dis} />
          <input type="text" id="tg-${t.id}" placeholder="Ocena (np. 4+, 5)" ${dis} />
          <input type="text" id="tn-${t.id}" placeholder="Co konkretnie zrobione?" ${dis} />
        </div>
        <div class="mt-sm" style="text-align:right">
          <button type="button" class="btn primary small" ${dis} onclick="logStudy('${t.id}', 'general')">Zapisz wpis</button>
        </div>`;
    }

    const logsHtml = logsForTrack.map((l) => {
      let detail = "";
      if (t.track_type === "week_day") detail = `Tydz. ${l.primary_after} / Dzień ${l.secondary_after}`;
      else if (t.track_type === "counter") detail = `${l.delta_value >= 0 ? "+" : ""}${l.delta_value ?? 0} (łącznie: ${l.primary_after})`;
      const parts = [
        detail,
        l.minutes_spent ? `${l.minutes_spent} min` : "",
        l.grade ? `ocena: ${l.grade}` : "",
        l.notes || ""
      ].filter(Boolean).join(" • ");
      const del = isLocked ? "" : `<button type="button" class="btn ghost small" onclick="deleteStudyLog('${l.id}')">✕</button>`;
      return `<div class="log-chip"><span>${esc(parts || "Zapisano wpis")}</span>${del}</div>`;
    }).join("");

    return `
      <div class="track-card ${hasToday ? "done-today" : ""}">
        <div class="card-header-row">
          <div>
            <strong>${esc(t.subject_name)}</strong> ${statusPill}
          </div>
          <span class="small muted">${esc(prog.label)}${prog.pct !== null ? ` <strong>(${prog.pct}%)</strong>` : ""}</span>
        </div>
        ${barHtml}
        ${logsHtml}
        ${inputsHtml}
      </div>`;
  }).join("");
}

window.advanceWeekDay = (id) => {
  const p = $("tp-" + id);
  const s = $("ts-" + id);
  let w = Number(p.value) || 1;
  let d = (Number(s.value) || 0) + 1;
  if (d > 7) { w += 1; d = 1; }
  p.value = w;
  s.value = d;
};

window.logStudy = async (trackId, type) => {
  const t = allTracks.find((x) => x.id === trackId);
  if (!t) return;
  let primaryAfter = t.primary_value;
  let secondaryAfter = t.secondary_value;
  let delta = 0;

  if (type === "week_day") {
    primaryAfter = Number($("tp-" + trackId).value) || 0;
    secondaryAfter = Number($("ts-" + trackId).value) || 0;
    delta = (primaryAfter - t.primary_value) * 7 + (secondaryAfter - t.secondary_value);
  } else if (type === "counter") {
    delta = Number($("td-" + trackId).value) || 0;
    primaryAfter = t.primary_value + delta;
    const rawSec = numOrNull($("ts-" + trackId).value);
    if (rawSec === null || rawSec === t.secondary_value) {
      secondaryAfter = Math.max(0, t.secondary_value - delta);
    } else {
      secondaryAfter = rawSec;
    }
  }

  const minutes = numOrNull($("tm-" + trackId)?.value);
  const grade = strOrNull($("tg-" + trackId)?.value);
  const notes = strOrNull($("tn-" + trackId)?.value);

  const { error: logErr } = await sb.from("study_logs").insert({
    user_id: currentUser.id,
    entry_date: selectedDate,
    track_id: trackId,
    primary_after: primaryAfter,
    secondary_after: secondaryAfter,
    delta_value: delta,
    minutes_spent: minutes,
    grade,
    notes
  });
  if (logErr) return toast("Błąd zapisu postępu: " + logErr.message);

  if (type !== "general") {
    await sb.from("study_tracks").update({
      primary_value: primaryAfter,
      secondary_value: secondaryAfter
    }).eq("id", trackId);
  }

  toast(`Zapisano postęp: ${t.subject_name}`);
  await loadMeta();
  await loadDay(selectedDate);
};

window.deleteStudyLog = async (id) => {
  const { error } = await sb.from("study_logs").delete().eq("id", id);
  if (error) return toast("Błąd usuwania: " + error.message);
  toast("Usunięto wpis (stan licznika możesz skorygować w zakładce Przedmioty)");
  await loadDay(selectedDate);
};

// === OSIĄGNIĘCIA Z GIER NA DZISIAJ ===
function renderTodayAchievements(achs, isLocked) {
  const el = $("today-ach-list");
  if (!achs.length) {
    el.innerHTML = `<p class="muted small">Brak dodanych osiągnięć/wyników na ten dzień.</p>`;
    return;
  }
  el.innerHTML = achs.map((a) => `
    <div class="event-item mt-sm">
      <div>
        <span class="tag tag-game">${esc(a.game_name)}</span>
        <strong>${esc(a.title)}</strong>
      </div>
      ${isLocked ? "" : `<button type="button" class="btn ghost small" onclick="deleteAchievement('${a.id}')">✕</button>`}
    </div>`).join("");
}

window.deleteAchievement = async (id) => {
  const { error } = await sb.from("game_achievements").delete().eq("id", id);
  if (error) return toast("Błąd usuwania: " + error.message);
  await loadDay(selectedDate);
};

// === ZDARZENIA DNIA ===
function renderEvents(events, isLocked) {
  const el = $("events-list");
  if (!events.length) {
    el.innerHTML = `<p class="muted small">Brak zapisanych zdarzeń dla tego dnia.</p>`;
    return;
  }
  el.innerHTML = events.map((ev) => {
    const rc = ev.root_cause ? ` <span class="muted small">[Przyczyna: ${esc(ROOT_CAUSE_LABELS[ev.root_cause] || ev.root_cause)}]</span>` : "";
    const delBtn = isLocked ? "" : `<button type="button" class="btn ghost small" onclick="deleteEvent('${ev.id}')">✕</button>`;
    return `
      <div class="event-item">
        <div>
          <span class="tag tag-${ev.category}">${CATEGORY_LABELS[ev.category] || ev.category}</span>
          <span>${esc(ev.content)}</span>${rc}
        </div>
        ${delBtn}
      </div>`;
  }).join("");
}

window.deleteEvent = async (id) => {
  const { error } = await sb.from("day_events").delete().eq("id", id);
  if (error) return toast("Błąd usuwania: " + error.message);
  await loadDay(selectedDate);
};

// === NAWYKI DNIA ===
function renderTodayHabits(dateStr, logs, isLocked) {
  const dow = getIsoWeekday(dateStr);
  const due = allHabits.filter((h) => h.is_active && h.active_from <= dateStr && (h.schedule_days || []).includes(dow));
  const map = Object.fromEntries(logs.map((l) => [l.habit_id, l.completed]));
  const el = $("today-habits-list");

  if (!due.length) {
    el.innerHTML = `<p class="muted small">Brak zdefiniowanych nawyków na ten dzień. Dodaj je w zakładce Ustawienia.</p>`;
    return;
  }
  el.innerHTML = due.map((h) => {
    const checked = Boolean(map[h.id]);
    return `
      <label class="habit-toggle ${checked ? "checked" : ""}">
        <input type="checkbox" ${checked ? "checked" : ""} ${isLocked ? "disabled" : ""} onchange="toggleHabit('${h.id}', this.checked)" />
        <span>${esc(h.name)}</span>
      </label>`;
  }).join("");
}

window.toggleHabit = async (habitId, completed) => {
  const { error } = await sb.from("habit_logs").upsert(
    { user_id: currentUser.id, entry_date: selectedDate, habit_id: habitId, completed },
    { onConflict: "user_id,entry_date,habit_id" }
  );
  if (error) return toast("Błąd nawyku: " + error.message);
  await loadDay(selectedDate);
};

// === KARY ===
function renderPenaltiesBanner() {
  const el = $("penalties-banner");
  if (!activePenalties.length) {
    el.classList.add("hidden");
    return;
  }
  el.classList.remove("hidden");
  el.innerHTML = `<strong>⚠️ AKTYWNY DŁUG KARNY (do czasu wykonania ocena dnia max 5/10):</strong>` +
    activePenalties.map((p) => `
      <div class="row mt-sm" style="justify-content:space-between;flex-wrap:wrap">
        <div>
          <strong>Poziom ${p.level}</strong> (termin: ${p.due_date})${p.blocks_games ? " • <strong>ZAKAZ GIER (w tym Wnisze/Krillion)</strong>" : ""}<br/>
          Zadanie: ${esc(p.task_description)} <span class="muted small">(Powód: ${esc(p.reason)})</span>
        </div>
        <button class="btn small secondary" onclick="completePenalty('${p.id}')">✓ Oznacz jako wykonaną</button>
      </div>`).join("");
}

window.completePenalty = async (id) => {
  const { error } = await sb.from("penalties").update({
    status: "completed",
    completed_date: selectedDate
  }).eq("id", id);
  if (error) return toast("Błąd: " + error.message);
  toast("Kara oznaczona jako wykonana — opisz konkret w refleksji/zdarzeniach!");
  await loadMeta();
};

// === PAKIET DLA MENTORA I IMPORT JSON ===
async function copyMentorPacket() {
  if (!currentEntry?.is_locked) {
    const ok = await saveDayToCloud(true);
    if (!ok) return;
  }

  const from7 = addDays(selectedDate, -7);
  const [recentRes, eventsRes, studyRes, achRes, habitsRes, penRes] = await Promise.all([
    sb.from("daily_entries").select("*").gte("entry_date", from7).lte("entry_date", selectedDate).order("entry_date"),
    sb.from("day_events").select("*").eq("entry_date", selectedDate).order("logged_at"),
    sb.from("study_logs").select("*").eq("entry_date", selectedDate),
    sb.from("game_achievements").select("*").eq("entry_date", selectedDate),
    sb.from("habit_logs").select("*, habit_definitions(name)").eq("entry_date", selectedDate),
    sb.from("penalties").select("*").or(`status.eq.active,completed_date.eq.${selectedDate}`)
  ]);

  const recent = recentRes.data || [];
  const today = recent.find((r) => r.entry_date === selectedDate) || currentEntry;
  const prevDays = recent.filter((r) => r.entry_date < selectedDate);
  const yest = recent.find((r) => r.entry_date === addDays(selectedDate, -1));

  let ghostDays = [];
  if (prevDays.length > 0) {
    const firstRecent = prevDays[0].entry_date;
    const existingSet = new Set(recent.map((r) => r.entry_date));
    let cursor = firstRecent;
    while (cursor < selectedDate) {
      if (!existingSet.has(cursor)) ghostDays.push(cursor);
      cursor = addDays(cursor, 1);
    }
  }

  const sleepOk = today.sleep_hours !== null ? (Number(today.sleep_hours) >= 8 ? "ZALICZONE" : "ZAWALONE") : "BRAK DANYCH";
  const calOk = today.calories !== null ? (Number(today.calories) < 2600 ? "ZALICZONE" : "PRZEKROCZONE") : "BRAK DANYCH";

  // Zestawienie wszystkich aktywnych rubryk nauki (widać od razu co ruszono, a co pominięto)
  const logsByTrack = {};
  (studyRes.data || []).forEach((l) => {
    (logsByTrack[l.track_id] ||= []).push(l);
  });

  const studyLines = allTracks.length
    ? allTracks.map((t) => {
        const prog = getTrackProgress(t);
        const pctTxt = prog.pct !== null ? ` (${prog.pct}%)` : "";
        const tLogs = logsByTrack[t.id] || [];
        if (!tLogs.length) {
          return `- ${t.subject_name} [${prog.label}${pctTxt}] -> DZIŚ: BRAK WPISU`;
        }
        const detail = tLogs.map((l) => {
          const parts = [
            t.track_type === "counter" ? `zmiana: ${l.delta_value >= 0 ? "+" : ""}${l.delta_value}` : "",
            l.minutes_spent ? `${l.minutes_spent} min` : "",
            l.grade ? `ocena: ${l.grade}` : "",
            l.notes ? `notatka: ${l.notes}` : ""
          ].filter(Boolean).join(", ");
          return parts || "zalogowano postęp";
        }).join(" | ");
        return `- ${t.subject_name} [${prog.label}${pctTxt}] -> DZIŚ: ${detail}`;
      })
    : ["- (brak zdefiniowanych rubryk nauki)"];

  const lines = [
    `=== RAPORT DNIA: ${selectedDate} ===`,
    `Tytuł dnia: ${today.day_title || "(brak)"}`,
    today.exemption_reason ? `⚠️ DEKLAROWANA SIŁA WYŻSZA: ${today.exemption_reason}` : "",
    ``,
    `[OBIETNICE Z WCZORAJ NA DZIŚ]`,
    yest?.tomorrow_priorities || "(brak zadeklarowanych priorytetów dzień wcześniej)",
    ``,
    `[PARAMETRY I NAWYKI]`,
    `- Energia: ${today.energy ?? "?"}/5 | Nastrój: ${today.mood ?? "?"}/5`,
    `- Sen (noc przed tym dniem): ${today.sleep_hours ?? "?"} h (${today.sleep_start?.slice(0, 5) || "?"}–${today.wake_time?.slice(0, 5) || "?"}) -> próg 8 h: ${sleepOk}`,
    `- Kalorie: ${today.calories ?? "?"} kcal -> próg poniżej 2600: ${calOk}`,
    ...(habitsRes.data || []).map((h) => `- Nawyk "${h.habit_definitions?.name}": ${h.completed ? "TAK" : "NIE"}`),
    ``,
    `[RUBRYKI NAUKI I POSTĘP]`,
    `- Szkoła: ${today.school_status} | Zaległości: ${today.school_backlog_count} | Ogólny plan nauki: ${today.learning_status || "brak"}`,
    ...studyLines,
    ``,
    `[GRY I DZIENNE RUNDY]`,
    `- Wnisze: ${ROUND_STATUS_LABELS[today.wnisze_status]} (${today.wnisze_score ?? "-"} pkt)`,
    `- Krillion: ${ROUND_STATUS_LABELS[today.krillion_status]} (${today.krillion_score ?? "-"} pkt)`,
    ...(achRes.data || []).map((a) => `- Wynik/Osiągnięcie [${a.game_name}]: ${a.title}`),
    ``,
    `[ZDARZENIA I DECYZJE DNIA (UZUPEŁNIANE WIECZOREM)]`,
    ...(eventsRes.data?.length
      ? eventsRes.data.map((e) => {
          const rc = e.root_cause ? ` [Przyczyna: ${ROOT_CAUSE_LABELS[e.root_cause]}]` : "";
          return `- [${CATEGORY_LABELS[e.category]}] ${e.content}${rc}`;
        })
      : ["- (brak wpisów)"]),
    ``,
    `[REFLEKSJA WIECZORNA]`,
    today.evening_reflection || "(brak)",
    ``,
    `[PRIORYTETY NA JUTRO]`,
    today.tomorrow_priorities || "(brak)",
    ``,
    `[AKTYWNE / ROZLICZANE DZIŚ KARY]`,
    ...(penRes.data?.length
      ? penRes.data.map((p) => `- ID:${p.id} | Poziom ${p.level} | Status: ${p.status} | Termin: ${p.due_date} | Zakaz gier: ${p.blocks_games ? "TAK" : "NIE"} | Zadanie: ${p.task_description}`)
      : ["- Brak aktywnych kar"]),
    ``,
    `[KONTEKST OSTATNICH DNI]`,
    ...(prevDays.slice(-4).map((d) => `- ${d.entry_date}: ocena ${d.mentor_score ?? "?"}/10, sen ${d.sleep_hours ?? "?"}h, kcal ${d.calories ?? "?"}, nauka ${d.learning_status || "?"}, tytuł: ${d.day_title || "-"}`)),
    ghostDays.length ? `🚨 DNI WIDMO (BRAK WPISU BEZ SIŁY WYŻSZEJ): ${ghostDays.join(", ")}` : "",
    ``,
    `Oceń ten dzień w trybie ZERO LITOŚCI. Uwaga: dziennik uzupełniam głównie wieczorem — NIE karz mnie za godzinę wpisywania, rozliczaj mnie za twardy postęp w rubrykach nauki, nawyki, decyzje i realizację priorytetów z wczoraj. Na samym końcu dodaj zamknięty blok JSON dokładnie w takim formacie:`,
    `\`\`\`json`,
    `{`,
    `  "mentor_score": 6,`,
    `  "mentor_pros": "Konkretne plusy",`,
    `  "mentor_cons": "Konkretne błędy i wymówki",`,
    `  "mentor_verdict": "Jeden twardy rozkaz / korekta na jutro",`,
    `  "resolve_penalties": [],`,
    `  "new_penalty": null`,
    `}`,
    `\`\`\``,
    `(Jeśli nakładasz karę, zamiast null użyj: {"level": 1, "due_date": "${addDays(selectedDate, 1)}", "reason": "...", "task_description": "...", "blocks_games": false}. Dla Poziomu 2 i 3 blocks_games = true.)`
  ].filter((x) => x !== undefined).join("\n");

  await navigator.clipboard.writeText(lines);
  toast("Pakiet dnia skopiowany! Wklej go w czacie z Mentorem.");
}

async function importMentorJson() {
  const raw = $("mentor-json-input").value.trim();
  if (!raw) return toast("Wklej najpierw JSON od Mentora.");

  const match = raw.match(/\{[\s\S]*\}/);
  if (!match) return toast("Nie znaleziono poprawnego obiektu JSON.");

  let parsed;
  try {
    parsed = JSON.parse(match[0]);
  } catch (e) {
    return toast("Błędny format JSON: " + e.message);
  }

  if (!parsed.mentor_score || parsed.mentor_score < 1 || parsed.mentor_score > 10) {
    return toast("JSON musi zawierać mentor_score w skali 1–10.");
  }

  if (!confirm(`Zapisać ocenę ${parsed.mentor_score}/10 i TRWALE ZAMKNĄĆ dzień ${selectedDate}?`)) return;

  const basePayload = collectDayForm();
  const finalPayload = {
    ...basePayload,
    mentor_score: Number(parsed.mentor_score),
    mentor_pros: parsed.mentor_pros || "",
    mentor_cons: parsed.mentor_cons || "",
    mentor_verdict: parsed.mentor_verdict || "",
    is_locked: true
  };

  const { error } = await sb
    .from("daily_entries")
    .upsert(finalPayload, { onConflict: "user_id,entry_date" });
  if (error) return toast("Błąd zapisu werdyktu: " + error.message);

  if (Array.isArray(parsed.resolve_penalties)) {
    for (const rp of parsed.resolve_penalties) {
      if (rp.id && rp.status) {
        await sb.from("penalties").update({
          status: rp.status,
          completed_date: rp.status === "completed" ? selectedDate : null
        }).eq("id", rp.id);
      }
    }
  }

  if (parsed.new_penalty && parsed.new_penalty.task_description) {
    const np = parsed.new_penalty;
    await sb.from("penalties").insert({
      user_id: currentUser.id,
      assigned_date: selectedDate,
      due_date: np.due_date || addDays(selectedDate, 1),
      level: Number(np.level) || 1,
      reason: np.reason || "Naruszenie zasad",
      task_description: np.task_description,
      blocks_games: Boolean(np.blocks_games),
      status: "active"
    });
  }

  localStorage.removeItem("draft_" + selectedDate);
  $("mentor-json-input").value = "";
  toast("Werdykt zapisany. Dzień zamknięty na kłódkę 🔒");
  await loadMeta();
  await loadDay(selectedDate);
}

function renderMentorPreview(entry) {
  const el = $("mentor-result-preview");
  if (!entry?.mentor_score) {
    el.classList.add("hidden");
    return;
  }
  const cls = entry.mentor_score >= 7 ? "score-high" : entry.mentor_score >= 5 ? "score-mid" : "score-low";
  el.classList.remove("hidden");
  el.innerHTML = `
    <div class="card-header-row">
      <strong>Werdykt Mentora</strong>
      <span class="score-badge ${cls}">${entry.mentor_score} / 10</span>
    </div>
    <p class="mt-sm"><strong>Plusy:</strong> ${esc(entry.mentor_pros)}</p>
    <p><strong>Do poprawy:</strong> ${esc(entry.mentor_cons)}</p>
    <p><strong>Rozkaz / Korekta:</strong> ${esc(entry.mentor_verdict)}</p>`;
}

// === ZARZĄDZANIE PRZEDMIOTAMI I HALL OF FAME ===
function renderTracksManage() {
  const el = $("tracks-manage-list");
  if (!allTracksIncludingInactive.length) {
    el.innerHTML = `<p class="muted small">Brak dodanych przedmiotów.</p>`;
    return;
  }
  el.innerHTML = allTracksIncludingInactive.map((t) => {
    const prog = getTrackProgress(t);
    return `
      <div class="subcard mt-sm">
        <div class="card-header-row">
          <div>
            <strong>${esc(t.subject_name)}</strong>
            ${t.is_active ? "" : '<span class="pill pill-idle">Wyłączony</span>'}
          </div>
          <span class="small muted">${esc(prog.label)}${prog.pct !== null ? ` (${prog.pct}%)` : ""}</span>
        </div>
        ${prog.pct !== null ? `<div class="progress-track"><div class="progress-fill" style="width:${prog.pct}%"></div></div>` : ""}
        <div class="grid-4 mt-sm">
          <input type="number" id="mp-${t.id}" value="${t.primary_value}" placeholder="Tydzień / Nauczone" />
          <input type="number" id="ms-${t.id}" value="${t.secondary_value}" placeholder="Dzień / Do nauczenia" />
          <input type="number" id="mt-${t.id}" value="${t.target_value ?? ""}" placeholder="Cel końcowy" />
          <div class="row">
            <button type="button" class="btn secondary small" onclick="updateTrackManual('${t.id}')">Popraw</button>
            <button type="button" class="btn ghost small" onclick="toggleTrackActive('${t.id}', ${!t.is_active})">${t.is_active ? "Wyłącz" : "Włącz"}</button>
          </div>
        </div>
      </div>`;
  }).join("");
}

window.updateTrackManual = async (id) => {
  const { error } = await sb.from("study_tracks").update({
    primary_value: Number($("mp-" + id).value) || 0,
    secondary_value: Number($("ms-" + id).value) || 0,
    target_value: numOrNull($("mt-" + id).value)
  }).eq("id", id);
  if (error) return toast("Błąd aktualizacji: " + error.message);
  toast("Stan przedmiotu zaktualizowany!");
  await loadMeta();
  await loadDay(selectedDate);
};

window.toggleTrackActive = async (id, nextState) => {
  await sb.from("study_tracks").update({ is_active: nextState }).eq("id", id);
  await loadMeta();
  await loadDay(selectedDate);
};

async function loadAchievements() {
  const { data } = await sb.from("game_achievements").select("*").order("entry_date", { ascending: false }).limit(80);
  const el = $("achievements-list");
  if (!data?.length) {
    el.innerHTML = `<p class="muted small">Brak zapisanych osiągnięć z gier.</p>`;
    return;
  }
  el.innerHTML = data.map((a) => `
    <div class="event-item mt-sm">
      <div>
        <span class="muted small">${a.entry_date}</span>
        <span class="tag tag-game">${esc(a.game_name)}</span>
        <strong>${esc(a.title)}</strong>
      </div>
    </div>`).join("");
}

// === PAMIĘTNIK (KSIĘGA 2027) ===
async function loadDiary() {
  const ym = $("diary-month-filter").value || selectedDate.slice(0, 7);
  const start = ym + "-01";
  const [y, m] = ym.split("-").map(Number);
  const end = formatDateLocal(new Date(y, m, 0));

  const [entriesRes, eventsRes, studyRes, achRes] = await Promise.all([
    sb.from("daily_entries").select("*").gte("entry_date", start).lte("entry_date", end).order("entry_date", { ascending: false }),
    sb.from("day_events").select("*").gte("entry_date", start).lte("entry_date", end).order("logged_at"),
    sb.from("study_logs").select("*, study_tracks(subject_name, track_type)").gte("entry_date", start).lte("entry_date", end).order("created_at"),
    sb.from("game_achievements").select("*").gte("entry_date", start).lte("entry_date", end).order("created_at")
  ]);

  const entries = entriesRes.data || [];
  const evByDate = {};
  (eventsRes.data || []).forEach((ev) => (evByDate[ev.entry_date] ||= []).push(ev));
  const studyByDate = {};
  (studyRes.data || []).forEach((s) => (studyByDate[s.entry_date] ||= []).push(s));
  const achByDate = {};
  (achRes.data || []).forEach((a) => (achByDate[a.entry_date] ||= []).push(a));

  window._lastDiaryData = { ym, entries, evByDate, studyByDate, achByDate };
  const el = $("diary-entries-list");
  if (!entries.length) {
    el.innerHTML = `<p class="muted">Brak zapisanych dni w wybranym miesiącu.</p>`;
    return;
  }

  el.innerHTML = entries.map((d) => {
    const evs = evByDate[d.entry_date] || [];
    const st = studyByDate[d.entry_date] || [];
    const ach = achByDate[d.entry_date] || [];
    const cls = !d.mentor_score ? "" : d.mentor_score >= 7 ? "score-high" : d.mentor_score >= 5 ? "score-mid" : "score-low";
    return `
      <article class="diary-page">
        <div class="card-header-row">
          <div>
            <strong>${d.entry_date}</strong> — ${esc(d.day_title || "(bez tytułu)")}
          </div>
          <div>
            ${d.mentor_score ? `<span class="score-badge ${cls}">${d.mentor_score}/10</span>` : `<span class="muted small">Bez oceny</span>`}
          </div>
        </div>
        <div class="muted small mt-sm">
          Energia: ${d.energy ?? "-"}/5 • Nastrój: ${d.mood ?? "-"}/5 • Sen: ${d.sleep_hours ?? "-"} h • Kalorie: ${d.calories ?? "-"} kcal • Wnisze: ${d.wnisze_score ?? ROUND_STATUS_LABELS[d.wnisze_status]} • Krillion: ${d.krillion_score ?? ROUND_STATUS_LABELS[d.krillion_status]}
        </div>
        ${st.length ? `
          <div class="mt-sm small">
            <strong>Postęp nauki:</strong>
            <ul style="margin:4px 0 0 18px;padding:0">${st.map((s) => {
              const name = s.study_tracks?.subject_name || "Przedmiot";
              const stage = s.study_tracks?.track_type === "week_day"
                ? `Tydz. ${s.primary_after}/Dzień ${s.secondary_after}`
                : s.study_tracks?.track_type === "counter"
                  ? `+${s.delta_value ?? 0} (łącznie: ${s.primary_after})`
                  : "";
              const info = [stage, s.minutes_spent ? `${s.minutes_spent} min` : "", s.grade ? `ocena: ${s.grade}` : "", s.notes || ""].filter(Boolean).join(" • ");
              return `<li><strong>${esc(name)}:</strong> ${esc(info)}</li>`;
            }).join("")}</ul>
          </div>` : ""}
        ${ach.length ? `
          <div class="mt-sm small">
            <strong>Gry:</strong> ${ach.map((a) => `[${esc(a.game_name)}] ${esc(a.title)}`).join(" • ")}
          </div>` : ""}
        ${evs.length ? `<ul class="mt-sm small" style="margin-left:18px;padding:0">${evs.map((e) => `<li><strong>[${CATEGORY_LABELS[e.category]}]</strong> ${esc(e.content)}</li>`).join("")}</ul>` : ""}
        ${d.evening_reflection ? `<p class="mt-sm">${esc(d.evening_reflection)}</p>` : ""}
        ${d.mentor_verdict ? `
          <div class="mentor-box">
            <strong>Werdykt Mentora:</strong> ${esc(d.mentor_verdict)}<br/>
            <span class="small"><strong>+:</strong> ${esc(d.mentor_pros)} | <strong>-:</strong> ${esc(d.mentor_cons)}</span>
          </div>` : ""}
      </article>`;
  }).join("");
}

function exportDiaryMarkdown() {
  const d = window._lastDiaryData;
  if (!d?.entries?.length) return toast("Brak wpisów do eksportu.");
  const md = [`# Kronika ${d.ym}\n`];
  [...d.entries].reverse().forEach((e) => {
    md.push(`## ${e.entry_date} — ${e.day_title || "Bez tytułu"} (Ocena: ${e.mentor_score ?? "-"}/10)`);
    md.push(`- Energia: ${e.energy ?? "-"}/5 | Nastrój: ${e.mood ?? "-"}/5 | Sen: ${e.sleep_hours ?? "-"} h | Kalorie: ${e.calories ?? "-"} kcal`);
    md.push(`- Wnisze: ${e.wnisze_score ?? e.wnisze_status} | Krillion: ${e.krillion_score ?? e.krillion_status}`);
    const st = d.studyByDate[e.entry_date] || [];
    if (st.length) {
      md.push(`\n**Nauka:**`);
      st.forEach((s) => md.push(`- ${s.study_tracks?.subject_name}: ${s.primary_after ?? "-"}/${s.secondary_after ?? "-"} (${s.minutes_spent ?? 0} min) ${s.notes || ""}`));
    }
    const ach = d.achByDate[e.entry_date] || [];
    if (ach.length) {
      md.push(`\n**Gry:**`);
      ach.forEach((a) => md.push(`- [${a.game_name}] ${a.title}`));
    }
    const evs = d.evByDate[e.entry_date] || [];
    if (evs.length) {
      md.push(`\n**Zdarzenia:**`);
      evs.forEach((ev) => md.push(`- **[${CATEGORY_LABELS[ev.category]}]** ${ev.content}`));
    }
    if (e.evening_reflection) md.push(`\n${e.evening_reflection}`);
    if (e.mentor_verdict) md.push(`\n> **Mentor (${e.mentor_score}/10):** ${e.mentor_verdict}\n> **+:** ${e.mentor_pros} | **-:** ${e.mentor_cons}`);
    md.push("\n---\n");
  });
  downloadText(`kronika-${d.ym}.md`, md.join("\n"));
}

// === STATYSTYKI, POSTĘP NAUKI I PODSUMOWANIA ===
async function loadStats() {
  const year = $("heatmap-year").value;
  const start = `${year}-01-01`;
  const end = `${year}-12-31`;

  const [eRes, failRes, studyRes, revRes] = await Promise.all([
    sb.from("daily_entries").select("*").gte("entry_date", start).lte("entry_date", end),
    sb.from("day_events").select("root_cause").eq("category", "fail").gte("entry_date", start).lte("entry_date", end),
    sb.from("study_logs").select("track_id, minutes_spent").gte("entry_date", start).lte("entry_date", end),
    sb.from("period_reviews").select("*").order("start_date", { ascending: false })
  ]);

  const rows = eRes.data || [];
  const scored = rows.filter((r) => r.mentor_score !== null);
  const avg = (arr) => arr.length ? (arr.reduce((a, b) => a + Number(b), 0) / arr.length).toFixed(2) : "—";

  const avgScore = avg(scored.map((r) => r.mentor_score));
  const avgSleep = avg(rows.filter((r) => r.sleep_hours !== null).map((r) => r.sleep_hours));
  const avgWnisze = avg(rows.filter((r) => r.wnisze_status === "played" && r.wnisze_score !== null).map((r) => r.wnisze_score));
  const avgKrillion = avg(rows.filter((r) => r.krillion_status === "played" && r.krillion_score !== null).map((r) => r.krillion_score));
  const totalStudyHrs = ((studyRes.data || []).reduce((s, l) => s + (Number(l.minutes_spent) || 0), 0) / 60).toFixed(1);

  $("stats-kpi-grid").innerHTML = `
    <div class="kpi-box"><div class="muted small">Zapisane dni</div><div class="kpi-val">${rows.length}</div></div>
    <div class="kpi-box"><div class="muted small">Średnia Mentora</div><div class="kpi-val">${avgScore}</div></div>
    <div class="kpi-box"><div class="muted small">Średni sen</div><div class="kpi-val">${avgSleep} h</div></div>
    <div class="kpi-box"><div class="muted small">Nauka (${year})</div><div class="kpi-val">${totalStudyHrs} h</div></div>
    <div class="kpi-box"><div class="muted small">Śr. Wnisze</div><div class="kpi-val">${avgWnisze}</div></div>
    <div class="kpi-box"><div class="muted small">Śr. Krillion</div><div class="kpi-val">${avgKrillion}</div></div>`;

  // Postęp przedmiotów
  const minsByTrack = {};
  (studyRes.data || []).forEach((l) => {
    minsByTrack[l.track_id] = (minsByTrack[l.track_id] || 0) + (Number(l.minutes_spent) || 0);
  });
  const stEl = $("stats-tracks-progress");
  if (!allTracks.length) {
    stEl.innerHTML = `<p class="muted small">Dodaj przedmioty w zakładce Przedmioty i Gry, żeby widzieć tu paski postępu.</p>`;
  } else {
    stEl.innerHTML = allTracks.map((t) => {
      const prog = getTrackProgress(t);
      const hrs = ((minsByTrack[t.id] || 0) / 60).toFixed(1);
      return `
        <div class="subcard mt-sm">
          <div class="card-header-row small">
            <strong>${esc(t.subject_name)}</strong>
            <span>${esc(prog.label)}${prog.pct !== null ? ` <strong>(${prog.pct}%)</strong>` : ""} • ${hrs} h w ${year}</span>
          </div>
          ${prog.pct !== null ? `<div class="progress-track"><div class="progress-fill" style="width:${prog.pct}%"></div></div>` : ""}
        </div>`;
    }).join("");
  }

  // Heatmapa roku
  const byDate = Object.fromEntries(rows.map((r) => [r.entry_date, r]));
  const cells = [];
  let dt = new Date(Number(year), 0, 1);
  while (dt.getFullYear() === Number(year)) {
    const ds = formatDateLocal(dt);
    const r = byDate[ds];
    let cls = "";
    if (r?.mentor_score >= 9) cls = "hm-great";
    else if (r?.mentor_score >= 7) cls = "hm-ok";
    else if (r?.mentor_score >= 4) cls = "hm-mid";
    else if (r?.mentor_score) cls = "hm-low";
    cells.push(`<div class="hm-cell ${cls}" title="${ds}: ${r?.mentor_score ? r.mentor_score + "/10" : "brak oceny"}" onclick="jumpToDay('${ds}')"></div>`);
    dt.setDate(dt.getDate() + 1);
  }
  $("heatmap-grid").innerHTML = cells.join("");

  // Przyczyny wpadek
  const counts = {};
  (failRes.data || []).forEach((f) => {
    const k = f.root_cause || "other";
    counts[k] = (counts[k] || 0) + 1;
  });
  const totalFails = Object.values(counts).reduce((a, b) => a + b, 0);
  const rcEl = $("root-cause-bars");
  if (!totalFails) {
    rcEl.innerHTML = `<p class="muted small">Brak zarejestrowanych wpadek w tym roku.</p>`;
  } else {
    rcEl.innerHTML = Object.entries(counts)
      .sort((a, b) => b[1] - a[1])
      .map(([k, v]) => {
        const pct = Math.round((v / totalFails) * 100);
        return `
          <div class="bar-row">
            <div class="card-header-row small"><span>${ROOT_CAUSE_LABELS[k] || k}</span><span>${v} (${pct}%)</span></div>
            <div class="bar-track"><div class="bar-fill" style="width:${pct}%"></div></div>
          </div>`;
      }).join("");
  }

  // Lista podsumowań
  const revs = revRes.data || [];
  $("reviews-list").innerHTML = revs.length
    ? revs.map((r) => `
      <div class="subcard mt-sm">
        <div class="card-header-row">
          <strong>${r.period_key} (${r.period_type})</strong>
          <span class="muted small">${r.start_date} – ${r.end_date} | Śr: ${r.avg_mentor_score ?? "-"}</span>
        </div>
        ${r.mentor_review ? `<p class="mt-sm small" style="white-space:pre-line">${esc(r.mentor_review)}</p>` : ""}
        ${r.next_goals ? `<p class="small"><strong>Cele dalej:</strong> ${esc(r.next_goals)}</p>` : ""}
      </div>`).join("")
    : `<p class="muted small">Brak zapisanych podsumowań okresowych.</p>`;
}

window.jumpToDay = async (ds) => {
  switchTab("today");
  await loadDay(ds);
};

async function copyPeriodForMentor() {
  const type = $("review-type").value;
  const key = $("review-key").value.trim() || "OKRES";
  const start = $("review-start").value;
  const end = $("review-end").value;
  if (!start || !end) return toast("Podaj daty Od i Do.");

  const [entriesRes, failsRes, penRes, subRevRes, studyRes] = await Promise.all([
    sb.from("daily_entries").select("*").gte("entry_date", start).lte("entry_date", end).order("entry_date"),
    sb.from("day_events").select("entry_date, root_cause, content").eq("category", "fail").gte("entry_date", start).lte("entry_date", end),
    sb.from("penalties").select("*").gte("assigned_date", start).lte("assigned_date", end),
    sb.from("period_reviews").select("*").gte("start_date", start).lte("end_date", end).order("start_date"),
    sb.from("study_logs").select("*, study_tracks(subject_name)").gte("entry_date", start).lte("entry_date", end)
  ]);

  const rows = entriesRes.data || [];
  const scored = rows.filter((r) => r.mentor_score !== null);
  const avgScore = scored.length ? (scored.reduce((a, b) => a + b.mentor_score, 0) / scored.length).toFixed(2) : "-";
  const sleepOk = rows.filter((r) => r.sleep_hours >= 8).length;
  const calOk = rows.filter((r) => r.calories !== null && r.calories < 2600).length;

  const minsPerSubject = {};
  (studyRes.data || []).forEach((s) => {
    const n = s.study_tracks?.subject_name || "Inne";
    minsPerSubject[n] = (minsPerSubject[n] || 0) + (Number(s.minutes_spent) || 0);
  });

  const txt = [
    `=== PODSUMOWANIE OKRESU: ${key} (${type}: ${start} – ${end}) ===`,
    `Dni w bazie: ${rows.length} | Średnia ocena Mentora: ${avgScore}/10`,
    `Sen min. 8 h zaliczony: ${sleepOk}/${rows.length} dni | Kalorie poniżej 2600: ${calOk}/${rows.length} dni`,
    `Liczba nałożonych kar: ${(penRes.data || []).length}`,
    ``,
    `[POSTĘP I CZAS NAUKI W OKRESIE]`,
    ...allTracks.map((t) => `- ${t.subject_name}: ${getTrackProgress(t).label} | czas w okresie: ${((minsPerSubject[t.subject_name] || 0) / 60).toFixed(1)} h`),
    ``,
    `[PODSUMOWANIA NIŻSZEGO POZIOMU W TYM OKRESIE]`,
    ...(subRevRes.data?.length
      ? subRevRes.data.map((r) => `- ${r.period_key}: śr ${r.avg_mentor_score ?? "-"} | ${r.mentor_review || ""}`)
      : ["- (brak — oprzyj się na dniach poniżej)"]),
    ``,
    `[DNI W OKRESIE]`,
    ...rows.map((d) => `- ${d.entry_date}: ${d.mentor_score ?? "?"}/10 | sen ${d.sleep_hours ?? "?"}h | kcal ${d.calories ?? "?"} | Wnisze ${d.wnisze_score ?? d.wnisze_status} | Krillion ${d.krillion_score ?? d.krillion_status} | ${d.day_title || "-"}`),
    ``,
    `[WPADKI W OKRESIE]`,
    ...(failsRes.data || []).map((f) => `- ${f.entry_date} [${ROOT_CAUSE_LABELS[f.root_cause] || "inne"}]: ${f.content}`),
    ``,
    `Zrób bezlitosny audyt tego okresu: 1) Twardy bilans i główne schematy porażek, 2) Co realnie poszło do przodu, 3) 3 konkretne priorytety i korekty na kolejny okres.`
  ].join("\n");

  await navigator.clipboard.writeText(txt);
  toast("Pakiet okresu skopiowany dla Mentora!");
}

async function copyMonthHandover() {
  const [lastRevRes, penRes] = await Promise.all([
    sb.from("period_reviews").select("*").eq("period_type", "month").order("end_date", { ascending: false }).limit(1),
    sb.from("penalties").select("*").eq("status", "active")
  ]);

  const tracksTxt = allTracks.map((t) => `- ${t.subject_name}: ${getTrackProgress(t).label}`).join("\n");
  const penTxt = (penRes.data || []).map((p) => `- Poziom ${p.level} (termin ${p.due_date}): ${p.task_description}`).join("\n");
  const prevRev = lastRevRes.data?.[0];

  const txt = [
    `=== KONTRAKT MENTORA „ZERO LITOŚCI” — START NOWEGO MIESIĄCA ===`,
    `Jesteś moim bezlitosnym mentorem dziennika 2027. Zasady:`,
    `1. Skala 1–10 bez inflacji: 6 = standard bazowy, 7–8 = mocny dowóz, 9 = wybitny dzień, 10 = rzadkość. 1–3 = dzień przegrany.`,
    `2. Dziennik uzupełniam głównie wieczorem — NIE karz mnie za samą godzinę dodania notatek. Rozliczaj mnie z twardych liczb, zalogowanego postępu w rubrykach przedmiotów, nawyków i wczorajszych priorytetów.`,
    `3. Twarde progi: sen min. 8,0 h (noc poprzedzająca dzień), kalorie poniżej 2600 kcal, porządek w pokoju cały dzień.`,
    `4. Wyjątki (Siła Wyższa) wyłącznie za szpital, chorobę lub zdarzenie losowe poza moją kontrolą.`,
    `5. Kary: Poziom 1 (korekta celowana), Poziom 2 (recydywa / zawalona nauka / poniżej 5/10 -> zakaz rozrywki W TYM Wnisze i Krillion na 24 h), Poziom 3 (Twardy Reset). Dopóki mam aktywną karę, moja ocena dnia to max 5/10.`,
    `6. Na końcu każdej codziennej oceny zwracasz dokładny blok JSON pod import do aplikacji.`,
    ``,
    `[AKTUALNE RUBRYKI NAUKI]`,
    tracksTxt || "- (brak)",
    ``,
    `[AKTYWNE KARY PRZENIESIONE Z POPRZEDNIEGO MIESIĄCA]`,
    penTxt || "- Brak",
    ``,
    prevRev ? `[PODSUMOWANIE POPRZEDNIEGO MIESIĄCA (${prevRev.period_key})]\n${prevRev.mentor_review || ""}\nCele: ${prevRev.next_goals || ""}` : "",
    ``,
    `Potwierdź przyjęcie kontraktu krótko — zaraz wklejam pierwszy dzień tego miesiąca.`
  ].join("\n");

  await navigator.clipboard.writeText(txt);
  toast("Pakiet Startowy Miesiąca skopiowany!");
}

// === USTAWIENIA I BACKUP ===
function renderHabitsManage() {
  const el = $("habits-manage-list");
  if (!allHabits.length) {
    el.innerHTML = `<p class="muted small">Brak dodanych nawyków.</p>`;
    return;
  }
  const dayNames = { 1: "Pn", 2: "Wt", 3: "Śr", 4: "Cz", 5: "Pt", 6: "Sb", 7: "Nd" };
  el.innerHTML = allHabits.map((h) => `
    <div class="event-item mt-sm">
      <div>
        <strong>${esc(h.name)}</strong> ${h.is_active ? "" : '<span class="muted small">(nieaktywny)</span>'}
        <div class="muted small">Od: ${h.active_from} | Dni: ${(h.schedule_days || []).map((d) => dayNames[d]).join(", ")}</div>
      </div>
      <button class="btn ghost small" onclick="toggleHabitActive('${h.id}', ${!h.is_active})">${h.is_active ? "Wyłącz" : "Włącz"}</button>
    </div>`).join("");
}

window.toggleHabitActive = async (id, nextState) => {
  await sb.from("habit_definitions").update({ is_active: nextState }).eq("id", id);
  await loadMeta();
  await loadDay(selectedDate);
};

async function downloadFullBackup() {
  const tables = [
    "daily_entries", "day_events", "game_achievements", "habit_definitions",
    "habit_logs", "study_tracks", "study_logs", "penalties", "period_reviews"
  ];
  const dump = { exported_at: new Date().toISOString() };
  for (const t of tables) {
    const { data } = await sb.from(t).select("*");
    dump[t] = data || [];
  }
  downloadText(`kronika-backup-${getLogicalToday()}.json`, JSON.stringify(dump, null, 2));
  toast("Backup pobrany!");
}

function downloadText(filename, content) {
  const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}

// === PODPIĘCIE ZDARZEŃ ===
window.switchTab = (tab) => {
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.remove("active"));
  document.querySelectorAll(".nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  $("tab-" + tab).classList.add("active");
  if (tab === "study") loadAchievements();
  if (tab === "diary") loadDiary();
  if (tab === "stats") loadStats();
};

function bindEvents() {
  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $("auth-error").textContent = "";
    const { error } = await sb.auth.signInWithPassword({
      email: $("login-email").value.trim(),
      password: $("login-password").value
    });
    if (error) $("auth-error").textContent = "Błąd logowania: " + error.message;
  });

  $("btn-logout").addEventListener("click", () => sb.auth.signOut());

  document.querySelectorAll(".nav-btn").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  $("active-date-input").addEventListener("change", (e) => {
    if (e.target.value) loadDay(e.target.value);
  });

  $("event-category").addEventListener("change", (e) => {
    $("event-root-cause").classList.toggle("hidden", e.target.value !== "fail");
  });

  $("event-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const cat = $("event-category").value;
    const rc = cat === "fail" ? strOrNull($("event-root-cause").value) : null;
    const content = $("event-content").value.trim();
    if (!content) return;
    const { error } = await sb.from("day_events").insert({
      user_id: currentUser.id,
      entry_date: selectedDate,
      category: cat,
      root_cause: rc,
      content
    });
    if (error) return toast("Błąd: " + error.message);
    $("event-content").value = "";
    $("event-root-cause").value = "";
    await loadDay(selectedDate);
  });

  $("today-ach-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const { error } = await sb.from("game_achievements").insert({
      user_id: currentUser.id,
      entry_date: selectedDate,
      game_name: $("today-ach-game").value.trim(),
      title: $("today-ach-title").value.trim()
    });
    if (error) return toast("Błąd: " + error.message);
    $("today-ach-game").value = "";
    $("today-ach-title").value = "";
    toast("Dodano osiągnięcie / wynik z gry!");
    await loadDay(selectedDate);
  });

  [
    "day-title", "energy", "mood", "sleep-hours", "calories", "wnisze-status",
    "wnisze-score", "krillion-status", "krillion-score", "school-status",
    "school-backlog", "learning-status", "evening-reflection",
    "tomorrow-priorities", "exemption-reason"
  ].forEach((id) => $(id).addEventListener("input", saveDraftLocal));

  $("sleep-start").addEventListener("change", recalcSleep);
  $("wake-time").addEventListener("change", recalcSleep);

  $("btn-save-day").addEventListener("click", () => saveDayToCloud(false));
  $("btn-copy-mentor").addEventListener("click", copyMentorPacket);
  $("btn-import-mentor").addEventListener("click", importMentorJson);

  $("track-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const { error } = await sb.from("study_tracks").insert({
      user_id: currentUser.id,
      subject_name: $("track-name").value.trim(),
      track_type: $("track-type").value,
      primary_value: Number($("track-primary").value) || 0,
      secondary_value: Number($("track-secondary").value) || 0,
      target_value: numOrNull($("track-target").value),
      unit_label: strOrNull($("track-unit").value)
    });
    if (error) return toast("Błąd: " + error.message);
    e.target.reset();
    toast("Dodano rubrykę przedmiotu!");
    await loadMeta();
    await loadDay(selectedDate);
  });

  $("diary-month-filter").addEventListener("change", loadDiary);
  $("btn-export-md").addEventListener("click", exportDiaryMarkdown);
  $("btn-print-diary").addEventListener("click", () => window.print());

  $("heatmap-year").addEventListener("change", loadStats);
  $("btn-copy-period-mentor").addEventListener("click", copyPeriodForMentor);
  $("btn-copy-month-handover").addEventListener("click", copyMonthHandover);

  $("btn-save-review").addEventListener("click", async () => {
    const start = $("review-start").value;
    const end = $("review-end").value;
    const key = $("review-key").value.trim();
    if (!key || !start || !end) return toast("Uzupełnij klucz i daty okresu.");

    const { data: rows } = await sb.from("daily_entries").select("mentor_score").gte("entry_date", start).lte("entry_date", end);
    const scored = (rows || []).filter((r) => r.mentor_score !== null);
    const avg = scored.length ? Number((scored.reduce((a, b) => a + b.mentor_score, 0) / scored.length).toFixed(2)) : null;

    const { error } = await sb.from("period_reviews").upsert({
      user_id: currentUser.id,
      period_type: $("review-type").value,
      period_key: key,
      start_date: start,
      end_date: end,
      avg_mentor_score: avg,
      user_reflection: strOrNull($("review-user-reflection").value),
      mentor_review: strOrNull($("review-mentor-text").value),
      next_goals: strOrNull($("review-next-goals").value)
    }, { onConflict: "user_id,period_type,period_key" });

    if (error) return toast("Błąd zapisu: " + error.message);
    toast("Podsumowanie zapisane!");
    await loadStats();
  });

  $("habit-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const days = [...$("habit-days-container").querySelectorAll("input:checked")].map((i) => Number(i.value));
    if (!days.length) return toast("Zaznacz przynajmniej jeden dzień tygodnia.");
    const { error } = await sb.from("habit_definitions").insert({
      user_id: currentUser.id,
      name: $("habit-name").value.trim(),
      schedule_days: days,
      active_from: selectedDate
    });
    if (error) return toast("Błąd: " + error.message);
    $("habit-name").value = "";
    toast("Nawyk dodany!");
    await loadMeta();
    await loadDay(selectedDate);
  });

  $("btn-backup-json").addEventListener("click", downloadFullBackup);
}

init();
