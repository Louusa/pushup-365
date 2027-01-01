/**
 * Main SPA Router & Auth Controller for PushUp 365.
 */

import {
  apiFetch,
  escapeHtml,
  getStoredToken,
  setStoredToken,
} from "./api.js";
import { createCalendarView } from "./views/calendar.js";
import { createCameraView } from "./views/camera.js";
import { createGroupsView } from "./views/groups.js";

const ACTIVE_GROUP_KEY = "pushup365_active_group_id";

let googleIdentityScript;

function loadGoogleIdentityServices() {
  if (window.google?.accounts?.id) return Promise.resolve();
  if (!googleIdentityScript) {
    googleIdentityScript = new Promise((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.onload = resolve;
      script.onerror = () => reject(new Error("Impossible de charger la connexion Google."));
      document.head.appendChild(script);
    });
  }
  return googleIdentityScript;
}

class App {
  constructor() {
    this.user = null;
    this.groups = [];
    this.activeGroupId = Number(localStorage.getItem(ACTIVE_GROUP_KEY)) || null;
    this.currentTab = "calendar"; // 'calendar' | 'camera' | 'groups'
    this.pendingJoinCode = this._readJoinCodeFromUrl();
    this.pendingJoinGroup = null;
    this.currentViewInstance = null;

    this.calendarView = createCalendarView({
      onStartCamera: () => this.switchTab("camera"),
      getActiveGroupId: () => this.activeGroupId,
    });

    this.cameraView = createCameraView({
      getActiveGroupId: () => this.activeGroupId,
      onSessionSaved: () => {},
    });

    this.groupsView = createGroupsView({
      getCurrentUser: () => this.user,
      getActiveGroupId: () => this.activeGroupId,
      setActiveGroupId: (gid) => {
        this.activeGroupId = gid;
        if (gid) localStorage.setItem(ACTIVE_GROUP_KEY, String(gid));
        else localStorage.removeItem(ACTIVE_GROUP_KEY);
        this.renderHeaderGroupBadge();
      },
      onGroupsChanged: () => this.refreshUserAndGroups(),
    });
  }

  _readJoinCodeFromUrl() {
    const params = new URLSearchParams(window.location.search);
    const join = params.get("join");
    return join ? join.trim().toUpperCase() : "";
  }

  _clearJoinParamFromUrl() {
    if (window.location.search.includes("join=")) {
      const url = new URL(window.location.href);
      url.searchParams.delete("join");
      window.history.replaceState({}, "", url.pathname + url.search);
    }
  }

  async init() {
    if (this.pendingJoinCode) {
      try {
        const res = await apiFetch(
          `/api/groups/lookup?code=${encodeURIComponent(this.pendingJoinCode)}`
        );
        this.pendingJoinGroup = res.group;
      } catch {
        this.pendingJoinGroup = null;
      }
    }

    const token = getStoredToken();
    if (token) {
      try {
        await this.refreshUserAndGroups();
        if (this.pendingJoinCode) {
          await this._handlePendingJoinWhileLoggedIn();
        }
        this.renderShell();
        return;
      } catch {
        setStoredToken("");
      }
    }
    this.renderAuth();
  }

  async refreshUserAndGroups() {
    const data = await apiFetch("/api/auth/me");
    this.user = data.user;
    this.groups = data.groups || [];
    if (!this.activeGroupId || !this.groups.some((g) => g.id === this.activeGroupId)) {
      this.activeGroupId = this.groups[0]?.id || null;
      if (this.activeGroupId) {
        localStorage.setItem(ACTIVE_GROUP_KEY, String(this.activeGroupId));
      }
    }
  }

  async _handlePendingJoinWhileLoggedIn() {
    if (!this.pendingJoinCode) return;
    try {
      const res = await apiFetch("/api/groups/join", {
        method: "POST",
        body: { code: this.pendingJoinCode },
      });
      this.activeGroupId = res.group.id;
      localStorage.setItem(ACTIVE_GROUP_KEY, String(res.group.id));
      await this.refreshUserAndGroups();
      this.currentTab = "groups";
    } catch {
      // Ignore invalid join link
    } finally {
      this.pendingJoinCode = "";
      this.pendingJoinGroup = null;
      this._clearJoinParamFromUrl();
    }
  }

  renderAuth(initialMode = "login") {
    this.currentViewInstance?.unmount?.();
    const root = document.getElementById("app-root");
    let mode = initialMode;

    const draw = () => {
      root.innerHTML = `
        <div class="auth-page">
          <div class="auth-hero">
            <div class="brand-pill">🔥 DÉFI 365 JOURS · 1 → 365 POMPES</div>
            <h1>PushUp <span class="accent-text">365</span> AI</h1>
            <p class="auth-lead">
              1 pompe le 1er janvier, 2 le 2 janvier... jusqu'à 365 le 31 décembre.
              Vérifié par ta <strong>caméra + IA</strong> (coudes à 90° obligatoires) avec comptage à voix haute, calendrier synchronisé et classement entre amis.
            </p>
            <ul class="auth-features">
              <li>🎥 <strong>IA Posture 90°</strong> : ne compte que si tes coudes descendent à 90°, sinon tu dois refaire</li>
              <li>🔊 <strong>Voix haute instantanée</strong> : annonce chaque pompe validée et l'heure exacte</li>
              <li>📅 <strong>Calendrier & Semaines vertes</strong> : fais ta série en plusieurs fois (matin + soir)</li>
              <li>👥 <strong>Multi-groupes d'amis</strong> : rejoins via lien, code à 6 caractères ou QR code</li>
            </ul>
          </div>

          <div class="card auth-card">
            ${
              this.pendingJoinGroup
                ? `<div class="invite-banner">
                    Tu as été invité à rejoindre le groupe <strong>${escapeHtml(
                      this.pendingJoinGroup.name
                    )}</strong> (${this.pendingJoinGroup.member_count} membre(s)) !
                    Connecte-toi ou crée un compte pour entrer automatiquement.
                  </div>`
                : ""
            }

            <div class="auth-tabs">
              <button type="button" class="auth-tab ${mode === "login" ? "active" : ""}" data-auth-mode="login">Connexion</button>
              <button type="button" class="auth-tab ${mode === "register" ? "active" : ""}" data-auth-mode="register">Créer un compte</button>
            </div>

            <form id="auth-form" class="auth-form">
              <label class="field">
                <span>Identifiant (pseudo)</span>
                <input type="text" name="username" placeholder="ex: theo92" required minlength="2" autocomplete="username" />
              </label>

              ${
                mode === "register"
                  ? `<label class="field">
                      <span>Prénom / Nom affiché</span>
                      <input type="text" name="displayName" placeholder="ex: Théo" required minlength="2" />
                    </label>`
                  : ""
              }

              <label class="field">
                <span>Mot de passe</span>
                <input type="password" name="password" placeholder="••••••" required minlength="4" autocomplete="${
                  mode === "login" ? "current-password" : "new-password"
                }" />
              </label>

              <div class="form-msg form-msg--error" id="auth-error"></div>

              <button type="submit" class="btn btn--primary btn--lg btn--block">
                ${mode === "login" ? "Se connecter" : "Créer mon compte"}
              </button>
            </form>

            <div class="auth-divider"><span>ou continuer avec</span></div>
            <div class="google-signin" id="google-signin-button"></div>
            <div class="form-msg form-msg--error" id="google-auth-error" role="status"></div>
          </div>
        </div>
      `;

      root.querySelectorAll("[data-auth-mode]").forEach((btn) => {
        btn.addEventListener("click", () => {
          mode = btn.getAttribute("data-auth-mode");
          draw();
        });
      });

      root.querySelector("#auth-form")?.addEventListener("submit", async (e) => {
        e.preventDefault();
        const errEl = root.querySelector("#auth-error");
        if (errEl) errEl.textContent = "";
        const fd = new FormData(e.target);

        try {
          const endpoint =
            mode === "login" ? "/api/auth/login" : "/api/auth/register";
          const res = await apiFetch(endpoint, {
            method: "POST",
            body: {
              username: fd.get("username"),
              displayName: fd.get("displayName"),
              password: fd.get("password"),
              joinCode: this.pendingJoinCode,
            },
          });
          setStoredToken(res.token);
          this.user = res.user;
          this.groups = res.groups || [];
          this.activeGroupId = this.groups[0]?.id || null;
          if (this.pendingJoinCode) {
            this.currentTab = "groups";
            this.pendingJoinCode = "";
            this.pendingJoinGroup = null;
            this._clearJoinParamFromUrl();
          } else {
            this.currentTab = "calendar";
          }
          this.renderShell();
        } catch (err) {
          if (errEl) errEl.textContent = err.message;
        }
      });

      this.setupGoogleSignIn(root);
    };

    draw();
  }

  async setupGoogleSignIn(root) {
    const container = root.querySelector("#google-signin-button");
    const errorEl = root.querySelector("#google-auth-error");
    if (!container) return;

    try {
      const { google_client_id: clientId } = await apiFetch("/api/auth/config");
      if (!clientId) {
        errorEl.textContent = "La connexion Google n'est pas configurée sur le serveur.";
        return;
      }
      await loadGoogleIdentityServices();
      if (!container.isConnected) return;

      window.google.accounts.id.initialize({
        client_id: clientId,
        callback: async ({ credential }) => {
          errorEl.textContent = "";
          try {
            const res = await apiFetch("/api/auth/google", {
              method: "POST",
              body: { credential, joinCode: this.pendingJoinCode },
            });
            setStoredToken(res.token);
            this.user = res.user;
            this.groups = res.groups || [];
            this.activeGroupId = this.groups[0]?.id || null;
            if (this.pendingJoinCode) {
              this.currentTab = "groups";
              this.pendingJoinCode = "";
              this.pendingJoinGroup = null;
              this._clearJoinParamFromUrl();
            } else {
              this.currentTab = "calendar";
            }
            this.renderShell();
          } catch (err) {
            errorEl.textContent = err.message;
          }
        },
      });
      window.google.accounts.id.renderButton(container, {
        theme: "outline",
        size: "large",
        text: "continue_with",
        shape: "rectangular",
        width: Math.min(320, container.clientWidth || 320),
      });
    } catch (err) {
      if (errorEl.isConnected) errorEl.textContent = err.message;
    }
  }

  renderHeaderGroupBadge() {
    const select = document.getElementById("header-group-select");
    if (!select) return;
    select.innerHTML =
      this.groups.length > 0
        ? this.groups
            .map(
              (g) =>
                `<option value="${g.id}" ${
                  g.id === this.activeGroupId ? "selected" : ""
                }>${escapeHtml(g.name)}</option>`
            )
            .join("")
        : `<option value="">Défi solo (365j)</option>`;
  }

  renderShell() {
    const root = document.getElementById("app-root");
    root.innerHTML = `
      <header class="topbar">
        <div class="topbar__inner">
          <div class="topbar__brand" id="brand-home" role="button" tabindex="0">
            <span class="brand-logo">💪</span>
            <div>
              <div class="brand-name">PushUp <strong>365</strong></div>
              <div class="brand-sub">Défi IA 90°</div>
            </div>
          </div>

          <nav class="topbar__nav" aria-label="Navigation principale">
            <button type="button" class="nav-btn ${this.currentTab === "calendar" ? "active" : ""}" data-tab="calendar">
              📅 Calendrier
            </button>
            <button type="button" class="nav-btn ${this.currentTab === "camera" ? "active" : ""}" data-tab="camera">
              🎥 Caméra IA
            </button>
            <button type="button" class="nav-btn ${this.currentTab === "groups" ? "active" : ""}" data-tab="groups">
              👥 Groupes & Classement
            </button>
          </nav>

          <div class="topbar__user">
            <select id="header-group-select" class="group-select" title="Groupe actif"></select>
            <div class="user-chip">
              <span class="avatar-dot" style="background:${escapeHtml(this.user.avatar_color)}">
                ${escapeHtml((this.user.display_name || "?")[0].toUpperCase())}
              </span>
              <span class="user-chip__name">${escapeHtml(this.user.display_name)}</span>
            </div>
            <button type="button" class="btn btn--ghost btn--sm" id="btn-logout">Déconnexion</button>
          </div>
        </div>
      </header>

      <main class="main-wrap">
        <div id="view-container"></div>
      </main>
    `;

    this.renderHeaderGroupBadge();

    root.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.switchTab(btn.getAttribute("data-tab"));
      });
    });

    root.querySelector("#brand-home")?.addEventListener("click", () => {
      this.switchTab("calendar");
    });

    root.querySelector("#header-group-select")?.addEventListener("change", (e) => {
      const val = Number(e.target.value) || null;
      this.activeGroupId = val;
      if (val) localStorage.setItem(ACTIVE_GROUP_KEY, String(val));
      this.mountCurrentTab();
    });

    root.querySelector("#btn-logout")?.addEventListener("click", async () => {
      try {
        await apiFetch("/api/auth/logout", { method: "POST", body: {} });
      } catch {
        // ignore
      }
      setStoredToken("");
      this.user = null;
      this.groups = [];
      this.renderAuth("login");
    });

    this.mountCurrentTab();
  }

  switchTab(tab) {
    if (this.currentTab === tab && this.currentViewInstance) return;
    this.currentViewInstance?.unmount?.();
    this.currentTab = tab;

    document.querySelectorAll("[data-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.getAttribute("data-tab") === tab);
    });

    this.mountCurrentTab();
  }

  mountCurrentTab() {
    const container = document.getElementById("view-container");
    if (!container) return;
    this.currentViewInstance?.unmount?.();

    if (this.currentTab === "camera") {
      this.currentViewInstance = this.cameraView;
    } else if (this.currentTab === "groups") {
      this.currentViewInstance = this.groupsView;
    } else {
      this.currentViewInstance = this.calendarView;
    }

    this.currentViewInstance.mount(container);
  }
}

const app = new App();
app.init();
