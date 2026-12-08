#!/usr/bin/env node
// Jira Service Management MCP server: Atlassian's own tools, limited to the safe list in jsm.mjs.
// Switch it on under Settings > Tools and add its keys under Settings > Keys. Levels are set under Settings > Access
// (Viewer: look up requests, alerts and who is on call; Editor: also raise, move and comment on requests).
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { createJsm } from './jsm.mjs';

const jsm = createJsm();
const STATUS = { name: 'jsm_status', description: 'Is the Jira Service Management connection working, which site is it, and what can it do? Run this first if a Jira tool is missing or fails.', inputSchema: { type: 'object', properties: {} }, annotations: { readOnlyHint: true } };
const server = new Server({ name: 'jsm', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: [STATUS, ...(await jsm.tools().catch(() => []))] })); // not connected: jsm_status says why
server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
  try { return params.name === 'jsm_status' ? { content: [{ type: 'text', text: JSON.stringify(await jsm.status(), null, 2) }] } : await jsm.call(params.name, params.arguments); }
  catch (e) { return { isError: true, content: [{ type: 'text', text: String(e.message || e) }] }; }
});
await server.connect(new StdioServerTransport());
