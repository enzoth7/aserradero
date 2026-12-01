import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { accessRequired, actorFor, runAs, sharedPerson, type Person } from "../auth/access";
import { oauthEnabled, personForBearer, publicOrigin } from "../oauth/core";
import { createMcpServer } from "./server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, GET, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "Mcp-Session-Id, Mcp-Protocol-Version, WWW-Authenticate",
};

function withCors(response: Response) {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(corsHeaders)) headers.set(key, value);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

/**
 * Permisos de la conexión.
 * - Usuario y contraseña, o código compartido, por OAuth.
 * - MCP_TOKEN y MCP_READ_TOKEN: tokens fijos de escritura y de solo lectura.
 * - Sin nada configurado sólo se puede leer, y únicamente con los datos de ejemplo.
 */
async function personFor(request: Request): Promise<Person | null> {
  if (!oauthEnabled() && !accessRequired()) return sharedPerson("read");
  const sent = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") ?? "")?.[1]?.trim() ?? "";
  return personForBearer(sent);
}

async function handle(request: Request) {
  const person = await personFor(request);
  if (!person) {
    return withCors(new Response(JSON.stringify({ jsonrpc: "2.0", error: { code: -32001, message: "Falta el token de acceso o no es válido." }, id: null }), {
      status: 401,
      headers: { "content-type": "application/json", "WWW-Authenticate": `Bearer realm="mcp", resource_metadata="${publicOrigin(request)}/.well-known/oauth-protected-resource"` },
    }));
  }
  return runAs(actorFor(person, "mcp"), async () => {
    const server = createMcpServer({ canWrite: person.scope === "write" });
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    await server.connect(transport);
    return withCors(await transport.handleRequest(request));
  });
}

export async function POST(request: Request) {
  return handle(request);
}

export async function GET(request: Request) {
  return handle(request);
}

export async function DELETE(request: Request) {
  return handle(request);
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders });
}

