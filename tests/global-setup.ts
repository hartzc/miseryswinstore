import { execSync } from "node:child_process";
import { rmSync } from "node:fs";
import path from "node:path";

/** Recria o banco de teste (prisma/test.db) do zero antes da suíte. Nunca toca no dev.db. */
export default function setup() {
  for (const suffix of ["", "-journal"]) rmSync(path.resolve("prisma", `test.db${suffix}`), { force: true });
  execSync("npx prisma db push --skip-generate", {
    env: { ...process.env, DATABASE_URL: "file:./test.db" },
    stdio: "pipe",
  });
}
