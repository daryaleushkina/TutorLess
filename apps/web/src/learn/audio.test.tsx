// Плеер «Учить слова» в настоящем браузере: намерения сыграть и их отмена (обзор: опоздавший файл не перебивает
// выбранный позже, а остановка перед записью микрофона отменяет и загружающийся звук).
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { audioKeys, wordPlayer } from './audio';
import { voicedSession, AUDIO } from '../test/learn';

const data = new Uint8Array([0x49, 0x44, 0x33]).buffer;
beforeEach(() => {
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); wordPlayer.stop(); });

it('позднее намерение главнее: опоздавший файл не играет', async () => {
  const definition = wordPlayer.begin();
  const word = wordPlayer.begin();
  expect(await wordPlayer.play('word', data, false, word)).toBe('played');
  expect(await wordPlayer.play('definition', data, false, definition)).toBe('cancelled');
  expect(wordPlayer.current()).toBe('word');
});

it('остановка отменяет и загружающийся звук; без номера — сразу новое намерение', async () => {
  const pending = wordPlayer.begin();
  wordPlayer.stop();
  expect(await wordPlayer.play('k', data, false, pending)).toBe('cancelled');
  expect(await wordPlayer.play('k', data)).toBe('played');
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValueOnce(new DOMException('no', 'NotAllowedError'));
  expect(await wordPlayer.play('k', data)).toBe('blocked');
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockRejectedValueOnce(new DOMException('no', 'NotSupportedError'));
  expect(await wordPlayer.play('k', data)).toBe('failed');
});

it('ключи озвучки занятия — без повторов и пустых', () => {
  expect(audioKeys(voicedSession().words).sort()).toEqual(Object.values(AUDIO).sort());
});
