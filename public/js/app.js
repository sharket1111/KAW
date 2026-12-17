// 화면. 판정은 모두 서버가 하고, 여기서는 받은 상태를 그리고 입력을 보낸다.

import { connect } from './socket.js';
import { setSound, sounds, unlockSound } from './sound.js';

const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';
const MAX_LINES = 100;

const REJECT = {
  empty: '단어를 입력하세요',
  hangul: '한글 단어만 낼 수 있어요',
  short: '두 글자 이상이어야 해요',
  start: '시작 글자가 달라요',
  used: '이미 나온 단어예요',
  unknown: '사전에 없는 단어예요',
  killer: '이을 말이 없는 한방단어는 금지예요',
  turn: '지금은 내 차례가 아니에요',
};
const REFUSED = {
  gone: '없어진 방이에요.',
  full: '자리가 꽉 찬 방이에요.',
  kicked: '방장이 내보낸 방이에요.',
  wait: '비밀번호를 너무 많이 틀렸어요. 1분 뒤에 다시 해보세요.',
  replaced: '다른 탭에서 접속해서 이 탭은 연결을 끊었어요.',
};
const ERROR = {
  spam: '채팅을 너무 빨리 보내고 있어요. 잠깐 쉬었다 보내세요.',
  rooms: '지금은 방이 너무 많아요. 열려 있는 방에 들어가 보세요.',
  create: '방을 너무 자주 만들고 있어요. 잠시 뒤에 다시 만들어 주세요.',
  alone: '두 명부터 시작할 수 있어요.',
};

let view = 'home'; // home, lobby, room
let link = null;
let me = null; // 서버가 알려준 내 id
let room = null; // 방에서 받은 마지막 상태
let roomPassword = '';
let deadline = 0;
let lastTick = 0;
const hidden = new Set(); // 말을 숨긴 사람

/* ---------- 저장 ---------- */

function load(store, key) {
  try { return store.getItem(`kissword-${key}`); } catch { return null; }
}
function save(store, key, value) {
  try { store.setItem(`kissword-${key}`, value); } catch { /* 저장이 막혀 있어도 게임은 된다 */ }
}

// 탭마다 다른 비밀 키. 새로고침해도 같은 사람으로 돌아온다.
const key = load(sessionStorage, 'key') ?? Array.from(
  crypto.getRandomValues(new Uint8Array(16)),
  (b) => b.toString(16).padStart(2, '0'),
).join('');
save(sessionStorage, 'key', key);

const hello = () => ({ key, name: $('name').value });

/* ---------- 화면 이동 ---------- */

function show(next) {
  view = next;
  $('view-home').hidden = next !== 'home';
  $('layout').hidden = next === 'home';
  $('view-lobby').hidden = next !== 'lobby';
  $('view-room').hidden = next !== 'room';
  $('rename').hidden = next !== 'lobby';
}

function disconnect() {
  link?.close();
  link = null;
  room = null;
  $('net').textContent = '';
  $('lines').replaceChildren();
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
}

function onStatus(status) {
  $('net').textContent = status === 'retry' ? '연결이 끊겨서 다시 잇는 중이에요' : '';
  if (status === 'lost') goHome('서버에 연결하지 못했어요. 인터넷을 확인하고 다시 시작해 주세요.');
}

function goHome(error = '') {
  disconnect();
  show('home');
  $('home-error').textContent = error;
}

function goLobby(error = '') {
  disconnect();
  setHash('');
  show('lobby');
  $('lobby-error').textContent = error;
  $('online').textContent = '';
  $('rooms').replaceChildren(emptyRow('방 목록을 불러오는 중이에요.'));
  link = connect('/ws/lobby', { hello, onMessage: onLobbyMessage, onStatus });
  notice('로비 채팅이에요. 이름을 누르면 그 사람의 말을 숨길 수 있어요.');
}

function goRoom(code, password = '') {
  disconnect();
  roomPassword = password;
  setHash(code);
  $('room-title').textContent = '';
  $('room-code').textContent = code;
  $('waiting').hidden = true;
  $('game').hidden = true;
  show('room');
  link = connect(`/ws/room/${code}`, {
    hello: () => ({ ...hello(), password: roomPassword }),
    onMessage: (message) => onRoomMessage(code, message),
    onStatus,
  });
}

function setHash(code) {
  history.replaceState(null, '', location.pathname + (code ? `#${code}` : ''));
}

function cleanCode(raw) {
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 5);
}

/* ---------- 로비 ---------- */

function onLobbyMessage(message) {
  switch (message.type) {
    case 'welcome': me = message.id; break;
    case 'rooms': renderRooms(message); break;
    case 'chat': chatLine(message); break;
    case 'created': goRoom(message.code, $('create-password').value.trim()); break;
    case 'error':
      if (message.reason === 'spam') notice(ERROR.spam);
      else {
        $('create-dialog').close();
        $('lobby-error').textContent = ERROR[message.reason] ?? '';
      }
      break;
  }
}

function emptyRow(text) {
  const item = document.createElement('li');
  item.className = 'empty';
  item.textContent = text;
  return item;
}

function describeSettings({ seconds, lives, banKiller }) {
  return `${seconds}초 · 목숨 ${lives}개 · 한방단어 ${banKiller ? '금지' : '허용'}`;
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderRooms({ rooms, online }) {
  $('online').textContent = `${online}명 접속 중`;
  if (!rooms.length) {
    $('rooms').replaceChildren(emptyRow('열린 방이 없어요. 첫 방을 만들어 보세요.'));
    return;
  }
  const focused = document.activeElement?.dataset?.code;
  $('rooms').replaceChildren(...rooms.map((r) => {
    const item = document.createElement('li');
    const button = element('button', 'room');
    button.type = 'button';
    button.dataset.code = r.code;
    button.disabled = r.count >= r.max;
    const main = element('span', 'room-main');
    main.append(element('strong', '', r.title), element('span', 'muted', describeSettings(r.settings)));
    const side = element('span', 'room-side');
    const status = r.count >= r.max ? '꽉 참' : r.playing ? '게임 중' : '대기 중';
    side.append(
      element('span', r.playing || button.disabled ? 'muted' : 'open', (r.locked ? '비밀방 · ' : '') + status),
      element('span', 'count', `${r.count}/${r.max}`),
    );
    button.append(main, side);
    button.addEventListener('click', () => goRoom(r.code));
    item.append(button);
    return item;
  }));
  if (focused) document.querySelector(`[data-code="${focused}"]`)?.focus();
}

/* ---------- 방 ---------- */

function onRoomMessage(code, message) {
  switch (message.type) {
    case 'welcome':
      me = message.id;
      if ($('password-dialog').open) $('password-dialog').close();
      break;
    case 'state': onState(message); break;
    case 'chat': chatLine(message); break;
    case 'notice': notice(message.text); break;
    case 'typing': say(message.id, message.text || '…'); break;
    case 'reject': showReject(message); break;
    case 'result': showResult(message); break;
    case 'error': notice(ERROR[message.reason] ?? ''); break;
    case 'refused':
      if (message.reason === 'password' || message.reason === 'wrong-password') askPassword(code, message.reason);
      else goLobby(REFUSED[message.reason] ?? '방에 들어가지 못했어요.');
      break;
  }
}

function askPassword(code, reason) {
  link?.close();
  link = null;
  const dialog = $('password-dialog');
  dialog.dataset.code = code;
  $('password-error').textContent = reason === 'wrong-password' ? '비밀번호가 달라요.' : '';
  $('password').value = '';
  if (!dialog.open) dialog.showModal();
  $('password').focus();
}

function onState(next) {
  const before = room?.game;
  room = next;
  const { game } = next;
  if (game) {
    deadline = performance.now() + game.timeLeft;
    if (!before && $('result-dialog').open) $('result-dialog').close();
    playSounds(before, game);
  }
  renderRoom();
  $('waiting').hidden = Boolean(game);
  $('game').hidden = !game;
  $('copy').hidden = Boolean(game);
  if (game) renderGame(before);
  else renderWaiting();
}

function playSounds(before, game) {
  if (before && game.total > before.total) sounds.word();
  if (game.phase === 'roundEnd' && before?.phase !== 'roundEnd') sounds.lose();
  else if (game.phase === 'playing' && game.turn === me && (before?.turn !== me || before.phase !== 'playing')) sounds.turn();
}

function nameOf(id) {
  return room?.names?.[id] ?? room?.members.find((m) => m.id === id)?.name ?? '나간 사람';
}

function renderRoom() {
  const { title, code, locked } = room.room;
  $('room-title').textContent = title;
  $('room-code').textContent = locked ? `${code} · 비밀방` : code;
}

function renderWaiting() {
  const { members } = room;
  const { hostId, max, settings } = room.room;
  const isHost = hostId === me;

  $('members').replaceChildren(...members.map((m) => {
    const item = element('li', m.id === me ? 'me' : '');
    item.append(element('strong', '', m.name));
    const tags = [];
    if (m.id === me) tags.push('나');
    if (m.id === hostId) tags.push('방장');
    if (!m.online) tags.push('연결 끊김');
    item.append(element('span', 'tags', tags.join(' · ')));
    if (isHost && m.id !== me) {
      const kick = element('button', 'kick', '내보내기');
      kick.type = 'button';
      kick.setAttribute('aria-label', `${m.name}님 내보내기`);
      kick.addEventListener('click', () => link.send({ type: 'kick', id: m.id }));
      item.append(kick);
    }
    return item;
  }));

  $('settings').disabled = !isHost;
  document.querySelector(`[name=seconds][value="${settings.seconds}"]`).checked = true;
  document.querySelector(`[name=lives][value="${settings.lives}"]`).checked = true;
  document.querySelector(`[name=killer][value="${settings.banKiller ? 'ban' : 'allow'}"]`).checked = true;

  const ready = members.filter((m) => m.online).length >= 2;
  const start = $('start');
  start.disabled = !isHost || !ready;
  if (!ready) start.textContent = `한 명만 더 오면 시작할 수 있어요 (${members.length}/${max})`;
  else start.textContent = `${isHost ? '시작하기' : '방장이 시작하길 기다리는 중'} (${members.length}/${max})`;
}

/* ---------- 게임 ---------- */

function say(id, text) {
  const node = document.querySelector(`#players [data-id="${id}"] .saying`);
  if (node) node.textContent = text;
}

function icon(id) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS(SVG, 'use');
  use.setAttribute('href', `#${id}`);
  svg.append(use);
  return svg;
}

function lastWordOf(game, id) {
  const entry = game.history.findLast((h) => h.by === id);
  return entry?.round === game.round ? entry.word : '';
}

function renderGame(before) {
  const { game } = room;
  const { phase, starts } = game;
  const mine = game.players.find((p) => p.id === me);
  const myTurn = game.turn === me && phase === 'playing';
  const moved = before?.total !== game.total || before?.phase !== phase || before?.round !== game.round;

  renderPlayers(game, moved);

  if ($('syllable').textContent !== game.syllable) {
    $('syllable').textContent = game.syllable;
    restart($('syllable'), 'pop');
  }
  $('label').textContent = `${game.round}라운드`;
  $('note').textContent = starts.length > 1 ? `‘${starts[1]}’도 돼요` : '';

  const input = $('word');
  const playing = Boolean(mine) && mine.rank === null;
  input.disabled = !playing;
  $('word-form').classList.toggle('waiting', !myTurn);
  if (!mine) input.placeholder = '구경 중이에요. 다음 판부터 할 수 있어요';
  else if (!playing) input.placeholder = '탈락했어요. 끝까지 구경해 보세요';
  else if (phase === 'roundEnd') input.placeholder = '다음 라운드를 기다리는 중';
  else if (game.turn === me) input.placeholder = `${starts.map((s) => `‘${s}’`).join(', ')}로 시작하는 단어`;
  else input.placeholder = `${nameOf(game.turn)}님 차례예요`;
  if (phase === 'roundEnd') input.value = '';

  if (moved) {
    if (phase === 'ready') setStatus(game.turn === me ? '먼저 시작해요. 준비!' : `${nameOf(game.turn)}님부터 시작해요. 준비!`);
    else if (phase === 'roundEnd') setStatus(describeLoss(game.result, game.history.at(-1)?.word));
    else setStatus('');
    // 채팅을 쓰던 중이면 커서를 빼앗지 않는다
    if (game.turn === me && phase !== 'roundEnd' && !$('chat').value) input.focus();
    if (myTurn && input.value) sendTyping();
  }
  renderChain(before, game);
}

function renderPlayers(game, moved) {
  const old = new Map([...$('players').children].map((n) => [n.dataset.id, n.querySelector('.saying').textContent]));
  $('players').replaceChildren(...game.players.map((p) => {
    const active = p.id === game.turn && game.phase !== 'roundEnd';
    const lost = game.phase === 'roundEnd' && game.result.loser === p.id;
    const item = element('li');
    item.dataset.id = p.id;
    item.classList.toggle('active', active);
    item.classList.toggle('lost', lost);
    item.classList.toggle('out', p.rank !== null);
    if (active) item.setAttribute('aria-current', 'true');

    const name = element('strong', '', nameOf(p.id));
    if (p.id === me) name.append(element('span', 'you', ' 나'));
    const lives = element('span', 'lives');
    if (p.rank !== null) lives.textContent = '탈락';
    else {
      const online = room.members.find((m) => m.id === p.id)?.online;
      lives.append(icon('heart'), String(p.lives));
      lives.setAttribute('aria-label', `목숨 ${p.lives}개`);
      if (!online) lives.append(' 끊김');
    }
    let saying = old.get(p.id) ?? '';
    if (moved) saying = active && game.phase === 'playing' ? '…' : lastWordOf(game, p.id);
    item.append(name, lives, element('span', 'saying', saying));
    return item;
  }));
}

function describeLoss(result, word) {
  const name = result.loser === me ? '내' : `${nameOf(result.loser)}님`;
  const out = result.out ? ' 탈락!' : '';
  if (result.reason === 'left') return `${nameOf(result.loser)}님이 나갔어요.`;
  if (result.reason === 'killer') return `한방단어 ‘${word}’! ${name === '내' ? '내가' : `${name}이`} 목숨을 잃었어요.${out}`;
  const hint = result.answer ? ` ‘${result.answer}’ 같은 단어가 있었어요.` : '';
  return `${name} 시간이 끝났어요.${out}${hint}`;
}

function renderChain(before, game) {
  if (before?.total === game.total && $('chain').childElementCount === game.history.length) return;
  $('chain').replaceChildren(...game.history.map((entry, i) => {
    const item = element('li', entry.by === me ? 'mine' : '');
    item.title = nameOf(entry.by);
    item.classList.toggle('new-round', i > 0 && game.history[i - 1].round !== entry.round);
    item.append(entry.word.slice(0, -1), element('b', '', entry.word.at(-1)));
    return item;
  }));
  $('chain-wrap').scrollLeft = $('chain-wrap').scrollWidth;
}

function setStatus(text, bad = false) {
  if ($('status').textContent !== text) $('status').textContent = text;
  $('status').classList.toggle('bad', bad);
}

function restart(node, className) {
  node.classList.remove(className);
  void node.offsetWidth; // 애니메이션을 처음부터 다시 튼다
  node.classList.add(className);
}

function showReject({ reason, word }) {
  const prefix = word && reason !== 'turn' ? `‘${word.trim()}’: ` : '';
  setStatus(prefix + (REJECT[reason] ?? '낼 수 없는 단어예요'), true);
  sounds.bad();
  restart($('word-form'), 'shake');
  if (reason !== 'turn') say(me, '…');
}

function showResult(result) {
  const mine = result.ranking.find((r) => r.id === me);
  const name = (id) => result.names?.[id] ?? '나간 사람';
  const winner = result.ranking[0];
  if (mine?.rank === 1) $('result-title').textContent = '이겼다!';
  else if (mine) $('result-title').textContent = `${mine.rank}등`;
  else $('result-title').textContent = `${name(winner.id)}님 승리`;
  $('result-reason').textContent = describeLoss(result.last, result.word);
  $('ranking').replaceChildren(...result.ranking.map((r) => {
    const item = element('li', r.id === me ? 'me' : '');
    item.append(element('span', 'rank', `${r.rank}등`), element('strong', '', name(r.id)), element('span', 'muted', `${r.words}단어`));
    return item;
  }));
  const longest = result.longest ? `, 가장 긴 단어는 ${name(result.longest.by)}님의 ‘${result.longest.word}’` : '';
  $('result-stats').textContent = `모두 ${result.total}단어를 이었어요${longest}`;
  sounds.lose();
  if (!$('result-dialog').open) $('result-dialog').showModal();
}

function sendTyping() {
  if (room?.game?.phase !== 'playing' || room.game.turn !== me) return;
  const text = $('word').value.slice(0, 12);
  link.send({ type: 'typing', text });
  say(me, text || '…');
}

function submitWord() {
  const input = $('word');
  const word = input.value.trim();
  if (!word || !room?.game) return;
  if (room.game.phase !== 'playing' || room.game.turn !== me) {
    // 미리 써 둔 단어는 지우지 않는다
    if (room.game.phase === 'playing') showReject({ reason: 'turn' });
    return;
  }
  link.send({ type: 'word', word });
  input.value = '';
}

/* ---------- 채팅 ---------- */

function addLine(line) {
  const lines = $('lines');
  const atBottom = lines.scrollHeight - lines.scrollTop - lines.clientHeight < 40;
  lines.append(line);
  while (lines.childElementCount > MAX_LINES) lines.firstElementChild.remove();
  if (atBottom) lines.scrollTop = lines.scrollHeight;
}

function chatLine({ id, name, text }) {
  if (hidden.has(id)) return;
  const line = element('li');
  line.dataset.from = id;
  if (id === me) line.append(element('strong', 'you', name));
  else {
    const button = element('button', 'who', name);
    button.type = 'button';
    button.title = '이 사람 말 숨기기';
    button.addEventListener('click', () => hide(id, name));
    line.append(button);
  }
  line.append(' ', text);
  addLine(line);
}

function notice(text) {
  if (!text) return null;
  const line = element('li', 'notice', text);
  addLine(line);
  return line;
}

function hide(id, name) {
  hidden.add(id);
  for (const line of document.querySelectorAll(`#lines [data-from="${id}"]`)) line.remove();
  const line = notice(`${name}님의 말을 숨겼어요. `);
  const undo = element('button', 'who', '다시 보기');
  undo.type = 'button';
  undo.addEventListener('click', () => {
    hidden.delete(id);
    line.remove();
  });
  line.append(undo);
}

/* ---------- 시계 ---------- */

function frame() {
  requestAnimationFrame(frame);
  const game = room?.game;
  if (!game) return;
  const left = Math.max(0, deadline - performance.now());
  const playing = game.phase === 'playing';
  const ratio = playing ? Math.min(1, left / game.turnMs) : game.phase === 'ready' ? 1 : 0;
  const hurry = playing && left <= 5000;
  $('time').style.transform = `scaleX(${ratio})`;
  $('time').classList.toggle('hurry', hurry);
  const seconds = Math.ceil(left / 1000);
  if (hurry && seconds > 0 && seconds !== lastTick && game.turn === me) sounds.tick();
  lastTick = hurry ? seconds : 0;
}

/* ---------- 이벤트 ---------- */

// 한글은 엔터를 누를 때까지 마지막 글자가 조합 중일 수 있어서 한 박자 뒤에 읽는다
function onSubmit(id, action) {
  $(id).addEventListener('submit', (event) => {
    event.preventDefault();
    setTimeout(action, 0);
  });
}

function enter() {
  save(localStorage, 'name', $('name').value);
  save(sessionStorage, 'in', '1');
  const code = cleanCode(location.hash);
  if (code.length === 5) goRoom(code);
  else goLobby();
}

onSubmit('name-form', enter);
onSubmit('code-form', () => {
  const code = cleanCode($('code').value);
  if (code.length === 5) goRoom(code);
  else $('lobby-error').textContent = '방 코드는 5글자예요.';
});
onSubmit('create-form', () => link?.send({
  type: 'create',
  title: $('create-title').value,
  password: $('create-password').value,
  max: Number($('create-max').value),
}));
onSubmit('password-form', () => {
  const { code } = $('password-dialog').dataset;
  const password = $('password').value.trim();
  if (!password) return;
  delete $('password-dialog').dataset.code;
  goRoom(code, password);
});
onSubmit('word-form', submitWord);
onSubmit('chat-form', () => {
  const text = $('chat').value.trim();
  if (text) link?.send({ type: 'chat', text });
  $('chat').value = '';
});

$('rename').addEventListener('click', () => {
  save(sessionStorage, 'in', '');
  goHome();
  $('enter').textContent = '시작하기';
  $('name').select();
});
$('open-create').addEventListener('click', () => {
  $('lobby-error').textContent = '';
  $('create-password').value = '';
  $('create-title').placeholder = `${$('name').value.trim() || '손님'}의 방`;
  $('create-dialog').showModal();
});
for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => button.closest('dialog').close());
}
// 비밀번호를 넣지 않고 닫으면 로비로 돌아간다
$('password-dialog').addEventListener('close', () => {
  if ($('password-dialog').dataset.code && view === 'room' && !link) goLobby();
});

$('settings').addEventListener('change', () => link.send({
  type: 'settings',
  settings: {
    seconds: Number(document.querySelector('[name=seconds]:checked').value),
    lives: Number(document.querySelector('[name=lives]:checked').value),
    banKiller: document.querySelector('[name=killer]:checked').value === 'ban',
  },
}));
$('start').addEventListener('click', () => link.send({ type: 'start' }));
$('leave').addEventListener('click', () => {
  link?.send({ type: 'leave' });
  goLobby();
});
$('copy').addEventListener('click', async () => {
  const url = `${location.origin}/${location.hash}`;
  try {
    await navigator.clipboard.writeText(url);
    $('copy').textContent = '복사했어요';
  } catch {
    window.prompt('이 링크를 복사해서 친구에게 보내세요', url);
  }
  setTimeout(() => { $('copy').textContent = '초대 링크 복사'; }, 2000);
});
$('word').addEventListener('input', sendTyping);

function applySound(on) {
  setSound(on);
  $('sound').setAttribute('aria-pressed', String(on));
  $('sound').textContent = on ? '소리 켜짐' : '소리 꺼짐';
}
$('sound').addEventListener('click', () => {
  const on = $('sound').getAttribute('aria-pressed') !== 'true';
  applySound(on);
  save(localStorage, 'sound', on ? 'on' : 'off');
});
document.addEventListener('pointerdown', unlockSound);
document.addEventListener('keydown', unlockSound);

$('name').value = load(localStorage, 'name') ?? '';
applySound(load(localStorage, 'sound') !== 'off');
if (cleanCode(location.hash).length === 5) $('enter').textContent = '초대받은 방에 들어가기';
requestAnimationFrame(frame);
if (load(sessionStorage, 'in')) enter(); // 새로고침하면 있던 곳으로
