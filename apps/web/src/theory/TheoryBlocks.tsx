import type { LocalizedText, Question, TheoryBlock } from '@greprep/api-client';
import { useId, useState } from 'react';
import { AlertIcon } from '../components/icons';
import { dictionaries } from '../i18n/dict';
import { useI18n } from '../i18n/i18n';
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
    case 'example': return block.prompt && block.solution ? <section className={styles.example} aria-label={text.example}>
      <p className={styles.exampleLabel} aria-hidden="true">{text.example}</p>
      <p className={styles.examplePrompt} lang="en"><RichText text={block.prompt} language="en" /></p>
      <p className={styles.exampleSolution}><RichText text={block.solution[language]} language={language} /></p>
    </section> : null;
    case 'diagram': return block.svg && block.alt ? <DiagramFigure svg={block.svg} alt={block.alt[language]} caption={block.caption?.[language]} language={language} /> : null;
    case 'check': return block.question && answerFormat(block.question) ? <TheoryCheck question={block.question} language={language} /> : null;
    default: return null;
  }
}

function Traps({ items, language }: { items: LocalizedText[]; language: Locale }) {
  const headingId = useId();
  return <section className={styles.traps} aria-labelledby={headingId}>
    <h3 id={headingId}>{dictionaries[language].theory.traps}</h3>
    <ul role="list">{items.map((item, index) => <li key={index}><AlertIcon /><span><RichText text={item[language]} language={language} /></span></li>)}</ul>
  </section>;
}

/**
 * Шпаргалка: настоящая таблица (диктор читает заголовки столбцов и строк). Первый столбец — заголовок строки, как
 * слово-сигнал в макете R18. Узкий экран не сжимает ячейки до нечитаемого: таблица листается по горизонтали в
 * своей рамке, и тогда рамка — область с подписью и местом в табуляции (клавиатура листает стрелками).
 */
function Table({ head, rows, language }: { head: LocalizedText[]; rows: NonNullable<TheoryBlock['rows']>; language: Locale }) {
  const [frame, overflow] = useOverflow<HTMLDivElement>();
  return <div ref={frame} className={styles.tableFrame} tabIndex={overflow ? 0 : undefined} role={overflow ? 'region' : undefined}
    aria-label={overflow ? dictionaries[language].theory.tableScroll : undefined}>
    <table className={styles.table}>
      <thead><tr>{head.map((cell, index) => <th key={index} scope="col"><RichText text={cell[language]} language={language} /></th>)}</tr></thead>
      <tbody>{rows.map((row, index) => <tr key={index}>{row.cells.map((cell, column) => column === 0
        ? <th key={column} scope="row"><RichText text={cell[language]} language={language} /></th>
        : <td key={column}><RichText text={cell[language]} language={language} /></td>)}</tr>)}</tbody>
    </table>
  </div>;
}

/**
 * Мини-проверка: задание в том же виде, что в тренировке, — те же варианты, поле числа, вердикт и разбор с «Почему не».
 * Ответ проверяется на устройстве (тем же gradeTrainingAnswer: дробь — по значению), никуда не отправляется и в
 * статистику не идёт. Главная кнопка экрана — «Потренировать», поэтому «Проверить» здесь вторая.
 */
function TheoryCheck({ question, language }: { question: Question; language: Locale }) {
  const { t } = useI18n();
  const text = dictionaries[language];
  const format = answerFormat(question)!;
  const headingId = useId();
  const [selection, setSelection] = useState<string[]>([]);
  const [revealed, setRevealed] = useState(false);
  const answer = draftAnswer(question, selection);
  const complete = format.isComplete(question, answer);
  const reveal = () => { if (complete) setRevealed(true); };
  return <section className={styles.check} aria-labelledby={headingId}>
    <div className={styles.checkHead}><h3 id={headingId}>{text.theory.check}</h3><p className={training.note}>{text.theory.checkNote}</p></div>
    <div className={training.question} data-revealed={revealed}>
      {revealed ? <Verdict question={question} answer={answer} language={language} />
        : <p className={training.note}>{format.instruction(question, t.training)}</p>}
      <QuestionPrompt question={question} selection={revealed ? question.answer : selection} revealed={revealed} />
      <Options question={question} selection={selection} revealed={revealed} onSelect={(id) => setSelection((value) => format.select(question, value, id).value)}
        onChange={setSelection} onSubmit={reveal} />
    </div>
    {revealed ? <Explanation question={question} chosen={selection} language={language} heading="h4" />
      : <div className={styles.checkAction}><TrainingSecondaryAction text={t.training.question_check} disabled={!complete} onClick={reveal} /></div>}
  </section>;
}
