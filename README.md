<p align="center"><img src="docs/banner.svg" alt="owl-zod-openapi" width="100%"></p>

# owl-zod-openapi

[![CI](https://github.com/fsinama/owl-zod-openapi/actions/workflows/ci.yml/badge.svg)](https://github.com/fsinama/owl-zod-openapi/actions/workflows/ci.yml)

Zero-boilerplate generator that turns the Zod schemas an API already validates with into a clean OpenAPI 3.1 document, in JSON or YAML.

## Problem

An OpenAPI file written by hand drifts from the code: a field becomes optional in the validator but stays required in the document, a new route is never described. Annotating every schema with OpenAPI-specific helpers adds a second source of truth. owl-zod-openapi reads the Zod 4 schemas you already have, uses Zod's own JSON Schema conversion, and refuses, with the exact path, what OpenAPI cannot express. In CI, `--check` fails when the committed document is out of date.

## Quick start

```bash
npm install --save-dev github:fsinama/owl-zod-openapi zod
npx owl-zod-openapi src/api.ts -o openapi.yaml
npx owl-zod-openapi src/api.ts -o openapi.yaml --check   # in CI
```

TypeScript modules load directly on Node.js 22.18 and later.

## Example

Input, `src/api.ts`:

```ts
import * as z from "zod";
import { defineApi } from "owl-zod-openapi";

const Task = z
  .object({
    id: z.uuid(),
    title: z.string().min(1),
    done: z.boolean().default(false),
  })
  .meta({ id: "Task" });

export default defineApi({
  info: { title: "Tasks", version: "1.0.0" },
  routes: [
    {
      method: "post",
      path: "/tasks",
      summary: "Create a task",
      body: Task.omit({ id: true }).meta({ id: "NewTask" }),
      responses: { 201: Task },
    },
    {
      method: "get",
      path: "/tasks/:id",
      params: z.object({ id: z.uuid() }),
      responses: { 200: Task, 404: null },
    },
  ],
});
```

Output of `owl-zod-openapi src/api.ts --format yaml`:

```yaml
openapi: "3.1.0"
info:
  title: Tasks
  version: "1.0.0"
paths:
  /tasks:
    post:
      operationId: postTasks
      summary: Create a task
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/NewTask"
      responses:
        "201":
          description: Created
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Task"
  /tasks/{id}:
    get:
      operationId: getTasksById
      parameters:
        - name: id
          in: path
          required: true
          schema:
            type: string
            format: uuid
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Task"
        "404":
          description: Not Found
components:
  schemas:
    NewTask:
      type: object
      properties:
        title:
          type: string
          minLength: 1
        done:
          default: false
          type: boolean
      required:
        - title
    Task:
      type: object
      properties:
        id:
          type: string
          format: uuid
        title:
          type: string
          minLength: 1
        done:
          default: false
          type: boolean
      required:
        - id
        - title
        - done
```

`done` has a default, so it is optional in the request (`NewTask`) and always present in the response (`Task`). The exit code is `0` on success, `1` when the definition is invalid or `--check` finds the file out of date, and `2` for usage errors.

## Architecture and configuration

```text
src/
  types.ts      defineApi, route and the definition types
  schema.ts     Zod to JSON Schema, shared components, request and response variants
  generate.ts   paths, parameters, bodies, responses, security, checks
  yaml.ts       YAML output without dependencies
  cli.ts        argument parsing, --check and exit codes
```

The only peer dependency is [`zod`](https://zod.dev) 4.6 or later; there are no runtime dependencies.

### Routes

| Field | Meaning |
| --- | --- |
| `method`, `path` | `get`, `post`, `put`, `patch`, `delete`, `head`, `options`, `trace`; `/users/{id}` or `/users/:id` |
| `params`, `query`, `headers`, `cookies` | `z.object()` of parameters; every path parameter must be declared, in any order |
| `body` | A schema, or `{ schema, contentType, description, required }` |
| `responses` | Status (`200`, `"4XX"`, `"default"`) to a schema, `null` for no body, or `{ schema, contentType, description, headers }` |
| `operationId` | Optional; default built from the method and path (`getUsersByIdOrders`), must be unique |
| `summary`, `description`, `tags`, `deprecated`, `security` | Copied to the operation |

The definition also takes `info`, `servers`, `tags`, `security`, `securitySchemes` and `schemas` (extra named schemas to publish).

### Schemas

- A schema with `.meta({ id })` becomes `#/components/schemas/<id>` and is referenced wherever it is used. Recursive schemas work through getters.
- When the request and response forms differ (defaults, `.pipe()`), the response keeps `<id>` and the request gets `<id>Input`.
- `z.date()` becomes `string` with format `date-time`, `z.bigint()` `integer` with format `int64`, `z.int32()` format `int32`.
- Objects stay open unless declared with `z.strictObject()`. The regular expressions Zod adds next to `format` are dropped; `--keep-patterns` keeps them.
- Refused with the path of the field: `undefined`, `void`, `symbol`, `NaN`, `Map`, `Set`, functions, two different schemas under one id, and transforms whose result type is unknown (follow them with `.pipe(schema)`).

### Command line

```text
owl-zod-openapi <module> [options]
  -o, --output <file>   write to a file (format from .json, .yaml or .yml)
  -f, --format <kind>   json or yaml (default json)
  -e, --export <name>   export to read (default: default)
      --check           fail when --output is not up to date
      --keep-patterns   keep the regular expressions Zod adds next to "format"
```

### Library

```ts
import { generate, toYaml } from "owl-zod-openapi";
import api from "./api.ts";

const document = generate(api);
console.log(toYaml(document));
```

`generate` throws a `GenerationError` whose message names the route and the field.

### Development

```bash
npm install
npm run lint
npm test
```

The tests validate the generated documents against the official OpenAPI 3.1 schema.

## License

MIT, see [LICENSE](LICENSE).
