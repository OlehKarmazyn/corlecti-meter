import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

// What the owner is told about files the hourly job could not read, pinned like the rest of the owner's docs.

const collapse = (text: string): string => text.replace(/\s+/g, " ");

function section(): string {
  const doc = collapse(readFileSync("docs/troubleshooting.md", "utf8"));
  const start = doc.indexOf("## Files the job could not read");
  assert.ok(start !== -1, "troubleshooting.md has the section");
  const next = doc.indexOf(" ## ", start + 10);
  return doc.slice(start, next === -1 ? undefined : next);
}

test("the section says the totals are incomplete, where the signs are, and how to get the files read", () => {
  const text = section();
  assert.match(text, /usage totals may be incomplete/);
  assert.match(text, /`status\.json`/);
  assert.match(text, /`unread source files: N`/);
  assert.match(text, /exits? 1/);
  assert.match(text, /Full Disk Access/);
  assert.match(text, /`meter ingest` from a terminal/);
  assert.match(text, /left for the next run that can read them/);
});

test("the section says history.jsonl is one file and only the prompts of the unreadable project are held back until access returns", () => {
  const text = section();
  assert.match(text, /`history\.jsonl` is one file/);
  assert.match(text, /the prompts of a project folder the job may not read are held back/);
  assert.match(text, /the held-back prompts arrive in one run/);
});

test("the section says rows an older build stored with a slug stay, that no command repairs them and not to delete the store", () => {
  const text = section();
  assert.match(text, /stored with the transcript slug/);
  assert.match(text, /an unchanged file is skipped/);
  assert.match(text, /old requests keep the slug and the new ones get the git root/);
  assert.match(text, /no command repairs it/);
  assert.match(text, /Claude Code deletes old logs/);
  assert.match(text, /grant access before the first job run/);
  assert.ok(!/delete the store|remove the store|delete-data|rm [^ ]*meter\.db/i.test(text), text);
});
