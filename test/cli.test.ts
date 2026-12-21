import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { parse } from "yaml";
import { VERSION } from "../src/cli.ts";
import { cli, fixtures, temporary } from "./helpers.ts";

describe("command line", () => {
  it("prints the JSON document on standard output", async () => {
    const { code, out, err } = await cli(["api.ts"]);
    assert.equal(code, 0, err);
    const document = JSON.parse(out);
    assert.equal(document.openapi, "3.1.0");
    assert.equal(document.info.title, "Invoices");
    assert.ok(document.paths["/invoices/{id}"]);
  });

  it("prints YAML that reads back as the same document", async () => {
    const json = await cli(["api.ts"]);
    const yaml = await cli(["api.ts", "--format", "yaml"]);
    assert.equal(yaml.code, 0, yaml.err);
    assert.deepEqual(parse(yaml.out), JSON.parse(json.out));
  });

  it("writes a file, picks the format from its extension, then checks it", async () => {
    const { directory, remove } = temporary();
    try {
      const target = join(directory, "out", "openapi.yaml");
      const written = await cli(["api.ts", "-o", target]);
      assert.equal(written.code, 0, written.err);
      assert.match(written.out, /^Wrote /);
      assert.match(readFileSync(target, "utf8"), /^openapi: "3\.1\.0"\n/);

      const fresh = await cli(["api.ts", "-o", target, "--check"]);
      assert.equal(fresh.code, 0, fresh.err);
      assert.match(fresh.out, /is up to date/);

      writeFileSync(target, readFileSync(target, "utf8").replace("Invoices", "Bills"));
      const stale = await cli(["api.ts", "-o", target, "--check"]);
      assert.equal(stale.code, 1);
      assert.match(stale.err, /is out of date \(first difference at line \d+\)/);

      const missing = await cli(["api.ts", "-o", join(directory, "none.json"), "--check"]);
      assert.equal(missing.code, 1);
      assert.match(missing.err, /does not exist: run without --check to create it/);
    } finally {
      remove();
    }
  });

  it("reads a named export", async () => {
    const { code, out, err } = await cli(["broken.ts", "--export", "small"]);
    assert.equal(code, 0, err);
    assert.equal(JSON.parse(out).info.title, "Small");
  });

  it("exits 1 with the reason when the definition is invalid", async () => {
    const broken = await cli(["broken.ts"]);
    assert.equal(broken.code, 1);
    assert.equal(broken.out, "");
    assert.match(broken.err, /operationId 'list' is already used/);

    const wrong = await cli(["broken.ts", "-e", "notAnApi"]);
    assert.equal(wrong.code, 1);
    assert.match(wrong.err, /has no export named 'notAnApi' holding an API definition/);
  });

  it("exits 2 on a usage error", async () => {
    for (const args of [
      [],
      ["api.ts", "broken.ts"],
      ["missing.ts"],
      ["api.ts", "--format", "xml"],
      ["api.ts", "--check"],
      ["api.ts", "--unknown"],
    ]) {
      const { code, err } = await cli(args);
      assert.equal(code, 2, `${args.join(" ")}: ${err}`);
      assert.notEqual(err, "");
    }
  });

  it("prints its version and help", async () => {
    assert.equal((await cli(["--version"])).out, `${VERSION}\n`);
    const help = await cli(["-h"]);
    assert.equal(help.code, 0);
    assert.match(help.out, /^Usage: owl-zod-openapi <module>/);
  });

  it("runs as a program", () => {
    const bin = join(fixtures, "..", "..", "src", "bin.ts");
    const ok = spawnSync(process.execPath, [bin, "api.ts", "-f", "yaml"], {
      cwd: fixtures,
      encoding: "utf8",
    });
    assert.equal(ok.status, 0, ok.stderr);
    assert.match(ok.stdout, /^openapi: "3\.1\.0"\n/);
    const bad = spawnSync(process.execPath, [bin, "broken.ts"], {
      cwd: fixtures,
      encoding: "utf8",
    });
    assert.equal(bad.status, 1);
  });
});
