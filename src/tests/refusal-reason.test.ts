import { describe, expect, it } from 'vitest';
import { ApiError } from '../services/api';
import { refusalReason } from '../utils/refusalReason';

describe('refusalReason', () => {
  it('gives the reason of a refusal and nothing that a user cannot read', () => {
    expect(refusalReason(new ApiError('The order is closed.', 409, null, {}))).toBe('The order is closed.');
    expect(refusalReason(new ApiError('{"error":{"code":"X"}}', 409, null, {}))).toBe('');
    expect(refusalReason(new ApiError('<html>', 403, null, null))).toBe('');
    expect(refusalReason(new ApiError('field required', 422, null, {}))).toBe('');
    expect(refusalReason(new Error('Failed to fetch'))).toBe('');
  });
});
