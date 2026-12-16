import type { BoardAdapter } from "../board/types.ts";

/** Secrets this long or longer are also replaced in URL-encoded and base64 form. */
const MIN_ENCODED = 8;

/** Each secret's plain form, plus its encoded forms when it is long enough. */
function forms(secret: string): string[] {
  if (secret.length < MIN_ENCODED) return [secret];
  const b64 = Buffer.from(secret).toString("base64");
  return [secret, encodeURIComponent(secret), b64, b64.replace(/=+$/, "")];
}

export function makeScrub(secrets: string[]): (s: string) => string {
  // Longest first, so a padded base64 form is replaced before its unpadded prefix.
  const list = [...new Set(secrets.filter((s) => s.length > 0).flatMap(forms))].sort((a, b) => b.length - a.length);
  return (s) => list.reduce((acc, form) => acc.split(form).join("***"), s);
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
