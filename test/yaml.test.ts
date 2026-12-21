import assert from "node:assert/strict";
import { test } from "node:test";
import { parse } from "yaml";
import type { Json } from "../src/types.ts";
import { toYaml } from "../src/yaml.ts";

const TRICKY = [
  "",
  " ",
  "plain words",
  "trailing ",
  " leading",
  "true",
  "False",
  "yes",
  "NO",
  "on",
  "off",
  "null",
  "~",
  "y",
  "n",
  "123",
  "1.5",
  "1e3",
  "0x1f",
  "0o17",
  "1_000",
  ".inf",
  ".nan",
  "-",
  "- item",
  "key: value",
  "a #comment",
  "#/components/schemas/User",
  "/users/{id}",
  "$ref",
  "{braces}",
  "[brackets]",
  "*alias",
  "&anchor",
  "!tag",
  "|",
  ">",
  "@at",
  "`tick",
  "%percent",
  "'single'",
  '"double"',
  "back\\slash",
  "tab\there",
  "2026-01-01",
  "12:30",
  "café \u{1f989}",
  "line separator",
  "bell\u0007",
  "?",
  ":",
  ",",
  "a,b",
  "<<",
  "=",
  "application/problem+json",
  "X-Total-Count",
  "two\nlines",
  "two\nlines\n",
  "ends twice\n\n",
  "\nstarts empty",
  " indented first\nline",
  "trailing space \nline",
  "gap\n\nbetween",
  "  - looks: like yaml\n# and a comment\n---",
  "crlf\r\nline",
];

test("every tricky string comes back unchanged, as a value and as a key", () => {
  for (const value of TRICKY) {
    const document = { value, list: [value], nested: [{ [value || "k"]: value }], deep: [[value]] };
    assert.deepEqual(parse(toYaml(document)), document, JSON.stringify(value));
  }
  const keys = Object.fromEntries(
    TRICKY.filter((key) => key !== "").map((key, index) => [key, index]),
  );
  assert.deepEqual(parse(toYaml(keys)), keys);
});

test("every tricky string survives a YAML 1.1 reader too", () => {
  for (const value of TRICKY) {
    assert.deepEqual(
      parse(toYaml({ value }), { version: "1.1" }),
      { value },
      JSON.stringify(value),
    );
  }
});

test("writes numbers, booleans, null and empty collections", () => {
  const document: Json = {
    count: 3,
    ratio: -0.5,
    big: 1e21,
    on: true,
    off: false,
    nothing: null,
    none: [],
    empty: {},
    list: [1, null, true, [], {}],
  };
  assert.deepEqual(parse(toYaml(document)), document);
  assert.equal(
    toYaml(document),
    [
      "count: 3",
      "ratio: -0.5",
      "big: 1e+21",
      '"on": true',
      '"off": false',
      "nothing: null",
      "none: []",
      "empty: {}",
      "list:",
      "  - 1",
      "  - null",
      "  - true",
      "  - []",
      "  - {}",
      "",
    ].join("\n"),
  );
});

test("writes block style with literal blocks for multi-line text", () => {
  const document: Json = {
    info: { title: "Invoices", description: "First line.\n\n  Indented.\nLast line." },
    paths: {
      "/users/{id}": { get: { tags: ["users"], parameters: [{ name: "id", in: "path" }] } },
    },
    $ref: "#/components/schemas/User",
  };
  assert.equal(
    toYaml(document),
    [
      "info:",
      "  title: Invoices",
      "  description: |-",
      "    First line.",
      "",
      "      Indented.",
      "    Last line.",
      "paths:",
      "  /users/{id}:",
      "    get:",
      "      tags:",
      "        - users",
      "      parameters:",
      "        - name: id",
      "          in: path",
      '$ref: "#/components/schemas/User"',
      "",
    ].join("\n"),
  );
  assert.deepEqual(parse(toYaml(document)), document);
});

test("writes a bare scalar or an empty collection at the root", () => {
  assert.equal(toYaml("text"), "text\n");
  assert.equal(toYaml("a\nb"), '"a\\nb"\n');
  assert.equal(toYaml(null), "null\n");
  assert.equal(toYaml([]), "[]\n");
  assert.equal(toYaml({}), "{}\n");
  assert.deepEqual(parse(toYaml([[1, 2], [{ a: [3] }]])), [[1, 2], [{ a: [3] }]]);
});

test("refuses a number that JSON could not hold", () => {
  assert.throws(() => toYaml({ n: Number.NaN }), /not finite/);
  assert.throws(() => toYaml([Number.POSITIVE_INFINITY]), /not finite/);
});
