import { expect, test } from 'vitest';
import { page } from 'vitest/browser';
import { render } from 'vitest-browser-react';
import mathExamples from '../../../../api/conformance/math.json';
import { TextWithMath } from './Formula';

test('формула: чтение экрана слышит слова, глаз видит дробь в два этажа и корень над выражением (#23)', async () => {
  await render(<p data-testid="text"><TextWithMath text={'If \\(\\frac{x+1}{2} = \\sqrt{x^2-4}\\), what is \\(x\\)?'} lang="en" /></p>);
  const formula = page.getByRole('math', { name: 'fraction, numerator x plus 1, denominator 2, end fraction, equals square root of x squared minus 4, end root' });
  await expect.element(formula).toBeVisible();
  await expect.element(page.getByRole('math', { name: 'x', exact: true })).toBeVisible();
  const root = formula.element();
  const [numerator, denominator] = [...root.querySelectorAll('[class*="fracNum"], [class*="fracDen"]')].map((part) => part.getBoundingClientRect());
  expect(numerator!.bottom).toBeLessThanOrEqual(denominator!.top + 1);
  expect(Math.abs((numerator!.left + numerator!.right) / 2 - (denominator!.left + denominator!.right) / 2)).toBeLessThan(1);
  const radicand = root.querySelector('[class*="radicand"]')!;
  expect(getComputedStyle(radicand).borderTopStyle).toBe('solid');
  expect(root.querySelector('svg')!.getBoundingClientRect().height).toBeGreaterThanOrEqual(radicand.getBoundingClientRect().height - 1);
  const variable = [...root.querySelectorAll('span')].find((span) => span.textContent === 'x' && span.children.length === 0)!;
  expect(getComputedStyle(variable).fontStyle).toBe('italic');
  expect(page.getByTestId('text').element().textContent).toContain('what is');
});

test('русский разбор озвучивает формулу по-русски', async () => {
  await render(<p><TextWithMath text={'Корень: \\(\\sqrt[3]{8} = 2\\).'} lang="ru" /></p>);
  await expect.element(page.getByRole('math', { name: 'кубический корень из 8 равно 2' })).toBeVisible();
});

test('битая разметка видна как есть, а не пропадает', async () => {
  await render(<p data-testid="broken"><TextWithMath text={'If \\(x > 1, then'} lang="en" /></p>);
  await expect.element(page.getByTestId('broken')).toHaveTextContent('If \\(x > 1, then');
  expect(page.getByRole('math').elements()).toHaveLength(0);
});

test('длинная формула на узком экране переносится после знака, а не вылезает и не рвёт дробь', async () => {
  await render(<p data-testid="narrow" style={{ width: 90 }}><TextWithMath text={'\\(\\frac{a+b}{2} + \\frac{c+d}{3} + \\frac{e+f}{4} = 10\\)'} lang="en" /></p>);
  const box = page.getByTestId('narrow').element().getBoundingClientRect();
  const fractions = [...page.getByTestId('narrow').element().querySelectorAll('[class*="frac_"], [class*="_frac"]')].filter((el) => !/Num|Den/.test(el.className));
  expect(fractions.length).toBe(3);
  for (const fraction of fractions) expect(fraction.getBoundingClientRect().right).toBeLessThanOrEqual(box.right + 0.5);
  expect(new Set(fractions.map((fraction) => Math.round(fraction.getBoundingClientRect().top))).size).toBeGreaterThan(1);
});

const examples: { name: string; source: string; speech: { en: string } }[] = mathExamples.formulas;

test.each(examples)('пример $name рисуется и озвучивается', async (c) => {
  await render(<p><TextWithMath text={`\\(${c.source}\\)`} lang="en" /></p>);
  const formula = page.getByRole('math', { name: c.speech.en, exact: true });
  await expect.element(formula).toBeVisible();
  expect(formula.element().textContent).not.toContain('\\');
});

test('в строке текста черта дроби на уровне знака «=», корень стоит на той же базовой линии, что и текст', async () => {
  await render(<p data-testid="line" style={{ width: 600, fontSize: 20 }}>If <TextWithMath text={'\\(\\frac{x+1}{2} = \\sqrt{x^2-4}\\)'} lang="en" /> and so on</p>);
  const root = page.getByTestId('line').element();
  const equals = [...root.querySelectorAll('span')].find((span) => span.textContent === '=')!.getBoundingClientRect();
  const numerator = root.querySelector('[class*="fracNum"]')!.getBoundingClientRect();
  const radicand = root.querySelector('[class*="radicand"]')!.getBoundingClientRect();
  const sign = (equals.top + equals.bottom) / 2;
  expect(Math.abs(numerator.bottom - sign)).toBeLessThan(6);
  const text = document.createRange();
  text.selectNodeContents(root.firstChild!);
  const word = text.getBoundingClientRect();
  expect(Math.abs(radicand.bottom - word.bottom)).toBeLessThan(6);
});

test('короткая формула переезжает на строку целиком, а рвётся, только если не помещается и там', async () => {
  // Поведение изменено после ревью: запрет переноса по числу знаков выводил «m+m+m+m» за узкую ячейку величины QC.
  await render(<div>
    <p>If <TextWithMath text={'\\(AB = 1\\) and \\(\\frac{a+b}{2} + \\frac{c+d}{3} = 10\\)'} lang="en" /></p>
    <p data-testid="cell" style={{ width: 136, fontSize: 32 }}><TextWithMath text={'\\(m+m+m+m\\)'} lang="en" /></p>
  </div>);
  expect(getComputedStyle(page.getByRole('math', { name: 'A B equals 1' }).element()).display).toBe('inline-block');
  expect(getComputedStyle(page.getByRole('math', { name: /^fraction, numerator a plus b/ }).element()).display).toBe('inline');
  const cell = page.getByTestId('cell').element().getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(page.getByRole('math', { name: 'm plus m plus m plus m' }).element());
  for (const rect of range.getClientRects()) expect(rect.right).toBeLessThanOrEqual(cell.right + 0.5);
});

test('дробь в показателе не сплющивается: числитель над чертой, знаменатель под ней', async () => {
  await render(<p style={{ fontSize: 20 }}><TextWithMath text={'\\(x^{\\frac{1}{2}}\\)'} lang="en" /></p>);
  const root = page.getByRole('math', { name: 'x to the power of 1 over 2, end power' }).element();
  const numerator = root.querySelector('[class*="fracNum"]')!.getBoundingClientRect();
  const denominator = root.querySelector('[class*="fracDen"]')!.getBoundingClientRect();
  expect(numerator.height).toBeGreaterThan(6);
  expect(denominator.height).toBeGreaterThan(6);
  expect(numerator.bottom).toBeLessThanOrEqual(denominator.top + 1);
});

test('длинная дробь и длинный корень на узком экране переносятся внутри, а не вылезают', async () => {
  await render(<p data-testid="box" style={{ width: 300, fontSize: 20 }}><TextWithMath text={'\\(\\frac{a+b+c+d+e+f+g+h+i+j+k+l+m+n}{2}\\) and \\(\\sqrt{a+b+c+d+e+f+g+h+i+j+k+l+m+n}\\)'} lang="en" /></p>);
  const box = page.getByTestId('box').element().getBoundingClientRect();
  for (const formula of page.getByRole('math').elements()) {
    const range = document.createRange();
    range.selectNodeContents(formula);
    for (const rect of range.getClientRects()) expect(rect.right).toBeLessThanOrEqual(box.right + 0.5);
  }
});

test('степень степени видна со скобками: (x²)³, а не x²³', async () => {
  await render(<p><TextWithMath text={'\\({x^2}^3\\)'} lang="en" /></p>);
  expect(page.getByRole('math', { name: '(x squared) cubed' }).element().textContent).toBe('(x2)3');
});

test('показатель корня не отрывается от знака при переносе', async () => {
  await render(<p data-testid="box" style={{ width: 200, fontSize: 20 }}>Root: <TextWithMath text={'\\(\\sqrt[3]{a+b+c+d+e+f+g+h+i}\\)'} lang="en" /></p>);
  const root = page.getByRole('math').element();
  const index = root.querySelector('[class*="rootIndex"]')!.getBoundingClientRect();
  const sign = root.querySelector('svg')!.getBoundingClientRect();
  expect(index.bottom).toBeGreaterThan(sign.top);
  expect(index.top).toBeLessThan(sign.bottom);
});

test('модуль и черта охватывают дробь целиком', async () => {
  await render(<p style={{ fontSize: 20 }}><TextWithMath text={'\\(|\\frac{x+1}{2}|\\) and \\(\\overline{\\frac{x+1}{2}}\\)'} lang="en" /></p>);
  const [abs, over] = page.getByRole('math').elements();
  const absBox = abs!.querySelector('[class*="abs"]')!.getBoundingClientRect();
  const absFrac = abs!.querySelector('[class*="frac_"], [class*="_frac"]')!.getBoundingClientRect();
  expect(absBox.top).toBeLessThanOrEqual(absFrac.top + 1);
  expect(absBox.bottom).toBeGreaterThanOrEqual(absFrac.bottom - 1);
  const overBox = over!.querySelector('[class*="over"]')!.getBoundingClientRect();
  const overFrac = over!.querySelector('[class*="frac_"], [class*="_frac"]')!.getBoundingClientRect();
  expect(overBox.top).toBeLessThanOrEqual(overFrac.top + 1);
});

test('черта дроби во всю ширину, когда знаменатель шире числителя', async () => {
  await render(<p style={{ fontSize: 20 }}><TextWithMath text={'\\(\\frac{1}{x+1}\\)'} lang="en" /></p>);
  const root = page.getByRole('math').element();
  const numerator = root.querySelector('[class*="fracNum"]')!.getBoundingClientRect();
  const denominator = root.querySelector('[class*="fracDen"]')!.getBoundingClientRect();
  expect(numerator.width).toBeGreaterThanOrEqual(denominator.width - 1);
});

test('длинное содержимое модуля переносится внутри рамки', async () => {
  await render(<p data-testid="box" style={{ width: 300, fontSize: 20 }}><TextWithMath text={'\\(|a+b+c+d+e+f+g+h+i+j+k+l+m+n|\\)'} lang="en" /></p>);
  const box = page.getByTestId('box').element().getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(page.getByRole('math').element());
  for (const rect of range.getClientRects()) expect(rect.right).toBeLessThanOrEqual(box.right + 0.5);
});

test('основание не отрывается от показателей при переносе', async () => {
  await render(<p data-testid="box" style={{ width: 136, fontSize: 24 }}><TextWithMath text={'\\(x+y+z+a_1^2\\)'} lang="en" /></p>);
  const scripted = page.getByRole('math').element().querySelector('[class*="scripted"]')!;
  // На одной строке показатели стоят сразу справа от основания; после переноса они ушли бы в начало новой строки.
  const base = scripted.querySelector('[class*="_id"]')!.getBoundingClientRect();
  const scripts = scripted.querySelector('[class*="scripts"]')!.getBoundingClientRect();
  expect(scripts.left).toBeGreaterThanOrEqual(base.right - 1);
  expect(scripts.top).toBeLessThan(base.bottom);
});

test('составное основание степени переносится внутри скобок и не вылезает из узкой ячейки', async () => {
  await render(<p data-testid="cell" style={{ width: 136, fontSize: 22 }}><TextWithMath text={'\\({m+m+m+m}^2\\)'} lang="en" /></p>);
  const cell = page.getByTestId('cell').element().getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(page.getByRole('math').element());
  for (const rect of range.getClientRects()) expect(rect.right).toBeLessThanOrEqual(cell.right + 0.5);
  expect(page.getByRole('math').element().textContent).toBe('(m+m+m+m)2');
});

test('пара индексов: степень над базовой линией основания, индекс под ней', async () => {
  await render(<p style={{ fontSize: 24 }}><TextWithMath text={'\\(x_1^2\\)'} lang="en" /></p>);
  const root = page.getByRole('math').element();
  const base = root.querySelector('[class*="_id"]')!.getBoundingClientRect();
  const [sup, sub] = [...root.querySelectorAll('[class*="scripts"] > span')].map((span) => span.getBoundingClientRect());
  const middle = (base.top + base.bottom) / 2;
  expect((sup!.top + sup!.bottom) / 2).toBeLessThan(middle);
  expect((sub!.top + sub!.bottom) / 2).toBeGreaterThan(middle);
  expect(sup!.bottom).toBeLessThanOrEqual(sub!.top + 1);
});

test('длинное число в узкой ячейке при крупном тексте не вылезает за край', async () => {
  await render(<p data-testid="cell" style={{ width: 136, fontSize: 32 }}><TextWithMath text={'\\(\\sqrt{1,000,000,000}\\)'} lang="en" /></p>);
  const cell = page.getByTestId('cell').element().getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(page.getByRole('math').element());
  for (const rect of range.getClientRects()) expect(rect.right).toBeLessThanOrEqual(cell.right + 0.5);
});

test('длинное основание со степенью в узкой ячейке не вылезает за край', async () => {
  await render(<p data-testid="cell" style={{ width: 136, fontSize: 22 }}><TextWithMath text={'\\(1,000,000,000^2\\)'} lang="en" /></p>);
  const cell = page.getByTestId('cell').element().getBoundingClientRect();
  const range = document.createRange();
  range.selectNodeContents(page.getByRole('math').element());
  for (const rect of range.getClientRects()) expect(rect.right).toBeLessThanOrEqual(cell.right + 0.5);
});

test('дробный показатель целиком над серединой основания', async () => {
  await render(<p style={{ fontSize: 24 }}><TextWithMath text={'\\(27^{\\frac{2}{3}}\\)'} lang="en" /></p>);
  const root = page.getByRole('math').element();
  const base = [...root.querySelectorAll('[class*="scripted"]')][0]!.firstChild as Text;
  const range = document.createRange();
  range.selectNodeContents(base);
  const digits = range.getBoundingClientRect();
  const denominator = root.querySelector('[class*="fracDen"]')!.getBoundingClientRect();
  expect(denominator.bottom).toBeLessThanOrEqual((digits.top + digits.bottom) / 2 + 1);
});

test('показатель не рвётся внутри при переносе', async () => {
  await render(<p data-testid="cell" style={{ width: 136, fontSize: 32 }}><TextWithMath text={'\\(2^{(n+1)(n+2)}\\)'} lang="en" /></p>);
  const sup = page.getByRole('math').element().querySelector('[class*="sup"]')!;
  const range = document.createRange();
  range.selectNodeContents(sup);
  expect(new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size).toBe(1);
});

// Высокое основание степени и растягивающиеся скобки (#54): степень ставится от верха основания, а не от строки;
// скобки вокруг дроби — во всю её высоту, как знак корня.
const textBox = (element: Element) => {
  const range = document.createRange();
  range.selectNodeContents(element);
  return range.getBoundingClientRect();
};

test('скобки вокруг дроби во всю её высоту, степень — над скобкой, а не на ней', async () => {
  await render(<p style={{ fontSize: 24 }}><TextWithMath text={'\\(\\left(\\frac{1}{2}\\right)^3 + \\left[\\frac{a}{b}\\right]\\)'} lang="en" /></p>);
  const root = page.getByRole('math').element();
  const fractions = [...root.querySelectorAll('[class*="fracNum"]')].map((numerator) => numerator.parentElement!.getBoundingClientRect());
  const brackets = [...root.querySelectorAll('svg[data-bracket]')];
  expect(brackets.map((bracket) => bracket.getAttribute('data-bracket'))).toEqual(['(', ')', '[', ']']);
  brackets.forEach((bracket, index) => {
    const box = bracket.getBoundingClientRect();
    const fraction = fractions[Math.floor(index / 2)]!;
    expect(box.top).toBeLessThanOrEqual(fraction.top + 1);
    expect(box.bottom).toBeGreaterThanOrEqual(fraction.bottom - 1);
  });
  const power = textBox(root.querySelector('[class*="sup"]')!);
  const closing = brackets[1]!.getBoundingClientRect();
  expect(power.left).toBeGreaterThanOrEqual(closing.right - 1);
  // Степень выступает над скобкой и не опускается ниже черты дроби.
  expect(power.top).toBeLessThan(closing.top);
  expect(power.bottom).toBeLessThan((closing.top + closing.bottom) / 2);
});

test('степень над дробью и над корнем — от верха основания, выше внутренней степени', async () => {
  await render(<p style={{ fontSize: 32 }}><TextWithMath text={'\\(\\frac{1}{2}^3 = \\sqrt{x^2}^3\\)'} lang="en" /></p>);
  const root = page.getByRole('math').element();
  const fraction = root.querySelector('[class*="fracNum"]')!.parentElement!.getBoundingClientRect();
  const [overFraction, inner, overRoot] = [...root.querySelectorAll('[class*="sup"]')].map(textBox);
  expect(overFraction!.top).toBeLessThan(fraction.top);
  expect(overRoot!.top).toBeLessThan(inner!.top - 2);
  const vinculum = root.querySelector('[class*="radicand"]')!.getBoundingClientRect().top;
  expect(overRoot!.top).toBeLessThan(vinculum);
});

test('скобки без дроби — обычные знаки шрифта', async () => {
  await render(<p style={{ fontSize: 24 }}><TextWithMath text={'\\((x+1)^2 - [y]\\)'} lang="en" /></p>);
  const root = page.getByRole('math').element();
  expect(root.querySelectorAll('svg[data-bracket]')).toHaveLength(0);
  expect(root.textContent).toBe('(x+1)2−[y]');
});

test('дробный показатель над скобками и корнем целиком над серединой строчных', async () => {
  await render(<p style={{ fontSize: 24 }}><TextWithMath text={'\\(\\left(\\frac{8}{27}\\right)^{\\frac{2}{3}} = \\sqrt{x}^{\\frac{1}{2}}\\)'} lang="en" /></p>);
  const root = page.getByRole('math').element();
  const equals = textBox([...root.querySelectorAll('span')].find((span) => span.textContent === '=')!);
  const middle = (equals.top + equals.bottom) / 2;
  const denominators = [...root.querySelectorAll('[class*="sup"] [class*="fracDen"]')].map((denominator) => denominator.getBoundingClientRect());
  expect(denominators).toHaveLength(2);
  // Как у 27^{2/3}: знаменатель показателя не опускается к базовой линии, иначе «(8/27)^{2/3}» читается произведением.
  for (const denominator of denominators) expect(denominator.bottom).toBeLessThanOrEqual(middle + 1);
});

test('полуоткрытые промежутки: скобки разного вида не спариваются через середину', async () => {
  // «(» первого промежутка не пара «)» второго: между ними «]» и «[». Растянутая пара охватила бы оба промежутка.
  await render(<p style={{ fontSize: 24 }}><TextWithMath text={'\\((\\frac{1}{2}, 1] \\text{ or } [2, 3)\\)'} lang="en" /></p>);
  const root = page.getByRole('math').element();
  expect(root.querySelectorAll('svg[data-bracket]')).toHaveLength(0);
  expect(root.textContent).toContain('(');
});

test('индекс со степенью у высокого основания: степень от верха основания, как на Android и Apple (#63)', async () => {
  await render(<p style={{ fontSize: 24 }}><TextWithMath text={'\\(\\left(\\frac{1}{2}\\right)_n^2 + \\frac{a}{b}_1^2\\)'} lang="en" /></p>);
  const root = page.getByRole('math').element();
  const groups = [...root.querySelectorAll('[class*="scripts"]')];
  expect(groups).toHaveLength(2);
  const closing = root.querySelector('svg[data-bracket=")"]')!.getBoundingClientRect();
  const fraction = [...root.querySelectorAll('[class*="fracNum"]')].map((numerator) => numerator.parentElement!.getBoundingClientRect())[1]!;
  for (const [group, base] of [[groups[0]!, closing], [groups[1]!, fraction]] as const) {
    const [power, index] = [...group.children].map(textBox);
    // Степень выступает над основанием, индекс — у его низа: между ними вся высота основания.
    expect(power!.top).toBeLessThan(base.top);
    expect(index!.bottom).toBeGreaterThan(base.bottom - 0.3 * 24);
  }
});

test('длинный показатель в узкой ячейке уменьшает формулу до её ширины, а не вылезает (#64)', async () => {
  await render(<div>
    {['2^{(n+1)(n+2)}', 'x^{a+b+c+d+e+f+g+h+i}', 'x^2'].map((source) => <p key={source} data-testid={source} style={{ width: 136, fontSize: 32 }}><TextWithMath text={`\\(${source}\\)`} lang="en" /></p>)}
  </div>);
  for (const source of ['2^{(n+1)(n+2)}', 'x^{a+b+c+d+e+f+g+h+i}', 'x^2']) {
    const cell = page.getByTestId(source).element();
    const math = cell.querySelector('[role="math"]')!;
    const right = Math.max(...[...math.querySelectorAll('*')].map((element) => element.getBoundingClientRect().right));
    expect(right, source).toBeLessThanOrEqual(cell.getBoundingClientRect().right + 0.5);
    // Показатель по-прежнему одной строкой.
    const sup = math.querySelector('[class*="sup"]')!;
    const range = document.createRange();
    range.selectNodeContents(sup);
    expect(new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size, source).toBe(1);
  }
  // Короткая формула кегль не меняет.
  const short = page.getByTestId('x^2').element().querySelector('[role="math"]')!;
  expect(parseFloat(getComputedStyle(short).fontSize)).toBeCloseTo(32 * 1.08, 1);
});

test('пара индекс и степень у рамки в одну строку (|x|, корень из x) — как прежде, от строки (#63)', async () => {
  await render(<p style={{ fontSize: 24 }}><TextWithMath text={'\\(|x|_1^2 + \\sqrt{x}_1^2\\)'} lang="en" /></p>);
  const groups = [...page.getByRole('math').element().querySelectorAll('[class*="scripts"]')];
  expect(groups).toHaveLength(2);
  // Столбец во всю высоту основания нужен только высокому основанию: у низкой рамки индекс поднялся бы к строке.
  for (const group of groups) expect(group.parentElement!.className).toMatch(/scripted/);
});

test('уменьшенная формула пересчитывается, когда меняется кегль строки, а не только её ширина (#64)', async () => {
  await render(<p data-testid="cell" style={{ width: 136, fontSize: 32 }}><TextWithMath text={'\\(2^{(n+1)(n+2)}\\)'} lang="en" /></p>);
  const cell = page.getByTestId('cell').element() as HTMLElement;
  const math = cell.querySelector<HTMLElement>('[role="math"]')!;
  await expect.poll(() => math.style.getPropertyValue('--math-fit')).not.toBe('');
  // Текст задания после ответа мельче (q-text → body): при той же ширине формула помещается и без уменьшения.
  cell.style.fontSize = '12px';
  await expect.poll(() => math.style.getPropertyValue('--math-fit')).toBe('');
});

test('уменьшенная формула в варианте ответа возвращает кегль, когда колонка снова шире (#64)', async () => {
  // Как у варианта ответа: текст — элемент flex-ряда с min-width: 0, его ширина зависит от самой формулы. На нескольких
  // ширинах: при одних уменьшенная формула чуть шире ряда, при других уже, и элемент при расширении не меняется.
  const widths = [150, 150.5, 151, 152, 155, 158];
  await render(<div>{widths.map((width) => <div key={width} data-testid={`row-${width}`} style={{ display: 'flex', width, fontSize: 32 }}>
    <span style={{ minWidth: 0 }}><TextWithMath text={'\\(x^{a+b+c+d+e+f+g+h}\\)'} lang="en" /></span>
  </div>)}</div>);
  const rows = widths.map((width) => page.getByTestId(`row-${width}`).element() as HTMLElement);
  const fits = () => rows.map((row) => row.querySelector<HTMLElement>('[role="math"]')!.style.getPropertyValue('--math-fit'));
  await expect.poll(() => fits().every((fit) => fit !== '')).toBe(true);
  // Пересчёт после загрузки шрифтов уже прошёл: дальше кегль вернуть может только реакция на ширину.
  await document.fonts.ready;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  for (const row of rows) row.style.width = '600px';
  await expect.poll(fits).toEqual(widths.map(() => ''));
});

test('формула в скрытом блоке не уменьшается до нуля (#64)', async () => {
  // Скрытый блок с полями: ширина строки 0, а предел за вычетом полей отрицательный.
  await render(<p data-testid="hidden" style={{ display: 'none', padding: 8, width: 136, fontSize: 32 }}><TextWithMath text={'\\(2^{(n+1)(n+2)}\\)'} lang="en" /></p>);
  const math = page.getByTestId('hidden').element().querySelector<HTMLElement>('[role="math"]')!;
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  expect(math.style.getPropertyValue('--math-fit')).toBe('');
});
