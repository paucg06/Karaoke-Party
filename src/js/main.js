/**
 * Application Main Controller (HitSing).
 * Real Mobile Mics via WebRTC, Strict Independent Player Scoring, and Lips Grid.
 */

import { LibraryUI } from './ui/libraryUI.js';
import { PitchDetector } from './audio/pitchDetector.js';
import { SoundPlayer } from './audio/soundPlayer.js';
import { GameEngine } from './engine/gameEngine.js';
import { GameRenderer } from './render/gameRenderer.js';
import { RoomSync } from './audio/roomSync.js';
import { LeaderboardManager } from './engine/leaderboardManager.js';
import { mountPartyLinesBackdrop } from './ui/partyBackdrop.js';

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 4; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

class App {
  constructor() {
    // Views
    this.viewHome = document.getElementById('view-home');
    this.viewHostLobby = document.getElementById('view-host-lobby');
    this.viewLibrary = document.getElementById('view-library');
    this.viewGame = document.getElementById('view-game');
    this.viewResults = document.getElementById('view-results');
    this.gameCanvas = document.getElementById('game-canvas');
    this.bgVideo = document.getElementById('bg-video');

    // Modals
    this.playersModal = document.getElementById('players-modal');
    this.readyModal = document.getElementById('ready-check-modal');
    this.leaderboardModal = document.getElementById('leaderboard-modal');

    // EternoDev Party Landing & Host Lobby controls
    this.btnNavCreate = document.getElementById('nav-btn-create');
    this.btnNavJoin = document.getElementById('nav-btn-join');
    this.btnLobbyHome = document.getElementById('btn-lobby-home');
    this.btnLobbyStart = document.getElementById('btn-lobby-start');
    this.lobbyRoomCodeEl = document.getElementById('lobby-room-code');
    this.lobbyPlayersHeading = document.getElementById('lobby-players-heading');
    this.lobbyPlayersList = document.getElementById('lobby-players-list');
    this.lobbyStageGrid = document.getElementById('lobby-stage-grid');
    this.speakingTimers = new Map();

    // Leaderboard controls
    this.btnCloseLeaderboard = document.getElementById('btn-close-leaderboard');
    this.btnDoneLeaderboard = document.getElementById('btn-done-leaderboard');
    this.btnResetLeaderboard = document.getElementById('btn-reset-leaderboard');
    this.leaderboardList = document.getElementById('leaderboard-list');

    // Players modal controls
    this.btnClosePlayers = document.getElementById('btn-close-players');
    this.btnDonePlayers = document.getElementById('btn-done-players');
    this.playersLobbyList = document.getElementById('players-lobby-list');

    // Ready Check modal controls
    this.btnCloseReady = document.getElementById('btn-close-ready');
    this.btnCancelReady = document.getElementById('btn-cancel-ready');
    this.btnForceStart = document.getElementById('btn-force-start');
    this.readySongCover = document.getElementById('ready-song-cover');
    this.readySongTitle = document.getElementById('ready-song-title');
    this.readySongArtist = document.getElementById('ready-song-artist');
    this.readyPlayersList = document.getElementById('ready-players-list');

    // In-game HUD
    this.hudPlayersRow = document.getElementById('hud-players-row');
    this.hudSongTitle = document.getElementById('hud-song-title');
    this.hudSongArtist = document.getElementById('hud-song-artist');
    this.btnBack = document.getElementById('btn-back');
    this.btnPause = document.getElementById('btn-pause');
    this.btnFinish = document.getElementById('btn-finish');
    this.btnSkipIntro = document.getElementById('btn-skip-intro');

    // Results modal
    this.resWinnerTitle = document.getElementById('res-winner-title');
    this.resultsContainer = document.getElementById('results-players-container');
    this.btnRetry = document.getElementById('btn-retry');
    this.btnExitResults = document.getElementById('btn-exit-results');
    this.btnResultsLeaderboard = document.getElementById('btn-results-leaderboard');

    // Core engines
    this.detector = new PitchDetector();
    this.player = new SoundPlayer();
    this.player.setVideoElement(this.bgVideo);
    this.renderer = new GameRenderer(this.gameCanvas);
    this.engine = null;

    // Dynamic 4-character Room Code (EternoDev Party Standard)
    const urlParams = new URLSearchParams(window.location.search);
    let roomId = (urlParams.get('room') || sessionStorage.getItem('hitsing_room_code') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4);
    if (roomId.length !== 4) {
      roomId = generateRoomCode();
      sessionStorage.setItem('hitsing_room_code', roomId);
    }
    this.roomId = roomId;
    this.lastQrBrokerIndex = -1;

    // Cross-Network Hybrid Room Sync (MQTT WSS + WebRTC Fallback)
    this.roomSync = new RoomSync(
      this.roomId,
      (mic) => this.onMobileJoined(mic),
      (id) => this.onMobileLeft(id),
      (id, pitch, vol, isSinging) => this.onMobilePitch(id, pitch, vol, isSinging),
      (id) => this.onMobileReady(id),
      (status) => this.onRoomStatusChange(status),
      (id) => this.onMobileSkip(id)
    );

    this.localPlayerEnabled = false;
    this.currentSong = null;
    this.currentAudioUrl = null;
    this.currentVideoUrl = null;
    this.activeProfiles = [];

    // Pending game for ready check (20s opt-in countdown)
    this.pendingGame = null;
    this.readyPlayers = new Set();
    this.skippedPlayers = new Set();
    this.readyCountdownTimer = null;
    this.readyInterval = null;
    this.readySecondsLeft = 20;

    this.animationFrameId = null;

    this.init();
  }

  init() {
    // Mount EternoDev PartyLinesBackdrop on Landing & Host Lobby
    mountPartyLinesBackdrop(document.getElementById('landing-backdrop-canvas'));
    mountPartyLinesBackdrop(document.getElementById('lobby-backdrop-canvas'));

    // 1. Song Library UI with dynamic connected players
    this.libraryUI = new LibraryUI(
      this.viewLibrary,
      () => this.getActivePlayersList(),
      (song, audioUrl, videoUrl, profiles, options) => this.promptReadyCheck(song, audioUrl, videoUrl, profiles, options),
      () => this.openHostLobby()
    );

    // 2. EternoDev Party Landing Navigation
    if (this.btnNavCreate) {
      this.btnNavCreate.addEventListener('click', () => this.openHostLobby());
    }

    if (this.btnNavJoin) {
      this.btnNavJoin.addEventListener('click', () => {
        window.location.href = 'mic.html';
      });
    }

    // TV / Keyboard Arrow Navigation on Landing
    window.addEventListener('keydown', (e) => {
      if (this.viewHome && !this.viewHome.classList.contains('hidden')) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (document.activeElement === this.btnNavCreate) {
            this.btnNavJoin?.focus();
          } else {
            this.btnNavCreate?.focus();
          }
        }
      }
    });

    // 3. Party Host Lobby Controls
    if (this.btnLobbyHome) {
      this.btnLobbyHome.addEventListener('click', () => {
        this.viewHostLobby.classList.add('hidden');
        this.viewHome.classList.remove('hidden');
      });
    }

    if (this.btnLobbyStart) {
      this.btnLobbyStart.addEventListener('click', () => {
        this.viewHostLobby.classList.add('hidden');
        this.viewHome.classList.add('hidden');
        this.viewLibrary.classList.remove('hidden');
        this.libraryUI.updateConnectedPlayersDisplay();
        this.libraryUI.scheduleSongPreview();
      });
    }

    this.setupRoomQR();
    this.startConnectionQualityMonitor();

    // Players & Calibration Modal controls
    [this.btnClosePlayers, this.btnDonePlayers].forEach(btn => {
      btn.addEventListener('click', () => {
        this.playersModal.classList.add('hidden');
      });
    });

    // Leaderboard Modal controls
    [this.btnCloseLeaderboard, this.btnDoneLeaderboard].forEach(btn => {
      if (btn) {
        btn.addEventListener('click', () => {
          this.leaderboardModal.classList.add('hidden');
        });
      }
    });

    if (this.btnResetLeaderboard) {
      this.btnResetLeaderboard.addEventListener('click', () => {
        if (confirm('¿Seguro que deseas reiniciar el podio y las puntuaciones históricas locales?')) {
          LeaderboardManager.resetLeaderboard();
          this.renderLeaderboard();
        }
      });
    }

    // Ready Check Modal controls
    if (this.btnCloseReady) {
      this.btnCloseReady.addEventListener('click', () => this.cancelReadyCheck());
    }
    if (this.btnCancelReady) {
      this.btnCancelReady.addEventListener('click', () => this.cancelReadyCheck());
    }
    if (this.btnForceStart) {
      this.btnForceStart.addEventListener('click', () => this.confirmAndStartGame());
    }

    // Game HUD controls
    this.btnBack.addEventListener('click', () => this.exitToLibrary());
    this.btnPause.addEventListener('click', () => this.togglePause());
    if (this.btnFinish) {
      this.btnFinish.addEventListener('click', () => {
        if (this.engine) this.engine.finish();
      });
    }

    if (this.btnSkipIntro) {
      this.btnSkipIntro.addEventListener('click', () => {
        this.skipSongIntro();
      });
    }

    window.addEventListener('keydown', (e) => {
      if ((e.code === 'Space' || e.key.toLowerCase() === 's') && this.viewGame && !this.viewGame.classList.contains('hidden')) {
        if (this.btnSkipIntro && !this.btnSkipIntro.classList.contains('hidden')) {
          e.preventDefault();
          this.skipSongIntro();
        }
      }
    });

    if (this.btnRetry) {
      this.btnRetry.addEventListener('click', () => {
        this.viewResults.classList.add('hidden');
        this.startGame(this.currentSong, this.currentAudioUrl, this.currentVideoUrl, this.activeProfiles);
      });
    }

    if (this.btnExitResults) {
      this.btnExitResults.addEventListener('click', () => {
        this.viewResults.classList.add('hidden');
        this.exitToLibrary();
      });
    }

    if (this.btnResultsLeaderboard) {
      this.btnResultsLeaderboard.addEventListener('click', () => {
        this.leaderboardModal.classList.remove('hidden');
        this.renderLeaderboard();
      });
    }

    this.player.onEnded(() => {
      if (this.engine) this.engine.finish();
    });

    // Notify connected phones if the host closes or reloads the browser
    window.addEventListener('beforeunload', () => {
      if (this.roomSync) {
        this.roomSync.broadcastToMics({ type: 'host_disconnected' });
      }
    });
  }

  openHostLobby() {
    if (this.libraryUI) this.libraryUI.stopSongPreview();
    this.viewHome.classList.add('hidden');
    this.viewLibrary.classList.add('hidden');
    this.viewHostLobby.classList.remove('hidden');
    this.setupRoomQR();
    this.renderHostLobby();
  }

  setupRoomQR() {
    const qrCanvas = document.getElementById('connect-qr-canvas');
    const brokerIdx = this.roomSync ? this.roomSync.getBrokerIndex() : 0;

    if (this.lobbyRoomCodeEl) {
      this.lobbyRoomCodeEl.textContent = this.roomId;
    }

    // If running locally (localhost/127.0.0.1), point QR to live HTTPS GitHub Pages mic.html
    // so physical phones can reach it and use microphone/camera over HTTPS while syncing to localhost via WSS!
    const cleanHref = window.location.href.split('?')[0].split('#')[0];
    const isLocal = ['localhost', '127.0.0.1', ''].includes(window.location.hostname);
    const baseHref = isLocal
      ? 'https://paucg06.github.io/Karaoke-Party/'
      : ((cleanHref.endsWith('/') || cleanHref.endsWith('.html')) ? cleanHref : `${cleanHref}/`);
    const mobileUrlObj = new URL('mic.html', baseHref);
    mobileUrlObj.searchParams.set('room', this.roomId);
    mobileUrlObj.searchParams.set('b', String(brokerIdx));
    const mobileUrl = mobileUrlObj.toString();

    this.lastQrBrokerIndex = brokerIdx;

    const joinUrlEl = document.getElementById('lobby-join-url');
    if (joinUrlEl) {
      joinUrlEl.textContent = mobileUrl.replace(/^https?:\/\//, '');
    }

    if (qrCanvas && window.QRCode) {
      window.QRCode.toCanvas(qrCanvas, mobileUrl, {
        width: 220,
        margin: 1,
        errorCorrectionLevel: 'M',
        color: {
          dark: '#000000',
          light: '#FFFFFF'
        }
      }, (err) => {
        if (err) console.warn('[QR] Error generating canvas:', err);
      });
    }

    this.renderHostLobby();
  }

  onRoomStatusChange(status) {
    if (status && status.brokerIndex !== this.lastQrBrokerIndex) {
      this.setupRoomQR();
    } else {
      this.updateConnectionQualityBadge();
      this.renderHostLobby();
    }
  }

  startConnectionQualityMonitor() {
    const check = () => this.updateConnectionQualityBadge();
    check();
    setInterval(check, 5000);
    window.addEventListener('online', check);
    window.addEventListener('offline', check);
  }

  updateConnectionQualityBadge() {
    const badgeEl = document.getElementById('lobby-conn-badge');
    const textEl = document.getElementById('lobby-conn-text');
    const iconOn = document.getElementById('lobby-conn-icon-on');
    const iconOff = document.getElementById('lobby-conn-icon-off');
    if (!badgeEl || !textEl) return;

    const isOffline = !navigator.onLine;
    const isSyncReady = this.roomSync ? this.roomSync.isReady() : false;
    const rtt = navigator.connection?.rtt;

    let badge;
    if (isOffline) {
      badge = { label: 'Sin Conexión', bg: '#fee2e2', fg: '#b91c1c', offline: true };
    } else if (!isSyncReady) {
      badge = { label: 'Conexión Lenta', bg: '#fef3c7', fg: '#b45309', offline: false };
    } else if (typeof rtt === 'number' && rtt > 0) {
      if (rtt <= 120) {
        badge = { label: 'Conexión Rápida', bg: '#dcfce7', fg: '#15803d', offline: false };
      } else if (rtt <= 260) {
        badge = { label: 'Conexión Normal', bg: '#e0f2fe', fg: '#0369a1', offline: false };
      } else {
        badge = { label: 'Conexión Lenta', bg: '#fef3c7', fg: '#b45309', offline: false };
      }
    } else {
      badge = { label: 'Conexión Rápida', bg: '#dcfce7', fg: '#15803d', offline: false };
    }

    badgeEl.style.background = badge.bg;
    badgeEl.style.color = badge.fg;
    textEl.textContent = badge.label;
    if (iconOn) iconOn.style.display = badge.offline ? 'none' : 'inline-block';
    if (iconOff) iconOff.style.display = badge.offline ? 'inline-block' : 'none';
  }

  renderHostLobby() {
    this.updateConnectionQualityBadge();
    const players = this.roomSync ? this.roomSync.getConnectedPlayers() : [];

    if (this.lobbyPlayersHeading) {
      this.lobbyPlayersHeading.textContent = `Jugadores (${players.length}/4)`;
    }

    // Render Center Stage (4 Discord-style Speaking Circles)
    if (this.lobbyStageGrid) {
      let stageHtml = '';
      for (let i = 0; i < 4; i++) {
        const p = players[i];
        if (p) {
          const isPhoto = p.avatar && (p.avatar.startsWith('data:') || p.avatar.startsWith('http'));
          const color = p.color || '#9333ea';
          const tint = this.getPastelTint(color);
          const ringContent = isPhoto
            ? `<img src="${p.avatar}" alt="${p.name}" />`
            : this.defaultSmileySvg(color);
          stageHtml += `
            <div class="stage-singer-slot" id="stage-slot-${p.id}" style="--player-color: ${color};">
              <div class="stage-avatar-ring" style="border-color: ${color}; background: ${tint};">
                ${ringContent}
              </div>
              <span class="stage-singer-name">${p.name}</span>
              <span class="stage-mic-pill" id="stage-pill-${p.id}">Listo para cantar</span>
            </div>
          `;
        } else {
          stageHtml += `
            <div class="stage-singer-slot empty">
              <div class="stage-avatar-ring" style="border-style: dashed; border-color: rgba(192, 132, 252, 0.35); background: rgba(76, 29, 149, 0.25);">
                <svg viewBox="0 0 24 24" width="38" height="38" fill="none" stroke="rgba(192, 132, 252, 0.65)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z"/><path d="M19 10v2a7 7 0 0 1-14 0v-2"/><line x1="12" y1="19" x2="12" y2="23"/><line x1="8" y1="23" x2="16" y2="23"/></svg>
              </div>
              <span class="stage-singer-name">Cantante ${i + 1}</span>
              <span class="stage-mic-pill">Escanea el QR</span>
            </div>
          `;
        }
      }
      this.lobbyStageGrid.innerHTML = stageHtml;
    }

    if (!this.lobbyPlayersList) return;

    if (players.length === 0) {
      this.lobbyPlayersList.innerHTML = `
        <div style="text-align: center; padding: 40px 16px; color: #64748b; font-weight: 700; font-size: 14px;">
          Esperando a que los jugadores escaneen el QR...
        </div>
      `;
      return;
    }

    this.lobbyPlayersList.innerHTML = players.map(p => {
      const isPhoto = p.avatar && (p.avatar.startsWith('data:') || p.avatar.startsWith('http'));
      const color = p.color || '#0ea5e9';
      const tint = this.getPastelTint(color);
      const avatarContent = isPhoto
        ? `<img src="${p.avatar}" alt="${p.name}" />`
        : this.defaultSmileySvg(color);
      return `
        <div class="party-player-row" style="border-color: ${color};">
          <div style="display: flex; align-items: center; gap: 10px; min-width: 0;">
            <div class="party-avatar-circle" style="border: 3px solid ${color}; background: ${tint};">
              ${avatarContent}
            </div>
            <span class="font-display" style="font-size: 17px; font-weight: 700; color: #ffffff; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
              ${p.name}
            </span>
          </div>
          <button class="party-kick-btn" data-kick-id="${p.id}" title="Expulsar jugador">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>
          </button>
        </div>
      `;
    }).join('');

    this.lobbyPlayersList.querySelectorAll('[data-kick-id]').forEach(btn => {
      btn.addEventListener('click', () => {
        const pid = btn.dataset.kickId;
        this.roomSync.kickPlayer(pid);
        this.renderHostLobby();
        this.renderPlayersLobby();
        if (this.libraryUI) this.libraryUI.updateConnectedPlayersDisplay();
      });
    });
  }

  getPastelTint(hex) {
    const map = {
      '#ef4444': '#fee2e2',
      '#0ea5e9': '#e0f2fe',
      '#22c55e': '#dcfce7',
      '#f59e0b': '#fef3c7'
    };
    return map[(hex || '').toLowerCase()] || '#e0f2fe';
  }

  defaultSmileySvg(color = '#0ea5e9') {
    return `
      <svg viewBox="0 0 120 120" style="width: 100%; height: 100%; display: block;">
        <circle cx="34" cy="68" r="10" fill="${color}" opacity="0.28" />
        <circle cx="86" cy="68" r="10" fill="${color}" opacity="0.28" />
        <circle cx="44" cy="52" r="7" fill="#1e293b" />
        <circle cx="76" cy="52" r="7" fill="#1e293b" />
        <circle cx="46" cy="49" r="2.5" fill="#ffffff" />
        <circle cx="78" cy="49" r="2.5" fill="#ffffff" />
        <path d="M 45 72 Q 60 85 75 72" fill="none" stroke="#1e293b" stroke-width="5" stroke-linecap="round" />
      </svg>
    `;
  }

  renderAvatarHtml(avatar, name, color, size = 40) {
    const isPhoto = avatar && (avatar.startsWith('data:') || avatar.startsWith('http'));
    const bg = color || '#0ea5e9';
    const tint = this.getPastelTint(bg);
    if (isPhoto) {
      return `<img src="${avatar}" alt="" style="width: ${size}px; height: ${size}px; border-radius: 50%; object-fit: cover; border: 3px solid ${bg}; flex-shrink: 0;" />`;
    }
    return `<div style="width: ${size}px; height: ${size}px; border-radius: 50%; background: ${tint}; border: 3px solid ${bg}; overflow: hidden; display: inline-flex; align-items: center; justify-content: center; flex-shrink: 0;">${this.defaultSmileySvg(bg)}</div>`;
  }

  updateConnectModalLiveState() {
    this.renderHostLobby();
  }

  getActivePlayersList() {
    const list = [];
    const mobiles = this.roomSync.getConnectedPlayers();

    mobiles.slice(0, 4).forEach((m, idx) => {
      list.push({
        id: m.id,
        name: m.name,
        difficulty: 'normal',
        avatar: m.avatar,
        color: m.color,
        channel: idx,
        isMobile: true,
        mobileRef: m
      });
    });

    if (this.localPlayerEnabled && list.length < 4) {
      list.push({
        id: 'local_pc',
        name: 'Jugador PC',
        difficulty: 'normal',
        avatar: 'avatar-1',
        color: '#2563EB',
        channel: 0,
        isMobile: false
      });
    }

    return list;
  }

  onMobileJoined(mic) {
    console.log('[App] Jugador conectado:', mic);
    this.renderPlayersLobby();
    this.updateConnectModalLiveState();
    if (this.libraryUI) this.libraryUI.updateConnectedPlayersDisplay();
    this.broadcastRoomState();
  }

  onMobileLeft(id) {
    this.renderPlayersLobby();
    this.updateConnectModalLiveState();
    if (this.libraryUI) this.libraryUI.updateConnectedPlayersDisplay();
    this.broadcastRoomState();
  }

  broadcastRoomState() {
    this.roomSync.broadcastToMics(this.roomSync.getRoomState());
  }

  onMobilePitch(id, pitch, vol, isSinging) {
    // Update Discord-style speaking ring in Host Lobby Center Stage
    if (this.viewHostLobby && !this.viewHostLobby.classList.contains('hidden')) {
      const slotEl = document.getElementById(`stage-slot-${id}`);
      const pillEl = document.getElementById(`stage-pill-${id}`);
      if (slotEl) {
        const isActiveVoice = (vol && vol > 0.08) || isSinging;
        if (isActiveVoice) {
          slotEl.classList.add('speaking');
          if (pillEl) {
            if (isSinging && pitch !== null) {
              const noteInfo = this.pitchToNoteInfo(pitch);
              pillEl.textContent = `${noteInfo.name} • ${Math.round(noteInfo.freq)} Hz`;
            } else {
              pillEl.textContent = 'Cantando...';
            }
          }
          if (this.speakingTimers.has(id)) clearTimeout(this.speakingTimers.get(id));
          this.speakingTimers.set(id, setTimeout(() => {
            slotEl.classList.remove('speaking');
            if (pillEl) pillEl.textContent = 'Listo para cantar';
          }, 360));
        }
      }
    }

    if (!this.playersModal.classList.contains('hidden')) {
      // 1. Update individual player card
      const vu = document.getElementById(`lobby-vu-${id}`);
      const txt = document.getElementById(`lobby-txt-${id}`);
      if (vu) vu.style.width = Math.round(vol * 100) + '%';
      if (txt) {
        if (isSinging && pitch !== null) {
          const noteInfo = this.pitchToNoteInfo(pitch);
          txt.textContent = `${noteInfo.name} (${Math.round(noteInfo.freq)} Hz)`;
        } else {
          txt.textContent = 'En espera...';
        }
      }
    }
  }

  pitchToNoteInfo(pitch) {
    const NOTE_NAMES = ['Do (C)', 'Do#', 'Re (D)', 'Re#', 'Mi (E)', 'Fa (F)', 'Fa#', 'Sol (G)', 'Sol#', 'La (A)', 'La#', 'Si (B)'];
    const midi = Math.round(pitch + 60);
    const semitoneInOctave = ((midi % 12) + 12) % 12;
    const noteName = NOTE_NAMES[semitoneInOctave];
    const octave = Math.floor(midi / 12) - 1;
    const freq = 440 * Math.pow(2, (pitch - 9) / 12);
    return { name: `${noteName}${octave}`, semitoneInOctave, freq };
  }

  renderPlayersLobby() {
    const players = this.getActivePlayersList();
    
    if (players.length === 0) {
      this.playersLobbyList.innerHTML = `
        <div style="text-align: center; color: #94A3B8; font-size: 13px; padding: 24px;">
          Ningún móvil conectado todavía.<br>
          Pulsa en <strong>"Conectar"</strong> en el menú para escanear el código QR con el móvil.
        </div>
      `;
      return;
    }

    let html = '';
    players.forEach((p) => {
      html += `
        <div style="background-color: #070B14; border: 2px solid ${p.color}; border-radius: 8px; padding: 12px 16px; display: flex; align-items: center; gap: 14px; transition: all 0.15s ease;">
          ${this.renderAvatarHtml(p.avatar, p.name, p.color, 42)}
          <div style="flex: 1;">
            <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
              <span style="font-weight: 800; font-size: 15px; color: #F8FAFC;">${this.escapeHtml(p.name)}</span>
              <div style="display: flex; align-items: center; gap: 8px;">
                <span id="lobby-txt-${p.id}" style="font-size: 12px; font-weight: 700; color: #38BDF8;">En espera...</span>
                <button class="btn-kick-player" data-id="${p.id}" style="padding: 4px 10px; font-size: 11px; font-weight: 800; border-radius: 4px; border: 1px solid #EF4444; background-color: rgba(239, 68, 68, 0.15); color: #EF4444; cursor: pointer;" title="Expulsar de la partida">
                  Expulsar
                </button>
              </div>
            </div>
            <div style="width: 100%; height: 8px; background-color: #1E293B; border-radius: 4px; overflow: hidden;">
              <div id="lobby-vu-${p.id}" style="width: 0%; height: 100%; background-color: ${p.color}; transition: width 0.05s ease;"></div>
            </div>
          </div>
        </div>
      `;
    });

    this.playersLobbyList.innerHTML = html;

    // Bind kick player action
    this.playersLobbyList.querySelectorAll('.btn-kick-player').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const pid = btn.dataset.id;
        this.roomSync.kickPlayer(pid);
        this.renderPlayersLobby();
        if (this.libraryUI) this.libraryUI.updateConnectedPlayersDisplay();
      });
    });
  }

  promptReadyCheck(song, audioUrl, videoUrl, profiles = [], options = {}) {
    const effectiveProfiles = profiles.length > 0 ? profiles : this.getActivePlayersList();

    if (effectiveProfiles.length === 0) {
      this.openHostLobby();
      return;
    }

    this.pendingGame = { song, audioUrl, videoUrl, profiles: effectiveProfiles, options };
    this.readyPlayers.clear();
    this.skippedPlayers.clear();

    this.clearReadyTimers();
    this.readySecondsLeft = 20;
    this.updateReadyCountdownBadge();

    // Set song info in ready check modal
    if (this.readySongTitle) this.readySongTitle.textContent = song.title;
    if (this.readySongArtist) this.readySongArtist.textContent = song.artist;
    if (this.readySongCover) {
      const coverSrc = song.coverUrl || song.cover;
      if (coverSrc) {
        this.readySongCover.src = (coverSrc.startsWith('blob:') || coverSrc.startsWith('data:')) ? coverSrc : encodeURI(coverSrc);
      } else {
        this.readySongCover.src = 'src/assets/images/svg/music.svg';
      }
      this.readySongCover.onerror = () => {
        this.readySongCover.onerror = null;
        this.readySongCover.src = 'src/assets/images/svg/music.svg';
      };
    }

    // Broadcast ready_check_start to all connected mobile microphones
    this.roomSync.broadcastToMics({
      type: 'ready_check_start',
      songTitle: song.title,
      seconds: this.readySecondsLeft
    });

    this.renderReadyModal();
    this.readyModal.classList.remove('hidden');

    // Start 20-second opt-in countdown
    this.readyInterval = setInterval(() => {
      if (!this.pendingGame) {
        this.clearReadyTimers();
        return;
      }
      this.readySecondsLeft--;
      this.updateReadyCountdownBadge();
      if (this.readySecondsLeft <= 0) {
        this.clearReadyTimers();
        this.confirmAndStartGame(true);
      }
    }, 1000);
  }

  clearReadyTimers() {
    if (this.readyCountdownTimer) {
      clearTimeout(this.readyCountdownTimer);
      this.readyCountdownTimer = null;
    }
    if (this.readyInterval) {
      clearInterval(this.readyInterval);
      this.readyInterval = null;
    }
  }

  updateReadyCountdownBadge() {
    const badge = document.getElementById('ready-countdown-badge');
    if (!badge) return;
    badge.textContent = `${Math.max(0, this.readySecondsLeft)}s`;
    badge.style.background = this.readySecondsLeft <= 5 ? '#f43f5e' : '#9333ea';
  }

  renderReadyModal() {
    if (!this.pendingGame || !this.readyPlayersList) return;

    const profiles = this.pendingGame.profiles;
    this.readyPlayersList.innerHTML = profiles.map((p) => {
      const isReady = this.readyPlayers.has(p.id);
      const isSkipped = this.skippedPlayers.has(p.id);
      const borderColor = isReady ? '#10b981' : (isSkipped ? '#475569' : p.color);
      const statusBg = isReady ? '#10b981' : (isSkipped ? '#334155' : '#272732');
      const statusFg = isReady ? '#ffffff' : (isSkipped ? '#94a3b8' : '#cbd5e1');
      const statusText = isReady ? '¡DENTRO!' : (isSkipped ? 'No participa' : 'Esperando...');

      return `
        <div style="background-color: #1e1e26; border: 3px solid ${borderColor}; border-radius: 18px; padding: 10px 14px; display: flex; align-items: center; justify-content: space-between; opacity: ${isSkipped ? 0.55 : 1}; transition: all 0.2s ease;">
          <div style="display: flex; align-items: center; gap: 12px;">
            ${this.renderAvatarHtml(p.avatar, p.name, p.color, 40)}
            <span class="font-display" style="font-weight: 700; font-size: 17px; color: #ffffff;">${this.escapeHtml(p.name)}</span>
          </div>
          <span class="font-display" style="font-size: 12px; font-weight: 700; padding: 6px 14px; border-radius: 999px; background-color: ${statusBg}; color: ${statusFg};">
            ${statusText}
          </span>
        </div>
      `;
    }).join('');
  }

  checkAllReadyVotes() {
    if (!this.pendingGame) return;
    const allVoted = this.pendingGame.profiles.every(
      p => this.readyPlayers.has(p.id) || this.skippedPlayers.has(p.id)
    );
    if (!allVoted) return;

    this.clearReadyTimers();
    if (this.readyPlayers.size === 0) {
      this.cancelReadyCheck();
      if (this.libraryUI) this.libraryUI.showToast('Ningún jugador confirmó para esta canción.');
      return;
    }

    if (this.btnForceStart) {
      this.btnForceStart.textContent = '¡Listos! Iniciando...';
    }
    this.readyCountdownTimer = setTimeout(() => {
      this.confirmAndStartGame(true);
    }, 600);
  }

  onMobileReady(id) {
    if (!this.pendingGame) return;
    this.skippedPlayers.delete(id);
    this.readyPlayers.add(id);
    this.renderReadyModal();
    this.checkAllReadyVotes();
  }

  onMobileSkip(id) {
    if (!this.pendingGame) return;
    this.readyPlayers.delete(id);
    this.skippedPlayers.add(id);
    this.renderReadyModal();
    this.checkAllReadyVotes();
  }

  confirmAndStartGame(strictOptIn = false) {
    this.clearReadyTimers();
    if (!this.pendingGame) return;

    const game = this.pendingGame;
    let participatingProfiles;

    if (strictOptIn || this.readyPlayers.size > 0) {
      // Only players who confirmed "¡ESTOY DENTRO!" participate in this song
      participatingProfiles = game.profiles.filter(p => this.readyPlayers.has(p.id));
    } else {
      // Host manually clicked "Empezar Ahora" before anyone voted -> include all non-skipped players
      participatingProfiles = game.profiles.filter(p => !this.skippedPlayers.has(p.id));
    }

    if (participatingProfiles.length === 0) {
      this.cancelReadyCheck();
      if (this.libraryUI) this.libraryUI.showToast('Nadie confirmó a tiempo para cantar esta canción.');
      return;
    }

    this.pendingGame = null;
    this.readyModal.classList.add('hidden');

    if (this.btnForceStart) {
      this.btnForceStart.textContent = 'Empezar Ahora';
      this.btnForceStart.style.backgroundColor = '';
    }

    // Broadcast game_started to mobile phones to hide ready overlay
    this.roomSync.broadcastToMics({ type: 'game_started' });

    this.startGame(game.song, game.audioUrl, game.videoUrl, participatingProfiles, game.options);
  }

  cancelReadyCheck() {
    this.clearReadyTimers();

    this.pendingGame = null;
    this.readyModal.classList.add('hidden');

    if (this.btnForceStart) {
      this.btnForceStart.textContent = 'Empezar Ahora';
      this.btnForceStart.style.backgroundColor = '';
    }

    // Broadcast ready_check_cancel to phones
    this.roomSync.broadcastToMics({ type: 'ready_check_cancel' });
  }

  async startGame(song, audioUrl, videoUrl, profiles = [], options = {}) {
    this.currentSong = song;
    this.currentAudioUrl = audioUrl;
    this.currentVideoUrl = videoUrl;
    this.currentOptions = options || {};

    // Use the actual connected players
    const effectiveProfiles = profiles.length > 0 ? profiles : this.getActivePlayersList();

    if (effectiveProfiles.length === 0) {
      alert('Debes conectar al menos un micrófono (móvil o PC) para cantar.');
      return;
    }

    this.activeProfiles = effectiveProfiles;
    this.activeProfiles.forEach(p => {
      p.tolerance = this.pitchTolerance || 1.5;
    });

    // Start PC mic if any player uses it
    const hasLocalPlayer = effectiveProfiles.some(p => !p.isMobile);
    if (hasLocalPlayer) {
      try {
        await this.detector.start();
      } catch (err) {
        alert(`No se pudo acceder al micrófono del PC: ${err.message}`);
        return;
      }
    }

    if (audioUrl) {
      await this.player.loadSource(audioUrl, videoUrl);
    }

    this.engine = new GameEngine(song, this.player, this.detector, effectiveProfiles);
    this.setupHUD(effectiveProfiles);

    this.engine.onScoreUpdate = (playersStats) => {
      for (const stat of playersStats) {
        const scoreEl = document.getElementById(`score-p${stat.index + 1}`);
        const comboEl = document.getElementById(`combo-p${stat.index + 1}`);
        const feedEl = document.getElementById(`feedback-p${stat.index + 1}`);

        if (scoreEl) scoreEl.textContent = stat.score.toString().padStart(6, '0');
        if (comboEl) comboEl.textContent = stat.combo > 1 ? `x${stat.combo}` : '';
        if (feedEl) {
          feedEl.textContent = stat.feedback;
          feedEl.className = 'player-hud-feedback ' + (stat.feedback === 'PERFECTO' ? 'hit' : '');
        }
      }
    };

    this.engine.onStateChange = (state) => {
      if (state === 'finished') {
        this.showResults();
      }
    };

    this.hudSongTitle.textContent = song.title;
    this.hudSongArtist.textContent = song.artist;

    this.viewHome.classList.add('hidden');
    this.viewLibrary.classList.add('hidden');
    this.viewResults.classList.add('hidden');
    this.viewGame.classList.remove('hidden');
    this.renderer.resize();

    if (audioUrl) {
      try {
        await this.player.play();
      } catch (e) {
        console.warn('Auto-play blocked:', e);
      }
    }

    this.engine.start();
    this.startLoop();
  }

  setupHUD(profiles) {
    if (!this.hudPlayersRow) return;
    this.hudPlayersRow.innerHTML = '';
  }

  skipSongIntro() {
    if (!this.engine || !this.engine.song || this.engine.song.notes.length === 0) return;
    const firstNote = this.engine.song.notes[0];
    const target = Math.max(0, firstNote.startTime - 2.5);
    if (this.player.getCurrentTime() < target) {
      this.player.seek(target);
      if (this.btnSkipIntro) {
        this.btnSkipIntro.classList.add('hidden');
      }
    }
  }

  startLoop() {
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
    }

    const tick = () => {
      if (this.engine && this.engine.state === 'playing') {
        const currentTime = this.player.getCurrentTime();
        this.engine.update(currentTime);
        this.renderer.render(this.engine, currentTime);

        // Show "Saltar Intro" button if current song has an intro longer than 8 seconds
        const firstNote = this.engine.song.notes.length > 0 ? this.engine.song.notes[0] : null;
        if (this.btnSkipIntro && firstNote) {
          if (firstNote.startTime > 8 && currentTime < firstNote.startTime - 2.5) {
            this.btnSkipIntro.classList.remove('hidden');
          } else {
            this.btnSkipIntro.classList.add('hidden');
          }
        }
      }
      this.animationFrameId = requestAnimationFrame(tick);
    };

    this.animationFrameId = requestAnimationFrame(tick);
  }

  togglePause() {
    if (!this.engine) return;

    if (this.engine.state === 'playing') {
      this.engine.pause();
    } else if (this.engine.state === 'paused') {
      this.engine.resume();
    }
  }

  renderPodiumStars(count) {
    let html = '';
    for (let i = 1; i <= 5; i++) {
      const isFilled = i <= count;
      const fill = isFilled ? '#FACC15' : '#1E293B';
      const stroke = isFilled ? '#CA8A04' : '#334155';
      html += `<svg viewBox="0 0 24 24" width="22" height="22" fill="${fill}" stroke="${stroke}" stroke-width="1.5"><polygon points="12,2 15.09,8.26 22,9.27 17,14.14 18.18,21.02 12,17.77 5.82,21.02 7,14.14 2,9.27 8.91,8.26"/></svg>`;
    }
    return html;
  }

  showResults() {
    if (!this.engine) return;
    const results = this.engine.getResults();

    // Persist scores in local historical leaderboard
    LeaderboardManager.recordSongResults(results);

    // Sort descending by score
    const sorted = [...results].sort((a, b) => b.score - a.score);
    const mode = this.currentOptions?.mode || 'duelo';

    if (mode === 'equipo' && results.length > 1) {
      const totalTeamScore = results.reduce((acc, r) => acc + (r.score || 0), 0);
      this.resWinnerTitle.textContent = `¡EQUIPO: ${totalTeamScore.toLocaleString()} PUNTOS!`;
    } else if (results.length > 1 && sorted[0].score > sorted[1].score) {
      this.resWinnerTitle.textContent = `¡GANADOR: ${sorted[0].profile.name.toUpperCase()}!`;
    } else if (results.length > 1 && sorted[0].score === sorted[1].score && sorted[0].score > 0) {
      this.resWinnerTitle.textContent = '¡EMPATE!';
    } else {
      this.resWinnerTitle.textContent = '¡ENHORABUENA!';
    }

    this.resultsContainer.innerHTML = sorted.map((r, idx) => {
      const isWinner = (idx === 0 && r.score > 0);
      const stars = Math.min(5, Math.floor(r.score / 20000));

      return `
        <div class="podium-row ${isWinner ? 'winner-row' : ''}" style="border-left-color: ${r.profile.color};">
          <div class="podium-rank-slot">
            ${isWinner ? '<span class="podium-crown" title="Ganador">👑</span>' : `<span class="podium-rank-num">${idx + 1}º</span>`}
          </div>
          <div class="podium-avatar-wrap" style="border-color: ${r.profile.color};">
            ${this.renderAvatarHtml(r.profile.avatar, r.profile.name, r.profile.color, 52)}
          </div>
          <div class="podium-player-meta">
            <div class="podium-name-row">
              <h3 class="podium-player-name">${this.escapeHtml(r.profile.name)}</h3>
              ${isWinner ? '<span class="podium-winner-tag">CAMPEÓN</span>' : ''}
            </div>
            <div class="podium-stars-track">
              ${this.renderPodiumStars(stars)}
            </div>
          </div>
          <div class="podium-score-wrap">
            <span class="podium-score-val" style="color: ${r.profile.color};">${Math.floor(r.score).toLocaleString()}</span>
            <span class="podium-score-sub">${r.accuracy}% Precisión • Max x${r.maxCombo}</span>
          </div>
        </div>
      `;
    }).join('');

    this.viewResults.classList.remove('hidden');
  }

  exitToLibrary() {
    if (this.animationFrameId) {
      cancelAnimationFrame(this.animationFrameId);
      this.animationFrameId = null;
    }

    if (this.player) this.player.stop();
    if (this.detector) this.detector.stop();

    this.engine = null;
    this.viewGame.classList.add('hidden');
    this.viewResults.classList.add('hidden');
    this.viewLibrary.classList.remove('hidden');
    if (this.libraryUI) this.libraryUI.updateConnectedPlayersDisplay();
  }

  renderLeaderboard() {
    if (!this.leaderboardList) return;
    const entries = LeaderboardManager.getLeaderboard();

    if (entries.length === 0) {
      this.leaderboardList.innerHTML = `
        <div style="text-align: center; color: #94A3B8; font-size: 13px; padding: 24px;">
          Todavía no hay puntuaciones registradas.<br>
          ¡Completa canciones para registrar jugadores en el podio!
        </div>
      `;
      return;
    }

    const rankColors = ['#EAB308', '#94A3B8', '#B45309']; // Oro, Plata, Bronce

    this.leaderboardList.innerHTML = entries.map((entry, idx) => {
      const badgeColor = idx < 3 ? rankColors[idx] : '#334155';
      const rankText = idx === 0 ? '1º' : idx === 1 ? '2º' : idx === 2 ? '3º' : `${idx + 1}º`;
      return `
        <div style="background-color: #070B14; border: 1px solid #1E293B; border-radius: 8px; padding: 12px 16px; display: flex; align-items: center; gap: 14px;">
          <div style="width: 32px; height: 32px; border-radius: 50%; background-color: ${badgeColor}; color: #000; font-weight: 800; display: flex; align-items: center; justify-content: center; font-size: 14px; flex-shrink: 0;">
            ${rankText}
          </div>
          ${this.renderAvatarHtml(entry.avatar, entry.name, entry.color, 40)}
          <div style="flex: 1;">
            <div style="font-weight: 800; font-size: 15px; color: #F8FAFC;">${this.escapeHtml(entry.name)}</div>
            <div style="font-size: 12px; color: #94A3B8;">${entry.songsPlayed} ${entry.songsPlayed === 1 ? 'canción cantada' : 'canciones cantadas'} • Récord: <strong style="color: #38BDF8;">${entry.highScore.toLocaleString()} pts</strong></div>
          </div>
          <div style="text-align: right;">
            <div style="font-size: 18px; font-weight: 800; color: #38BDF8;">${entry.totalScore.toLocaleString()}</div>
            <div style="font-size: 10px; font-weight: 700; color: #64748B;">TOTAL ACUMULADO</div>
          </div>
        </div>
      `;
    }).join('');
  }

  escapeHtml(str) {
    return (str || '').replace(/[&<>"']/g, m => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
    })[m]);
  }
}

window.addEventListener('DOMContentLoaded', () => {
  new App();
});
