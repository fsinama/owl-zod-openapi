import * as z from "zod";
import {
  type GenerateOptions,
  GenerationError,
  type Json,
  type JsonObject,
  type Schema,
} from "./types.ts";

export type Direction = "input" | "output";

/** Prefix of a reference to a request-side schema, until its final name is known. */
const INPUT_REF = "#/$input/";
const OUTPUT_REF = "#/components/schemas/";
const INT32 = 2 ** 31;

/** Types with no JSON form and no sensible stand-in. */
const NO_JSON_FORM: Record<string, string> = {
  symbol: "a symbol",
  undefined: "undefined",
  void: "void",
  nan: "NaN",
  map: "a Map",
  set: "a Set",
  function: "a function",
  transform: "a transform whose result type is unknown: follow it with .pipe(schema)",
};

const isObject = (value: Json | undefined): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** JSON text with sorted keys: equal values give equal text. */
export function stable(value: Json): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (isObject(value)) {
    return `{${Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${stable(value[key] as Json)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function mapRefs(value: Json, rename: (ref: string) => string): Json {
  if (Array.isArray(value)) return value.map((item) => mapRefs(item, rename));
  if (!isObject(value)) return value;
  const result: JsonObject = {};
  for (const [key, child] of Object.entries(value)) {
    result[key] =
      key === "$ref" && typeof child === "string" ? rename(child) : mapRefs(child, rename);
  }
  return result;
}

function refs(value: Json, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) for (const item of value) refs(item, found);
  else if (isObject(value)) {
    for (const [key, child] of Object.entries(value)) {
      if (key === "$ref" && typeof child === "string") found.add(child);
      else refs(child, found);
    }
  }
  return found;
}

/**
 * Converts Zod schemas and gathers the ones that carry an id into
 * `components.schemas`. A schema used in requests and in responses is listed
 * once when both sides have the same shape, twice (`User`, `UserInput`) when a
 * default, a transform or a codec makes them differ.
 */
export class SchemaCollector {
  readonly #defs: Record<Direction, Map<string, Json>> = { input: new Map(), output: new Map() };
  readonly #options: GenerateOptions;

  constructor(options: GenerateOptions = {}) {
    this.#options = options;
  }

  /** Converts one schema. References in the result are settled later by `resolve`. */
  convert(schema: Schema, io: Direction): JsonObject {
    const problems: string[] = [];
    let raw: JsonObject;
    try {
      raw = z.toJSONSchema(schema, {
        target: "draft-2020-12",
        io,
        cycles: "ref",
        reused: "inline",
        unrepresentable: "any",
        override: (context) => {
          const def = context.zodSchema._zod.def as { type: string; catchall?: unknown };
          const json = context.jsonSchema as JsonObject;
          if (def.type === "date") {
            json.type = "string";
            json.format = "date-time";
          } else if (def.type === "bigint") {
            json.type = "integer";
            json.format = "int64";
          } else if (def.type in NO_JSON_FORM) {
            const at = context.path.length > 0 ? ` at ${context.path.join(".")}` : "";
            problems.push(`${NO_JSON_FORM[def.type]} cannot be described in OpenAPI${at}`);
          }
          if (!this.#options.keepFormatPatterns && "format" in json && "pattern" in json) {
            delete json.pattern;
          }
          if (json.type === "integer") {
            if (json.minimum === -INT32 && json.maximum === INT32 - 1) {
              json.format = "int32";
              delete json.minimum;
              delete json.maximum;
            }
            // The limits of a JavaScript number, not a rule of the API.
            if (json.minimum === Number.MIN_SAFE_INTEGER) delete json.minimum;
            if (json.maximum === Number.MAX_SAFE_INTEGER) delete json.maximum;
          }
          // Zod closes every response object. An API that adds a field tomorrow
          // must not break today's clients: only z.strictObject stays closed.
          if (
            def.type === "object" &&
            def.catchall === undefined &&
            json.additionalProperties === false
          ) {
            delete json.additionalProperties;
          }
        },
      }) as JsonObject;
    } catch (error) {
      throw new GenerationError((error as Error).message);
    }
    if (problems.length > 0) throw new GenerationError(problems.join("; "));

    const { $schema: _, $defs, ...root } = raw;
    const prefix = io === "input" ? INPUT_REF : OUTPUT_REF;
    const rename = (ref: string): string => {
      if (!ref.startsWith("#/$defs/")) throw new GenerationError(`unexpected reference '${ref}'`);
      return prefix + ref.slice(8);
    };
    for (const [name, def] of Object.entries(isObject($defs) ? $defs : {})) {
      if (!/^[A-Za-z0-9._-]+$/.test(name)) {
        throw new GenerationError(
          `schema id '${name}' may only hold letters, digits, '.', '_' and '-'`,
        );
      }
      const settled = mapRefs(def, rename);
      const known = this.#defs[io].get(name);
      if (known !== undefined && stable(known) !== stable(settled)) {
        throw new GenerationError(`two different schemas share the id '${name}'`);
      }
      this.#defs[io].set(name, settled);
    }
    return mapRefs(root, rename) as JsonObject;
  }

  /** Follows a reference returned by `convert` to the schema it names. */
  lookup(schema: JsonObject): JsonObject {
    const ref = schema.$ref;
    if (typeof ref !== "string") return schema;
    const io: Direction = ref.startsWith(INPUT_REF) ? "input" : "output";
    const found = this.#defs[io].get(ref.slice((io === "input" ? INPUT_REF : OUTPUT_REF).length));
    return isObject(found) ? this.lookup(found) : schema;
  }

  /** Names of the schemas whose request side differs from their response side. */
  #split(): Set<string> {
    const { input, output } = this.#defs;
    const asOutput = (value: Json): Json =>
      mapRefs(value, (ref) =>
        ref.startsWith(INPUT_REF) ? OUTPUT_REF + ref.slice(INPUT_REF.length) : ref,
      );
    const split = new Set<string>();
    for (const [name, def] of input) {
      const other = output.get(name);
      if (other !== undefined && stable(asOutput(def)) !== stable(other)) split.add(name);
    }
    // A schema that contains a split one is split too, or its request side
    // would point at the response shape.
    for (let grown = true; grown; ) {
      grown = false;
      for (const [name, def] of input) {
        if (split.has(name) || !output.has(name)) continue;
        const uses = [...refs(def)].some(
          (ref) => ref.startsWith(INPUT_REF) && split.has(ref.slice(INPUT_REF.length)),
        );
        if (uses) {
          split.add(name);
          grown = true;
        }
      }
    }
    return split;
  }

  /**
   * Gives request-side references their final name in `document` and returns
   * `components.schemas`, sorted by name.
   */
  resolve<T extends Json>(document: T): { document: T; schemas: JsonObject } {
    const { input, output } = this.#defs;
    const split = this.#split();
    const name = (id: string): string => (split.has(id) ? `${id}Input` : id);
    const settle = (value: Json): Json =>
      mapRefs(value, (ref) =>
        ref.startsWith(INPUT_REF) ? OUTPUT_REF + name(ref.slice(INPUT_REF.length)) : ref,
      );
    const schemas = new Map<string, Json>(output);
    for (const [id, def] of input) {
      if (output.has(id) && !split.has(id)) continue;
      if (split.has(id) && (output.has(name(id)) || input.has(name(id)))) {
        throw new GenerationError(
          `'${id}' needs a request variant named '${name(id)}', but that id is already taken`,
        );
      }
      schemas.set(name(id), settle(def));
    }
    const sorted: JsonObject = {};
    for (const key of [...schemas.keys()].sort()) sorted[key] = schemas.get(key) as Json;
    return { document: settle(document) as T, schemas: sorted };
  }
}
