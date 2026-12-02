import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ensureStorageLayout, assertPathInsideRoot } from '../config/storageConfig.js';

const MAGIC_HEADER = Buffer.from('MCENC1', 'ascii');
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

export interface KeyStatusInfo {
  source: 'env' | 'local_keystore';
  fingerprint: string;
  keyPath?: string;
}

function getMasterKeyBuffer(overridePassphrase?: string): { key: Buffer; info: KeyStatusInfo } {
  const envKey = overridePassphrase ?? process.env.MECH_COPILOT_BACKUP_KEY;
  if (envKey && envKey.trim() !== '') {
    const derived = crypto.scryptSync(envKey.trim(), 'mech-copilot-master-v1', 32);
    const fingerprint = crypto.createHash('sha256').update(derived).digest('hex').slice(0, 16);
    return {
      key: derived,
      info: { source: 'env', fingerprint },
    };
  }

  const paths = ensureStorageLayout();
  const keyFile = assertPathInsideRoot(paths.keysDir, path.join(paths.keysDir, 'local-master.key'));

  let keyHex: string;
  if (fs.existsSync(keyFile)) {
    keyHex = fs.readFileSync(keyFile, 'utf8').trim();
  } else {
    keyHex = crypto.randomBytes(32).toString('hex');
    const tmpFile = `${keyFile}.tmp.${process.pid}.${Date.now()}`;
    fs.writeFileSync(tmpFile, keyHex, { mode: 0o600 });
    fs.renameSync(tmpFile, keyFile);
  }

  const key = Buffer.from(keyHex, 'hex');
  if (key.length !== 32) {
    throw new Error('Corrupted encryption key length in local keystore');
  }
  const fingerprint = crypto.createHash('sha256').update(key).digest('hex').slice(0, 16);
  return {
    key,
    info: { source: 'local_keystore', fingerprint, keyPath: keyFile },
  };
}

export function getEncryptionKeyInfo(): KeyStatusInfo {
  return getMasterKeyBuffer().info;
}

/**
 * Encrypts binary payloads using AES-256-GCM authenticated encryption.
 */
export function encryptBuffer(plaintext: Buffer, overridePassphrase?: string): {
  encrypted: Buffer;
  keyFingerprint: string;
  algorithm: string;
} {
  const { key, info } = getMasterKeyBuffer(overridePassphrase);
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    encrypted: Buffer.concat([MAGIC_HEADER, iv, tag, ciphertext]),
    keyFingerprint: info.fingerprint,
    algorithm: 'aes-256-gcm',
  };
}

/**
 * Decrypts payloads created with encryptBuffer() and enforces GCM integrity tag verification.
 */
export function decryptBuffer(payload: Buffer, overridePassphrase?: string): Buffer {
  const minLen = MAGIC_HEADER.length + IV_LENGTH + TAG_LENGTH;
  if (payload.length < minLen || !payload.subarray(0, MAGIC_HEADER.length).equals(MAGIC_HEADER)) {
    throw new Error('Invalid encrypted payload format or missing MCENC1 header');
  }

  const ivStart = MAGIC_HEADER.length;
  const tagStart = ivStart + IV_LENGTH;
  const dataStart = tagStart + TAG_LENGTH;

  const iv = payload.subarray(ivStart, tagStart);
  const tag = payload.subarray(tagStart, dataStart);
  const ciphertext = payload.subarray(dataStart);

  const { key } = getMasterKeyBuffer(overridePassphrase);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);

  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    throw new Error('Backup decryption failed: invalid encryption key or corrupted payload');
  }
}

export function isEncryptedPayload(payload: Buffer): boolean {
  return payload.length >= MAGIC_HEADER.length && payload.subarray(0, MAGIC_HEADER.length).equals(MAGIC_HEADER);
}

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function sha256File(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return sha256Hex(buf);
}
