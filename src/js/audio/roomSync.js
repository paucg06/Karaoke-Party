/**
 * Hybrid Cross-Network Room Synchronization Manager.
 * Primary: MQTT over WSS (instant ~250ms connection across 4G/5G, Wi-Fi, CGNAT, iOS/Android).
 * Fallbacks: WebRTC PeerJS (with STUN pool) + BroadcastChannel (same-device testing).
 */

import { MqttWssClient } from './mqttClient.js';

const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' },
  { urls: 'stun:stun2.l.google.com:19302' },
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:openrelay.metered.ca:80' },
  { urls: 'turn:openrelay.metered.ca:80', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'turn:openrelay.metered.ca:443', username: 'openrelayproject', credential: 'openrelayproject' },
  { urls: 'turn:openrelay.metered.ca:443?transport=tcp', username: 'openrelayproject', credential: 'openrelayproject' }
];

export class RoomSync {
  constructor(roomId, onPlayerJoin, onPlayerLeave, onPlayerPitch, onPlayerReady, onStatusChange = null, onPlayerSkip = null) {
    this.roomId = roomId || 'hs-' + Math.random().toString(36).substring(2, 8);
    this.onPlayerJoin = onPlayerJoin;
    this.onPlayerLeave = onPlayerLeave;
    this.onPlayerPitch = onPlayerPitch;
    this.onPlayerReady = onPlayerReady;
    this.onStatusChange = onStatusChange;
    this.onPlayerSkip = onPlayerSkip;

    this.topicToHost = `hitsing/v1/${this.roomId}/host`;
    this.topicToMics = `hitsing/v1/${this.roomId}/mics`;

    this.mqtt = null;
    this.brokerIndex = 0;
    this.isMqttReady = false;

    this.peer = null;
    this.isPeerReady = false;
    this.broadcastChannel = null;

    this.connections = new Map(); // peerId -> DataConnection
    this.peerToPlayer = new Map(); // peerId -> playerId
    this.playerToPeer = new Map(); // playerId -> peerId
    this.connectedMics = new Map(); // playerId -> { id, name, avatar, color, pitch, volume, isSinging, lastSeen }
    this.heartbeatTimer = null;

    this.init();
    this.startHeartbeat();
  }

  getBrokerIndex() {
    return this.brokerIndex;
  }

  isReady() {
    return this.isMqttReady || this.isPeerReady;
  }

  notifyStatus() {
    if (this.onStatusChange) {
      this.onStatusChange({
        ready: this.isReady(),
        mqttReady: this.isMqttReady,
        peerReady: this.isPeerReady,
        brokerIndex: this.brokerIndex,
        playerCount: this.connectedMics.size
      });
    }
  }

  startHeartbeat() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      // Send ping to all connected clients
      this.broadcastToMics({ type: 'ping', time: now });

      // Check for stale/disconnected clients (90s tolerance so brief screen locks or app switches never drop singers)
      for (const [playerId, player] of this.connectedMics) {
        if (now - (player.lastSeen || 0) > 90000) {
          console.warn('[RoomSync] Timeout jugador inactivo detectado:', player.name, playerId);
          this.removePlayer(playerId, false);
        }
      }
    }, 3000);
  }

  init() {
    // 1. BroadcastChannel for same-device local testing
    try {
      this.broadcastChannel = new BroadcastChannel(`karaoke_room_${this.roomId}`);
      this.broadcastChannel.onmessage = (e) => this.handleMessage(e.data, 'broadcast');
    } catch (e) {
      console.warn('BroadcastChannel fallback:', e);
    }

    // 2. Primary: MQTT over WSS (works on 4G/5G/Wi-Fi across any NAT instantaneously)
    this.initMqtt();

    // 3. Secondary Fallback: PeerJS WebRTC
    this.initPeerJS();
  }

  initMqtt() {
    this.mqtt = new MqttWssClient({
      brokerIndex: this.brokerIndex,
      clientId: `hs_host_${this.roomId}_${Math.random().toString(36).substring(2, 6)}`,
      onConnect: (bIdx) => {
        this.brokerIndex = bIdx;
        this.isMqttReady = true;
        console.log('[RoomSync] Canal instantáneo WSS listo (broker', bIdx, '). Sala:', this.roomId);
        this.mqtt.subscribe(this.topicToHost);
        // Announce host is online to any waiting phones
        this.mqtt.publish(this.topicToMics, this.getRoomState());
        this.notifyStatus();
      },
      onMessage: (_topic, payloadText) => {
        try {
          const data = JSON.parse(payloadText);
          this.handleMessage(data, 'mqtt');
        } catch (e) {}
      },
      onClose: () => {
        this.isMqttReady = false;
        this.notifyStatus();
      },
      onError: () => {}
    });
    this.mqtt.connect();
  }

  initPeerJS() {
    if (typeof window.Peer === 'undefined') {
      return;
    }

    try {
      this.peer = new window.Peer(this.roomId, {
        debug: 0,
        config: { iceServers: ICE_SERVERS }
      });

      this.peer.on('open', (id) => {
        this.isPeerReady = true;
        console.log('[RoomSync] Canal WebRTC respaldo listo. ID:', id);
        this.notifyStatus();
      });

      this.peer.on('connection', (conn) => {
        this.connections.set(conn.peer, conn);

        conn.on('open', () => {
          conn.send(this.getRoomState());
        });

        conn.on('data', (data) => {
          if (data && data.id) {
            this.peerToPlayer.set(conn.peer, data.id);
            this.playerToPeer.set(data.id, conn.peer);
          }
          this.handleMessage(data, conn.peer);
        });

        conn.on('close', () => {
          this.connections.delete(conn.peer);
          const pid = this.peerToPlayer.get(conn.peer);
          this.peerToPlayer.delete(conn.peer);
          if (pid) {
            this.playerToPeer.delete(pid);
            // Only remove if player isn't actively sending via MQTT
            const p = this.connectedMics.get(pid);
            if (p && p.transport === 'peer') {
              this.removePlayer(pid, false);
            }
          }
        });

        conn.on('error', () => {});
      });

      this.peer.on('error', (err) => {
        // Non-fatal because MQTT WSS is primary
        if (err && err.type === 'unavailable-id') {
          console.log('[RoomSync] PeerJS ID temporalmente ocupado tras recarga; operando vía WSS.');
        }
      });
    } catch (err) {
      console.warn('[RoomSync] PeerJS fallback no disponible:', err);
    }
  }

  handleMessage(data, sourceId) {
    if (!data || !data.type) return;

    const playerId = data.id || sourceId;
    const transport = sourceId === 'mqtt' ? 'mqtt' : (sourceId === 'broadcast' ? 'broadcast' : 'peer');

    if (data.type === 'hello' || data.type === 'request_state') {
      // Phone just opened the page: immediately reply with room_state so it knows host is online
      this.broadcastToMics(this.getRoomState());
      return;
    }

    if (data.type === 'player_join') {
      let player = this.connectedMics.get(playerId);
      if (player) {
        // Mutate in-place so active GameEngine mobileRef stays live across reconnects
        player.name = data.name || player.name || 'Cantante';
        if (data.avatar !== undefined) player.avatar = data.avatar;
        player.color = data.color || player.color || '#ef4444';
        player.transport = transport;
        player.lastSeen = Date.now();
      } else {
        player = {
          id: playerId,
          name: data.name || 'Cantante',
          avatar: data.avatar || null,
          color: data.color || '#ef4444',
          pitch: null,
          volume: 0,
          isSinging: false,
          transport,
          lastSeen: Date.now()
        };
        this.connectedMics.set(playerId, player);
      }
      console.log('[RoomSync] Jugador conectado:', player.name, playerId, `(${transport})`);
      this.broadcastToMics(this.getRoomState());
      this.notifyStatus();
      if (this.onPlayerJoin) this.onPlayerJoin(player);
    } else if (data.type === 'player_leave') {
      this.removePlayer(playerId, false);
    } else if (data.type === 'player_pitch') {
      const player = this.connectedMics.get(playerId);
      if (player) {
        player.pitch = data.pitch;
        player.volume = data.volume || 0;
        player.isSinging = !!data.isSinging;
        player.lastSeen = Date.now();
        if (this.onPlayerPitch) {
          this.onPlayerPitch(playerId, data.pitch, data.volume, data.isSinging);
        }
      }
    } else if (data.type === 'pong' || data.type === 'player_pong') {
      const player = this.connectedMics.get(playerId);
      if (player) {
        player.lastSeen = Date.now();
      }
    } else if (data.type === 'player_ready') {
      const player = this.connectedMics.get(playerId);
      if (player) player.lastSeen = Date.now();
      if (this.onPlayerReady) {
        this.onPlayerReady(playerId);
      }
    } else if (data.type === 'player_skip') {
      const player = this.connectedMics.get(playerId);
      if (player) player.lastSeen = Date.now();
      if (this.onPlayerSkip) {
        this.onPlayerSkip(playerId);
      }
    }
  }

  removePlayer(playerId, sendKick = false) {
    if (sendKick) {
      this.broadcastToMics({
        type: 'kicked',
        targetId: playerId,
        reason: 'Expulsado por el Administrador'
      });
    }

    const peerId = this.playerToPeer.get(playerId);
    if (peerId) {
      const conn = this.connections.get(peerId);
      if (conn) {
        setTimeout(() => {
          try { conn.close(); } catch (e) {}
        }, 100);
      }
      this.connections.delete(peerId);
      this.peerToPlayer.delete(peerId);
      this.playerToPeer.delete(playerId);
    }

    const existed = this.connectedMics.delete(playerId);
    if (existed) {
      this.broadcastToMics(this.getRoomState());
      this.notifyStatus();
      if (this.onPlayerLeave) this.onPlayerLeave(playerId);
    }
  }

  broadcastToMics(msg) {
    // 1. Primary: MQTT WSS
    if (this.mqtt && this.mqtt.isConnected) {
      this.mqtt.publish(this.topicToMics, msg);
    }

    // 2. Fallback: PeerJS
    for (const [peerId, conn] of this.connections) {
      if (conn && conn.open) {
        try {
          conn.send(msg);
        } catch (e) {}
      }
    }

    // 3. Same-device BroadcastChannel
    if (this.broadcastChannel) {
      try {
        this.broadcastChannel.postMessage(msg);
      } catch (e) {}
    }
  }

  getRoomState() {
    return {
      type: 'room_state',
      takenColors: Array.from(this.connectedMics.values()).map(p => p.color),
      takenAvatars: Array.from(this.connectedMics.values()).map(p => p.avatar),
      playerCount: this.connectedMics.size,
      hostReady: true
    };
  }

  kickPlayer(playerId) {
    this.removePlayer(playerId, true);
  }

  getConnectedPlayers() {
    return Array.from(this.connectedMics.values());
  }

  destroy() {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.mqtt) this.mqtt.destroy();
    if (this.peer) {
      try { this.peer.destroy(); } catch (e) {}
    }
    if (this.broadcastChannel) {
      try { this.broadcastChannel.close(); } catch (e) {}
    }
  }
}
