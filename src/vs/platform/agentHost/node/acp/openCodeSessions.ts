/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { execFile } from 'child_process';
import { promisify } from 'util';
import type { IAgentHostAcpAgentConfig } from '../../common/agentHostSchema.js';
import { MessageKind, ResponsePartKind, TurnState, type Turn } from '../../common/state/sessionState.js';

interface INativeMessage {
	readonly id: string;
	readonly type: string;
	readonly text?: string;
	readonly content?: readonly { type: string; text?: string }[];
	readonly outcome?: string;
}

const exec = promisify(execFile);

/** Uses the same executable, environment, and native OpenCode store as the ACP peer. */
export class OpenCodeSessions {
	constructor(private readonly config: IAgentHostAcpAgentConfig) { }

	async modelIds(): Promise<readonly string[]> {
		const { stdout } = await exec(this.config.command, ['models', '--standalone'], { env: { ...process.env, ...this.config.env }, timeout: 15_000 });
		return stdout.split(/\r?\n/).map(line => line.trim()).filter(id => id.includes('/'));
	}

	private async request<T>(cwd: string, sessionId: string, operation: string, args: string[]): Promise<T> {
		const { stdout } = await exec(this.config.command, ['api', '--standalone', operation, '--param', 'sessionID=' + sessionId, ...args], {
			cwd, env: { ...process.env, ...this.config.env }, timeout: 30_000, maxBuffer: 32 * 1024 * 1024,
		});
		return JSON.parse(stdout) as T;
	}

	private async messages(cwd: string, sessionId: string): Promise<INativeMessage[]> {
		const messages: INativeMessage[] = [];
		const cursors = new Set<string>();
		let next: string | undefined;
		do {
			const args = next ? ['--param', 'cursor=' + next] : ['--param', 'order=asc'];
			const page = await this.request<{ data: INativeMessage[]; cursor?: { next?: string } }>(cwd, sessionId, 'session.message.list', args);
			messages.push(...page.data);
			next = page.cursor?.next;
			if (next && cursors.has(next)) {
				throw new Error('OpenCode returned a repeated message cursor.');
			}
			if (next) {
				cursors.add(next);
			}
		} while (next);
		return messages;
	}

	async turns(cwd: string, sessionId: string, anchors: ReadonlyMap<string, string>): Promise<Turn[]> {
		const hostIds = new Map([...anchors].map(([host, native]) => [native, host]));
		const turns: Turn[] = [];
		let current: Turn | undefined;
		for (const message of await this.messages(cwd, sessionId)) {
			if (message.type === 'user') {
				current = { id: message.id, message: { text: message.text ?? '', origin: { kind: MessageKind.User } }, responseParts: [], usage: undefined, state: TurnState.Complete };
				turns.push(current);
			} else if (current && message.type === 'assistant') {
				current.id = hostIds.get(message.id) ?? current.id;
				for (const [index, part] of (message.content ?? []).entries()) {
					if (part.type === 'text' && part.text) {
						current.responseParts.push({ id: message.id + ':' + index, kind: ResponsePartKind.Markdown, content: part.text });
					}
				}
			} else if (current && message.type === 'idle' && message.outcome !== 'succeeded') {
				current.state = message.outcome === 'cancelled' ? TurnState.Cancelled : TurnState.Error;
			}
		}
		return turns;
	}

	async fork(cwd: string, sessionId: string, anchor: string, inherited: ReadonlyMap<string, string>): Promise<{ sessionId: string; anchors: Map<string, string> }> {
		const messages = await this.messages(cwd, sessionId);
		const index = messages.findIndex(m => m.id === anchor);
		if (index < 0) {
			throw new Error('Cannot match the selected turn to a native OpenCode message.');
		}
		const nextUser = messages.findIndex((m, i) => i > index && m.type === 'user');
		const prefix = nextUser < 0 ? messages : messages.slice(0, nextUser);
		const before = nextUser < 0 ? undefined : messages[nextUser].id;
		const child = await this.request<{ data: { id: string } }>(cwd, sessionId, 'session.fork', ['--data', JSON.stringify({ before })]);
		const copied = await this.messages(cwd, child.data.id);
		// The native service assigns new message IDs. Never bind a child at an uncertain boundary.
		if (copied.length !== prefix.length || copied.some((m, i) => m.type !== prefix[i].type || m.text !== prefix[i].text)) {
			throw new Error('The native OpenCode fork does not match the selected prefix.');
		}
		const childIds = new Map(prefix.map((m, i) => [m.id, copied[i].id]));
		const anchors = new Map<string, string>();
		for (const [host, native] of inherited) {
			const id = childIds.get(native);
			if (id) {
				anchors.set(host, id);
			}
		}
		return { sessionId: child.data.id, anchors };
	}
}
