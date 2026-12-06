import { getWebSocketUrl } from './apiBase';

export interface RealtimeServerEvent {
  type: string;
  deviceId?: string;
  roomCode?: string;
  viewerId?: string;
  role?: 'offer' | 'answer';
  serverTimeMs?: number;
}

type EventListener = (event: RealtimeServerEvent) => void;
type ReconnectListener = () => void;

const eventListeners = new Set<EventListener>();
const reconnectListeners = new Set<ReconnectListener>();

let socket: WebSocket | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let reconnectAttempt = 0;
let hasConnectedOnce = false;

function clearTimers(): void {
  if (reconnectTimer !== null) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (pingTimer !== null) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
}

function scheduleReconnect(): void {
  if (eventListeners.size === 0 && reconnectListeners.size === 0) return;
  if (reconnectTimer !== null) return;
  const delayMs = Math.min(5000, 800 * Math.pow(1.6, reconnectAttempt));
  reconnectAttempt += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    ensureConnected();
  }, delayMs);
}

function ensureConnected(): void {
  if (typeof window === 'undefined') return;
  if (
    socket &&
    (socket.readyState === WebSocket.OPEN || socket.readyState === WebSocket.CONNECTING)
  ) {
    return;
  }

  clearTimers();
  let ws: WebSocket;
  try {
    ws = new WebSocket(getWebSocketUrl());
  } catch {
    scheduleReconnect();
    return;
  }
  socket = ws;

  ws.onopen = () => {
    if (socket !== ws) return;
    reconnectAttempt = 0;
    pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: 'ping' }));
        } catch {
          // Ignore send errors
        }
      }
    }, 25_000);

    if (hasConnectedOnce) {
      for (const listener of [...reconnectListeners]) {
        try {
          listener();
        } catch {
          // Ignore subscriber errors
        }
      }
    }
    hasConnectedOnce = true;
  };

  ws.onmessage = (evt) => {
    if (socket !== ws) return;
    try {
      const data = JSON.parse(String(evt.data)) as RealtimeServerEvent;
      if (!data || typeof data.type !== 'string' || data.type === 'pong') return;
      for (const listener of [...eventListeners]) {
        try {
          listener(data);
        } catch {
          // Ignore subscriber errors
        }
      }
    } catch {
      // Ignore malformed frames
    }
  };

  ws.onclose = () => {
    if (socket !== ws) return;
    socket = null;
    clearTimers();
    scheduleReconnect();
  };

  ws.onerror = () => {
    // onclose will handle reconnect
  };
}

export function subscribeRealtimeEvents(
  onEvent: EventListener,
  onReconnect?: ReconnectListener,
): () => void {
  eventListeners.add(onEvent);
  if (onReconnect) {
    reconnectListeners.add(onReconnect);
  }
  ensureConnected();

  return () => {
    eventListeners.delete(onEvent);
    if (onReconnect) {
      reconnectListeners.delete(onReconnect);
    }
  };
}
