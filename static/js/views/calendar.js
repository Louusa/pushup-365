/**
 * Synced Calendar View:
 * - Current month highlighted + Current day enlarged ("en plus gros")
 * - Green days when succeeded, Red days when missed, Green week rows when week completed
 * - Full 365-day toggle ("tous les jours")
 * - Stats: days succeeded, success rate %, remaining days
 * - Exact AI validation timestamps per session (supports multiple sessions/day)
 */

import {
  apiFetch,
  escapeHtml,
  formatDateFr,
  formatMonthYearFr,
  formatShortTimeFr,
  formatTimeFr,
  localDateISO,
} from "../api.js";

export function createCalendarView({ onStartCamera, getActiveGroupId }) {
  const today = new Date();
  let currentYear = today.getFullYear();
  let currentMonth = today.getMonth() + 1;
  let viewMode = "month"; // 'month' | 'year365'
  let selectedDate = localDateISO(today);
  let lastData = null;

  async function loadAndRender(container) {
    const todayStr = localDateISO(new Date());
    const monthStr = `${currentYear}-${String(currentMonth).padStart(2, "0")}`;
    const gid = getActiveGroupId();
    const qs = new URLSearchParams({
      month: monthStr,
      today: todayStr,
      ...(gid ? { group_id: String(gid) } : {}),
    });

    container.innerHTML = `<div class="loading-box"><div class="spinner"></div><span>Synchronisation du calendrier...</span></div>`;
    try {
      const data = await apiFetch(`/api/calendar?${qs.toString()}`);
      lastData = data;
      render(container, data);
    } catch (err) {
      container.innerHTML = `<div class="error-banner">${escapeHtml(err.message)}</div>`;
    }
  }

  function findDayInMonth(data, iso) {
    for (const w of data.month.weeks) {
      for (const d of w.days) {
        if (d.date === iso) return d;
      }
    }
    return null;
  }

  function render(container, data) {
    const s = data.stats;
    const isTodaySuccess = data.today_status === "success";
    const todayPct = data.today_target
      ? Math.min(100, Math.round((data.today_reps / data.today_target) * 100))
      : 0;

    const selectedDayObj =
      findDayInMonth(data, selectedDate) ||
      data.year_days.find((d) => d.date === selectedDate) ||
      null;

    container.innerHTML = `
      <div class="cal-layout">
        <!-- Big Spotlight for Current Day ("le jour actuel en plus gros") -->
        <section class="today-hero ${isTodaySuccess ? "today-hero--done" : ""}">
          <div class="today-hero__left">
            <div class="today-badge">
              <span class="pulse-dot ${isTodaySuccess ? "pulse-dot--green" : ""}"></span>
              AUJOURD'HUI · JOUR ${data.today_day_number ?? "-"} / 365
            </div>
            <h2 class="today-hero__date">${escapeHtml(formatDateFr(data.today))}</h2>
            <div class="today-hero__progress-row">
              <div class="today-big-count">
                <span class="num">${data.today_reps}</span>
                <span class="sep">/</span>
                <span class="target">${data.today_target} pompe${data.today_target > 1 ? "s" : ""}</span>
              </div>
              ${
                isTodaySuccess
                  ? `<span class="status-pill status-pill--green">✓ Validé à ${escapeHtml(
                      formatShortTimeFr(data.today_completed_at)
                    )}</span>`
                  : data.today_reps > 0
                  ? `<span class="status-pill status-pill--amber">En cours · reste ${data.today_remaining}</span>`
                  : `<span class="status-pill status-pill--blue">À faire avec la caméra IA</span>`
              }
            </div>
            <div class="progress-track progress-track--lg">
              <div class="progress-fill ${isTodaySuccess ? "progress-fill--green" : ""}" style="width: ${todayPct}%"></div>
            </div>
            <p class="today-hero__hint">
              Tu peux faire ton objectif en plusieurs fois (ex : matin + soir). Chaque série validée à 90° par l'IA s'additionne avec son heure exacte.
            </p>
          </div>
          <div class="today-hero__actions">
            ${
              isTodaySuccess
                ? `<button type="button" class="btn btn--success btn--xl" disabled>
                    ✓ Défi du jour terminé (${data.today_reps}/${data.today_target})
                  </button>`
                : `<button type="button" class="btn btn--primary btn--xl" data-action="launch-camera">
                    <span class="btn-icon">🎥</span>
                    Valider avec la Caméra IA
                  </button>`
            }
            ${
              data.today_sessions.length > 0
                ? `<div class="mini-sessions-list">
                    <span class="mini-sessions-title">Séances aujourd'hui :</span>
                    ${data.today_sessions
                      .map(
                        (sess) =>
                          `<span class="time-chip">⏱ ${escapeHtml(
                            formatTimeFr(sess.validated_at)
                          )} · <strong>+${sess.reps}</strong></span>`
                      )
                      .join("")}
                  </div>`
                : ""
            }
          </div>
        </section>

        <!-- Stats Cards -->
        <section class="stats-grid">
          <div class="stat-card stat-card--green">
            <div class="stat-card__label">Jours réussis</div>
            <div class="stat-card__value">${s.days_succeeded} <span class="stat-unit">/ ${s.days_elapsed} écoulés</span></div>
            <div class="stat-card__sub">Série actuelle : ${s.current_streak} j · Record : ${s.best_streak} j</div>
          </div>
          <div class="stat-card stat-card--accent">
            <div class="stat-card__label">Pourcentage de réussite</div>
            <div class="stat-card__value">${s.success_rate}%</div>
            <div class="stat-card__sub">Défi annuel : ${s.challenge_progress_pct}% (${s.days_succeeded}/365)</div>
          </div>
          <div class="stat-card stat-card--amber">
            <div class="stat-card__label">Jours restants</div>
            <div class="stat-card__value">${s.days_remaining} <span class="stat-unit">jours</span></div>
            <div class="stat-card__sub">${s.days_remaining_calendar} jours calendaires après aujourd'hui</div>
          </div>
          <div class="stat-card">
            <div class="stat-card__label">Semaines validées & Pompes</div>
            <div class="stat-card__value">${s.weeks_completed} <span class="stat-unit">sem. vertes</span></div>
            <div class="stat-card__sub">Total validé par IA : <strong>${s.total_reps.toLocaleString("fr-FR")}</strong> pompes</div>
          </div>
        </section>

        <!-- Calendar Panel -->
        <section class="card cal-card">
          <div class="cal-toolbar">
            <div class="cal-nav">
              <button type="button" class="btn btn--ghost btn--sm" data-action="prev-month">◀ Précédent</button>
              <h3 class="cal-month-title">${escapeHtml(formatMonthYearFr(data.month.year, data.month.month))}</h3>
              <button type="button" class="btn btn--ghost btn--sm" data-action="next-month">Suivant ▶</button>
              <button type="button" class="btn btn--outline btn--sm" data-action="go-today">Aujourd'hui</button>
            </div>
            <div class="cal-mode-switch">
              <button type="button" class="seg-btn ${viewMode === "month" ? "active" : ""}" data-mode="month">Mois actuel</button>
              <button type="button" class="seg-btn ${viewMode === "year365" ? "active" : ""}" data-mode="year365">Tous les 365 jours</button>
            </div>
          </div>

          <div class="cal-legend">
            <span><i class="dot dot--green"></i> Réussi (vert)</span>
            <span><i class="dot dot--red"></i> Manqué (rouge)</span>
            <span><i class="dot dot--amber"></i> En cours</span>
            <span><i class="dot dot--today"></i> Jour actuel (agrandi)</span>
            <span><i class="dot dot--week"></i> Semaine complète = Semaine verte</span>
          </div>

          ${
            viewMode === "month"
              ? renderMonthGrid(data.month, selectedDate)
              : render365Grid(data.year_days, selectedDate)
          }
        </section>

        <!-- Selected Day Details & Exact Timestamps -->
        <section class="card day-detail-card">
          ${renderDayDetails(selectedDayObj, data)}
        </section>
      </div>
    `;

    bindEvents(container);
  }

  function renderMonthGrid(monthObj, selectedIso) {
    const weekdays = ["Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim", "Semaine"];
    const headerHtml = weekdays
      .map((w) => `<div class="cal-weekday ${w === "Semaine" ? "cal-weekday--week" : ""}">${w}</div>`)
      .join("");

    const weeksHtml = monthObj.weeks
      .map((week) => {
        const weekCls = week.week_completed ? "week-row week-row--completed" : "week-row";
        const daysHtml = week.days
          .map((d) => {
            const isSelected = d.date === selectedIso;
            const classes = [
              "day-cell",
              `day-cell--${d.status}`,
              d.in_month ? "" : "day-cell--outside-month",
              d.is_today ? "day-cell--today" : "",
              isSelected ? "day-cell--selected" : "",
            ]
              .filter(Boolean)
              .join(" ");

            const statusBadge =
              d.status === "success"
                ? "✓"
                : d.status === "missed"
                ? "✕"
                : d.status === "partial"
                ? "◐"
                : "";

            const timeHint =
              d.status === "success" && d.completed_at
                ? `<span class="day-cell__time">${escapeHtml(formatShortTimeFr(d.completed_at))}</span>`
                : "";

            return `
              <button type="button" class="${classes}" data-date="${d.date}">
                <div class="day-cell__top">
                  <span class="day-cell__num">${d.day_of_month}</span>
                  ${
                    d.in_challenge
                      ? `<span class="day-cell__j">J${d.day_number}</span>`
                      : ""
                  }
                </div>
                ${
                  d.in_challenge
                    ? `<div class="day-cell__target">
                        <strong>${d.completed_reps}</strong>/${d.target_reps} p.
                      </div>`
                    : `<div class="day-cell__target muted">Hors défi</div>`
                }
                <div class="day-cell__bottom">
                  ${statusBadge ? `<span class="day-cell__icon">${statusBadge}</span>` : ""}
                  ${timeHint}
                </div>
              </button>
            `;
          })
          .join("");

        const weekBadge = week.challenge_days_count
          ? `<div class="week-status-cell ${week.week_completed ? "week-status-cell--green" : ""}">
              <span class="week-code">S${String(week.iso_week).padStart(2, "0")}</span>
              <span class="week-prog">${week.days_succeeded}/${week.challenge_days_count}</span>
              <span class="week-label">${week.week_completed ? "✓ Verte" : "En cours"}</span>
            </div>`
          : `<div class="week-status-cell muted">—</div>`;

        return `<div class="${weekCls}">${daysHtml}${weekBadge}</div>`;
      })
      .join("");

    return `
      <div class="cal-grid-wrap">
        <div class="cal-weekdays">${headerHtml}</div>
        <div class="cal-weeks">${weeksHtml}</div>
      </div>
    `;
  }

  function render365Grid(yearDays, selectedIso) {
    const cells = yearDays
      .map((d) => {
        const cls = [
          "yday-tile",
          `yday-tile--${d.status}`,
          d.is_today ? "yday-tile--today" : "",
          d.date === selectedIso ? "yday-tile--selected" : "",
        ]
          .filter(Boolean)
          .join(" ");
        return `
          <button type="button" class="${cls}" data-date="${d.date}" title="Jour ${d.day_number} (${d.date}) : ${d.completed_reps}/${d.target_reps} pompes">
            <span class="yday-j">J${d.day_number}</span>
            <span class="yday-r">${d.completed_reps}/${d.target_reps}</span>
          </button>
        `;
      })
      .join("");

    return `<div class="year365-grid">${cells}</div>`;
  }

  function renderDayDetails(dayObj, fullData) {
    if (!dayObj) {
      return `<p class="muted">Sélectionne un jour sur le calendrier pour voir ses détails et heures de validation.</p>`;
    }

    // In year365 mode dayObj may be compact; fetch full session info if it's today
    const sessions =
      dayObj.sessions ||
      (dayObj.date === fullData.today ? fullData.today_sessions : []);

    const statusMap = {
      success: { label: "Défi validé ✓", cls: "status-pill--green" },
      missed: { label: "Jour manqué ✕", cls: "status-pill--red" },
      partial: { label: "En cours (plusieurs fois)", cls: "status-pill--amber" },
      today: { label: "Aujourd'hui à valider", cls: "status-pill--blue" },
      future: { label: "À venir", cls: "status-pill--muted" },
      outside: { label: "Hors défi 365j", cls: "status-pill--muted" },
    };
    const st = statusMap[dayObj.status] || statusMap.future;

    return `
      <div class="day-detail-header">
        <div>
          <span class="muted-label">Détail du jour</span>
          <h3>${escapeHtml(formatDateFr(dayObj.date))}</h3>
        </div>
        <span class="status-pill ${st.cls}">${st.label}</span>
      </div>
      ${
        dayObj.in_challenge !== false && dayObj.day_number
          ? `<div class="day-detail-metrics">
              <div><strong>Jour du défi :</strong> #${dayObj.day_number} / 365</div>
              <div><strong>Objectif :</strong> ${dayObj.target_reps} pompe${dayObj.target_reps > 1 ? "s" : ""}</div>
              <div><strong>Faites (IA) :</strong> ${dayObj.completed_reps}</div>
              ${
                dayObj.completed_at
                  ? `<div><strong>Validé à :</strong> ⏱ ${escapeHtml(formatTimeFr(dayObj.completed_at))}</div>`
                  : ""
              }
            </div>`
          : `<p class="muted">Cette date est en dehors de la période des 365 jours du défi.</p>`
      }
      <div class="sessions-log">
        <h4>Historique des passages (heures prises en compte par l'IA)</h4>
        ${
          sessions && sessions.length > 0
            ? `<ul class="session-items">
                ${sessions
                  .map(
                    (sess) => `
                    <li class="session-item">
                      <span class="session-time">⏱ ${escapeHtml(formatTimeFr(sess.validated_at))}</span>
                      <span class="session-reps">+${sess.reps} pompe${sess.reps > 1 ? "s" : ""} validée${sess.reps > 1 ? "s" : ""}</span>
                      <span class="session-meta">
                        ${sess.min_angle_best != null ? `Angle min : ${Math.round(sess.min_angle_best)}°` : ""}
                        ${sess.invalid_reps ? ` · ${sess.invalid_reps} non validée(s) (>90°)` : ""}
                      </span>
                    </li>
                  `
                  )
                  .join("")}
              </ul>`
            : `<p class="muted">Aucune séance enregistrée pour ce jour.</p>`
        }
      </div>
    `;
  }

  function bindEvents(container) {
    container
      .querySelector('[data-action="launch-camera"]')
      ?.addEventListener("click", () => onStartCamera());

    container
      .querySelector('[data-action="prev-month"]')
      ?.addEventListener("click", () => {
        currentMonth -= 1;
        if (currentMonth < 1) {
          currentMonth = 12;
          currentYear -= 1;
        }
        loadAndRender(container);
      });

    container
      .querySelector('[data-action="next-month"]')
      ?.addEventListener("click", () => {
        currentMonth += 1;
        if (currentMonth > 12) {
          currentMonth = 1;
          currentYear += 1;
        }
        loadAndRender(container);
      });

    container
      .querySelector('[data-action="go-today"]')
      ?.addEventListener("click", () => {
        const now = new Date();
        currentYear = now.getFullYear();
        currentMonth = now.getMonth() + 1;
        selectedDate = localDateISO(now);
        loadAndRender(container);
      });

    container.querySelectorAll("[data-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        viewMode = btn.getAttribute("data-mode");
        if (lastData) render(container, lastData);
      });
    });

    container.querySelectorAll("[data-date]").forEach((btn) => {
      btn.addEventListener("click", () => {
        selectedDate = btn.getAttribute("data-date");
        if (lastData) render(container, lastData);
      });
    });
  }

  return {
    mount(container) {
      loadAndRender(container);
    },
  };
}
