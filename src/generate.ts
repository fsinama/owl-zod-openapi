import { STATUS_CODES } from "node:http";
import { SchemaCollector } from "./schema.ts";
import {
  type ApiDefinition,
  type BodyDefinition,
  type GenerateOptions,
  GenerationError,
  type Json,
  type JsonObject,
  METHODS,
  type OpenApiDocument,
  type ResponseDefinition,
  type Route,
  type Schema,
} from "./types.ts";

const isSchema = (value: unknown): value is Schema =>
  typeof value === "object" && value !== null && "_zod" in value;

/** `/users/:id` becomes `/users/{id}`. */
export function normalisePath(path: string): string {
  return path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, "{$1}");
}

/** `get /users/{id}/orders` becomes `getUsersByIdOrders`. */
export function defaultOperationId(method: string, path: string): string {
  const words = path
    .split("/")
    .filter((segment) => segment !== "")
    .flatMap((segment) => {
      const parameter = /^\{(.+)\}$/.exec(segment);
      return parameter ? ["by", parameter[1] as string] : [segment];
    })
    .flatMap((word) => word.split(/[^A-Za-z0-9]+/))
    .filter((word) => word !== "");
  return method + words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join("");
}

function description(status: string): string {
  if (status === "default") return "Unexpected error";
  return STATUS_CODES[status] ?? (/^[1-5]XX$/.test(status) ? `Any ${status} response` : "Response");
}

/** Builds the OpenAPI 3.1 document of an API definition. */
export function generate(api: ApiDefinition, options: GenerateOptions = {}): OpenApiDocument {
  if (typeof api?.info?.title !== "string" || typeof api.info.version !== "string") {
    throw new GenerationError('the definition needs "info" with a title and a version');
  }
  if (!Array.isArray(api.routes)) throw new GenerationError('the definition needs "routes"');
  const collector = new SchemaCollector(options);
  const schemes = new Set(Object.keys(api.securitySchemes ?? {}));
  const paths: OpenApiDocument["paths"] = {};
  const operations = new Map<string, string>();

  const checkSecurity = (requirements: Record<string, string[]>[] | undefined): void => {
    for (const name of (requirements ?? []).flatMap((requirement) => Object.keys(requirement))) {
      if (!schemes.has(name)) {
        throw new GenerationError(`security scheme '${name}' is not declared in securitySchemes`);
      }
    }
  };

  /** One entry per key of a `z.object`: a parameter, or a response header. */
  const fields = (
    schema: Schema,
    what: string,
    io: "input" | "output" = "input",
  ): { name: string; field: JsonObject }[] => {
    const converted = collector.lookup(collector.convert(schema, io));
    const properties = converted.properties;
    if (converted.type !== "object" || typeof properties !== "object" || properties === null) {
      throw new GenerationError(`${what} must be a z.object`);
    }
    const required = new Set(Array.isArray(converted.required) ? converted.required : []);
    return Object.entries(properties as JsonObject).map(([name, value]) => {
      // The description belongs to the parameter, not to its schema.
      const { description: text, deprecated, ...rest } = value as JsonObject;
      return {
        name,
        field: {
          ...(text === undefined ? {} : { description: text }),
          required: required.has(name),
          ...(deprecated === true ? { deprecated: true } : {}),
          schema: rest,
        },
      };
    });
  };

  const operation = (route: Route, path: string): JsonObject => {
    const placeholders = [...path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1] as string);
    const parameters: Json[] = [];
    const declared = route.params ? fields(route.params, "params") : [];
    for (const { name, field } of declared) {
      if (!placeholders.includes(name)) {
        throw new GenerationError(`params declares '${name}', which is not in the path`);
      }
      if (field.required !== true) {
        throw new GenerationError(`path parameter '${name}' cannot be optional`);
      }
    }
    for (const name of placeholders) {
      const found = declared.find((entry) => entry.name === name);
      if (!found) throw new GenerationError(`path parameter '{${name}}' is missing from params`);
      parameters.push({ name, in: "path", ...found.field });
    }
    for (const [where, schema] of [
      ["query", route.query],
      ["header", route.headers],
      ["cookie", route.cookies],
    ] as const) {
      if (schema === undefined) continue;
      for (const { name, field } of fields(schema, where))
        parameters.push({ name, in: where, ...field });
    }

    let requestBody: JsonObject | undefined;
    if (route.body !== undefined) {
      const body: BodyDefinition = isSchema(route.body) ? { schema: route.body } : route.body;
      requestBody = {
        ...(body.description === undefined ? {} : { description: body.description }),
        required: body.required ?? true,
        content: {
          [body.contentType ?? "application/json"]: {
            schema: collector.convert(body.schema, "input"),
          },
        },
      };
    }

    const responses: JsonObject = {};
    const statuses = Object.keys(route.responses ?? {});
    if (statuses.length === 0) throw new GenerationError("a route needs at least one response");
    for (const status of statuses) {
      if (!/^(default|[1-5]\d\d|[1-5]XX)$/.test(status)) {
        throw new GenerationError(
          `'${status}' is not a status code, a range like 4XX or "default"`,
        );
      }
      const given = route.responses[status];
      const response: ResponseDefinition =
        given === null || given === undefined ? {} : isSchema(given) ? { schema: given } : given;
      try {
        const headers = response.headers
          ? Object.fromEntries(
              fields(response.headers, "response headers", "output").map(({ name, field }) => [
                name,
                field,
              ]),
            )
          : undefined;
        responses[status] = {
          description: response.description ?? description(status),
          ...(headers ? { headers } : {}),
          ...(response.schema
            ? {
                content: {
                  [response.contentType ?? "application/json"]: {
                    schema: collector.convert(response.schema, "output"),
                  },
                },
              }
            : {}),
        };
      } catch (error) {
        if (!(error instanceof GenerationError)) throw error;
        throw new GenerationError(`response ${status}: ${error.message}`);
      }
    }

    checkSecurity(route.security);
    const operationId = route.operationId ?? defaultOperationId(route.method, path);
    const taken = operations.get(operationId);
    if (taken !== undefined) {
      throw new GenerationError(`operationId '${operationId}' is already used by ${taken}`);
    }
    operations.set(operationId, `${route.method.toUpperCase()} ${path}`);
    return {
      operationId,
      ...(route.summary === undefined ? {} : { summary: route.summary }),
      ...(route.description === undefined ? {} : { description: route.description }),
      ...(route.tags?.length ? { tags: route.tags } : {}),
      ...(route.deprecated ? { deprecated: true } : {}),
      ...(route.security === undefined ? {} : { security: route.security }),
      ...(parameters.length > 0 ? { parameters } : {}),
      ...(requestBody ? { requestBody } : {}),
      responses,
    };
  };

  for (const route of api.routes) {
    const path = normalisePath(String(route?.path));
    const label = `${String(route?.method).toUpperCase()} ${path}`;
    try {
      if (!METHODS.includes(route?.method)) throw new GenerationError("unknown HTTP method");
      if (!path.startsWith("/")) throw new GenerationError("the path must start with '/'");
      const item = paths[path] ?? {};
      paths[path] = item;
      if (item[route.method]) throw new GenerationError("the route is defined twice");
      item[route.method] = operation(route, path);
    } catch (error) {
      if (!(error instanceof GenerationError)) throw error;
      throw new GenerationError(`${label}: ${error.message}`);
    }
  }
  // Two templates that differ only by the names of their parameters are the same path.
  const shapes = new Map<string, string>();
  for (const path of Object.keys(paths)) {
    const shape = path.replace(/\{[^}]+\}/g, "{}");
    const other = shapes.get(shape);
    if (other) throw new GenerationError(`paths '${other}' and '${path}' are the same template`);
    shapes.set(shape, path);
  }

  for (const [index, schema] of (api.schemas ?? []).entries()) {
    if (typeof collector.convert(schema, "output").$ref !== "string") {
      throw new GenerationError(`schemas[${index}] needs an id: add .meta({ id: "Name" })`);
    }
  }
  checkSecurity(api.security);

  const resolved = collector.resolve(paths as Json);
  const components: JsonObject = {
    ...(Object.keys(resolved.schemas).length > 0 ? { schemas: resolved.schemas } : {}),
    ...(api.securitySchemes && schemes.size > 0 ? { securitySchemes: api.securitySchemes } : {}),
  };
  return {
    openapi: "3.1.0",
    info: api.info,
    ...(api.servers?.length ? { servers: api.servers } : {}),
    ...(api.tags?.length ? { tags: api.tags } : {}),
    ...(api.security === undefined ? {} : { security: api.security }),
    paths: resolved.document as OpenApiDocument["paths"],
    ...(Object.keys(components).length > 0 ? { components } : {}),
  };
}
