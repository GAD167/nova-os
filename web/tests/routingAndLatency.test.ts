import { describe, expect, it } from 'vitest';
import { classifyRoutingTier, inferFormFromPrompt } from '../src/brain/prompts';

describe('Fix B — strict coding model router', () => {
  it('keeps casual coding mentions on FAST_CHAT', () => {
    for (const q of [
      'coding theriyuma?',
      'do you know coding?',
      'what is python?',
      'programming enna?',
      'tell me about javascript briefly',
      'is typescript good?',
    ]) {
      const decision = classifyRoutingTier(q);
      expect(decision.tier).toBe('FAST_CHAT');
    }
    expect(inferFormFromPrompt('coding theriyuma?')).toBe('ambient');
  });

  it('routes real code, stack traces, explicit coding tasks, or Code Studio to DEEP_CODING', () => {
    expect(classifyRoutingTier('write code for a binary search in python').tier).toBe('DEEP_CODING');
    expect(classifyRoutingTier('fix this bug in my loop').tier).toBe('DEEP_CODING');
    expect(classifyRoutingTier('refactor this function').tier).toBe('DEEP_CODING');
    expect(classifyRoutingTier('```ts\nconst x = 1;\n```').tier).toBe('DEEP_CODING');
    expect(classifyRoutingTier('TypeError: Cannot read properties of undefined').tier).toBe('DEEP_CODING');
    expect(classifyRoutingTier('const sum = (a, b) => { return a + b; }').tier).toBe('DEEP_CODING');
    expect(classifyRoutingTier('hello', { fromCodeStudio: true }).tier).toBe('DEEP_CODING');
    expect(classifyRoutingTier('explain this', { hasAttachedCode: true }).tier).toBe('DEEP_CODING');
    expect(inferFormFromPrompt('write code for a timer script')).toBe('coding');
  });
});
