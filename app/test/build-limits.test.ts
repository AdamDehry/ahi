/** A build started by a server that may never gain rights may not either. */
import { strict as assert } from "node:assert";
import { it } from "node:test";
import { limitsOf } from "../src/review/launches.js";

it("the build gets the server's own limit, and a computer without it keeps what it has", () => {
  assert.deepEqual(limitsOf("Name:\tnode\nNoNewPrivs:\t1\nSeccomp:\t0\n"), ["--property=NoNewPrivileges=yes"]);
  assert.deepEqual(limitsOf("Name:\tnode\nNoNewPrivs:\t0\nSeccomp:\t0\n"), []);
  assert.deepEqual(limitsOf(""), []);
});
