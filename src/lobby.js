// 로비: 방 목록, 전체 채팅, 방 만들기

import { DurableObject } from 'cloudflare:workers';
import {
  ChatGuard, MAX_PLAYERS, MAX_ROOMS, RateLimit,
  cleanSettings, cleanText, close, parseMessage, playerName, publicId, randomCode, roomOf, send, validKey,
} from './common.js';

const MAX_SOCKETS = 500;
const LIST_DELAY_MS = 200;

export class Lobby extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.chat = new ChatGuard();
    this.creating = new RateLimit(3, 30000);
    this.listTimer = null;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      this.rooms = new Map(await ctx.storage.get('rooms'));
    });
  }

  async fetch() {
    if (this.ctx.getWebSockets().length >= MAX_SOCKETS) return new Response('Full', { status: 503 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    const message = parseMessage(raw);
    if (!message) return;
    const me = ws.deserializeAttachment();
    if (!me) {
      if (message.type === 'hello') await this.hello(ws, message);
      return;
    }
    if (message.type === 'chat') this.say(ws, me, message.text);
    else if (message.type === 'create') await this.create(ws, me, message);
  }

  async hello(ws, message) {
    if (!validKey(message.key)) {
      close(ws);
      return;
    }
    const id = await publicId(message.key);
    const name = playerName(message.name, id);
    ws.serializeAttachment({ id, name });
    send(ws, { type: 'welcome', id, name });
    send(ws, this.list());
    this.listSoon();
  }

  say(ws, me, raw) {
    const { text, blocked } = this.chat.check(me.id, raw);
    if (blocked) send(ws, { type: 'error', reason: 'spam' });
    else if (text) this.broadcast({ type: 'chat', id: me.id, name: me.name, text });
  }

  async create(ws, me, message) {
    if (this.rooms.size >= MAX_ROOMS) {
      send(ws, { type: 'error', reason: 'rooms' });
      return;
    }
    if (!this.creating.allow(me.id)) {
      send(ws, { type: 'error', reason: 'create' });
      return;
    }
    const max = Number.isInteger(message.max) ? Math.min(MAX_PLAYERS, Math.max(2, message.max)) : MAX_PLAYERS;
    const room = {
      title: cleanText(message.title, 20) || `${me.name}의 방`,
      password: cleanText(message.password, 12),
      max,
      settings: cleanSettings(message.settings),
    };
    for (let tries = 0; tries < 5; tries += 1) {
      const code = randomCode();
      if (!this.rooms.has(code) && (await roomOf(this.env, code).setup({ ...room, code }))) {
        send(ws, { type: 'created', code });
        return;
      }
    }
    send(ws, { type: 'error', reason: 'rooms' });
  }

  /* 방이 부르는 것들 */

  async updateRoom(room) {
    this.rooms.set(room.code, room);
    await this.saveRooms();
  }

  async removeRoom(code) {
    if (this.rooms.delete(code)) await this.saveRooms();
  }

  async saveRooms() {
    await this.ctx.storage.put('rooms', [...this.rooms]);
    this.listSoon();
  }

  /* 목록 보내기 */

  list() {
    const rooms = [...this.rooms.values()].sort((a, b) => a.playing - b.playing || b.created - a.created);
    const waiting = this.ctx.getWebSockets().filter((ws) => ws.deserializeAttachment()).length;
    return { type: 'rooms', rooms, online: waiting + rooms.reduce((sum, r) => sum + r.count, 0) };
  }

  /** 짧은 시간에 여러 번 바뀌면 한 번에 모아서 보낸다 */
  listSoon() {
    this.listTimer ??= setTimeout(() => {
      this.listTimer = null;
      this.broadcast(this.list());
    }, LIST_DELAY_MS);
  }

  broadcast(message) {
    const text = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) if (ws.deserializeAttachment()) send(ws, text);
  }

  webSocketClose(ws) {
    close(ws);
    ws.serializeAttachment(null);
    this.listSoon();
  }

  webSocketError(ws) {
    this.webSocketClose(ws);
  }
}
