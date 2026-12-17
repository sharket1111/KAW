// 소리 파일 없이 브라우저에서 바로 만드는 효과음

let context = null;
let enabled = true;

export function setSound(on) {
  enabled = on;
}

/** 브라우저는 클릭이나 키 입력 뒤에만 소리를 허용한다 */
export function unlockSound() {
  try {
    context ??= new AudioContext();
    if (context.state === 'suspended') context.resume();
  } catch {
    enabled = false;
  }
}

function tone({ type = 'sine', from, to = from, at = 0, length = 0.1, volume = 0.12 }) {
  if (!enabled || !context || context.state !== 'running') return;
  const start = context.currentTime + at;
  const osc = context.createOscillator();
  const gain = context.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, start);
  osc.frequency.exponentialRampToValueAtTime(to, start + length);
  gain.gain.setValueAtTime(volume, start);
  gain.gain.exponentialRampToValueAtTime(0.001, start + length);
  osc.connect(gain).connect(context.destination);
  osc.start(start);
  osc.stop(start + length);
}

export const sounds = {
  word: () => tone({ type: 'triangle', from: 520, to: 780, length: 0.09 }),
  turn: () => tone({ type: 'triangle', from: 880, length: 0.12 }),
  bad: () => tone({ type: 'square', from: 190, to: 140, length: 0.14, volume: 0.05 }),
  tick: () => tone({ from: 1100, length: 0.05, volume: 0.07 }),
  lose: () => {
    tone({ type: 'triangle', from: 440, length: 0.16 });
    tone({ type: 'triangle', from: 294, at: 0.17, length: 0.3 });
  },
};
