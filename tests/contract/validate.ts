// A validator for the small JSON-schema subset the contract schemas use (the repo has no runtime dependencies, so no
// ajv): type (a name or a list), required, properties (a schema, or false = the key is forbidden), items, enum,
// const, additionalProperties (a schema), minItems, maxItems, contains, if/then/else, allOf and a local $ref into $defs. Anything else in a schema is refused, so a schema cannot quietly
// grow a keyword this validator would ignore.

import { readFileSync } from "node:fs";
import { join } from "node:path";

type Json = unknown;
interface Schema {
  [key: string]: Json;
}

const KNOWN = new Set([
  "$schema",
  "$defs",
  "$ref",
  "title",
  "description",
  "type",
  "required",
  "properties",
  "items",
  "enum",
  "const",
  "additionalProperties",
  "minItems",
  "maxItems",
  "contains",
  "if",
  "then",
  "else",
  "allOf",
]);

function isObject(value: Json): value is Schema {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function typeOf(value: Json): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return typeof value;
}

function matchesType(value: Json, name: string): boolean {
  const actual = typeOf(value);
  return actual === name || (name === "number" && actual === "integer");
}

/** Errors as `path: message`; an empty list means the value is valid. */
export function validate(root: Schema, value: Json): string[] {
  const walk = (schema: Schema, data: Json, path: string, errors: string[]): void => {
    for (const key of Object.keys(schema)) {
      if (!KNOWN.has(key)) errors.push(`${path}: the schema uses the unsupported keyword "${key}"`);
    }
    if (typeof schema.$ref === "string") {
      const name = schema.$ref.replace("#/$defs/", "");
      const defs = root.$defs;
      const target = isObject(defs) ? defs[name] : undefined;
      if (!isObject(target)) errors.push(`${path}: unresolved $ref ${schema.$ref}`);
      else walk(target, data, path, errors);
      return;
    }
    if ("const" in schema && JSON.stringify(schema.const) !== JSON.stringify(data)) {
      errors.push(`${path}: expected ${JSON.stringify(schema.const)}`);
    }
    if (
      Array.isArray(schema.enum) &&
      !schema.enum.some((item) => JSON.stringify(item) === JSON.stringify(data))
    ) {
      errors.push(`${path}: ${JSON.stringify(data)} is not one of ${JSON.stringify(schema.enum)}`);
    }
    if (schema.type !== undefined) {
      const names = Array.isArray(schema.type) ? (schema.type as string[]) : [schema.type as string];
      if (!names.some((name) => matchesType(data, name))) {
        errors.push(`${path}: expected ${names.join(" or ")}, got ${typeOf(data)}`);
        return;
      }
    }
    if (Array.isArray(schema.allOf)) {
      for (const part of schema.allOf) if (isObject(part)) walk(part, data, path, errors);
    }
    if (isObject(schema.if)) {
      const condition: string[] = [];
      walk(schema.if, data, path, condition);
      const branch = condition.length === 0 ? schema.then : schema.else;
      if (isObject(branch)) walk(branch, data, path, errors);
    }
    if (isObject(data)) {
      for (const name of (schema.required as string[] | undefined) ?? []) {
        if (!Object.hasOwn(data, name)) errors.push(`${path}: missing required "${name}"`);
      }
      const properties = isObject(schema.properties) ? schema.properties : {};
      for (const [name, item] of Object.entries(data)) {
        const child = Object.hasOwn(properties, name) ? properties[name] : schema.additionalProperties;
        if (child === false && Object.hasOwn(properties, name)) {
          errors.push(`${path}: "${name}" is not allowed here`);
        } else if (isObject(child)) walk(child, item, `${path}.${name}`, errors);
      }
    }
    if (Array.isArray(data)) {
      if (typeof schema.minItems === "number" && data.length < schema.minItems) {
        errors.push(`${path}: fewer than ${schema.minItems} items`);
      }
      if (typeof schema.maxItems === "number" && data.length > schema.maxItems) {
        errors.push(`${path}: more than ${schema.maxItems} items`);
      }
      if (isObject(schema.contains)) {
        const matches = data.some((item) => {
          const found: string[] = [];
          walk(schema.contains as Schema, item, path, found);
          return found.length === 0;
        });
        if (!matches) errors.push(`${path}: no item matches "contains"`);
      }
      const items = schema.items;
      if (isObject(items)) {
        for (const [i, item] of data.entries()) walk(items, item, `${path}[${i}]`, errors);
      }
    }
  };
  const errors: string[] = [];
  walk(root, value, "$", errors);
  return errors;
}

/** Reads `src/contract/<name>.v1.schema.json` relative to the repository root (`npm test` runs there). */
export function loadSchema(name: "period" | "status"): Schema {
  return JSON.parse(readFileSync(join(process.cwd(), "src/contract", `${name}.v1.schema.json`), "utf8"));
}

/** Every keyword, anywhere in a schema, that `validate` does not implement. */
export function unsupportedKeywords(schema: Schema, path = "$"): string[] {
  const found = Object.keys(schema)
    .filter((key) => !KNOWN.has(key))
    .map((key) => `${path}.${key}`);
  const children: [string, Json][] = [];
  if (isObject(schema.properties)) {
    for (const [name, child] of Object.entries(schema.properties))
      children.push([`properties.${name}`, child]);
  }
  if (isObject(schema.$defs)) {
    for (const [name, child] of Object.entries(schema.$defs)) children.push([`$defs.${name}`, child]);
  }
  children.push(["items", schema.items], ["additionalProperties", schema.additionalProperties]);
  children.push(["contains", schema.contains]);
  children.push(["if", schema.if], ["then", schema.then], ["else", schema.else]);
  if (Array.isArray(schema.allOf)) {
    for (const [i, part] of schema.allOf.entries()) children.push([`allOf[${i}]`, part]);
  }
  for (const [label, child] of children) {
    if (isObject(child)) found.push(...unsupportedKeywords(child, `${path}.${label}`));
  }
  return found;
}
