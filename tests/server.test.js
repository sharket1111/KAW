// 켜져 있는 서버에 여러 명이 접속하는 테스트.
// 먼저 npm run dev 로 서버를 켜고 npm run test:server 를 실행한다.
import test, { after } from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Dictionary, isKiller } from '../src/rules.js';

const BASE = process.env.KISSWORD_URL ?? 'ws://localhost:8787';
const dict = Dictionary.parse(readFileSync(new URL('../src/data/words.txt', import.meta.url), 'utf8'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clients = [];

class Client {
  constructor(path, hello = {}, key = randomUUID()) {
    this.key = key;
    this.log = [];
    this.ws = new WebSocket(BASE + path);
    this.ws.onopen = () => this.send({ type: 'hello', key, ...hello });
    this.ws.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      this.log.push(message);
      if (message.type === 'state') this.state = message;
      if (message.type === 'welcome') this.id = message.id;
    };
    clients.push(this);
  }

  send(message) {
    this.ws.send(JSON.stringify(message));
  }

  async wait(check, ms = 6000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      const found = this.log.find(check);
      if (found) return found;
      await sleep(20);
    }
    throw new Error(`기다리던 메시지가 안 왔어요: ${check}`);
  }

  async until(check, ms = 8000) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (this.state && check(this.state)) return this.state;
      await sleep(20);
    }
    throw new Error(`상태가 안 바뀌었어요: ${check}`);
  }
}
after(() => clients.forEach((c) => c.ws.close()));

const type = (name, reason) => (m) => m.type === name && (!reason || m.reason === reason);

async function makeRoom(options = {}) {
  const lobby = new Client('/ws/lobby', { name: '만든이' });
  await lobby.wait(type('welcome'));
  lobby.send({ type: 'create', title: '테스트 방', max: 8, settings: { seconds: 10, lives: 1 }, ...options });
  const { code } = await lobby.wait(type('created'));
  return { lobby, code };
}

async function join(code, name, extra = {}) {
  const client = new Client(`/ws/room/${code}`, { name, ...extra });
  await client.wait(type('welcome'));
  return client;
}

test('방 목록에 뜨고, 다 나가면 사라진다', async () => {
  const { lobby, code } = await makeRoom({ password: '1234' });
  const a = await join(code, '하나', { password: '1234' });
  const list = await lobby.wait((m) => m.type === 'rooms' && m.rooms.some((r) => r.code === code));
  const room = list.rooms.find((r) => r.code === code);
  deepEqual([room.title, room.count, room.locked, room.playing], ['테스트 방', 1, true, false]);
  ok(!JSON.stringify(list).includes('1234'), '비밀번호가 새면 안 된다');
  a.send({ type: 'leave' });
  await sleep(700);
  ok(!lobby.log.findLast(type('rooms')).rooms.some((r) => r.code === code));
});

test('비밀번호, 정원, 없는 방', async () => {
  const { code } = await makeRoom({ password: 'abc', max: 2 });
  await join(code, '하나', { password: 'abc' });
  await new Client(`/ws/room/${code}`).wait(type('refused', 'password'));
  await new Client(`/ws/room/${code}`, { password: 'x' }).wait(type('refused', 'wrong-password'));
  await join(code, '둘', { password: 'abc' });
  await new Client(`/ws/room/${code}`, { password: 'abc' }).wait(type('refused', 'full'));
  await new Client('/ws/room/ZZZZ9').wait(type('refused', 'gone'));
});

test('채팅 도배를 막고 안 보이는 글자를 지운다', async () => {
  const { code } = await makeRoom();
  const a = await join(code, '하나');
  const b = await join(code, '둘');
  a.send({ type: 'chat', text: ' 안녕‮​  반가워\n' });
  equal((await b.wait(type('chat'))).text, '안녕 반가워');
  for (let i = 0; i < 8; i += 1) a.send({ type: 'chat', text: `도배 ${i}` });
  await a.wait(type('error', 'spam'));
  await sleep(200);
  ok(b.log.filter(type('chat')).length <= 5);
});

test('방장 권한: 설정, 내보내기, 방장 넘기기', async () => {
  const { code } = await makeRoom();
  const a = await join(code, '하나');
  const b = await join(code, '둘');
  const c = await join(code, '셋');
  b.send({ type: 'settings', settings: { seconds: 30, lives: 5 } });
  b.send({ type: 'kick', id: c.id });
  b.send({ type: 'start' });
  await sleep(300);
  deepEqual([a.state.room.settings.lives, a.state.members.length, a.state.game], [1, 3, null]);
  a.send({ type: 'settings', settings: { seconds: 30, lives: 5, banKiller: false } });
  await b.until((s) => s.room.settings.lives === 5 && s.room.settings.banKiller === false);
  a.send({ type: 'kick', id: c.id });
  await c.wait(type('refused', 'kicked'));
  await new Client(`/ws/room/${code}`, {}, c.key).wait(type('refused', 'kicked'));
  a.send({ type: 'leave' });
  await b.until((s) => s.room.hostId === b.id && s.members.length === 1);
});

test('세 명이 끝까지 대결한다', { timeout: 90000 }, async () => {
  const { code } = await makeRoom();
  const players = [await join(code, '하나'), await join(code, '둘'), await join(code, '셋')];
  const [a, b] = players;
  players[0].send({ type: 'start' });
  await a.until((s) => s.game?.phase === 'ready');

  // 게임 중에 들어온 사람은 구경한다
  const late = await join(code, '늦은이');
  equal((await late.until((s) => s.game)).game.players.length, 3);

  for (let i = 0; i < 9; i += 1) {
    const { game } = await a.until((s) => s.game?.phase === 'playing' && s.game.total === i);
    const me = players.find((p) => p.id === game.turn);
    const other = players.find((p) => p.id !== game.turn);
    const used = new Set(game.history.map((h) => h.word));
    const word = game.starts.flatMap((s) => dict.byFirst.get(s) ?? [])
      .find((w) => !used.has(w) && !isKiller(w, used, dict) && dict.byFirst.get(w.at(-1))?.length > 100);
    if (i === 0) {
      other.send({ type: 'word', word });
      await other.wait(type('reject', 'turn'));
      me.send({ type: 'word', word: `${game.syllable}꿻뙑` });
      await me.wait(type('reject', 'unknown'));
      me.send({ type: 'typing', text: word[0] });
      await late.wait((m) => m.type === 'typing' && m.id === me.id);
    }
    me.send({ type: 'word', word });
  }
  const { game } = await a.until((s) => s.game?.total === 9);
  equal(new Set(game.history.map((h) => h.by)).size, 3);

  // 끊겼다가 같은 키로 돌아오면 자리가 그대로 있다
  b.ws.close();
  await a.until((s) => s.members.find((m) => m.id === b.id)?.online === false);
  const back = new Client(`/ws/room/${code}`, {}, b.key);
  await back.wait(type('welcome'));
  equal(back.id, b.id);
  await a.until((s) => s.members.find((m) => m.id === b.id)?.online === true);

  const result = await a.wait(type('result'), 45000);
  deepEqual(result.ranking.map((r) => r.rank), [1, 2, 3]);
  equal(result.total, 9);
  equal((await a.until((s) => !s.game)).members.length, 4);
});
