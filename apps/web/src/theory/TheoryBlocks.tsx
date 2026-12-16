import type { LocalizedText, Question, TheoryBlock } from '@greprep/api-client';
import { useEffect, useId, useRef, useState } from 'react';
import { AlertIcon } from '../components/icons';
import { dictionaries } from '../i18n/dict';
import { I18nProvider, useI18n } from '../i18n/i18n';
import type { Locale } from '../i18n/locale';
import { TrainingSecondaryAction } from '../training/Action';
import { answerFormat, draftAnswer } from '../training/answerFormats';
import { Explanation, Options, QuestionPrompt, RichText, Verdict } from '../training/QuestionContent';
import training from '../training/Training.module.css';
import { DiagramFigure } from './Diagram';
import styles from './Theory.module.css';
import { useOverflow } from './useOverflow';

/**
 * Блок статьи по виду (TheoryBlock.kind). Вид в договоре — открытая строка: незнакомый (из более новой версии сервера)
 * пропускается, статья остаётся. Блок без полей своего вида и мини-проверка вида, которого клиент не умеет, тоже не
 * рисуются.
 */
export function TheoryBlockView({ block, language }: { block: TheoryBlock; language: Locale }) {
  const text = dictionaries[language].theory;
  switch (block.kind) {
    case 'text': return block.text ? <p className={styles.text}><RichText text={block.text[language]} language={language} /></p> : null;
    case 'steps': return block.items ? <ol className={styles.steps} role="list">{block.items.map((item, index) =>
      <li key={index}><RichText text={item[language]} language={language} /></li>)}</ol> : null;
    case 'traps': return block.items ? <Traps items={block.items} language={language} /> : null;
    case 'table': return block.head && block.rows ? <Table head={block.head} rows={block.rows} language={language} /> : null;
    case 'example': return block.prompt && block.solution ? <Example prompt={block.prompt} solution={block.solution[language]} label={text.example} language={language} /> : null;
    case 'diagram': return block.svg && block.alt ? <DiagramFigure svg={block.svg} alt={block.alt[language]} caption={block.caption?.[language]} language={language} /> : null;
    case 'check': return block.question && answerFormat(block.question) ? <TheoryCheck question={block.question} language={language} /> : null;
    default: return null;
  }
}

/*
 * Ловушки, примеры и проверки повторяются в каждом разделе под одним именем — это группы, а не области страницы:
 * <section> с именем стал бы ориентиром, и диктор показал бы в списке ориентиров десяток одинаковых «Пример».
 */
function Traps({ items, language }: { items: LocalizedText[]; language: Locale }) {
  const headingId = useId();
  return <div role="group" className={styles.traps} aria-labelledby={headingId}>
    <h3 id={headingId}>{dictionaries[language].theory.traps}</h3>
    <ul role="list">{items.map((item, index) => <li key={index}><AlertIcon /><span><RichText text={item[language]} language={language} /></span></li>)}</ul>
  </div>;
}

function Example({ prompt, solution, label, language }: { prompt: string; solution: string; label: string; language: Locale }) {
  const labelId = useId();
  return <div role="group" className={styles.example} aria-labelledby={labelId}>
    <p id={labelId} className={styles.exampleLabel}>{label}</p>
    <p className={styles.examplePrompt} lang="en"><RichText text={prompt} language="en" /></p>
    <p className={styles.exampleSolution}><RichText text={solution} language={language} /></p>
  </div>;
}

/** Ячейка короче (по записи, с разметкой формул) — таблица остаётся сеткой и на телефоне, как у Android: числа, короткие слова. */
const SHORT_CELL = 14;

/**
 * Шпаргалка: настоящая таблица (диктор читает заголовки столбцов и строк). Первый столбец — заголовок строки, как
 * слово-сигнал в макете R18. Таблица из трёх и больше столбцов с длинными ячейками на узкой колонке складывается в
 * карточки строк «подпись столбца — значение» (Theory.module.css, `data-fold`), как у Android и Apple: в сетке такие
 * столбцы сжимаются до слова в строке. Подпись — элементом (в шапках бывают формулы), диктору она не нужна: столбец он
 * называет по шапке. Роли таблицы прописаны явно — при `display: block` браузер иначе забыл бы, что
 * это таблица. Что и так не помещается, листается по горизонтали в своей рамке, и тогда рамка — область с подписью и
 * местом в табуляции (клавиатура листает стрелками).
 */
function Table({ head, rows, language }: { head: LocalizedText[]; rows: NonNullable<TheoryBlock['rows']>; language: Locale }) {
  const [frame, overflow] = useOverflow<HTMLDivElement>();
  const fold = head.length >= 3 && rows.some((row) => row.cells.some((cell) => cell[language].length > SHORT_CELL));
  return <div ref={frame} className={styles.tableFrame} tabIndex={overflow ? 0 : undefined} role={overflow ? 'region' : undefined}
    aria-label={overflow ? dictionaries[language].theory.tableScroll : undefined}>
    <table className={styles.table} role="table" data-fold={fold || undefined}>
      <thead role="rowgroup"><tr role="row">{head.map((cell, index) => <th key={index} scope="col" role="columnheader"><RichText text={cell[language]} language={language} /></th>)}</tr></thead>
      <tbody role="rowgroup">{rows.map((row, index) => <tr key={index} role="row">{row.cells.map((cell, column) => column === 0
        ? <th key={column} scope="row" role="rowheader"><RichText text={cell[language]} language={language} /></th>
        : <td key={column} role="cell">{fold && head[column] && <span className={styles.cellLabel} aria-hidden="true"><RichText text={head[column][language]} language={language} /></span>}
          <RichText text={cell[language]} language={language} /></td>)}</tr>)}</tbody>
    </table>
  </div>;
}

/**
 * Мини-проверка: задание в том же виде, что в тренировке, — те же варианты, поле числа, вердикт и разбор с «Почему не».
 * Ответ проверяется на устройстве (тем же gradeTrainingAnswer: дробь — по значению), никуда не отправляется и в
 * статистику не идёт. Главная кнопка экрана — «Потренировать», поэтому «Проверить» здесь вторая. Обвязка (подсказка,
 * подписи вариантов и поля, вердикт) — на языке статьи, как всё вокруг: язык интерфейса может быть другим.
 */
function TheoryCheck({ question, language }: { question: Question; language: Locale }) {
  return <I18nProvider locale={language}><CheckBody question={question} /></I18nProvider>;
}

function CheckBody({ question }: { question: Question }) {
  const { t, locale } = useI18n();
  const format = answerFormat(question)!;
  const headingId = useId();
  const verdict = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState<string[]>([]);
  // Сколько раз упёрлись в лимит выбора SE: живая область объявляет изменение текста, поэтому каждый упор меняет его.
  const [limits, setLimits] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const answer = draftAnswer(question, selection);
  const complete = format.isComplete(question, answer);
  const reveal = () => { if (complete) setRevealed(true); };
  // Кнопка «Проверить» исчезает — фокус не теряется, а переходит на вердикт (с него диктор и продолжит).
  useEffect(() => { if (revealed) verdict.current?.focus(); }, [revealed]);
  const select = (id: string) => {
    // Третий ответ в Sentence Equivalence не выбирается: подсказка «выберите два» объявляется (как в тренировке).
    const next = format.select(question, selection, id);
    if (next.limit) setLimits((count) => count + 1);
    setSelection(next.value);
  };
  return <div role="group" className={styles.check} aria-labelledby={headingId}>
    <div className={styles.checkHead}><h3 id={headingId}>{t.theory.check}</h3><p className={training.note}>{t.theory.checkNote}</p></div>
    <div className={training.question} data-revealed={revealed}>
      {revealed ? <div ref={verdict} tabIndex={-1} className={styles.verdict}><Verdict question={question} answer={answer} language={locale} saved={false} /></div>
        : <p className={training.note}>{format.instruction(question, t.training)}</p>}
      {/* Постоянная живая область: роль, добавленная к уже показанной подсказке, диктором не объявляется. */}
      {!revealed && <p role="status" className="visually-hidden">{limits ? format.instruction(question, t.training) + '\u00a0'.repeat(limits % 2) : ''}</p>}
      <QuestionPrompt question={question} selection={revealed ? question.answer : selection} revealed={revealed} />
      <Options question={question} selection={selection} revealed={revealed} onSelect={select}
        onChange={setSelection} onSubmit={reveal} />
    </div>
    {revealed ? <Explanation question={question} chosen={selection} language={locale} heading="h4" />
      : <div className={styles.checkAction}><TrainingSecondaryAction text={t.training.question_check} disabled={!complete} onClick={reveal} /></div>}
  </div>;
}
