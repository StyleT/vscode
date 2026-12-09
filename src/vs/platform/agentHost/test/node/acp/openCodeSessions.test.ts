/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { OpenCodeSessions } from '../../../node/acp/openCodeSessions.js';

suite('OpenCodeSessions', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const config = { id: 'opencode', command: 'opencode', args: ['acp'] };
	const user = { id: 'parent-user-a', type: 'user', text: 'A' };
	const assistant = { id: 'parent-answer-a', type: 'assistant', content: [{ type: 'text', text: 'Answer A' }] };
	const next = { id: 'parent-user-b', type: 'user', text: 'B' };
	const copied = [{ ...user, id: 'child-user-a' }, { ...assistant, id: 'child-answer-a' }];

	test('fork after A uses the next user as its exclusive boundary and remaps only inherited anchors', async () => {
		const adapter = new OpenCodeSessions(config, async (_command, args) => {
			const [, , operation, , sessionId, ...params] = args;
			if (operation === 'session.fork') {
				assert.strictEqual(sessionId, 'sessionID=parent');
				assert.deepStrictEqual(params, ['--data', JSON.stringify({ before: next.id })]);
				return { stdout: JSON.stringify({ data: { id: 'child' } }) };
			}
			assert.strictEqual(operation, 'session.message.list');
			if (sessionId === 'sessionID=child') {
				return { stdout: JSON.stringify({ data: copied }) };
			}
			assert.strictEqual(sessionId, 'sessionID=parent');
			return {
				stdout: JSON.stringify(params.includes('cursor=second')
					? { data: [next] }
					: { data: [user, assistant], cursor: { next: 'second' } })
			};
		});
		const anchors = new Map([['imported-A', user.id], ['host-A', assistant.id], ['host-B', next.id]]);
		const child = await adapter.fork('.', 'parent', assistant.id, anchors);
		assert.strictEqual(child.sessionId, 'child');
		assert.deepStrictEqual([...child.anchors], [['imported-A', 'child-user-a'], ['host-A', 'child-answer-a']]);
	});

	test('an unknown anchor does not request a native fork', async () => {
		const adapter = new OpenCodeSessions(config, async (_command, args) => {
			assert.strictEqual(args[2], 'session.message.list');
			return { stdout: JSON.stringify({ data: [user, assistant] }) };
		});
		await assert.rejects(adapter.fork('.', 'parent', 'missing', new Map()), /Cannot match the selected turn/);
	});

	test('refuses to bind a child whose copied response differs from the selected prefix', async () => {
		const adapter = new OpenCodeSessions(config, async (_command, args) => {
			if (args[2] === 'session.fork') {
				assert.deepStrictEqual(args.slice(-2), ['--data', '{}']);
				return { stdout: JSON.stringify({ data: { id: 'child' } }) };
			}
			const data = args.includes('sessionID=child') ? [copied[0], { ...copied[1], content: [] }] : [user, assistant];
			return { stdout: JSON.stringify({ data }) };
		});
		await assert.rejects(adapter.fork('.', 'parent', assistant.id, new Map()), /does not match the selected prefix/);
	});

	test('rejects missing or ambiguous copied message IDs even when the content matches', async () => {
		for (const id of ['', undefined, copied[0].id]) {
			const adapter = new OpenCodeSessions(config, async (_command, args) => {
				if (args[2] === 'session.fork') {
					return { stdout: JSON.stringify({ data: { id: 'child' } }) };
				}
				const data = args.includes('sessionID=child') ? [copied[0], { ...copied[1], id }] : [user, assistant];
				return { stdout: JSON.stringify({ data }) };
			});
			await assert.rejects(adapter.fork('.', 'parent', assistant.id, new Map()), /does not match the selected prefix/);
		}
	});

	test('rejects a malformed fork reply or a parent returned as its own child', async () => {
		for (const reply of [{}, { data: { id: 1 } }, { data: { id: 'parent' } }]) {
			const adapter = new OpenCodeSessions(config, async (_command, args) => ({
				stdout: JSON.stringify(args[2] === 'session.fork' ? reply : { data: [user] }),
			}));
			await assert.rejects(adapter.fork('.', 'parent', user.id, new Map()), /did not return a separate native session/);
		}
	});
});
