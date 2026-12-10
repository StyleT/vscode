/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// Run with a compiled checkout. Only addresses session IDs minted by this probe.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { URI } from '../../../../../../base/common/uri.js';
import { upcastPartial } from '../../../../../../base/test/common/mock.js';
import { NullLogService } from '../../../../../log/common/log.js';
import { ActionType } from '../../../../common/state/sessionActions.js';
import { ResponsePartKind } from '../../../../common/state/sessionState.js';
import { AcpAgent } from '../../../../node/acp/acpAgent.js';
import type { IAgentConfigurationService } from '../../../../node/agentConfigurationService.js';
import type { IAgentHostCustomizationEnablementService } from '../../../../node/agentHostCustomizationEnablementService.js';

interface IForkFixture {
	markers: string[];
	backings: Record<string, string>;
}

const folder = process.argv[2] ?? mkdtempSync(join(tmpdir(), 'opencode-fork-'));
const file = join(folder, 'bindings.json');
const restoring = !!process.argv[2];
const bindings: IForkFixture = restoring ? JSON.parse(readFileSync(file, 'utf8')) : { backings: {}, markers: ['A', 'B', 'C'].map(label => label + '-' + randomUUID().slice(0, 8)) };
const [a, b, c] = bindings.markers;
const firstModel = process.env.OPENCODE_SMOKE_MODEL_A;
const secondModel = process.env.OPENCODE_SMOKE_MODEL_B;
assert.ok((!firstModel && !secondModel) || (firstModel && secondModel && firstModel !== secondModel), 'Set both smoke model IDs to distinct catalog entries, or neither.');
const config = { id: 'opencode', command: process.env.OPENCODE_EXECUTABLE || 'opencode', args: ['acp'] };
const agent = new AcpAgent(config, undefined, new NullLogService(),
	upcastPartial<IAgentConfigurationService>({ getRootValue: () => undefined, getChatConfigValues: () => undefined, updateChatConfig: () => { }, refreshChatConfig: () => { } }),
	upcastPartial<IAgentHostCustomizationEnablementService>({ getWorkingDirectoryState: () => ({ kind: 'directory', uri: URI.file(folder) }) }));
const parent = URI.parse('ahp-chat://fixture/parent');
const child = URI.parse('ahp-chat://fixture/child');
const owner = (chat: URI) => URI.parse('acp-opencode:' + chat.path);
const listener = agent.onDidChangeChatData(e => { bindings.backings[e.chat.path] = e.providerData; });
async function turn(chat: URI, prompt: string, id: string): Promise<void> {
	const complete = Promise.withResolvers<void>();
	const handle = agent.onDidChatProgress(s => {
		if (s.kind !== 'action') {
			return;
		}
		const action = s.action;
		switch (action.type) {
			case ActionType.ChatTurnComplete:
			case ActionType.ChatError:
			case ActionType.ChatTurnCancelled:
				if (action.turnId === id) {
					if (action.type === ActionType.ChatTurnComplete) {
						complete.resolve();
					} else {
						complete.reject(new Error(action.type));
					}
				}
		}
	});
	try {
		await agent.chats.sendMessage(chat, prompt, undefined, undefined, id);
		await complete.promise;
	} finally {
		handle.dispose();
	}
}
const watchdog = setTimeout(() => { console.error('Timed out:', folder); process.exit(1); }, 180000);
try {
	if (!restoring) {
		const result = await agent.chats.createChat(parent, owner(parent), { workingDirectories: [URI.file(folder)], model: firstModel ? { id: firstModel } : undefined });
		assert.ok(result?.providerData);
		bindings.backings[parent.path] = result.providerData;
		await turn(parent, 'Remember ' + a + '. Reply only OK.', 'host-A');
		if (secondModel) {
			await agent.chats.changeModel(parent, { id: secondModel }, owner(parent));
		}
		await turn(parent, 'Remember ' + b + '. Reply only OK.', 'host-B');
		const fork = await agent.chats.createChat(child, owner(child), { workingDirectories: [URI.file(folder)], model: secondModel ? { id: secondModel } : undefined, fork: { source: parent, turnId: 'host-A', turnIdMapping: new Map([['host-A', 'copy-A']]) } });
		assert.ok(fork?.providerData);
		bindings.backings[child.path] = fork.providerData;
		await turn(child, 'Remember ' + c + '. Reply only OK.', 'host-C');
		writeFileSync(file, JSON.stringify(bindings), { mode: 0o600 });
	} else {
		for (const [chat, included, excluded] of [[parent, b, c], [child, c, b]] as const) {
			await agent.materializeChat(chat, owner(chat), bindings.backings[chat.path]);
			const history = await agent.chats.getMessages(chat, owner(chat));
			assert.deepEqual(history.map(t => t.message.text), [a, included].map(token => 'Remember ' + token + '. Reply only OK.'));
			if (chat === parent && firstModel && secondModel) {
				assert.deepEqual(history.map(t => t.message.model?.id), [firstModel, secondModel]);
				console.log('Restored native assistant models:', firstModel, secondModel);
			}
			await turn(chat, 'List only the exact tokens I have asked you to remember in this conversation.', 'recall-' + included);
			const turns = await agent.chats.getMessages(chat, owner(chat));
			const answer = turns.at(-1)?.responseParts.filter(part => part.kind === ResponsePartKind.Markdown).map(part => part.content).join('') ?? '';
			assert.ok(answer.includes(a) && answer.includes(included) && !answer.includes(excluded), answer);
			console.log(chat.path, 'stored and recalled', a, included, 'without', excluded);
		}
	}
} finally {
	clearTimeout(watchdog);
	listener.dispose();
	await agent.shutdown();
	agent.dispose();
}
if (!restoring) {
	execFileSync(process.execPath, [fileURLToPath(import.meta.url), folder], { stdio: 'inherit' });
}
