// 서버 연결. 끊기면 알아서 다시 잇는다.

const PING_MS = 10_000;
const SILENCE_MS = 25_000;
const GIVE_UP_MS = 40_000;

/**
 * hello()는 (다시) 연결될 때마다 첫 메시지로 보낸다.
 * onStatus: 'open' 연결됨, 'retry' 다시 잇는 중, 'lost' 포기
 */
export function connect(path, { hello, onMessage, onStatus }) {
  const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${path}`;
  let ws = null;
  let closed = false;
  let downSince = Date.now();
  let delay = 500;
  let lastSeen = 0;
  let retry = 0;

  const open = () => {
    const current = new WebSocket(url);
    ws = current;
    lastSeen = Date.now();
    current.onopen = () => {
      downSince = 0;
      delay = 500;
      current.send(JSON.stringify({ type: 'hello', ...hello() }));
      onStatus('open');
    };
    current.onmessage = ({ data }) => {
      lastSeen = Date.now();
      if (closed || current !== ws || data === 'pong') return;
      onMessage(JSON.parse(data));
    };
    current.onclose = () => {
      if (current === ws) dropped();
    };
  };

  const dropped = () => {
    ws = null;
    if (closed) return;
    downSince ||= Date.now();
    if (Date.now() - downSince > GIVE_UP_MS) {
      close();
      onStatus('lost');
      return;
    }
    onStatus('retry');
    retry = setTimeout(open, delay);
    delay = Math.min(delay * 2, 5000);
  };

  const heartbeat = setInterval(() => {
    if (!ws) return;
    if (Date.now() - lastSeen > SILENCE_MS) {
      const dead = ws;
      dropped();
      dead.close();
    } else if (ws.readyState === WebSocket.OPEN) {
      ws.send('ping');
    }
  }, PING_MS);

  const close = () => {
    closed = true;
    clearInterval(heartbeat);
    clearTimeout(retry);
    ws?.close();
  };

  open();

  return {
    send: (message) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    },
    close,
  };
}
