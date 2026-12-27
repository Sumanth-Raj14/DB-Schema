import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildTunnelConfig, sshEnabled } from '../server/sshTunnel.js';

test('sshEnabled reads camelCase and snake_case', () => {
  assert.equal(sshEnabled({ sshEnabled: true }), true);
  assert.equal(sshEnabled({ ssh_enabled: 1 }), true);
  assert.equal(sshEnabled({}), false);
});

test('buildTunnelConfig: password auth', () => {
  const cfg = buildTunnelConfig({ ssh_host: 'bastion', ssh_port: 2222, ssh_user: 'deploy', ssh_password: 'pw' });
  assert.equal(cfg.host, 'bastion');
  assert.equal(cfg.port, 2222);
  assert.equal(cfg.username, 'deploy');
  assert.equal(cfg.password, 'pw');
  assert.equal(cfg.privateKey, undefined);
});

test('buildTunnelConfig: private key overrides password, default port 22', () => {
  const cfg = buildTunnelConfig({ sshHost: 'b', sshUser: 'u', sshPassword: 'pw', sshPrivateKey: '-----KEY-----' });
  assert.equal(cfg.port, 22);
  assert.equal(cfg.privateKey, '-----KEY-----');
  assert.equal(cfg.password, undefined);
});
