import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_REFERENCE_REDIRECTS, admitRedirectChain, admitReference } from '../lib/guard/evidence-v2/reference-policy.js';

const policy = { allowedHosts: ['docs.example.com', 'cdn.example.com'], allowedPorts: [8443] };
const admit = (target, options = policy) => admitReference(target, options);

test('Only https on an explicitly allowed public host is admitted', () => {
  assert.deepEqual(admit('https://docs.example.com/guide?x=1#frag'), {
    allowed: true, host: 'docs.example.com', port: 443, href: 'https://docs.example.com/guide?x=1#frag',
  });
  assert.equal(admit('https://docs.example.com:8443/a').allowed, true);
  assert.equal(admit('https://example.org/').reason, 'host_not_allowed');
  assert.equal(admit('https://docs.example.com:444/a').reason, 'port_not_allowed');
  assert.equal(admit('http://docs.example.com/a').reason, 'insecure_scheme');
  assert.equal(admit('ftp://docs.example.com/a').reason, 'insecure_scheme');
  assert.equal(admit('file:///etc/passwd').reason, 'insecure_scheme');
});

test('Credentials inside the URL are rejected before the host is even considered', () => {
  for (const target of ['https://user:pass@docs.example.com/', 'https://user@docs.example.com/', 'https://:token@docs.example.com/'])
    assert.equal(admit(target).reason, 'userinfo');
});

test('Loopback, private ranges, metadata and single-label names never pass', () => {
  for (const target of ['https://127.0.0.1/', 'https://10.1.2.3/', 'https://192.168.0.1/', 'https://169.254.169.254/latest/meta-data/',
    'https://[::1]/', 'https://[fd00::1]/', 'https://localhost/', 'https://metadata/', 'https://foo.local/',
    'https://svc.internal/', 'https://box.home.arpa/', 'https://0.0.0.0/']) {
    const result = admit(target);
    assert.equal(result.allowed, false, target);
    assert.ok(['ip_literal', 'private_hostname', 'host_not_allowed'].includes(result.reason), `${target} -> ${result.reason}`);
  }
  // Even when explicitly listed, an IP literal stays refused.
  assert.equal(admitReference('https://127.0.0.1/', { allowedHosts: ['127.0.0.1'] }).reason, 'ip_literal');
});

test('An absent or empty allow-list admits nothing instead of defaulting to open', () => {
  for (const options of [{}, { allowedHosts: [] }, { allowedHosts: [''] }, { allowedHosts: ['docs.example.com'], allowedPorts: [0] },
    { allowedHosts: 'docs.example.com' }]) {
    assert.equal(admitReference('https://docs.example.com/', options).reason, 'invalid_policy');
  }
  assert.equal(admit('not a url').reason, 'invalid_url');
  assert.equal(admit('').reason, 'invalid_url');
  assert.equal(admit('https://docs.example.com/' + 'a'.repeat(2100)).reason, 'invalid_url');
});

test('Every redirect hop is re-admitted and the hop limit is enforced', () => {
  assert.deepEqual(admitRedirectChain('https://docs.example.com/a', ['https://cdn.example.com/b'], policy), {
    allowed: true, hops: ['https://docs.example.com/a', 'https://cdn.example.com/b'],
  });
  assert.equal(admitRedirectChain('https://docs.example.com/a', ['https://127.0.0.1/b'], policy).reason, 'ip_literal');
  assert.equal(admitRedirectChain('https://docs.example.com/a', ['https://evil.example.org/b'], policy).reason, 'host_not_allowed');
  const tooMany = Array.from({ length: MAX_REFERENCE_REDIRECTS + 1 }, () => 'https://docs.example.com/x');
  assert.equal(admitRedirectChain('https://docs.example.com/a', tooMany, policy).reason, 'too_many_redirects');
  assert.equal(admitRedirectChain('https://bad.example.org/a', [], policy).reason, 'host_not_allowed');
});

test('Relative redirects resolve against the admitted hop, not the original policy', () => {
  assert.deepEqual(admitRedirectChain('https://docs.example.com/dir/a', ['../b'], policy).hops,
    ['https://docs.example.com/dir/a', 'https://docs.example.com/b']);
  assert.equal(admitRedirectChain('https://docs.example.com/a', ['//169.254.169.254/x'], policy).allowed, false);
});
