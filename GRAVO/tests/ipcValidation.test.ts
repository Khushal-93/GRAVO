import assert from 'node:assert/strict'
import test from 'node:test'
import {
  validateCreateTaskRequest,
  validateSaveDraftRequest,
  validateSendPromptRequest,
  validateUpdateConfigRequest
} from '../src/main/backend/validators'

test('validateSaveDraftRequest accepts trimmed non-empty text and rejects invalid inputs', () => {
  const ok = validateSaveDraftRequest({ text: '  check workspace status  ' })
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.value.text, 'check workspace status')
  }

  assert.equal(validateSaveDraftRequest(null).ok, false)
  assert.equal(validateSaveDraftRequest([]).ok, false)
  assert.equal(validateSaveDraftRequest({ text: '   ' }).ok, false)
  assert.equal(validateSaveDraftRequest({ text: 123 }).ok, false)
  assert.equal(validateSaveDraftRequest({ text: 'a'.repeat(401) }).ok, false)
  assert.equal(validateSaveDraftRequest({ text: 'ok', extra: true }).ok, false)
})

test('validateSendPromptRequest enforces object shape and string bounds', () => {
  const ok = validateSendPromptRequest({ prompt: 'Summarize docs' })
  assert.equal(ok.ok, true)

  assert.equal(validateSendPromptRequest({ prompt: '' }).ok, false)
  assert.equal(validateSendPromptRequest({ prompt: 'x'.repeat(401) }).ok, false)
  assert.equal(validateSendPromptRequest({ prompt: 'hi', shell: 'rm -rf' }).ok, false)
})

test('validateCreateTaskRequest validates goal string strictly', () => {
  assert.equal(validateCreateTaskRequest({ goal: 'Open browser' }).ok, true)
  assert.equal(validateCreateTaskRequest({ goal: '' }).ok, false)
  assert.equal(validateCreateTaskRequest('Open browser').ok, false)
})

test('validateUpdateConfigRequest allows only boolean known preferences', () => {
  const valid = validateUpdateConfigRequest({ reducedMotion: true, compactSidebar: false })
  assert.equal(valid.ok, true)
  if (valid.ok) {
    assert.deepEqual(valid.value, { reducedMotion: true, compactSidebar: false })
  }

  assert.equal(validateUpdateConfigRequest({}).ok, false)
  assert.equal(validateUpdateConfigRequest({ reducedMotion: 'yes' }).ok, false)
  assert.equal(validateUpdateConfigRequest({ unknownKey: true }).ok, false)
  assert.equal(validateUpdateConfigRequest(['reducedMotion']).ok, false)
})
