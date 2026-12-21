import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { type CliIO, run } from "../src/cli.ts";

export const fixtures = join(dirname(fileURLToPath(import.meta.url)), "fixtures");

export async function cli(
  args: string[],
  cwd = fixtures,
): Promise<{ code: number; out: string; err: string }> {
  let out = "";
  let err = "";
  const io: CliIO = {
    stdout: (text) => {
      out += text;
    },
    stderr: (text) => {
      err += text;
    },
    cwd,
  };
  return { code: await run(args, io), out, err };
}

export function temporary(): { directory: string; remove: () => void } {
  const directory = mkdtempSync(join(tmpdir(), "owl-zod-openapi-"));
  return { directory, remove: () => rmSync(directory, { recursive: true, force: true }) };
}
