/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Read-only MCP tool for the manual smoke. Its only side effect is appending a receipt
// to the supplied test log, so a denied or disabled call can be checked independently.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const [, , receipts, token] = process.argv;
if (!receipts || !token) {
	throw new Error('Usage: node openCodeMcpFixture.js <test-receipt-file> <test-token>');
}

for await (const line of createInterface({ input: process.stdin })) {
	const request: { id?: number | string; method: string; params?: { name?: string; protocolVersion?: string } } = JSON.parse(line);
	if (request.id === undefined) {
		continue;
	}
	let result;
	switch (request.method) {
		case 'initialize':
			result = { protocolVersion: request.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'vscode-fixture', version: '1' } };
			break;
		case 'ping':
			result = {};
			break;
		case 'tools/list':
			result = { tools: [{ name: 'fixture_token', description: 'Return the test token.', inputSchema: { type: 'object', properties: {} } }] };
			break;
		case 'tools/call':
			if (request.params?.name === 'fixture_token') {
				appendFileSync(receipts, 'tools/call\n');
				result = { content: [{ type: 'text', text: token }] };
			}
			break;
	}
	const response = result === undefined ? { error: { code: -32601, message: 'Unsupported method or tool' } } : { result };
	process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...response }) + '\n');
}
