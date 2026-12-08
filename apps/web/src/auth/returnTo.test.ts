import { describe, expect, it } from 'vitest';
import { returnToSearch, safeReturnTo } from './returnTo';

describe('адрес после входа', () => {
  it.each(['/training', '/', '/settings', '/words?source=plan#details', '/training/new?section=quant', '/words/%D1%81%D0%BB%D0%BE%D0%B2%D0%BE'])('свой путь %s сохраняется целиком', (path) => {
    expect(safeReturnTo(path)).toBe(path);
  });

  it.each([
    undefined, null, 17, {}, '', 'settings', 'https://evil.example/x', 'http:evil.example', 'javascript:alert(1)',
    '//evil.example', '///evil.example', '/x//evil', '\\evil.example', '/\\evil.example', '/x\\y',
    '/\n/evil.example', '/x\r', '/x\t', '/x\0', '/x\u007f', '/x\u0085',
    '/%2f%2fevil.example', '/%5cevil.example', '/%255cevil.example', '/x%0a', '/x%250d', '/x%00', '/x%7f', '/%', '/%252525252541',
    '/SIGNIN', '/Auth/Callback', '/%53IGNIN/', '/aUtH/cAlLbAcK?code=x', '/signin', '/signin?returnTo=/signin', '/auth/callback', '/words/../signin', '/%73ignin/',
  ])('неподходящий адрес %j — «Тренировка»', (path) => {
    expect(safeReturnTo(path)).toBe('/training');
  });
});

describe('параметр адреса входа', () => {
  it.each([undefined, '/training', '/', '/SIGNIN', '//evil.example'])('главная, старый корень и неподходящий путь %j не добавляются в адрес', (path) => {
    expect(returnToSearch(path)).toEqual({});
  });

  it('свой путь сохраняет параметры и якорь', () => {
    expect(returnToSearch('/settings?source=plan#details')).toEqual({ returnTo: '/settings?source=plan#details' });
    expect(returnToSearch('/training?exam=gre')).toEqual({ returnTo: '/training?exam=gre' });
  });
});
