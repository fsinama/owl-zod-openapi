import assert from "node:assert/strict";
import { test } from "node:test";
import { Validator } from "@seriousme/openapi-schema-validator";
import * as z from "zod";
import {
  type ApiDefinition,
  defaultOperationId,
  generate,
  type JsonObject,
  normalisePath,
  type Route,
} from "../src/index.ts";
import api from "./fixtures/api.ts";

const info = { title: "Test", version: "1.0.0" };
const ok = { 200: z.object({ ok: z.boolean() }) };
const one = (route: Partial<Route>, extra: Partial<ApiDefinition> = {}) =>
  generate({ info, routes: [{ method: "get", path: "/x", responses: ok, ...route }], ...extra });
const op = (route: Partial<Route>, extra: Partial<ApiDefinition> = {}): JsonObject => {
  const document = one(route, extra);
  const [item] = Object.values(document.paths);
  return Object.values(item ?? {})[0] as JsonObject;
};
const fails = (
  route: Partial<Route>,
  message: RegExp | string,
  extra: Partial<ApiDefinition> = {},
) => assert.throws(() => one(route, extra), { name: "GenerationError", message });

async function assertValid(document: object): Promise<void> {
  const result = await new Validator().validate(
    structuredClone(document) as Record<string, unknown>,
  );
  assert.equal(result.valid, true, JSON.stringify(result.errors, null, 2));
}

test("the example API gives a valid OpenAPI 3.1 document", async () => {
  const document = generate(api);
  await assertValid(document);
  assert.equal(document.openapi, "3.1.0");
  assert.deepEqual(Object.keys(document), [
    "openapi",
    "info",
    "servers",
    "tags",
    "security",
    "paths",
    "components",
  ]);
  assert.deepEqual(Object.keys(document.paths), ["/invoices", "/invoices/{id}", "/health"]);
  assert.deepEqual(Object.keys(document.paths["/invoices/{id}"] ?? {}), ["get", "delete"]);
  const components = document.components as { schemas: JsonObject; securitySchemes: JsonObject };
  assert.deepEqual(Object.keys(components.schemas), ["Invoice", "Money", "NewInvoice", "Problem"]);
  assert.deepEqual(components.securitySchemes, { bearer: { type: "http", scheme: "bearer" } });
});

test("generating twice gives the same document, and leaves the definition untouched", () => {
  const before = JSON.stringify(api.info);
  assert.equal(JSON.stringify(generate(api)), JSON.stringify(generate(api)));
  assert.equal(JSON.stringify(api.info), before);
});

test("a schema with an id becomes a component, referenced wherever it is used", () => {
  const User = z.object({ name: z.string() }).meta({ id: "User", description: "A person." });
  const document = one({
    method: "post",
    body: User,
    responses: { 200: User, 201: z.object({ users: z.array(User), owner: User.nullable() }) },
  });
  const ref = { $ref: "#/components/schemas/User" };
  const operation = document.paths["/x"]?.post as {
    requestBody: JsonObject;
    responses: JsonObject;
  };
  assert.deepEqual(operation.requestBody, {
    required: true,
    content: { "application/json": { schema: ref } },
  });
  assert.deepEqual(operation.responses["200"], {
    description: "OK",
    content: { "application/json": { schema: ref } },
  });
  assert.deepEqual(
    (
      (operation.responses["201"] as JsonObject).content as {
        "application/json": { schema: JsonObject };
      }
    )["application/json"].schema.properties,
    { users: { type: "array", items: ref }, owner: { anyOf: [ref, { type: "null" }] } },
  );
  assert.deepEqual(document.components, {
    schemas: {
      User: {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
        description: "A person.",
      },
    },
  });
});

test("a schema without an id stays inline and creates no component", () => {
  const document = one({ responses: { 200: z.object({ id: z.string() }) } });
  assert.equal("components" in document, false);
  assert.doesNotMatch(JSON.stringify(document), /\$ref|\$defs|\$schema/);
});

test("request and response shapes that differ give two components", async () => {
  const Settings = z
    .object({ theme: z.enum(["light", "dark"]).default("light"), seats: z.coerce.number().int() })
    .meta({ id: "Settings" });
  const Account = z.object({ name: z.string(), settings: Settings }).meta({ id: "Account" });
  const Plain = z.object({ label: z.string() }).meta({ id: "Plain" });
  const document = generate({
    info,
    routes: [
      {
        method: "put",
        path: "/account",
        body: z.object({ account: Account, plain: Plain }),
        responses: { 200: z.object({ account: Account, plain: Plain }) },
      },
    ],
  });
  await assertValid(document);
  const schemas = (document.components as { schemas: Record<string, JsonObject> }).schemas;
  assert.deepEqual(Object.keys(schemas), [
    "Account",
    "AccountInput",
    "Plain",
    "Settings",
    "SettingsInput",
  ]);
  // A default makes the field optional to send and always present in the answer.
  assert.deepEqual(schemas.Settings?.required, ["theme", "seats"]);
  assert.deepEqual(schemas.SettingsInput?.required, ["seats"]);
  // The request side of a schema that contains a split one points at the request variant.
  assert.deepEqual((schemas.Account as { properties: JsonObject }).properties.settings, {
    $ref: "#/components/schemas/Settings",
  });
  assert.deepEqual((schemas.AccountInput as { properties: JsonObject }).properties.settings, {
    $ref: "#/components/schemas/SettingsInput",
  });
  const text = JSON.stringify(document.paths);
  assert.match(
    text,
    /"requestBody".*"account":\{"\$ref":"#\/components\/schemas\/AccountInput"\}.*"responses"/,
  );
  assert.match(text, /"responses".*"account":\{"\$ref":"#\/components\/schemas\/Account"\}/);
  assert.equal(text.match(/schemas\/Plain"/g)?.length, 2);
  assert.doesNotMatch(JSON.stringify(document), /\$input|\$defs/);
});

test("a schema only used in requests keeps its name", () => {
  const Draft = z.object({ title: z.string().default("Untitled") }).meta({ id: "Draft" });
  const document = one({ method: "post", body: Draft });
  assert.deepEqual(Object.keys((document.components as { schemas: JsonObject }).schemas), [
    "Draft",
  ]);
  assert.match(JSON.stringify(document.paths), /"#\/components\/schemas\/Draft"/);
});

test("recursive schemas reference themselves", async () => {
  interface Category {
    name: string;
    children: Category[];
  }
  const Category: z.ZodType<Category> = z
    .lazy(() => z.object({ name: z.string(), children: z.array(Category) }))
    .meta({ id: "Category" });
  const document = one({ responses: { 200: Category } });
  await assertValid(document);
  const schemas = (document.components as { schemas: Record<string, JsonObject> }).schemas;
  assert.deepEqual((schemas.Category as { properties: JsonObject }).properties.children, {
    type: "array",
    items: { $ref: "#/components/schemas/Category" },
  });
});

test("cleans what Zod adds for JavaScript and keeps what the API means", () => {
  const schema = z.object({
    id: z.uuid(),
    email: z.email(),
    at: z.iso.datetime(),
    code: z.string().regex(/^[A-Z]{3}$/),
    count: z.int(),
    small: z.int32(),
    bounded: z.int().min(1).max(10),
    created: z.date(),
    big: z.bigint(),
    open: z.object({ a: z.string() }),
    closed: z.strictObject({ a: z.string() }),
    extra: z.looseObject({ a: z.string() }),
  });
  const properties = (
    op({ responses: { 200: schema } }).responses as {
      "200": { content: { "application/json": { schema: JsonObject } } };
    }
  )["200"].content["application/json"].schema.properties as Record<string, JsonObject>;
  assert.deepEqual(properties.id, { type: "string", format: "uuid" });
  assert.deepEqual(properties.email, { type: "string", format: "email" });
  assert.deepEqual(properties.at, { type: "string", format: "date-time" });
  assert.deepEqual(properties.code, { type: "string", pattern: "^[A-Z]{3}$" });
  assert.deepEqual(properties.count, { type: "integer" });
  assert.deepEqual(properties.small, { type: "integer", format: "int32" });
  assert.deepEqual(properties.bounded, { type: "integer", minimum: 1, maximum: 10 });
  assert.deepEqual(properties.created, { type: "string", format: "date-time" });
  assert.deepEqual(properties.big, { type: "integer", format: "int64" });
  assert.equal("additionalProperties" in (properties.open ?? {}), false);
  assert.equal(properties.closed?.additionalProperties, false);
  assert.deepEqual(properties.extra?.additionalProperties, {});

  const kept = generate(
    {
      info,
      routes: [{ method: "get", path: "/x", responses: { 200: z.object({ id: z.uuid() }) } }],
    },
    { keepFormatPatterns: true },
  );
  assert.match(JSON.stringify(kept), /"format":"uuid","pattern":"\^/);
});

test("refuses what has no JSON form, and says where", () => {
  fails(
    { responses: { 200: z.object({ items: z.array(z.object({ seen: z.set(z.string()) })) }) } },
    "GET /x: response 200: a Set cannot be described in OpenAPI at properties.items.items.properties.seen",
  );
  fails(
    { responses: { 200: z.object({ at: z.string().transform((s) => s.length) }) } },
    /response 200: a transform whose result type is unknown: follow it with \.pipe\(schema\)/,
  );
  // With .pipe the result is known, and the request side keeps the type sent.
  const piped = z.object({ n: z.string().transform(Number).pipe(z.number()) });
  const text = JSON.stringify(one({ method: "post", body: piped, responses: { 200: piped } }));
  assert.match(
    text,
    /"requestBody".*"n":\{"type":"string"\}.*"responses".*"n":\{"type":"number"\}/,
  );
});

test("turns the keys of params, query, headers and cookies into parameters", () => {
  const operation = op({
    path: "/teams/:team/users/{id}",
    params: z.object({ id: z.uuid().describe("User id"), team: z.string() }),
    query: z.object({
      page: z.coerce.number().int().min(1).default(1).describe("Page number"),
      tags: z.array(z.string()).optional(),
      q: z.string().meta({ deprecated: true, description: "Old search" }).optional(),
      sort: z.enum(["asc", "desc"]),
    }),
    headers: z.object({ "X-Request-Id": z.uuid().optional() }),
    cookies: z.object({ session: z.string() }),
  });
  assert.deepEqual(operation.parameters, [
    // Path parameters follow the order of the path.
    { name: "team", in: "path", required: true, schema: { type: "string" } },
    {
      name: "id",
      in: "path",
      description: "User id",
      required: true,
      schema: { type: "string", format: "uuid" },
    },
    {
      name: "page",
      in: "query",
      description: "Page number",
      required: false,
      schema: { default: 1, type: "integer", minimum: 1 },
    },
    {
      name: "tags",
      in: "query",
      required: false,
      schema: { type: "array", items: { type: "string" } },
    },
    {
      name: "q",
      in: "query",
      description: "Old search",
      required: false,
      deprecated: true,
      schema: { type: "string" },
    },
    {
      name: "sort",
      in: "query",
      required: true,
      schema: { type: "string", enum: ["asc", "desc"] },
    },
    {
      name: "X-Request-Id",
      in: "header",
      required: false,
      schema: { type: "string", format: "uuid" },
    },
    { name: "session", in: "cookie", required: true, schema: { type: "string" } },
  ]);
});

test("keeps the path and its params in step", () => {
  fails({ path: "/users/{id}" }, "GET /users/{id}: path parameter '{id}' is missing from params");
  fails(
    { path: "/users/{id}", params: z.object({ id: z.string(), org: z.string() }) },
    "GET /users/{id}: params declares 'org', which is not in the path",
  );
  fails(
    { path: "/users/:id", params: z.object({ id: z.string().optional() }) },
    "GET /users/{id}: path parameter 'id' cannot be optional",
  );
  fails({ query: z.string() }, "GET /x: query must be a z.object");
  fails({ path: "users" }, "GET users: the path must start with '/'");
});

test("describes request bodies", () => {
  const schema = z.object({ file: z.string() });
  assert.deepEqual(op({ method: "post", body: schema }).requestBody, {
    required: true,
    content: {
      "application/json": {
        schema: { type: "object", properties: { file: { type: "string" } }, required: ["file"] },
      },
    },
  });
  const custom = op({
    method: "post",
    body: {
      schema,
      contentType: "multipart/form-data",
      description: "The upload",
      required: false,
    },
  }).requestBody as JsonObject;
  assert.equal(custom.description, "The upload");
  assert.equal(custom.required, false);
  assert.deepEqual(Object.keys(custom.content as JsonObject), ["multipart/form-data"]);
});

test("describes responses by status, range and default", () => {
  const Problem = z.object({ title: z.string() });
  const responses = op({
    responses: {
      200: z.string(),
      204: null,
      404: {
        description: "No such user",
        schema: Problem,
        contentType: "application/problem+json",
      },
      418: {},
      "5XX": Problem,
      default: Problem,
      299: null,
    },
  }).responses as Record<string, JsonObject>;
  // JavaScript lists numeric keys first, in ascending order.
  assert.deepEqual(Object.keys(responses), ["200", "204", "299", "404", "418", "5XX", "default"]);
  assert.deepEqual(responses["200"], {
    description: "OK",
    content: { "application/json": { schema: { type: "string" } } },
  });
  assert.deepEqual(responses["204"], { description: "No Content" });
  assert.equal(responses["404"]?.description, "No such user");
  assert.deepEqual(Object.keys(responses["404"]?.content as JsonObject), [
    "application/problem+json",
  ]);
  assert.deepEqual(responses["418"], { description: "I'm a Teapot" });
  assert.equal(responses["5XX"]?.description, "Any 5XX response");
  assert.equal(responses.default?.description, "Unexpected error");
  assert.equal(responses["299"]?.description, "Response");

  fails({ responses: {} }, "GET /x: a route needs at least one response");
  fails({ responses: { 600: null } }, /'600' is not a status code/);
  fails({ responses: { ok: null } }, /'ok' is not a status code/);
});

test("describes response headers", () => {
  const responses = op({
    responses: {
      200: {
        schema: z.string(),
        headers: z.object({
          "X-Rate-Limit": z.int().describe("Requests left"),
          "Retry-After": z.int().optional(),
        }),
      },
    },
  }).responses as { "200": { headers: JsonObject } };
  assert.deepEqual(responses["200"].headers, {
    "X-Rate-Limit": { description: "Requests left", required: true, schema: { type: "integer" } },
    "Retry-After": { required: false, schema: { type: "integer" } },
  });
});

test("names operations after the method and the path, and keeps the names unique", () => {
  assert.equal(defaultOperationId("get", "/users"), "getUsers");
  assert.equal(defaultOperationId("get", "/users/{id}/orders"), "getUsersByIdOrders");
  assert.equal(defaultOperationId("post", "/api/v1/sign-in"), "postApiV1SignIn");
  assert.equal(defaultOperationId("delete", "/"), "delete");
  assert.equal(normalisePath("/a/:b/c/:d_e"), "/a/{b}/c/{d_e}");
  assert.equal(normalisePath("/time/12:30"), "/time/12:30");

  const routes: Route[] = [
    { method: "get", path: "/users", operationId: "list", responses: ok },
    { method: "get", path: "/teams", operationId: "list", responses: ok },
  ];
  assert.throws(() => generate({ info, routes }), {
    message: "GET /teams: operationId 'list' is already used by GET /users",
  });
});

test("refuses routes that collide", () => {
  const twice: Route[] = [
    { method: "get", path: "/users/:id", params: z.object({ id: z.string() }), responses: ok },
    { method: "get", path: "/users/{id}", params: z.object({ id: z.string() }), responses: ok },
  ];
  assert.throws(() => generate({ info, routes: twice }), {
    message: "GET /users/{id}: the route is defined twice",
  });
  const sameTemplate: Route[] = [
    { method: "get", path: "/users/{id}", params: z.object({ id: z.string() }), responses: ok },
    { method: "put", path: "/users/{name}", params: z.object({ name: z.string() }), responses: ok },
  ];
  assert.throws(() => generate({ info, routes: sameTemplate }), {
    message: "paths '/users/{id}' and '/users/{name}' are the same template",
  });
  fails({ method: "fetch" as Route["method"] }, "FETCH /x: unknown HTTP method");
});

test("refuses two different schemas under one id, even in different routes", () => {
  const routes: Route[] = [
    {
      method: "get",
      path: "/a",
      responses: { 200: z.object({ a: z.string() }).meta({ id: "Thing" }) },
    },
    {
      method: "get",
      path: "/b",
      responses: { 200: z.object({ b: z.string() }).meta({ id: "Thing" }) },
    },
  ];
  assert.throws(() => generate({ info, routes }), {
    message: "GET /b: response 200: two different schemas share the id 'Thing'",
  });
  fails(
    { responses: { 200: z.string().meta({ id: "Not valid" }) } },
    /schema id 'Not valid' may only hold letters, digits/,
  );
  const taken: Route[] = [
    {
      method: "post",
      path: "/a",
      body: z.object({ a: z.string().default("x") }).meta({ id: "Item" }),
      responses: {
        200: z.object({ a: z.string().default("x") }).meta({ id: "Item" }),
        201: z.object({ other: z.string() }).meta({ id: "ItemInput" }),
      },
    },
  ];
  assert.throws(
    () => generate({ info, routes: taken }),
    /'Item' needs a request variant named 'ItemInput', but that id is already taken/,
  );
});

test("checks security against the declared schemes", () => {
  const securitySchemes = { apiKey: { type: "apiKey", in: "header", name: "X-Api-Key" } };
  const document = one({ security: [] }, { securitySchemes, security: [{ apiKey: [] }] });
  assert.deepEqual(document.security, [{ apiKey: [] }]);
  assert.deepEqual(document.paths["/x"]?.get?.security, []);
  assert.deepEqual(document.components, { securitySchemes });
  fails(
    { security: [{ oauth: ["read"] }] },
    "GET /x: security scheme 'oauth' is not declared in securitySchemes",
    {
      securitySchemes,
    },
  );
  assert.throws(
    () => one({}, { security: [{ apiKey: [] }] }),
    /security scheme 'apiKey' is not declared/,
  );
});

test("copies operation details and leaves out what is not set", () => {
  assert.deepEqual(op({}), {
    operationId: "getX",
    responses: {
      "200": {
        description: "OK",
        content: {
          "application/json": {
            schema: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
          },
        },
      },
    },
  });
  const full = op({ summary: "S", description: "D", tags: ["a"], deprecated: true });
  assert.deepEqual(
    [full.summary, full.description, full.tags, full.deprecated],
    ["S", "D", ["a"], true],
  );
  assert.deepEqual(Object.keys(one({})), ["openapi", "info", "paths"]);
});

test("lists extra schemas as components, and asks them for an id", () => {
  const Event = z.object({ type: z.string() }).meta({ id: "Event" });
  const document = one({}, { schemas: [Event] });
  assert.deepEqual(Object.keys((document.components as { schemas: JsonObject }).schemas), [
    "Event",
  ]);
  assert.throws(() => one({}, { schemas: [z.object({})] }), {
    message: 'schemas[0] needs an id: add .meta({ id: "Name" })',
  });
});

test("asks for the basics of a definition", () => {
  assert.throws(() => generate({} as ApiDefinition), /needs "info" with a title and a version/);
  assert.throws(() => generate({ info } as ApiDefinition), /needs "routes"/);
  assert.deepEqual(generate({ info, routes: [] }), { openapi: "3.1.0", info, paths: {} });
});
