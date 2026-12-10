/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { createPublicKey, verify as verifySignature } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { buffer, validateZip } from '../../../base/node/zip.js';
import { ExtensionSignatureVerificationCode } from '../common/extensionManagement.js';
import type { ExtensionSignatureVerificationResult } from './extensionSignatureVerificationService.js';

// Trust the registry key, not a key supplied by the downloaded package.
// https://open-vsx.org/api/-/public-key/14ccb407-4e79-41ed-be5a-6d608325c45a
const registryKey = createPublicKey(`-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAje+vAaSS1zHV5WHCJSa5UXvxRo6+yerEU3IEmtuEuF4=
-----END PUBLIC KEY-----`);

export async function verify(vsix: string, archive: string): Promise<ExtensionSignatureVerificationResult> {
	await validateZip(archive, { maxEntries: 8, maxUncompressedSize: 1024 * 1024 });
	const signature = await buffer(archive, '.signature.sig');
	const valid = signature.length === 64 && verifySignature(null, await readFile(vsix), registryKey, signature);
	return { didExecute: true, code: valid ? ExtensionSignatureVerificationCode.Success : ExtensionSignatureVerificationCode.SignatureIsNotValid };
}
