#!/usr/bin/env node
// Docs MCP server: search past fixes in the company's docs app and write new ones into the IT folder
// senior IT picked (Notion, Confluence, Google Drive or SharePoint). See docs.mjs. Writes only ever go into that folder.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { createDocs } from './docs.mjs';

const docs = createDocs({ env: process.env });
const wrap = (fn) => async (a) => { try { return { content: [{ type: 'text', text: JSON.stringify(await fn(a), null, 2) }] }; } catch (e) { return { isError: true, content: [{ type: 'text', text: String(e.message || e) }] }; } };
const server = new McpServer({ name: 'docs', version: '1.0.0' });
const reg = (name, description, inputSchema, fn) => server.registerTool(name, { description, inputSchema }, wrap(fn));

reg('docs_status', 'Which docs app holds IT documentation (Notion, Confluence, Google Drive or SharePoint), the IT folder, and whether the connection works.', {}, () => docs.status());
reg('docs_search', 'Search the IT folder in the company docs app for past issues and fixes. Use 2-4 key words from the symptom.', { query: z.string() }, ({ query }) => docs.search(query));
reg('docs_read', 'Read one page or file from the IT folder (id from docs_search).', { id: z.string() }, ({ id }) => docs.read(id));
reg('docs_publish', 'Write a fix article into the IT folder in the company docs app (in its category sub-folder when the folder is set up that way). Updates the page with the same title if there is one. Returns its link: pass it as published_url to servicedesk_document_fix. Only writes inside the IT folder.', {
  title: z.string().describe('The symptom, as the user would say it'), markdown: z.string().describe('The article (kb-authoring format)'), category: z.string().optional().describe('Ticket category, for the sub-folder'),
}, (a) => docs.publish(a));

await server.connect(new StdioServerTransport());
