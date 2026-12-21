import { z } from "zod";
import { defineApi } from "../../src/index.ts";

/** Two routes that claim the same operationId: generation must refuse it. */
export default defineApi({
  info: { title: "Broken", version: "1.0.0" },
  routes: [
    { method: "get", path: "/a", operationId: "list", responses: { 200: z.string() } },
    { method: "get", path: "/b", operationId: "list", responses: { 200: z.string() } },
  ],
});

/** A named export, read with --export. */
export const small = defineApi({
  info: { title: "Small", version: "2.0.0" },
  routes: [{ method: "get", path: "/ping", responses: { 204: null } }],
});

export const notAnApi = 42;
