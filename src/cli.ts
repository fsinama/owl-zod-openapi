import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { generate } from "./generate.ts";
import { type ApiDefinition, GenerationError, type Json } from "./types.ts";
import { toYaml } from "./yaml.ts";

export const VERSION = "0.1.0";

const HELP = `Usage: owl-zod-openapi <module> [options]

Writes the OpenAPI 3.1 document of the API definition exported by <module>,
a JavaScript or TypeScript file whose default export comes from defineApi().

Options:
  -o, --output <file>   Write to a file instead of standard output
  -f, --format <kind>   json or yaml (default: from the extension of --output, else json)
  -e, --export <name>   Export to read (default: default)
      --check           Do not write: fail when --output is not up to date
      --keep-patterns   Keep the regular expressions Zod adds next to "format"
  -h, --help
  -v, --version

Exit codes: 0 success, 1 the definition is invalid or --output is out of date, 2 usage error.
`;

export interface CliIO {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  cwd: string;
}

const defaultIO: CliIO = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  cwd: process.cwd(),
};

/** Runs the command line and resolves to the exit code. */
export async function run(argv: string[], io: CliIO = defaultIO): Promise<number> {
  let parsed: ReturnType<typeof parse>;
  try {
    parsed = parse(argv);
  } catch (error) {
    io.stderr(`${(error as Error).message}\n`);
    return 2;
  }
  const { values, positionals } = parsed;
  if (values.version) {
    io.stdout(`${VERSION}\n`);
    return 0;
  }
  if (values.help) {
    io.stdout(HELP);
    return 0;
  }
  const usage = (message: string): number => {
    io.stderr(`${message}\n`);
    return 2;
  };
  if (positionals.length !== 1)
    return usage("Give one module, for instance: owl-zod-openapi src/api.ts");
  const output = values.output === undefined ? undefined : resolve(io.cwd, values.output);
  const extension = output ? extname(output).toLowerCase() : "";
  const format = values.format ?? (extension === ".yaml" || extension === ".yml" ? "yaml" : "json");
  if (format !== "json" && format !== "yaml") return usage("--format must be json or yaml");
  if (values.check && !output) return usage("--check needs --output");

  const file = resolve(io.cwd, positionals[0] as string);
  if (!existsSync(file)) return usage(`Module '${positionals[0]}' not found`);
  let loaded: Record<string, unknown>;
  try {
    loaded = (await import(pathToFileURL(file).href)) as Record<string, unknown>;
  } catch (error) {
    io.stderr(`Cannot load '${positionals[0]}': ${(error as Error).message}\n`);
    return 1;
  }
  const name = values.export ?? "default";
  const definition = loaded[name];
  if (typeof definition !== "object" || definition === null) {
    io.stderr(`'${positionals[0]}' has no export named '${name}' holding an API definition\n`);
    return 1;
  }

  let text: string;
  try {
    const document = generate(definition as ApiDefinition, {
      keepFormatPatterns: values["keep-patterns"] === true,
    });
    text = format === "yaml" ? toYaml(document as Json) : `${JSON.stringify(document, null, 2)}\n`;
  } catch (error) {
    if (!(error instanceof GenerationError)) throw error;
    io.stderr(`${error.message}\n`);
    return 1;
  }

  if (!output) {
    io.stdout(text);
    return 0;
  }
  const shown = relative(io.cwd, output) || output;
  if (values.check) {
    const current = existsSync(output) ? readFileSync(output, "utf8") : null;
    if (current === text) {
      io.stdout(`${shown} is up to date\n`);
      return 0;
    }
    if (current === null) {
      io.stderr(`${shown} does not exist: run without --check to create it\n`);
      return 1;
    }
    const now = text.split("\n");
    const line = current.split("\n").findIndex((value, index) => value !== now[index]);
    io.stderr(
      `${shown} is out of date (first difference at line ${(line === -1 ? current.split("\n").length : line) + 1}): run without --check to update it\n`,
    );
    return 1;
  }
  mkdirSync(dirname(output), { recursive: true });
  writeFileSync(output, text);
  io.stdout(`Wrote ${shown}\n`);
  return 0;
}

function parse(argv: string[]) {
  return parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      output: { type: "string", short: "o" },
      format: { type: "string", short: "f" },
      export: { type: "string", short: "e" },
      check: { type: "boolean", default: false },
      "keep-patterns": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });
}
