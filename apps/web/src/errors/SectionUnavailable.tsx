import { useMatch, useRouter, useRouterState, type ErrorComponentProps } from '@tanstack/react-router';
import { FullScreenStatus } from '../components/FullScreenStatus';
import { StatusScreen } from '../components/StatusScreen';
import { OfflineIcon } from '../components/icons';
import { useI18n } from '../i18n/i18n';
import { ScreenChunkError, SectionLoadError } from '../sections';
// Общие стили разделов приходят с первым экраном: после обрыва достаточно повторить загрузку JS.
import styles from '../screens/screens.module.css';
import { Crashed } from './ErrorBoundary';

/** Ошибка загрузки пакета не выгружает уже открытый мини-апп и его кэш. */
export function SectionUnavailable({ error }: ErrorComponentProps) {
  const { t } = useI18n();
  const router = useRouter();
  const inTabs = useMatch({ from: '/app/tabs', shouldThrow: false });
  // Повтор без перезагрузки — новая загрузка маршрута: пока она идёт, на кнопке «Загружаем…» (#110), как у запросов.
  const loading = useRouterState({ select: (state) => state.isLoading });
  if (!(error instanceof SectionLoadError)) return <Crashed />;
  const Status = inTabs ? StatusScreen : FullScreenStatus;
  // Пакет разделов повторяется новым адресом (sections.ts). Кусок экрана — тем же адресом Vite, а браузер (WebKit) помнит
  // отказ import(): при сети повтор — перезагрузка (данные на устройстве, вход восстановится); без сети — только новая
  // попытка, перезагрузка выгрузила бы приложение.
  const retry = () => { if (error instanceof ScreenChunkError && navigator.onLine) location.reload(); else void router.invalidate(); };
  return <div className={styles.screen}><Status live icon={<OfflineIcon />} title={t.home.offlineTitle}
    retry={{ retrying: loading, onRetry: retry }} /></div>;
}
