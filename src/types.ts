import type * as z from "zod";

export type Schema = z.core.$ZodType;

/** A JSON value as it appears in the generated document. */
export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

export type Method = "get" | "put" | "post" | "delete" | "options" | "head" | "patch" | "trace";

export const METHODS: readonly Method[] = [
  "get",
  "put",
  "post",
  "delete",
  "options",
  "head",
  "patch",
  "trace",
];

export interface BodyDefinition {
  schema: Schema;
  /** Default `application/json`. */
  contentType?: string;
  description?: string;
  /** Default true. */
  required?: boolean;
}

export interface ResponseDefinition {
  /** Default: the standard reason phrase of the status, for instance "Not Found". */
  description?: string;
  /** Without a schema the response has no content. */
  schema?: Schema;
  /** Default `application/json`. */
  contentType?: string;
  /** A `z.object` whose keys are the header names. */
  headers?: Schema;
}

export interface Route {
  method: Method;
  /** `/users/{id}` or `/users/:id`. */
  path: string;
  /** Default: built from the method and the path, for instance `getUsersById`. */
  operationId?: string;
  summary?: string;
  description?: string;
  tags?: string[];
  deprecated?: boolean;
  /** Overrides the security of the document. An empty array makes the route public. */
  security?: Record<string, string[]>[];
  /** A `z.object` with one key per placeholder of the path. */
  params?: Schema;
  /** A `z.object` with one key per query parameter. */
  query?: Schema;
  /** A `z.object` with one key per request header. */
  headers?: Schema;
  /** A `z.object` with one key per cookie. */
  cookies?: Schema;
  body?: Schema | BodyDefinition;
  /** By status code, `default` or a range such as `4XX`. `null` means no content. */
  responses: Record<string, Schema | ResponseDefinition | null>;
}

export interface ApiDefinition {
  info: { title: string; version: string; [key: string]: Json };
  servers?: { url: string; description?: string }[];
  tags?: { name: string; description?: string }[];
  /** Security applied to every route that does not set its own. */
  security?: Record<string, string[]>[];
  /** By name, as in `components.securitySchemes`. */
  securitySchemes?: Record<string, JsonObject>;
  routes: Route[];
  /** Schemas to list in `components.schemas` even when no route uses them. They need an id. */
  schemas?: Schema[];
}

export interface GenerateOptions {
  /**
   * Zod writes the regular expression it validates with next to `format`.
   * It is dropped by default: `format: uuid` says the same in one word.
   */
  keepFormatPatterns?: boolean;
}

export interface OpenApiDocument extends JsonObject {
  openapi: "3.1.0";
  info: JsonObject;
  paths: { [path: string]: { [method: string]: JsonObject } };
}

/** Returns the definition unchanged: it only gives the editor the types. */
export function defineApi(definition: ApiDefinition): ApiDefinition {
  return definition;
}

/** Returns the route unchanged: it only gives the editor the types. */
export function route(definition: Route): Route {
  return definition;
}

export class GenerationError extends Error {
  override name = "GenerationError";
}
