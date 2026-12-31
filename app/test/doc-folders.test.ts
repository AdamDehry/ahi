// Documents → the real AHI folder tree : the listing, the preview, add a folder, and the rails.
import { after, describe, it } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { addDocFolder, listDocs, openInside, previewDoc, registerDocTreeRoutes, resolveDoc, secretLooking } from "../src/doc-tree.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "doc-tree-")));
const outside = realpathSync(mkdtempSync(join(tmpdir(), "doc-tree-out-")));
after(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});
for (const d of ["AHI_OS", "AI", "archive", "business/studio/website", "personal", ".secrets", "node_modules/x", "empty"]) mkdirSync(join(root, d), { recursive: true });
writeFileSync(join(root, "OPERATING-MAP.md"), "# Operating map\n\nWhere everything lives.\n");
writeFileSync(join(root, "AHI_OS/notes.md"), "# System notes\n");
writeFileSync(join(root, "AHI_OS/shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
writeFileSync(join(root, "business/studio/plan.md"), "# Plan\n");
writeFileSync(join(root, "business/.env"), "KEY=nope");
writeFileSync(join(root, "business/api-token.txt"), "nope");
writeFileSync(join(root, "business/server.pem"), "nope");
writeFileSync(join(root, "business/photo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
writeFileSync(join(root, "business/blob.bin"), Buffer.from([0, 1, 2, 3]));
writeFileSync(join(outside, "secret.md"), "outside");
symlinkSync(outside, join(root, "business/link-out"));
symlinkSync(join(outside, "secret.md"), join(root, "business/link.md"));

describe("documents tree", () => {
  it("lists the root: folders first (AHI_OS only for the operator), the operating map as a loose file; never dot-folders or node_modules", () => {
    const e = listDocs(root, "")!;
    assert.deepEqual(e.map((x) => x.name), ["AI", "archive", "business", "empty", "personal", "OPERATING-MAP.md"]);
    assert.deepEqual(listDocs(root, "", true)!.map((x) => x.name), ["AHI_OS", "AI", "archive", "business", "empty", "personal", "OPERATING-MAP.md"]);
    assert.equal(e.find((x) => x.name === "business")!.hasChildren, true);
    assert.equal(e.find((x) => x.name === "empty")!.hasChildren, false);
    assert.equal(e.find((x) => x.name === "OPERATING-MAP.md")!.kind, "file");
  });

  it("folders nest one level at a time; credential-looking files and symlinks are never listed", () => {
    const e = listDocs(root, "business")!;
    assert.deepEqual(e.map((x) => x.path), ["business/studio", "business/blob.bin", "business/photo.png"]);
    assert.deepEqual(listDocs(root, "business/studio")!.map((x) => x.name), ["website", "plan.md"]);
  });

  it("no way out of the root or into hidden or secret entries", () => {
    for (const bad of ["../", "..", "business/../..", ".secrets", "business/.env", "business/api-token.txt", "business/server.pem", "business/link-out", "business/link.md", "node_modules/x"])
      assert.equal(resolveDoc(root, bad), null, bad);
    assert.equal(listDocs(root, "business/link-out"), null);
    assert.equal(previewDoc(root, "business/link.md"), null);
    assert.equal(previewDoc(root, "business/.env"), null);
    assert.ok(secretLooking("prod.env") && secretLooking("credentials.json") && secretLooking("id_rsa") && !secretLooking("plan.md"));
  });

  it("previews: text inline, images by type, other bytes say why", () => {
    const md = previewDoc(root, "OPERATING-MAP.md")!;
    assert.equal(md.kind, "text");
    assert.match(md.kind === "text" ? md.text : "", /Where everything lives/);
    assert.equal(previewDoc(root, "business/photo.png")!.kind, "image");
    assert.equal(previewDoc(root, "business/blob.bin")!.kind, "none");
    assert.equal(previewDoc(root, "business"), null, "a folder is not a file");
  });

  it("a file's version: the same while nobody touches it, another when it is swapped for one of the same size and time", async () => {
    const at = join(root, "business/version.png"), of = () => previewDoc(root, "business/version.png")!.version;
    writeFileSync(at, "one"); const st = statSync(at), was = of();
    assert.ok(was); readFileSync(at); assert.equal(of(), was);
    writeFileSync(`${at}.new`, "two"); utimesSync(`${at}.new`, st.atime, st.mtime); renameSync(`${at}.new`, at);
    assert.notEqual(of(), was, "another file in its place"); const next = of();
    await new Promise((r) => setTimeout(r, 20)); // the disk's clock ticks every few ms
    chmodSync(at, 0o600); assert.notEqual(of(), next, "its change time counts, whatever time it says it was written");
    rmSync(at);
  });

  it("a big file is read only up to the cap; a symlink is never opened, even if handed straight to the reader", () => {
    writeFileSync(join(root, "big.log"), "x".repeat(600 * 1024));
    const p = previewDoc(root, "big.log")!;
    assert.equal(p.kind, "text");
    assert.equal(p.kind === "text" && p.truncated, true);
    assert.equal(p.kind === "text" ? p.text.length : 0, 512 * 1024);
    assert.equal(openInside(root, join(root, "business/link.md")), null, "O_NOFOLLOW refuses the swapped-in symlink");
    assert.equal(openInside(root, join(outside, "secret.md")), null, "a file outside the root is refused by its real path");
  });

  it("add a folder: made on disk inside the parent; bad names, hidden parents and duplicates refused", () => {
    assert.deepEqual(addDocFolder(root, "business/studio", "Leases"), { path: "business/studio/Leases" });
    assert.ok(listDocs(root, "business/studio")!.some((x) => x.name === "Leases"));
    assert.equal((addDocFolder(root, "business/studio", "Leases") as { status: number }).status, 409);
    assert.equal((addDocFolder(root, "business", "../escape") as { status: number }).status, 400);
    assert.equal((addDocFolder(root, "business", ".hidden") as { status: number }).status, 400);
    assert.equal((addDocFolder(root, ".secrets", "x") as { status: number }).status, 404);
    assert.equal((addDocFolder(root, "business/link-out", "x") as { status: number }).status, 404);
  });
});

describe("the system folder: hidden from average users, admins included; the operator sees it", () => {
  it("for an average user it does not exist: not listed, not opened, not previewed, nothing added inside or beside it by name", () => {
    for (const rel of ["AHI_OS", "ahi_os", "AHI_OS/notes.md", "AHI_OS/../AHI_OS"]) assert.equal(resolveDoc(root, rel), null, rel);
    assert.equal(listDocs(root, "AHI_OS"), null);
    assert.equal(previewDoc(root, "AHI_OS/notes.md"), null);
    assert.equal((addDocFolder(root, "AHI_OS", "x") as { status: number }).status, 404);
    assert.equal((addDocFolder(root, "", "ahi_os") as { status: number }).status, 400);
    assert.deepEqual(addDocFolder(root, "business", "AHI_OS"), { path: "business/AHI_OS" }, "only the top-level one is the system folder");
  });

  it("the operator lists, previews and adds inside it", () => {
    assert.deepEqual(listDocs(root, "AHI_OS", true)!.map((x) => x.name), ["notes.md", "shot.png"]);
    assert.equal(previewDoc(root, "AHI_OS/notes.md", true)!.kind, "text");
    assert.deepEqual(addDocFolder(root, "AHI_OS", "scratch", true), { path: "AHI_OS/scratch" });
  });

  it("routes: the flag comes from the signed-in user, never from the request", async () => {
    const as = (u: { userId: string; admin?: boolean; operator?: boolean } | null) => {
      const app = new Hono();
      registerDocTreeRoutes(app, { resolveUser: () => u, root: () => root });
      return app;
    };
    const owner = as({ userId: "other", admin: true });
    const operator = as({ userId: "owner", admin: true, operator: true });
    const names = async (a: Hono, q = "") => ((await (await a.request(`/app/docs/tree${q}`)).json()) as { entries: { name: string }[] }).entries.map((e) => e.name);
    assert.ok(!(await names(owner)).includes("AHI_OS"));
    assert.ok(!(await names(owner, "?path=&operator=1&showSystem=1")).includes("AHI_OS"));
    assert.ok((await names(operator)).includes("AHI_OS"));
    for (const url of ["/app/docs/tree?path=AHI_OS", "/app/docs/preview?path=AHI_OS/notes.md", "/app/docs/raw?path=AHI_OS/shot.png"]) {
      assert.equal((await owner.request(url)).status, 404, url);
      assert.equal((await operator.request(url)).status, 200, url);
    }
    const add = (a: Hono, body: unknown) => a.request("/app/docs/folders", { method: "POST", headers: { "content-type": "application/json", "x-ahi-review": "1" }, body: JSON.stringify(body) });
    assert.equal((await add(owner, { parent: "AHI_OS", name: "y" })).status, 404);
    assert.equal((await add(operator, { parent: "AHI_OS", name: "y" })).status, 200);
    assert.equal((await as({ userId: "owner", admin: false, operator: true }).request("/app/docs/tree")).status, 403, "operator without admin sees nothing");
  });
});
