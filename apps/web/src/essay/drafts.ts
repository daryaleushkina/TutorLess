// Черновик эссе на устройстве (X9): текст пишется сюда сразу после набора, на сервер — с паузой (как эссе пробника).
// Сервер оставляет самый поздний текст по savedAt, поэтому черновик хранит своё время правки и признак «дошло».
// Хранилище — localStorage: один небольшой объект, без очереди. Владелец — как у тренировок: выход и другой аккаунт
// стирают черновики (bindTrainingSession), а чтение и запись сверяют владельца.
import { z } from 'zod';
import { reportError } from '../errors/report';
import { MAX_BODY } from './rules';

export const DRAFTS_KEY = 'greprep.essays';
/** Незаконченных эссе больше не бывает; старые черновики уходят первыми. */
const KEEP = 10;

const draftSchema = z.object({ body: z.string().max(MAX_BODY), savedAt: z.iso.datetime(), sent: z.boolean() });
const stateSchema = z.object({ owner: z.string().nullable(), drafts: z.record(z.string(), draftSchema) });
export type Draft = z.infer<typeof draftSchema>;
type State = z.infer<typeof stateSchema>;

export class EssayDrafts {
  constructor(private storage: () => Storage = () => localStorage, private report: (error: unknown) => void = reportError) {}

  private read(): State {
    try {
      const raw = this.storage().getItem(DRAFTS_KEY);
      const parsed = stateSchema.safeParse(raw === null ? undefined : JSON.parse(raw));
      if (parsed.success || raw === null) return parsed.data ?? { owner: null, drafts: {} };
      this.report(new Error('essay drafts unreadable'));
    } catch (error) {
      this.report(error);
    }
    return { owner: null, drafts: {} };
  }

  /** false — устройство не записало (место кончилось, данные сайта запрещены): текст тогда только на сервере. */
  private write(state: State): boolean {
    try {
      this.storage().setItem(DRAFTS_KEY, JSON.stringify(state));
      return true;
    } catch (error) {
      this.report(error);
      return false;
    }
  }

  get(owner: string, id: string): Draft | undefined {
    const state = this.read();
    return state.owner === owner ? state.drafts[id] : undefined;
  }

  save(owner: string, id: string, draft: Draft): boolean {
    const state = this.read();
    const drafts = state.owner === owner ? { ...state.drafts, [id]: draft } : { [id]: draft };
    // Переполнение — сначала уходят отправленные (они есть на сервере), из оставшихся — самые старые.
    const kept = Object.entries(drafts).sort(([, a], [, b]) => Number(a.sent) - Number(b.sent) || b.savedAt.localeCompare(a.savedAt)).slice(0, KEEP);
    return this.write({ owner, drafts: Object.fromEntries(kept) });
  }

  /** Сервер принял текст с этим временем; новее набранный за это время черновик так и остаётся неотправленным. */
  sent(owner: string, id: string, savedAt: string): void {
    const draft = this.get(owner, id);
    if (draft?.savedAt === savedAt) this.save(owner, id, { ...draft, sent: true });
  }

  remove(owner: string, id: string): void {
    const state = this.read();
    if (state.owner !== owner || !state.drafts[id]) return;
    const { [id]: _removed, ...drafts } = state.drafts;
    this.write({ owner, drafts });
  }

  // Связь со входом — тот же договор, что у хранилищ тренировок и пробников (training/session.ts).
  setUnauthorizedHandler(): void {}
  pause(): void {}
  signedIn(userId: string): Promise<void> {
    if (this.read().owner !== userId) this.write({ owner: userId, drafts: {} });
    return Promise.resolve();
  }
  signOut(): Promise<void> {
    this.write({ owner: null, drafts: {} });
    return Promise.resolve();
  }
}

export const essayDrafts = new EssayDrafts();
