import * as z from "zod";
import { defineApi, route } from "../../src/index.ts";

const Money = z
  .object({
    amount: z.int().describe("In minor units: 1999 is 19.99"),
    currency: z.string().length(3),
  })
  .meta({ id: "Money" });

const Invoice = z
  .object({
    id: z.uuid(),
    number: z.string(),
    status: z.enum(["draft", "sent", "paid"]).default("draft"),
    total: Money,
    notes: z.string().nullable(),
    issuedAt: z.iso.datetime(),
  })
  .meta({ id: "Invoice", description: "An invoice sent to a customer." });

const NewInvoice = Invoice.omit({ id: true, issuedAt: true }).meta({ id: "NewInvoice" });

const Problem = z
  .object({ title: z.string(), status: z.int32(), detail: z.string().optional() })
  .meta({ id: "Problem" });

const problem = { schema: Problem, contentType: "application/problem+json" };

export default defineApi({
  info: { title: "Invoices", version: "1.2.0", description: "Example API.\nAmounts are integers." },
  servers: [{ url: "https://api.example.test" }],
  tags: [{ name: "invoices" }],
  security: [{ bearer: [] }],
  securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
  routes: [
    route({
      method: "get",
      path: "/invoices",
      summary: "List invoices",
      tags: ["invoices"],
      query: z.object({
        status: z.enum(["draft", "sent", "paid"]).optional().describe("Only this status"),
        limit: z.coerce.number().int().min(1).max(100).default(20),
        cursor: z.string().optional(),
      }),
      responses: {
        200: {
          schema: z.object({ data: z.array(Invoice), next: z.string().nullable() }),
          headers: z.object({ "X-Total-Count": z.int().describe("Invoices matching the filter") }),
        },
        401: problem,
      },
    }),
    route({
      method: "post",
      path: "/invoices",
      summary: "Create an invoice",
      tags: ["invoices"],
      headers: z.object({ "Idempotency-Key": z.uuid().optional() }),
      body: NewInvoice,
      responses: { 201: Invoice, 422: problem },
    }),
    route({
      method: "get",
      path: "/invoices/:id",
      operationId: "getInvoice",
      tags: ["invoices"],
      params: z.object({ id: z.uuid() }),
      responses: { 200: Invoice, 404: problem },
    }),
    route({
      method: "delete",
      path: "/invoices/:id",
      tags: ["invoices"],
      params: z.object({ id: z.uuid() }),
      responses: { 204: null, 404: problem },
    }),
    route({
      method: "get",
      path: "/health",
      security: [],
      responses: { 200: z.object({ ok: z.literal(true) }) },
    }),
  ],
});
