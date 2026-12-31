/** What the agent says in the chat when a new card comes into Reviews. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { announcementText } from "../src/review/desk.js";

test("a card with nothing to decide is never called done: a check that failed is one too", () => {
  const said = announcementText({ lane: "GREEN", title: "Nightly backup check: 2 things need a look (build 20260101-010101-x)", desk: "ops" });
  assert.equal(said, "Nightly backup check: 2 things need a look. It's in Reviews, with nothing to decide.");
  assert.match(announcementText({ lane: "RED", title: "Pay the invoice", desk: "ops" }), /needs your fingerprint/);
});
