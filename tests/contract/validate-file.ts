// Usage: node build/test/tests/contract/validate-file.js <schema.json> <file.json>
// Exit 0 when the file is valid against the schema, 1 (errors on stderr) otherwise, 2 on bad usage.
import { readFileSync } from "node:fs";
import { validate } from "./validate.js";

const [schemaPath, filePath] = process.argv.slice(2);
if (schemaPath === undefined || filePath === undefined) {
  process.stderr.write("usage: validate-file <schema.json> <file.json>\n");
  process.exit(2);
}
const errors = validate(
  JSON.parse(readFileSync(schemaPath, "utf8")) as Record<string, unknown>,
  JSON.parse(readFileSync(filePath, "utf8")),
);
if (errors.length > 0) {
  process.stderr.write(`${errors.join("\n")}\n`);
  process.exit(1);
}
process.stdout.write(`${filePath}: valid\n`);
