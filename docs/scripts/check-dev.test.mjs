import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

// Run with node --test docs/scripts/check-dev.test.mjs. Both stages fit, their sum doesn't.
test("a 75-second startup leaves time for a 25-second first page", async (t) => {
  const cwd = await mkdtemp(join(tmpdir(), "web-docs-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const bin = join(cwd, "node_modules/nuxt/bin");
  await mkdir(bin, { recursive: true });
  await writeFile(
    join(bin, "nuxt.mjs"),
    `import { createServer } from 'node:http';
    const server = createServer((req, res) => {
      setTimeout(() => res.end('<title>@agntn/web</title>'), 25_000);
    });
    setTimeout(() => server.listen(0, 'localhost', () => {
      console.log('Ready at http://localhost:' + server.address().port);
    }), 75_000);`,
  );

  const probe = fileURLToPath(new URL("./check-dev.mjs", import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [probe], {
    cwd,
    timeout: 160_000,
  });
  assert.match(stdout, /Docs served at http:\/\/localhost:\d+/u);
});
