# 키스워드

최대 8명이 함께 하는 온라인 끝말잇기. 가입 없이 이름만 쓰고 들어온다.

## 하는 법

1. 로비에서 방을 고르거나 **방 만들기**를 누른다. 초대 링크나 방 코드로도 들어올 수 있다.
2. 두 명 이상 모이면 방장이 **시작하기**를 누른다.
3. 차례가 오면 제한 시간 안에 앞 단어의 마지막 글자로 시작하는 단어를 낸다.
4. 시간을 넘기면 목숨을 하나 잃고, 다 잃으면 탈락한다. 마지막까지 남은 사람이 이긴다.

## 규칙

- 두 글자 이상, 사전에 있는 한글 명사만 낼 수 있다.
- 한 판에서 나온 단어는 다시 못 쓴다.
- 두음법칙을 적용한다. `력`은 `력`이나 `역`으로 이을 수 있다.
- 단어를 이을 때마다 제한 시간이 3%씩 줄어든다. 최소 5초.
- 방장이 제한 시간(10·15·30초), 목숨(1·3·5개), 한방단어(이을 말이 없는 단어) 금지 여부를 정한다.
- 게임 중에 들어오면 구경하고, 다음 판부터 같이 한다.
- 연결이 끊겨도 게임 중에는 20초 안에 돌아오면 자리가 남아 있다.

## 내 컴퓨터에서 실행

[Node.js](https://nodejs.org) 22.19 이상이 필요하다.

```powershell
npm.cmd install
npm.cmd run dev
```

http://localhost:8787 을 연다. Windows에서 `SQLITE_CANTOPEN` 오류가 나면 폴더 경로가 너무 긴 것이니 `C:\kissword`처럼 짧은 곳으로 옮긴다.

테스트:

```powershell
npm.cmd test
npm.cmd run test:server
```

두 번째는 서버를 켜 둔 상태에서 다른 터미널로 실행한다.

## 배포

Cloudflare Workers 하나에 화면과 서버가 같이 올라간다. Cloudflare 계정으로 로그인한 다음 배포한다.

```powershell
npx.cmd wrangler login
npm.cmd run deploy
```

## 구조

| 파일 | 하는 일 |
|---|---|
| `src/index.js` | 입구. 화면 파일을 주고 연결을 로비나 방으로 넘긴다 |
| `src/lobby.js` | 방 목록, 로비 채팅, 방 만들기 |
| `src/room.js` | 방 하나의 사람, 설정, 채팅 |
| `src/game.js` | 차례, 시간, 목숨, 탈락 |
| `src/rules.js` | 두음법칙, 단어 판정, 사전 |
| `src/data/extra.txt` | 사전에 없는 단어를 한 줄에 하나씩 직접 추가 |
| `public/` | 화면 |

단어 판정과 시간은 모두 서버가 맡는다. 채팅은 저장하지 않는다.

## 가져다 쓴 것

- `src/data/words.txt`: [mecab-ko-dic](https://github.com/lindera/mecab-ko-dic) 2.1.1-20180720의 `NNG.csv`, `Foreign.csv`에서 2~10글자 한글 일반명사만 뽑아 정렬한 것. Apache License 2.0 ([전문](src/data/LICENSE-mecab-ko-dic.txt)), 저작자 Yongwoon Lee, Yungho Yu. 일부는 21세기 세종계획 결과물에서 왔다.
- 글꼴: [Pretendard](https://github.com/orioncactus/pretendard) (SIL OFL 1.1, jsDelivr에서 불러옴)
