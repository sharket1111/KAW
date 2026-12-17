// 규칙과 게임 진행 테스트: npm test
import test from 'node:test';
import { deepEqual, equal, ok } from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { Dictionary, allowedStarts, checkWord, isKiller, normalizeWord } from '../src/rules.js';
import { Game, READY_MS, ROUND_END_MS } from '../src/game.js';

// 시간을 손으로 돌리는 시계
function fakeClock() {
  let now = 0;
  let id = 0;
  const jobs = new Map();
  return {
    now: () => now,
    set: (fn, ms) => {
      id += 1;
      jobs.set(id, { fn, at: now + ms });
      return id;
    },
    clear: (key) => jobs.delete(key),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const next = [...jobs].filter(([, j]) => j.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
        if (!next) break;
        jobs.delete(next[0]);
        now = next[1].at;
        next[1].fn();
      }
      now = end;
    },
  };
}

const TURN = 15400; // 15초 + 네트워크 여유 0.4초
const small = () => new Dictionary(['가나', '나가', '가방', '방가', '나무', '무가', '가무', '가슴', '방나']);

function newGame(ids = ['a', 'b', 'c'], settings = {}) {
  const clock = fakeClock();
  const ended = [];
  const game = new Game({
    dict: small(), ids, clock, rand: () => 0, onChange() {}, onEnd: (s) => ended.push(s),
    settings: { seconds: 15, lives: 3, banKiller: true, ...settings },
  });
  game.start(0);
  return { game, clock, ended };
}
const turnOf = (game) => game.players[game.turn].id;

test('두음법칙', () => {
  deepEqual(allowedStarts('력'), ['력', '역']);
  deepEqual(allowedStarts('리'), ['리', '이']);
  deepEqual(allowedStarts('로'), ['로', '노']);
  deepEqual(allowedStarts('녀'), ['녀', '여']);
  deepEqual(allowedStarts('나'), ['나']);
});

test('풀어 쓴 한글과 공백 정리', () => equal(normalizeWord(' 사과 '.normalize('NFD')), '사과'));

test('거절 이유', () => {
  const base = { starts: ['가'], used: new Set(['가나']), dict: small(), banKiller: true };
  equal(checkWord('', base), 'empty');
  equal(checkWord('ga', base), 'hangul');
  equal(checkWord('가', base), 'short');
  equal(checkWord('나무', base), 'start');
  equal(checkWord('가나', base), 'used');
  equal(checkWord('가가', base), 'unknown');
  equal(checkWord('가슴', base), 'killer');
  equal(checkWord('가슴', { ...base, banKiller: false }), null);
  equal(checkWord('가방', base), null);
});

test('남은 단어가 다 나왔으면 한방단어로 본다', () => {
  equal(isKiller('가무', new Set(), small()), false);
  equal(isKiller('가무', new Set(['무가']), small()), true);
});

test('세 명이 차례로 돈다', () => {
  const { game, clock } = newGame();
  equal(game.submit('a', '가방'), 'turn');
  clock.advance(READY_MS);
  equal(game.submit('b', '가방'), 'turn');
  equal(game.submit('a', '가방'), null);
  equal(turnOf(game), 'b');
  equal(game.submit('b', '방가'), null);
  equal(turnOf(game), 'c');
  equal(game.submit('c', '가나'), null);
  equal(turnOf(game), 'a');
});

test('시간을 넘기면 목숨을 잃고 다음 라운드를 시작한다', () => {
  const { game, clock } = newGame();
  clock.advance(READY_MS + TURN);
  equal(game.phase, 'roundEnd');
  deepEqual(game.players.map((p) => p.lives), [2, 3, 3]);
  ok(game.result.answer);
  clock.advance(ROUND_END_MS);
  deepEqual([game.phase, game.round, turnOf(game)], ['ready', 2, 'a']);
});

test('탈락하면 건너뛰고 마지막 한 명이 이긴다', () => {
  const { game, clock, ended } = newGame(['a', 'b', 'c'], { lives: 1 });
  clock.advance(READY_MS + TURN);
  equal(game.player('a').rank, 3);
  clock.advance(ROUND_END_MS);
  equal(turnOf(game), 'b');
  clock.advance(READY_MS + TURN);
  equal(game.phase, 'over');
  deepEqual(ended[0].ranking.map((r) => [r.id, r.rank]), [['c', 1], ['b', 2], ['a', 3]]);
  equal(ended.length, 1);
});

test('한방단어를 허용하면 다음 사람이 바로 목숨을 잃는다', () => {
  const { game, clock } = newGame(['a', 'b', 'c'], { banKiller: false });
  clock.advance(READY_MS);
  equal(game.submit('a', '가슴'), null);
  deepEqual([game.phase, game.result.reason, game.result.loser], ['roundEnd', 'killer', 'b']);
});

test('자기 차례가 아닐 때 나가면 게임은 그대로 이어진다', () => {
  const { game, clock } = newGame();
  clock.advance(READY_MS + 5000);
  game.leave('b');
  equal(game.phase, 'playing');
  equal(game.timeLeft(), 10000);
  equal(game.submit('a', '가방'), null);
  equal(turnOf(game), 'c');
});

test('자기 차례에 나가면 라운드가 끝나고 다음 사람이 시작한다', () => {
  const { game, clock } = newGame();
  clock.advance(READY_MS);
  game.leave('a');
  deepEqual([game.phase, game.result.reason], ['roundEnd', 'left']);
  clock.advance(ROUND_END_MS);
  equal(turnOf(game), 'b');
});

test('라운드 사이에 다음 시작할 사람이 나가도 멈추지 않는다', () => {
  const { game, clock } = newGame();
  clock.advance(READY_MS + TURN);
  game.leave('a');
  clock.advance(ROUND_END_MS);
  deepEqual([game.phase, turnOf(game)], ['ready', 'b']);
});

test('한 명만 남으면 바로 끝난다', () => {
  const { game, ended } = newGame(['a', 'b']);
  game.leave('b');
  equal(game.phase, 'over');
  equal(ended[0].ranking[0].id, 'a');
});

test('실제 사전', () => {
  const read = (name) => readFileSync(new URL(`../src/data/${name}`, import.meta.url), 'utf8');
  const real = Dictionary.parse(`${read('words.txt')}\n${read('extra.txt')}`);
  for (const word of ['사과', '컴퓨터', '바나나', '해질녘', '역사']) ok(real.has(word), word);
  equal(real.has('꿻뙑'), false);
  ok([...real.words].every((w) => /^[가-힣]{2,}$/.test(w)));
  equal(isKiller('해질녘', new Set(), real), true);
  equal(isKiller('사과', new Set(), real), false);
});
