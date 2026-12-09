import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

test("single-tenant and multi-tenant MT5 bridges refuse command acknowledgements while terminal or broker is disconnected", async () => {
  const [single, multi] = await Promise.all([
    readFile(new URL("../services/mt5-bridge/server.js", import.meta.url), "utf8"),
    readFile(new URL("../services/mt5-bridge/multi-tenant-server.js", import.meta.url), "utf8")
  ]);
  for (const [name, source] of [["single-tenant", single], ["multi-tenant", multi]]) {
    assert.match(source, /terminalConnected\s*!==\s*true/);
    assert.match(source, /brokerConnected\s*!==\s*true/);
    assert.match(source, /MT5_TERMINAL_HEARTBEAT_STALE_OR_DISCONNECTED/);
    const guard = source.indexOf("MT5_TERMINAL_HEARTBEAT_STALE_OR_DISCONNECTED");
    const ack = source.indexOf("mt5_ack_execution_command");
    assert.ok(guard >= 0 && ack > guard, name + " must reject disconnected terminal before acknowledgement persistence");
  }
});
