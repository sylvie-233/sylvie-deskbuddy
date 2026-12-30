import type { MoodLabel, PetState } from '@deskbuddy/types';
import { describe, expect, it } from 'vitest';
import {
  PET_STATES,
  failureEscalationMood,
  moodEventForState,
  moodToEmotion,
  performanceEventForState,
} from '../src';

describe('mapping', () => {
  it('maps every pet state to a performance event', () => {
    const expected: Record<PetState, string> = {
      idle: 'idle',
      listening: 'receive',
      thinking: 'thinking',
      searching: 'search',
      speaking: 'speaking',
      success: 'success',
      error: 'error',
      waiting_confirm: 'waiting',
    };
    for (const state of PET_STATES) {
      expect(performanceEventForState(state)).toBe(expected[state]);
    }
    expect(performanceEventForState('unknown' as PetState)).toBe('idle');
  });

  it('maps pet states to mood events, listening does not change mood', () => {
    expect(moodEventForState('listening')).toBeNull();
    expect(moodEventForState('thinking')).toBe('chat');
    expect(moodEventForState('searching')).toBe('chat');
    expect(moodEventForState('speaking')).toBe('chat');
    expect(moodEventForState('success')).toBe('success');
    expect(moodEventForState('error')).toBe('failure');
    expect(moodEventForState('waiting_confirm')).toBe('confirm');
    expect(moodEventForState('idle')).toBe('idle');
    expect(moodEventForState('unknown' as PetState)).toBeNull();
  });

  it('maps all mood labels to matching pet emotions', () => {
    const labels: MoodLabel[] = [
      'neutral',
      'calm',
      'happy',
      'excited',
      'confused',
      'surprised',
      'shy',
      'annoyed',
      'sad',
    ];
    for (const label of labels) {
      expect(moodToEmotion(label)).toBe(label);
    }
    expect(moodToEmotion('unknown' as MoodLabel)).toBe('neutral');
  });

  it('escalates failure moods by consecutive failure count', () => {
    expect(failureEscalationMood(0)).toBe('confused');
    expect(failureEscalationMood(1)).toBe('confused');
    expect(failureEscalationMood(2)).toBe('sad');
    expect(failureEscalationMood(3)).toBe('annoyed');
    expect(failureEscalationMood(9)).toBe('annoyed');
    expect(failureEscalationMood(Number.NaN)).toBe('confused');
    expect(failureEscalationMood(2, ['shy', 'calm', 'annoyed'])).toBe('calm');
    expect(failureEscalationMood(4, ['shy', 'calm', 'happy'])).toBe('happy');
  });
});
