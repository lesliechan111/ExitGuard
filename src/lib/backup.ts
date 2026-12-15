import { parseProfile, type Profile } from './profile';

interface PlainBackupEnvelope {
  format: 'exitguard-backup';
  version: 1;
  exportedAt: number;
  encrypted: false;
  profile: Profile;
}

interface EncryptedBackupEnvelope {
  format: 'exitguard-backup';
  version: 1;
  exportedAt: number;
  encrypted: true;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  salt: string;
  iv: string;
  ciphertext: string;
}

type BackupEnvelope = PlainBackupEnvelope | EncryptedBackupEnvelope;

const PBKDF2_ITERATIONS = 120_000;

function toB64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromB64(b64: string): Uint8Array {
  const bin = atob(b64.trim());
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveKey(password: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: salt as BufferSource,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export function isEncryptedBackup(rawText: string): boolean {
  try {
    const j = JSON.parse(rawText);
    return j?.format === 'exitguard-backup' && j?.encrypted === true;
  } catch {
    return false;
  }
}

export async function exportProfileBackup(profile: Profile, password?: string): Promise<string> {
  const pwd = (password ?? '').trim();
  if (!pwd) {
    const plain: PlainBackupEnvelope = {
      format: 'exitguard-backup',
      version: 1,
      exportedAt: Date.now(),
      encrypted: false,
      profile,
    };
    return JSON.stringify(plain, null, 2);
  }

  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(pwd, salt, PBKDF2_ITERATIONS);
  const encoded = new TextEncoder().encode(JSON.stringify(profile));
  const ctBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, encoded);

  const env: EncryptedBackupEnvelope = {
    format: 'exitguard-backup',
    version: 1,
    exportedAt: Date.now(),
    encrypted: true,
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    salt: toB64(salt),
    iv: toB64(iv),
    ciphertext: toB64(new Uint8Array(ctBuf)),
  };
  return JSON.stringify(env, null, 2);
}

export async function importProfileBackup(rawText: string, password?: string): Promise<Profile> {
  let parsed: BackupEnvelope | Record<string, unknown>;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new Error('备份文件不是有效的 JSON 格式');
  }

  if ((parsed as BackupEnvelope).format === 'exitguard-backup') {
    const env = parsed as BackupEnvelope;
    if (!env.encrypted) {
      return parseProfile(JSON.stringify(env.profile));
    }
    const pwd = (password ?? '').trim();
    if (!pwd) {
      throw new Error('该备份文件已加密，请先输入备份密码');
    }
    try {
      const salt = fromB64(env.salt);
      const iv = fromB64(env.iv);
      const ct = fromB64(env.ciphertext);
      const iters = Number(env.iterations) > 0 ? Number(env.iterations) : PBKDF2_ITERATIONS;
      const key = await deriveKey(pwd, salt, iters);
      const ptBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: iv as BufferSource }, key, ct as BufferSource);
      const jsonStr = new TextDecoder().decode(ptBuf);
      return parseProfile(jsonStr);
    } catch {
      throw new Error('备份密码错误或加密数据已损坏');
    }
  }

  // Also accept raw `profile.json` files directly.
  if ('exits' in parsed || 'subscriptions' in parsed || 'exit' in parsed) {
    return parseProfile(rawText);
  }
  throw new Error('无法识别的备份文件结构');
}
