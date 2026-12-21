import {
  buildVaultFillScript,
  credentialMatchesPage,
  findCredentialForPage,
  normalizeBrowserInput,
  normalizeVaultOrigin,
  parseVaultCredential,
  parseVaultFillMessage,
  summarizeCredential,
  validateCredentialInput,
  type VaultCredential,
} from '../vault';

const credential: VaultCredential = {
  id: 'c1',
  origin: 'https://example.com',
  username: 'alice',
  password: 's3cret</script>',
  createdAt: 1,
  updatedAt: 2,
};

describe('normalizeVaultOrigin', () => {
  it('accepts https and bare hosts, strips path', () => {
    expect(normalizeVaultOrigin('https://Example.com/login?next=/')).toBe('https://example.com');
    expect(normalizeVaultOrigin('example.com')).toBe('https://example.com');
    expect(normalizeVaultOrigin('https://example.com:8443/x')).toBe('https://example.com:8443');
  });

  it('refuses http downgrade, embedded credentials and junk', () => {
    expect(normalizeVaultOrigin('http://example.com')).toBeNull();
    expect(normalizeVaultOrigin('https://user:pass@example.com')).toBeNull();
    expect(normalizeVaultOrigin('javascript:alert(1)')).toBeNull();
    expect(normalizeVaultOrigin('')).toBeNull();
    expect(normalizeVaultOrigin('not a host')).toBeNull();
  });

  it('allows http only for localhost', () => {
    expect(normalizeVaultOrigin('http://localhost:3000/login')).toBe('http://localhost:3000');
  });
});

describe('credentialMatchesPage', () => {
  it('matches exact origin only', () => {
    expect(credentialMatchesPage(credential, 'https://example.com/login')).toBe(true);
    expect(credentialMatchesPage(credential, 'https://sub.example.com/login')).toBe(false);
    expect(credentialMatchesPage(credential, 'https://example.com.evil.test/')).toBe(false);
    expect(credentialMatchesPage(credential, 'http://example.com/login')).toBe(false);
  });

  it('finds the matching credential or none', () => {
    expect(findCredentialForPage([credential], 'https://example.com/')?.id).toBe('c1');
    expect(findCredentialForPage([credential], 'https://other.test/')).toBeNull();
  });
});

describe('parseVaultCredential', () => {
  it('round-trips a valid record', () => {
    expect(parseVaultCredential(JSON.stringify(credential))).toEqual(credential);
  });

  it('drops malformed or non-normalized records', () => {
    expect(parseVaultCredential(null)).toBeNull();
    expect(parseVaultCredential('nope')).toBeNull();
    expect(
      parseVaultCredential(JSON.stringify({ ...credential, origin: 'http://example.com' })),
    ).toBeNull();
    expect(parseVaultCredential(JSON.stringify({ ...credential, password: 3 }))).toBeNull();
  });
});

describe('summarizeCredential', () => {
  it('never carries the password', () => {
    const summary = summarizeCredential(credential);
    expect(summary).toEqual({
      id: 'c1',
      origin: 'https://example.com',
      host: 'example.com',
      username: 'alice',
      updatedAt: 2,
    });
    expect(JSON.stringify(summary)).not.toContain('s3cret');
  });
});

describe('validateCredentialInput', () => {
  it('flags each missing piece', () => {
    expect(validateCredentialInput({ origin: 'http://x.test', username: 'a', password: 'b' })).toBe(
      'origin',
    );
    expect(validateCredentialInput({ origin: 'x.test', username: ' ', password: 'b' })).toBe(
      'username',
    );
    expect(validateCredentialInput({ origin: 'x.test', username: 'a', password: '' })).toBe(
      'password',
    );
    expect(validateCredentialInput({ origin: 'x.test', username: 'a', password: 'b' })).toBeNull();
  });
});

describe('buildVaultFillScript', () => {
  it('JSON-encodes values and escapes </script>', () => {
    const script = buildVaultFillScript(credential);
    expect(script).toContain(JSON.stringify('alice'));
    expect(script).not.toContain('</script>');
    expect(script).toContain('s3cret\\u003c/script>');
  });

  it('reports status only through the bridge', () => {
    const script = buildVaultFillScript(credential);
    expect(script).toContain("type:'octop-vault-fill'");
    expect(script).not.toMatch(/postMessage\([^)]*password/i);
  });
});

describe('parseVaultFillMessage', () => {
  it('accepts known statuses, rejects everything else', () => {
    expect(parseVaultFillMessage('{"type":"octop-vault-fill","status":"filled"}')).toBe('filled');
    expect(parseVaultFillMessage('{"type":"octop-vault-fill","status":"leaked"}')).toBeNull();
    expect(parseVaultFillMessage('{"type":"other","status":"filled"}')).toBeNull();
    expect(parseVaultFillMessage('junk')).toBeNull();
  });
});

describe('normalizeBrowserInput', () => {
  it('passes URLs, upgrades bare hosts, searches the rest', () => {
    expect(normalizeBrowserInput('https://example.com/a')).toBe('https://example.com/a');
    expect(normalizeBrowserInput('example.com/a')).toBe('https://example.com/a');
    expect(normalizeBrowserInput('hello world')).toBe('https://duckduckgo.com/?q=hello%20world');
    expect(normalizeBrowserInput('javascript:alert(1)')).toBeNull();
    expect(normalizeBrowserInput('  ')).toBeNull();
  });
});
