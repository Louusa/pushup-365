/**
 * AI Camera Workout View:
 * - Live webcam + MediaPipe PoseLandmarker skeleton & elbow angle tracking
 * - Enforces <= 90° elbow flexion to count a push-up
 * - Announces every valid rep out loud immediately & warns aloud if < 90° depth missed
 * - Supports multiple sessions per day with exact validation timestamps
 */

import {
  apiFetch,
  escapeHtml,
  formatTimeFr,
  localDateISO,
  localTimestampISO,
} from "../api.js";
import {
  PushUpCounter,
  drawPoseOverlay,
  evaluatePushUpFrame,
  poseDetector,
} from "../pose-ai.js";
import { voiceCoach } from "../speech.js";

export function createCameraView({ getActiveGroupId, onSessionSaved }) {
  let stream = null;
  let rafId = null;
  let running = false;
  let counter = new PushUpCounter({ targetDepthAngle: 90 });
  let sessionStartMs = 0;
  let requirePosture = true;
  let voiceEnabled = true;
  let autoSaveOnGoal = true;
  let goalAutoSavedThisRun = false;
  let saving = false;
  let cameraFacing = "user";
  let daySummary = null;
  let rootContainer = null;

  function stopCamera() {
    running = false;
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      stream = null;
    }
  }

  async function fetchTodaySummary() {
    const todayStr = localDateISO(new Date());
    const monthStr = todayStr.slice(0, 7);
    const gid = getActiveGroupId();
    const qs = new URLSearchParams({
      month: monthStr,
      today: todayStr,
      ...(gid ? { group_id: String(gid) } : {}),
    });
    const data = await apiFetch(`/api/calendar?${qs.toString()}`);
    daySummary = data;
    return data;
  }

  async function mount(container) {
    rootContainer = container;
    container.innerHTML = `<div class="loading-box"><div class="spinner"></div><span>Préparation de la séance IA...</span></div>`;
    try {
      await fetchTodaySummary();
      render(container);
    } catch (err) {
      container.innerHTML = `<div class="error-banner">${escapeHtml(err.message)}</div>`;
    }
  }

  function syncCounterCap() {
    const savedToday = daySummary?.today_reps || 0;
    const targetToday = daySummary?.today_target || 1;
    const remainingAllowed = Math.max(0, targetToday - savedToday);
    counter.setMaxReps(remainingAllowed);
    return { savedToday, targetToday, remainingAllowed };
  }

  function render(container) {
    const d = daySummary;
    const { savedToday, targetToday, remainingAllowed } = syncCounterCap();
    const totalNow = savedToday + counter.validReps;
    const remaining = Math.max(0, targetToday - totalNow);
    const pct = Math.min(100, Math.round((totalNow / Math.max(1, targetToday)) * 100));
    const isDayLocked = remainingAllowed === 0;

    container.innerHTML = `
      <div class="cam-layout">
        <!-- Top Challenge Bar -->
        <section class="card cam-header-card">
          <div class="cam-header-top">
            <div>
              <span class="muted-label">SÉANCE DU JOUR · JOUR ${d?.today_day_number ?? 1} / 365</span>
              <h2 class="cam-title">Coach IA — Validation Coudes à 90°</h2>
            </div>
            <div class="cam-kpi-pills">
              <div class="kpi-pill">
                <span>Déjà validé</span>
                <strong id="cam-saved-today">${savedToday}</strong>
              </div>
              <div class="kpi-pill kpi-pill--emerald">
                <span>Cette série (IA)</span>
                <strong id="cam-session-reps">${counter.validReps}</strong>
              </div>
              <div class="kpi-pill kpi-pill--amber">
                <span>Reste</span>
                <strong id="cam-remaining">${remaining}</strong>
              </div>
              <div class="kpi-pill">
                <span>Objectif</span>
                <strong>${targetToday}</strong>
              </div>
            </div>
          </div>
          <div class="progress-track progress-track--lg">
            <div id="cam-progress-fill" class="progress-fill ${remaining === 0 ? "progress-fill--green" : ""}" style="width: ${pct}%"></div>
          </div>
        </section>

        <!-- Main Camera + Telemetry Grid -->
        <div class="cam-main-grid">
          <div class="card cam-stage-card">
            <div class="cam-stage" id="cam-stage">
              <video id="cam-video" playsinline muted autoplay></video>
              <canvas id="cam-canvas"></canvas>

              <div class="cam-overlay-top">
                <span class="ai-badge" id="cam-ai-status">Caméra inactive</span>
                <span class="posture-badge" id="cam-posture-status">En attente</span>
              </div>

              <div class="cam-feedback-banner ${isDayLocked ? "cam-feedback-banner--success" : ""}" id="cam-feedback">
                ${
                  isDayLocked
                    ? `✓ Objectif du jour atteint (${savedToday}/${targetToday}) ! Tu ne peux pas faire plus de pompes aujourd'hui.`
                    : `Clique sur « Démarrer la caméra IA » puis place-toi de profil ou face caméra (coudes ≤ 90° · max ${remainingAllowed} pompe${remainingAllowed > 1 ? "s" : ""} restante${remainingAllowed > 1 ? "s" : ""}).`
                }
              </div>

              <div class="cam-rep-hud">
                <div class="cam-rep-hud__num" id="cam-hud-num">${counter.validReps}</div>
                <div class="cam-rep-hud__sub">VALIDÉES</div>
              </div>
            </div>

            <div class="cam-controls">
              <button type="button" class="btn btn--primary btn--lg" id="btn-toggle-cam" ${isDayLocked ? "disabled" : ""}>
                ${isDayLocked ? `✓ Défi du jour complet (${savedToday}/${targetToday})` : "🎥 Démarrer la caméra IA"}
              </button>
              <button type="button" class="btn btn--success btn--lg" id="btn-save-session" ${counter.validReps < 1 ? "disabled" : ""}>
                ✓ Enregistrer cette série (<span id="btn-save-count">${counter.validReps}</span>)
              </button>
              <button type="button" class="btn btn--ghost" id="btn-reset-session" ${isDayLocked ? "disabled" : ""}>
                ↺ Réinitialiser la série
              </button>
              <button type="button" class="btn btn--ghost" id="btn-switch-cam" title="Changer de caméra (avant/arrière)" ${isDayLocked ? "disabled" : ""}>
                🔄 Caméra
              </button>
            </div>
          </div>

          <!-- Angle Gauge & Settings -->
          <div class="cam-side-col">
            <section class="card angle-card">
              <h3>Angle du coude en direct</h3>
              <div class="angle-readout-row">
                <span class="angle-big" id="angle-big">--°</span>
                <span class="angle-target-chip" id="angle-depth-chip">Cible : ≤ 90°</span>
              </div>
              <div class="angle-bar-wrap">
                <div class="angle-bar-track">
                  <div class="angle-bar-90-marker" title="Seuil 90°">
                    <span>90°</span>
                  </div>
                  <div class="angle-bar-fill" id="angle-bar-fill" style="width: 0%"></div>
                </div>
                <div class="angle-bar-labels">
                  <span>60° (bas)</span>
                  <span>90° requis</span>
                  <span>180° (haut)</span>
                </div>
              </div>

              <div class="rep-quality-grid">
                <div class="rq-box rq-box--ok">
                  <span class="rq-label">Validées (≤ 90°)</span>
                  <strong id="rq-valid">${counter.validReps}</strong>
                </div>
                <div class="rq-box rq-box--bad">
                  <span class="rq-label">À refaire (> 90°)</span>
                  <strong id="rq-invalid">${counter.invalidReps}</strong>
                </div>
                <div class="rq-box">
                  <span class="rq-label">Meilleur angle</span>
                  <strong id="rq-best">${counter.bestMinAngle != null ? `${Math.round(counter.bestMinAngle)}°` : "--"}</strong>
                </div>
              </div>
            </section>

            <section class="card cam-options-card">
              <h3>Options du Coach IA</h3>
              <label class="toggle-row">
                <span>Comptage & alertes à voix haute</span>
                <input type="checkbox" id="opt-voice" ${voiceEnabled ? "checked" : ""} />
              </label>
              <label class="toggle-row">
                <span>Vérification posture planche</span>
                <input type="checkbox" id="opt-posture" ${requirePosture ? "checked" : ""} />
              </label>
              <label class="toggle-row">
                <span>Auto-valider dès l'objectif atteint</span>
                <input type="checkbox" id="opt-autosave" ${autoSaveOnGoal ? "checked" : ""} />
              </label>
              <button type="button" class="btn btn--outline btn--sm" id="btn-test-voice">
                🔊 Tester la voix française
              </button>
            </section>

            <section class="card today-log-card">
              <h3>Séances enregistrées aujourd'hui</h3>
              <div id="today-sessions-container">
                ${renderTodaySessions(d?.today_sessions || [])}
              </div>
            </section>
          </div>
        </div>
      </div>
    `;

    bindEvents(container);
  }

  function renderTodaySessions(sessions) {
    if (!sessions || sessions.length === 0) {
      return `<p class="muted">Aucune série encore enregistrée aujourd'hui. Fais-en une partie maintenant et le reste plus tard !</p>`;
    }
    return `
      <ul class="session-items">
        ${sessions
          .map(
            (s) => `
            <li class="session-item">
              <span class="session-time">⏱ ${escapeHtml(formatTimeFr(s.validated_at))}</span>
              <span class="session-reps">+${s.reps} pompe${s.reps > 1 ? "s" : ""}</span>
              <span class="session-meta">${s.min_angle_best != null ? `min ${Math.round(s.min_angle_best)}°` : ""}</span>
            </li>
          `
          )
          .join("")}
      </ul>
    `;
  }

  function updateHud() {
    if (!rootContainer) return;
    const savedToday = daySummary?.today_reps || 0;
    const targetToday = daySummary?.today_target || 1;
    const totalNow = savedToday + counter.validReps;
    const remaining = Math.max(0, targetToday - totalNow);
    const pct = Math.min(100, Math.round((totalNow / Math.max(1, targetToday)) * 100));

    const setTxt = (id, val) => {
      const el = rootContainer.querySelector(`#${id}`);
      if (el) el.textContent = String(val);
    };
    setTxt("cam-saved-today", savedToday);
    setTxt("cam-session-reps", counter.validReps);
    setTxt("cam-remaining", remaining);
    setTxt("cam-hud-num", counter.validReps);
    setTxt("btn-save-count", counter.validReps);
    setTxt("rq-valid", counter.validReps);
    setTxt("rq-invalid", counter.invalidReps);
    setTxt(
      "rq-best",
      counter.bestMinAngle != null ? `${Math.round(counter.bestMinAngle)}°` : "--"
    );

    const fill = rootContainer.querySelector("#cam-progress-fill");
    if (fill) {
      fill.style.width = `${pct}%`;
      fill.classList.toggle("progress-fill--green", remaining === 0);
    }

    const saveBtn = rootContainer.querySelector("#btn-save-session");
    if (saveBtn) {
      saveBtn.disabled = saving || counter.validReps < 1;
    }

    const isLocked = savedToday >= targetToday;
    const toggleBtn = rootContainer.querySelector("#btn-toggle-cam");
    if (toggleBtn && isLocked && !running) {
      toggleBtn.disabled = true;
      toggleBtn.textContent = `✓ Défi du jour complet (${savedToday}/${targetToday})`;
      toggleBtn.classList.add("btn--primary");
      toggleBtn.classList.remove("btn--danger");
    }
  }

  function setFeedback(text, tone = "neutral") {
    const el = rootContainer?.querySelector("#cam-feedback");
    if (!el) return;
    el.textContent = text;
    el.className = `cam-feedback-banner cam-feedback-banner--${tone}`;
  }

  async function saveCurrentSession({ auto = false } = {}) {
    if (saving || counter.validReps < 1) return;
    saving = true;
    updateHud();

    const todayStr = localDateISO(new Date());
    const durationSec = sessionStartMs
      ? Math.max(1, Math.round((Date.now() - sessionStartMs) / 1000))
      : 0;

    try {
      const res = await apiFetch("/api/sessions", {
        method: "POST",
        body: {
          date: todayStr,
          reps: counter.validReps,
          invalid_reps: counter.invalidReps,
          min_angle_best: counter.bestMinAngle,
          avg_bottom_angle: counter.getAvgBottomAngle(),
          duration_sec: durationSec,
          validated_at: localTimestampISO(new Date()),
          start_date: daySummary?.start_date || "2027-01-01",
        },
      });
      daySummary = res.summary;
      const savedReps = counter.validReps;
      counter.reset();
      const { remainingAllowed } = syncCounterCap();
      sessionStartMs = Date.now();

      if (remainingAllowed === 0 && running) {
        stopCamera();
      }

      const sessContainer = rootContainer?.querySelector("#today-sessions-container");
      if (sessContainer) {
        sessContainer.innerHTML = renderTodaySessions(daySummary.today_sessions);
      }
      updateHud();

      const timeStr = formatTimeFr(res.session.validated_at);
      setFeedback(
        remainingAllowed === 0
          ? `✓ Défi du jour validé à ${timeStr} (${daySummary.today_reps}/${daySummary.today_target}) ! Maximum atteint pour aujourd'hui.`
          : `+${savedReps} pompe${savedReps > 1 ? "s" : ""} enregistrée${savedReps > 1 ? "s" : ""} à ${timeStr}.`,
        "success"
      );
      onSessionSaved?.(res.summary);
    } catch (err) {
      setFeedback(`Erreur lors de l'enregistrement : ${err.message}`, "error");
    } finally {
      saving = false;
      updateHud();
    }
  }

  async function startCamera() {
    voiceCoach.unlock();
    const { remainingAllowed } = syncCounterCap();
    if (remainingAllowed === 0) {
      setFeedback(
        `✓ Objectif du jour déjà atteint (${daySummary?.today_reps}/${daySummary?.today_target}) ! Tu ne peux pas en faire plus aujourd'hui.`,
        "success"
      );
      voiceCoach.announceStart(0);
      return;
    }

    const toggleBtn = rootContainer?.querySelector("#btn-toggle-cam");
    const statusEl = rootContainer?.querySelector("#cam-ai-status");
    const videoEl = rootContainer?.querySelector("#cam-video");
    const canvasEl = rootContainer?.querySelector("#cam-canvas");

    if (!videoEl || !canvasEl) return;

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setFeedback(
        "Caméra inaccessible dans ce navigateur. Assure-toi d'être sur http://localhost ou HTTPS.",
        "error"
      );
      return;
    }

    try {
      if (toggleBtn) toggleBtn.disabled = true;
      if (statusEl) statusEl.textContent = "Ouverture caméra...";
      setFeedback("Autorisation caméra & chargement du modèle IA...", "neutral");

      stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: cameraFacing,
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      videoEl.srcObject = stream;
      await videoEl.play();

      await poseDetector.ensureLoaded((msg) => {
        if (statusEl) statusEl.textContent = msg;
      });

      running = true;
      goalAutoSavedThisRun = false;
      sessionStartMs = Date.now();
      if (toggleBtn) {
        toggleBtn.disabled = false;
        toggleBtn.textContent = "⏹ Arrêter la caméra";
        toggleBtn.classList.remove("btn--primary");
        toggleBtn.classList.add("btn--danger");
      }
      if (statusEl) statusEl.textContent = "IA active · Coudes 90°";

      const remaining = Math.max(
        0,
        (daySummary?.today_target || 1) - (daySummary?.today_reps || 0) - counter.validReps
      );
      voiceCoach.announceStart(remaining);
      setFeedback("Place-toi en planche : descends jusqu'à 90° aux coudes !", "neutral");

      const ctx = canvasEl.getContext("2d");
      let lastVideoTime = -1;

      const loop = () => {
        if (!running) return;
        if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
          if (
            canvasEl.width !== videoEl.videoWidth ||
            canvasEl.height !== videoEl.videoHeight
          ) {
            canvasEl.width = videoEl.videoWidth;
            canvasEl.height = videoEl.videoHeight;
          }

          if (videoEl.currentTime !== lastVideoTime) {
            lastVideoTime = videoEl.currentTime;
            const nowMs = performance.now();
            const result = poseDetector.detectVideo(videoEl, nowMs);
            const landmarks = result?.landmarks?.[0] || null;
            const frameInfo = evaluatePushUpFrame(landmarks, { requirePosture });

            const postureEl = rootContainer?.querySelector("#cam-posture-status");
            if (postureEl) {
              postureEl.textContent = frameInfo.detected
                ? frameInfo.inPosture
                  ? "Planche OK"
                  : frameInfo.postureHint
                : "Corps non détecté";
              postureEl.className = `posture-badge ${
                frameInfo.inPosture
                  ? "posture-badge--ok"
                  : "posture-badge--warn"
              }`;
            }

            let counterOut = null;
            if (frameInfo.detected && frameInfo.elbowAngle !== null) {
              counterOut = counter.update(
                frameInfo.elbowAngle,
                frameInfo.inPosture,
                Date.now()
              );

              // Update live angle bar
              const deg = Math.round(counterOut.smoothedAngle ?? frameInfo.elbowAngle);
              const angleBig = rootContainer?.querySelector("#angle-big");
              const angleChip = rootContainer?.querySelector("#angle-depth-chip");
              const angleFill = rootContainer?.querySelector("#angle-bar-fill");

              if (angleBig) angleBig.textContent = `${deg}°`;
              if (angleChip) {
                if (deg <= 90) {
                  angleChip.textContent = "✓ ≤ 90° atteint !";
                  angleChip.className = "angle-target-chip angle-target-chip--ok";
                } else {
                  angleChip.textContent = `Descends (${deg - 90}° restants)`;
                  angleChip.className = "angle-target-chip";
                }
              }
              if (angleFill) {
                // Map 60°..180° to 0%..100%
                const pctBar = Math.max(0, Math.min(100, ((deg - 60) / 120) * 100));
                angleFill.style.width = `${pctBar}%`;
                angleFill.classList.toggle("angle-bar-fill--green", deg <= 90);
              }

              if (counterOut.event) {
                const ev = counterOut.event;
                if (ev.type === "depth_reached") {
                  voiceCoach.announceDepthReached();
                  setFeedback("✓ 90° atteint ! Remonte bras tendus !", "success");
                } else if (ev.type === "valid_rep") {
                  const totalAfter =
                    (daySummary?.today_reps || 0) + counter.validReps;
                  const target = daySummary?.today_target || 1;
                  voiceCoach.announceValidRep(counter.validReps, totalAfter, target);
                  setFeedback(
                    `✓ Pompe #${counter.validReps} validée (${Math.round(ev.minAngle)}°) !`,
                    "success"
                  );
                  updateHud();

                  if (
                    autoSaveOnGoal &&
                    !goalAutoSavedThisRun &&
                    totalAfter >= target &&
                    (daySummary?.today_reps || 0) < target
                  ) {
                    goalAutoSavedThisRun = true;
                    saveCurrentSession({ auto: true });
                  }
                } else if (ev.type === "daily_limit_reached") {
                  setFeedback(
                    `✓ Maximum du jour atteint (${daySummary?.today_target} pompes). Enregistre ta série !`,
                    "success"
                  );
                } else if (ev.type === "invalid_rep") {
                  voiceCoach.announceInvalidRep(ev.minAngle);
                  setFeedback(
                    `✕ Non validée (${Math.round(ev.minAngle)}°) — Descends à 90°, à refaire !`,
                    "error"
                  );
                  updateHud();
                }
              }
            }

            drawPoseOverlay(
              ctx,
              canvasEl.width,
              canvasEl.height,
              landmarks,
              frameInfo,
              counterOut
            );
          }
        }
        rafId = requestAnimationFrame(loop);
      };
      rafId = requestAnimationFrame(loop);
    } catch (err) {
      stopCamera();
      if (toggleBtn) {
        toggleBtn.disabled = false;
        toggleBtn.textContent = "🎥 Démarrer la caméra IA";
      }
      if (statusEl) statusEl.textContent = "Erreur caméra";
      setFeedback(`Impossible d'activer la caméra : ${err.message}`, "error");
    }
  }

  function bindEvents(container) {
    const toggleBtn = container.querySelector("#btn-toggle-cam");
    toggleBtn?.addEventListener("click", () => {
      if (running) {
        stopCamera();
        toggleBtn.textContent = "🎥 Démarrer la caméra IA";
        toggleBtn.classList.add("btn--primary");
        toggleBtn.classList.remove("btn--danger");
        const statusEl = container.querySelector("#cam-ai-status");
        if (statusEl) statusEl.textContent = "Caméra en pause";
      } else {
        startCamera();
      }
    });

    container
      .querySelector("#btn-save-session")
      ?.addEventListener("click", () => saveCurrentSession({ auto: false }));

    container
      .querySelector("#btn-reset-session")
      ?.addEventListener("click", () => {
        counter.reset();
        goalAutoSavedThisRun = false;
        updateHud();
        setFeedback("Compteur de la série réinitialisé.", "neutral");
      });

    container
      .querySelector("#btn-switch-cam")
      ?.addEventListener("click", async () => {
        cameraFacing = cameraFacing === "user" ? "environment" : "user";
        if (running) {
          stopCamera();
          await startCamera();
        }
      });

    container.querySelector("#opt-voice")?.addEventListener("change", (e) => {
      voiceEnabled = e.target.checked;
      voiceCoach.setEnabled(voiceEnabled);
    });

    container.querySelector("#opt-posture")?.addEventListener("change", (e) => {
      requirePosture = e.target.checked;
    });

    container.querySelector("#opt-autosave")?.addEventListener("change", (e) => {
      autoSaveOnGoal = e.target.checked;
    });

    container.querySelector("#btn-test-voice")?.addEventListener("click", () => {
      voiceCoach.unlock();
      voiceCoach.speak("1, 2, 3 ! Coudes à 90 degrés validés !");
    });
  }

  return {
    mount,
    unmount() {
      stopCamera();
    },
  };
}
