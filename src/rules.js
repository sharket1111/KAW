// 끝말잇기 규칙. 화면이나 네트워크와 상관없는 순수 함수만 둔다.

const BASE = 0xac00;
const LAST = 0xd7a3;
const NIEUN = 2;
const RIEUL = 5;
const IEUNG = 11;

// 두음법칙에서 ㄹ, ㄴ이 ㅇ으로 바뀌는 모음 (ㅑ ㅒ ㅕ ㅖ ㅛ ㅠ ㅣ / ㅕ ㅛ ㅠ ㅣ)
const RIEUL_TO_IEUNG = new Set([2, 3, 6, 7, 12, 17, 20]);
const NIEUN_TO_IEUNG = new Set([6, 12, 17, 20]);

export function normalizeWord(raw) {
  return String(raw ?? '').normalize('NFC').replace(/\s+/g, '');
}

export function isHangulWord(word) {
  return /^[가-힣]+$/.test(word);
}

/** 앞 단어의 마지막 글자로 시작할 수 있는 글자들. 두음법칙을 포함한다. */
export function allowedStarts(syllable) {
  const code = syllable.charCodeAt(0);
  if (code < BASE || code > LAST) return [syllable];
  const offset = code - BASE;
  const initial = Math.floor(offset / 588);
  const vowel = Math.floor((offset % 588) / 28);
  const final = offset % 28;

  let changed = -1;
  if (initial === RIEUL) changed = RIEUL_TO_IEUNG.has(vowel) ? IEUNG : NIEUN;
  else if (initial === NIEUN && NIEUN_TO_IEUNG.has(vowel)) changed = IEUNG;
  if (changed < 0) return [syllable];

  return [syllable, String.fromCharCode(BASE + changed * 588 + vowel * 28 + final)];
}

export class Dictionary {
  constructor(words) {
    this.words = new Set(words);
    this.byFirst = new Map();
    for (const word of this.words) {
      const list = this.byFirst.get(word[0]);
      if (list) list.push(word);
      else this.byFirst.set(word[0], [word]);
    }
  }

  static parse(text) {
    return new Dictionary(text.split(/\r?\n/).filter(Boolean));
  }

  has(word) {
    return this.words.has(word);
  }

  /** 아직 안 쓴 단어 중 starts로 시작하는 게 하나라도 있는지 */
  canContinue(starts, used) {
    return starts.some((s) => (this.byFirst.get(s) ?? []).some((w) => !used.has(w)));
  }

  /** 시간 초과 때 보여줄 정답 예시. 짧은 단어를 먼저 고른다. */
  suggest(starts, used, rand = Math.random) {
    const all = starts.flatMap((s) => this.byFirst.get(s) ?? []).filter((w) => !used.has(w));
    const short = all.filter((w) => w.length <= 3);
    const pool = short.length ? short : all;
    return pool.length ? pool[Math.floor(rand() * pool.length)] : null;
  }

  /** 라운드를 시작할 글자. 이을 단어가 넉넉한 글자만 고른다. */
  startSyllable(used, rand = Math.random, minimum = 300) {
    let pool = [...this.byFirst].filter(([, list]) => list.length >= minimum);
    if (!pool.length) pool = [...this.byFirst];
    pool = pool.filter(([s]) => this.canContinue([s], used));
    return pool.length ? pool[Math.floor(rand() * pool.length)][0] : null;
  }
}

/** 낼 수 있는 단어면 null, 아니면 이유 코드를 돌려준다. */
export function checkWord(word, { starts, used, dict, banKiller }) {
  if (!word) return 'empty';
  if (!isHangulWord(word)) return 'hangul';
  if (word.length < 2) return 'short';
  if (!starts.includes(word[0])) return 'start';
  if (used.has(word)) return 'used';
  if (!dict.has(word)) return 'unknown';
  if (banKiller && isKiller(word, used, dict)) return 'killer';
  return null;
}

/** 이 단어를 내면 상대가 이을 말이 없는지 (한방단어) */
export function isKiller(word, used, dict) {
  const after = new Set(used).add(word);
  return !dict.canContinue(allowedStarts(word.at(-1)), after);
}
