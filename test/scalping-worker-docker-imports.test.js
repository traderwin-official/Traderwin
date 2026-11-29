import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const workerPath = path.join(root, "services/scalping-worker/index.js");
const dockerfilePath = path.join(root, "services/scalping-worker/Dockerfile");
const worker = fs.readFileSync(workerPath, "utf8");
const dockerfile = fs.readFileSync(dockerfilePath, "utf8");

test("scalping worker Docker image copies every direct relative runtime import", () => {
  const imports = [...worker.matchAll(/from\s+["']([^"']+)["']/g)].map(match => match[1]);
  const missing = [];
  for (const specifier of imports) {
    if (!specifier.startsWith(".")) continue;
    const sourcePath = path.normalize(path.join(path.dirname(workerPath), specifier));
    assert.ok(fs.existsSync(sourcePath), \`Worker import does not exist: \${specifier}\`);
    const destination = specifier.startsWith("../../lib/")
      ? \`/lib/\${path.basename(specifier)}\`
      : \`./lib/\${path.basename(specifier)}\`;
    const source = \`lib/\${path.basename(specifier)}\`;
    const copyLine = \`COPY \${source} \${destination}\`;
    if (!dockerfile.split(/\r?\n/).includes(copyLine)) missing.push(copyLine);
  }
  assert.deepEqual(missing, [], "Docker image is missing runtime module copies");
});
