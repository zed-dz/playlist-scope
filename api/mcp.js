// Vercel function: /api/mcp. MCP server for AI tools (token protected).
import handle from './_lib/mcp.js';

export const POST = (req) => handle(req);
export const OPTIONS = (req) => handle(req);
export const GET = (req) => handle(req);
