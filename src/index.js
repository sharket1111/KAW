// 입구. 화면 파일은 public/에서 주고, /ws/ 연결은 로비나 방으로 넘긴다.

import { CODE_PATTERN, lobbyOf, roomOf } from './common.js';

export { Lobby } from './lobby.js';
export { Room } from './room.js';

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/ws/')) return env.ASSETS.fetch(request);

    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response('WebSocket only', { status: 426 });
    }
    // 다른 사이트가 이 서버에 몰래 연결하지 못하게 한다
    const origin = request.headers.get('Origin');
    if (origin && URL.parse(origin)?.host !== url.host) {
      return new Response('Forbidden', { status: 403 });
    }

    if (url.pathname === '/ws/lobby') return lobbyOf(env).fetch(request);
    const code = url.pathname.match(/^\/ws\/room\/(\w+)$/)?.[1];
    if (code && CODE_PATTERN.test(code)) return roomOf(env, code).fetch(request);
    return new Response('Not found', { status: 404 });
  },
};
