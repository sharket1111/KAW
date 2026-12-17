// 2명 이상이 하는 한 판의 진행. 네트워크와 상관없이 서버의 Room이 돌린다.

import { allowedStarts, checkWord, isKiller, normalizeWord } from './rules.js';

export const READY_MS = 3000;
export const ROUND_END_MS = 4500;
const MIN_TURN_MS = 5000;
const SPEED_UP = 0.97; // 한 단어 이을 때마다 제한 시간이 3%씩 줄어든다
const GRACE_MS = 400; // 단어가 네트워크를 타고 오는 시간
const HISTORY_SENT = 40;

const realClock = {
  now: () => Date.now(),
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (id) => clearTimeout(id),
};

export class Game {
  /** ids는 앉은 순서, settings는 { seconds, lives, banKiller } */
  constructor({ dict, ids, settings, onChange, onEnd, rand = Math.random, clock = realClock }) {
    this.dict = dict;
    this.settings = settings;
    this.onChange = onChange;
    this.onEnd = onEnd;
    this.rand = rand;
    this.clock = clock;
    this.players = ids.map((id) => ({ id, lives: settings.lives, rank: null }));
    this.used = new Set();
    this.history = [];
    this.round = 0;
    this.phase = 'ready';
    this.result = null;
    this.pending = null;
  }

  get alive() {
    return this.players.filter((p) => p.rank === null);
  }

  player(id) {
    return this.players.find((p) => p.id === id);
  }

  /** index 다음 차례. 탈락한 사람은 건너뛴다. */
  nextAlive(index) {
    for (let step = 1; step <= this.players.length; step += 1) {
      const next = (index + step) % this.players.length;
      if (this.players[next].rank === null) return next;
    }
    return index;
  }

  start(first = Math.floor(this.rand() * this.players.length)) {
    this.newRound(first);
  }

  newRound(first) {
    this.round += 1;
    this.roundWords = 0;
    this.turn = first;
    this.result = null;
    this.syllable = this.dict.startSyllable(this.used, this.rand);
    this.starts = [this.syllable];
    this.phase = 'ready';
    this.schedule(READY_MS, () => this.beginTurn());
    this.onChange();
  }

  beginTurn() {
    this.phase = 'playing';
    const base = this.settings.seconds * 1000;
    this.turnMs = Math.max(MIN_TURN_MS, Math.round(base * SPEED_UP ** this.roundWords));
    this.schedule(this.turnMs, () => this.loseLife(this.turn, 'timeout'), GRACE_MS);
    this.onChange();
  }

  /** 받아들이면 null, 거절하면 이유 코드 */
  submit(id, raw) {
    if (this.phase !== 'playing' || this.players[this.turn].id !== id) return 'turn';
    const word = normalizeWord(raw);
    const { starts, used, dict } = this;
    const reason = checkWord(word, { starts, used, dict, banKiller: this.settings.banKiller });
    if (reason) return reason;

    const killer = isKiller(word, used, dict);
    used.add(word);
    this.history.push({ word, by: id, round: this.round });
    this.roundWords += 1;
    this.syllable = word.at(-1);
    this.starts = allowedStarts(this.syllable);
    this.turn = this.nextAlive(this.turn);
    if (killer) this.loseLife(this.turn, 'killer');
    else this.beginTurn();
    return null;
  }

  loseLife(index, reason) {
    const player = this.players[index];
    const answer = reason === 'timeout' ? this.dict.suggest(this.starts, this.used, this.rand) : null;
    player.lives -= 1;
    if (player.lives <= 0) this.eliminate(player);
    this.endRound(index, { loser: player.id, reason, answer, out: player.rank !== null });
  }

  eliminate(player) {
    player.rank = this.alive.length;
    player.lives = 0;
  }

  endRound(index, result) {
    this.result = result;
    if (this.alive.length <= 1) {
      this.finish();
      return;
    }
    this.phase = 'roundEnd';
    this.schedule(ROUND_END_MS, () => {
      // 진 사람이 다음 라운드를 시작한다. 탈락했으면 그다음 사람.
      this.newRound(this.players[index].rank === null ? index : this.nextAlive(index));
    });
    this.onChange();
  }

  /** 나간 사람은 그 자리에서 탈락한다 */
  leave(id) {
    const index = this.players.findIndex((p) => p.id === id);
    const player = this.players[index];
    if (!player || player.rank !== null || this.phase === 'over') return;
    this.eliminate(player);
    const result = { loser: id, reason: 'left', answer: null, out: true };
    if (this.alive.length <= 1) {
      this.result = result;
      this.finish();
    } else if (index === this.turn && this.phase !== 'roundEnd') {
      this.endRound(index, result);
    } else {
      this.onChange();
    }
  }

  finish() {
    this.stop();
    for (const player of this.alive) player.rank = 1;
    this.phase = 'over';
    this.onEnd(this.summary());
  }

  schedule(ms, fn, grace = 0) {
    this.stop();
    const deadline = this.clock.now() + ms;
    const id = this.clock.set(() => {
      this.pending = null;
      fn();
    }, ms + grace);
    this.pending = { id, deadline };
  }

  stop() {
    if (this.pending) this.clock.clear(this.pending.id);
    this.pending = null;
  }

  timeLeft() {
    return this.pending ? Math.max(0, this.pending.deadline - this.clock.now()) : 0;
  }

  snapshot() {
    return {
      phase: this.phase,
      round: this.round,
      turn: this.players[this.turn].id,
      syllable: this.syllable,
      starts: this.starts,
      turnMs: this.turnMs ?? this.settings.seconds * 1000,
      timeLeft: this.timeLeft(),
      players: this.players.map((p) => ({ ...p })),
      history: this.history.slice(-HISTORY_SENT),
      total: this.history.length,
      result: this.result,
    };
  }

  summary() {
    const longest = this.history.reduce((a, b) => (b.word.length > (a?.word.length ?? 0) ? b : a), null);
    return {
      ranking: [...this.players].sort((a, b) => a.rank - b.rank).map((p) => ({
        id: p.id,
        rank: p.rank,
        words: this.history.filter((h) => h.by === p.id).length,
      })),
      total: this.history.length,
      longest: longest && { word: longest.word, by: longest.by },
      last: this.result,
      word: this.history.at(-1)?.word ?? null,
    };
  }
}
