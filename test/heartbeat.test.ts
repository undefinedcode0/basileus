import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildHeartbeat, heartbeatUrl } from '../src/heartbeat.js'

function withUrl<T>(value: string | undefined, fn: () => T): T {
  const prev = process.env.HEARTBEAT_URL
  if (value === undefined) delete process.env.HEARTBEAT_URL
  else process.env.HEARTBEAT_URL = value
  try {
    return fn()
  } finally {
    if (prev === undefined) delete process.env.HEARTBEAT_URL
    else process.env.HEARTBEAT_URL = prev
  }
}

test('the heartbeat is opt-in and only accepts http or https urls', () => {
  assert.equal(withUrl(undefined, heartbeatUrl), null)
  assert.equal(withUrl('', heartbeatUrl), null)
  assert.equal(withUrl('ftp://kuma.local/api/push/x', heartbeatUrl), null)
  assert.equal(withUrl('not a url', heartbeatUrl), null)
  assert.equal(withUrl(' http://127.0.0.1:3001/api/push/abc ', heartbeatUrl), 'http://127.0.0.1:3001/api/push/abc')
})

test('a healthy heartbeat reports up with the gateway latency', () => {
  const u = new URL(buildHeartbeat('http://127.0.0.1:3001/api/push/abc', true, 42.6))
  assert.equal(u.pathname, '/api/push/abc')
  assert.equal(u.searchParams.get('status'), 'up')
  assert.equal(u.searchParams.get('ping'), '43')
})

test('an unhealthy heartbeat reports down, and an unknown latency is left out', () => {
  const u = new URL(buildHeartbeat('http://127.0.0.1:3001/api/push/abc?status=up&msg=OK&ping=', false, -1))
  assert.equal(u.searchParams.get('status'), 'down')
  assert.equal(u.searchParams.get('msg'), 'gateway not ready')
  assert.equal(u.searchParams.has('ping'), false)
})
