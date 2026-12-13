import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PermissionFlagsBits as P } from 'discord.js'
import { formatCaseLine } from '../src/casepager.js'
import { dangerousPermissions } from '../src/reactionroles.js'

test('voice and event mod powers cannot be handed out by reaction', () => {
  for (const bit of [P.MuteMembers, P.DeafenMembers, P.MoveMembers, P.ManageEvents]) assert.equal(dangerousPermissions(bit).length, 1)
})

test('a reason cannot render a masked link in the case list', () => {
  const line = formatCaseLine({
    case_number: 1,
    action_type: 'ban',
    target_id: '1',
    target_tag: 't',
    moderator_id: '2',
    moderator_tag: 'm',
    reason: '[click](https://evil.example)',
    created_at_ms: 0,
  })
  assert.ok(line.includes('\\[click\\](https://evil.example)'))
})
