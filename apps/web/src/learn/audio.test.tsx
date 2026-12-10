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

it('запись микрофона держит тишину: новые намерения отменяются, после записи звук снова играет', async () => {
  wordPlayer.hold(true);
  expect(await wordPlayer.play('k', data)).toBe('cancelled');
  wordPlayer.hold(false);
  expect(await wordPlayer.play('k', data)).toBe('played');
});

it('остановили, пока браузер начинал играть, — звук замолкает, а не отмечается играющим', async () => {
  let resolve: () => void = () => {};
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => new Promise<void>((r) => { resolve = r; }));
  const playing = wordPlayer.play('k', data);
  wordPlayer.stop();
  resolve();
  expect(await playing).toBe('cancelled');
  expect(wordPlayer.current()).toBeUndefined();
});

it('прежнюю попытку вытеснило новое нажатие (AbortError) — отмена, а не плохой файл; новый звук играет', async () => {
  let reject: (error: unknown) => void = () => {};
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementationOnce(() => new Promise<void>((_r, j) => { reject = j; }));
  const first = wordPlayer.play('autoplay', data);
  const second = wordPlayer.play('tapped', data);
  reject(new DOMException('interrupted by a new load request', 'AbortError'));
  expect(await first).toBe('cancelled');
  expect(await second).toBe('played');
  expect(wordPlayer.current()).toBe('tapped');
});

it('раннее проигрывание завершилось позже нового — новое не останавливается', async () => {
  const pending: (() => void)[] = [];
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockImplementation(() => new Promise<void>((r) => { pending.push(r); }));
  const pause = vi.mocked(HTMLMediaElement.prototype.pause);
  const first = wordPlayer.play('first', data);
  const second = wordPlayer.play('second', data);
  pending[1]!();
  expect(await second).toBe('played');
  pause.mockClear();
  pending[0]!();
  expect(await first).toBe('cancelled');
  expect(pause).not.toHaveBeenCalled();
  expect(wordPlayer.current()).toBe('second');
});
