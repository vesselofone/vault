import { describe, it, expect } from 'vitest';
import { inferType } from './index.js';

describe('inferType — OpenClaw current layout (verified on calm-undertow-66d7)', () => {
  it.each([
    ['canvas/index.html', 'canvas'],
    ['canvas/sketch.png', 'canvas'],
    ['identity/device.json', 'memory'],
    ['memory/main.sqlite', 'memory'],
    ['memory/main.sqlite-wal', 'memory'],
    ['openclaw.json', 'config'],
    ['privacy/pii-rules.json', 'config'],
    ['tasks/runs.sqlite', 'session'],
    ['tasks/runs.sqlite-shm', 'session'],
    ['tasks/runs.sqlite-wal', 'session'],
    ['tasks/scheduled/daily-summary.md', 'cron'],
    ['logs/config-health.json', 'other'],
    ['update-check.json', 'other'],
  ])('classifies %s → %s', (input, expected) => {
    expect(inferType(input)).toBe(expected);
  });
});

describe('inferType — OpenClaw older convention (root identity files)', () => {
  it.each([
    ['SOUL.md', 'memory'],
    ['AGENTS.md', 'memory'],
    ['IDENTITY.md', 'memory'],
    ['USER.md', 'memory'],
    ['HEARTBEAT.md', 'memory'],
    ['BOOTSTRAP.md', 'memory'],
    ['TOOLS.md', 'memory'],
    ['soul.md', 'memory'], // case-insensitive
    ['skills/web-search/SKILL.md', 'skill'],
    ['skills/calendar/prompt.md', 'skill'],
    ['sessions/2026-05.jsonl', 'session'],
    ['session/log.md', 'session'],
    ['cron/daily.md', 'cron'],
    ['.openclaw/workspace-state.json', 'config'],
    ['config/runtime.yaml', 'config'],
    ['settings/preferences.json', 'config'],
    ['bank/knowledge/recipes.md', 'memory'],
  ])('classifies %s → %s', (input, expected) => {
    expect(inferType(input)).toBe(expected);
  });
});

describe('inferType — Hermes via adapter rewrites', () => {
  it.each([
    ['memory/IDENTITY.md', 'memory'],
    ['memory/USER.md', 'memory'],
    ['db/memories.jsonl', 'memory'], // synthetic Hermes SQLite view
    ['skills/web-search/SKILL.md', 'skill'],
    ['hermes.json', 'config'],
    ['.hermes/state.json', 'config'],
  ])('classifies %s → %s', (input, expected) => {
    expect(inferType(input)).toBe(expected);
  });
});

describe('inferType — nested under workspace/ subdir (OpenClaw current variant)', () => {
  // Some live vessels nest identity under workspace/. Verified on
  // calm-undertow-66d7 after the agent had run for some time.
  it.each([
    ['workspace/SOUL.md', 'memory'],
    ['workspace/AGENTS.md', 'memory'],
    ['workspace/IDENTITY.md', 'memory'],
    ['workspace/USER.md', 'memory'],
    ['workspace/HEARTBEAT.md', 'memory'],
    ['workspace/BOOTSTRAP.md', 'memory'],
    ['workspace/TOOLS.md', 'memory'],
    ['workspace/.openclaw/workspace-state.json', 'config'],
    ['workspace/skills/foo/SKILL.md', 'skill'],
    ['workspace/memory/notes.md', 'memory'],
    ['workspace/sessions/2026-05.jsonl', 'session'],
  ])('classifies %s → %s', (input, expected) => {
    expect(inferType(input)).toBe(expected);
  });
});

describe('inferType — generic + edge cases', () => {
  it.each([
    ['random.txt', 'other'],
    ['unknown-dir/foo.md', 'other'],
    ['README.md', 'other'],
    ['vessel.json', 'config'],
    ['claude.json', 'config'],
    ['mcp.json', 'config'],
    ['archive/SOUL-old.md', 'other'], // SOUL must be exact filename, not substring
    ['memory.md', 'other'], // memory is a directory pattern, not a root file pattern
  ])('classifies %s → %s', (input, expected) => {
    expect(inferType(input)).toBe(expected);
  });

  it('treats windows-style backslashes as separators', () => {
    expect(inferType('memory\\main.sqlite')).toBe('memory');
    expect(inferType('skills\\web-search\\SKILL.md')).toBe('skill');
  });
});
