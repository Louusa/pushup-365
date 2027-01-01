/**
 * Groups & Friend Success-Rate Comparison View:
 * - Multiple friend groups per user
 * - Create a group (generates 6-char code, invite link, and QR code)
 * - Join a group via 6-char code, invite link, QR camera scan, or QR image upload
 * - Compare success rates, streaks, daily status & validation timestamps across members
 */

import {
  apiFetch,
  escapeHtml,
  formatShortTimeFr,
  localDateISO,
} from "../api.js";
import { decodeQrFromCanvas, renderQrToCanvas } from "../qr.js";

export function createGroupsView({
  getCurrentUser,
  getActiveGroupId,
  setActiveGroupId,
  onGroupsChanged,
}) {
  let groups = [];
  let comparison = null;
  let qrScanStream = null;
  let qrScanTimer = null;
  let rootContainer = null;

  function stopQrScanner() {
    if (qrScanTimer) {
      clearInterval(qrScanTimer);
      qrScanTimer = null;
    }
    if (qrScanStream) {
      qrScanStream.getTracks().forEach((t) => t.stop());
      qrScanStream = null;
    }
  }

  async function loadAll(container) {
    rootContainer = container;
    container.innerHTML = `<div class="loading-box"><div class="spinner"></div><span>Chargement de tes groupes...</span></div>`;
    try {
      const todayStr = localDateISO(new Date());
      const res = await apiFetch(`/api/groups?today=${encodeURIComponent(todayStr)}`);
      groups = res.groups || [];

      let activeId = getActiveGroupId();
      if (!activeId || !groups.some((g) => g.id === activeId)) {
        activeId = groups[0]?.id || null;
        setActiveGroupId(activeId);
      }

      if (activeId) {
        comparison = await apiFetch(
          `/api/groups/${activeId}/comparison?today=${encodeURIComponent(todayStr)}`
        );
      } else {
        comparison = null;
      }

      render(container);
    } catch (err) {
      container.innerHTML = `<div class="error-banner">${escapeHtml(err.message)}</div>`;
    }
  }

  function inviteUrlFor(code) {
    return `${window.location.origin}/?join=${encodeURIComponent(code)}`;
  }

  function render(container) {
    const me = getCurrentUser();
    const activeId = getActiveGroupId();

    container.innerHTML = `
      <div class="groups-layout">
        <!-- Top: My Groups Switcher + Create / Join Actions -->
        <section class="card groups-header-card">
          <div class="groups-header-top">
            <div>
              <span class="muted-label">DÉFIS ENTRE AMIS</span>
              <h2>Mes groupes & comparaison</h2>
            </div>
            <div class="groups-quick-actions">
              <button type="button" class="btn btn--primary" id="btn-open-create-group">+ Créer un groupe</button>
              <button type="button" class="btn btn--outline" id="btn-open-join-group">🔗 Rejoindre (Code / Lien / QR)</button>
            </div>
          </div>

          ${
            groups.length > 0
              ? `<div class="group-tabs">
                  ${groups
                    .map(
                      (g) => `
                      <button type="button" class="group-tab ${g.id === activeId ? "active" : ""}" data-select-group="${g.id}">
                        <span class="group-tab__name">${escapeHtml(g.name)}</span>
                        <span class="group-tab__meta">${g.member_count} membre${g.member_count > 1 ? "s" : ""} · Code ${escapeHtml(g.invite_code)}</span>
                      </button>
                    `
                    )
                    .join("")}
                </div>`
              : `<div class="empty-state">
                  <p>Tu n'es encore dans aucun groupe. Crée ton premier défi avec tes amis ou rejoins-en un avec un code à 6 caractères, un lien ou un QR code !</p>
                </div>`
          }
        </section>

        <!-- Create Group Drawer (hidden by default) -->
        <section class="card action-panel hidden" id="panel-create-group">
          <div class="panel-head">
            <h3>Créer un nouveau groupe de défi</h3>
            <button type="button" class="btn btn--ghost btn--sm" data-close-panels>✕</button>
          </div>
          <form id="form-create-group" class="form-grid">
            <label class="field">
              <span>Nom du groupe</span>
              <input type="text" name="name" placeholder="Ex : Défi Frérots 2027" required minlength="2" />
            </label>
            <label class="field">
              <span>Date de début (Jour 1 = 1 pompe)</span>
              <input type="date" name="start_date" value="2027-01-01" required />
            </label>
            <label class="field field--full">
              <span>Description (optionnel)</span>
              <input type="text" name="description" placeholder="1 pompe le 1er janvier, 365 le 31 décembre — coudes à 90° !" />
            </label>
            <div class="form-actions">
              <button type="submit" class="btn btn--primary">Créer & générer le code + QR</button>
              <span class="form-msg" id="create-group-msg"></span>
            </div>
          </form>
        </section>

        <!-- Join Group Drawer (hidden by default) -->
        <section class="card action-panel hidden" id="panel-join-group">
          <div class="panel-head">
            <h3>Rejoindre un groupe d'amis</h3>
            <button type="button" class="btn btn--ghost btn--sm" data-close-panels>✕</button>
          </div>
          <div class="join-methods-grid">
            <form id="form-join-code" class="join-box">
              <h4>1. Par code à 6 chiffres/lettres ou par lien</h4>
              <p class="muted">Entre le code à 6 caractères (ex : K9M4X2) ou colle le lien d'invitation complet.</p>
              <div class="join-input-row">
                <input type="text" id="input-join-code" name="code" placeholder="Code 6 car. ou lien https://..." required />
                <button type="submit" class="btn btn--primary">Rejoindre</button>
              </div>
              <div class="form-msg" id="join-group-msg"></div>
            </form>

            <div class="join-box">
              <h4>2. En scannant un QR Code</h4>
              <p class="muted">Utilise ta caméra pour scanner le QR code d'un ami ou importe une image QR.</p>
              <div class="qr-scan-actions">
                <button type="button" class="btn btn--outline btn--sm" id="btn-start-qr-scan">📷 Scanner avec la caméra</button>
                <label class="btn btn--ghost btn--sm upload-btn">
                  🖼 Importer image QR
                  <input type="file" id="input-qr-file" accept="image/*" hidden />
                </label>
              </div>
              <div id="qr-scanner-box" class="qr-scanner-box hidden">
                <video id="qr-scan-video" playsinline muted autoplay></video>
                <canvas id="qr-scan-canvas" hidden></canvas>
                <button type="button" class="btn btn--danger btn--sm" id="btn-stop-qr-scan">Fermer le scanner</button>
              </div>
              <div class="form-msg" id="qr-scan-msg"></div>
            </div>
          </div>
        </section>

        ${
          comparison
            ? renderComparisonSection(comparison, me)
            : ""
        }
      </div>
    `;

    bindEvents(container);

    // Render QR code canvas if comparison is displayed
    if (comparison) {
      const qrCanvas = container.querySelector("#group-invite-qr");
      if (qrCanvas) {
        try {
          renderQrToCanvas(qrCanvas, inviteUrlFor(comparison.group.invite_code), 200);
        } catch (err) {
          console.error("QR render error", err);
        }
      }
    }
  }

  function renderComparisonSection(comp, me) {
    const g = comp.group;
    const url = inviteUrlFor(g.invite_code);
    const members = comp.members || [];

    return `
      <div class="group-content-grid">
        <!-- Left: Leaderboard & Success-Rate Comparison -->
        <section class="card comparison-card">
          <div class="comp-head">
            <div>
              <h3>Comparaison du taux de réussite — ${escapeHtml(g.name)}</h3>
              ${g.description ? `<p class="muted">${escapeHtml(g.description)}</p>` : ""}
            </div>
            <span class="status-pill status-pill--blue">Début : ${escapeHtml(g.start_date)}</span>
          </div>

          <!-- Visual Bar Comparison -->
          <div class="comp-bars">
            ${members
              .map((m, idx) => {
                const isMe = me && m.user_id === me.id;
                return `
                  <div class="comp-bar-row ${isMe ? "comp-bar-row--me" : ""}">
                    <div class="comp-bar-label">
                      <span class="rank-badge rank-badge--${idx < 3 ? idx + 1 : "other"}">#${idx + 1}</span>
                      <span class="avatar-dot" style="background:${escapeHtml(m.avatar_color)}">${escapeHtml(
                        (m.display_name || "?")[0].toUpperCase()
                      )}</span>
                      <span class="member-name">${escapeHtml(m.display_name)}${isMe ? " (Toi)" : ""}</span>
                    </div>
                    <div class="comp-bar-track">
                      <div class="comp-bar-fill" style="width: ${Math.max(2, m.success_rate)}%; background: ${
                        m.success_rate >= 80
                          ? "var(--emerald)"
                          : m.success_rate >= 50
                          ? "var(--amber)"
                          : "var(--crimson)"
                      }"></div>
                    </div>
                    <div class="comp-bar-pct"><strong>${m.success_rate}%</strong></div>
                  </div>
                `;
              })
              .join("")}
          </div>

          <!-- Detailed Member Table -->
          <div class="table-scroll">
            <table class="comp-table">
              <thead>
                <tr>
                  <th>Rang</th>
                  <th>Membre</th>
                  <th>Taux réussite</th>
                  <th>Jours réussis</th>
                  <th>Série</th>
                  <th>Total pompes</th>
                  <th>Aujourd'hui</th>
                </tr>
              </thead>
              <tbody>
                ${members
                  .map((m, idx) => {
                    const isMe = me && m.user_id === me.id;
                    const todayBadge =
                      m.today_status === "success"
                        ? `<span class="status-pill status-pill--green">✓ ${m.today_reps}/${m.today_target} (${escapeHtml(
                            formatShortTimeFr(m.today_completed_at)
                          )})</span>`
                        : m.today_reps > 0
                        ? `<span class="status-pill status-pill--amber">${m.today_reps}/${m.today_target}</span>`
                        : `<span class="status-pill status-pill--muted">0/${m.today_target}</span>`;

                    return `
                      <tr class="${isMe ? "row-me" : ""}">
                        <td><strong>#${idx + 1}</strong></td>
                        <td>
                          <div class="member-cell">
                            <span class="avatar-dot" style="background:${escapeHtml(m.avatar_color)}">${escapeHtml(
                              (m.display_name || "?")[0].toUpperCase()
                            )}</span>
                            <div>
                              <div class="member-cell__name">${escapeHtml(m.display_name)}</div>
                              <div class="member-cell__user">@${escapeHtml(m.username)}</div>
                            </div>
                          </div>
                        </td>
                        <td><strong>${m.success_rate}%</strong></td>
                        <td>${m.days_succeeded} / ${m.days_elapsed}</td>
                        <td>🔥 ${m.current_streak} j</td>
                        <td>${m.total_reps.toLocaleString("fr-FR")}</td>
                        <td>${todayBadge}</td>
                      </tr>
                    `;
                  })
                  .join("")}
              </tbody>
            </table>
          </div>
        </section>

        <!-- Right: Invite via Code, Link, or QR Code -->
        <aside class="card invite-card">
          <h3>Inviter des amis</h3>
          <p class="muted">Partage le code à 6 caractères, le lien direct ou le QR code pour rejoindre <strong>${escapeHtml(g.name)}</strong>.</p>

          <div class="invite-code-box">
            <span class="muted-label">CODE À 6 CHIFFRES / LETTRES</span>
            <div class="invite-code-value">${escapeHtml(g.invite_code)}</div>
            <button type="button" class="btn btn--outline btn--sm" data-copy="${escapeHtml(g.invite_code)}">📋 Copier le code</button>
          </div>

          <div class="invite-link-box">
            <span class="muted-label">LIEN D'INVITATION</span>
            <div class="invite-link-row">
              <input type="text" readonly value="${escapeHtml(url)}" id="invite-link-input" />
              <button type="button" class="btn btn--primary btn--sm" data-copy="${escapeHtml(url)}">Copier</button>
            </div>
          </div>

          <div class="invite-qr-box">
            <span class="muted-label">QR CODE À SCANNER</span>
            <div class="qr-frame">
              <canvas id="group-invite-qr"></canvas>
            </div>
            <button type="button" class="btn btn--ghost btn--sm" id="btn-download-qr">⬇ Télécharger le QR Code</button>
          </div>
        </aside>
      </div>
    `;
  }

  function bindEvents(container) {
    const createPanel = container.querySelector("#panel-create-group");
    const joinPanel = container.querySelector("#panel-join-group");

    const closeAllPanels = () => {
      createPanel?.classList.add("hidden");
      joinPanel?.classList.add("hidden");
      stopQrScanner();
      container.querySelector("#qr-scanner-box")?.classList.add("hidden");
    };

    container.querySelector("#btn-open-create-group")?.addEventListener("click", () => {
      const wasHidden = createPanel?.classList.contains("hidden");
      closeAllPanels();
      if (wasHidden) createPanel?.classList.remove("hidden");
    });

    container.querySelector("#btn-open-join-group")?.addEventListener("click", () => {
      const wasHidden = joinPanel?.classList.contains("hidden");
      closeAllPanels();
      if (wasHidden) joinPanel?.classList.remove("hidden");
    });

    container.querySelectorAll("[data-close-panels]").forEach((btn) => {
      btn.addEventListener("click", closeAllPanels);
    });

    container.querySelectorAll("[data-select-group]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const gid = Number(btn.getAttribute("data-select-group"));
        setActiveGroupId(gid);
        await loadAll(container);
      });
    });

    // Create group form
    container.querySelector("#form-create-group")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const msgEl = container.querySelector("#create-group-msg");
      if (msgEl) msgEl.textContent = "Création...";
      try {
        const res = await apiFetch("/api/groups", {
          method: "POST",
          body: {
            name: fd.get("name"),
            description: fd.get("description"),
            start_date: fd.get("start_date"),
          },
        });
        setActiveGroupId(res.group.id);
        await onGroupsChanged?.();
        await loadAll(container);
      } catch (err) {
        if (msgEl) msgEl.textContent = err.message;
      }
    });

    // Join via code or link
    container.querySelector("#form-join-code")?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const msgEl = container.querySelector("#join-group-msg");
      if (msgEl) msgEl.textContent = "Vérification...";
      try {
        const res = await apiFetch("/api/groups/join", {
          method: "POST",
          body: { code: fd.get("code") },
        });
        setActiveGroupId(res.group.id);
        await onGroupsChanged?.();
        await loadAll(container);
      } catch (err) {
        if (msgEl) msgEl.textContent = err.message;
      }
    });

    // QR Camera scan
    container.querySelector("#btn-start-qr-scan")?.addEventListener("click", async () => {
      const scanBox = container.querySelector("#qr-scanner-box");
      const video = container.querySelector("#qr-scan-video");
      const canvas = container.querySelector("#qr-scan-canvas");
      const msgEl = container.querySelector("#qr-scan-msg");
      if (!scanBox || !video || !canvas) return;

      if (!navigator.mediaDevices?.getUserMedia) {
        if (msgEl) msgEl.textContent = "Caméra non disponible pour le scan QR.";
        return;
      }

      try {
        stopQrScanner();
        scanBox.classList.remove("hidden");
        if (msgEl) msgEl.textContent = "Caméra active — montre le QR code du groupe...";
        qrScanStream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: "environment" },
          audio: false,
        });
        video.srcObject = qrScanStream;
        await video.play();

        qrScanTimer = setInterval(async () => {
          if (video.readyState < 2) return;
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
          const decoded = await decodeQrFromCanvas(canvas);
          if (decoded) {
            stopQrScanner();
            scanBox.classList.add("hidden");
            if (msgEl) msgEl.textContent = `QR détecté ! Connexion au groupe...`;
            try {
              const res = await apiFetch("/api/groups/join", {
                method: "POST",
                body: { code: decoded },
              });
              setActiveGroupId(res.group.id);
              await onGroupsChanged?.();
              await loadAll(container);
            } catch (err) {
              if (msgEl) msgEl.textContent = err.message;
            }
          }
        }, 350);
      } catch (err) {
        if (msgEl) msgEl.textContent = `Erreur scanner QR : ${err.message}`;
      }
    });

    container.querySelector("#btn-stop-qr-scan")?.addEventListener("click", () => {
      stopQrScanner();
      container.querySelector("#qr-scanner-box")?.classList.add("hidden");
    });

    // QR image file upload
    container.querySelector("#input-qr-file")?.addEventListener("change", async (e) => {
      const file = e.target.files?.[0];
      const msgEl = container.querySelector("#qr-scan-msg");
      if (!file) return;
      try {
        const img = new Image();
        img.src = URL.createObjectURL(file);
        await new Promise((res, rej) => {
          img.onload = res;
          img.onerror = rej;
        });
        const canvas = document.createElement("canvas");
        canvas.width = img.width;
        canvas.height = img.height;
        canvas.getContext("2d").drawImage(img, 0, 0);
        URL.revokeObjectURL(img.src);
        const decoded = await decodeQrFromCanvas(canvas);
        if (!decoded) {
          if (msgEl) msgEl.textContent = "Aucun QR code détecté dans cette image.";
          return;
        }
        const res = await apiFetch("/api/groups/join", {
          method: "POST",
          body: { code: decoded },
        });
        setActiveGroupId(res.group.id);
        await onGroupsChanged?.();
        await loadAll(container);
      } catch (err) {
        if (msgEl) msgEl.textContent = err.message;
      }
    });

    // Copy buttons
    container.querySelectorAll("[data-copy]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const text = btn.getAttribute("data-copy");
        try {
          await navigator.clipboard.writeText(text);
          const orig = btn.textContent;
          btn.textContent = "✓ Copié !";
          setTimeout(() => {
            btn.textContent = orig;
          }, 1500);
        } catch {
          // fallback
        }
      });
    });

    // Download QR code PNG
    container.querySelector("#btn-download-qr")?.addEventListener("click", () => {
      const qrCanvas = container.querySelector("#group-invite-qr");
      if (!qrCanvas || !comparison) return;
      const a = document.createElement("a");
      a.download = `pushup365-${comparison.group.invite_code}.png`;
      a.href = qrCanvas.toDataURL("image/png");
      a.click();
    });
  }

  return {
    mount: loadAll,
    unmount: stopQrScanner,
  };
}
