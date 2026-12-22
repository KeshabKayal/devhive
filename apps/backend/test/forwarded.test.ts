import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { normalizeForwardedFor, normalizeForwardedHeaders, stripPort } from '../src/http/forwarded.js';

describe('stripPort', () => {
  it.each([
    ['203.0.113.7:51234', '203.0.113.7'],
    ['203.0.113.7', '203.0.113.7'],
    ['[2001:db8::1]:443', '2001:db8::1'],
    ['[2001:db8::1]', '2001:db8::1'],
    ['2001:db8::1', '2001:db8::1'], // bare IPv6: the colons are not a port
    ['::ffff:203.0.113.7', '::ffff:203.0.113.7'],
    ['  198.51.100.2:80 ', '198.51.100.2'],
    ['unknown', 'unknown'],
  ])('%s → %s', (input, expected) => {
    expect(stripPort(input)).toBe(expected);
  });
});

describe('normalizeForwardedFor', () => {
  it('normalizes every hop, keeping order', () => {
    expect(normalizeForwardedFor('6.6.6.6, 203.0.113.7:51234')).toBe('6.6.6.6, 203.0.113.7');
    expect(normalizeForwardedFor('[2001:db8::1]:1,10.0.0.1:2')).toBe('2001:db8::1, 10.0.0.1');
  });
});

describe('req.ip behind Azure App Service', () => {
  const app = express();
  app.set('trust proxy', 1);
  app.use(normalizeForwardedHeaders);
  app.get('/ip', (req, res) => res.json({ ip: req.ip }));

  it('drops the port Azure appends', async () => {
    const res = await request(app).get('/ip').set('X-Forwarded-For', '203.0.113.7:51234');
    expect(res.body.ip).toBe('203.0.113.7');
  });

  it('still uses only the hop the proxy added (a spoofed left-most entry is ignored)', async () => {
    const res = await request(app).get('/ip').set('X-Forwarded-For', '6.6.6.6, 203.0.113.7:51234');
    expect(res.body.ip).toBe('203.0.113.7');
  });
});
