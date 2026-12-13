import type { BoardAdapter } from "../board/types.ts";

export function makeScrub(secrets: string[]): (s: string) => string {
  const list = secrets.filter((s) => s.length > 0);
  return (s) => list.reduce((acc, secret) => acc.split(secret).join("***"), s);
}

/** The board with every text argument scrubbed of secrets. */
export function scrubbedBoard(board: BoardAdapter, scrub: (s: string) => string): BoardAdapter {
  return {
    create: (input) => board.create({ ...input, title: scrub(input.title), body: scrub(input.body) }),
    get: (n) => board.get(n),
    list: (f) => board.list(f),
    claim: (n, stage, by) => board.claim(n, stage, scrub(by)),
    release: (n, reason) => board.release(n, scrub(reason)),
    move: (n, to, reason) => board.move(n, to, scrub(reason)),
    close: (n) => board.close(n),
    setRound: (n, round) => board.setRound(n, round),
    comment: (n, body) => board.comment(n, scrub(body)),
    recordRunFailed: (n, reason) => board.recordRunFailed(n, scrub(reason)),
    recordPassed: (n, sha) => board.recordPassed(n, sha),
    comments: (n) => board.comments(n),
  };
}
