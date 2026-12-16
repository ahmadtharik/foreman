import { test } from "node:test";
import assert from "node:assert/strict";
import { makeScrub } from "../src/runner/scrub.ts";

test("a secret is replaced in plain, URL-encoded and base64 form", () => {
  const secret = "ghp_abcdefgh1234";
  const b64 = Buffer.from(secret).toString("base64");
  const text = `a ${secret} b ${encodeURIComponent(secret)} c ${b64} d`;
  assert.equal(makeScrub([secret])(text), "a *** b *** c *** d");
});

test("the URL-encoded form differs from the plain one when the secret has special characters", () => {
  const secret = "ghp_abcd/efgh+1234";
  const encoded = encodeURIComponent(secret);
  assert.notEqual(encoded, secret);
  assert.equal(makeScrub([secret])(`a ${encoded} b`), "a *** b");
});

test("base64 without its padding is replaced too", () => {
  const secret = "secret-value1";
  const b64 = Buffer.from(secret).toString("base64");
  assert.match(b64, /=$/);
  assert.equal(makeScrub([secret])(`x ${b64.replace(/=+$/, "")} y`), "x *** y");
});

test("a secret shorter than 8 characters is replaced only in plain form", () => {
  const secret = "a b+c/d";
  const b64 = Buffer.from(secret).toString("base64");
  const encoded = encodeURIComponent(secret);
  assert.equal(makeScrub([secret])(`${secret} ${encoded} ${b64}`), `*** ${encoded} ${b64}`);
});

test("an empty secret changes nothing", () => {
  assert.equal(makeScrub([""])("text"), "text");
});
