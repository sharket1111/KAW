// 방 하나. 들어온 사람, 설정, 채팅, 게임 진행을 맡는다.
// 대기 중에는 서버가 잠들 수 있어서, 방 정보는 저장소에, 사람 정보는 연결에 붙여 둔다.

import { DurableObject } from 'cloudflare:workers';
import {
  ChatGuard, RateLimit,
  cleanSettings, close, lobbyOf, parseMessage, playerName, publicId, send, validKey,
} from './common.js';
import { getDictionary } from './dictionary.js';
import { Game } from './game.js';

const MAX_SOCKETS = 30;
const EMPTY_MS = 60_000; // 아무도 없는 방을 지우기까지
const CHECK_MS = 120_000; // 사람이 있는 방도 가끔 확인한다
const REJOIN_PLAYING_MS = 20_000;
const REJOIN_WAITING_MS = 8_000;

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.members = new Map(); // id → { id, name, joined, conn, ws, online, timer }
    this.game = null;
    // 같은 통로로 보내야 로비가 순서대로 받는다 (마지막 소식 다음에 삭제)
    this.lobby = lobbyOf(env);
    this.chat = new ChatGuard();
    this.typing = new RateLimit(20, 1000);
    this.wrongPasswords = new RateLimit(20, 60_000);
    this.reported = '';
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      this.meta = (await ctx.storage.get('meta')) ?? null;
      const joined = ctx.getWebSockets()
        .map((ws) => ({ ws, me: ws.deserializeAttachment() }))
        .filter(({ me }) => me)
        .sort((a, b) => a.me.joined - b.me.joined);
      for (const { ws, me } of joined) this.members.set(me.id, { ...me, ws, online: true, timer: null });
    });
  }

  /** 로비가 방을 만들 때 부른다. 이미 쓰는 코드면 false */
  async setup({ code, title, password, max, settings }) {
    if (this.meta) return false;
    this.meta = { code, title, password, max, settings, hostId: null, kicked: [], created: Date.now() };
    await this.save();
    await this.ctx.storage.setAlarm(Date.now() + EMPTY_MS);
    return true;
  }

  save() {
    return this.ctx.storage.put('meta', this.meta);
  }

  /** 서버가 재시작되면 나갔다는 소식 없이 모두 끊길 수 있어서, 빈 방인지 주기적으로 확인한다 */
  async alarm() {
    if (!this.meta) return;
    if ([...this.members.values()].some((m) => m.online)) {
      await this.ctx.storage.setAlarm(Date.now() + CHECK_MS);
    } else {
      await this.destroy();
    }
  }

  async destroy() {
    const { code } = this.meta;
    this.game?.stop();
    this.game = null;
    this.meta = null;
    for (const member of this.members.values()) clearTimeout(member.timer);
    this.members.clear();
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    await this.lobby.removeRoom(code);
  }

  /* ---------- 연결 ---------- */

  async fetch(request) {
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return new Response('Full', { status: 503 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server, [new URL(request.url).pathname.split('/').at(-1)]);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    const message = parseMessage(raw);
    if (!message) return;
    const tag = ws.deserializeAttachment();
    if (!tag) {
      if (message.type === 'hello') await this.hello(ws, message);
      return;
    }
    const me = this.members.get(tag.id);
    if (me?.conn === tag.conn) await this.receive(me, message);
  }

  refuse(ws, reason) {
    send(ws, { type: 'refused', reason });
    close(ws, reason);
  }

  async hello(ws, message) {
    if (!validKey(message.key)) {
      close(ws);
      return;
    }
    const id = await publicId(message.key);
    if (!this.meta) {
      this.refuse(ws, 'gone');
      const [code] = this.ctx.getTags(ws);
      await this.lobby.removeRoom(code);
      return;
    }

    const conn = crypto.randomUUID();
    let me = this.members.get(id);
    if (me) {
      // 새로고침했거나 연결이 끊겼다 돌아온 사람
      clearTimeout(me.timer);
      if (me.ws && me.online) {
        send(me.ws, { type: 'refused', reason: 'replaced' });
        close(me.ws);
      }
      Object.assign(me, { ws, conn, online: true, timer: null });
    } else {
      if (this.meta.kicked.includes(id)) return this.refuse(ws, 'kicked');
      if (this.meta.password && message.password !== this.meta.password) {
        if (message.password && !this.wrongPasswords.allow('all')) return this.refuse(ws, 'wait');
        return this.refuse(ws, message.password ? 'wrong-password' : 'password');
      }
      if (this.members.size >= this.meta.max) return this.refuse(ws, 'full');
      me = { id, name: playerName(message.name, id), joined: Date.now(), ws, conn, online: true, timer: null };
      this.members.set(id, me);
      this.notice(`${me.name}님이 들어왔어요.`, id);
    }
    ws.serializeAttachment({ id, name: me.name, joined: me.joined, conn });
    if (!this.meta.hostId || !this.members.has(this.meta.hostId)) {
      this.meta.hostId = id;
      await this.save();
    }
    send(ws, { type: 'welcome', id, name: me.name });
    this.publish();
  }

  async webSocketClose(ws) {
    close(ws);
    const tag = ws.deserializeAttachment();
    const me = tag && this.members.get(tag.id);
    if (!me || me.conn !== tag.conn || !me.online) return;
    me.online = false;
    me.ws = null;
    const playing = this.game && this.game.player(me.id)?.rank === null;
    me.timer = setTimeout(() => this.remove(me.id), playing ? REJOIN_PLAYING_MS : REJOIN_WAITING_MS);
    await this.ctx.storage.setAlarm(Date.now() + EMPTY_MS);
    this.publish();
  }

  webSocketError(ws) {
    return this.webSocketClose(ws);
  }

  async remove(id, notice = '님이 나갔어요.') {
    const me = this.members.get(id);
    if (!me) return;
    clearTimeout(me.timer);
    this.members.delete(id);
    if (me.ws) close(me.ws);
    if (this.members.size === 0) {
      await this.destroy();
      return;
    }
    this.notice(me.name + notice);
    if (this.meta.hostId === id) {
      const next = [...this.members.values()].find((m) => m.online) ?? [...this.members.values()][0];
      this.meta.hostId = next.id;
      this.notice(`이제 ${next.name}님이 방장이에요.`);
      await this.save();
    }
    this.game?.leave(id);
    this.publish();
  }

  /* ---------- 받은 메시지 ---------- */

  async receive(me, message) {
    const isHost = this.meta.hostId === me.id;
    switch (message.type) {
      case 'chat': {
        const { text, blocked } = this.chat.check(me.id, message.text);
        if (blocked) send(me.ws, { type: 'error', reason: 'spam' });
        else if (text) this.broadcast({ type: 'chat', id: me.id, name: me.name, text });
        break;
      }
      case 'word': {
        const word = String(message.word ?? '').slice(0, 20);
        const reason = this.game ? this.game.submit(me.id, word) : 'turn';
        if (reason) send(me.ws, { type: 'reject', reason, word });
        break;
      }
      case 'typing': {
        const game = this.game;
        if (game?.phase !== 'playing' || game.players[game.turn].id !== me.id || !this.typing.allow(me.id)) break;
        const text = String(message.text ?? '').slice(0, 12);
        this.broadcast({ type: 'typing', id: me.id, text }, me.id);
        break;
      }
      case 'settings':
        if (!isHost || this.game) break;
        this.meta.settings = cleanSettings(message.settings);
        await this.save();
        this.publish();
        break;
      case 'start':
        if (isHost) this.start(me);
        break;
      case 'kick':
        if (!isHost || message.id === me.id || !this.members.has(message.id)) break;
        this.meta.kicked.push(message.id);
        await this.save();
        send(this.members.get(message.id).ws ?? me.ws, { type: 'refused', reason: 'kicked' });
        await this.remove(message.id, '님을 내보냈어요.');
        break;
      case 'leave':
        await this.remove(me.id);
        break;
    }
  }

  start(me) {
    if (this.game) return;
    const ids = [...this.members.values()].filter((m) => m.online).map((m) => m.id);
    if (ids.length < 2) {
      send(me.ws, { type: 'error', reason: 'alone' });
      return;
    }
    this.game = new Game({
      dict: getDictionary(),
      ids,
      settings: { ...this.meta.settings },
      onChange: () => this.publish(),
      onEnd: (summary) => this.finish(summary),
    });
    // 나간 사람의 이름도 결과에 보여준다
    this.names = Object.fromEntries([...this.members.values()].map((m) => [m.id, m.name]));
    this.game.start();
  }

  finish(summary) {
    this.game = null;
    this.broadcast({ type: 'result', ...summary, names: this.names });
    this.publish();
  }

  /* ---------- 보내기 ---------- */

  publish() {
    if (!this.meta) return;
    const { code, title, password, max, settings, hostId, created } = this.meta;
    const members = [...this.members.values()].map(({ id, name, online }) => ({ id, name, online }));
    this.broadcast({
      type: 'state',
      room: { code, title, locked: Boolean(password), max, settings, hostId },
      members,
      names: this.game ? this.names : null,
      game: this.game?.snapshot() ?? null,
    });

    const report = {
      code, title, locked: Boolean(password), max, settings, created,
      count: members.length, playing: Boolean(this.game),
    };
    const text = JSON.stringify(report);
    if (text !== this.reported) {
      this.reported = text;
      this.ctx.waitUntil(this.lobby.updateRoom(report));
    }
  }

  notice(text, except) {
    this.broadcast({ type: 'notice', text }, except);
  }

  broadcast(message, except) {
    const text = JSON.stringify(message);
    for (const member of this.members.values()) {
      if (member.ws && member.id !== except) send(member.ws, text);
    }
  }
}
