/**
 * Minimal, zero-dependency MQTT 3.1.1 client over WebSocket (WSS).
 * Designed for ultra-low-latency cross-network communication (4G/5G <-> Wi-Fi)
 * without requiring WebRTC NAT traversal or TURN servers.
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

export const MQTT_BROKERS = [
  'wss://broker.hivemq.com:8884/mqtt',
  'wss://broker.emqx.io:8084/mqtt'
];

function encodeVarInt(num) {
  const bytes = [];
  let x = num;
  do {
    let encodedByte = x % 128;
    x = Math.floor(x / 128);
    if (x > 0) encodedByte |= 128;
    bytes.push(encodedByte);
  } while (x > 0);
  return bytes;
}

function encodeString(str) {
  const utf8 = textEncoder.encode(str);
  const out = new Uint8Array(2 + utf8.length);
  out[0] = (utf8.length >> 8) & 0xff;
  out[1] = utf8.length & 0xff;
  out.set(utf8, 2);
  return out;
}

function concatUint8(...arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

export class MqttWssClient {
  constructor({ brokerIndex = 0, clientId, onConnect, onMessage, onClose, onError } = {}) {
    this.brokerIndex = brokerIndex >= 0 && brokerIndex < MQTT_BROKERS.length ? brokerIndex : 0;
    this.clientId = clientId || ('hs_' + Math.random().toString(36).substring(2, 10));
    this.onConnect = onConnect;
    this.onMessage = onMessage;
    this.onClose = onClose;
    this.onError = onError;

    this.ws = null;
    this.isConnected = false;
    this.isDestroyed = false;
    this.packetId = 1;
    this.subscriptions = new Set();
    this.pingTimer = null;
    this.reconnectTimer = null;
    this.connectTimeout = null;
    this.reconnectAttempts = 0;
    this.rxBuffer = new Uint8Array(0);
  }

  getBrokerIndex() {
    return this.brokerIndex;
  }

  connect() {
    if (this.isDestroyed) return;
    this.cleanupSocket();

    const url = MQTT_BROKERS[this.brokerIndex];
    try {
      this.ws = new WebSocket(url, 'mqtt');
      this.ws.binaryType = 'arraybuffer';
    } catch (err) {
      if (this.onError) this.onError(err);
      this.scheduleReconnect(true);
      return;
    }

    // Failover quickly if broker doesn't respond within 4.5s
    this.connectTimeout = setTimeout(() => {
      if (!this.isConnected && !this.isDestroyed) {
        this.cleanupSocket();
        this.scheduleReconnect(true);
      }
    }, 4500);

    this.ws.onopen = () => {
      if (this.isDestroyed) return;
      this.sendConnectPacket();
    };

    this.ws.onmessage = (event) => {
      if (this.isDestroyed) return;
      const chunk = new Uint8Array(event.data);
      this.rxBuffer = concatUint8(this.rxBuffer, chunk);
      this.processRxBuffer();
    };

    this.ws.onerror = (err) => {
      if (this.onError) this.onError(err);
    };

    this.ws.onclose = () => {
      const wasConnected = this.isConnected;
      this.isConnected = false;
      this.stopPing();
      if (this.connectTimeout) {
        clearTimeout(this.connectTimeout);
        this.connectTimeout = null;
      }
      if (wasConnected && this.onClose) {
        this.onClose();
      }
      if (!this.isDestroyed) {
        this.scheduleReconnect(!wasConnected);
      }
    };
  }

  sendConnectPacket() {
    const protocolName = encodeString('MQTT');
    const protocolLevel = new Uint8Array([4]); // MQTT 3.1.1
    const connectFlags = new Uint8Array([0x02]); // Clean Session = 1
    const keepAlive = new Uint8Array([0x00, 30]); // 30 seconds
    const clientIdBytes = encodeString(this.clientId);

    const payload = concatUint8(protocolName, protocolLevel, connectFlags, keepAlive, clientIdBytes);
    const remaining = new Uint8Array(encodeVarInt(payload.length));
    const header = new Uint8Array([0x10]); // CONNECT

    this.sendRaw(concatUint8(header, remaining, payload));
  }

  subscribe(topic) {
    this.subscriptions.add(topic);
    if (!this.isConnected) return;
    this.sendSubscribePacket(topic);
  }

  sendSubscribePacket(topic) {
    const pid = this.packetId++;
    if (this.packetId > 65535) this.packetId = 1;

    const pidBytes = new Uint8Array([(pid >> 8) & 0xff, pid & 0xff]);
    const topicBytes = encodeString(topic);
    const qosByte = new Uint8Array([0x00]); // QoS 0

    const payload = concatUint8(pidBytes, topicBytes, qosByte);
    const remaining = new Uint8Array(encodeVarInt(payload.length));
    const header = new Uint8Array([0x82]); // SUBSCRIBE (fixed flags 0010)

    this.sendRaw(concatUint8(header, remaining, payload));
  }

  publish(topic, message) {
    if (!this.isConnected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
    const str = typeof message === 'string' ? message : JSON.stringify(message);
    const topicBytes = encodeString(topic);
    const msgBytes = textEncoder.encode(str);
    const payload = concatUint8(topicBytes, msgBytes);
    const remaining = new Uint8Array(encodeVarInt(payload.length));
    const header = new Uint8Array([0x30]); // PUBLISH QoS 0, retain 0

    this.sendRaw(concatUint8(header, remaining, payload));
    return true;
  }

  sendRaw(bytes) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      try {
        this.ws.send(bytes);
      } catch (e) {}
    }
  }

  processRxBuffer() {
    while (this.rxBuffer.length >= 2) {
      const byte0 = this.rxBuffer[0];
      const packetType = (byte0 >> 4) & 0x0f;

      // Decode Variable Byte Integer for Remaining Length
      let multiplier = 1;
      let remainingLength = 0;
      let idx = 1;
      let encodedByte = 0;
      let completeLength = true;

      do {
        if (idx >= this.rxBuffer.length) {
          completeLength = false;
          break;
        }
        encodedByte = this.rxBuffer[idx++];
        remainingLength += (encodedByte & 127) * multiplier;
        multiplier *= 128;
      } while ((encodedByte & 128) !== 0 && idx <= 4);

      if (!completeLength) break;

      const totalPacketLen = idx + remainingLength;
      if (this.rxBuffer.length < totalPacketLen) break;

      const body = this.rxBuffer.subarray(idx, totalPacketLen);
      this.rxBuffer = this.rxBuffer.subarray(totalPacketLen);

      this.handlePacket(packetType, byte0 & 0x0f, body);
    }
  }

  handlePacket(packetType, flags, body) {
    if (packetType === 2) {
      // CONNACK
      const returnCode = body.length >= 2 ? body[1] : 1;
      if (returnCode === 0) {
        if (this.connectTimeout) {
          clearTimeout(this.connectTimeout);
          this.connectTimeout = null;
        }
        this.isConnected = true;
        this.reconnectAttempts = 0;
        this.startPing();

        // Resubscribe to all topics
        for (const topic of this.subscriptions) {
          this.sendSubscribePacket(topic);
        }

        if (this.onConnect) this.onConnect(this.brokerIndex);
      } else {
        this.cleanupSocket();
        this.scheduleReconnect(true);
      }
    } else if (packetType === 3) {
      // PUBLISH
      if (body.length < 2) return;
      const topicLen = (body[0] << 8) | body[1];
      let offset = 2 + topicLen;
      if (offset > body.length) return;

      const topic = textDecoder.decode(body.subarray(2, offset));
      const qos = (flags >> 1) & 0x03;
      if (qos > 0) offset += 2; // Skip Packet Identifier if QoS 1/2

      const payloadText = textDecoder.decode(body.subarray(offset));
      if (this.onMessage) {
        this.onMessage(topic, payloadText);
      }
    }
    // SUBACK (9) and PINGRESP (13) require no action
  }

  startPing() {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      if (this.isConnected) {
        this.sendRaw(new Uint8Array([0xc0, 0x00])); // PINGREQ
      }
    }, 18000);
  }

  stopPing() {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  scheduleReconnect(switchBroker = false) {
    if (this.isDestroyed) return;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);

    if (switchBroker) {
      this.brokerIndex = (this.brokerIndex + 1) % MQTT_BROKERS.length;
    }

    const delay = Math.min(4000, 600 + this.reconnectAttempts * 500);
    this.reconnectAttempts++;
    this.reconnectTimer = setTimeout(() => {
      this.connect();
    }, delay);
  }

  cleanupSocket() {
    this.stopPing();
    if (this.connectTimeout) {
      clearTimeout(this.connectTimeout);
      this.connectTimeout = null;
    }
    this.rxBuffer = new Uint8Array(0);
    if (this.ws) {
      try {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onerror = null;
        this.ws.onclose = null;
        this.ws.close();
      } catch (e) {}
      this.ws = null;
    }
  }

  destroy() {
    this.isDestroyed = true;
    this.isConnected = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.cleanupSocket();
  }
}
