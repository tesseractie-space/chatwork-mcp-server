import { describe, expect, test } from 'vitest';
import { parseReadOnly } from './server';

describe('server.ts', () => {
  describe('#parseReadOnly', () => {
    test.each([undefined, '', 'false', '0', 'FALSE', ' false '])(
      '%j は false',
      (raw) => {
        expect(parseReadOnly(raw)).toBe(false);
      },
    );

    test.each(['true', '1', 'TRUE', ' true\n'])('%j は true', (raw) => {
      expect(parseReadOnly(raw)).toBe(true);
    });

    test.each(['yes', 'on', 'ture'])(
      '%j は解釈できないので例外にする（黙って false に倒さない）',
      (raw) => {
        expect(() => parseReadOnly(raw)).toThrow('CHATWORK_READ_ONLY');
      },
    );
  });
});
