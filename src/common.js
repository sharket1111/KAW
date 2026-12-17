// 로비와 방이 같이 쓰는 것들

export const MAX_PLAYERS = 8;
export const MAX_ROOMS = 200;
const MAX_MESSAGE = 1000;

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // 헷갈리는 I, L, O, 0, 1 제외
export const CODE_PATTERN = /^[A-HJKMNP-Z2-9]{5}$/;

export function randomCode() {
  const bytes = crypto.getRandomValues(new Uint32Array(5));
  return [...bytes].map((b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
}

/** 제어 문자와 안 보이는 글자를 빼고 한 줄로 만든다 */
export function cleanText(raw, max) {
  const text = typeof raw === 'string' ? raw : '';
  const visible = text.normalize('NFC').replace(/[\p{C}ᅟᅠㅤﾠ]/gu, ' ');
  return [...visible.replace(/\s+/g, ' ').trim()].slice(0, max).join('');
}

/** 브라우저가 가진 비밀 키에서 남에게 보여도 되는 id를 만든다 */
export async function publicId(key) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key));
  return [...new Uint8Array(hash).slice(0, 5)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function validKey(key) {
  return typeof key === 'string' && key.length >= 16 && key.length <= 64;
}

export function playerName(raw, id) {
  return cleanText(raw, 8) || `손님${parseInt(id.slice(0, 4), 16) % 1000}`;
}

/** 방 설정은 정해진 값만 받는다 */
export function cleanSettings(raw) {
  const pick = (value, options, fallback) => (options.includes(value) ? value : fallback);
  return {
    seconds: pick(raw?.seconds, [10, 15, 30], 15),
    lives: pick(raw?.lives, [1, 3, 5], 3),
    banKiller: raw?.banKiller !== false,
  };
}

export function parseMessage(raw) {
  if (typeof raw !== 'string' || raw.length > MAX_MESSAGE) return null;
  try {
    const message = JSON.parse(raw);
    return message && typeof message.type === 'string' ? message : null;
  } catch {
    return null;
  }
}

export function send(ws, message) {
  try {
    ws.send(typeof message === 'string' ? message : JSON.stringify(message));
  } catch {
    // 이미 닫힌 연결이면 곧 close 이벤트가 온다
  }
}

export function close(ws, reason = '') {
  try {
    ws.close(1000, reason);
  } catch {
    // 이미 닫힘
  }
}

/** 정해진 시간 안에 몇 번까지만 허용한다 */
export class RateLimit {
  constructor(count, ms) {
    this.count = count;
    this.ms = ms;
    this.times = new Map();
  }

  allow(id) {
    const now = Date.now();
    const recent = (this.times.get(id) ?? []).filter((t) => now - t < this.ms);
    const ok = recent.length < this.count;
    if (ok) recent.push(now);
    this.times.set(id, recent);
    if (this.times.size > 500) {
      for (const [key, times] of this.times) if (now - times.at(-1) >= this.ms) this.times.delete(key);
    }
    return ok;
  }
}

/** 도배 방지: 5초에 5번까지, 같은 말은 10초 안에 두 번까지 */
export class ChatGuard {
  constructor() {
    this.rate = new RateLimit(5, 5000);
    this.repeat = new RateLimit(2, 10000);
  }

  /** 보내도 되면 { text }, 아니면 { blocked: true } */
  check(id, raw) {
    const text = cleanText(raw, 100);
    if (!text) return {};
    if (!this.repeat.allow(`${id}:${text}`) || !this.rate.allow(id)) return { blocked: true };
    return { text };
  }
}

/** 방 목록을 맡는 로비는 하나뿐이다 */
export function lobbyOf(env) {
  return env.LOBBY.get(env.LOBBY.idFromName('main'));
}

export function roomOf(env, code) {
  return env.ROOM.get(env.ROOM.idFromName(code));
}
