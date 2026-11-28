import { readFileSync } from "node:fs";
import { resolve } from "node:path";

function flattenKeys(obj, prefix = "") {
  const out = new Map();
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [ck, cv] of flattenKeys(v, key)) {
        out.set(ck, cv);
      }
    } else {
      out.set(key, String(v ?? ""));
    }
  }
  return out;
}

function extractPlaceholders(str) {
  return [...str.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)]
    .map((m) => m[1])
    .sort();
}

const enPath = resolve("src/locales/en.json");
const idPath = resolve("src/locales/id.json");

const en = flattenKeys(JSON.parse(readFileSync(enPath, "utf8")));
const id = flattenKeys(JSON.parse(readFileSync(idPath, "utf8")));

const errors = [];

for (const [key, enVal] of en) {
  if (!id.has(key)) {
    errors.push(`Missing key in id.json: ${key}`);
    continue;
  }
  const idVal = id.get(key);
  if (!enVal.trim()) errors.push(`Empty value in en.json: ${key}`);
  if (!idVal.trim()) errors.push(`Empty value in id.json: ${key}`);

  const enPh = extractPlaceholders(enVal).join(",");
  const idPh = extractPlaceholders(idVal).join(",");
  if (enPh !== idPh) {
    errors.push(`Placeholder mismatch for "${key}": en=[${enPh}] vs id=[${idPh}]`);
  }
}

for (const key of id.keys()) {
  if (!en.has(key)) {
    errors.push(`Extra key in id.json (missing in en.json): ${key}`);
  }
}

if (errors.length > 0) {
  console.error(`i18n parity check failed with ${errors.length} issue(s):`);
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(`i18n parity check passed (${en.size} keys verified across en.json and id.json).`);
