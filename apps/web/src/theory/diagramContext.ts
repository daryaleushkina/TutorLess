import { createContext } from 'react';
import type { Locale } from '../i18n/locale';
import type { Diagram } from './diagramTree';

/** Схема, открытая во весь экран: уже разобранное дерево, описание для диктора, подпись и язык статьи. */
export interface DiagramView { diagram: Diagram; alt: string; caption: string | undefined; language: Locale }

/**
 * Открыть схему во весь экран; undefined — экран просмотра не умеет (схема вне страницы теории). Кнопка, которой
 * открыли, получает фокус обратно после закрытия.
 */
export const OpenDiagramContext = createContext<((view: DiagramView, opener: HTMLElement) => void) | undefined>(undefined);
