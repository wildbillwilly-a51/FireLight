import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { startStandalone } from "./standalone.ts";

const setup = mkdtempSync(path.join(tmpdir(), "firelight-local-setup-"));
const file = path.join(setup, "code");
writeFileSync(file, "isolated test only".repeat(4), { mode: 0o600 });
const { server, work } = startStandalone(3500, {
  FIRELIGHT_AUTH_MODE: "local",
  FIRELIGHT_LOCAL_SETUP_FILE: file,
  FIRELIGHT_SOURCE: "",
  FIRELIGHT_OWNER_USER: "",
  FIRELIGHT_ALLOW_FIXTURE: "false",
});

function stop() {
  server.kill("SIGTERM");
}
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
server.once("exit", () => {
  rmSync(setup, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
});
