import { normalizeVaultOrigin, parseVaultCredential, type VaultCredential } from '@/core/vault';
import { expoSecureStorage } from './secure-store';

/**
 * Credential vault persistence: one secure-storage entry per credential
 * (Keychain on iOS, Keystore on Android) plus an index of ids. Values
 * stay small per entry, and deleting one credential never rewrites the
 * others. Nothing here touches the network or the Octop server.
 */
const INDEX_KEY = 'octop.vault.index';
const credentialKey = (id: string) => `octop.vault.cred.${id}`;

async function readIndex(): Promise<string[]> {
  try {
    const raw = await expoSecureStorage.get(INDEX_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed)
      ? parsed.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
  } catch {
    return [];
  }
}

async function writeIndex(ids: string[]): Promise<void> {
  await expoSecureStorage.set(INDEX_KEY, JSON.stringify(ids));
}

export async function listVaultCredentials(): Promise<VaultCredential[]> {
  const ids = await readIndex();
  const credentials: VaultCredential[] = [];
  for (const id of ids) {
    const credential = parseVaultCredential(await expoSecureStorage.get(credentialKey(id)));
    if (credential) {
      credentials.push(credential);
    }
  }
  return credentials.sort((a, b) => a.origin.localeCompare(b.origin));
}

/**
 * Save (or replace, same origin + username) a credential. The origin is
 * normalized here again so no caller can persist a non-https record.
 */
export async function saveVaultCredential(input: {
  origin: string;
  username: string;
  password: string;
}): Promise<VaultCredential | null> {
  const origin = normalizeVaultOrigin(input.origin);
  const username = input.username.trim();
  if (!origin || !username || !input.password) {
    return null;
  }
  const now = Date.now();
  const existing = (await listVaultCredentials()).find(
    credential => credential.origin === origin && credential.username === username,
  );
  const credential: VaultCredential = {
    id: existing?.id ?? `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    origin,
    username,
    password: input.password,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now,
  };
  await expoSecureStorage.set(credentialKey(credential.id), JSON.stringify(credential));
  if (!existing) {
    const ids = await readIndex();
    await writeIndex([...ids, credential.id]);
  }
  return credential;
}

export async function deleteVaultCredential(id: string): Promise<void> {
  await expoSecureStorage.delete(credentialKey(id));
  const ids = await readIndex();
  await writeIndex(ids.filter(existing => existing !== id));
}
