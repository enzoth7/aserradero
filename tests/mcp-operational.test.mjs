import assert from "node:assert/strict";
import test from "node:test";

// Sin token, el conector sólo queda abierto (y de lectura) con los datos de ejemplo.
process.env.DATA_BACKEND = "memory";

test("MCP endpoint is present and registers the read-only tools", async () => {
  const route = await import("../app/mcp/route.ts");
  assert.equal(typeof route.POST, "function");
  assert.equal(typeof route.OPTIONS, "function");

  const initialized = await route.POST(new Request("http://localhost/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "mcp-test", version: "1.0.0" } } }),
  }));
  assert.equal(initialized.status, 200);
  const initBody = await initialized.json();
  assert.equal(initBody.result.serverInfo.name, "control-operativo");

  const listed = await route.POST(new Request("http://localhost/mcp", {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  }));
  assert.equal(listed.status, 200);
  const tools = (await listed.json()).result.tools.map((tool) => tool.name);
  for (const name of ["resumen_operativo", "listar_pedidos_en_riesgo", "ver_pedido", "listar_clientes", "consultar_stock"]) assert.ok(tools.includes(name), `Falta ${name}`);
  assert.ok(!tools.includes("crear_pedido"), "Sin token de escritura no hay herramientas que modifiquen datos");
});

